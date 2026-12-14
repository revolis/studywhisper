"""Phase 16 Sprint B tests: Auth/CORS/IP hardening, Gemini v1beta TTS, SQLite WAL+gzip, slim list, backup/restore, LRU cache, export cancel/delete, and MP3 ID3v2 chapters."""

from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import types as pytypes
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request
from starlette.responses import Response

from studywhisper import audio, auth, config, providers, server, storage, synthesizer
from studywhisper.config import ProviderCredentials
from studywhisper.models import DictationSettings


def _make_request(headers: dict[str, str], scheme: str = "http", client_host: str = "127.0.0.1") -> Request:
    raw_headers = [(k.lower().encode("latin-1"), v.encode("latin-1")) for k, v in headers.items()]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": scheme,
        "path": "/api/auth/login",
        "raw_path": b"/api/auth/login",
        "query_string": b"",
        "headers": raw_headers,
        "client": (client_host, 54321),
        "server": ("testserver", 443 if scheme == "https" else 8765),
    }
    return Request(scope)


def test_security_client_ip_spoofing_global_rate_limit_cookie_and_health_warning(tmp_path, monkeypatch):
    """Spoofed XFF is ignored, global PIN limiter caps distributed attacks, cookies match HTTPS, and health warns when public+unprotected."""
    # 1. Rightmost X-Forwarded-For hop wins over spoofable leftmost IP
    req_xff = _make_request({"X-Forwarded-For": "1.2.3.4, 203.0.113.55"})
    assert auth.get_client_ip(req_xff) == "203.0.113.55"

    # 2. X-Real-IP beats X-Forwarded-For; CF-Connecting-IP beats both
    req_real = _make_request({"X-Forwarded-For": "1.2.3.4, 10.0.0.2", "X-Real-IP": "198.51.100.12"})
    assert auth.get_client_ip(req_real) == "198.51.100.12"
    req_cf = _make_request(
        {
            "X-Forwarded-For": "1.2.3.4",
            "X-Real-IP": "198.51.100.12",
            "CF-Connecting-IP": "192.0.2.77",
        }
    )
    assert auth.get_client_ip(req_cf) == "192.0.2.77"

    # 3. Global rate limit triggers across distinct IPs
    limiter = auth.LoginRateLimiter(max_attempts=5, window_sec=60.0, global_max_attempts=12, global_window_sec=300.0)
    for idx in range(12):
        limiter.record_failure(f"203.0.113.{idx + 1}")
    assert limiter.is_rate_limited("198.51.100.99") is True

    # 4. clear_session_cookie mirrors Secure, HttpOnly, SameSite=lax on HTTPS
    https_req = _make_request({"X-Forwarded-Proto": "https"})
    resp_https = Response()
    auth.clear_session_cookie(resp_https, https_req)
    cookie_hdr = resp_https.headers.get("set-cookie", "")
    assert "HttpOnly" in cookie_hdr
    assert "SameSite=lax" in cookie_hdr
    assert "Secure" in cookie_hdr

    http_req = _make_request({})
    resp_http = Response()
    auth.clear_session_cookie(resp_http, http_req)
    http_hdr = resp_http.headers.get("set-cookie", "")
    assert "HttpOnly" in http_hdr
    assert "Secure" not in http_hdr

    # 5. GET /api/health public_unprotected_warning + Cache-Control headers on /, /sw.js, and /assets/*
    monkeypatch.setattr(config, "CONFIG_FILE", tmp_path / "cfg.json")
    monkeypatch.delenv("STUDYWHISPER_PIN", raising=False)
    monkeypatch.setenv("STUDYWHISPER_PUBLIC_URL", "https://study.example.com")

    with TestClient(server.app) as client:
        h_warn = client.get("/api/health").json()
        assert h_warn["public_unprotected_warning"] is True

        monkeypatch.setenv("STUDYWHISPER_PIN", "1357")
        h_safe = client.get("/api/health").json()
        assert h_safe["public_unprotected_warning"] is False

        monkeypatch.delenv("STUDYWHISPER_PIN", raising=False)
        monkeypatch.setenv("STUDYWHISPER_PUBLIC_URL", "http://192.168.1.40:8765")
        h_lan = client.get("/api/health").json()
        assert h_lan["public_unprotected_warning"] is False

        # Cache-Control headers on / and /sw.js
        root_r = client.get("/")
        if root_r.status_code == 200:
            assert "no-cache" in root_r.headers.get("cache-control", "")
            assert "must-revalidate" in root_r.headers.get("cache-control", "")
        sw_r = client.get("/sw.js")
        if sw_r.status_code == 200:
            assert "no-cache" in sw_r.headers.get("cache-control", "")
            assert "must-revalidate" in sw_r.headers.get("cache-control", "")

        # Hashed asset under /assets/* returns immutable 1-year cache header
        probe_asset = server.ASSETS_DIR / "_phase16_probe_abc123.js"
        probe_asset.write_text("console.log('ok');", encoding="utf-8")
        try:
            asset_r = client.get("/assets/_phase16_probe_abc123.js")
            assert asset_r.status_code == 200
            cc = asset_r.headers.get("cache-control", "")
            assert "max-age=31536000" in cc and "immutable" in cc
        finally:
            probe_asset.unlink(missing_ok=True)


@pytest.mark.asyncio
async def test_gemini_tts_v1beta_config_and_failover_error_preservation(tmp_path, monkeypatch):
    """Gemini TTS pins v1beta HttpOptions with valid SpeechConfig, and double failover preserves primary error."""
    model, http_opts, gen_cfg = providers.build_gemini_tts_request_options(
        voice="Leda",
        model="gemini-2.5-flash-preview-tts",
    )
    assert model == "gemini-2.5-flash-preview-tts"
    assert http_opts.api_version == "v1beta"
    assert gen_cfg.response_modalities == ["AUDIO"]
    assert gen_cfg.speech_config.voice_config.prebuilt_voice_config.voice_name == "Leda"

    # Mock google.genai.Client to verify _synth_gemini passes api_version='v1beta' and writes WAV
    captured: dict[str, Any] = {}

    class _FakePart:
        inline_data = pytypes.SimpleNamespace(data=b"\x00\x01" * 1600)

    class _FakeModels:
        def generate_content(self, *, model: str, contents: str, config: Any):
            captured["model"] = model
            captured["contents"] = contents
            captured["config"] = config
            return pytypes.SimpleNamespace(
                candidates=[pytypes.SimpleNamespace(content=pytypes.SimpleNamespace(parts=[_FakePart()]))]
            )

    class _FakeClient:
        def __init__(self, *, api_key: str, http_options: Any = None):
            captured["api_key"] = api_key
            captured["http_options"] = http_options
            self.models = _FakeModels()

    from google import genai as real_genai

    monkeypatch.setattr(real_genai, "Client", _FakeClient)

    out_wav = await providers._synth_gemini(
        text="Customer value drives loyalty.",
        lang="en",
        voice="Aoede",
        rate_scale=0.90,
        is_cue=False,
        creds=ProviderCredentials(gemini_api_key="AIza_fake_key"),
        out_dir=tmp_path,
    )
    assert out_wav.exists() and out_wav.read_bytes()[:4] == b"RIFF"
    assert captured["http_options"].api_version == "v1beta"
    assert captured["config"].speech_config.voice_config.prebuilt_voice_config.voice_name == "Aoede"

    # Verify primary Edge error is preserved when failover also fails
    clips_dir = tmp_path / "clips_err"
    clips_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)
    providers.edge_failover_circuit.reset()

    async def always_fail(*, provider: str, **_kwargs):
        if provider == "edge":
            raise RuntimeError("Edge socket timeout")
        raise RuntimeError("Gemini quota exhausted")

    monkeypatch.setattr(synthesizer, "synthesize_raw_clip", always_fail)
    try:
        with pytest.raises(RuntimeError) as exc_info:
            await synthesizer.synthesize_span_cached_meta(
                text="Test error preservation",
                lang="en",
                settings=DictationSettings(provider="edge", auto_failover=True),
                rate_scale=0.90,
                volume_db=0.0,
                is_cue=False,
                creds=ProviderCredentials(gemini_api_key="AIza_fake_key"),
            )
        msg = str(exc_info.value)
        assert "Edge socket timeout" in msg
        assert "Gemini quota exhausted" in msg
    finally:
        providers.edge_failover_circuit.reset()


def test_sqlite_wal_gzip_timelines_slim_list_and_backup_restore(tmp_path, monkeypatch):
    """SQLite runs WAL, gzips generated timelines transparently, supports ?slim=1, and roundtrips backup/restore."""
    db_path = tmp_path / "sprint_b_main.db"
    monkeypatch.setattr(storage, "DB_FILE", db_path)
    storage.init_db()

    # 1. Confirm WAL mode active
    with storage._connect() as conn:
        mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        assert str(mode).lower() == "wal"

    sample_text = (
        "## Q1. What is financial management? (5 Marks)\n"
        "**Financial management** deals with planning, organizing, directing, and controlling financial activities.\n\n"
        "## Q2. What is time value of money? (5 Marks)\n"
        "Money available today is worth more than the same amount in the future due to its earning capacity."
    )

    with TestClient(server.app) as client:
        # Create note + custom category + generate + update study progress
        saved = client.post(
            "/api/library",
            json={
                "title": "Corporate Finance Set",
                "raw_text": sample_text,
                "language": "en",
                "category": "Finance Exam",
                "color": "teal",
                "pinned": True,
            },
        ).json()
        nid = saved["id"]

        gen = client.post(f"/api/library/{nid}/generate", json={"prewarm_audio": False})
        assert gen.status_code == 200
        gen_tl = gen.json()["timeline"]

        # Verify raw SQLite column uses gz: prefix and shrinks meaningfully vs plain JSON
        with sqlite3.connect(str(db_path)) as raw_conn:
            stored_blob = raw_conn.execute(
                "SELECT generated_timeline_json FROM notes WHERE id = ?",
                (nid,),
            ).fetchone()[0]
        plain_len = len(json.dumps(gen_tl, ensure_ascii=False))
        assert stored_blob.startswith("gz:")
        assert len(stored_blob) < plain_len * 0.45

        # Verify GET /api/library/{id} decompresses transparently
        fetched = client.get(f"/api/library/{nid}").json()
        assert fetched["script_status"] == "ready"
        assert len(fetched["generated_timeline"]["events"]) == len(gen_tl["events"])

        # Persist progress & flags
        client.patch(
            f"/api/library/{nid}/study-progress",
            json={
                "last_event_index": 12,
                "last_question_id": "q_002",
                "completed_question_ids": ["q_001"],
                "flagged_question_ids": ["q_002"],
            },
        )

        # Verify ?slim=1 omits raw_text while keeping snippet, text_signature, has_text & ready status
        slim_notes = client.get("/api/library?slim=1").json()["notes"]
        slim_item = next(n for n in slim_notes if n["id"] == nid)
        assert slim_item["raw_text"] == ""
        assert slim_item["has_text"] is True
        assert "Financial management" in slim_item["snippet"]
        assert "**" not in slim_item["snippet"]
        assert slim_item["text_signature"] == storage.compute_text_signature(sample_text)
        assert slim_item["script_status"] == "ready"

        # Default GET /api/library still includes full raw_text
        full_notes = client.get("/api/library").json()["notes"]
        full_item = next(n for n in full_notes if n["id"] == nid)
        assert full_item["raw_text"] == sample_text

        # Export backup JSON
        backup = client.get("/api/library/backup").json()
        assert backup["version"] == 1
        assert "Finance Exam" in backup["categories"]
        b_note = next(n for n in backup["notes"] if n["id"] == nid)
        assert "generated_timeline" not in b_note
        assert b_note["raw_text"] == sample_text
        assert b_note["completed_question_ids"] == ["q_001"]
        assert b_note["flagged_question_ids"] == ["q_002"]

        # Restore into a brand-new empty DB cleanly
        db_restored = tmp_path / "sprint_b_restored.db"
        monkeypatch.setattr(storage, "DB_FILE", db_restored)
        storage.init_db()

        res = client.post("/api/library/restore", json=backup)
        assert res.status_code == 200
        r_data = res.json()
        assert r_data["ok"] is True
        assert r_data["restored_notes"] == 1
        assert r_data["restored_categories"] >= 1

        restored_note = client.get(f"/api/library/{nid}").json()
        assert restored_note["title"] == "Corporate Finance Set"
        assert restored_note["raw_text"] == sample_text
        assert restored_note["category"] == "Finance Exam"
        assert restored_note["completed_question_ids"] == ["q_001"]
        assert restored_note["flagged_question_ids"] == ["q_002"]
        assert restored_note["last_question_id"] == "q_002"

        # Verify legacy uncompressed plain-JSON timeline rows still read cleanly
        plain_json = json.dumps(gen_tl, ensure_ascii=False)
        with sqlite3.connect(str(db_restored)) as raw_conn:
            raw_conn.execute(
                "UPDATE notes SET generated_timeline_json = ? WHERE id = ?",
                (plain_json, nid),
            )
        legacy_read = client.get(f"/api/library/{nid}").json()
        assert len(legacy_read["generated_timeline"]["events"]) == len(gen_tl["events"])


@pytest.mark.asyncio
async def test_storage_stats_lru_cache_prune_export_delete_and_cancel(tmp_path, monkeypatch):
    """Storage stats, LRU clip cache pruning, safe export deletion, and mid-flight export cancellation work cleanly."""
    clips_dir = tmp_path / "clips"
    exports_dir = tmp_path / "exports"
    db_file = tmp_path / "stats.db"
    clips_dir.mkdir(parents=True, exist_ok=True)
    exports_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)
    monkeypatch.setattr(synthesizer, "EXPORTS_DIR", exports_dir)
    monkeypatch.setattr(server, "CLIPS_DIR", clips_dir)
    monkeypatch.setattr(server, "EXPORTS_DIR", exports_dir)
    monkeypatch.setattr(storage, "DB_FILE", db_file)
    storage.init_db()

    # Create 4 fake MP3 clips (300 KB each = 1.2 MB) with staggered timestamps
    base_ts = 1_700_000_000.0
    clip_paths: list[Path] = []
    for idx in range(4):
        p = clips_dir / f"sp_clip_{idx}.mp3"
        p.write_bytes(b"ID3" + b"\x00" * (300 * 1024))
        os.utime(p, (base_ts + idx * 100, base_ts + idx * 100))
        clip_paths.append(p)

    # Touch clip_0 (cache hit) so clip_1 becomes the oldest LRU victim!
    synthesizer._touch_clip(clip_paths[0])

    # Create a fake exported MP3
    exp_file = exports_dir / "Sample_Export_20261214.mp3"
    exp_file.write_bytes(b"ID3" + b"\xaa" * 4096)

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        stats = (await client.get("/api/storage/stats")).json()
        assert stats["clip_count"] == 4
        assert stats["clip_bytes"] > 1_200_000
        assert stats["export_count"] == 1
        assert stats["db_bytes"] > 0
        assert stats["max_cache_mb"] == int(config.MAX_CLIP_CACHE_MB)

        # Prune down to 0.65 MB -> should evict 2 oldest untouched clips (clip_1 and clip_2), keeping clip_0 & clip_3!
        pruned = (await client.post("/api/storage/prune-cache", json={"max_mb": 0.65})).json()
        assert pruned["ok"] is True
        assert pruned["pruned_clips"] == 2
        assert pruned["freed_bytes"] > 600_000
        assert clip_paths[0].exists()  # Recently touched LRU hit preserved!
        assert clip_paths[3].exists()  # Newest clip preserved!
        assert not clip_paths[1].exists()
        assert not clip_paths[2].exists()

        # Delete exported MP3 + reject traversal
        assert (await client.delete("/api/exports/..%2Fsecret.mp3")).status_code == 404
        assert (await client.delete("/api/exports/not_a_real_file.mp3")).status_code == 404
        del_r = await client.delete(f"/api/exports/{exp_file.name}")
        assert del_r.status_code == 200 and del_r.json()["ok"] is True
        assert not exp_file.exists()

        # Export cancel mid-flight
        async def slow_export(*_args, cancel_event: asyncio.Event | None = None, **_kwargs):
            for _ in range(40):
                if cancel_event and cancel_event.is_set():
                    raise asyncio.CancelledError()
                await asyncio.sleep(0.02)
            return exports_dir / "never.mp3"

        monkeypatch.setattr(server, "export_timeline_to_mp3", slow_export)
        started = await client.post(
            "/api/export/start",
            json={"title": "Cancel Export Test", "text": "Q1. Test?\nAns: Short answer."},
        )
        assert started.status_code == 200
        s_data = started.json()
        assert s_data["status"] == "running"
        assert "percent" in s_data and "eta_sec" in s_data
        jid = s_data["job_id"]

        canc = await client.post(f"/api/export/cancel/{jid}")
        assert canc.status_code == 200
        assert canc.json()["ok"] is True
        assert canc.json()["status"] == "cancelled"
        await asyncio.sleep(0.05)
        assert (await client.get(f"/api/export/status/{jid}")).json()["status"] == "cancelled"
        assert (await client.post("/api/export/cancel/missing_export_99")).status_code == 404


def test_mp3_export_embeds_native_id3v2_question_chapters(tmp_path, monkeypatch):
    """stitch_sequence_to_mp3 embeds native FFMETADATA1 ID3v2 chapters per question verifiable via ffmpeg -i."""
    chimes_dir = tmp_path / "chimes"
    chimes_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(audio, "CHIMES_DIR", chimes_dir)

    q_chime = audio.get_chime_mp3("question", bitrate="96k")
    p_chime = audio.get_chime_mp3("point", bitrate="96k")
    out_mp3 = tmp_path / "chapters_test.mp3"

    audio.stitch_sequence_to_mp3(
        [
            ("chapter", "Q1 — What is customer value?"),
            ("clip", q_chime),
            ("silence", 0.35),
            ("clip", p_chime),
            ("silence", 0.25),
            ("chapter", "Q2 — What is brand equity?"),
            ("clip", q_chime),
            ("silence", 0.30),
            ("clip_vol", (p_chime, -1.8)),
        ],
        out_mp3,
        title="Chaptered Exam Notes",
        bitrate="96k",
    )
    assert out_mp3.exists() and out_mp3.stat().st_size > 1500

    # Inspect embedded chapters directly using FFmpeg
    probe = subprocess.run(
        [audio.get_ffmpeg_exe(), "-hide_banner", "-i", str(out_mp3)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    meta_out = probe.stderr
    assert "Chapter #0:0" in meta_out
    assert "Chapter #0:1" in meta_out
    assert "Q1 — What is customer value?" in meta_out
    assert "Q2 — What is brand equity?" in meta_out
