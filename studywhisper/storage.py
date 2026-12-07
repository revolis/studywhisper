"""SQLite local study library for saving Q&A sessions and resume positions."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from .config import DB_FILE, ensure_data_dirs
from .samples import ENGLISH_SAMPLE_QA, NEPALI_SAMPLE_QA


def _connect() -> sqlite3.Connection:
    ensure_data_dirs()
    conn = sqlite3.connect(str(DB_FILE))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """Create tables if needed and seed starter Q&As on first run."""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notes (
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
        count = conn.execute("SELECT COUNT(*) FROM notes").fetchone()[0]
        if count == 0:
            now = datetime.now(timezone.utc).isoformat()
            starters = [
                (
                    "starter_ne_marketing",
                    "प्रश्न १: व्यक्तिगत विक्रय (Personal Selling) - नेपाली",
                    "ne",
                    NEPALI_SAMPLE_QA,
                    "{}",
                    0,
                    now,
                    now,
                ),
                (
                    "starter_en_mis",
                    "Q1: Marketing Information System (MIS) - English",
                    "en",
                    ENGLISH_SAMPLE_QA,
                    "{}",
                    0,
                    now,
                    now,
                ),
            ]
            conn.executemany(
                """
                INSERT INTO notes (id, title, language, raw_text, settings_json, last_event_index, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                starters,
            )


def list_notes() -> list[dict[str, Any]]:
    init_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT id, title, language, raw_text, settings_json, last_event_index, created_at, updated_at "
            "FROM notes ORDER BY updated_at DESC"
        ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        try:
            item["settings"] = json.loads(item.pop("settings_json") or "{}")
        except Exception:
            item["settings"] = {}
        out.append(item)
    return out


def get_note(note_id: str) -> Optional[dict[str, Any]]:
    init_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT id, title, language, raw_text, settings_json, last_event_index, created_at, updated_at "
            "FROM notes WHERE id = ?",
            (note_id,),
        ).fetchone()
    if not row:
        return None
    item = dict(row)
    try:
        item["settings"] = json.loads(item.pop("settings_json") or "{}")
    except Exception:
        item["settings"] = {}
    return item


def upsert_note(
    title: str,
    raw_text: str,
    language: str = "en",
    settings: Optional[dict[str, Any]] = None,
    note_id: Optional[str] = None,
    last_event_index: int = 0,
) -> dict[str, Any]:
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    nid = note_id or f"note_{uuid.uuid4().hex[:10]}"
    settings_json = json.dumps(settings or {})

    with _connect() as conn:
        existing = conn.execute("SELECT created_at FROM notes WHERE id = ?", (nid,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE notes
                SET title = ?, language = ?, raw_text = ?, settings_json = ?, last_event_index = ?, updated_at = ?
                WHERE id = ?
                """,
                (title, language, raw_text, settings_json, last_event_index, now, nid),
            )
        else:
            conn.execute(
                """
                INSERT INTO notes (id, title, language, raw_text, settings_json, last_event_index, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (nid, title, language, raw_text, settings_json, last_event_index, now, now),
            )
    return get_note(nid) or {}


def update_note_progress(note_id: str, last_event_index: int) -> bool:
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE notes SET last_event_index = ?, updated_at = ? WHERE id = ?",
            (max(0, last_event_index), now, note_id),
        )
        return cur.rowcount > 0


def delete_note(note_id: str) -> bool:
    init_db()
    with _connect() as conn:
        cur = conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        return cur.rowcount > 0
