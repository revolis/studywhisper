#!/usr/bin/env bash
# Zero-fuss backup, pull, rebuild, restart, and health verification script for AWS Lightsail
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
cd "$APP_DIR"

echo "=== Backing up SQLite study library ==="
if [ -f "data/library.db" ]; then
    mkdir -p data/backups
    BACKUP_FILE="data/backups/library_$(date +%Y%m%d_%H%M%S).db"
    if command -v sqlite3 >/dev/null 2>&1; then
        sqlite3 data/library.db ".backup '$BACKUP_FILE'"
    else
        cp data/library.db "$BACKUP_FILE"
    fi
    # Keep newest 10 SQLite backups
    ls -1t data/backups/library_*.db 2>/dev/null | tail -n +11 | xargs -r rm -f
    echo "Saved backup: $BACKUP_FILE"
fi

echo "=== Updating StudyWhisper in $APP_DIR ==="
git pull --ff-only
docker compose build
docker compose up -d
docker image prune -f

echo "=== Verifying /api/health ==="
HEALTH_OK=0
for i in $(seq 1 15); do
    if docker compose exec -T studywhisper python -c "import urllib.request, json; d = json.loads(urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=4).read()); assert d.get('status') == 'ok'; print('Health OK:', d)" 2>/dev/null; then
        HEALTH_OK=1
        break
    fi
    sleep 2
done

if [ "$HEALTH_OK" -ne 1 ]; then
    echo "ERROR: StudyWhisper health check failed after update!" >&2
    docker compose logs --tail=40 studywhisper
    exit 1
fi

docker compose ps
