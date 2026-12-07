#!/usr/bin/env bash
# Bootstrap Ubuntu 24.04 on AWS Lightsail (Mumbai $5/mo, 1GB RAM) for StudyWhisper
set -euo pipefail

echo "=== StudyWhisper AWS Lightsail Bootstrap (Ubuntu 24.04) ==="

# 1. Create 1GB swapfile for comfortable FFmpeg headroom on 1GB Lightsail RAM
if [ ! -f /swapfile ]; then
  echo "[1/4] Creating 1GB swapfile..."
  sudo fallocate -l 1G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-studywhisper-swap.conf >/dev/null
  sudo sysctl -p /etc/sysctl.d/99-studywhisper-swap.conf
else
  echo "[1/4] Swapfile already exists, skipping."
fi

# 2. Install Docker Engine & Docker Compose plugin
if ! command -v docker >/dev/null 2>&1; then
  echo "[2/4] Installing Docker Engine & Compose plugin..."
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl gnupg
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  sudo chmod a+r /etc/apt/keyrings/docker.gpg
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
    sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
else
  echo "[2/4] Docker already installed, skipping."
fi

# 3. Configure UFW firewall (SSH 22, HTTP 80, HTTPS 443 TCP+UDP for HTTP/3)
echo "[3/4] Configuring UFW firewall..."
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw --force enable

# 4. Prepare persistent data directory
echo "[4/4] Creating ./data directory..."
mkdir -p ./data

echo ""
echo "Bootstrap complete! Next steps:"
echo "  1. Log out and back in (or run: newgrp docker)"
echo "  2. cp .env.example .env && nano .env   (set DOMAIN, STUDYWHISPER_PUBLIC_URL, STUDYWHISPER_PIN)"
echo "  3. docker compose up -d --build"
echo "  4. Verify: curl https://YOUR_DOMAIN/api/health"
