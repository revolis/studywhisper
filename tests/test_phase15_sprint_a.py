"""Phase 15 Sprint A tests: Per-question study progress, flagged Qs, dictate_question_text=False, and remote telemetry."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from studywhisper import server, storage
from studywhisper.models import DictationSettings
from studywhisper.timeline import build_timeline_from_text


def test_phase15_migration_and_study_progress_persistence(tmp_path, monkeypatch):
    """Legacy DB migrates cleanly; study-progress PATCH persists across list/get without invalidating ready script."""
    db_file = tmp_path / "phase15_legacy.db"
    monkeypatch.setattr(storage, "DB_FILE", db_file)

    # Create a pre-Phase-15 notes table missing the 4 Sprint A columns
    now = datetime.now(timezone.utc).isoformat()
    with sqlite3.connect(str(db_file)) as conn:
        conn.execute(
            """
            CREATE TABLE notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                language TEXT NOT NULL DEFAULT 'en',
                raw_text TEXT NOT NULL,
                settings_json TEXT NOT NULL DEFAULT '{}',
                last_event_index INTEGER NOT NULL DEFAULT 0,
                generated_timeline_json TEXT NOT NULL DEFAULT '',
                generated_signature TEXT NOT NULL DEFAULT '',
                generated_at TEXT NOT NULL DEFAULT '',
                question_count INTEGER NOT NULL DEFAULT 0,
                chunk_count INTEGER NOT NULL DEFAULT 0,
                estimated_sec REAL NOT NULL DEFAULT 0.0,
                category TEXT NOT NULL DEFAULT 'General',
                color TEXT NOT NULL DEFAULT 'default',
                pinned INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            INSERT INTO notes (id, title, language, raw_text, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                "legacy_p15_note",
                "Legacy Finance Note",
                "en",
                (
                    "Q1. What is customer value? (2 Marks)\n"
                    "Ans: Customer value is the difference between total customer benefits and total customer costs.\n\n"
                    "Q2. What is brand equity? (2 Marks)\n"
                    "Ans: Brand equity is the added commercial value that a recognized brand gives to a product."
                ),
                now,
                now,
            ),
        )

    storage.init_db()
    migrated = storage.get_note("legacy_p15_note")
    assert migrated is not None
    assert migrated["completed_question_ids"] == []
    assert migrated["flagged_question_ids"] == []
    assert migrated["last_question_id"] == ""
    assert migrated["total_events"] == 0

    with TestClient(server.app) as client:
        # Generate script (without TTS network) and verify total_events persisted
        gen = client.post("/api/library/legacy_p15_note/generate", json={"prewarm_audio": False})
        assert gen.status_code == 200
        gen_data = gen.json()
        expected_total_events = len(gen_data["timeline"]["events"])
        assert expected_total_events > 10
        assert gen_data["note"]["script_status"] == "ready"
        assert gen_data["note"]["total_events"] == expected_total_events

        # Update study progress (including duplicate & whitespace entries to verify normalization)
        patch1 = client.patch(
            "/api/library/legacy_p15_note/study-progress",
            json={
                "last_event_index": 18,
                "last_question_id": " q_002 ",
                "completed_question_ids": ["q_001", "q_001", " q_002 ", ""],
                "flagged_question_ids": ["q_002", "q_002"],
            },
        )
        assert patch1.status_code == 200
        p1 = patch1.json()
        assert p1 == {
            "ok": True,
            "last_event_index": 18,
            "last_question_id": "q_002",
            "completed_question_ids": ["q_001", "q_002"],
            "flagged_question_ids": ["q_002"],
        }

        # Partial update should touch ONLY provided fields
        patch2 = client.patch(
            "/api/library/legacy_p15_note/study-progress",
            json={"flagged_question_ids": ["q_001"]},
        )
        assert patch2.status_code == 200
        p2 = patch2.json()
        assert p2["last_event_index"] == 18
        assert p2["last_question_id"] == "q_002"
        assert p2["completed_question_ids"] == ["q_001", "q_002"]
        assert p2["flagged_question_ids"] == ["q_001"]

        # Verify persisted across both GET /api/library and GET /api/library/{id}, keeping script_status == "ready"
        listed = client.get("/api/library").json()["notes"]
        summary = next(n for n in listed if n["id"] == "legacy_p15_note")
        assert summary["script_status"] == "ready"
        assert summary["total_events"] == expected_total_events
        assert summary["last_event_index"] == 18
        assert summary["last_question_id"] == "q_002"
        assert summary["completed_question_ids"] == ["q_001", "q_002"]
        assert summary["flagged_question_ids"] == ["q_001"]

        fetched = client.get("/api/library/legacy_p15_note").json()
        assert fetched["script_status"] == "ready"
        assert fetched["total_events"] == expected_total_events
        assert fetched["last_question_id"] == "q_002"
        assert fetched["completed_question_ids"] == ["q_001", "q_002"]
        assert fetched["flagged_question_ids"] == ["q_001"]

        # Legacy /progress endpoint stays 100% compatible
        legacy_p = client.patch("/api/library/legacy_p15_note/progress", json={"last_event_index": 25})
        assert legacy_p.status_code == 200
        assert client.get("/api/library/legacy_p15_note").json()["last_event_index"] == 25

        # Missing note returns 404
        missing = client.patch("/api/library/does_not_exist_p15/study-progress", json={"last_event_index": 3})
        assert missing.status_code == 404


def test_dictate_question_text_false_en_and_ne_no_duplicate_answer_cue():
    """dictate_question_text=False skips question prompts, reduces duration, and avoids duplicate Answer cues (EN & NE)."""
    en_sample = (
        "Q1. Explain the comprehensive meaning and strategic importance of customer lifetime value? (5 Marks)\n"
        "Ans: Customer value measures total perceived benefits minus total customer costs.\n\n"
        "Q2. Describe the core components of modern brand equity in competitive markets? (5 Marks) "
        "Brand equity reflects customer awareness, loyalty, and strong brand associations."
    )

    tl_full_en = build_timeline_from_text(en_sample, DictationSettings(dictate_question_text=True))
    tl_skip_en = build_timeline_from_text(en_sample, DictationSettings(dictate_question_text=False))

    assert tl_skip_en.estimated_total_sec < tl_full_en.estimated_total_sec
    assert tl_skip_en.chunk_count < tl_full_en.chunk_count
    assert len(tl_skip_en.all_questions) == 2

    # Question prompt text must NOT appear in dictated chunks or understand events
    spoken_skip_en = " ".join(
        e.text for e in tl_skip_en.events if e.kind in ("chunk", "chunk_repeat", "understand")
    )
    assert "lifetime value" not in spoken_skip_en.lower()
    assert "competitive markets" not in spoken_skip_en.lower()
    # Answer content MUST still be dictated in full
    assert "perceived benefits" in spoken_skip_en.lower()
    assert "brand associations" in spoken_skip_en.lower()

    # Each question (both explicit 'Ans:' Q1 and inline-body Q2) emits EXACTLY ONE answer cue & ONE question cue
    for q in tl_skip_en.active_questions:
        q_events = tl_skip_en.events[q.start_event_index : q.end_event_index + 1]
        cues = [e.text for e in q_events if e.kind == "cue"]
        assert any(c.startswith("Question ") for c in cues), f"Missing Question cue in {cues}"
        answer_cues = [c for c in cues if "Write Answer" in c]
        assert len(answer_cues) == 1, f"Expected exactly 1 Write Answer cue for {q.question_id}, got {cues}"
        marks_cues = [c for c in cues if "5 marks" in c.lower()]
        assert len(marks_cues) == 1, f"Expected marks cue preserved for {q.question_id}, got {cues}"

    # Nepali verification (both explicit 'उत्तर:' and inline-body question)
    ne_sample = (
        "प्रश्न १: व्यक्तिगत विक्रयको पूर्ण अर्थ र व्यावसायिक महत्वको व्याख्या गर्नुहोस्? (५ अङ्क)\n"
        "उत्तर: व्यक्तिगत विक्रय प्रत्यक्ष संवादमा आधारित बिक्री प्रक्रिया हो।\n\n"
        "प्रश्न २: बजार विभाजन किन आवश्यक छ र यसको उद्देश्य के हो? (५ अङ्क) "
        "बजार विभाजनले ग्राहकलाई समान आवश्यकताको आधारमा समूहमा विभाजन गर्दछ।"
    )
    tl_full_ne = build_timeline_from_text(ne_sample, DictationSettings(dictate_question_text=True))
    tl_skip_ne = build_timeline_from_text(ne_sample, DictationSettings(dictate_question_text=False))

    assert tl_skip_ne.estimated_total_sec < tl_full_ne.estimated_total_sec
    assert tl_skip_ne.chunk_count < tl_full_ne.chunk_count

    spoken_skip_ne = " ".join(
        e.text for e in tl_skip_ne.events if e.kind in ("chunk", "chunk_repeat", "understand")
    )
    assert "व्याख्या गर्नुहोस्" not in spoken_skip_ne
    assert "उद्देश्य के हो" not in spoken_skip_ne
    assert "प्रत्यक्ष संवादमा" in spoken_skip_ne
    assert "समूहमा विभाजन" in spoken_skip_ne

    for q in tl_skip_ne.active_questions:
        q_events = tl_skip_ne.events[q.start_event_index : q.end_event_index + 1]
        cues = [e.text for e in q_events if e.kind == "cue"]
        assert any(c.startswith("प्रश्न ") for c in cues)
        ne_answer_cues = [c for c in cues if "उत्तर लेख्नुहोस्" in c]
        assert len(ne_answer_cues) == 1, f"Expected exactly 1 Nepali answer cue for {q.question_id}, got {cues}"

    # dictate_question_text MUST affect generation signature (not ephemeral)
    sig_on = storage.compute_note_generation_signature(
        en_sample, DictationSettings(dictate_question_text=True).model_dump()
    )
    sig_off = storage.compute_note_generation_signature(
        en_sample, DictationSettings(dictate_question_text=False).model_dump()
    )
    assert sig_on != sig_off


def test_remote_state_accepts_study_telemetry():
    """POST /api/remote/state stores and returns remaining_sec, completed_count, and flagged_count."""
    with TestClient(server.app) as client:
        try:
            upd = client.post(
                "/api/remote/state",
                json={
                    "playing": True,
                    "current_question_label": "Q4",
                    "current_question_num": "4",
                    "total_questions": 19,
                    "remaining_sec": 842.5,
                    "completed_count": 3,
                    "flagged_count": 2,
                },
            )
            assert upd.status_code == 200
            body = upd.json()
            assert body["ok"] is True
            assert body["remaining_sec"] == 842.5
            assert body["completed_count"] == 3
            assert body["flagged_count"] == 2

            st = client.get("/api/remote/state").json()
            ios_st = client.get("/api/ios/status").json()
            assert st == ios_st
            assert st["remaining_sec"] == 842.5
            assert st["completed_count"] == 3
            assert st["flagged_count"] == 2
        finally:
            client.post(
                "/api/remote/state",
                json={
                    "playing": False,
                    "current_question_label": "",
                    "current_question_num": "",
                    "total_questions": 0,
                    "remaining_sec": 0.0,
                    "completed_count": 0,
                    "flagged_count": 0,
                },
            )
