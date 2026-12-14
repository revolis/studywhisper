"""Phase 9 tests: Apple Notes-first empty DB, additive migration, per-note settings, generate & prewarm lifecycle, and sample import."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from studywhisper import storage
from studywhisper.samples import SHORT_BILINGUAL_DEMO
from studywhisper.server import app


def test_fresh_db_starts_empty_and_legacy_db_migrates_cleanly(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """Fresh SQLite DB has 0 auto-seeded starter notes; legacy DB upgrades additively."""
    # 1. Fresh DB must have 0 notes
    fresh_db = tmp_path / "fresh_library.db"
    monkeypatch.setattr(storage, "DB_FILE", fresh_db)
    storage.init_db()
    assert storage.list_notes() == []

    with TestClient(app) as client:
        res = client.get("/api/library")
        assert res.status_code == 200
        assert res.json() == {"notes": []}

    # 2. Legacy DB (without Phase 9 columns) must migrate seamlessly via ALTER TABLE
    legacy_db = tmp_path / "legacy_library.db"
    conn = sqlite3.connect(str(legacy_db))
    conn.execute(
        """
        CREATE TABLE notes (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            language TEXT NOT NULL DEFAULT 'en',
            raw_text TEXT NOT NULL,
            settings_json TEXT NOT NULL DEFAULT '{}',
            last_event_index INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        INSERT INTO notes (id, title, language, raw_text, settings_json, last_event_index, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "legacy_note_1",
            "Legacy Exam Note",
            "en",
            "Q1. What is Marketing?\nAns: Marketing creates customer value.",
            "{}",
            4,
            "2026-01-01T00:00:00+00:00",
            "2026-01-01T00:00:00+00:00",
        ),
    )
    conn.commit()
    conn.close()

    monkeypatch.setattr(storage, "DB_FILE", legacy_db)
    storage.init_db()

    listed = storage.list_notes()
    assert len(listed) == 1
    assert listed[0]["id"] == "legacy_note_1"
    assert listed[0]["script_status"] == "not_generated"
    assert listed[0]["generated_at"] == ""
    assert "generated_timeline" not in listed[0]

    fetched = storage.get_note("legacy_note_1")
    assert fetched is not None
    assert fetched["generated_timeline"] is None
    assert fetched["last_event_index"] == 4


def test_multiple_notes_keep_independent_per_note_settings(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """Each saved note owns and preserves its own independent DictationSettings."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "multi_notes.db")

    with TestClient(app) as client:
        note_a = client.post(
            "/api/library",
            json={
                "title": "Nepali Deep Memorize",
                "raw_text": "प्रश्न १: व्यक्तिगत बिक्री भनेको के हो?\nउत्तर: प्रत्यक्ष भेटघाट।",
                "language": "ne",
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 5,
                    "voice_ne": "ne-NP-SagarNeural",
                },
            },
        ).json()

        note_b = client.post(
            "/api/library",
            json={
                "title": "English Q&A 2026",
                "raw_text": "Q1. What is MIS?\nAns: A system for marketing decisions.",
                "language": "en",
                "settings": {
                    "study_mode": "understand_and_dictate",
                    "chunk_repeat_count": 3,
                    "voice_en": "en-IN-NeerjaNeural",
                },
            },
        ).json()

        # Update ONLY Note A's settings via PATCH /api/library/{id}/settings
        patch_a = client.patch(
            f"/api/library/{note_a['id']}/settings",
            json={
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 7,
                    "voice_ne": "ne-NP-SagarNeural",
                }
            },
        )
        assert patch_a.status_code == 200
        a_updated = patch_a.json()
        assert a_updated["settings"]["chunk_repeat_count"] == 7
        assert a_updated["settings"]["voice_ne"] == "ne-NP-SagarNeural"

        # Note B's independent settings must remain completely untouched
        b_fetched = client.get(f"/api/library/{note_b['id']}").json()
        assert b_fetched["settings"]["chunk_repeat_count"] == 3
        assert b_fetched["settings"]["study_mode"] == "understand_and_dictate"
        assert b_fetched["settings"]["voice_en"] == "en-IN-NeerjaNeural"

        # Updating Note B's title via POST /api/library without passing `settings` preserves its settings
        b_renamed = client.post(
            "/api/library",
            json={
                "id": note_b["id"],
                "title": "English Q&A 2026 (Final)",
                "raw_text": b_fetched["raw_text"],
                "language": "en",
            },
        ).json()
        assert b_renamed["title"] == "English Q&A 2026 (Final)"
        assert b_renamed["settings"]["chunk_repeat_count"] == 3
        assert b_renamed["settings"]["voice_en"] == "en-IN-NeerjaNeural"

        # Unknown note_id returns 404
        assert client.patch("/api/library/missing_id/settings", json={"settings": {}}).status_code == 404


def test_script_status_lifecycle_generate_prewarm_stale_and_regenerate(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """Verify full lifecycle: not_generated -> ready (with prewarmed clips) -> ephemeral stays ready -> settings change marks stale -> regenerate marks ready."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "lifecycle.db")

    with TestClient(app) as client:
        # 1. Newly created note starts as not_generated with no persisted timeline
        created = client.post(
            "/api/library",
            json={
                "title": "Bilingual Lifecycle Note",
                "raw_text": SHORT_BILINGUAL_DEMO,
                "language": "ne",
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 2,
                    "audio_quality": "low_data",
                },
            },
        ).json()
        nid = created["id"]
        assert created["script_status"] == "not_generated"
        assert created["generated_timeline"] is None
        assert created["question_count"] == 2

        # list_notes omits heavy generated_timeline blob
        listed0 = client.get("/api/library").json()["notes"]
        assert len(listed0) == 1
        assert "generated_timeline" not in listed0[0]
        assert listed0[0]["script_status"] == "not_generated"

        # 2. Generate Script & Voice (with live audio prewarm)
        gen1 = client.post(
            f"/api/library/{nid}/generate",
            json={"prewarm_audio": True},
        )
        assert gen1.status_code == 200
        g1 = gen1.json()
        assert g1["ok"] is True
        assert g1["note"]["script_status"] == "ready"
        assert g1["note"]["generated_at"] != ""
        assert g1["note"]["question_count"] == 2
        assert g1["note"]["chunk_count"] > 0
        assert g1["note"]["estimated_sec"] > 0
        assert "generated_timeline" not in g1["note"]
        assert len(g1["timeline"]["events"]) > 10
        assert g1["prewarmed_clips"] > 0
        assert g1["total_bytes"] > 5000

        # GET /api/library/{id} returns full persisted generated_timeline + ready status
        fetched1 = client.get(f"/api/library/{nid}").json()
        assert fetched1["script_status"] == "ready"
        assert fetched1["generated_timeline"] is not None
        assert len(fetched1["generated_timeline"]["events"]) == len(g1["timeline"]["events"])

        # GET /api/library stays lightweight (no generated_timeline) and shows ready
        listed1 = client.get("/api/library").json()["notes"]
        assert listed1[0]["script_status"] == "ready"
        assert listed1[0]["chunk_count"] == g1["note"]["chunk_count"]
        assert "generated_timeline" not in listed1[0]

        # 3. Ephemeral changes (question_selection / writing_speed_multiplier) MUST keep script_status == "ready"
        ephemeral = client.patch(
            f"/api/library/{nid}/settings",
            json={
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 2,
                    "audio_quality": "low_data",
                    "writing_speed_multiplier": 1.4,
                    "question_selection": {"mode": "from", "start_question": "2"},
                }
            },
        ).json()
        assert ephemeral["script_status"] == "ready"

        # 4. Changing generation-affecting setting (chunk_repeat_count 2 -> 5) marks script_status == "stale"
        stale_settings = client.patch(
            f"/api/library/{nid}/settings",
            json={
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 5,
                    "audio_quality": "low_data",
                }
            },
        ).json()
        assert stale_settings["script_status"] == "stale"
        assert stale_settings["generated_timeline"] is not None  # Previous script preserved until re-gen

        # 5. Re-generating transitions back to "ready" with 5x repeat events (4 repeats per eligible chunk)
        gen2 = client.post(
            f"/api/library/{nid}/generate",
            json={"prewarm_audio": False},
        )
        assert gen2.status_code == 200
        g2 = gen2.json()
        assert g2["note"]["script_status"] == "ready"
        assert g2["prewarmed_clips"] == 0
        first_chunk = next(
            e for e in g2["timeline"]["events"] if e["kind"] == "chunk" and e["word_count"] >= 2
        )
        reps = [
            e
            for e in g2["timeline"]["events"]
            if e["kind"] == "chunk_repeat" and e["text"] == first_chunk["text"]
        ]
        assert len(reps) == 4  # 1 main + 4 soft repeats = 5x total

        # 6. Editing note raw_text preserves old timeline while marking script_status == "stale"
        edited = client.post(
            "/api/library",
            json={
                "id": nid,
                "title": "Bilingual Lifecycle Note",
                "raw_text": SHORT_BILINGUAL_DEMO + "\nExtra revision point.",
                "language": "ne",
            },
        ).json()
        assert edited["script_status"] == "stale"
        assert edited["generated_timeline"] is not None

        # Missing note_id on generate returns 404
        assert client.post("/api/library/does_not_exist/generate").status_code == 404


def test_import_sample_as_saved_note(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """POST /api/library/from-sample/{sample_id} creates a fresh saved Note with default Neerja/Hemkala/3x settings."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "sample_import.db")

    with TestClient(app) as client:
        # 1. Import short_bilingual with no JSON body
        r1 = client.post("/api/library/from-sample/short_bilingual")
        assert r1.status_code == 200
        n1 = r1.json()
        assert n1["script_status"] == "not_generated"
        assert n1["generated_timeline"] is None
        assert n1["question_count"] == 2
        assert n1["settings"]["voice_en"] == "en-IN-NeerjaNeural"
        assert n1["settings"]["voice_ne"] == "ne-NP-HemkalaNeural"
        assert n1["settings"]["chunk_repeat_count"] == 3

        # 2. Import multi_question_set with custom title
        r2 = client.post(
            "/api/library/from-sample/multi_question_set",
            json={"title": "My 15-Q Marketing Exam Set"},
        )
        assert r2.status_code == 200
        n2 = r2.json()
        assert n2["title"] == "My 15-Q Marketing Exam Set"
        assert n2["question_count"] == 15
        assert n2["script_status"] == "not_generated"

        # Both exist independently in /api/library
        all_notes = client.get("/api/library").json()["notes"]
        assert {n["id"] for n in all_notes} == {n1["id"], n2["id"]}

        # Unknown sample_id -> 404
        assert client.post("/api/library/from-sample/unknown_sample").status_code == 404
