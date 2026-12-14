"""Phase 10 tests: Note categories, pastel colors, pinning, drag-and-drop reordering, and smart sample defaults."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from studywhisper import storage
from studywhisper.samples import SHORT_BILINGUAL_DEMO
from studywhisper.server import app


def test_legacy_db_migrates_phase10_columns_and_seeds_default_categories(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """Legacy DB missing Phase 10 columns & categories table migrates cleanly without losing notes."""
    legacy_db = tmp_path / "legacy_p9.db"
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
            generated_timeline_json TEXT NOT NULL DEFAULT '',
            generated_signature TEXT NOT NULL DEFAULT '',
            generated_at TEXT NOT NULL DEFAULT '',
            question_count INTEGER NOT NULL DEFAULT 0,
            chunk_count INTEGER NOT NULL DEFAULT 0,
            estimated_sec REAL NOT NULL DEFAULT 0.0,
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
            "p9_note_1",
            "Pre-Phase10 Note",
            "en",
            "Q1. Define Marketing?\nAns: Marketing creates customer value.",
            "{}",
            0,
            "2026-01-01T00:00:00+00:00",
            "2026-01-01T00:00:00+00:00",
        ),
    )
    conn.commit()
    conn.close()

    monkeypatch.setattr(storage, "DB_FILE", legacy_db)
    storage.init_db()

    cats = storage.list_categories()
    assert cats == list(storage.DEFAULT_CATEGORIES)

    notes = storage.list_notes()
    assert len(notes) == 1
    assert notes[0]["id"] == "p9_note_1"
    assert notes[0]["category"] == "General"
    assert notes[0]["color"] == "default"
    assert notes[0]["pinned"] is False
    assert notes[0]["sort_order"] == 0


def test_categories_crud_and_delete_fallback_to_general(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """GET/POST/DELETE /api/categories validates names, prevents deleting General, and reassigns notes cleanly."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "cats.db")

    with TestClient(app) as client:
        # 1. Default seeded categories
        r0 = client.get("/api/categories")
        assert r0.status_code == 200
        assert r0.json()["categories"] == ["English", "Nepali", "Past Papers", "Revision", "General"]

        # 2. Empty or too-long names rejected with 400
        assert client.post("/api/categories", json={"name": "   "}).status_code == 400
        assert client.post("/api/categories", json={"name": "A" * 33}).status_code == 400

        # 3. Add custom category + case-insensitive duplicate guard
        r_add = client.post("/api/categories", json={"name": "  Finance  "})
        assert r_add.status_code == 200
        assert r_add.json()["ok"] is True
        assert r_add.json()["categories"] == [
            "English",
            "Nepali",
            "Past Papers",
            "Revision",
            "General",
            "Finance",
        ]

        r_dup = client.post("/api/categories", json={"name": "finance"})
        assert r_dup.status_code == 200
        assert r_dup.json()["categories"].count("Finance") == 1
        assert len(r_dup.json()["categories"]) == 6

        # 4. Create a note in "Finance", then delete "Finance" -> note must fall back to "General"
        note = client.post(
            "/api/library",
            json={
                "title": "Capital Budgeting Notes",
                "raw_text": "Q1. What is NPV?\nAns: Net Present Value.",
                "language": "en",
                "category": "Finance",
                "color": "green",
            },
        ).json()
        assert note["category"] == "Finance"
        assert note["color"] == "green"

        # Forbid deleting General (case-insensitive)
        assert client.delete("/api/categories/General").status_code == 400
        assert client.delete("/api/categories/general").status_code == 400

        r_del = client.delete("/api/categories/Finance")
        assert r_del.status_code == 200
        assert r_del.json()["ok"] is True
        assert "Finance" not in r_del.json()["categories"]

        reloaded = client.get(f"/api/library/{note['id']}").json()
        assert reloaded["category"] == "General"
        assert reloaded["color"] == "green"  # Color preserved!


def test_patch_note_meta_preserves_ready_script_status(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """PATCH /api/library/{id}/meta updates category/color/pinned without marking a ready script stale."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "meta.db")

    with TestClient(app) as client:
        created = client.post(
            "/api/library",
            json={
                "title": "Ready Script Note",
                "raw_text": SHORT_BILINGUAL_DEMO,
                "language": "ne",
            },
        ).json()
        nid = created["id"]
        # Nepali note with no explicit category defaults to "Nepali"
        assert created["category"] == "Nepali"
        assert created["color"] == "default"
        assert created["pinned"] is False

        # Generate script (prewarm_audio=False keeps unit test fast)
        gen = client.post(f"/api/library/{nid}/generate", json={"prewarm_audio": False})
        assert gen.status_code == 200
        assert gen.json()["note"]["script_status"] == "ready"

        # Patch category, pastel color, and pin via /meta -> script_status MUST stay "ready"!
        patched = client.patch(
            f"/api/library/{nid}/meta",
            json={"category": "Past Papers", "color": "teal", "pinned": True},
        )
        assert patched.status_code == 200
        p = patched.json()
        assert p["category"] == "Past Papers"
        assert p["color"] == "teal"
        assert p["pinned"] is True
        assert p["script_status"] == "ready"
        assert p["generated_timeline"] is not None

        # Invalid color falls back cleanly to "default" while preserving category/pinned
        patched2 = client.patch(f"/api/library/{nid}/meta", json={"color": "neon_rainbow"})
        assert patched2.status_code == 200
        p2 = patched2.json()
        assert p2["color"] == "default"
        assert p2["category"] == "Past Papers"
        assert p2["pinned"] is True
        assert p2["script_status"] == "ready"

        # Unpinning works cleanly and preserves script_status == "ready"
        unpinned = client.patch(f"/api/library/{nid}/meta", json={"pinned": False}).json()
        assert unpinned["pinned"] is False
        assert unpinned["script_status"] == "ready"

        # Updating title via POST /api/library without meta fields preserves color/category/pinned
        renamed = client.post(
            "/api/library",
            json={
                "id": nid,
                "title": "Ready Script Note (Renamed)",
                "raw_text": SHORT_BILINGUAL_DEMO,
                "language": "ne",
            },
        ).json()
        assert renamed["category"] == "Past Papers"
        assert renamed["color"] == "default"
        assert renamed["pinned"] is False
        assert renamed["script_status"] == "ready"

        # Missing note -> 404
        assert client.patch("/api/library/does_not_exist/meta", json={"pinned": True}).status_code == 404


def test_reorder_notes_within_and_across_pinned_and_unpinned_sections(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """POST /api/library/reorder persists exact ordering within PINNED, within NOTES, and across sections."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "reorder.db")

    with TestClient(app) as client:
        n1 = client.post("/api/library", json={"title": "Note 1", "raw_text": "Q1. A?\nAns: A.", "pinned": True}).json()
        n2 = client.post("/api/library", json={"title": "Note 2", "raw_text": "Q1. B?\nAns: B.", "pinned": True}).json()
        n3 = client.post("/api/library", json={"title": "Note 3", "raw_text": "Q1. C?\nAns: C.", "pinned": False}).json()
        n4 = client.post("/api/library", json={"title": "Note 4", "raw_text": "Q1. D?\nAns: D.", "pinned": False}).json()

        # Newly created notes appear at top of their section: PINNED=[n2, n1], NOTES=[n4, n3]
        initial_ids = [n["id"] for n in client.get("/api/library").json()["notes"]]
        assert initial_ids == [n2["id"], n1["id"], n4["id"], n3["id"]]

        # 1. Reorder within PINNED ([n1, n2]) and within NOTES ([n3, n4])
        r1 = client.post(
            "/api/library/reorder",
            json={
                "items": [
                    {"id": n1["id"], "pinned": True, "sort_order": 0},
                    {"id": n2["id"], "pinned": True, "sort_order": 1},
                    {"id": n3["id"], "pinned": False, "sort_order": 0},
                    {"id": n4["id"], "pinned": False, "sort_order": 1},
                ]
            },
        )
        assert r1.status_code == 200
        assert r1.json()["ok"] is True
        assert [n["id"] for n in r1.json()["notes"]] == [n1["id"], n2["id"], n3["id"], n4["id"]]

        # Verify persisted order on fresh GET /api/library
        assert [n["id"] for n in client.get("/api/library").json()["notes"]] == [
            n1["id"],
            n2["id"],
            n3["id"],
            n4["id"],
        ]

        # 2. Drag across sections: move n4 -> top of PINNED, and demote n1 -> bottom of NOTES
        r2 = client.post(
            "/api/library/reorder",
            json={
                "items": [
                    {"id": n4["id"], "pinned": True, "sort_order": 0},
                    {"id": n2["id"], "pinned": True, "sort_order": 1},
                    {"id": n3["id"], "pinned": False, "sort_order": 0},
                    {"id": n1["id"], "pinned": False, "sort_order": 1},
                ]
            },
        )
        assert r2.status_code == 200
        final_notes = client.get("/api/library").json()["notes"]
        assert [(n["id"], n["pinned"], n["sort_order"]) for n in final_notes] == [
            (n4["id"], True, 0),
            (n2["id"], True, 1),
            (n3["id"], False, 0),
            (n1["id"], False, 1),
        ]


def test_import_sample_assigns_smart_category_and_pastel_color(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
):
    """POST /api/library/from-sample/{sample_id} assigns exact smart category & pastel color."""
    monkeypatch.setattr(storage, "DB_FILE", tmp_path / "sample_colors.db")

    expected = {
        "nepali_marketing": ("Nepali", "purple"),
        "english_mis": ("English", "blue"),
        "multi_question_set": ("Past Papers", "teal"),
        "short_bilingual": ("Revision", "yellow"),
    }

    with TestClient(app) as client:
        for sample_id, (exp_cat, exp_color) in expected.items():
            res = client.post(f"/api/library/from-sample/{sample_id}")
            assert res.status_code == 200, f"Failed importing {sample_id}"
            note = res.json()
            assert note["category"] == exp_cat
            assert note["color"] == exp_color
            assert note["pinned"] is False
            assert note["script_status"] == "not_generated"
