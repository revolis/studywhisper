# StudyWhisper v1.0 — Bilingual English & Nepali Eyes-Free Study Dictation PWA

A calm, close-to-ear **Eyes-Free Study Dictation Studio & iPhone PWA** built for pen-on-paper exam preparation in **English and Nepali** — turning AI-generated or pasted past-year Q&As into structured, handwriting-paced dictation sessions with zero-signal Offline School Packs, Apple Shortcuts remote control, and chapter-marked offline MP3 exports.

## Quick Start (Local Windows / macOS / Linux)

Double-click **`start_studywhisper.bat`** on Windows or run:

```powershell
.\.venv\Scripts\python.exe run.py
```

Open:
- **PC / Browser:** `http://localhost:8765`
- **iPhone (same Wi-Fi):** Open the **iOS / Phone** tab and scan the QR code, then tap **Share → Add to Home Screen**.

## Key Features (v1.0)

- **Rich Markdown Studio + 1-Click `Format Q&A` (with Undo):** Automatically cleans AI citations (`[1]`), unescapes marks brackets (`[10 × 2 = 20 Marks]`), converts LaTeX formulas (`\frac`, `\text`, `\times`) into crisp spoken English, splits glued/mid-line `Q.No. N.` / `प्रश्न १:` / `GROUP A–C` headers, and auto-saves edits every 1.5s.
- **Bilingual EN + NE Dictation Brain:** Seamless voice switching for inline English terms inside Nepali answers (`(Personal Selling)`), handwriting-aware Devanagari + English dynamic pauses, 3 study modes (*Understand First + Dictate*, *Direct Chunking*, *Listen-Only*), configurable **1×–10× soft repeats** (reusing cached chunk MP3s at `-1.8 dB` for 2–3× faster generation), **Skip Question Text (Answer-Only)** mode, and **Inter-Question Breather** (`Off / 5s / 10s / Tap`).
- **Eyes-Free iPhone 17 Player & Blind Touch Pad:** Live Total & Remaining time counter, **0.75× Slow Repeat**, live **`+5s` writing pause extension**, live speed rescaling, AirPods / Lock Screen `MediaSession` controls, per-question **Done (`✓`)** & **Hard-Q Flag (`★`)** persistence with **Resume Where You Left Off**, and OLED **Blind Touch Pad** gestures.
- **Zero-Signal Offline School Packs:** Download deduplicated 48 kbps / 96 kbps audio packs straight into IndexedDB + Cache Storage with staleness detection, per-clip retry, persistent storage request, offline Apple Shortcuts deep links, and **true offline live repeat adjustment**.
- **Chapter-Marked Offline MP3 Export:** Bakes full notes or custom question subsets (`5, 7, 13`, `3-6`, `from 13`) into mastered MP3s with native **ID3v2 question chapters** (`Q1`, `Q2`, …) for instant skipping in Apple Books / Files / VLC, plus live ETA & Cancel.
- **4 Pluggable TTS Engines + Smart Auto-Failover:**
  - **Microsoft Edge Neural** (100% free, zero API keys — `Neerja` EN + `Hemkala` NE)
  - **Google Gemini TTS** (`v1beta` prebuilt voices in EN + NE)
  - **Microsoft Azure AI Speech** (official SSML `gentle` style + native Nepali)
  - **Amazon Polly** (Generative/Neural English + Nepali fallback)
- **Backup/Restore & Production Storage Hygiene:** SQLite WAL mode + gzip-compressed timelines (~10× smaller DB), portable JSON Library Backup & Restore, bounded LRU audio clip cache (`STUDYWHISPER_MAX_CACHE_MB`), and Personal PIN + Shortcut Token auth with reverse-proxy IP hardening.

## Environment Variables (Optional Cloud Deployment)

| Variable | Default | Purpose |
|---|---|---|
| `STUDYWHISPER_PIN` | *(empty = local open)* | Enables HttpOnly PIN lock & Apple Shortcut token gate on `/api/*`. **Required for public deployments.** |
| `STUDYWHISPER_PUBLIC_URL` | *(LAN IP)* | Public HTTPS origin (e.g. `https://study.example.com`) for QR codes, Shortcuts & CORS allowlist. |
| `STUDYWHISPER_SHORTCUT_TOKEN` | *(auto-generated)* | Secret token embedded into Apple Shortcut URLs when PIN auth is enabled. |
| `STUDYWHISPER_MAX_CACHE_MB` | `500` | Maximum LRU disk budget (MB) for `data/cache/clips/`. |
| `STUDYWHISPER_MAX_EXPORTS_KEEP` | `25` | Number of newest exported MP3 files retained during cache pruning. |

## Docker & AWS Lightsail Deployment

See [`DEPLOY_AWS_LIGHTSAIL.md`](DEPLOY_AWS_LIGHTSAIL.md) for full HTTPS + Caddy + Cloudflare setup. To update a running server safely (with automatic pre-pull SQLite backup and `/api/health` verification):

```bash
./deploy/update.sh
```

## Running Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```

Frontend typecheck & production build:

```powershell
cd frontend; npx tsc --noEmit; npm run build
```
