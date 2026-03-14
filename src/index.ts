import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import { spawn } from 'child_process';
import os from 'os';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const WORK_BASE = path.join(os.tmpdir(), 'audiobook-binder');
const MAX_FILE_SIZE_MB = Number(process.env.MAX_FILE_SIZE_MB) || 500;

// ─── ffprobe / ffmpeg helpers ─────────────────────────────────────────────────

interface AudioInfo {
  duration: number; // milliseconds
  title: string;
}

function runProcess(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${bin} exited ${code}\n${stderr.slice(-2000)}`));
    });
    proc.on('error', reject);
  });
}

async function getAudioInfo(filePath: string, fallback: string): Promise<AudioInfo> {
  try {
    const { stdout } = await runProcess('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      filePath,
    ]);
    const info = JSON.parse(stdout);
    const durationMs = parseFloat(info.format?.duration || '0') * 1000;
    const tags: Record<string, string> = info.format?.tags || {};
    const title = tags.title || tags.TITLE || fallback;
    return { duration: durationMs, title };
  } catch {
    return { duration: 0, title: fallback };
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function extractTitle(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  // Strip leading "01 - ", "01. ", "Ch01 " style prefixes
  return base.replace(/^(?:ch(?:apter)?\s*)?\d+[\s\-_.]+/i, '').trim() || base;
}

function safeName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
      .trim()
      .replace(/\s+/g, '_') || 'audiobook'
  );
}

function buildFFmetadata(
  meta: { title: string; author: string; year: string; description: string; genre: string },
  chapters: Array<{ title: string; start: number; end: number }>
): string {
  let content = ';FFMETADATA1\n';
  content += `title=${meta.title}\n`;
  if (meta.author) content += `artist=${meta.author}\n`;
  if (meta.year) content += `date=${meta.year}\n`;
  if (meta.description) content += `comment=${meta.description}\n`;
  content += `genre=${meta.genre || 'Audiobook'}\n`;
  content += '\n';

  for (const ch of chapters) {
    content += '[CHAPTER]\n';
    content += 'TIMEBASE=1/1000\n';
    content += `START=${Math.round(ch.start)}\n`;
    content += `END=${Math.round(ch.end)}\n`;
    content += `title=${ch.title}\n\n`;
  }
  return content;
}

// ─── Multer setup ─────────────────────────────────────────────────────────────

type MulterFiles = { [fieldname: string]: Express.Multer.File[] };

const storage = multer.diskStorage({
  destination: (req: Request, _file, cb) => {
    cb(null, (req as any)._workDir as string);
  },
  filename: (req: Request, file, cb) => {
    // Deduplicate in case two files share the same original name
    if (!(req as any)._nameCounts) (req as any)._nameCounts = {} as Record<string, number>;
    const counts: Record<string, number> = (req as any)._nameCounts;
    counts[file.originalname] = (counts[file.originalname] || 0) + 1;
    const n = counts[file.originalname];
    if (n === 1) {
      cb(null, file.originalname);
    } else {
      const ext = path.extname(file.originalname);
      cb(null, `${path.basename(file.originalname, ext)}-${n}${ext}`);
    }
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_MB * 1024 * 1024,
    files: 501, // 500 tracks + 1 cover
  },
});

// ─── Pre-middleware: create per-request work dir ──────────────────────────────

async function ensureWorkDir(req: Request, _res: Response, next: NextFunction): Promise<void> {
  await fs.mkdir(WORK_BASE, { recursive: true });
  const dir = path.join(WORK_BASE, crypto.randomUUID());
  await fs.mkdir(dir);
  (req as any)._workDir = dir;
  next();
}

// ─── Conversion handler ───────────────────────────────────────────────────────

async function convertHandler(req: Request, res: Response): Promise<void> {
  const workDir = (req as any)._workDir as string;

  const cleanup = async () => {
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch { /* ignore */ }
  };

  try {
    const files = (req.files || {}) as MulterFiles;

    // Sort MP3s by original filename (natural / numeric sort)
    const mp3Files = (files['files'] || []).sort((a, b) =>
      a.originalname.localeCompare(b.originalname, undefined, {
        numeric: true,
        sensitivity: 'base',
      })
    );

    if (mp3Files.length === 0) {
      res.status(400).json({ error: 'No audio files provided. Use field name "files".' });
      await cleanup();
      return;
    }

    const coverFile = (files['cover'] || [])[0];

    // Read metadata from body
    const title = (req.body.title as string | undefined) || 'Audiobook';
    const author = (req.body.author as string | undefined) || '';
    const year = (req.body.year as string | undefined) || '';
    const description = (req.body.description as string | undefined) || '';
    const genre = (req.body.genre as string | undefined) || 'Audiobook';
    const bitrate = (req.body.bitrate as string | undefined) || '64k';
    const channels = (req.body.channels as string | undefined) || '1';
    const sampleRate = (req.body.samplerate as string | undefined) || '44100';

    // Optional explicit chapter titles (JSON array or comma-separated)
    let chapterTitles: string[] = [];
    if (req.body.chapters) {
      try {
        chapterTitles = JSON.parse(req.body.chapters as string);
      } catch {
        chapterTitles = (req.body.chapters as string).split(',').map((s) => s.trim());
      }
    }

    // Probe each file for duration + embedded title
    console.log(`[${title}] Probing ${mp3Files.length} file(s)…`);
    const audioInfos = await Promise.all(
      mp3Files.map((f, i) =>
        getAudioInfo(f.path, chapterTitles[i] || extractTitle(f.originalname))
      )
    );

    // Override with explicit chapter titles if provided
    audioInfos.forEach((info, i) => {
      if (chapterTitles[i]) info.title = chapterTitles[i];
    });

    // Build chapters with cumulative timestamps
    let curMs = 0;
    const chapters = audioInfos.map((info) => {
      const start = curMs;
      const end = start + info.duration;
      curMs = end;
      return { title: info.title, start, end };
    });

    // Write concat list
    const concatFile = path.join(workDir, 'concat.txt');
    await fs.writeFile(
      concatFile,
      mp3Files.map((f) => `file '${f.path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')
    );

    // Write FFmetadata
    const metaFile = path.join(workDir, 'metadata.txt');
    await fs.writeFile(metaFile, buildFFmetadata({ title, author, year, description, genre }, chapters));

    // Build ffmpeg argument list
    const outputFile = path.join(workDir, 'output.m4b');
    const args: string[] = ['-y'];

    // Inputs
    args.push('-f', 'concat', '-safe', '0', '-i', concatFile);
    args.push('-i', metaFile);
    if (coverFile) args.push('-i', coverFile.path);

    // Stream mapping
    args.push('-map', '0:a');
    if (coverFile) {
      args.push('-map', '2:v');
      args.push('-c:v', 'copy');
      args.push('-disposition:v:0', 'attached_pic');
    }

    // Metadata mapping
    args.push('-map_metadata', '1');

    // Audio codec
    args.push('-c:a', 'aac', '-b:a', bitrate, '-ac', channels, '-ar', sampleRate);

    // Output options
    args.push('-movflags', '+faststart');
    args.push(outputFile);

    console.log(`[${title}] Running ffmpeg…`);
    await runProcess('ffmpeg', args);

    // Stream the result back
    const stat = await fs.stat(outputFile);
    const filename = `${safeName(title)}.m4b`;

    res.setHeader('Content-Type', 'audio/mp4');
    // RFC 5987: filename* allows arbitrary UTF-8, filename= is ASCII fallback
    const asciiFilename = filename.replace(/[^\x20-\x7e]/g, '_');
    const encodedFilename = encodeURIComponent(filename);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodedFilename}`
    );
    res.setHeader('Content-Length', stat.size);

    const readStream = createReadStream(outputFile);
    res.on('finish', cleanup);
    res.on('error', cleanup);

    console.log(`[${title}] Sending ${(stat.size / 1024 / 1024).toFixed(1)} MB…`);
    await pipeline(readStream, res);
  } catch (err: any) {
    console.error('Conversion error:', err.message);
    await cleanup();
    if (!res.headersSent) {
      res.status(500).json({ error: 'Conversion failed', details: err.message });
    }
  }
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', version: '1.0.0' });
});

app.post(
  '/convert',
  ensureWorkDir as express.RequestHandler,
  upload.fields([
    { name: 'files', maxCount: 500 },
    { name: 'cover', maxCount: 1 },
  ]),
  convertHandler as express.RequestHandler
);

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Audiobook Binder listening on port ${PORT}`);
  console.log(`Max file size: ${MAX_FILE_SIZE_MB} MB per file`);
});
