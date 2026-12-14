# Deploying StudyWhisper to AWS Lightsail (Mumbai) + Cloudflare + iPhone 17

Host your private, PIN-protected StudyWhisper bilingual (English & Nepali) dictation studio in the cloud for **$5/month**, with instant zero-lag loading on slow school Wi-Fi and full **"🎒 Pack for School"** zero-signal offline playback on your iPhone 17.

---

## 1. Create an AWS Lightsail Instance (Mumbai `ap-south-1`)

1. Open the **AWS Lightsail Console** → **Create instance**.
2. Region: **Mumbai (`ap-south-1`)** (lowest latency to Nepal & South Asia).
3. Platform: **Linux/Unix** → Blueprint: **OS Only → Ubuntu 24.04 LTS**.
4. Plan: **$5/month** (1 GB RAM, 2 vCPUs, 40 GB SSD, 2 TB transfer).
5. Name it `studywhisper` and click **Create instance**.

### Attach a Static IP & Open HTTPS Ports
1. Open the instance → **Networking** tab → **Attach static IP** (free while attached). Note the IP (e.g. `13.200.xx.xx`).
2. Under **IPv4 Firewall**, ensure these rules are open:
   - `SSH` — TCP `22`
   - `HTTP` — TCP `80`
   - `HTTPS` — TCP `443`
   - `Custom` — UDP `443` *(for fast HTTP/3 QUIC over cellular)*

---

## 2. Configure Cloudflare DNS & SSL

1. In your **Cloudflare Dashboard**, select your domain → **DNS → Records** → **Add record**:
   - Type: `A`
   - Name: `study` *(creates `study.yourdomain.com`)*
   - IPv4 address: your Lightsail Static IP
   - Proxy status: **Proxied (orange cloud)**
2. Go to **SSL/TLS → Overview**:
   - Set encryption mode to **Full (strict)**.
3. Go to **SSL/TLS → Edge Certificates**:
   - Enable **Always Use HTTPS**.
4. Go to **Network**:
   - Enable **HTTP/3 (with QUIC)** for snappy performance on shaky school mobile data.

---

## 3. Bootstrap the Server

SSH into your Lightsail instance:

```bash
ssh ubuntu@YOUR_STATIC_IP
git clone <your-repo-url> ~/studywhisper
cd ~/studywhisper
chmod +x deploy/setup_lightsail.sh deploy/update.sh
./deploy/setup_lightsail.sh
newgrp docker
```

`setup_lightsail.sh` installs Docker + Compose, adds a 1 GB swapfile (smooth headroom for both the Vite multi-stage frontend build and FFmpeg on 1 GB RAM), and configures UFW firewall rules.

---

## 4. Configure `.env` (Personal PIN, Shortcut Token & Optional Cloud TTS Backup)

```bash
cp .env.example .env
nano .env
```

Set at minimum:

```env
DOMAIN=study.yourdomain.com
STUDYWHISPER_PUBLIC_URL=https://study.yourdomain.com
STUDYWHISPER_PIN=2468
STUDYWHISPER_SHORTCUT_TOKEN=put_a_long_random_secret_here
```

> **Optional Cloud TTS Failover:** If you also add `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` (English) and/or `AZURE_SPEECH_KEY` / `GEMINI_API_KEY` (English + Nepali), StudyWhisper automatically fails over for 5 minutes whenever free Edge TTS rate-limits or drops — zero study interruption!

---

## 5. Launch with Docker Compose + Automatic HTTPS

```bash
docker compose up -d --build
```

> **Low-RAM Multi-Stage Build:** The `Dockerfile` compiles the React/Vite PWA in an isolated `node:22-slim` stage capped at `NODE_OPTIONS="--max-old-space-size=512"` and copies only the static `/web` bundle into the slim Python 3.13 + FFmpeg runtime image. Together with the 1 GB swapfile created by `setup_lightsail.sh`, builds complete cleanly on the $5/mo (1 GB RAM) Lightsail tier without OOMing.

Verify health:

```bash
curl https://study.yourdomain.com/api/health
```

Expected response:

```json
{"status":"ok","version":"1.0.0","phone_url":"https://study.yourdomain.com","auth_enabled":true}
```

### Updating Later
Run `./deploy/update.sh` on the server — or add `LIGHTSAIL_HOST`, `LIGHTSAIL_USER` (`ubuntu`), and `LIGHTSAIL_SSH_KEY` as GitHub Repository Secrets for automatic push-to-`main` deployments via `.github/workflows/deploy.yml`.

---

## 6. iPhone 17 Home Screen, Shortcuts & "Pack for School" Setup

1. Open `https://study.yourdomain.com` in **Safari** on your iPhone 17.
2. Enter your **Personal PIN** once (remembered for 365 days via signed HttpOnly cookie).
3. Tap **Share → Add to Home Screen** to install StudyWhisper as a full-screen iPhone 17 PWA.
4. Open Tab **4. iPhone & Shortcuts** to copy your pre-authenticated Shortcut recipes (your `?token=...` is automatically embedded!) for:
   - **Action Button / Back Tap** Play/Pause Toggle
   - **Quick Jump to Q#** (`Q11 → Q6`)
   - **Share Sheet Add Q&A Note** from ChatGPT / Safari
   - **Direct Offline MP3 Export** straight to iPhone Files
5. **Before heading to school (Zero-Signal Mode):**
   - Switch Audio Quality to **Low-Data School Mode (48kbps · 2× Faster)**.
   - Tap **🎒 Pack for School (Offline)** on your 15-question set (~3–6 MB total).
   - Once **🎒 Offline Ready** appears, your entire interactive Study Player — including live `Q11 → Q6` jumps, Blind Phone Touch Pad, and custom queues `5, 7, 13` — works at **0ms latency even in Airplane Mode**!
