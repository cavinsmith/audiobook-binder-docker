# audiobook-binder

A self-hosted HTTP service that stitches MP3 files into a single M4B audiobook with chapters, metadata, and cover art. Built with Node.js + TypeScript, packaged in Docker.

## Features

- Accepts any number of MP3 files and merges them in order
- Creates a chapter marker for every input file
- Embeds title, author, year, genre, description, and cover image
- Chapter titles are auto-detected from ID3 tags or filenames; can be overridden
- Configurable AAC bitrate, sample rate, and channels
- Single `curl` call or the bundled `bind.sh` script is all you need on the client side

## Quick start

```bash
git clone <repo>
cd audiobook-binder
docker compose up --build
```

The service starts on **port 3000**.

## API

### `GET /health`

Returns `{ "status": "ok" }`. Useful for readiness checks.

### `POST /convert`

Accepts `multipart/form-data`. Returns the finished `.m4b` file as a binary download.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `files` | file (repeatable) | **yes** | MP3 files — sorted alphabetically by filename on the server |
| `cover` | file | no | Cover image (JPEG or PNG) |
| `title` | string | no | Book title (default: `Audiobook`) |
| `author` | string | no | Author name |
| `year` | string | no | Publication year |
| `description` | string | no | Comment / synopsis |
| `genre` | string | no | Genre tag (default: `Audiobook`) |
| `chapters` | string | no | Chapter titles — comma-separated or JSON array. When provided, overrides filename-based detection |
| `bitrate` | string | no | AAC bitrate (default: `64k`) |
| `channels` | string | no | Audio channels: `1` mono / `2` stereo (default: `1`) |
| `samplerate` | string | no | Sample rate in Hz (default: `44100`) |

## Usage

### `bind.sh` — the easy way

```bash
chmod +x bind.sh

# Minimal
./bind.sh *.mp3

# Full metadata + cover
./bind.sh -t "Dune" -a "Frank Herbert" -y 1965 -c cover.jpg -o dune.m4b *.mp3

# Explicit chapter titles
./bind.sh -t "Foundation" -C "The Psychohistorians,The Encyclopedists,The Mayors" *.mp3

# Higher quality
./bind.sh -t "My Book" -b 128k -o book.m4b *.mp3

# Remote server
./bind.sh -s http://192.168.1.10:3000 -t "Book" *.mp3
```

**Options:**

| Flag | Description |
|------|-------------|
| `-t TITLE` | Book title |
| `-a AUTHOR` | Author name |
| `-y YEAR` | Year |
| `-d DESC` | Description |
| `-g GENRE` | Genre |
| `-c IMAGE` | Cover image file |
| `-C "ch1,ch2"` | Chapter titles (comma-separated) |
| `-b BITRATE` | AAC bitrate, e.g. `64k`, `128k` |
| `-o OUTPUT` | Output filename (default: `<title>.m4b`) |
| `-s SERVER` | Server URL (default: `http://localhost:3000`) |

The server URL can also be set via the `AUDIOBOOK_SERVER` environment variable.

### Raw `curl`

```bash
curl -s -o book.m4b \
  -F "title=Dune" \
  -F "author=Frank Herbert" \
  -F "year=1965" \
  -F "cover=@cover.jpg" \
  -F "files=@01-chapter-one.mp3" \
  -F "files=@02-chapter-two.mp3" \
  -F "files=@03-chapter-three.mp3" \
  http://localhost:3000/convert
```

## Chapter title detection

Chapter titles are resolved in this priority order:

1. Explicit `-C` / `chapters` field values
2. `title` tag embedded in the MP3's ID3 metadata
3. Filename with leading numbering stripped — `01 - Chapter One.mp3` → `Chapter One`

## File ordering

Files are sorted on the server by their original filename using natural/numeric ordering (`01_…`, `02_…`, …). Name your files accordingly if order matters.

## Configuration

| Environment variable | Default | Description |
|----------------------|---------|-------------|
| `PORT` | `3000` | Listening port |
| `MAX_FILE_SIZE_MB` | `500` | Maximum size per uploaded file (MB) |

Override in `docker-compose.yml` or pass with `-e` to `docker run`.

## Building without Docker

Requires **Node.js 20+** and **ffmpeg** installed locally.

```bash
npm install
npm run build
node dist/index.js
```

## Project structure

```
audiobook-binder/
├── src/
│   └── index.ts          # Express server — upload, probe, convert, stream
├── Dockerfile             # Multi-stage build (Alpine + ffmpeg)
├── docker-compose.yml
├── bind.sh                # Client helper script
├── package.json
└── tsconfig.json
```

## How it works

1. Each uploaded MP3 is probed with `ffprobe` to get its duration and embedded title tag.
2. An `FFMETADATA` file is generated with cumulative chapter timestamps.
3. `ffmpeg` concatenates all inputs via the concat demuxer, re-encodes to AAC, and muxes everything — audio stream, chapter metadata, and cover image — into a single `.m4b` container.
4. The resulting file is streamed directly back to the client.
5. Temporary files are cleaned up after the response finishes.

## License

MIT
