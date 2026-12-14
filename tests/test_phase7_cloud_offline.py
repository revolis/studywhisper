"""Phase 7 tests: PIN + Shortcut Token Auth, audio_key dedup, 48k low-data, Offline Pack API, Cloud TTS Failover, GZip/SSE, and Deploy Pack."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from studywhisper import storage, synthesizer
from studywhisper.audio import pcm_bytes_to_wav
from studywhisper.auth import SESSION_COOKIE_NAME, login_rate_limiter
from studywhisper.config import ROOT_DIR, ProviderCredentials
from studywhisper.models import DictationEvent, DictationSettings, LanguageSpan
from studywhisper.providers import edge_failover_circuit
from studywhisper.samples import ENGLISH_SAMPLE_QA, MULTI_QUESTION_SET_SAMPLE, SHORT_BILINGUAL_DEMO
from studywhisper.server import app
from studywhisper.timeline import build_timeline_from_text


def test_pin_auth_disabled_by_default(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("STUDYWHISPER_PIN", raising=False)
    with TestClient(app) as client:
        st = client.get("/api/auth/status").json()
        assert st["auth_enabled"] is False
        assert st["authenticated"] is True
        assert isinstance(st["shortcut_token"], str) and len(st["shortcut_token"]) >= 8

        assert client.get("/api/library").status_code == 200
        health = client.get("/api/health").json()
        assert health["auth_enabled"] is False


def test_pin_auth_cookie_logout_rate_limit_and_shortcut_token(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("STUDYWHISPER_PIN", "2468")
    monkeypatch.setenv("STUDYWHISPER_SHORTCUT_TOKEN", "testtok123")
    monkeypatch.setenv("STUDYWHISPER_COOKIE_SECRET", "phase7_test_cookie_secret_xyz")
    login_rate_limiter.reset()

    created_note_ids: list[str] = []
    try:
        with TestClient(app) as client:
            # Public shell & auth status stay reachable; shortcut_token MUST NOT leak while unauthenticated
            assert client.get("/api/health").status_code == 200
            assert client.get("/api/health").json()["auth_enabled"] is True
            assert client.get("/apple-touch-icon.png").status_code == 200

            st_locked = client.get("/api/auth/status").json()
            assert st_locked == {
                "auth_enabled": True,
                "authenticated": False,
                "shortcut_token": "",
            }

            # Protected APIs return 401 with auth_required: True
            unauth = client.get("/api/library")
            assert unauth.status_code == 401
            assert unauth.json()["auth_required"] is True
            assert client.get("/api/ios/status").status_code == 401
            assert client.post("/api/timeline", json={"text": SHORT_BILINGUAL_DEMO}).status_code == 401

            # Wrong PIN -> 401
            bad = client.post("/api/auth/login", json={"pin": "0000"})
            assert bad.status_code == 401

            # Login with correct PIN -> sets 365-day HttpOnly sw_session cookie & unlocks APIs
            ok = client.post("/api/auth/login", json={"pin": "2468"})
            assert ok.status_code == 200
            ok_body = ok.json()
            assert ok_body["ok"] is True
            assert ok_body["authenticated"] is True
            assert ok_body["shortcut_token"] == "testtok123"
            set_cookie_hdr = ok.headers.get("set-cookie", "")
            assert SESSION_COOKIE_NAME in set_cookie_hdr
            assert "Max-Age=31536000" in set_cookie_hdr
            assert "HttpOnly" in set_cookie_hdr

            st_authed = client.get("/api/auth/status").json()
            assert st_authed["authenticated"] is True
            assert st_authed["shortcut_token"] == "testtok123"
            assert client.get("/api/library").status_code == 200

            # Recipes & library menu & add-note automatically embed token=testtok123 when auth_enabled
            recipes = client.get("/api/ios/recipes").json()["recipes"]
            assert len(recipes) == 6
            assert all("token=testtok123" in r["url"] for r in recipes)

            menu = client.get("/api/ios/library/menu").json()
            assert all("token=testtok123" in it["launch_url"] for it in menu["items"])

            added = client.post(
                "/api/ios/notes/add",
                json={"title": "Phase7 Auth Note", "text": "Q1. Test?\nAns: Yes."},
            ).json()
            created_note_ids.append(added["id"])
            assert "token=testtok123" in added["launch_url"]

            # Logout clears cookie -> protected routes return 401 again
            out = client.post("/api/auth/logout")
            assert out.status_code == 200
            assert client.get("/api/library").status_code == 401

            # Shortcut token bypass via query param & header
            assert client.get("/api/ios/status?token=testtok123").status_code == 200
            assert client.get("/api/library", headers={"X-StudyWhisper-Token": "testtok123"}).status_code == 200
            assert client.get("/api/ios/status?token=wrongtok").status_code == 401

            # GET /?token=testtok123 automatically sets the 365-day sw_session cookie
            root_resp = client.get("/?token=testtok123")
            assert root_resp.status_code == 200
            assert SESSION_COOKIE_NAME in root_resp.headers.get("set-cookie", "")
            assert client.get("/api/library").status_code == 200

            # Rate limiter: 10 failed attempts -> 11th returns HTTP 429
            client.post("/api/auth/logout")
            login_rate_limiter.reset()
            for _ in range(10):
                r_fail = client.post("/api/auth/login", json={"pin": "9999"})
                assert r_fail.status_code == 401
            r_limited = client.post("/api/auth/login", json={"pin": "2468"})
            assert r_limited.status_code == 429
    finally:
        login_rate_limiter.reset()
        monkeypatch.delenv("STUDYWHISPER_PIN", raising=False)
        with TestClient(app) as cleanup_client:
            for nid in created_note_ids:
                cleanup_client.delete(f"/api/library/{nid}")


def test_audio_key_deduplication_in_timeline():
    """Repeated commas, full stops, Nepali dandas, chimes, and cues share identical audio_key."""
    tl = build_timeline_from_text(
        MULTI_QUESTION_SET_SAMPLE,
        DictationSettings(study_mode="understand_and_dictate", soft_auto_repeat=True),
    )

    playable = [e for e in tl.events if e.kind != "pause"]
    pauses = [e for e in tl.events if e.kind == "pause"]
    assert all(e.audio_key.startswith("ak_") for e in playable)
    assert all(e.audio_key == "" for e in pauses)

    # Repeated English commas share exact same audio_key
    commas = [e for e in playable if e.kind == "punctuation" and e.language == "en" and e.text == "comma"]
    assert len(commas) >= 5
    assert len({e.audio_key for e in commas}) == 1

    # Repeated English full stops share exact same audio_key
    stops_en = [e for e in playable if e.kind == "punctuation" and e.language == "en" and e.text == "full stop"]
    assert len(stops_en) >= 10
    assert len({e.audio_key for e in stops_en}) == 1

    # Repeated Nepali full stops (पूर्णविराम) share exact same audio_key
    stops_ne = [e for e in playable if e.kind == "punctuation" and e.language == "ne" and e.text == "पूर्णविराम"]
    assert len(stops_ne) >= 4
    assert len({e.audio_key for e in stops_ne}) == 1

    # Question chimes across both EN & NE share the exact same audio_key
    q_chimes = [e for e in playable if e.kind == "chime" and e.chime_name == "question"]
    assert len(q_chimes) == 15
    assert len({e.audio_key for e in q_chimes}) == 1

    # Phase 13: chunk and chunk_repeat share the exact same audio_key so repeats reuse the base MP3
    # (playback & offline MP3 export apply volume_db=-1.8 attenuation without extra TTS synthesis),
    # while understand events remain distinct.
    en_tl = build_timeline_from_text(ENGLISH_SAMPLE_QA, DictationSettings(soft_auto_repeat=True))
    first_chunk = next(e for e in en_tl.events if e.kind == "chunk" and e.word_count >= 3)
    matching_repeat = next(
        e for e in en_tl.events if e.kind == "chunk_repeat" and e.text == first_chunk.text
    )
    assert first_chunk.audio_key == matching_repeat.audio_key
    assert matching_repeat.volume_db == -1.8
    assert matching_repeat.rate_scale == first_chunk.rate_scale
    first_understand = next(e for e in en_tl.events if e.kind == "understand")
    assert first_understand.audio_key != first_chunk.audio_key

    # Deduplication materially shrinks unique clip count
    unique_keys = {e.audio_key for e in playable}
    assert len(unique_keys) < len(playable) - 40


@pytest.mark.asyncio
async def test_low_data_48kbps_smaller_than_standard_96kbps():
    """Low-Data School Mode (48kbps) generates distinct, significantly smaller MP3 clips than Standard (96kbps)."""
    phrase = "Marketing Information System helps managers make accurate strategic decisions consistently."
    ev = DictationEvent(
        id="evt_test_bitrate",
        index=0,
        kind="chunk",
        language="en",
        text=phrase,
        spans=[LanguageSpan(lang="en", text=phrase)],
        rate_scale=0.90,
        volume_db=0.0,
    )
    std_cfg = DictationSettings(audio_quality="standard", provider="edge")
    low_cfg = DictationSettings(audio_quality="low_data", provider="edge")

    std_path, std_prov, std_fb = await synthesizer.synthesize_event_audio_meta(ev, std_cfg)
    low_path, low_prov, low_fb = await synthesizer.synthesize_event_audio_meta(ev, low_cfg)

    assert std_path is not None and low_path is not None
    assert std_path.exists() and low_path.exists()
    assert std_path != low_path  # Distinct cache keys so 48k and 96k never collide
    assert std_prov == "edge" and low_prov == "edge"
    assert std_fb is False and low_fb is False
    assert low_path.stat().st_size > 1000
    assert low_path.stat().st_size < std_path.stat().st_size * 0.72


def test_prepare_pack_and_immutable_clip_endpoint():
    """POST /api/audio/prepare-pack deduplicates clips and GET /api/audio/clip serves them immutably."""
    with TestClient(app) as client:
        resp = client.post(
            "/api/audio/prepare-pack",
            json={
                "text": SHORT_BILINGUAL_DEMO,
                "settings": {
                    "study_mode": "direct_chunk",
                    "soft_auto_repeat": False,
                    "audio_quality": "low_data",
                },
            },
        )
        assert resp.status_code == 200
        pack = resp.json()
        assert pack["audio_quality"] == "low_data"
        assert pack["total_events"] > pack["total_unique"] > 0
        assert pack["total_bytes"] > 5000
        assert len(pack["clips"]) == pack["total_unique"]

        first = pack["clips"][0]
        assert first["audio_key"].startswith("ak_")
        assert first["clip_name"].endswith(".mp3")
        assert first["url"] == f"/api/audio/clip/{first['clip_name']}"

        clip_resp = client.get(first["url"])
        assert clip_resp.status_code == 200
        assert clip_resp.headers["content-type"] == "audio/mpeg"
        assert "immutable" in clip_resp.headers.get("cache-control", "")
        assert len(clip_resp.content) == first["size_bytes"]

        # Reject path traversal & non-mp3 extensions
        assert client.get("/api/audio/clip/..%2Fconfig.json").status_code == 404
        assert client.get("/api/audio/clip/not_an_mp3.txt").status_code == 404
        assert client.get("/api/audio/clip/missing_clip_xyz.mp3").status_code == 404


def test_smart_cloud_tts_auto_failover_circuit_breaker(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """When Edge raises 403/429, circuit trips and auto-fails over to AWS (EN) & Azure (NE)."""
    edge_failover_circuit.reset()
    calls: list[tuple[str, str]] = []

    fake_creds = ProviderCredentials(
        aws_access_key_id="AKIAFAKEKEY",
        aws_secret_access_key="FAKESECRET",
        aws_region="us-east-1",
        azure_speech_key="FAKEAZUREKEY",
        azure_speech_region="centralindia",
        gemini_api_key="FAKEGEMINIKEY",
    )

    async def fake_synth_raw(
        text: str,
        lang: str,
        provider: str,
        voice: str,
        rate_scale: float,
        is_cue: bool,
        creds: ProviderCredentials,
        out_dir: Path,
    ) -> Path:
        calls.append((provider, lang))
        if provider == "edge":
            raise RuntimeError("Edge TTS HTTP 403 Forbidden / 429 rate limited")
        # Write a real tiny valid 0.35s 24kHz PCM WAV so FFmpeg masters a genuine MP3
        out_wav = out_dir / f"mock_{provider}.wav"
        pcm_bytes_to_wav(b"\x10\x04" * 8400, out_wav, sample_rate=24000)
        return out_wav

    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "failover.db")
    storage.init_db()
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", tmp_path)
    monkeypatch.setattr(synthesizer, "load_credentials", lambda: fake_creds)
    monkeypatch.setattr(synthesizer, "synthesize_raw_clip", fake_synth_raw)

    en_ev = DictationEvent(
        id="evt_fb_en",
        index=0,
        kind="chunk",
        language="en",
        text="Phase7 failover test alpha unique phrase 918273.",
        spans=[LanguageSpan(lang="en", text="Phase7 failover test alpha unique phrase 918273.")],
        audio_key="ak_failover_en_test",
    )
    ne_ev = DictationEvent(
        id="evt_fb_ne",
        index=1,
        kind="chunk",
        language="ne",
        text="फेलओभर परीक्षण ९१८२७३ नेपाली वाक्य।",
        spans=[LanguageSpan(lang="ne", text="फेलओभर परीक्षण ९१८२७३ नेपाली वाक्य।")],
        audio_key="ak_failover_ne_test",
    )
    cfg = DictationSettings(provider="edge", auto_failover=True, audio_quality="low_data")

    try:
        with TestClient(app) as client:
            # 1. English event: Edge fails -> trips circuit -> fails over to AWS Polly
            r_en = client.post(
                "/api/audio/event",
                json={"event": en_ev.model_dump(), "settings": cfg.model_dump()},
            )
            assert r_en.status_code == 200
            assert r_en.headers["x-studywhisper-provider"] == "aws"
            assert r_en.headers["x-studywhisper-failover"] == "1"
            assert r_en.headers["x-studywhisper-audio-key"] == "ak_failover_en_test"
            assert "immutable" in r_en.headers.get("cache-control", "")
            assert edge_failover_circuit.is_open is True
            assert ("edge", "en") in calls and ("aws", "en") in calls

            # 2. Nepali event while circuit is open: skips Edge completely -> goes straight to Azure
            calls.clear()
            r_ne = client.post(
                "/api/audio/event",
                json={"event": ne_ev.model_dump(), "settings": cfg.model_dump()},
            )
            assert r_ne.status_code == 200
            assert r_ne.headers["x-studywhisper-provider"] == "azure"
            assert r_ne.headers["x-studywhisper-failover"] == "1"
            assert ("edge", "ne") not in calls
            assert ("azure", "ne") in calls
    finally:
        edge_failover_circuit.reset()


@pytest.mark.asyncio
async def test_sse_anti_buffering_headers_and_gzip_compression():
    """GZip compresses large JSON timelines while SSE /api/remote/stream stays unbuffered & uncompressed."""
    # 1. Verify GZip on large JSON response (/api/timeline)
    with TestClient(app) as client:
        r_tl = client.post(
            "/api/timeline",
            json={"text": MULTI_QUESTION_SET_SAMPLE},
            headers={"Accept-Encoding": "gzip"},
        )
        assert r_tl.status_code == 200
        assert r_tl.headers.get("content-encoding") == "gzip"

    # 2. Verify SSE stream headers (anti-buffering + NOT gzipped even when Accept-Encoding: gzip)
    sent_messages: list[dict] = []
    got_connected = asyncio.Event()
    disconnect_ev = asyncio.Event()
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/api/remote/stream",
        "raw_path": b"/api/remote/stream",
        "query_string": b"",
        "headers": [(b"accept-encoding", b"gzip, deflate")],
        "client": ("127.0.0.1", 50001),
        "server": ("127.0.0.1", 8765),
    }

    async def receive():
        await disconnect_ev.wait()
        return {"type": "http.disconnect"}

    async def send(msg):
        sent_messages.append(msg)
        if msg["type"] == "http.response.body" and b": connected" in msg.get("body", b""):
            got_connected.set()

    task = asyncio.create_task(app(scope, receive, send))
    try:
        await asyncio.wait_for(got_connected.wait(), timeout=3.0)
    finally:
        disconnect_ev.set()
        try:
            await asyncio.wait_for(task, timeout=2.0)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    start_msg = next(m for m in sent_messages if m["type"] == "http.response.start")
    headers_dict = {k.decode().lower(): v.decode() for k, v in start_msg["headers"]}
    assert "text/event-stream" in headers_dict["content-type"]
    assert "no-transform" in headers_dict.get("cache-control", "")
    assert headers_dict.get("x-accel-buffering") == "no"
    assert headers_dict.get("content-encoding") != "gzip"


def test_deploy_pack_files_exist_and_valid():
    """All Docker, Caddy, Lightsail, GitHub Actions, and documentation deploy files exist and are valid."""
    required = {
        "Dockerfile": [
            "node:22-slim AS frontend-builder",
            '--max-old-space-size=512',
            "COPY --from=frontend-builder /web /app/web",
            "python:3.13-slim",
            "ffmpeg",
            "HEALTHCHECK",
            "EXPOSE 8765",
            "USER studywhisper",
        ],
        ".dockerignore": [".venv", "data", ".pytest_cache", "__pycache__", "frontend/node_modules", "frontend/.vite"],
        ".gitignore": ["frontend/node_modules/", "frontend/.vite/"],
        "docker-compose.yml": ["caddy:2-alpine", "./data:/app/data", "Caddyfile", "restart: unless-stopped"],
        "Caddyfile": ["{$DOMAIN:localhost}", "/api/remote/stream", "flush_interval -1", "encode zstd gzip"],
        ".env.example": ["DOMAIN=", "STUDYWHISPER_PIN=", "STUDYWHISPER_SHORTCUT_TOKEN=", "AWS_ACCESS_KEY_ID="],
        "deploy/setup_lightsail.sh": ["#!/usr/bin/env bash", "/swapfile", "docker-compose-plugin", "ufw allow 443"],
        "deploy/update.sh": ["#!/usr/bin/env bash", "git pull", "docker compose build", "docker compose up -d"],
        ".github/workflows/deploy.yml": ["LIGHTSAIL_HOST", "LIGHTSAIL_SSH_KEY", "deploy/update.sh"],
        "DEPLOY_AWS_LIGHTSAIL.md": ["Lightsail", "Cloudflare", "Full (strict)", "Pack for School", "--max-old-space-size=512"],
    }
    for rel_path, tokens in required.items():
        fpath = ROOT_DIR / rel_path
        assert fpath.exists(), f"Missing deploy file: {rel_path}"
        raw_bytes = fpath.read_bytes()
        text = raw_bytes.decode("utf-8")
        assert len(text.strip()) > 30
        for tok in tokens:
            assert tok in text, f"Expected {tok!r} in {rel_path}"
        # Shell scripts must use LF line endings for Linux servers
        if rel_path.endswith(".sh"):
            assert b"\r\n" not in raw_bytes, f"{rel_path} must use LF (not CRLF) line endings"
