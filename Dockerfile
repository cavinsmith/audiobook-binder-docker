# ── Stage 1: build ───────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json tsconfig.json ./
RUN npm ci

COPY src/ ./src/
RUN npm run build

# ── Stage 2: runtime ─────────────────────────────────────────────────────────
FROM node:20-alpine

# ffmpeg for audio processing
RUN apk add --no-cache ffmpeg

WORKDIR /app

# Production deps only
COPY package*.json ./
RUN npm ci --omit=dev

# Compiled JS
COPY --from=builder /app/dist ./dist

# Temp work directory (also works as volume mount point)
RUN mkdir -p /tmp/audiobook-binder

EXPOSE 3000

ENV PORT=3000
ENV MAX_FILE_SIZE_MB=500
ENV NODE_ENV=production

CMD ["node", "dist/index.js"]
