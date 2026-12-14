"""SQLite local study library for saving per-note Q&A sessions, settings, categories, pastel colors, pinning, and generated scripts."""

from __future__ import annotations

import base64
import gzip
import hashlib
import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Literal, Optional

from .cleaner import strip_inline_markdown
from .config import DB_FILE, ensure_data_dirs
from .models import DictationSettings, ParseOptions, QuestionSelection
from .parser import parse_document
from .questions import group_blocks_into_questions
from .timeline import build_timeline_from_text

ScriptStatus = Literal["not_generated", "ready", "stale"]

VALID_NOTE_COLORS: tuple[str, ...] = (
    "default",
    "red",
    "orange",
    "yellow",
    "green",
    "teal",
    "blue",
    "purple",
    "pink",
)

DEFAULT_CATEGORIES: tuple[str, ...] = (
    "English",
    "Nepali",
    "Past Papers",
    "Revision",
    "General",
)

# Ephemeral runtime/filter settings that do NOT invalidate a note's generated full script
_EPHEMERAL_SIGNATURE_KEYS = frozenset(
    {"question_selection", "writing_speed_multiplier", "auto_failover"}
)

_MIGRATION_COLUMNS: tuple[tuple[str, str], ...] = (
    ("generated_timeline_json", "TEXT NOT NULL DEFAULT ''"),
    ("generated_signature", "TEXT NOT NULL DEFAULT ''"),
    ("generated_at", "TEXT NOT NULL DEFAULT ''"),
    ("question_count", "INTEGER NOT NULL DEFAULT 0"),
    ("chunk_count", "INTEGER NOT NULL DEFAULT 0"),
    ("estimated_sec", "REAL NOT NULL DEFAULT 0.0"),
    ("category", "TEXT NOT NULL DEFAULT 'General'"),
    ("color", "TEXT NOT NULL DEFAULT 'default'"),
    ("pinned", "INTEGER NOT NULL DEFAULT 0"),
    ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
    ("completed_question_ids_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("flagged_question_ids_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("last_question_id", "TEXT NOT NULL DEFAULT ''"),
    ("total_events", "INTEGER NOT NULL DEFAULT 0"),
    ("archived", "INTEGER NOT NULL DEFAULT 0"),
)


def _normalize_id_list(values: Any) -> list[str]:
    """Deduplicate and clean a list of non-empty string IDs while preserving order."""
    if not isinstance(values, (list, tuple, set)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        clean = str(item or "").strip()
        if clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out


def _parse_json_id_list(raw_json: Any) -> list[str]:
    """Safely parse a JSON array string of IDs from SQLite into a deduplicated list[str]."""
    if not raw_json:
        return []
    if isinstance(raw_json, list):
        return _normalize_id_list(raw_json)
    try:
        parsed = json.loads(str(raw_json))
        return _normalize_id_list(parsed)
    except Exception:
        return []


def _connect() -> sqlite3.Connection:
    ensure_data_dirs()
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_FILE), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


_GZ_TIMELINE_PREFIX = "gz:"


def _compress_timeline_json(timeline_dict: dict[str, Any]) -> str:
    """Gzip + base64 compress a timeline dict (~10x smaller SQLite storage) with 'gz:' marker."""
    raw_bytes = json.dumps(
        timeline_dict,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    compressed = gzip.compress(raw_bytes, compresslevel=6)
    return _GZ_TIMELINE_PREFIX + base64.b64encode(compressed).decode("ascii")


def _decompress_timeline_json(raw_str: str) -> Optional[dict[str, Any]]:
    """Read either gzip-compressed ('gz:...') or legacy plain JSON timeline strings transparently."""
    s = (raw_str or "").strip()
    if not s:
        return None
    try:
        if s.startswith(_GZ_TIMELINE_PREFIX):
            raw_bytes = gzip.decompress(base64.b64decode(s[len(_GZ_TIMELINE_PREFIX) :]))
            cand = json.loads(raw_bytes.decode("utf-8"))
        else:
            cand = json.loads(s)
        return cand if isinstance(cand, dict) else None
    except Exception:
        return None


def compute_text_signature(raw_text: str) -> str:
    """Compute lightweight text signature matching frontend `getNoteSignature(raw_text)`."""
    t = (raw_text or "").strip()
    return f"{len(t)}:{t[:120]}:{t[-120:]}"


def _make_note_snippet(raw_text: str, max_len: int = 240) -> str:
    """Generate a clean Markdown-stripped preview snippet for lightweight library cards."""
    if not raw_text:
        return ""
    lines: list[str] = []
    for ln in raw_text.splitlines():
        s = ln.strip()
        if not s or re.match(r"^(?:```|~~~|---|\*\*\*|___|\|?\s*:?-{2,}:?\s*\|)", s):
            continue
        s = re.sub(r"^#{1,6}\s+", "", s)
        s = re.sub(r"^>+\s*", "", s)
        s = re.sub(r"^(?:[-*•]\s*(?:\[[ xX✓✔]?\]\s+)?)", "", s)
        s = strip_inline_markdown(s).replace("|", " ")
        s = re.sub(r"\s+", " ", s).strip()
        if s:
            lines.append(s)
            if sum(len(x) + 1 for x in lines) >= max_len + 40:
                break
    joined = re.sub(r"\s+", " ", " ".join(lines)).strip()
    if len(joined) <= max_len:
        return joined
    return joined[: max_len - 1].rstrip() + "…"


def _validate_color(color: Optional[str]) -> str:
    clean = (color or "").strip().lower()
    return clean if clean in VALID_NOTE_COLORS else "default"


def _ensure_category_exists(conn: sqlite3.Connection, name: str, now: str) -> str:
    """Trim & ensure a category exists in `categories` (case-insensitive dedup)."""
    clean = (name or "").strip()[:32].strip()
    if not clean:
        return "General"
    existing = conn.execute(
        "SELECT name FROM categories WHERE LOWER(name) = LOWER(?)",
        (clean,),
    ).fetchone()
    if existing:
        return str(existing["name"])
    max_row = conn.execute("SELECT COALESCE(MAX(sort_order), -1) AS m FROM categories").fetchone()
    next_order = int(max_row["m"]) + 1 if max_row else 0
    conn.execute(
        "INSERT INTO categories (name, sort_order, created_at) VALUES (?, ?, ?)",
        (clean, next_order, now),
    )
    return clean


def init_db() -> None:
    """Create tables if needed and apply additive Phase 9 & 10 migrations (zero starter auto-seeding)."""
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
                completed_question_ids_json TEXT NOT NULL DEFAULT '[]',
                flagged_question_ids_json TEXT NOT NULL DEFAULT '[]',
                last_question_id TEXT NOT NULL DEFAULT '',
                total_events INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        # Seamlessly migrate existing databases by adding any missing columns
        existing_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(notes)").fetchall()
        }
        for col_name, col_def in _MIGRATION_COLUMNS:
            if col_name not in existing_cols:
                conn.execute(f"ALTER TABLE notes ADD COLUMN {col_name} {col_def}")

        # Categories table + seed defaults when empty
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS categories (
                name TEXT PRIMARY KEY,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            )
            """
        )
        cat_count = conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0]
        if cat_count == 0:
            now = datetime.now(timezone.utc).isoformat()
            conn.executemany(
                "INSERT INTO categories (name, sort_order, created_at) VALUES (?, ?, ?)",
                [(cat, idx, now) for idx, cat in enumerate(DEFAULT_CATEGORIES)],
            )

        # Monthly per-provider TTS usage telemetry (zero overhead on cached clip hits)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS provider_usage (
                month_key TEXT NOT NULL,
                provider TEXT NOT NULL,
                chars_count INTEGER NOT NULL DEFAULT 0,
                clips_count INTEGER NOT NULL DEFAULT 0,
                failover_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (month_key, provider)
            )
            """
        )


def list_categories() -> list[str]:
    """Return all saved note categories ordered by sort_order ASC, name ASC."""
    init_db()
    with _connect() as conn:
        rows = conn.execute(
            "SELECT name FROM categories ORDER BY sort_order ASC, name ASC"
        ).fetchall()
    return [str(r["name"]) for r in rows]


def add_category(name: str) -> list[str]:
    """Add a trimmed custom category (1..32 chars, case-insensitive dup guard) and return all categories."""
    clean = (name or "").strip()
    if not clean:
        raise ValueError("Category name cannot be empty.")
    if len(clean) > 32:
        raise ValueError("Category name must be at most 32 characters.")
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        _ensure_category_exists(conn, clean, now)
    return list_categories()


def delete_category(name: str) -> list[str]:
    """Delete a custom category (forbids 'General'), reassigning its notes cleanly to 'General'."""
    clean = (name or "").strip()
    if not clean:
        raise ValueError("Category name cannot be empty.")
    if clean.lower() == "general":
        raise ValueError("Cannot delete the default 'General' category.")
    init_db()
    with _connect() as conn:
        conn.execute(
            "UPDATE notes SET category = 'General' WHERE LOWER(category) = LOWER(?)",
            (clean,),
        )
        conn.execute(
            "DELETE FROM categories WHERE LOWER(name) = LOWER(?)",
            (clean,),
        )
    return list_categories()


def compute_note_generation_signature(
    raw_text: str,
    settings: Optional[dict[str, Any]] = None,
) -> str:
    """Compute canonical SHA-256 signature of (raw_text, generation-affecting DictationSettings).

    Excludes ephemeral runtime settings (`question_selection`, `writing_speed_multiplier`,
    `auto_failover`) so changing queue filters or live pause speed never marks a generated
    script stale, while changing text, study_mode, repeat count, punctuation, chunk sizes,
    chimes/EQ, cue style, provider, audio quality, voices, rates, or parse options DOES.
    """
    try:
        normalized = DictationSettings(**(settings or {}))
    except Exception:
        normalized = DictationSettings()

    gen_settings = {
        k: v
        for k, v in normalized.model_dump().items()
        if k not in _EPHEMERAL_SIGNATURE_KEYS
    }
    payload = json.dumps(
        {
            "raw_text": (raw_text or "").strip(),
            "settings": gen_settings,
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _compute_script_status(
    raw_text: str,
    settings: dict[str, Any],
    has_generated_timeline: bool,
    generated_signature: str,
) -> ScriptStatus:
    if not has_generated_timeline:
        return "not_generated"
    expected_sig = compute_note_generation_signature(raw_text, settings)
    if generated_signature and generated_signature == expected_sig:
        return "ready"
    return "stale"


def _detect_question_count(raw_text: str, settings: Optional[dict[str, Any]] = None) -> int:
    text = (raw_text or "").strip()
    if not text:
        return 0
    try:
        parse_cfg = DictationSettings(**(settings or {})).parse
    except Exception:
        parse_cfg = ParseOptions()
    doc = parse_document(text, parse_cfg)
    return len(group_blocks_into_questions(doc))


def _compute_note_metrics(
    raw_text: str,
    settings: Optional[dict[str, Any]] = None,
) -> tuple[int, int, float]:
    """Compute full-note (question_count, chunk_count, estimated_sec) for the given text + settings."""
    text = (raw_text or "").strip()
    if not text:
        return 0, 0, 0.0
    try:
        base_cfg = DictationSettings(**(settings or {}))
    except Exception:
        base_cfg = DictationSettings()
    full_cfg = base_cfg.model_copy(
        update={"question_selection": QuestionSelection(mode="all")}
    )
    tl = build_timeline_from_text(text, full_cfg)
    return len(tl.all_questions), int(tl.chunk_count), float(tl.estimated_total_sec)


def _row_to_note_dict(
    row: sqlite3.Row,
    *,
    include_timeline: bool,
    slim: bool = False,
) -> dict[str, Any]:
    raw_map = dict(row)
    try:
        settings = json.loads(raw_map.get("settings_json") or "{}")
        if not isinstance(settings, dict):
            settings = {}
    except Exception:
        settings = {}

    if include_timeline:
        gen_json = raw_map.get("generated_timeline_json") or ""
        parsed_tl = _decompress_timeline_json(gen_json)
        has_tl = parsed_tl is not None
    else:
        has_tl = bool(raw_map.get("has_generated_timeline"))
        parsed_tl = None

    raw_text_full = raw_map.get("raw_text") or ""
    script_status = _compute_script_status(
        raw_text_full,
        settings,
        has_tl,
        raw_map.get("generated_signature") or "",
    )

    total_events_val = int(raw_map.get("total_events") or 0)
    if total_events_val == 0 and isinstance(parsed_tl, dict):
        tl_events = parsed_tl.get("events")
        if isinstance(tl_events, list):
            total_events_val = len(tl_events)

    snippet = _make_note_snippet(raw_text_full, max_len=240)
    text_sig = compute_text_signature(raw_text_full)
    has_text = bool(raw_text_full.strip())

    out: dict[str, Any] = {
        "id": raw_map["id"],
        "title": raw_map["title"],
        "language": raw_map["language"],
        "raw_text": "" if slim else raw_text_full,
        "snippet": snippet,
        "text_signature": text_sig,
        "has_text": has_text,
        "settings": settings,
        "last_event_index": int(raw_map.get("last_event_index") or 0),
        "last_question_id": str(raw_map.get("last_question_id") or ""),
        "completed_question_ids": _parse_json_id_list(raw_map.get("completed_question_ids_json")),
        "flagged_question_ids": _parse_json_id_list(raw_map.get("flagged_question_ids_json")),
        "total_events": total_events_val,
        "script_status": script_status,
        "generated_at": raw_map.get("generated_at") or "",
        "question_count": int(raw_map.get("question_count") or 0),
        "chunk_count": int(raw_map.get("chunk_count") or 0),
        "estimated_sec": float(raw_map.get("estimated_sec") or 0.0),
        "category": (raw_map.get("category") or "General").strip() or "General",
        "color": _validate_color(raw_map.get("color")),
        "pinned": bool(int(raw_map.get("pinned") or 0)),
        "archived": bool(int(raw_map.get("archived") or 0)),
        "sort_order": int(raw_map.get("sort_order") or 0),
        "created_at": raw_map["created_at"],
        "updated_at": raw_map["updated_at"],
    }
    if include_timeline:
        out["generated_timeline"] = parsed_tl
    return out


def _top_sort_order_for_group(
    conn: sqlite3.Connection,
    pinned_int: int,
    exclude_id: Optional[str] = None,
) -> int:
    """Return a sort_order placing a note cleanly at the top of its pinned/unpinned section."""
    if exclude_id:
        row = conn.execute(
            "SELECT MIN(sort_order) AS min_ord FROM notes WHERE pinned = ? AND id != ?",
            (pinned_int, exclude_id),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT MIN(sort_order) AS min_ord FROM notes WHERE pinned = ?",
            (pinned_int,),
        ).fetchone()
    if row and row["min_ord"] is not None:
        return int(row["min_ord"]) - 1
    return 0


def list_notes(*, slim: bool = False) -> list[dict[str, Any]]:
    """Return lightweight note summaries ordered by pinned DESC, sort_order ASC, updated_at DESC.

    When `slim=True`, omits heavy `raw_text` (`""`) while preserving `snippet`, `text_signature`,
    `has_text`, and accurate `script_status` (~95% smaller payload for slow school connections).
    """
    init_db()
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT
                id,
                title,
                language,
                raw_text,
                settings_json,
                last_event_index,
                CASE WHEN generated_timeline_json != '' THEN 1 ELSE 0 END AS has_generated_timeline,
                generated_signature,
                generated_at,
                question_count,
                chunk_count,
                estimated_sec,
                category,
                color,
                pinned,
                sort_order,
                completed_question_ids_json,
                flagged_question_ids_json,
                last_question_id,
                total_events,
                archived,
                created_at,
                updated_at
            FROM notes
            ORDER BY pinned DESC, sort_order ASC, updated_at DESC
            """
        ).fetchall()
    return [_row_to_note_dict(r, include_timeline=False, slim=slim) for r in rows]


def get_note(note_id: str) -> Optional[dict[str, Any]]:
    """Return full note record including parsed `generated_timeline` (or None if not generated)."""
    init_db()
    with _connect() as conn:
        row = conn.execute(
            """
            SELECT
                id,
                title,
                language,
                raw_text,
                settings_json,
                last_event_index,
                generated_timeline_json,
                generated_signature,
                generated_at,
                question_count,
                chunk_count,
                estimated_sec,
                category,
                color,
                pinned,
                sort_order,
                completed_question_ids_json,
                flagged_question_ids_json,
                last_question_id,
                total_events,
                archived,
                created_at,
                updated_at
            FROM notes
            WHERE id = ?
            """,
            (note_id,),
        ).fetchone()
    if not row:
        return None
    return _row_to_note_dict(row, include_timeline=True)


def upsert_note(
    title: str,
    raw_text: str,
    language: str = "en",
    settings: Optional[dict[str, Any]] = None,
    note_id: Optional[str] = None,
    last_event_index: int = 0,
    category: Optional[str] = None,
    color: Optional[str] = None,
    pinned: Optional[bool] = None,
    sort_order: Optional[int] = None,
) -> dict[str, Any]:
    """Create or update a note while preserving any previously generated script and omitted metadata."""
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    nid = note_id or f"note_{uuid.uuid4().hex[:10]}"

    with _connect() as conn:
        existing = conn.execute(
            """
            SELECT settings_json, category, color, pinned, sort_order,
                   CASE WHEN generated_timeline_json != '' THEN 1 ELSE 0 END AS has_gen
            FROM notes WHERE id = ?
            """,
            (nid,),
        ).fetchone()

        if existing:
            if settings is None:
                settings_json = existing["settings_json"] or "{}"
                try:
                    eff_settings = json.loads(settings_json)
                except Exception:
                    eff_settings = {}
            else:
                eff_settings = settings
                settings_json = json.dumps(settings, ensure_ascii=False)

            eff_category = (
                _ensure_category_exists(conn, category, now)
                if category is not None
                else (existing["category"] or "General")
            )
            eff_color = (
                _validate_color(color)
                if color is not None
                else _validate_color(existing["color"])
            )
            old_pinned = int(existing["pinned"] or 0)
            eff_pinned = (1 if pinned else 0) if pinned is not None else old_pinned
            if sort_order is not None:
                eff_sort = int(sort_order)
            elif pinned is not None and eff_pinned != old_pinned:
                eff_sort = _top_sort_order_for_group(conn, eff_pinned, exclude_id=nid)
            else:
                eff_sort = int(existing["sort_order"] or 0)

            if existing["has_gen"]:
                q_count, chunk_count, est_sec = _compute_note_metrics(raw_text, eff_settings)
                conn.execute(
                    """
                    UPDATE notes
                    SET title = ?,
                        language = ?,
                        raw_text = ?,
                        settings_json = ?,
                        last_event_index = ?,
                        question_count = ?,
                        chunk_count = ?,
                        estimated_sec = ?,
                        category = ?,
                        color = ?,
                        pinned = ?,
                        sort_order = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        title,
                        language,
                        raw_text,
                        settings_json,
                        last_event_index,
                        q_count,
                        chunk_count,
                        est_sec,
                        eff_category,
                        eff_color,
                        eff_pinned,
                        eff_sort,
                        now,
                        nid,
                    ),
                )
            else:
                q_count = _detect_question_count(raw_text, eff_settings)
                conn.execute(
                    """
                    UPDATE notes
                    SET title = ?,
                        language = ?,
                        raw_text = ?,
                        settings_json = ?,
                        last_event_index = ?,
                        question_count = ?,
                        category = ?,
                        color = ?,
                        pinned = ?,
                        sort_order = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        title,
                        language,
                        raw_text,
                        settings_json,
                        last_event_index,
                        q_count,
                        eff_category,
                        eff_color,
                        eff_pinned,
                        eff_sort,
                        now,
                        nid,
                    ),
                )
        else:
            eff_settings = settings or {}
            settings_json = json.dumps(eff_settings, ensure_ascii=False)
            if category is not None and category.strip():
                eff_category = _ensure_category_exists(conn, category, now)
            elif language == "ne":
                eff_category = _ensure_category_exists(conn, "Nepali", now)
            else:
                eff_category = "General"
            eff_color = _validate_color(color)
            eff_pinned = 1 if pinned else 0
            eff_sort = (
                int(sort_order)
                if sort_order is not None
                else _top_sort_order_for_group(conn, eff_pinned)
            )
            q_count = _detect_question_count(raw_text, eff_settings)
            conn.execute(
                """
                INSERT INTO notes (
                    id,
                    title,
                    language,
                    raw_text,
                    settings_json,
                    last_event_index,
                    generated_timeline_json,
                    generated_signature,
                    generated_at,
                    question_count,
                    chunk_count,
                    estimated_sec,
                    category,
                    color,
                    pinned,
                    sort_order,
                    created_at,
                    updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, '', '', '', ?, 0, 0.0, ?, ?, ?, ?, ?, ?)
                """,
                (
                    nid,
                    title,
                    language,
                    raw_text,
                    settings_json,
                    last_event_index,
                    q_count,
                    eff_category,
                    eff_color,
                    eff_pinned,
                    eff_sort,
                    now,
                    now,
                ),
            )
    return get_note(nid) or {}


def update_note_meta(
    note_id: str,
    category: Optional[str] = None,
    color: Optional[str] = None,
    pinned: Optional[bool] = None,
    sort_order: Optional[int] = None,
    archived: Optional[bool] = None,
) -> Optional[dict[str, Any]]:
    """Update ONLY visual/organizational metadata (category, color, pinned, archived, sort_order) without altering script_status."""
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        existing = conn.execute(
            "SELECT category, color, pinned, archived, sort_order FROM notes WHERE id = ?",
            (note_id,),
        ).fetchone()
        if not existing:
            return None

        eff_category = (
            _ensure_category_exists(conn, category, now)
            if category is not None
            else (existing["category"] or "General")
        )
        eff_color = (
            _validate_color(color)
            if color is not None
            else _validate_color(existing["color"])
        )
        old_pinned = int(existing["pinned"] or 0)
        eff_archived = (1 if archived else 0) if archived is not None else int(existing["archived"] or 0)
        if pinned is not None:
            eff_pinned = 1 if pinned else 0
        elif archived is True:
            # Automatically unpin when archiving so Pinned section stays uncluttered
            eff_pinned = 0
        else:
            eff_pinned = old_pinned

        if sort_order is not None:
            eff_sort = int(sort_order)
        elif eff_pinned != old_pinned:
            eff_sort = _top_sort_order_for_group(conn, eff_pinned, exclude_id=note_id)
        else:
            eff_sort = int(existing["sort_order"] or 0)

        conn.execute(
            """
            UPDATE notes
            SET category = ?, color = ?, pinned = ?, archived = ?, sort_order = ?, updated_at = ?
            WHERE id = ?
            """,
            (eff_category, eff_color, eff_pinned, eff_archived, eff_sort, now, note_id),
        )
    return get_note(note_id)


def duplicate_note(note_id: str) -> Optional[dict[str, Any]]:
    """Clone an existing note with fresh study progress, unpinned/unarchived, and '(Copy)' title."""
    orig = get_note(note_id)
    if not orig:
        return None
    base_title = str(orig.get("title") or "Untitled Study Note").strip()
    copy_title = f"{base_title} (Copy)"
    return upsert_note(
        title=copy_title,
        raw_text=str(orig.get("raw_text") or ""),
        language=str(orig.get("language") or "en"),
        settings=dict(orig.get("settings") or {}),
        note_id=None,
        last_event_index=0,
        category=str(orig.get("category") or "General"),
        color=str(orig.get("color") or "default"),
        pinned=False,
    )


def reorder_notes(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Atomically update (pinned, sort_order) for drag-and-drop reordering and return updated note list."""
    init_db()
    with _connect() as conn:
        for item in items:
            nid = str(item.get("id") or "").strip()
            if not nid:
                continue
            p_val = 1 if item.get("pinned") else 0
            s_val = int(item.get("sort_order", 0))
            conn.execute(
                "UPDATE notes SET pinned = ?, sort_order = ? WHERE id = ?",
                (p_val, s_val, nid),
            )
    return list_notes()


def update_note_settings(note_id: str, settings: dict[str, Any]) -> Optional[dict[str, Any]]:
    """Update a note's per-note settings_json and immediately refresh duration/chunk metrics for generated notes."""
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    settings_json = json.dumps(settings or {}, ensure_ascii=False)
    with _connect() as conn:
        existing = conn.execute(
            """
            SELECT raw_text,
                   CASE WHEN generated_timeline_json != '' THEN 1 ELSE 0 END AS has_gen
            FROM notes WHERE id = ?
            """,
            (note_id,),
        ).fetchone()
        if not existing:
            return None

        if existing["has_gen"] and (existing["raw_text"] or "").strip():
            q_count, chunk_count, est_sec = _compute_note_metrics(
                existing["raw_text"],
                settings or {},
            )
            conn.execute(
                """
                UPDATE notes
                SET settings_json = ?,
                    question_count = ?,
                    chunk_count = ?,
                    estimated_sec = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (settings_json, q_count, chunk_count, est_sec, now, note_id),
            )
        else:
            conn.execute(
                "UPDATE notes SET settings_json = ?, updated_at = ? WHERE id = ?",
                (settings_json, now, note_id),
            )
    return get_note(note_id)


def save_note_generation(
    note_id: str,
    timeline_dict: dict[str, Any],
    signature: str,
    question_count: int,
    chunk_count: int,
    estimated_sec: float,
) -> Optional[dict[str, Any]]:
    """Persist a generated full-note dictation timeline, signature, and summary metrics."""
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    tl_json = _compress_timeline_json(timeline_dict)
    total_events = len(timeline_dict.get("events") or [])
    with _connect() as conn:
        cur = conn.execute(
            """
            UPDATE notes
            SET generated_timeline_json = ?,
                generated_signature = ?,
                generated_at = ?,
                question_count = ?,
                chunk_count = ?,
                estimated_sec = ?,
                total_events = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                tl_json,
                signature,
                now,
                int(question_count),
                int(chunk_count),
                float(estimated_sec),
                int(total_events),
                now,
                note_id,
            ),
        )
        if cur.rowcount == 0:
            return None
    return get_note(note_id)


def update_note_progress(note_id: str, last_event_index: int) -> bool:
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        cur = conn.execute(
            "UPDATE notes SET last_event_index = ?, updated_at = ? WHERE id = ?",
            (max(0, last_event_index), now, note_id),
        )
        return cur.rowcount > 0


def update_note_study_progress(
    note_id: str,
    *,
    last_event_index: Optional[int] = None,
    last_question_id: Optional[str] = None,
    completed_question_ids: Optional[list[str]] = None,
    flagged_question_ids: Optional[list[str]] = None,
) -> Optional[dict[str, Any]]:
    """Update per-question study progress and flagged bookmarks without altering script_status."""
    init_db()
    now = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        existing = conn.execute(
            """
            SELECT last_event_index, last_question_id, completed_question_ids_json, flagged_question_ids_json
            FROM notes
            WHERE id = ?
            """,
            (note_id,),
        ).fetchone()
        if not existing:
            return None

        eff_idx = (
            max(0, int(last_event_index))
            if last_event_index is not None
            else int(existing["last_event_index"] or 0)
        )
        eff_q_id = (
            str(last_question_id).strip()
            if last_question_id is not None
            else str(existing["last_question_id"] or "")
        )
        eff_completed = (
            _normalize_id_list(completed_question_ids)
            if completed_question_ids is not None
            else _parse_json_id_list(existing["completed_question_ids_json"])
        )
        eff_flagged = (
            _normalize_id_list(flagged_question_ids)
            if flagged_question_ids is not None
            else _parse_json_id_list(existing["flagged_question_ids_json"])
        )

        conn.execute(
            """
            UPDATE notes
            SET last_event_index = ?,
                last_question_id = ?,
                completed_question_ids_json = ?,
                flagged_question_ids_json = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (
                eff_idx,
                eff_q_id,
                json.dumps(eff_completed, ensure_ascii=False),
                json.dumps(eff_flagged, ensure_ascii=False),
                now,
                note_id,
            ),
        )
    return {
        "last_event_index": eff_idx,
        "last_question_id": eff_q_id,
        "completed_question_ids": eff_completed,
        "flagged_question_ids": eff_flagged,
    }


def delete_note(note_id: str) -> bool:
    init_db()
    with _connect() as conn:
        cur = conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        return cur.rowcount > 0


def export_library_backup() -> dict[str, Any]:
    """Export all categories & notes (omitting regenerable timelines) into a portable JSON backup."""
    init_db()
    cats = list_categories()
    full_notes = list_notes(slim=False)
    exported_notes: list[dict[str, Any]] = []
    for n in full_notes:
        exported_notes.append(
            {
                "id": n["id"],
                "title": n["title"],
                "language": n["language"],
                "raw_text": n["raw_text"],
                "settings": n["settings"],
                "category": n["category"],
                "color": n["color"],
                "pinned": n["pinned"],
                "archived": n.get("archived", False),
                "sort_order": n["sort_order"],
                "last_event_index": n["last_event_index"],
                "last_question_id": n["last_question_id"],
                "completed_question_ids": n["completed_question_ids"],
                "flagged_question_ids": n["flagged_question_ids"],
                "created_at": n["created_at"],
                "updated_at": n["updated_at"],
            }
        )
    return {
        "version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "categories": cats,
        "notes": exported_notes,
    }


def restore_library_backup(payload: dict[str, Any]) -> dict[str, Any]:
    """Safely merge-restore categories and notes from a backup payload without deleting existing notes."""
    if not isinstance(payload, dict):
        raise ValueError("Backup payload must be a JSON object.")
    raw_notes = payload.get("notes")
    if not isinstance(raw_notes, list):
        raise ValueError("Backup payload must include a 'notes' list.")

    init_db()
    now = datetime.now(timezone.utc).isoformat()
    restored_categories = 0
    raw_cats = payload.get("categories")
    if isinstance(raw_cats, list):
        with _connect() as conn:
            for cat in raw_cats:
                clean = str(cat or "").strip()[:32].strip()
                if not clean:
                    continue
                exists = conn.execute(
                    "SELECT 1 FROM categories WHERE LOWER(name) = LOWER(?)",
                    (clean,),
                ).fetchone()
                _ensure_category_exists(conn, clean, now)
                if not exists:
                    restored_categories += 1

    restored_notes = 0
    for item in raw_notes:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip() or "Restored Study Note"
        raw_text = str(item.get("raw_text") or "")
        lang = str(item.get("language") or "en").strip().lower()
        if lang not in ("en", "ne"):
            lang = "en"
        nid = str(item.get("id") or "").strip() or None
        settings_val = item.get("settings") if isinstance(item.get("settings"), dict) else None
        category = str(item.get("category")).strip() if item.get("category") is not None else None
        color = str(item.get("color")).strip() if item.get("color") is not None else None
        pinned = bool(item.get("pinned")) if "pinned" in item and item.get("pinned") is not None else None
        sort_order = int(item["sort_order"]) if item.get("sort_order") is not None else None
        last_ev_idx = max(0, int(item.get("last_event_index") or 0))

        saved = upsert_note(
            title=title,
            raw_text=raw_text,
            language=lang,
            settings=settings_val,
            note_id=nid,
            last_event_index=last_ev_idx,
            category=category,
            color=color,
            pinned=pinned,
            sort_order=sort_order,
        )
        saved_id = saved.get("id")
        if saved_id:
            if "archived" in item and item.get("archived") is not None:
                update_note_meta(saved_id, archived=bool(item.get("archived")))
            update_note_study_progress(
                saved_id,
                last_event_index=last_ev_idx,
                last_question_id=str(item.get("last_question_id") or ""),
                completed_question_ids=_normalize_id_list(item.get("completed_question_ids")),
                flagged_question_ids=_normalize_id_list(item.get("flagged_question_ids")),
            )
            restored_notes += 1

    return {
        "ok": True,
        "restored_notes": restored_notes,
        "restored_categories": restored_categories,
    }


_PROVIDER_COST_PER_1M_CHARS: dict[str, float] = {
    "edge": 0.0,
    "gemini": 10.0,
    "azure": 16.0,
    "aws": 16.0,
}


def record_provider_usage(
    provider: str,
    chars: int,
    *,
    is_failover: bool = False,
    month_key: Optional[str] = None,
) -> None:
    """Increment monthly character/clip/failover counters for a freshly synthesized TTS clip."""
    prov = (provider or "").strip().lower()
    if not prov:
        return
    init_db()
    now_dt = datetime.now(timezone.utc)
    mkey = (month_key or now_dt.strftime("%Y-%m")).strip()
    now_iso = now_dt.isoformat()
    safe_chars = max(0, int(chars))
    fb_inc = 1 if is_failover else 0
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO provider_usage (month_key, provider, chars_count, clips_count, failover_count, updated_at)
            VALUES (?, ?, ?, 1, ?, ?)
            ON CONFLICT(month_key, provider) DO UPDATE SET
                chars_count = chars_count + excluded.chars_count,
                clips_count = clips_count + excluded.clips_count,
                failover_count = failover_count + excluded.failover_count,
                updated_at = excluded.updated_at
            """,
            (mkey, prov, safe_chars, fb_inc, now_iso),
        )


def get_monthly_provider_usage(month_key: Optional[str] = None) -> dict[str, Any]:
    """Return monthly TTS usage stats and estimated USD cost across all 4 providers."""
    init_db()
    mkey = (month_key or datetime.now(timezone.utc).strftime("%Y-%m")).strip()
    by_provider: dict[str, dict[str, int]] = {}
    with _connect() as conn:
        rows = conn.execute(
            """
            SELECT provider, chars_count, clips_count, failover_count
            FROM provider_usage
            WHERE month_key = ?
            """,
            (mkey,),
        ).fetchall()
    for row in rows:
        by_provider[str(row["provider"]).lower()] = {
            "chars_count": int(row["chars_count"] or 0),
            "clips_count": int(row["clips_count"] or 0),
            "failover_count": int(row["failover_count"] or 0),
        }

    ordered = ("edge", "gemini", "azure", "aws")
    providers_out: list[dict[str, Any]] = []
    for prov in ordered:
        stats = by_provider.get(prov, {"chars_count": 0, "clips_count": 0, "failover_count": 0})
        rate = _PROVIDER_COST_PER_1M_CHARS.get(prov, 0.0)
        est_cost = round((stats["chars_count"] / 1_000_000.0) * rate, 4)
        providers_out.append(
            {
                "provider": prov,
                "chars_count": stats["chars_count"],
                "clips_count": stats["clips_count"],
                "failover_count": stats["failover_count"],
                "est_cost_usd": est_cost,
            }
        )
    return {
        "month": mkey,
        "providers": providers_out,
    }
