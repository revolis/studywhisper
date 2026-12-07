"""iPhone 17 PWA touch icon generator, live SSE Remote Command Hub, and Apple Shortcuts helpers."""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

from PIL import Image, ImageDraw

from .auth import append_shortcut_token
from .config import ICONS_DIR, ensure_data_dirs
from .models import DictationSettings, ParseOptions, QuestionSelection
from .parser import parse_document
from .questions import format_question_label, group_blocks_into_questions
from .storage import list_notes
from .timeline import build_timeline_from_text

VALID_ICON_SIZES = frozenset({180, 192, 512})

SUPPORTED_REMOTE_ACTIONS = frozenset(
    {
        "play",
        "pause",
        "toggle",
        "stop",
        "repeat",
        "next",
        "prev",
        "next_q",
        "prev_q",
        "jump",
        "start",
        "load_note",
        "speed",
        "advance_mode",
        "blind_mode",
    }
)


# ── PNG Touch Icon Generator (Pillow) ────────────────────────────────────────


def _make_diagonal_gradient(
    size: int,
    top_left: tuple[int, int, int],
    bottom_right: tuple[int, int, int],
) -> Image.Image:
    """Create a smooth RGB diagonal gradient quickly by generating a small ramp and resizing."""
    grid = 64
    small = Image.new("RGB", (grid, grid))
    px = small.load()
    denom = float(2 * (grid - 1))
    r0, g0, b0 = top_left
    r1, g1, b1 = bottom_right
    for y in range(grid):
        for x in range(grid):
            t = (x + y) / denom
            px[x, y] = (
                int(round(r0 + (r1 - r0) * t)),
                int(round(g0 + (g1 - g0) * t)),
                int(round(b0 + (b1 - b0) * t)),
            )
    return small.resize((size, size), Image.Resampling.BILINEAR)


def _render_studywhisper_icon(size: int) -> Image.Image:
    """Render a crisp dark-midnight + warm-amber/teal waveform StudyWhisper icon at `size x size`."""
    scale = 4
    s = size * scale

    # Full-bleed dark-midnight diagonal gradient (#1e293b -> #0b0f17) so iOS squircle never shows black corners
    bg = _make_diagonal_gradient(s, (30, 41, 59), (11, 15, 23)).convert("RGBA")
    accent_rgb = _make_diagonal_gradient(s, (245, 185, 113), (94, 234, 212))

    # Helper to composite an alpha mask painted with the amber->teal accent gradient
    def _composite_accent(mask: Image.Image, opacity: float = 1.0) -> None:
        nonlocal bg
        if opacity < 1.0:
            mask = mask.point(lambda a: int(round(a * opacity)))
        layer = accent_rgb.copy()
        layer.putalpha(mask)
        bg = Image.alpha_composite(bg, layer)

    def _u(v: float) -> float:
        return (v / 128.0) * s

    # Outer soft harmonic ring (r=38, stroke=5, opacity=0.35)
    ring_outer_mask = Image.new("L", (s, s), 0)
    d_outer = ImageDraw.Draw(ring_outer_mask)
    r_out = _u(38)
    cx = cy = _u(64)
    d_outer.ellipse(
        [cx - r_out, cy - r_out, cx + r_out, cy + r_out],
        outline=255,
        width=max(2, int(round(_u(5)))),
    )
    _composite_accent(ring_outer_mask, opacity=0.35)

    # Inner harmonic ring (r=24, stroke=5, opacity=0.65)
    ring_inner_mask = Image.new("L", (s, s), 0)
    d_inner = ImageDraw.Draw(ring_inner_mask)
    r_in = _u(24)
    d_inner.ellipse(
        [cx - r_in, cy - r_in, cx + r_in, cy + r_in],
        outline=255,
        width=max(2, int(round(_u(5)))),
    )
    _composite_accent(ring_inner_mask, opacity=0.65)

    # Three crisp vertical rounded waveform bars matching web/icon.svg (x=52, 64, 76)
    bars_mask = Image.new("L", (s, s), 0)
    d_bars = ImageDraw.Draw(bars_mask)
    bar_w = _u(6.5)
    half_w = bar_w / 2.0
    radius = half_w
    bars = [
        (52.0, 50.0, 78.0),
        (64.0, 42.0, 86.0),
        (76.0, 54.0, 74.0),
    ]
    for bx, y0, y1 in bars:
        x_px = _u(bx)
        d_bars.rounded_rectangle(
            [x_px - half_w, _u(y0), x_px + half_w, _u(y1)],
            radius=radius,
            fill=255,
        )
    _composite_accent(bars_mask, opacity=1.0)

    final_img = bg.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    return final_img


def get_pwa_icon_png(size: int) -> Path:
    """Return cached PNG icon path for size in {180, 192, 512}, generating it on first request."""
    if size not in VALID_ICON_SIZES:
        raise ValueError(f"Unsupported PWA icon size: {size}. Expected one of {sorted(VALID_ICON_SIZES)}.")
    ensure_data_dirs()
    out_path = ICONS_DIR / f"icon_{size}.png"
    if not out_path.exists() or out_path.stat().st_size < 500:
        img = _render_studywhisper_icon(size)
        img.save(out_path, format="PNG", optimize=True)
    return out_path


# ── Live Remote Command Hub (SSE + State Snapshot) ───────────────────────────


class RemoteCommandHub:
    """In-memory pub/sub hub bridging Apple Shortcuts REST triggers to live iPhone PWA SSE streams."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._state: dict[str, Any] = {
            "playing": False,
            "waiting_for_tap": False,
            "note_id": "",
            "note_title": "",
            "current_question_label": "",
            "current_question_num": "",
            "total_questions": 0,
            "event_index": 0,
            "total_events": 0,
            "writing_speed": 1.0,
            "advance_mode": "auto",
            "updated_at": "",
        }

    @property
    def connected_clients(self) -> int:
        return len(self._subscribers)

    def subscribe(self) -> asyncio.Queue[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=64)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.discard(queue)

    def update_state(self, partial: dict[str, Any]) -> dict[str, Any]:
        """Merge latest live playback snapshot from the active PWA player."""
        for key, val in partial.items():
            if key in self._state and val is not None:
                self._state[key] = val
        self._state["updated_at"] = datetime.now(timezone.utc).isoformat()
        return self.get_state()

    def build_spoken_summary(self) -> str:
        """Build a concise Siri / Shortcuts spoken status summary."""
        st = self._state
        if st["waiting_for_tap"]:
            status_word = "waiting for your tap"
        elif st["playing"]:
            status_word = "playing"
        else:
            status_word = "paused"

        q_label = str(st.get("current_question_label") or "").strip()
        q_num = str(st.get("current_question_num") or "").strip()
        total_q = int(st.get("total_questions") or 0)
        note_title = str(st.get("note_title") or "").strip()

        if q_label and total_q > 0:
            if q_label.upper().startswith("Q") and q_num:
                return f"Currently on Question {q_num} of {total_q}, {status_word}."
            return f"Currently on {q_label} of {total_q}, {status_word}."
        if q_num and total_q > 0:
            return f"Currently on Question {q_num} of {total_q}, {status_word}."
        if note_title:
            return f"Loaded {note_title}, {status_word}."
        if st["playing"]:
            return "StudyWhisper is playing."
        return "StudyWhisper is idle and ready."

    def get_state(self) -> dict[str, Any]:
        return {
            **self._state,
            "connected_clients": self.connected_clients,
            "spoken_summary": self.build_spoken_summary(),
        }

    def _spoken_confirmation(self, action: str, payload: dict[str, Any]) -> str:
        if action == "play":
            return "Resuming StudyWhisper playback."
        if action == "pause":
            return "Paused StudyWhisper."
        if action == "toggle":
            return "Toggled StudyWhisper playback."
        if action == "stop":
            return "Stopped StudyWhisper."
        if action == "repeat":
            return "Repeating current phrase."
        if action == "next":
            return "Skipping to next phrase."
        if action == "prev":
            return "Going back to previous sentence."
        if action == "next_q":
            return "Jumping to the next question."
        if action == "prev_q":
            return "Going back to the previous question."
        if action == "jump":
            target_q = str(payload.get("q") or "").strip()
            return f"Jumping to Question {target_q}." if target_q else "Jumping question."
        if action == "start":
            if payload.get("expression"):
                return f"Starting custom queue {payload['expression']}."
            if payload.get("start_question"):
                return f"Starting StudyWhisper from Question {payload['start_question']}."
            return "Starting StudyWhisper dictation."
        if action == "load_note":
            return "Loading note into StudyWhisper."
        if action == "speed":
            if payload.get("value") is not None:
                return f"Writing speed set to {payload['value']}x."
            if payload.get("delta") is not None:
                delta = float(payload["delta"])
                return "Faster writing pace." if delta > 0 else "Slower writing pace."
            return "Updated writing speed."
        if action == "advance_mode":
            mode = str(payload.get("mode") or "").strip()
            return f"Advance mode set to {mode}." if mode else "Toggled advance mode."
        if action == "blind_mode":
            open_flag = payload.get("open")
            if open_flag is True:
                return "Opened Blind Touch Pad."
            if open_flag is False:
                return "Closed Blind Touch Pad."
            return "Toggled Blind Touch Pad."
        return f"Sent {action} command."

    def publish(self, action: str, payload: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Broadcast a remote control command to all active SSE subscribers."""
        act = (action or "").strip().lower()
        if act not in SUPPORTED_REMOTE_ACTIONS:
            raise ValueError(
                f"Unsupported remote action '{action}'. Allowed: {', '.join(sorted(SUPPORTED_REMOTE_ACTIONS))}."
            )

        clean_payload = {k: v for k, v in (payload or {}).items() if v is not None}
        cmd = {
            "id": f"cmd_{uuid.uuid4().hex[:10]}",
            "action": act,
            "payload": clean_payload,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }

        delivered = 0
        for q in list(self._subscribers):
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(cmd)
                delivered += 1
            except Exception:
                self._subscribers.discard(q)

        return {
            "ok": True,
            "action": act,
            "delivered_to": delivered,
            "spoken_confirmation": self._spoken_confirmation(act, clean_payload),
            "command": cmd,
        }


# Global hub singleton used by FastAPI routes
remote_hub = RemoteCommandHub()


# ── Apple Shortcuts Menu & Recipe Builders ───────────────────────────────────


def build_library_menu(base_url: str, shortcut_token: str = "") -> dict[str, Any]:
    """Return all saved notes formatted with a 1-action Apple Shortcuts `menu_map`."""
    base = base_url.rstrip("/")
    notes = list_notes()
    items: list[dict[str, Any]] = []
    menu_map: dict[str, str] = {}
    titles: list[str] = []

    for note in notes:
        doc = parse_document(note.get("raw_text", ""), ParseOptions(strip_citations=True))
        questions = group_blocks_into_questions(doc)
        total_q = len(questions)
        q_labels = [format_question_label(q.language, q.number_label) for q in questions]
        nid = note["id"]
        title = str(note.get("title") or "Untitled Note").strip()
        label = f"{title} ({total_q} Qs)" if total_q > 0 else title
        if label in menu_map:
            label = f"{label} [{nid[-4:]}]"

        launch_url = append_shortcut_token(
            f"{base}/?note={quote(nid)}&tab=study&autoplay=1",
            shortcut_token,
        )
        menu_map[label] = nid
        titles.append(label)
        items.append(
            {
                "id": nid,
                "title": title,
                "language": note.get("language", "en"),
                "total_questions": total_q,
                "question_labels": q_labels,
                "last_event_index": note.get("last_event_index", 0),
                "updated_at": note.get("updated_at", ""),
                "launch_url": launch_url,
                "menu_label": label,
            }
        )

    return {
        "count": len(items),
        "items": items,
        "menu_map": menu_map,
        "titles": titles,
    }


def build_note_questions_menu(note: dict[str, Any], base_url: str) -> dict[str, Any]:
    """Return detected QuestionEntries + Apple Shortcuts `question_map` for a saved note."""
    del base_url  # reserved for future deep-link helpers
    cfg = DictationSettings(
        parse=ParseOptions(strip_citations=True),
        question_selection=QuestionSelection(mode="all"),
    )
    tl = build_timeline_from_text(note.get("raw_text", ""), cfg)
    questions = tl.all_questions

    question_map: dict[str, str] = {}
    for q in questions:
        q_label = format_question_label(q.language, q.number_label)
        preview = q.title_preview
        if len(preview) > 54:
            preview = preview[:51].rstrip() + "..."
        key = f"{q_label}: {preview}" if preview else q_label
        if key in question_map:
            key = f"{key} (#{q.order_index + 1})"
        question_map[key] = q.canonical_number

    return {
        "note_id": note["id"],
        "title": note.get("title", ""),
        "total_questions": len(questions),
        "questions": [q.model_dump() for q in questions],
        "question_map": question_map,
    }


def get_shortcut_recipes(base_url: str, shortcut_token: str = "") -> list[dict[str, Any]]:
    """Build 6 pre-filled, ready-to-copy Apple Shortcuts recipes targeting `base_url`."""
    base = base_url.rstrip("/")
    tok = (shortcut_token or "").strip()

    def _u(path: str) -> str:
        return append_shortcut_token(f"{base}{path}", tok)

    mp3_example_body = json.dumps(
        {
            "note_id": "starter_en_mis",
            "mode": "all",
            "writing_speed_multiplier": 1.0,
            "bitrate": "96k",
        },
        indent=2,
    )
    menu_url = _u("/api/ios/library/menu")
    launch_tmpl = _u("/?note={NOTE_ID}&mode=custom&queue=5,7,13&tab=study&blind=1&autoplay=1")
    launch_step_url = _u("/?note=[Chosen Value]&tab=study&blind=1&autoplay=1")
    add_note_url = _u("/api/ios/notes/add?auto_load=1")
    toggle_url = _u("/api/ios/cmd/toggle")
    jump_url = _u("/api/ios/cmd/jump?q=6")
    jump_step_url = _u("/api/ios/cmd/jump?q=[Provided Input]")
    repeat_url = _u("/api/ios/cmd/repeat")
    speed_url = _u("/api/ios/cmd/speed?delta=-0.1")
    mp3_url = _u("/api/ios/export/mp3")

    return [
        {
            "id": "launch_choose_note",
            "title": "Launch & Choose Note + Start Q# / Queue",
            "icon": "📚",
            "category": "launch",
            "description": "Pick any saved StudyWhisper note from an iPhone menu, optionally enter a start Q# or queue (like 5, 7, 13), and open straight into the Blind Study Player.",
            "method": "GET",
            "url": menu_url,
            "launch_template": launch_tmpl,
            "content_type": "",
            "body": "",
            "params_hint": "Returns menu_map dictionary for 1-action Choose from List",
            "steps": [
                f"Add 'Get Contents of URL' → GET {menu_url}.",
                "Add 'Get Dictionary Value' for key 'menu_map', then 'Choose from List' to pick your note ID.",
                f"Add 'Open URLs' → {launch_step_url} (add &mode=from&start=13 or &mode=custom&queue=5,7,13 anytime).",
            ],
            "testable": False,
            "test_action": None,
            "test_payload": {},
        },
        {
            "id": "add_note_share",
            "title": "Add Q&A from Clipboard or Share Sheet",
            "icon": "📋",
            "category": "capture",
            "description": "Copy AI-generated English or Nepali Q&A notes from ChatGPT/Perplexity/Safari and send them directly into your StudyWhisper Library in one tap.",
            "method": "POST",
            "url": add_note_url,
            "content_type": "text/plain",
            "body": "Q1. What is Personal Selling?\nAns: Personal selling is face-to-face communication that persuades buyers.",
            "params_hint": "Optional query params: ?title=My+Notes&auto_load=1 (accepts raw text/plain OR JSON)",
            "steps": [
                "Enable 'Show in Share Sheet' (accept Text) or start with 'Get Clipboard'.",
                f"Add 'Get Contents of URL' → POST {add_note_url} with Request Body = File (Shortcut Input / Clipboard) and Header Content-Type: text/plain.",
                "Add 'Show Notification' displaying Dictionary Value 'spoken_confirmation' (or 'Open URLs' with 'launch_url').",
            ],
            "testable": False,
            "test_action": None,
            "test_payload": {},
        },
        {
            "id": "action_button_toggle",
            "title": "Action Button: Play / Pause Toggle",
            "icon": "⏯️",
            "category": "remote",
            "description": "Bind your iPhone 17 Action Button or Double Back Tap to pause, resume, or advance hands-free while holding your pen.",
            "method": "GET",
            "url": toggle_url,
            "content_type": "",
            "body": "",
            "params_hint": "Also supports /play, /pause, /stop",
            "steps": [
                f"Create a new Shortcut with 1 action: 'Get Contents of URL' → GET {toggle_url}.",
                "Optionally add 'Vibrate Device' for subtle silent haptic confirmation.",
                "Open iPhone Settings → Action Button → Shortcut (or Accessibility → Touch → Back Tap) and select this Shortcut.",
            ],
            "testable": True,
            "test_action": "toggle",
            "test_payload": {},
        },
        {
            "id": "quick_jump_question",
            "title": "Quick Jump to Q# (e.g. Q11 → Q6)",
            "icon": "🧭",
            "category": "remote",
            "description": "Say 'Hey Siri, Jump Question' or tap once to stop Q11 mid-writing and jump straight to Q6 (or any Q#) live.",
            "method": "GET",
            "url": jump_url,
            "content_type": "",
            "body": "",
            "params_hint": "Query param: ?q=<number> (supports ASCII 6 or Nepali ६)",
            "steps": [
                "Add 'Ask for Input' (Number) with prompt 'Jump to which Question #?'.",
                f"Add 'Get Contents of URL' → GET {jump_step_url}.",
                "Add 'Speak Text' with Dictionary Value 'spoken_confirmation' for hands-free Siri feedback.",
            ],
            "testable": True,
            "test_action": "jump",
            "test_payload": {"q": "6"},
        },
        {
            "id": "repeat_and_speed",
            "title": "Repeat Phrase / Writing Pause Speed",
            "icon": "🔁",
            "category": "remote",
            "description": "Instantly repeat the last dictated chunk — or create a companion trigger using /speed?delta=-0.1 for more handwriting time.",
            "method": "GET",
            "url": repeat_url,
            "content_type": "",
            "body": "",
            "params_hint": f"Speed shortcut: {speed_url} (slower) or delta=0.1 (faster)",
            "steps": [
                f"Add 'Get Contents of URL' → GET {repeat_url} (or {speed_url}).",
                "Assign to Triple Back Tap or Siri phrase 'Repeat StudyWhisper'.",
                "While writing in Blind Touch Mode, trigger anytime without looking at the screen.",
            ],
            "testable": True,
            "test_action": "repeat",
            "test_payload": {},
        },
        {
            "id": "direct_mp3_export",
            "title": "Direct Offline MP3 Export to iPhone Files",
            "icon": "💾",
            "category": "export",
            "description": "Bake a full note or custom subset (e.g. Q5, Q7, Q13) into a mastered offline MP3 and save straight to iPhone Files / Apple Books.",
            "method": "POST",
            "url": mp3_url,
            "content_type": "application/json",
            "body": mp3_example_body,
            "params_hint": "JSON fields: note_id (or text), mode ('all'|'from'|'custom'), start_question, expression, writing_speed_multiplier, bitrate",
            "steps": [
                f"Add 'Get Contents of URL' → POST {mp3_url} with JSON body specifying note_id (and optional mode/expression like '5, 7, 13').",
                "Add 'Save File' (Ask Where to Save or target iCloud Drive/StudyWhisper) taking the MP3 output directly.",
                "Play offline anytime in Files, Apple Music, or Lock Screen with zero Wi-Fi needed!",
            ],
            "testable": False,
            "test_action": None,
            "test_payload": {},
        },
    ]
