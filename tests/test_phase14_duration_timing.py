"""Phase 14 tests: Scoped question durations, instant settings duration refresh, /api/estimate & cache-only sync."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import studywhisper.server as server_mod
import studywhisper.storage as storage
from studywhisper.server import app

FIVE_Q_NOTE = """
Q.No. 1. What is customer value?
Customer value refers to the difference between total benefits received by a customer and total costs incurred in obtaining a product.

Q.No. 2. What is customer satisfaction?
Customer satisfaction is the degree to which perceived product performance meets or exceeds buyer expectations.

Q.No. 3. What is microenvironment?
The microenvironment consists of actors close to the company that affect its ability to serve its customers effectively.

Q.No. 4. What is marketing information system?
A marketing information system collects, analyzes, and distributes timely marketing data to managers for effective decision-making.

Q.No. 5. What is retailing?
Retailing includes all business activities involved in selling goods or services directly to final consumers for personal use.
""".strip()


def test_estimate_endpoint_and_subset_duration_isolation():
    """Selecting 3 of 5 questions reports ONLY the 3-question time, and 3x -> 2x & faster speed drop time immediately."""
    with TestClient(app) as client:
        # 1. Full 5-question note at 3x repeat
        r_all_3x = client.post(
            "/api/estimate",
            json={
                "text": FIVE_Q_NOTE,
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 3,
                    "writing_speed_multiplier": 1.0,
                    "question_selection": {"mode": "all"},
                },
            },
        )
        assert r_all_3x.status_code == 200
        d_all_3x = r_all_3x.json()
        assert d_all_3x["question_count"] == 5
        assert d_all_3x["active_question_count"] == 5
        assert d_all_3x["estimated_total_sec"] > 0

        # 2. Only 3 selected questions (Q1, Q3, Q5) at 3x repeat — strictly less than full note
        sel_3q = {
            "mode": "custom",
            "expression": "1, 3, 5",
            "continue_after_custom": False,
        }
        r_3q_3x = client.post(
            "/api/estimate",
            json={
                "text": FIVE_Q_NOTE,
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 3,
                    "writing_speed_multiplier": 1.0,
                    "question_selection": sel_3q,
                },
            },
        )
        assert r_3q_3x.status_code == 200
        d_3q_3x = r_3q_3x.json()
        assert d_3q_3x["question_count"] == 5
        assert d_3q_3x["active_question_count"] == 3
        assert 0 < d_3q_3x["estimated_total_sec"] < d_all_3x["estimated_total_sec"] * 0.8

        # 3. Same 3 questions changed from 3x repeat -> 2x repeat: time must drop cleanly
        r_3q_2x = client.post(
            "/api/estimate",
            json={
                "text": FIVE_Q_NOTE,
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 2,
                    "writing_speed_multiplier": 1.0,
                    "question_selection": sel_3q,
                },
            },
        )
        assert r_3q_2x.status_code == 200
        d_3q_2x = r_3q_2x.json()
        assert d_3q_2x["active_question_count"] == 3
        assert 0 < d_3q_2x["estimated_total_sec"] < d_3q_3x["estimated_total_sec"]

        # 4. Same 3 questions at 2x repeat with faster writing speed (1.5x): time drops further
        r_3q_2x_fast = client.post(
            "/api/estimate",
            json={
                "text": FIVE_Q_NOTE,
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 2,
                    "writing_speed_multiplier": 1.5,
                    "question_selection": sel_3q,
                },
            },
        )
        assert r_3q_2x_fast.status_code == 200
        d_3q_2x_fast = r_3q_2x_fast.json()
        assert 0 < d_3q_2x_fast["estimated_total_sec"] < d_3q_2x["estimated_total_sec"]

        # 5. Full /api/timeline for the 3-question subset matches /api/estimate identically
        tl_3q = client.post(
            "/api/timeline",
            json={
                "text": FIVE_Q_NOTE,
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 2,
                    "writing_speed_multiplier": 1.0,
                    "question_selection": sel_3q,
                },
            },
        ).json()
        assert len(tl_3q["active_questions"]) == 3
        assert tl_3q["estimated_total_sec"] == d_3q_2x["estimated_total_sec"]


def test_settings_update_immediately_refreshes_note_duration(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """Changing repeat (3x -> 2x) or writing speed updates SQLite estimated_sec immediately on Frontpage."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "duration_refresh.db")

    with TestClient(app) as client:
        created = client.post(
            "/api/library",
            json={
                "title": "Marketing 5 Qs",
                "raw_text": FIVE_Q_NOTE,
                "language": "en",
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 3,
                    "writing_speed_multiplier": 1.0,
                },
            },
        ).json()
        nid = created["id"]
        assert created["script_status"] == "not_generated"

        # Generate initial 3x script
        g3 = client.post(
            f"/api/library/{nid}/generate",
            json={"prewarm_audio": False},
        ).json()
        assert g3["note"]["script_status"] == "ready"
        est_3x = g3["note"]["estimated_sec"]
        assert est_3x > 60

        # PATCH settings: 3x -> 2x repeat immediately lowers estimated_sec in DB & GET /api/library
        p2 = client.patch(
            f"/api/library/{nid}/settings",
            json={
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 2,
                    "writing_speed_multiplier": 1.0,
                }
            },
        ).json()
        assert p2["script_status"] == "stale"
        est_2x = p2["estimated_sec"]
        assert 0 < est_2x < est_3x

        listed = client.get("/api/library").json()["notes"]
        assert listed[0]["estimated_sec"] == est_2x

        # Re-generate at 2x -> ready with exact est_2x
        g2 = client.post(
            f"/api/library/{nid}/generate",
            json={"prewarm_audio": False},
        ).json()
        assert g2["note"]["script_status"] == "ready"
        assert g2["note"]["estimated_sec"] == est_2x

        # Ephemeral writing_speed_multiplier 1.0 -> 1.5 keeps ready AND lowers estimated_sec immediately
        p_fast = client.patch(
            f"/api/library/{nid}/settings",
            json={
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 2,
                    "writing_speed_multiplier": 1.5,
                }
            },
        ).json()
        assert p_fast["script_status"] == "ready"
        assert 0 < p_fast["estimated_sec"] < est_2x


def test_only_if_cached_generation_syncs_repeat_without_synthesizing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """`only_if_cached=True` fast-completes when all clips are cached (3x -> 2x) and skips cleanly when uncached."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "cache_sync.db")

    fake_clip = tmp_path / "cached_clip.mp3"
    fake_clip.write_bytes(b"ID3" + b"\x00" * 256)

    def _fake_cached_path(ev: Any, settings: Any, creds: Any = None):
        # Pretend Neerja clips are 100% cached, while Jenny clips are uncached
        if settings.voice_en == "en-IN-NeerjaNeural":
            return fake_clip
        return None

    monkeypatch.setattr(server_mod, "get_event_cached_clip_path", _fake_cached_path)

    with TestClient(app) as client:
        created = client.post(
            "/api/library",
            json={
                "title": "Cache Sync Note",
                "raw_text": FIVE_Q_NOTE,
                "language": "en",
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 3,
                    "voice_en": "en-IN-NeerjaNeural",
                },
            },
        ).json()
        nid = created["id"]

        # 1. Generate at 3x (all cached -> instant completion)
        r1 = client.post(
            f"/api/library/{nid}/generate/start",
            json={"prewarm_audio": True},
        ).json()
        assert r1["status"] == "completed"
        assert r1["note"]["script_status"] == "ready"
        est_3x = r1["note"]["estimated_sec"]

        # 2. Switch 3x -> 2x with only_if_cached=True -> stays ready & drops estimated_sec immediately!
        r2 = client.post(
            f"/api/library/{nid}/generate/start",
            json={
                "prewarm_audio": True,
                "only_if_cached": True,
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 2,
                    "voice_en": "en-IN-NeerjaNeural",
                },
            },
        ).json()
        assert r2.get("skipped_uncached") is not True
        assert r2["status"] == "completed"
        assert r2["note"]["script_status"] == "ready"
        assert r2["note"]["settings"]["chunk_repeat_count"] == 2
        assert 0 < r2["note"]["estimated_sec"] < est_3x

        # 3. Attempt uncached voice with only_if_cached=True -> skips cleanly without mutating DB note!
        r3 = client.post(
            f"/api/library/{nid}/generate/start",
            json={
                "prewarm_audio": True,
                "only_if_cached": True,
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 2,
                    "voice_en": "en-US-JennyNeural",
                },
            },
        ).json()
        assert r3["ok"] is True
        assert r3["skipped_uncached"] is True
        assert r3["remaining"] > 0

        # Saved note stays untouched at Neerja + ready
        note_after = client.get(f"/api/library/{nid}").json()
        assert note_after["script_status"] == "ready"
        assert note_after["settings"]["voice_en"] == "en-IN-NeerjaNeural"
