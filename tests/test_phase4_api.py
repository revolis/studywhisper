"""Phase 4 & 5 end-to-end API tests: routes, audio streaming, QR, library CRUD, and MP3 export."""

import re
import time

import pytest
from fastapi.testclient import TestClient

from studywhisper.samples import ENGLISH_SAMPLE_QA, NEPALI_SAMPLE_QA, SHORT_BILINGUAL_DEMO
from studywhisper.server import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_static_pwa_health_and_qr(client: TestClient):
    r = client.get("/")
    assert r.status_code == 200
    assert "StudyWhisper" in r.text

    for asset in ("/static/manifest.json", "/static/icon.svg"):
        res = client.get(asset)
        assert res.status_code == 200

    # Verify code-split hashed JS & CSS assets referenced by index.html return 200 + immutable caching
    hashed_assets = sorted(
        set(re.findall(r'(?:src|href)="(/static/assets/[^"]+\.(?:js|css))"', r.text))
    )
    assert any(a.endswith(".js") for a in hashed_assets), "Expected hashed JS entry in index.html"
    assert any(a.endswith(".css") for a in hashed_assets), "Expected hashed CSS entry in index.html"
    for asset in hashed_assets:
        res = client.get(asset)
        assert res.status_code == 200, f"Hashed asset failed: {asset}"
        assert "immutable" in res.headers.get("cache-control", ""), f"Missing immutable header on {asset}"

    health = client.get("/api/health").json()
    assert health["status"] == "ok"
    assert "phone_url" in health

    qr = client.get("/api/network/qr")
    assert qr.status_code == 200
    assert qr.headers["content-type"] == "image/png"
    assert qr.content[:4] == b"\x89PNG"


def test_voices_samples_and_library_crud(client: TestClient):
    voices = client.get("/api/voices").json()
    assert "edge" in voices["providers"]
    assert "gemini" in voices["providers"]
    assert "azure" in voices["providers"]
    assert "aws" in voices["providers"]
    assert voices["providers"]["edge"]["configured"] is True

    samples = client.get("/api/samples").json()
    assert len(samples["samples"]) >= 4

    # Save a note, update progress, read back, then clean up
    saved = client.post(
        "/api/library",
        json={
            "title": "Test Note Q1",
            "raw_text": SHORT_BILINGUAL_DEMO,
            "language": "ne",
            "settings": {},
            "last_event_index": 0,
        },
    ).json()
    note_id = saved["id"]

    prog = client.patch(f"/api/library/{note_id}/progress", json={"last_event_index": 12})
    assert prog.status_code == 200

    fetched = client.get(f"/api/library/{note_id}").json()
    assert fetched["last_event_index"] == 12

    deleted = client.delete(f"/api/library/{note_id}")
    assert deleted.status_code == 200


def test_timeline_and_live_event_audio_streaming(client: TestClient):
    tl_ne = client.post("/api/timeline", json={"text": NEPALI_SAMPLE_QA}).json()
    assert tl_ne["document"]["primary_language"] == "ne"
    assert tl_ne["chunk_count"] >= 50

    tl_en = client.post("/api/timeline", json={"text": ENGLISH_SAMPLE_QA}).json()
    assert tl_en["document"]["primary_language"] == "en"
    assert tl_en["chunk_count"] >= 50

    # Test streaming a chime event, a Nepali chunk event, and an English chunk event
    chime_ev = next(e for e in tl_ne["events"] if e["kind"] == "chime")
    ne_chunk = next(e for e in tl_ne["events"] if e["kind"] == "chunk" and e["language"] == "ne")
    en_chunk = next(e for e in tl_en["events"] if e["kind"] == "chunk" and e["language"] == "en")

    for ev in (chime_ev, ne_chunk, en_chunk):
        r = client.post("/api/audio/event", json={"event": ev, "settings": tl_ne["settings"]})
        assert r.status_code == 200
        assert r.headers["content-type"] == "audio/mpeg"
        assert len(r.content) > 1000


def test_voice_audition_and_offline_mp3_export_job(client: TestClient):
    # Voice audition test for Nepali
    r_test = client.post(
        "/api/settings/test-voice",
        json={"provider": "edge", "language": "ne", "voice": "ne-NP-HemkalaNeural"},
    )
    assert r_test.status_code == 200
    assert len(r_test.content) > 2000

    # Start full bilingual MP3 export job and poll until finished
    start = client.post(
        "/api/export/start",
        json={"text": SHORT_BILINGUAL_DEMO, "title": "API_Bilingual_Export_Test"},
    ).json()
    job_id = start["job_id"]

    status = start
    for _ in range(90):
        status = client.get(f"/api/export/status/{job_id}").json()
        if status["status"] in ("completed", "failed"):
            break
        time.sleep(0.5)

    assert status["status"] == "completed", f"Export failed: {status.get('error')}"
    assert status["size_bytes"] > 50_000

    dl = client.get(status["download_url"])
    assert dl.status_code == 200
    assert dl.headers["content-type"] == "audio/mpeg"
    assert len(dl.content) == status["size_bytes"]

    # Clean up test export file so user's exports list stays spotless
    from studywhisper.config import EXPORTS_DIR

    test_mp3 = EXPORTS_DIR / status["filename"]
    test_mp3.unlink(missing_ok=True)
