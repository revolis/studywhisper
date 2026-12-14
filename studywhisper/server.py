"""FastAPI backend for StudyWhisper Studio, Eyes-Free Player & Offline MP3 Exporter."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import re
import socket
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import quote, urlparse

from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

from .auth import (
    append_shortcut_token,
    clear_session_cookie,
    get_client_ip,
    get_or_create_shortcut_token,
    is_auth_enabled,
    is_public_path,
    is_public_unprotected,
    is_request_authenticated,
    login_rate_limiter,
    set_session_cookie,
    verify_pin,
    verify_shortcut_token,
)
from .config import (
    CHIMES_DIR,
    CLIPS_DIR,
    EXPORTS_DIR,
    MAX_CLIP_CACHE_MB,
    ROOT_DIR,
    VOICE_CATALOG,
    ensure_data_dirs,
    get_public_provider_status,
    load_credentials,
    load_glossary,
    resolve_phone_base_url,
    save_credentials,
    save_glossary,
)
from .providers import get_failover_circuit_status, reset_failover_circuit
from .ios_shortcuts import (
    VALID_ICON_SIZES,
    build_library_menu,
    build_note_questions_menu,
    get_pwa_icon_png,
    get_shortcut_recipes,
    remote_hub,
)
from .models import (
    DictationEvent,
    DictationSettings,
    DictationTimeline,
    Language,
    ParseOptions,
    ProviderName,
    QuestionSelection,
)
from .parser import parse_document
from .questions import format_question_label, group_blocks_into_questions, parse_question_expression_detailed
from .samples import ENGLISH_SAMPLE_QA, MULTI_QUESTION_SET_SAMPLE, NEPALI_SAMPLE_QA, SHORT_BILINGUAL_DEMO
from .storage import (
    add_category,
    compute_note_generation_signature,
    delete_category,
    delete_note,
    duplicate_note,
    export_library_backup,
    get_monthly_provider_usage,
    get_note,
    init_db,
    list_categories,
    list_notes,
    reorder_notes,
    restore_library_backup,
    save_note_generation,
    update_note_meta,
    update_note_progress,
    update_note_settings,
    update_note_study_progress,
    upsert_note,
)
from .synthesizer import (
    export_timeline_to_mp3,
    format_text_for_spelling,
    get_event_cached_clip_path,
    get_storage_stats,
    prune_clip_cache,
    safe_concurrency_for_provider,
    synthesize_event_audio,
    synthesize_event_audio_meta,
    synthesize_span_cached,
)
from .timeline import build_timeline_from_text, compute_event_audio_key

logger = logging.getLogger("studywhisper")

WEB_DIR = ROOT_DIR / "web"

# In-memory background export job tracker, cancellation flags & strong task references
EXPORT_JOBS: dict[str, dict[str, Any]] = {}
ACTIVE_EXPORT_TASKS: set[asyncio.Task[Any]] = set()
ACTIVE_EXPORT_TASKS_BY_ID: dict[str, asyncio.Task[Any]] = {}
EXPORT_CANCEL_EVENTS: dict[str, asyncio.Event] = {}

# In-memory background note-generation job tracker, tasks & cancellation flags
GENERATE_JOBS: dict[str, dict[str, Any]] = {}
ACTIVE_GENERATE_TASKS: dict[str, asyncio.Task[Any]] = {}
GENERATE_CANCEL_EVENTS: dict[str, asyncio.Event] = {}

# Seed Phase 15 Sprint A study telemetry fields on remote_hub state
remote_hub._state.setdefault("remaining_sec", None)
remote_hub._state.setdefault("completed_count", 0)
remote_hub._state.setdefault("flagged_count", 0)


def _build_allowed_cors_origins() -> list[str]:
    """Build explicit CORS allowlist from configured public base URL if present."""
    origins: list[str] = []
    try:
        pub = (load_credentials().public_base_url or "").strip()
        if pub:
            parsed = urlparse(pub if "://" in pub else f"https://{pub}")
            if parsed.scheme and parsed.netloc:
                origins.append(f"{parsed.scheme}://{parsed.netloc}")
    except Exception:
        pass
    return origins


_LOCAL_LAN_ORIGIN_REGEX = (
    r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|"
    r"10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$"
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_data_dirs()
    init_db()
    creds = load_credentials()
    if is_public_unprotected(creds.public_base_url):
        logger.warning(
            "SECURITY WARNING: StudyWhisper public_base_url (%s) is set without STUDYWHISPER_PIN! "
            "Set STUDYWHISPER_PIN before exposing this server publicly or storing cloud TTS API keys.",
            creds.public_base_url,
        )
    yield


class AuthMiddleware:
    """Pure ASGI PIN + Shortcut Token gate protecting /api/* without buffering SSE streams."""

    def __init__(self, asgi_app: Any) -> None:
        self.app = asgi_app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = (scope.get("method") or "GET").upper()
        path = scope.get("path") or "/"

        if (
            method == "OPTIONS"
            or is_public_path(path)
            or not path.startswith("/api/")
            or not is_auth_enabled()
        ):
            await self.app(scope, receive, send)
            return

        request = Request(scope)
        if is_request_authenticated(request):
            await self.app(scope, receive, send)
            return

        resp = JSONResponse(
            status_code=401,
            content={"detail": "Authentication required", "auth_required": True},
        )
        await resp(scope, receive, send)


app = FastAPI(title="StudyWhisper", version="1.0.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(AuthMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_build_allowed_cors_origins(),
    allow_origin_regex=_LOCAL_LAN_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_lan_ip() -> str:
    """Detect local Wi-Fi/LAN IP so user can open StudyWhisper on their phone."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


# ── Request Models ───────────────────────────────────────────────────────────


class PruneCacheRequest(BaseModel):
    max_mb: Optional[float] = Field(default=None, ge=0.0, le=50000.0)


class TimelineRequest(BaseModel):
    text: str
    settings: DictationSettings = Field(default_factory=DictationSettings)


class DetectQuestionsRequest(BaseModel):
    text: str = ""
    parse: ParseOptions = Field(default_factory=ParseOptions)
    expression: str = ""
    settings: Optional[DictationSettings] = None


class EventAudioRequest(BaseModel):
    event: DictationEvent
    settings: DictationSettings = Field(default_factory=DictationSettings)


class PreparePackRequest(BaseModel):
    text: Optional[str] = None
    settings: DictationSettings = Field(default_factory=DictationSettings)
    events: Optional[list[DictationEvent]] = None


class LoginRequest(BaseModel):
    pin: str = ""


class ExportRequest(BaseModel):
    text: str
    title: str = "StudyWhisper_Notes"
    bitrate: str = "96k"
    settings: DictationSettings = Field(default_factory=DictationSettings)


class CredentialsUpdateRequest(BaseModel):
    gemini_api_key: Optional[str] = None
    gemini_model: Optional[str] = None
    azure_speech_key: Optional[str] = None
    azure_speech_region: Optional[str] = None
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: Optional[str] = None


class TestVoiceRequest(BaseModel):
    provider: ProviderName = "edge"
    language: Language = "en"
    voice: str = ""
    gentle_eq_enabled: bool = True
    rate: float = 0.90


class GlossaryUpdateRequest(BaseModel):
    use_defaults: Optional[bool] = None
    custom: dict[str, str] = Field(default_factory=dict)


class SpellAudioRequest(BaseModel):
    text: str
    language: Language = "en"
    settings: DictationSettings = Field(default_factory=DictationSettings)


class SaveNoteRequest(BaseModel):
    id: Optional[str] = None
    title: str
    raw_text: str = ""
    language: str = "en"
    settings: Optional[dict[str, Any]] = None
    last_event_index: int = 0
    category: Optional[str] = None
    color: Optional[str] = None
    pinned: Optional[bool] = None


class UpdateNoteMetaRequest(BaseModel):
    category: Optional[str] = None
    color: Optional[str] = None
    pinned: Optional[bool] = None
    archived: Optional[bool] = None


class ReorderNoteItem(BaseModel):
    id: str
    pinned: bool = False
    sort_order: int = 0


class ReorderNotesRequest(BaseModel):
    items: list[ReorderNoteItem] = Field(default_factory=list)


class AddCategoryRequest(BaseModel):
    name: str


class UpdateNoteSettingsRequest(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)


class GenerateNoteRequest(BaseModel):
    settings: Optional[dict[str, Any]] = None
    prewarm_audio: bool = True
    only_if_cached: bool = False


class ImportSampleRequest(BaseModel):
    title: Optional[str] = None


class ProgressUpdateRequest(BaseModel):
    last_event_index: int


class StudyProgressUpdateRequest(BaseModel):
    last_event_index: Optional[int] = None
    last_question_id: Optional[str] = None
    completed_question_ids: Optional[list[str]] = None
    flagged_question_ids: Optional[list[str]] = None


class NetworkConfigUpdateRequest(BaseModel):
    public_base_url: str = ""


class RemoteStateUpdateRequest(BaseModel):
    playing: Optional[bool] = None
    waiting_for_tap: Optional[bool] = None
    note_id: Optional[str] = None
    note_title: Optional[str] = None
    current_question_label: Optional[str] = None
    current_question_num: Optional[str] = None
    total_questions: Optional[int] = None
    event_index: Optional[int] = None
    total_events: Optional[int] = None
    writing_speed: Optional[float] = None
    advance_mode: Optional[str] = None
    remaining_sec: Optional[float] = None
    completed_count: Optional[int] = None
    flagged_count: Optional[int] = None


class RemoteCommandRequest(BaseModel):
    action: str
    q: Optional[str] = None
    note_id: Optional[str] = None
    sample: Optional[str] = None
    mode: Optional[str] = None
    start_question: Optional[str] = None
    expression: Optional[str] = None
    delta: Optional[float] = None
    value: Optional[float] = None
    blind: Optional[bool] = None
    open: Optional[bool] = None


class IosExportMp3Request(BaseModel):
    note_id: Optional[str] = None
    text: Optional[str] = None
    title: Optional[str] = None
    mode: Literal["all", "from", "custom"] = "all"
    start_question: Optional[str] = None
    expression: str = ""
    writing_speed_multiplier: float = Field(default=1.0, ge=0.4, le=2.5)
    bitrate: str = "96k"
    study_mode: Optional[Literal["understand_and_dictate", "direct_chunk", "listen_only"]] = None
    chunk_repeat_count: Optional[int] = Field(default=None, ge=1, le=10)
    soft_auto_repeat: Optional[bool] = None


def _network_config_payload(request: Request) -> dict[str, Any]:
    port = request.url.port or 8765
    lan_ip = get_lan_ip()
    lan_url = f"http://{lan_ip}:{port}"
    creds = load_credentials()
    public_base_url = (creds.public_base_url or "").strip().rstrip("/")
    effective = resolve_phone_base_url(lan_ip, port)
    return {
        "lan_ip": lan_ip,
        "lan_url": lan_url,
        "public_base_url": public_base_url,
        "effective_phone_url": effective,
    }


def _parse_bool_query(val: Optional[str]) -> Optional[bool]:
    if val is None:
        return None
    s = val.strip().lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off"):
        return False
    return None


def _ascii_mp3_filename(title: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9_\- ]+", "", title).strip()
    slug = re.sub(r"\s+", "_", slug)[:48] or "StudyWhisper_iPhone"
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{slug}_{stamp}.mp3"


# ── Utility & Config Endpoints ───────────────────────────────────────────────


@app.get("/api/health")
async def health(request: Request) -> dict[str, Any]:
    net = _network_config_payload(request)
    return {
        "status": "ok",
        "version": "1.0.0",
        "lan_ip": net["lan_ip"],
        "lan_url": net["lan_url"],
        "public_base_url": net["public_base_url"],
        "phone_url": net["effective_phone_url"],
        "auth_enabled": is_auth_enabled(),
        "public_unprotected_warning": is_public_unprotected(net["public_base_url"]),
    }


# ── Personal PIN & Shortcut Token Auth Endpoints (Always Public) ─────────────


@app.get("/api/auth/status")
async def auth_status(request: Request) -> dict[str, Any]:
    enabled = is_auth_enabled()
    authed = is_request_authenticated(request)
    token = get_or_create_shortcut_token() if (authed or not enabled) else ""
    return {
        "auth_enabled": enabled,
        "authenticated": authed,
        "shortcut_token": token,
    }


@app.post("/api/auth/login")
async def auth_login(req: LoginRequest, request: Request) -> JSONResponse:
    if not is_auth_enabled():
        resp = JSONResponse(
            {
                "ok": True,
                "authenticated": True,
                "shortcut_token": get_or_create_shortcut_token(),
            }
        )
        set_session_cookie(resp, request)
        return resp

    client_ip = get_client_ip(request)
    if login_rate_limiter.is_rate_limited(client_ip):
        raise HTTPException(
            status_code=429,
            detail="Too many failed PIN attempts. Please wait 60 seconds and try again.",
        )

    if not verify_pin(req.pin):
        login_rate_limiter.record_failure(client_ip)
        raise HTTPException(status_code=401, detail="Incorrect PIN.")

    login_rate_limiter.record_success(client_ip)
    resp = JSONResponse(
        {
            "ok": True,
            "authenticated": True,
            "shortcut_token": get_or_create_shortcut_token(),
        }
    )
    set_session_cookie(resp, request)
    return resp


@app.post("/api/auth/logout")
async def auth_logout(request: Request) -> JSONResponse:
    resp = JSONResponse({"ok": True})
    clear_session_cookie(resp, request)
    return resp


@app.get("/api/network/config")
async def get_network_config(request: Request) -> dict[str, Any]:
    return _network_config_payload(request)


@app.post("/api/network/config")
async def update_network_config(req: NetworkConfigUpdateRequest, request: Request) -> dict[str, Any]:
    raw = (req.public_base_url or "").strip().rstrip("/")
    if raw and not raw.lower().startswith(("http://", "https://")):
        raw = f"https://{raw}"
    save_credentials({"public_base_url": raw})
    return _network_config_payload(request)


@app.get("/api/network/qr")
async def network_qr(request: Request) -> Response:
    """Return a PNG QR code pointing directly to this PC's effective iPhone URL."""
    import qrcode

    net = _network_config_payload(request)
    phone_url = net["effective_phone_url"]
    qr = qrcode.QRCode(box_size=8, border=2)
    qr.add_data(phone_url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0f172a", back_color="#ffffff")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png")


_BUILTIN_SAMPLES: list[dict[str, str]] = [
    {
        "id": "nepali_marketing",
        "title": "Nepali Q&A · व्यक्तिगत विक्रय (Personal Selling)",
        "language": "ne",
        "text": NEPALI_SAMPLE_QA,
    },
    {
        "id": "english_mis",
        "title": "English Q&A · Marketing Information System (MIS)",
        "language": "en",
        "text": ENGLISH_SAMPLE_QA,
    },
    {
        "id": "short_bilingual",
        "title": "Quick Bilingual Test (EN + NE · ~1 min)",
        "language": "ne",
        "text": SHORT_BILINGUAL_DEMO,
    },
    {
        "id": "multi_question_set",
        "title": "Full 15-Question Exam Set (Q1–Q15 · Start & Jump Demo)",
        "language": "en",
        "text": MULTI_QUESTION_SET_SAMPLE,
    },
]
_BUILTIN_SAMPLES_BY_ID: dict[str, dict[str, str]] = {s["id"]: s for s in _BUILTIN_SAMPLES}


@app.get("/api/samples")
async def get_samples() -> dict[str, Any]:
    return {"samples": _BUILTIN_SAMPLES}


@app.get("/api/voices")
async def get_voices() -> dict[str, Any]:
    return {
        "providers": get_public_provider_status(),
        "voices": VOICE_CATALOG,
    }


@app.post("/api/settings/credentials")
async def update_credentials(req: CredentialsUpdateRequest) -> dict[str, Any]:
    save_credentials(req.model_dump(exclude_none=True))
    return {"ok": True, "providers": get_public_provider_status()}


@app.get("/api/settings/glossary")
async def api_get_glossary() -> dict[str, Any]:
    """Return built-in academic & user custom pronunciation glossary."""
    return load_glossary()


@app.post("/api/settings/glossary")
async def api_save_glossary(req: GlossaryUpdateRequest) -> dict[str, Any]:
    """Save user custom pronunciation glossary and built-in defaults toggle."""
    return save_glossary(req.custom, use_defaults=req.use_defaults)


@app.get("/api/providers/usage")
async def api_provider_usage(month: Optional[str] = Query(default=None)) -> dict[str, Any]:
    """Return monthly TTS character/clip/failover telemetry + Edge failover circuit status."""
    usage = get_monthly_provider_usage(month_key=month)
    return {
        **usage,
        "edge_circuit": get_failover_circuit_status(),
    }


@app.post("/api/providers/reset-failover")
async def api_reset_failover_circuit() -> dict[str, Any]:
    """Manually reset the Edge TTS auto-failover cooldown circuit."""
    return {
        "ok": True,
        "edge_circuit": reset_failover_circuit(),
    }


@app.post("/api/audio/spell")
async def api_spell_audio(req: SpellAudioRequest) -> FileResponse:
    """Spell out a word, acronym, or short dictated phrase letter-by-letter into a cached MP3."""
    spell_text, spell_lang = format_text_for_spelling(req.text, language=req.language)
    if not spell_text:
        raise HTTPException(status_code=400, detail="No speakable word found to spell.")
    try:
        mp3_path = await synthesize_span_cached(
            text=spell_text,
            lang=spell_lang,
            settings=req.settings,
            rate_scale=0.82,
            volume_db=0.0,
            is_cue=False,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Spelling synthesis failed: {exc}") from exc
    return FileResponse(
        str(mp3_path),
        media_type="audio/mpeg",
        headers={
            "X-StudyWhisper-Spell-Text": quote(spell_text[:200]),
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )


@app.post("/api/settings/test-voice")
async def test_voice(req: TestVoiceRequest) -> FileResponse:
    sample_text = (
        "व्यक्तिगत बिक्री अत्यन्तै उपयोगी र स्पष्ट अभ्यास माध्यम हो।"
        if req.language == "ne"
        else "Take a deep breath, hold your pen comfortably, and write clearly."
    )
    settings = DictationSettings(
        provider=req.provider,
        gentle_eq_enabled=req.gentle_eq_enabled,
        voice_en=req.voice if req.language == "en" else "en-IN-NeerjaNeural",
        voice_ne=req.voice if req.language == "ne" else "ne-NP-HemkalaNeural",
    )
    try:
        mp3_path = await synthesize_span_cached(
            text=sample_text,
            lang=req.language,
            settings=settings,
            rate_scale=req.rate,
            volume_db=0.0,
            is_cue=False,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return FileResponse(str(mp3_path), media_type="audio/mpeg")


# ── Timeline, Question Detection & Audio Playback Endpoints ──────────────────


@app.post("/api/questions/detect")
async def detect_questions(req: DetectQuestionsRequest) -> dict[str, Any]:
    """Detect all questions in raw pasted Q&A text and optionally evaluate a queue expression."""
    if not req.text.strip():
        return {
            "total_questions": 0,
            "questions": [],
            "matched_question_ids": [],
            "matched_labels": [],
            "invalid_tokens": [],
        }

    if req.settings is not None:
        cfg = req.settings.model_copy(
            update={
                "parse": req.parse,
                "question_selection": QuestionSelection(mode="all"),
            }
        )
    else:
        cfg = DictationSettings(
            parse=req.parse,
            question_selection=QuestionSelection(mode="all"),
        )

    tl = build_timeline_from_text(req.text, cfg)
    questions = tl.all_questions

    expr = (req.expression or "").strip()
    if expr:
        matched, invalid_tokens = parse_question_expression_detailed(expr, questions)
    else:
        matched = questions
        invalid_tokens = []

    return {
        "total_questions": len(questions),
        "questions": [q.model_dump() for q in questions],
        "matched_question_ids": [q.question_id for q in matched],
        "matched_labels": [q.display_label or format_question_label(q.language, q.number_label) for q in matched],
        "invalid_tokens": invalid_tokens,
    }


@app.post("/api/timeline")
async def create_timeline(req: TimelineRequest) -> dict[str, Any]:
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="Please paste your Q&A text first.")
    tl = build_timeline_from_text(req.text, req.settings)
    return tl.model_dump()


@app.post("/api/estimate")
async def estimate_timeline_duration(req: TimelineRequest) -> dict[str, Any]:
    """Fast lightweight duration estimator (~100B response) for instant settings/script time previews."""
    if not req.text.strip():
        return {
            "estimated_total_sec": 0.0,
            "estimated_writing_pause_sec": 0.0,
            "question_count": 0,
            "active_question_count": 0,
            "chunk_count": 0,
            "event_count": 0,
        }
    tl = build_timeline_from_text(req.text, req.settings)
    return {
        "estimated_total_sec": tl.estimated_total_sec,
        "estimated_writing_pause_sec": tl.estimated_writing_pause_sec,
        "question_count": len(tl.all_questions),
        "active_question_count": len(tl.active_questions),
        "chunk_count": tl.chunk_count,
        "event_count": len(tl.events),
    }


@app.post("/api/audio/event")
async def get_event_audio(req: EventAudioRequest) -> FileResponse:
    try:
        mp3_path, actual_provider, did_failover = await synthesize_event_audio_meta(req.event, req.settings)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not mp3_path or not mp3_path.exists():
        raise HTTPException(status_code=404, detail="Event has no spoken audio.")
    audio_key = req.event.audio_key or compute_event_audio_key(req.event) or req.event.id
    return FileResponse(
        str(mp3_path),
        media_type="audio/mpeg",
        headers={
            "X-StudyWhisper-Provider": actual_provider,
            "X-StudyWhisper-Failover": "1" if did_failover else "0",
            "X-StudyWhisper-Audio-Key": audio_key,
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    )


@app.post("/api/audio/prepare-pack")
async def prepare_offline_pack(req: PreparePackRequest) -> dict[str, Any]:
    """Pre-synthesize and deduplicate all unique audio clips for Zero-Signal School Offline Packs."""
    if req.events:
        events = list(req.events)
    elif req.text and req.text.strip():
        tl = build_timeline_from_text(req.text, req.settings)
        events = tl.events
    else:
        raise HTTPException(status_code=400, detail="Provide either text or events to prepare offline pack.")

    # Deduplicate playable events by content-hash audio_key while preserving order
    unique_events: list[tuple[str, DictationEvent]] = []
    seen_keys: set[str] = set()
    for ev in events:
        if ev.kind == "pause":
            continue
        key = ev.audio_key or compute_event_audio_key(ev) or ev.id
        if key not in seen_keys:
            seen_keys.add(key)
            unique_events.append((key, ev))

    sem = asyncio.Semaphore(safe_concurrency_for_provider(req.settings.provider))
    results_by_key: dict[str, dict[str, Any]] = {}

    async def _worker(key: str, ev: DictationEvent) -> None:
        async with sem:
            mp3_path, actual_provider, _ = await synthesize_event_audio_meta(ev, req.settings)
            if mp3_path and mp3_path.exists():
                results_by_key[key] = {
                    "audio_key": key,
                    "clip_name": mp3_path.name,
                    "url": f"/api/audio/clip/{mp3_path.name}",
                    "size_bytes": mp3_path.stat().st_size,
                    "provider": actual_provider,
                }

    try:
        await asyncio.gather(*(_worker(k, ev) for k, ev in unique_events))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Pack synthesis failed: {exc}") from exc

    clips_out = [results_by_key[k] for k, _ in unique_events if k in results_by_key]
    total_bytes = sum(int(c["size_bytes"]) for c in clips_out)
    return {
        "total_events": len(events),
        "total_unique": len(clips_out),
        "total_bytes": total_bytes,
        "audio_quality": req.settings.audio_quality,
        "clips": clips_out,
    }


@app.get("/api/audio/clip/{clip_name}")
async def get_cached_audio_clip(clip_name: str) -> FileResponse:
    """Safely serve a cached MP3 clip from CLIPS_DIR or CHIMES_DIR with immutable browser caching."""
    safe = Path(clip_name).name
    if safe != clip_name or ".." in clip_name or not safe.lower().endswith(".mp3"):
        raise HTTPException(status_code=404, detail="Audio clip not found.")

    target: Optional[Path] = None
    for directory in (CLIPS_DIR, CHIMES_DIR):
        cand = directory / safe
        if cand.exists() and cand.is_file():
            target = cand
            break

    if not target:
        raise HTTPException(status_code=404, detail="Audio clip not found.")

    return FileResponse(
        str(target),
        media_type="audio/mpeg",
        headers={"Cache-Control": "private, max-age=31536000, immutable"},
    )


# ── Offline MP3 Export Endpoints ─────────────────────────────────────────────


def _safe_filename(title: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9\u0900-\u097F_\- ]+", "", title).strip()
    slug = re.sub(r"\s+", "_", slug)[:48] or "StudyWhisper_Notes"
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{slug}_{stamp}.mp3"


def _prune_old_export_jobs(max_keep: int = 50) -> None:
    """Keep in-memory EXPORT_JOBS bounded by dropping oldest finished jobs."""
    if len(EXPORT_JOBS) <= max_keep:
        return
    finished_ids = [
        jid for jid, info in EXPORT_JOBS.items() if info.get("status") != "running"
    ]
    for jid in finished_ids[: max(0, len(EXPORT_JOBS) - max_keep)]:
        EXPORT_JOBS.pop(jid, None)


def _schedule_background_cache_prune_if_needed() -> None:
    """Auto-prune LRU clip cache asynchronously when disk usage exceeds MAX_CLIP_CACHE_MB."""
    async def _maybe_prune() -> None:
        try:
            stats = await asyncio.to_thread(get_storage_stats)
            cap_bytes = int(MAX_CLIP_CACHE_MB) * 1024 * 1024
            if stats["clip_bytes"] > cap_bytes:
                await asyncio.to_thread(prune_clip_cache)
        except Exception:
            pass

    try:
        asyncio.create_task(_maybe_prune())
    except RuntimeError:
        pass


@app.get("/api/storage/stats")
async def api_storage_stats() -> dict[str, Any]:
    """Return disk usage stats for cached voice clips, exported MP3s, and SQLite library DB."""
    return await asyncio.to_thread(get_storage_stats)


@app.post("/api/storage/prune-cache")
async def api_prune_cache(
    req: Optional[PruneCacheRequest] = Body(default=None),
) -> dict[str, Any]:
    """LRU-evict oldest cached voice clips down to `max_mb` (or default cap) and trim old exports."""
    max_mb = req.max_mb if req is not None else None
    return await asyncio.to_thread(prune_clip_cache, max_mb)


@app.post("/api/export/start")
async def start_export(req: ExportRequest) -> dict[str, Any]:
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="Cannot export empty notes.")

    ensure_data_dirs()
    _prune_old_export_jobs(max_keep=50)
    tl = build_timeline_from_text(req.text, req.settings)
    job_id = uuid.uuid4().hex[:12]
    filename = _safe_filename(req.title)
    out_path = EXPORTS_DIR / filename

    unique_count = len(_collect_unique_playable_events(tl.events))
    started_mono = time.monotonic()
    prior_sec = 0.45 if req.settings.provider == "gemini" else 0.14

    EXPORT_JOBS[job_id] = {
        "job_id": job_id,
        "status": "running",
        "done": 0,
        "total": unique_count,
        "percent": 0,
        "eta_sec": round(unique_count * prior_sec, 1) if unique_count > 0 else 0.0,
        "message": "Starting export...",
        "filename": filename,
        "download_url": f"/api/export/download/{filename}",
        "size_bytes": 0,
        "error": None,
        "active_question_ids": tl.active_question_ids,
        "active_question_count": len(tl.active_questions),
        "total_question_count": len(tl.all_questions),
    }

    cancel_event = asyncio.Event()
    EXPORT_CANCEL_EVENTS[job_id] = cancel_event

    async def _run_job() -> None:
        initial_cached: Optional[int] = None

        def _progress(cur: int, tot: int, msg: str) -> None:
            nonlocal initial_cached
            if cancel_event.is_set() or EXPORT_JOBS[job_id]["status"] == "cancelled":
                return
            if initial_cached is None:
                initial_cached = cur
            EXPORT_JOBS[job_id]["done"] = cur
            EXPORT_JOBS[job_id]["total"] = tot
            EXPORT_JOBS[job_id]["message"] = msg
            if tot > 0:
                EXPORT_JOBS[job_id]["percent"] = min(99, int(round((cur / tot) * 100)))
                rem = max(0, tot - cur)
                synth_done = max(0, cur - (initial_cached or 0))
                if rem == 0:
                    EXPORT_JOBS[job_id]["eta_sec"] = 1.5
                elif synth_done >= 3:
                    elapsed = max(0.1, time.monotonic() - started_mono)
                    rate = max(0.1, synth_done / elapsed)
                    EXPORT_JOBS[job_id]["eta_sec"] = round((rem / rate) + 1.5, 1)
                else:
                    EXPORT_JOBS[job_id]["eta_sec"] = round((rem * prior_sec) + 1.5, 1)

        try:
            await export_timeline_to_mp3(
                tl,
                out_path,
                title=req.title,
                bitrate=req.bitrate,
                concurrency=None,
                progress_cb=_progress,
                cancel_event=cancel_event,
            )
            if cancel_event.is_set() or EXPORT_JOBS[job_id]["status"] == "cancelled":
                try:
                    out_path.unlink(missing_ok=True)
                except OSError:
                    pass
                EXPORT_JOBS[job_id]["status"] = "cancelled"
                EXPORT_JOBS[job_id]["eta_sec"] = None
                EXPORT_JOBS[job_id]["message"] = "Export cancelled."
                return
            EXPORT_JOBS[job_id]["status"] = "completed"
            EXPORT_JOBS[job_id]["percent"] = 100
            EXPORT_JOBS[job_id]["eta_sec"] = 0.0
            EXPORT_JOBS[job_id]["size_bytes"] = out_path.stat().st_size if out_path.exists() else 0
            EXPORT_JOBS[job_id]["message"] = "Offline MP3 ready to download!"
        except asyncio.CancelledError:
            try:
                out_path.unlink(missing_ok=True)
            except OSError:
                pass
            EXPORT_JOBS[job_id]["status"] = "cancelled"
            EXPORT_JOBS[job_id]["eta_sec"] = None
            EXPORT_JOBS[job_id]["message"] = "Export cancelled."
        except Exception as exc:
            if cancel_event.is_set() or EXPORT_JOBS[job_id]["status"] == "cancelled":
                try:
                    out_path.unlink(missing_ok=True)
                except OSError:
                    pass
                EXPORT_JOBS[job_id]["status"] = "cancelled"
                EXPORT_JOBS[job_id]["eta_sec"] = None
                EXPORT_JOBS[job_id]["message"] = "Export cancelled."
            else:
                EXPORT_JOBS[job_id]["status"] = "failed"
                EXPORT_JOBS[job_id]["eta_sec"] = None
                EXPORT_JOBS[job_id]["error"] = str(exc)
                EXPORT_JOBS[job_id]["message"] = f"Export failed: {exc}"
        finally:
            ACTIVE_EXPORT_TASKS_BY_ID.pop(job_id, None)
            EXPORT_CANCEL_EVENTS.pop(job_id, None)

    task = asyncio.create_task(_run_job())
    ACTIVE_EXPORT_TASKS.add(task)
    ACTIVE_EXPORT_TASKS_BY_ID[job_id] = task
    task.add_done_callback(ACTIVE_EXPORT_TASKS.discard)
    return EXPORT_JOBS[job_id]


@app.get("/api/export/status/{job_id}")
async def export_status(job_id: str) -> dict[str, Any]:
    job = EXPORT_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Export job not found.")
    return job


@app.post("/api/export/cancel/{job_id}")
async def cancel_export(job_id: str) -> dict[str, Any]:
    """Cancel an in-flight MP3 export job cleanly."""
    job = EXPORT_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Export job not found.")
    if job.get("status") == "running":
        ev = EXPORT_CANCEL_EVENTS.get(job_id)
        if ev:
            ev.set()
        job["status"] = "cancelled"
        job["eta_sec"] = None
        job["message"] = "Export cancelled."
        t = ACTIVE_EXPORT_TASKS_BY_ID.get(job_id)
        if t and not t.done():
            t.cancel()
    return {
        "ok": True,
        "job_id": job_id,
        "status": job.get("status", "cancelled"),
    }


@app.get("/api/exports")
async def list_exports() -> dict[str, Any]:
    ensure_data_dirs()
    files = sorted(EXPORTS_DIR.glob("*.mp3"), key=lambda p: p.stat().st_mtime, reverse=True)
    return {
        "exports": [
            {
                "filename": f.name,
                "size_bytes": f.stat().st_size,
                "modified_at": datetime.fromtimestamp(f.stat().st_mtime).isoformat(),
                "download_url": f"/api/export/download/{f.name}",
            }
            for f in files[:30]
        ]
    }


@app.delete("/api/exports/{filename}")
async def delete_export(filename: str) -> dict[str, Any]:
    """Safely delete an exported MP3 file from EXPORTS_DIR."""
    safe = Path(filename).name
    if safe != filename or ".." in filename or "/" in filename or "\\" in filename or not safe.lower().endswith(".mp3"):
        raise HTTPException(status_code=404, detail="Exported MP3 not found.")
    target = EXPORTS_DIR / safe
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Exported MP3 not found.")
    try:
        target.unlink()
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Failed to delete export: {exc}") from exc
    return {"ok": True, "filename": safe}


@app.get("/api/export/download/{filename}")
async def download_export(filename: str) -> FileResponse:
    # Prevent directory traversal
    safe = Path(filename).name
    target = EXPORTS_DIR / safe
    if not target.exists():
        raise HTTPException(status_code=404, detail="Exported MP3 not found.")
    return FileResponse(
        str(target),
        media_type="audio/mpeg",
        filename=safe,
        headers={"Content-Disposition": f'attachment; filename="{safe}"'},
    )


# ── Study Library Endpoints ──────────────────────────────────────────────────


@app.get("/api/library")
async def api_list_library(slim: Optional[str] = Query(default=None)) -> dict[str, Any]:
    is_slim = bool(_parse_bool_query(slim))
    return {"notes": list_notes(slim=is_slim)}


@app.get("/api/library/backup")
async def api_export_library_backup() -> dict[str, Any]:
    """Export all notes, categories, settings, and study progress as a portable JSON backup."""
    return export_library_backup()


@app.post("/api/library/restore")
async def api_restore_library_backup(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Safely merge-restore notes and categories from a StudyWhisper JSON backup."""
    try:
        return restore_library_backup(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/library/{note_id}")
async def api_get_note(note_id: str) -> dict[str, Any]:
    note = get_note(note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")
    return note


_SAMPLE_DEFAULT_META: dict[str, tuple[str, str]] = {
    "nepali_marketing": ("Nepali", "purple"),
    "english_mis": ("English", "blue"),
    "multi_question_set": ("Past Papers", "teal"),
    "short_bilingual": ("Revision", "yellow"),
}


@app.post("/api/library")
async def api_save_note(req: SaveNoteRequest) -> dict[str, Any]:
    settings_to_save = req.settings
    if settings_to_save is None and not req.id:
        settings_to_save = DictationSettings().model_dump()
    saved = upsert_note(
        title=req.title.strip() or "Untitled Study Note",
        raw_text=req.raw_text,
        language=req.language,
        settings=settings_to_save,
        note_id=req.id,
        last_event_index=req.last_event_index,
        category=req.category,
        color=req.color,
        pinned=req.pinned,
    )
    return saved


@app.post("/api/library/reorder")
async def api_reorder_notes(req: ReorderNotesRequest) -> dict[str, Any]:
    """Persist atomic drag-and-drop note order across PINNED and NOTES sections."""
    notes = reorder_notes([item.model_dump() for item in req.items])
    return {"ok": True, "notes": notes}


@app.post("/api/library/from-sample/{sample_id}")
async def api_import_sample_note(
    sample_id: str,
    req: Optional[ImportSampleRequest] = Body(default=None),
) -> dict[str, Any]:
    """Import a built-in sample as a brand-new saved Note with smart category, pastel color & Neerja/Hemkala/3x defaults."""
    sample = _BUILTIN_SAMPLES_BY_ID.get(sample_id)
    if not sample:
        raise HTTPException(status_code=404, detail=f"Unknown sample: {sample_id}")
    custom_title = (req.title or "").strip() if req else ""
    default_cat, default_color = _SAMPLE_DEFAULT_META.get(sample_id, ("General", "default"))
    saved = upsert_note(
        title=custom_title or sample["title"],
        raw_text=sample["text"],
        language=sample["language"],
        settings=DictationSettings().model_dump(),
        last_event_index=0,
        category=default_cat,
        color=default_color,
    )
    return saved


@app.patch("/api/library/{note_id}/meta")
async def api_update_note_meta(
    note_id: str,
    req: UpdateNoteMetaRequest,
) -> dict[str, Any]:
    """Update a note's category, pastel color, pinned, or archived flag without invalidating its generated script."""
    updated = update_note_meta(
        note_id,
        category=req.category,
        color=req.color,
        pinned=req.pinned,
        archived=req.archived,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Note not found.")
    return updated


@app.post("/api/library/{note_id}/duplicate")
async def api_duplicate_note(note_id: str) -> dict[str, Any]:
    """Duplicate an existing note with fresh progress and '(Copy)' suffix."""
    cloned = duplicate_note(note_id)
    if not cloned:
        raise HTTPException(status_code=404, detail="Note not found.")
    return cloned


@app.patch("/api/library/{note_id}/settings")
async def api_update_note_settings(
    note_id: str,
    req: UpdateNoteSettingsRequest,
) -> dict[str, Any]:
    """Validate and save per-note DictationSettings without modifying other notes."""
    try:
        normalized = DictationSettings(**req.settings).model_dump()
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid settings: {exc}") from exc

    updated = update_note_settings(note_id, normalized)
    if not updated:
        raise HTTPException(status_code=404, detail="Note not found.")
    return updated


def _prepare_note_generation(
    note_id: str,
    req: Optional[GenerateNoteRequest],
    *,
    persist_settings: bool = True,
) -> tuple[str, DictationSettings, DictationTimeline, bool, Optional[dict[str, Any]]]:
    """Validate note + settings and build the complete base DictationTimeline for all questions."""
    note = get_note(note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")

    raw_text = (note.get("raw_text") or "").strip()
    if not raw_text:
        raise HTTPException(
            status_code=400,
            detail="Please add or paste Q&A text into this note before generating.",
        )

    body = req or GenerateNoteRequest()
    pending_settings_dict: Optional[dict[str, Any]] = None
    if body.settings is not None:
        try:
            note_settings_dict = DictationSettings(**body.settings).model_dump()
        except (ValidationError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"Invalid settings: {exc}") from exc
        if persist_settings:
            update_note_settings(note_id, note_settings_dict)
        else:
            pending_settings_dict = note_settings_dict
    else:
        note_settings_dict = note.get("settings") or {}

    try:
        base_settings = DictationSettings(**note_settings_dict)
    except Exception:
        base_settings = DictationSettings()

    # Always generate & persist the complete base timeline covering ALL questions in this note
    full_settings = base_settings.model_copy(
        update={"question_selection": QuestionSelection(mode="all")}
    )
    tl = build_timeline_from_text(raw_text, full_settings)
    return raw_text, full_settings, tl, body.prewarm_audio, pending_settings_dict


def _collect_unique_playable_events(
    events: list[DictationEvent],
) -> list[tuple[str, DictationEvent]]:
    """Deduplicate playable (non-pause) events by audio_key while preserving order."""
    unique_events: list[tuple[str, DictationEvent]] = []
    seen_keys: set[str] = set()
    for ev in events:
        if ev.kind == "pause":
            continue
        key = ev.audio_key or compute_event_audio_key(ev) or ev.id
        if key not in seen_keys:
            seen_keys.add(key)
            unique_events.append((key, ev))
    return unique_events


def _prune_old_generate_jobs(max_keep: int = 80) -> None:
    """Keep in-memory GENERATE_JOBS bounded by dropping oldest finished jobs."""
    if len(GENERATE_JOBS) <= max_keep:
        return
    finished_ids = [
        jid for jid, info in GENERATE_JOBS.items() if info.get("status") != "running"
    ]
    for jid in finished_ids[: max(0, len(GENERATE_JOBS) - max_keep)]:
        GENERATE_JOBS.pop(jid, None)


def _public_generate_job_snapshot(job: dict[str, Any]) -> dict[str, Any]:
    """Return a clean public status dict without internal bookkeeping keys."""
    snap = {k: v for k, v in job.items() if not k.startswith("_")}
    started_mono = job.get("_started_mono")
    if snap.get("status") == "running" and isinstance(started_mono, (int, float)):
        snap["elapsed_sec"] = round(max(0.0, time.monotonic() - started_mono), 2)
    return snap


@app.post("/api/library/{note_id}/generate/start")
async def api_start_note_generation(
    note_id: str,
    req: Optional[GenerateNoteRequest] = Body(default=None),
) -> dict[str, Any]:
    """Start an async tracked script & full voice pre-warm generation job with live progress, ETA & cancel."""
    started_mono = time.monotonic()
    only_if_cached = bool(req.only_if_cached) if req else False
    raw_text, full_settings, tl, prewarm_audio, pending_settings = _prepare_note_generation(
        note_id,
        req,
        persist_settings=not only_if_cached,
    )
    ensure_data_dirs()

    unique_events = _collect_unique_playable_events(tl.events) if prewarm_audio else []
    creds = load_credentials()

    cached_hits = 0
    cached_bytes = 0
    uncached_events: list[tuple[str, DictationEvent]] = []
    for key, ev in unique_events:
        cached_path = get_event_cached_clip_path(ev, full_settings, creds=creds)
        if cached_path is not None:
            cached_hits += 1
            try:
                cached_bytes += cached_path.stat().st_size
            except OSError:
                pass
        else:
            uncached_events.append((key, ev))

    total = len(unique_events)
    remaining = len(uncached_events)

    # Silent cache-only sync (e.g. changing Repeat 3x->2x live in Player): never start slow TTS if uncached
    if only_if_cached and prewarm_audio and remaining > 0:
        return {
            "ok": True,
            "skipped_uncached": True,
            "note_id": note_id,
            "remaining": remaining,
            "total": total,
        }

    # Cancel any stale in-flight generation job for the same note so double-clicks never thrash
    for existing_jid, existing_job in list(GENERATE_JOBS.items()):
        if existing_job.get("note_id") == note_id and existing_job.get("status") == "running":
            ev_flag = GENERATE_CANCEL_EVENTS.get(existing_jid)
            if ev_flag:
                ev_flag.set()
            old_task = ACTIVE_GENERATE_TASKS.get(existing_jid)
            if old_task and not old_task.done():
                old_task.cancel()
            existing_job["status"] = "cancelled"
            existing_job["phase"] = "cancelled"
            existing_job["eta_sec"] = None
            existing_job["message"] = "Superseded by newer generation request."

    question_count = len(tl.all_questions)
    chunk_count = tl.chunk_count
    estimated_sec = tl.estimated_total_sec
    job_id = f"gen_{uuid.uuid4().hex[:12]}"
    _prune_old_generate_jobs()

    # Fast-complete immediately when prewarm_audio is disabled or 100% of clips are already cached on disk!
    if not prewarm_audio or remaining == 0:
        if pending_settings is not None:
            update_note_settings(note_id, pending_settings)
        tl_dict = tl.model_dump()
        sig = compute_note_generation_signature(raw_text, full_settings.model_dump())
        saved = save_note_generation(
            note_id=note_id,
            timeline_dict=tl_dict,
            signature=sig,
            question_count=question_count,
            chunk_count=chunk_count,
            estimated_sec=estimated_sec,
        )
        if not saved:
            raise HTTPException(status_code=404, detail="Note not found.")
        note_summary = {k: v for k, v in saved.items() if k != "generated_timeline"}
        elapsed = round(max(0.0, time.monotonic() - started_mono), 2)
        msg = (
            f"All {cached_hits} voice clips ready from cache!"
            if prewarm_audio and cached_hits > 0
            else f"Script ready — {question_count} Qs detected"
        )
        job_data: dict[str, Any] = {
            "job_id": job_id,
            "note_id": note_id,
            "status": "completed",
            "phase": "completed",
            "done": total,
            "total": total,
            "cached_hits": cached_hits,
            "synthesized": 0,
            "total_bytes": cached_bytes,
            "percent": 100,
            "elapsed_sec": elapsed,
            "eta_sec": 0.0,
            "clips_per_sec": 0.0,
            "question_count": question_count,
            "chunk_count": chunk_count,
            "estimated_sec": estimated_sec,
            "message": msg,
            "error": None,
            "note": note_summary,
            "timeline": tl_dict,
            "_started_mono": started_mono,
        }
        GENERATE_JOBS[job_id] = job_data
        return {"ok": True, **_public_generate_job_snapshot(job_data)}

    prior_sec_per_clip = 0.45 if full_settings.provider == "gemini" else 0.14
    init_percent = min(99, int(round((cached_hits / total) * 100))) if total > 0 else 0
    init_eta = round(remaining * prior_sec_per_clip, 1)

    job_state: dict[str, Any] = {
        "job_id": job_id,
        "note_id": note_id,
        "status": "running",
        "phase": "synthesizing",
        "done": cached_hits,
        "total": total,
        "cached_hits": cached_hits,
        "synthesized": 0,
        "total_bytes": cached_bytes,
        "percent": init_percent,
        "elapsed_sec": round(max(0.0, time.monotonic() - started_mono), 2),
        "eta_sec": init_eta,
        "clips_per_sec": 0.0,
        "question_count": question_count,
        "chunk_count": chunk_count,
        "estimated_sec": estimated_sec,
        "message": (
            f"Pre-warming voice clips ({cached_hits}/{total} cached)..."
            if cached_hits > 0
            else f"Synthesizing {total} unique voice clips..."
        ),
        "error": None,
        "note": None,
        "timeline": None,
        "_started_mono": started_mono,
    }
    GENERATE_JOBS[job_id] = job_state

    cancel_event = asyncio.Event()
    GENERATE_CANCEL_EVENTS[job_id] = cancel_event

    async def _run_generate_job() -> None:
        done = cached_hits
        synthesized = 0
        total_bytes = cached_bytes
        synth_started = time.monotonic()
        recent_times: deque[float] = deque(maxlen=24)
        smoothed_rate: Optional[float] = None
        sem = asyncio.Semaphore(safe_concurrency_for_provider(full_settings.provider))

        async def _worker(_key: str, ev: DictationEvent) -> None:
            nonlocal done, synthesized, total_bytes, smoothed_rate
            if cancel_event.is_set():
                return
            async with sem:
                if cancel_event.is_set():
                    return
                mp3_path, _, _ = await synthesize_event_audio_meta(ev, full_settings, creds=creds)
                if cancel_event.is_set():
                    return
                if mp3_path and mp3_path.exists():
                    try:
                        total_bytes += mp3_path.stat().st_size
                    except OSError:
                        pass
                done += 1
                synthesized += 1
                now = time.monotonic()
                recent_times.append(now)
                rem = max(0, total - done)
                synth_elapsed = max(0.05, now - synth_started)

                if synthesized < 3:
                    rate_out = round(synthesized / max(0.25, synth_elapsed), 2)
                    eta_out = round(rem * prior_sec_per_clip, 1) if rem > 0 else 0.0
                else:
                    overall_rate = synthesized / synth_elapsed
                    if len(recent_times) >= 4 and (recent_times[-1] - recent_times[0]) > 0.15:
                        win_rate = (len(recent_times) - 1) / (recent_times[-1] - recent_times[0])
                        blended = 0.65 * win_rate + 0.35 * overall_rate
                    else:
                        blended = overall_rate
                    blended = max(0.05, blended)
                    smoothed_rate = (
                        blended
                        if smoothed_rate is None
                        else (0.35 * blended + 0.65 * smoothed_rate)
                    )
                    rate_out = round(smoothed_rate, 2)
                    eta_out = round(rem / smoothed_rate, 1) if rem > 0 else 0.0

                job_state["done"] = done
                job_state["synthesized"] = synthesized
                job_state["total_bytes"] = total_bytes
                job_state["percent"] = min(99, int(round((done / total) * 100))) if total > 0 else 99
                job_state["elapsed_sec"] = round(max(0.0, now - started_mono), 2)
                job_state["eta_sec"] = eta_out
                job_state["clips_per_sec"] = rate_out
                job_state["message"] = f"Synthesizing voice clips ({done} / {total})..."

        worker_tasks = [asyncio.create_task(_worker(k, ev)) for k, ev in uncached_events]
        try:
            await asyncio.gather(*worker_tasks)
            if cancel_event.is_set() or job_state.get("status") == "cancelled":
                job_state["status"] = "cancelled"
                job_state["phase"] = "cancelled"
                job_state["eta_sec"] = None
                job_state["message"] = "Generation cancelled — completed clips stay cached."
                return

            job_state["phase"] = "saving"
            job_state["message"] = "Saving generated script to library..."
            tl_dict = tl.model_dump()
            sig = compute_note_generation_signature(raw_text, full_settings.model_dump())
            saved = save_note_generation(
                note_id=note_id,
                timeline_dict=tl_dict,
                signature=sig,
                question_count=question_count,
                chunk_count=chunk_count,
                estimated_sec=estimated_sec,
            )
            if not saved:
                raise RuntimeError("Note was deleted while generating.")

            note_summary = {k: v for k, v in saved.items() if k != "generated_timeline"}
            job_state["status"] = "completed"
            job_state["phase"] = "completed"
            job_state["done"] = total
            job_state["percent"] = 100
            job_state["elapsed_sec"] = round(max(0.0, time.monotonic() - started_mono), 2)
            job_state["eta_sec"] = 0.0
            job_state["total_bytes"] = total_bytes
            job_state["note"] = note_summary
            job_state["timeline"] = tl_dict
            job_state["message"] = f"Script & voice ready — {question_count} Qs · {total} clips"
            _schedule_background_cache_prune_if_needed()
        except asyncio.CancelledError:
            for t in worker_tasks:
                if not t.done():
                    t.cancel()
            await asyncio.gather(*worker_tasks, return_exceptions=True)
            job_state["status"] = "cancelled"
            job_state["phase"] = "cancelled"
            job_state["eta_sec"] = None
            job_state["elapsed_sec"] = round(max(0.0, time.monotonic() - started_mono), 2)
            job_state["message"] = "Generation cancelled — completed clips stay cached."
        except Exception as exc:
            for t in worker_tasks:
                if not t.done():
                    t.cancel()
            await asyncio.gather(*worker_tasks, return_exceptions=True)
            if cancel_event.is_set() or job_state.get("status") == "cancelled":
                job_state["status"] = "cancelled"
                job_state["phase"] = "cancelled"
                job_state["eta_sec"] = None
                job_state["message"] = "Generation cancelled — completed clips stay cached."
            else:
                job_state["status"] = "failed"
                job_state["phase"] = "failed"
                job_state["eta_sec"] = None
                job_state["elapsed_sec"] = round(max(0.0, time.monotonic() - started_mono), 2)
                job_state["error"] = str(exc)
                job_state["message"] = f"Voice generation failed: {exc}"
        finally:
            ACTIVE_GENERATE_TASKS.pop(job_id, None)
            GENERATE_CANCEL_EVENTS.pop(job_id, None)

    task = asyncio.create_task(_run_generate_job())
    ACTIVE_GENERATE_TASKS[job_id] = task
    return {"ok": True, **_public_generate_job_snapshot(job_state)}


@app.get("/api/generate/status/{job_id}")
async def api_generate_status(job_id: str) -> dict[str, Any]:
    """Return live progress, honest ETA, and (upon completion) note + timeline for a generation job."""
    job = GENERATE_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Generation job not found.")
    return _public_generate_job_snapshot(job)


@app.post("/api/generate/cancel/{job_id}")
async def api_cancel_generate_job(job_id: str) -> dict[str, Any]:
    """Cancel an in-flight generation job cleanly while keeping already-synthesized clips cached on disk."""
    job = GENERATE_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Generation job not found.")

    if job.get("status") == "running":
        cancel_ev = GENERATE_CANCEL_EVENTS.get(job_id)
        if cancel_ev:
            cancel_ev.set()
        job["status"] = "cancelled"
        job["phase"] = "cancelled"
        job["eta_sec"] = None
        job["message"] = "Generation cancelled — completed clips stay cached."
        task = ACTIVE_GENERATE_TASKS.get(job_id)
        if task and not task.done():
            task.cancel()

    return {
        "ok": True,
        "job_id": job_id,
        "status": job.get("status", "cancelled"),
        "done": job.get("done", 0),
        "total": job.get("total", 0),
    }


@app.post("/api/library/{note_id}/generate")
async def api_generate_note_script(
    note_id: str,
    req: Optional[GenerateNoteRequest] = Body(default=None),
) -> dict[str, Any]:
    """Generate and persist a note's full dictation script and optionally pre-warm unique voice clips."""
    raw_text, full_settings, tl, prewarm_audio, _ = _prepare_note_generation(note_id, req)

    prewarmed_clips = 0
    total_bytes = 0
    if prewarm_audio:
        unique_events = _collect_unique_playable_events(tl.events)
        creds = load_credentials()
        sizes_by_key: dict[str, int] = {}
        uncached_events: list[tuple[str, DictationEvent]] = []

        for key, ev in unique_events:
            cached_path = get_event_cached_clip_path(ev, full_settings, creds=creds)
            if cached_path is not None:
                try:
                    sizes_by_key[key] = cached_path.stat().st_size
                except OSError:
                    sizes_by_key[key] = 0
            else:
                uncached_events.append((key, ev))

        sem = asyncio.Semaphore(safe_concurrency_for_provider(full_settings.provider))

        async def _prewarm_worker(key: str, ev: DictationEvent) -> None:
            async with sem:
                mp3_path, _, _ = await synthesize_event_audio_meta(ev, full_settings, creds=creds)
                if mp3_path and mp3_path.exists():
                    sizes_by_key[key] = mp3_path.stat().st_size

        try:
            if uncached_events:
                await asyncio.gather(*(_prewarm_worker(k, ev) for k, ev in uncached_events))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Voice pre-warming failed: {exc}") from exc

        prewarmed_clips = len(sizes_by_key)
        total_bytes = sum(sizes_by_key.values())

    tl_dict = tl.model_dump()
    sig = compute_note_generation_signature(raw_text, full_settings.model_dump())
    saved = save_note_generation(
        note_id=note_id,
        timeline_dict=tl_dict,
        signature=sig,
        question_count=len(tl.all_questions),
        chunk_count=tl.chunk_count,
        estimated_sec=tl.estimated_total_sec,
    )
    if not saved:
        raise HTTPException(status_code=404, detail="Note not found.")

    # Avoid duplicating the large generated_timeline blob inside both `note` and `timeline`
    note_summary = {k: v for k, v in saved.items() if k != "generated_timeline"}
    return {
        "ok": True,
        "note": note_summary,
        "timeline": tl_dict,
        "prewarmed_clips": prewarmed_clips,
        "total_bytes": total_bytes,
    }


@app.patch("/api/library/{note_id}/progress")
async def api_update_progress(note_id: str, req: ProgressUpdateRequest) -> dict[str, Any]:
    ok = update_note_progress(note_id, req.last_event_index)
    if not ok:
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"ok": True}


@app.patch("/api/library/{note_id}/study-progress")
async def api_update_study_progress(
    note_id: str,
    req: StudyProgressUpdateRequest,
) -> dict[str, Any]:
    """Persist per-question completed/flagged lists and resume cursor without invalidating script_status."""
    updated = update_note_study_progress(
        note_id,
        last_event_index=req.last_event_index,
        last_question_id=req.last_question_id,
        completed_question_ids=req.completed_question_ids,
        flagged_question_ids=req.flagged_question_ids,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"ok": True, **updated}


@app.delete("/api/library/{note_id}")
async def api_delete_note(note_id: str) -> dict[str, Any]:
    ok = delete_note(note_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"ok": True}


# ── Note Categories Endpoints ────────────────────────────────────────────────


@app.get("/api/categories")
async def api_list_categories() -> dict[str, Any]:
    return {"categories": list_categories()}


@app.post("/api/categories")
async def api_add_category(req: AddCategoryRequest) -> dict[str, Any]:
    try:
        cats = add_category(req.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "categories": cats}


@app.delete("/api/categories/{name}")
async def api_delete_category(name: str) -> dict[str, Any]:
    try:
        cats = delete_category(name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "categories": cats}


# ── Live Remote Control (SSE + REST for Apple Shortcuts) ─────────────────────


@app.get("/api/remote/stream")
async def remote_stream(request: Request) -> StreamingResponse:
    """Server-Sent Events stream delivering live Apple Shortcuts commands to iPhone PWA clients."""
    queue = remote_hub.subscribe()

    async def _event_gen():
        try:
            yield ": connected\n\n"
            while True:
                try:
                    cmd = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"data: {json.dumps(cmd, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": ping\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            remote_hub.unsubscribe(queue)

    return StreamingResponse(
        _event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/remote/state")
async def update_remote_state(req: RemoteStateUpdateRequest) -> dict[str, Any]:
    state = remote_hub.update_state(req.model_dump(exclude_none=True))
    return {"ok": True, **state}


@app.get("/api/remote/state")
@app.get("/api/ios/status")
async def get_remote_state() -> dict[str, Any]:
    return remote_hub.get_state()


@app.post("/api/remote/command")
async def post_remote_command(req: RemoteCommandRequest) -> dict[str, Any]:
    payload = req.model_dump(exclude={"action"}, exclude_none=True)
    try:
        return remote_hub.publish(req.action, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/ios/cmd/{action}")
async def ios_cmd_trigger(
    action: str,
    q: Optional[str] = Query(default=None),
    note_id: Optional[str] = Query(default=None),
    sample: Optional[str] = Query(default=None),
    mode: Optional[str] = Query(default=None),
    start: Optional[str] = Query(default=None),
    start_question: Optional[str] = Query(default=None),
    queue: Optional[str] = Query(default=None),
    expression: Optional[str] = Query(default=None),
    delta: Optional[float] = Query(default=None),
    value: Optional[float] = Query(default=None),
    blind: Optional[str] = Query(default=None),
    open_pad: Optional[str] = Query(default=None, alias="open"),
) -> dict[str, Any]:
    """1-action GET endpoint for Apple Shortcuts (Action Button / Back Tap / Siri)."""
    payload: dict[str, Any] = {}
    if q is not None:
        payload["q"] = q
    if note_id is not None:
        payload["note_id"] = note_id
    if sample is not None:
        payload["sample"] = sample
    if mode is not None:
        payload["mode"] = mode
    resolved_start = start_question if start_question is not None else start
    if resolved_start is not None:
        payload["start_question"] = resolved_start
    resolved_expr = expression if expression is not None else queue
    if resolved_expr is not None:
        payload["expression"] = resolved_expr
    if delta is not None:
        payload["delta"] = delta
    if value is not None:
        payload["value"] = value
    blind_bool = _parse_bool_query(blind)
    if blind_bool is not None:
        payload["blind"] = blind_bool
    open_bool = _parse_bool_query(open_pad)
    if open_bool is not None:
        payload["open"] = open_bool

    try:
        return remote_hub.publish(action, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ── Headless Apple Shortcuts Library, Capture & Direct MP3 Endpoints ─────────


@app.get("/api/ios/recipes")
async def ios_recipes(request: Request) -> dict[str, Any]:
    base_url = _network_config_payload(request)["effective_phone_url"]
    tok = get_or_create_shortcut_token() if is_auth_enabled() else ""
    return {
        "base_url": base_url,
        "recipes": get_shortcut_recipes(base_url, shortcut_token=tok),
    }


@app.get("/api/ios/library/menu")
async def ios_library_menu(request: Request) -> dict[str, Any]:
    base_url = _network_config_payload(request)["effective_phone_url"]
    tok = get_or_create_shortcut_token() if is_auth_enabled() else ""
    return build_library_menu(base_url, shortcut_token=tok)


@app.get("/api/ios/library/{note_id}/questions")
async def ios_library_note_questions(note_id: str, request: Request) -> dict[str, Any]:
    note = get_note(note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")
    base_url = _network_config_payload(request)["effective_phone_url"]
    return build_note_questions_menu(note, base_url)


@app.post("/api/ios/notes/add")
async def ios_add_note(request: Request) -> dict[str, Any]:
    """Accept JSON OR raw text/plain from iPhone Share Sheet / Clipboard and save to Library."""
    title_param = (request.query_params.get("title") or "").strip()
    auto_load_param = _parse_bool_query(request.query_params.get("auto_load"))
    content_type = (request.headers.get("content-type") or "").lower()

    raw_text = ""
    title = title_param
    auto_load = bool(auto_load_param)

    if "application/json" in content_type:
        try:
            body_json = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid JSON payload.") from exc
        if not isinstance(body_json, dict):
            raise HTTPException(status_code=400, detail="JSON body must be an object.")
        raw_text = str(body_json.get("text") or body_json.get("raw_text") or "")
        if body_json.get("title"):
            title = str(body_json["title"]).strip()
        if "auto_load" in body_json and body_json["auto_load"] is not None:
            auto_load = bool(body_json["auto_load"])
    else:
        body_bytes = await request.body()
        body_str = body_bytes.decode("utf-8", errors="replace")
        # Gracefully parse JSON even if a Shortcut forgot to set Content-Type: application/json
        parsed_fallback = None
        if body_str.lstrip().startswith("{"):
            try:
                cand = json.loads(body_str)
                if isinstance(cand, dict) and ("text" in cand or "raw_text" in cand):
                    parsed_fallback = cand
            except Exception:
                parsed_fallback = None
        if parsed_fallback is not None:
            raw_text = str(parsed_fallback.get("text") or parsed_fallback.get("raw_text") or "")
            if parsed_fallback.get("title"):
                title = str(parsed_fallback["title"]).strip()
            if "auto_load" in parsed_fallback and parsed_fallback["auto_load"] is not None:
                auto_load = bool(parsed_fallback["auto_load"])
        else:
            raw_text = body_str

    raw_text = raw_text.strip()
    if not raw_text:
        raise HTTPException(status_code=400, detail="Note text is empty.")

    doc = parse_document(raw_text, ParseOptions(strip_citations=True))
    questions = group_blocks_into_questions(doc)
    question_labels = [format_question_label(q.language, q.number_label) for q in questions]

    if not title:
        if questions:
            q0 = questions[0]
            q0_lbl = format_question_label(q0.language, q0.number_label)
            preview = q0.title_preview
            if len(preview) > 52:
                preview = preview[:49].rstrip() + "..."
            title = f"{q0_lbl}: {preview}" if preview else q0_lbl
            if len(questions) > 1:
                title = f"{title} ({len(questions)} Qs)"
        else:
            first_line = next((ln.strip() for ln in raw_text.splitlines() if ln.strip()), "iPhone Study Note")
            title = first_line[:64].rstrip() + ("..." if len(first_line) > 64 else "")

    saved = upsert_note(
        title=title,
        raw_text=raw_text,
        language=doc.primary_language,
        settings={},
    )

    if auto_load:
        remote_hub.publish("load_note", {"note_id": saved["id"]})

    base_url = _network_config_payload(request)["effective_phone_url"]
    tok = get_or_create_shortcut_token() if is_auth_enabled() else ""
    launch_url = append_shortcut_token(
        f"{base_url}/?note={quote(saved['id'])}&tab=study&autoplay=1",
        tok,
    )
    if len(questions) == 1:
        spoken = f"Saved {saved['title']} with 1 question."
    elif len(questions) > 1:
        spoken = f"Saved {saved['title']} with {len(questions)} questions."
    else:
        spoken = f"Saved {saved['title']} to your StudyWhisper library."

    return {
        "ok": True,
        "id": saved["id"],
        "title": saved["title"],
        "language": saved["language"],
        "total_questions": len(questions),
        "question_labels": question_labels,
        "launch_url": launch_url,
        "spoken_confirmation": spoken,
    }


@app.post("/api/ios/export/mp3")
async def ios_export_mp3(req: IosExportMp3Request) -> FileResponse:
    """Synchronously generate and stream an offline MP3 directly back to Apple Shortcuts."""
    raw_text = ""
    export_title = (req.title or "").strip()
    base_settings_dict: dict[str, Any] = {}

    if req.note_id:
        note = get_note(req.note_id)
        if not note:
            raise HTTPException(status_code=404, detail="Note not found.")
        raw_text = note.get("raw_text", "")
        if not export_title:
            export_title = note.get("title") or "StudyWhisper_iPhone"
        if isinstance(note.get("settings"), dict):
            base_settings_dict = dict(note["settings"])
    elif req.text and req.text.strip():
        raw_text = req.text.strip()
        if not export_title:
            export_title = "StudyWhisper_iPhone"
    else:
        raise HTTPException(status_code=400, detail="Provide either note_id or text to export.")

    try:
        settings = DictationSettings(**base_settings_dict)
    except Exception:
        settings = DictationSettings()

    updates: dict[str, Any] = {
        "writing_speed_multiplier": req.writing_speed_multiplier,
        "question_selection": QuestionSelection(
            mode=req.mode,
            start_question=req.start_question,
            expression=req.expression,
        ),
    }
    if req.study_mode is not None:
        updates["study_mode"] = req.study_mode
    if req.chunk_repeat_count is not None:
        updates["chunk_repeat_count"] = req.chunk_repeat_count
        updates["soft_auto_repeat"] = req.chunk_repeat_count > 1
    elif req.soft_auto_repeat is not None:
        updates["soft_auto_repeat"] = req.soft_auto_repeat
        updates["chunk_repeat_count"] = 3 if req.soft_auto_repeat else 1
    settings = settings.model_copy(update=updates)

    ensure_data_dirs()
    tl = build_timeline_from_text(raw_text, settings)
    filename = _ascii_mp3_filename(export_title)
    out_path = EXPORTS_DIR / filename

    try:
        await export_timeline_to_mp3(
            tl,
            out_path,
            title=export_title,
            bitrate=req.bitrate,
            concurrency=None,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MP3 export failed: {exc}") from exc

    return FileResponse(
        str(out_path),
        media_type="audio/mpeg",
        filename=filename,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-StudyWhisper-Questions": str(len(tl.active_questions)),
        },
    )


# ── iPhone 17 PWA Icons, Service Worker & Static Serving ─────────────────────


@app.get("/apple-touch-icon.png")
@app.get("/apple-touch-icon-precomposed.png")
async def apple_touch_icon() -> FileResponse:
    icon_path = get_pwa_icon_png(180)
    return FileResponse(
        str(icon_path),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=3600, must-revalidate"},
    )


@app.get("/icons/icon-{size}.png")
async def pwa_icon(size: int) -> FileResponse:
    if size not in VALID_ICON_SIZES:
        raise HTTPException(status_code=404, detail="Unsupported icon size.")
    icon_path = get_pwa_icon_png(size)
    return FileResponse(
        str(icon_path),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=3600, must-revalidate"},
    )


@app.get("/sw.js")
async def service_worker() -> FileResponse:
    sw_file = WEB_DIR / "sw.js"
    if not sw_file.exists():
        raise HTTPException(status_code=404, detail="Service worker not yet created.")
    return FileResponse(
        str(sw_file),
        media_type="application/javascript",
        headers={
            "Service-Worker-Allowed": "/",
            "Cache-Control": "no-cache, must-revalidate",
        },
    )


class ImmutableStaticFiles(StaticFiles):
    """StaticFiles mount serving Vite content-hashed chunks with 1-year immutable caching."""

    async def get_response(self, path: str, scope: Any) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


WEB_DIR.mkdir(parents=True, exist_ok=True)
ASSETS_DIR = WEB_DIR / "assets"
ASSETS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static/assets", ImmutableStaticFiles(directory=str(ASSETS_DIR)), name="static_assets")
app.mount("/assets", ImmutableStaticFiles(directory=str(ASSETS_DIR)), name="assets")
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/")
async def index(request: Request) -> FileResponse:
    index_file = WEB_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Web UI not yet built.")
    resp = FileResponse(
        str(index_file),
        headers={"Cache-Control": "no-cache, must-revalidate"},
    )
    if is_auth_enabled() and verify_shortcut_token(request.query_params.get("token")):
        set_session_cookie(resp, request)
    return resp
