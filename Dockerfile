# ── Stage 1: Low-RAM Frontend Builder (Vite + React + Tailwind v4 + shadcn/ui) ──
FROM node:22-slim AS frontend-builder

# Raised from --max-old-space-size=512 to 768 for Vite code-splitting builds
ENV NODE_OPTIONS="--max-old-space-size=768"
WORKDIR /frontend

COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
# vite.config.ts emits the compiled PWA bundle directly into ../web (/web)
RUN npm run build

# ── Stage 2: Python 3.13 + FFmpeg Runtime ────────────────────────────────────
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# Install system FFmpeg for low-latency MP3 mastering & stitching
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python dependencies first for clean Docker layer caching
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

# Copy application code & compiled PWA assets from Stage 1
COPY pyproject.toml run.py /app/
COPY studywhisper /app/studywhisper
COPY --from=frontend-builder /web /app/web

# Create pinned UID/GID 1000:1000 non-root user and writable persistent data directory
RUN groupadd -g 1000 studywhisper \
    && useradd -u 1000 -g 1000 --create-home --shell /bin/bash studywhisper \
    && mkdir -p /app/data/cache/clips /app/data/cache/chimes /app/data/cache/icons /app/data/exports \
    && chown -R 1000:1000 /app

USER studywhisper

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4)"

CMD ["uvicorn", "studywhisper.server:app", "--host", "0.0.0.0", "--port", "8765", "--proxy-headers", "--forwarded-allow-ips=*"]
