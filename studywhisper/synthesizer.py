"""Cached event-level synthesizer, low-data 48kbps mastering, Smart Cloud Failover, and bilingual span joiner."""

from __future__ import annotations

import asyncio
import hashlib
import tempfile
from pathlib import Path
from typing import Callable, Optional

from .audio import get_chime_mp3, join_clips_with_micro_gap, master_audio_to_mp3, stitch_sequence_to_mp3
from .config import CLIPS_DIR, ProviderCredentials, default_voice_for, ensure_data_dirs, load_credentials
from .models import DictationEvent, DictationSettings, DictationTimeline, Language, ProviderName
from .providers import edge_failover_circuit, get_failover_candidates, synthesize_raw_clip


# Per-clip-key async locks prevent duplicate parallel synthesis & temp-file collisions
_CLIP_LOCKS: dict[str, asyncio.Lock] = {}


def _get_clip_lock(key: str) -> asyncio.Lock:
    lock = _CLIP_LOCKS.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _CLIP_LOCKS[key] = lock
    return lock


def bitrate_for_settings(settings: DictationSettings) -> str:
    """Return MP3 bitrate for settings ('48k' for low_data school mode, else '96k')."""
    return "48k" if settings.audio_quality == "low_data" else "96k"


def _resolve_provider_and_voice(
    lang: Language,
    settings: DictationSettings,
) -> tuple[ProviderName, str]:
    """Resolve effective provider and voice for a specific language span.

    When primary provider is AWS Polly (English-only), Nepali spans seamlessly route
    to `settings.nepali_fallback_provider` (default: Edge TTS).
    """
    provider = settings.provider
    if lang == "ne" and provider == "aws":
        fb = settings.nepali_fallback_provider
        voice_ne = settings.voice_ne
        # Ensure Nepali voice ID matches the fallback provider
        if fb == "gemini" and "-" in voice_ne:
            voice_ne = default_voice_for("gemini", "ne")
        elif fb in ("edge", "azure") and "-" not in voice_ne:
            voice_ne = default_voice_for(fb, "ne")
        return fb, voice_ne

    voice = settings.voice_ne if lang == "ne" else settings.voice_en
    if not voice:
        voice = default_voice_for(provider, lang)
    return provider, voice


def _cache_key(*parts: object) -> str:
    joined = "|".join(str(p) for p in parts)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()[:24]


async def _synthesize_single_provider_cached(
    text: str,
    lang: Language,
    provider: ProviderName,
    voice: str,
    settings: DictationSettings,
    rate_scale: float,
    volume_db: float,
    is_cue: bool,
    creds: ProviderCredentials,
) -> Path:
    """Synthesize and disk-cache a single span for an explicit (provider, voice) pair."""
    ensure_data_dirs()
    bitrate = bitrate_for_settings(settings)
    rate_bucket = f"{rate_scale:.2f}"
    vol_bucket = f"{volume_db:.1f}"

    key = _cache_key(
        "v2",
        provider,
        voice,
        lang,
        rate_bucket,
        vol_bucket,
        int(settings.gentle_eq_enabled),
        int(is_cue),
        settings.audio_quality,
        bitrate,
        text.strip(),
    )
    cached_mp3 = CLIPS_DIR / f"sp_{key}.mp3"
    if cached_mp3.exists() and cached_mp3.stat().st_size > 200:
        return cached_mp3

    async with _get_clip_lock(key):
        if cached_mp3.exists() and cached_mp3.stat().st_size > 200:
            return cached_mp3
        with tempfile.TemporaryDirectory() as tmpdir:
            raw_file = await synthesize_raw_clip(
                text=text,
                lang=lang,
                provider=provider,
                voice=voice,
                rate_scale=rate_scale,
                is_cue=is_cue,
                creds=creds,
                out_dir=Path(tmpdir),
            )
            await asyncio.to_thread(
                master_audio_to_mp3,
                raw_file,
                cached_mp3,
                settings.gentle_eq_enabled,
                volume_db,
                bitrate,
            )
    return cached_mp3


async def synthesize_span_cached_meta(
    text: str,
    lang: Language,
    settings: DictationSettings,
    rate_scale: float,
    volume_db: float,
    is_cue: bool,
    creds: Optional[ProviderCredentials] = None,
) -> tuple[Path, ProviderName, bool]:
    """Synthesize a single language span with disk caching and Smart Cloud TTS Auto-Failover.

    Returns (cached_mp3_path, actual_provider, did_failover).
    """
    ensure_data_dirs()
    provider, voice = _resolve_provider_and_voice(lang, settings)
    active_creds = creds or load_credentials()

    if provider == "edge" and settings.auto_failover:
        failover_candidates = get_failover_candidates(lang, active_creds)

        # If Edge circuit breaker is currently open and cloud backups exist, go straight to backup
        if edge_failover_circuit.is_open and failover_candidates:
            last_fb_err: Optional[Exception] = None
            for fb_provider in failover_candidates:
                try:
                    fb_voice = default_voice_for(fb_provider, lang)
                    mp3 = await _synthesize_single_provider_cached(
                        text=text,
                        lang=lang,
                        provider=fb_provider,
                        voice=fb_voice,
                        settings=settings,
                        rate_scale=rate_scale,
                        volume_db=volume_db,
                        is_cue=is_cue,
                        creds=active_creds,
                    )
                    return mp3, fb_provider, True
                except Exception as exc:
                    last_fb_err = exc
            if last_fb_err:
                raise last_fb_err

        # Normal path: try Edge first, tripping circuit breaker + cloud failover on error
        try:
            mp3 = await _synthesize_single_provider_cached(
                text=text,
                lang=lang,
                provider="edge",
                voice=voice,
                settings=settings,
                rate_scale=rate_scale,
                volume_db=volume_db,
                is_cue=is_cue,
                creds=active_creds,
            )
            return mp3, "edge", False
        except Exception as edge_err:
            if not failover_candidates:
                raise
            edge_failover_circuit.trip(str(edge_err))
            last_fb_err = edge_err
            for fb_provider in failover_candidates:
                try:
                    fb_voice = default_voice_for(fb_provider, lang)
                    mp3 = await _synthesize_single_provider_cached(
                        text=text,
                        lang=lang,
                        provider=fb_provider,
                        voice=fb_voice,
                        settings=settings,
                        rate_scale=rate_scale,
                        volume_db=volume_db,
                        is_cue=is_cue,
                        creds=active_creds,
                    )
                    return mp3, fb_provider, True
                except Exception as exc:
                    last_fb_err = exc
            raise last_fb_err from edge_err

    mp3 = await _synthesize_single_provider_cached(
        text=text,
        lang=lang,
        provider=provider,
        voice=voice,
        settings=settings,
        rate_scale=rate_scale,
        volume_db=volume_db,
        is_cue=is_cue,
        creds=active_creds,
    )
    return mp3, provider, False


async def synthesize_span_cached(
    text: str,
    lang: Language,
    settings: DictationSettings,
    rate_scale: float,
    volume_db: float,
    is_cue: bool,
    creds: Optional[ProviderCredentials] = None,
) -> Path:
    """Backwards-compatible wrapper returning only the cached MP3 path."""
    mp3, _, _ = await synthesize_span_cached_meta(
        text=text,
        lang=lang,
        settings=settings,
        rate_scale=rate_scale,
        volume_db=volume_db,
        is_cue=is_cue,
        creds=creds,
    )
    return mp3


async def synthesize_event_audio_meta(
    event: DictationEvent,
    settings: DictationSettings,
    creds: Optional[ProviderCredentials] = None,
) -> tuple[Optional[Path], str, bool]:
    """Return (cached_mp3_path, actual_provider, did_failover) for any playable DictationEvent."""
    if event.kind == "pause":
        return None, "", False

    bitrate = bitrate_for_settings(settings)

    if event.kind == "chime":
        if not event.chime_name:
            return None, "", False
        chime_path = await asyncio.to_thread(get_chime_mp3, event.chime_name, bitrate)
        return chime_path, "chime", False

    spans = event.spans
    if not spans and event.text.strip():
        from .models import LanguageSpan

        spans = [LanguageSpan(lang=event.language, text=event.text.strip())]
    if not spans:
        return None, "", False

    is_cue = event.kind in ("cue", "punctuation")

    # Single-span fast path
    if len(spans) == 1:
        sp = spans[0]
        return await synthesize_span_cached_meta(
            text=sp.text,
            lang=sp.lang,
            settings=settings,
            rate_scale=event.rate_scale,
            volume_db=event.volume_db,
            is_cue=is_cue,
            creds=creds,
        )

    # Multi-span bilingual sentence/chunk: synthesize each span natively & join cleanly
    ensure_data_dirs()
    part_paths: list[Path] = []
    used_providers: list[str] = []
    any_failover = False

    for sp in spans:
        p, actual_prov, did_fb = await synthesize_span_cached_meta(
            text=sp.text,
            lang=sp.lang,
            settings=settings,
            rate_scale=event.rate_scale,
            volume_db=event.volume_db,
            is_cue=is_cue,
            creds=creds,
        )
        part_paths.append(p)
        if actual_prov not in used_providers:
            used_providers.append(actual_prov)
        if did_fb:
            any_failover = True

    parts_sig = ";".join(p.name for p in part_paths)
    ev_key = _cache_key("ev2", settings.audio_quality, bitrate, parts_sig)
    ev_mp3 = CLIPS_DIR / f"ev_{ev_key}.mp3"
    if not (ev_mp3.exists() and ev_mp3.stat().st_size > 200):
        await asyncio.to_thread(join_clips_with_micro_gap, part_paths, ev_mp3, 0.065, bitrate)

    reported_provider = ",".join(used_providers) if used_providers else settings.provider
    return ev_mp3, reported_provider, any_failover


async def synthesize_event_audio(
    event: DictationEvent,
    settings: DictationSettings,
    creds: Optional[ProviderCredentials] = None,
) -> Optional[Path]:
    """Return cached MP3 path for any playable DictationEvent (None for silence pauses)."""
    path, _, _ = await synthesize_event_audio_meta(event, settings, creds=creds)
    return path


async def export_timeline_to_mp3(
    timeline: DictationTimeline,
    output_mp3: Path,
    title: str = "StudyWhisper Dictation",
    bitrate: str = "96k",
    concurrency: int = 4,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
) -> Path:
    """Synthesize all unique events (deduped by audio_key) and stitch into a single offline MP3."""
    creds = load_credentials()
    settings = timeline.settings
    playable = [e for e in timeline.events if e.kind != "pause"]

    # Deduplicate by audio_key so 3x..10x repeats and repeated punctuation synthesize only ONCE!
    unique_events: list[DictationEvent] = []
    seen_keys: set[str] = set()
    for ev in playable:
        k = ev.audio_key or ev.id
        if k not in seen_keys:
            seen_keys.add(k)
            unique_events.append(ev)

    total = len(unique_events)
    done = 0
    sem = asyncio.Semaphore(concurrency)
    key_audio: dict[str, Optional[Path]] = {}

    if progress_cb:
        progress_cb(0, total, "Preparing gentle voice clips...")

    async def _worker(ev: DictationEvent) -> None:
        nonlocal done
        k = ev.audio_key or ev.id
        async with sem:
            path = await synthesize_event_audio(ev, settings, creds=creds)
            key_audio[k] = path
            done += 1
            if progress_cb:
                progress_cb(done, total, f"Synthesized {done} / {total} unique clips")

    await asyncio.gather(*(_worker(ev) for ev in unique_events))

    if progress_cb:
        progress_cb(total, total, "Mastering and stitching final offline MP3...")

    mult = settings.writing_speed_multiplier
    sequence: list[tuple[str, Path | float]] = []
    for ev in timeline.events:
        if ev.kind == "pause":
            sec = (ev.base_pause_sec / mult) if ev.scalable_pause else ev.base_pause_sec
            sequence.append(("silence", round(sec, 3)))
        else:
            clip = key_audio.get(ev.audio_key or ev.id)
            if clip:
                sequence.append(("clip", clip))
                # Tiny breathing room after spoken clips so words never crash together
                if ev.kind in ("cue", "punctuation"):
                    sequence.append(("silence", 0.14))
                elif ev.kind == "chime":
                    sequence.append(("silence", 0.08))

    await asyncio.to_thread(stitch_sequence_to_mp3, sequence, output_mp3, title, bitrate)
    if progress_cb:
        progress_cb(total, total, "Offline MP3 ready!")
    return output_mp3
