"""FastAPI backend for StudyWhisper Studio, Eyes-Free Player & Offline MP3 Exporter."""

from __future__ import annotations

import asyncio
import io
import json
import re
import socket
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .auth import (
    append_shortcut_token,
    clear_session_cookie,
    get_client_ip,
    get_or_create_shortcut_token,
    is_auth_enabled,
    is_public_path,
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
    ROOT_DIR,
    VOICE_CATALOG,
    ensure_data_dirs,
    get_public_provider_status,
    load_credentials,
    resolve_phone_base_url,
    save_credentials,
)
from .ios_shortcuts import (
    VALID_ICON_SIZES,
    build_library_menu,
    build_note_questions_menu,
    get_pwa_icon_png,
    get_shortcut_recipes,
    remote_hub,
)
from .models import DictationEvent, DictationSettings, Language, ParseOptions, ProviderName, QuestionSelection
from .parser import parse_document
from .questions import format_question_label, group_blocks_into_questions, parse_question_expression_detailed
from .samples import ENGLISH_SAMPLE_QA, MULTI_QUESTION_SET_SAMPLE, NEPALI_SAMPLE_QA, SHORT_BILINGUAL_DEMO
from .storage import delete_note, get_note, init_db, list_notes, update_note_progress, upsert_note
from .synthesizer import (
    export_timeline_to_mp3,
    synthesize_event_audio,
    synthesize_event_audio_meta,
    synthesize_span_cached,
)
from .timeline import build_timeline_from_text, compute_event_audio_key

WEB_DIR = ROOT_DIR / "web"

# In-memory background export job tracker & strong task references
EXPORT_JOBS: dict[str, dict[str, Any]] = {}
ACTIVE_EXPORT_TASKS: set[asyncio.Task[Any]] = set()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_data_dirs()
    init_db()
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
    allow_origins=["*"],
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


class SaveNoteRequest(BaseModel):
    id: Optional[str] = None
    title: str
    raw_text: str
    language: str = "en"
    settings: dict[str, Any] = Field(default_factory=dict)
    last_event_index: int = 0


class ProgressUpdateRequest(BaseModel):
    last_event_index: int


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
async def auth_logout() -> JSONResponse:
    resp = JSONResponse({"ok": True})
    clear_session_cookie(resp)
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


@app.get("/api/samples")
async def get_samples() -> dict[str, Any]:
    return {
        "samples": [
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
    }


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
        "matched_labels": [format_question_label(q.language, q.number_label) for q in matched],
        "invalid_tokens": invalid_tokens,
    }


@app.post("/api/timeline")
async def create_timeline(req: TimelineRequest) -> dict[str, Any]:
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="Please paste your Q&A text first.")
    tl = build_timeline_from_text(req.text, req.settings)
    return tl.model_dump()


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

    sem = asyncio.Semaphore(6)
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


@app.post("/api/export/start")
async def start_export(req: ExportRequest) -> dict[str, Any]:
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="Cannot export empty notes.")

    ensure_data_dirs()
    tl = build_timeline_from_text(req.text, req.settings)
    job_id = uuid.uuid4().hex[:12]
    filename = _safe_filename(req.title)
    out_path = EXPORTS_DIR / filename

    EXPORT_JOBS[job_id] = {
        "job_id": job_id,
        "status": "running",
        "done": 0,
        "total": sum(1 for e in tl.events if e.kind != "pause"),
        "message": "Starting export...",
        "filename": filename,
        "download_url": f"/api/export/download/{filename}",
        "size_bytes": 0,
        "error": None,
        "active_question_ids": tl.active_question_ids,
        "active_question_count": len(tl.active_questions),
        "total_question_count": len(tl.all_questions),
    }

    async def _run_job() -> None:
        def _progress(cur: int, tot: int, msg: str) -> None:
            EXPORT_JOBS[job_id]["done"] = cur
            EXPORT_JOBS[job_id]["total"] = tot
            EXPORT_JOBS[job_id]["message"] = msg

        try:
            await export_timeline_to_mp3(
                tl,
                out_path,
                title=req.title,
                bitrate=req.bitrate,
                concurrency=4,
                progress_cb=_progress,
            )
            EXPORT_JOBS[job_id]["status"] = "completed"
            EXPORT_JOBS[job_id]["size_bytes"] = out_path.stat().st_size if out_path.exists() else 0
            EXPORT_JOBS[job_id]["message"] = "Offline MP3 ready to download!"
        except Exception as exc:
            EXPORT_JOBS[job_id]["status"] = "failed"
            EXPORT_JOBS[job_id]["error"] = str(exc)
            EXPORT_JOBS[job_id]["message"] = f"Export failed: {exc}"

    task = asyncio.create_task(_run_job())
    ACTIVE_EXPORT_TASKS.add(task)
    task.add_done_callback(ACTIVE_EXPORT_TASKS.discard)
    return EXPORT_JOBS[job_id]


@app.get("/api/export/status/{job_id}")
async def export_status(job_id: str) -> dict[str, Any]:
    job = EXPORT_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Export job not found.")
    return job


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
async def api_list_library() -> dict[str, Any]:
    return {"notes": list_notes()}


@app.get("/api/library/{note_id}")
async def api_get_note(note_id: str) -> dict[str, Any]:
    note = get_note(note_id)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found.")
    return note


@app.post("/api/library")
async def api_save_note(req: SaveNoteRequest) -> dict[str, Any]:
    saved = upsert_note(
        title=req.title.strip() or "Untitled Study Note",
        raw_text=req.raw_text,
        language=req.language,
        settings=req.settings,
        note_id=req.id,
        last_event_index=req.last_event_index,
    )
    return saved


@app.patch("/api/library/{note_id}/progress")
async def api_update_progress(note_id: str, req: ProgressUpdateRequest) -> dict[str, Any]:
    ok = update_note_progress(note_id, req.last_event_index)
    if not ok:
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"ok": True}


@app.delete("/api/library/{note_id}")
async def api_delete_note(note_id: str) -> dict[str, Any]:
    ok = delete_note(note_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Note not found.")
    return {"ok": True}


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
            concurrency=4,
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
async def apple_touch_icon() -> FileResponse:
    icon_path = get_pwa_icon_png(180)
    return FileResponse(
        str(icon_path),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/icons/icon-{size}.png")
async def pwa_icon(size: int) -> FileResponse:
    if size not in VALID_ICON_SIZES:
        raise HTTPException(status_code=404, detail="Unsupported icon size.")
    icon_path = get_pwa_icon_png(size)
    return FileResponse(
        str(icon_path),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=86400"},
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
            "Cache-Control": "no-cache",
        },
    )


WEB_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/")
async def index(request: Request) -> FileResponse:
    index_file = WEB_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Web UI not yet built.")
    resp = FileResponse(str(index_file))
    if is_auth_enabled() and verify_shortcut_token(request.query_params.get("token")):
        set_session_cookie(resp, request)
    return resp
