#!/usr/bin/env bash
# Zero-fuss pull, rebuild, and restart script for AWS Lightsail
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
cd "$APP_DIR"

echo "=== Updating StudyWhisper in $APP_DIR ==="
git pull --ff-only
docker compose build
docker compose up -d
docker image prune -f

echo "=== Health Check ==="
sleep 3
docker compose ps
