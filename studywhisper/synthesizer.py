"""Cached event-level synthesizer, low-data 48kbps mastering, Smart Cloud Failover, and bilingual span joiner."""

from __future__ import annotations

import asyncio
import hashlib
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Callable, Optional

from . import config, storage
from .audio import get_chime_mp3, join_clips_with_micro_gap, master_audio_to_mp3, stitch_sequence_to_mp3
from .cleaner import DEVANAGARI_RE, LATIN_RE, SPEAKABLE_CHAR_RE, has_speakable_text
from .config import (
    CHIMES_DIR,
    CLIPS_DIR,
    EXPORTS_DIR,
    ProviderCredentials,
    default_voice_for,
    ensure_data_dirs,
    load_credentials,
)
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


def safe_concurrency_for_provider(provider: ProviderName) -> int:
    """Return optimal safe parallel TTS concurrency per provider without triggering throttling."""
    if provider == "edge":
        return 12
    if provider in ("azure", "aws"):
        return 10
    if provider == "gemini":
        return 4
    return 8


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


def _touch_clip(path: Path) -> None:
    """Update a cached MP3's mtime on cache hit so LRU eviction preserves active study clips."""
    try:
        os.utime(path, None)
    except OSError:
        pass


def get_storage_stats() -> dict[str, Any]:
    """Measure current disk usage across cached voice clips, exported MP3s, and SQLite DB."""
    ensure_data_dirs()
    clip_count = 0
    clip_bytes = 0
    if CLIPS_DIR.exists():
        for p in CLIPS_DIR.glob("*.mp3"):
            try:
                clip_bytes += p.stat().st_size
                clip_count += 1
            except OSError:
                pass

    export_count = 0
    export_bytes = 0
    if EXPORTS_DIR.exists():
        for p in EXPORTS_DIR.glob("*.mp3"):
            try:
                export_bytes += p.stat().st_size
                export_count += 1
            except OSError:
                pass

    db_bytes = 0
    try:
        if storage.DB_FILE.exists():
            db_bytes += storage.DB_FILE.stat().st_size
        wal_path = Path(f"{storage.DB_FILE}-wal")
        if wal_path.exists():
            db_bytes += wal_path.stat().st_size
    except OSError:
        pass

    return {
        "clip_count": clip_count,
        "clip_bytes": clip_bytes,
        "export_count": export_count,
        "export_bytes": export_bytes,
        "db_bytes": db_bytes,
        "max_cache_mb": int(config.MAX_CLIP_CACHE_MB),
    }


def prune_clip_cache(
    max_mb: Optional[float] = None,
    max_exports: Optional[int] = None,
) -> dict[str, Any]:
    """LRU-evict oldest cached `.mp3` clips above `max_mb` and keep newest `max_exports` exports."""
    ensure_data_dirs()
    cap_mb = float(config.MAX_CLIP_CACHE_MB) if max_mb is None else max(0.0, float(max_mb))
    target_bytes = int(cap_mb * 1024 * 1024)

    pruned_clips = 0
    freed_bytes = 0

    if CLIPS_DIR.exists():
        clip_entries: list[tuple[float, int, Path]] = []
        total_clip_bytes = 0
        for p in CLIPS_DIR.glob("*.mp3"):
            try:
                st = p.stat()
                clip_entries.append((st.st_mtime, st.st_size, p))
                total_clip_bytes += st.st_size
            except OSError:
                pass
        if total_clip_bytes > target_bytes:
            # Sort oldest mtime first (LRU)
            clip_entries.sort(key=lambda item: item[0])
            for _, sz, p in clip_entries:
                if total_clip_bytes <= target_bytes:
                    break
                try:
                    p.unlink(missing_ok=True)
                    total_clip_bytes -= sz
                    freed_bytes += sz
                    pruned_clips += 1
                except OSError:
                    pass

    keep_exports = (
        int(config.MAX_EXPORTS_KEEP)
        if max_exports is None
        else max(0, int(max_exports))
    )
    if EXPORTS_DIR.exists():
        export_entries: list[tuple[float, int, Path]] = []
        for p in EXPORTS_DIR.glob("*.mp3"):
            try:
                st = p.stat()
                export_entries.append((st.st_mtime, st.st_size, p))
            except OSError:
                pass
        if len(export_entries) > keep_exports:
            export_entries.sort(key=lambda item: item[0], reverse=True)
            for _, sz, p in export_entries[keep_exports:]:
                try:
                    p.unlink(missing_ok=True)
                    freed_bytes += sz
                except OSError:
                    pass

    return {
        "ok": True,
        "pruned_clips": pruned_clips,
        "freed_bytes": freed_bytes,
        "stats": get_storage_stats(),
    }


_SPELL_EN_STOPWORDS = frozenset(
    {
        "a", "an", "the", "is", "are", "was", "were", "be", "been", "of", "in", "to", "for",
        "on", "at", "by", "or", "and", "it", "its", "as", "from", "with", "that", "this",
        "what", "who", "why", "how", "into", "onto", "than", "then",
    }
)


def apply_pronunciation_glossary(
    text: str,
    lang: Language,
    glossary: Optional[dict[str, str]] = None,
) -> str:
    """Apply academic & user pronunciation glossary right before TTS synthesis (never alters UI text)."""
    work = (text or "").strip()
    if not work:
        return work
    active = config.get_effective_glossary() if glossary is None else glossary
    if not active:
        return work

    # Longest terms first so e.g. 'MkIS' matches before 'MIS' or 'Rs.' before 'Rs'
    ordered_terms = sorted(active.items(), key=lambda kv: len(kv[0]), reverse=True)
    for term, spoken in ordered_terms:
        if not term or not spoken:
            continue
        is_dev = bool(DEVANAGARI_RE.search(term))
        if is_dev:
            # Devanagari boundary guard
            pat = re.compile(rf"(?<![\u0900-\u097F]){re.escape(term)}(?![\u0900-\u097F])")
            work = pat.sub(lambda _m, rep=spoken: rep, work)
        else:
            # Latin/alphanumeric boundary guard (handles trailing dot like "Rs." cleanly)
            suffix_guard = r"(?![A-Za-z0-9])" if term[-1].isalnum() else r"(?=\s|$|[0-9])"
            pat = re.compile(rf"(?<![A-Za-z0-9]){re.escape(term)}{suffix_guard}", re.IGNORECASE)
            work = pat.sub(lambda _m, rep=spoken: rep, work)
    return re.sub(r"[ ]{2,}", " ", work).strip()


def _split_devanagari_syllables(word: str) -> list[str]:
    """Split a Devanagari word into natural syllable clusters (consonant + matra/halant ligatures)."""
    clusters: list[str] = []
    buf = ""
    i = 0
    n = len(word)
    while i < n:
        ch = word[i]
        cp = ord(ch)
        is_combining = (0x0900 <= cp <= 0x0903) or (0x093A <= cp <= 0x094F) or (0x0951 <= cp <= 0x0957) or ch in ("\u200d", "\u200c")
        if not buf:
            buf = ch
        elif is_combining or (buf.endswith("\u094d") and 0x0915 <= cp <= 0x0939):
            buf += ch
        else:
            clusters.append(buf)
            buf = ch
        i += 1
    if buf:
        clusters.append(buf)
    return clusters


def format_text_for_spelling(text: str, language: Language = "en") -> tuple[str, Language]:
    """Convert a word, acronym, or short dictated phrase into calm letter-by-letter spelling speech."""
    cleaned = re.sub(r"[\[\]\"'“”‘’•▪▸➤()]+", " ", (text or "").strip())
    cleaned = re.sub(r"[.,।॥?!;:]+", " ", cleaned)
    tokens = [tok.strip("-/") for tok in cleaned.split() if has_speakable_text(tok)]
    if not tokens:
        return "", language

    # Separate Latin tokens vs Devanagari tokens
    latin_tokens = [t for t in tokens if LATIN_RE.search(t) and not DEVANAGARI_RE.search(t)]

    # Single token fast path (e.g. "WACC", "Retailing", "बजारीकरण")
    if len(tokens) == 1:
        tok = tokens[0]
        if LATIN_RE.search(tok) and not DEVANAGARI_RE.search(tok):
            letters = [ch for ch in tok if ch.isalnum()]
            return ", ".join(letters), "en"
        sylls = _split_devanagari_syllables(tok)
        return " , ".join(sylls), "ne"

    # If the phrase contains Latin tokens (including acronyms or parenthetical English inside Nepali)
    if latin_tokens:
        # Prefer explicit acronyms/mixed-case terms (WACC, MkIS, CAPM) if present alongside prose
        acronyms = [
            t for t in latin_tokens
            if sum(1 for c in t if c.isupper()) >= 2 and len(t) <= 10
        ]
        if acronyms:
            chosen = acronyms[:3]
        else:
            meaningful = [t for t in latin_tokens if t.lower() not in _SPELL_EN_STOPWORDS and len(t) >= 3]
            if not meaningful:
                meaningful = latin_tokens
            # Pick up to 3 longest/hardest tokens, keeping original reading order
            ranked_indices = sorted(
                range(len(meaningful)),
                key=lambda idx: (-len(meaningful[idx]), idx),
            )[:3]
            chosen = [meaningful[idx] for idx in sorted(ranked_indices)]

        parts: list[str] = []
        for word in chosen:
            letters = ", ".join(ch for ch in word if ch.isalnum())
            if len(chosen) == 1 and len(word) <= 6 and sum(1 for c in word if c.isupper()) >= 2:
                parts.append(letters)
            else:
                parts.append(f"{word}: {letters}.")
        return " ".join(parts), "en"

    # Pure Nepali phrase: spell up to 2 most substantial Devanagari words syllable-by-syllable
    ranked_ne = sorted(range(len(tokens)), key=lambda idx: (-len(tokens[idx]), idx))[:2]
    chosen_ne = [tokens[idx] for idx in sorted(ranked_ne)]
    ne_parts = [f"{w}: {' , '.join(_split_devanagari_syllables(w))}।" for w in chosen_ne]
    return " ".join(ne_parts), "ne"


def _span_cache_key_and_path(
    text: str,
    lang: Language,
    provider: ProviderName,
    voice: str,
    settings: DictationSettings,
    rate_scale: float,
    volume_db: float,
    is_cue: bool,
) -> tuple[str, Path]:
    """Compute deterministic cache key and disk MP3 path for a single spoken span (glossary-aware)."""
    bitrate = bitrate_for_settings(settings)
    rate_bucket = f"{rate_scale:.2f}"
    vol_bucket = f"{volume_db:.1f}"
    raw_stripped = text.strip()
    spoken_text = raw_stripped if is_cue else apply_pronunciation_glossary(raw_stripped, lang)
    # Mix short glossary fingerprint ONLY when glossary actually transformed the text (preserves existing cache keys)
    if spoken_text != raw_stripped:
        gl_fp = hashlib.sha256(spoken_text.encode("utf-8")).hexdigest()[:10]
        cache_text = f"{spoken_text}|gl:{gl_fp}"
    else:
        cache_text = raw_stripped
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
        cache_text,
    )
    return key, CLIPS_DIR / f"sp_{key}.mp3"


def get_event_cached_clip_path(
    event: DictationEvent,
    settings: DictationSettings,
    creds: Optional[ProviderCredentials] = None,
) -> Optional[Path]:
    """Check purely on disk (0 ms, zero network) whether this event's MP3 clip is already cached."""
    if event.kind == "pause":
        return None

    bitrate = bitrate_for_settings(settings)
    if event.kind == "chime":
        if not event.chime_name:
            return None
        suffix = "" if bitrate == "96k" else f"_{bitrate}"
        chime_path = CHIMES_DIR / f"chime_{event.chime_name}{suffix}.mp3"
        if chime_path.exists() and chime_path.stat().st_size > 200:
            return chime_path
        return None

    spans = event.spans
    if not spans and event.text.strip():
        from .models import LanguageSpan

        spans = [LanguageSpan(lang=event.language, text=event.text.strip())]
    spans = [sp for sp in spans if has_speakable_text(sp.text)]
    if not spans:
        return None

    is_cue = event.kind in ("cue", "punctuation")
    # Soft repeats reuse the parent chunk's exact cached MP3 at 0.0 dB
    effective_vol = 0.0 if event.kind == "chunk_repeat" else event.volume_db

    def _find_span_cached(text: str, lang: Language) -> Optional[Path]:
        provider, voice = _resolve_provider_and_voice(lang, settings)
        _, primary_path = _span_cache_key_and_path(
            text=text,
            lang=lang,
            provider=provider,
            voice=voice,
            settings=settings,
            rate_scale=event.rate_scale,
            volume_db=effective_vol,
            is_cue=is_cue,
        )
        if primary_path.exists() and primary_path.stat().st_size > 200:
            _touch_clip(primary_path)
            return primary_path
        # If Edge circuit breaker is open, also check failover candidate's disk cache
        if provider == "edge" and settings.auto_failover and edge_failover_circuit.is_open:
            active_creds = creds or load_credentials()
            for fb_provider in get_failover_candidates(lang, active_creds):
                fb_voice = default_voice_for(fb_provider, lang)
                _, fb_path = _span_cache_key_and_path(
                    text=text,
                    lang=lang,
                    provider=fb_provider,
                    voice=fb_voice,
                    settings=settings,
                    rate_scale=event.rate_scale,
                    volume_db=effective_vol,
                    is_cue=is_cue,
                )
                if fb_path.exists() and fb_path.stat().st_size > 200:
                    _touch_clip(fb_path)
                    return fb_path
        return None

    if len(spans) == 1:
        sp = spans[0]
        return _find_span_cached(sp.text, sp.lang)

    part_paths: list[Path] = []
    for sp in spans:
        p = _find_span_cached(sp.text, sp.lang)
        if p is None:
            return None
        part_paths.append(p)

    parts_sig = ";".join(p.name for p in part_paths)
    ev_key = _cache_key("ev2", settings.audio_quality, bitrate, parts_sig)
    ev_mp3 = CLIPS_DIR / f"ev_{ev_key}.mp3"
    if ev_mp3.exists() and ev_mp3.stat().st_size > 200:
        _touch_clip(ev_mp3)
        return ev_mp3
    return None


def is_event_audio_cached(
    event: DictationEvent,
    settings: DictationSettings,
    creds: Optional[ProviderCredentials] = None,
) -> bool:
    """Return True if this playable event already has a valid cached MP3 on disk."""
    return get_event_cached_clip_path(event, settings, creds=creds) is not None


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
    is_failover: bool = False,
) -> Path:
    """Synthesize and disk-cache a single span for an explicit (provider, voice) pair."""
    ensure_data_dirs()
    bitrate = bitrate_for_settings(settings)
    spoken_text = text.strip() if is_cue else apply_pronunciation_glossary(text, lang)
    key, cached_mp3 = _span_cache_key_and_path(
        text=text,
        lang=lang,
        provider=provider,
        voice=voice,
        settings=settings,
        rate_scale=rate_scale,
        volume_db=volume_db,
        is_cue=is_cue,
    )
    if cached_mp3.exists() and cached_mp3.stat().st_size > 200:
        _touch_clip(cached_mp3)
        return cached_mp3

    async with _get_clip_lock(key):
        if cached_mp3.exists() and cached_mp3.stat().st_size > 200:
            _touch_clip(cached_mp3)
            return cached_mp3
        with tempfile.TemporaryDirectory() as tmpdir:
            raw_file = await synthesize_raw_clip(
                text=spoken_text,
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
        # Record monthly provider usage strictly on fresh (non-cached) synthesis calls
        try:
            storage.record_provider_usage(provider, len(spoken_text), is_failover=is_failover)
        except Exception:
            pass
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
                        is_failover=True,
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
                        is_failover=True,
                    )
                    return mp3, fb_provider, True
                except Exception as exc:
                    last_fb_err = exc
            raise RuntimeError(
                f"Primary TTS (edge) failed: {edge_err}; cloud failover ({', '.join(failover_candidates)}) failed: {last_fb_err}"
            ) from edge_err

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
    spans = [sp for sp in spans if has_speakable_text(sp.text)]
    if not spans:
        return None, "", False

    is_cue = event.kind in ("cue", "punctuation")
    # Soft repeats reuse the parent chunk's exact 0.0 dB cached MP3 (client/export apply volume_db)
    effective_volume_db = 0.0 if event.kind == "chunk_repeat" else event.volume_db

    # Single-span fast path
    if len(spans) == 1:
        sp = spans[0]
        return await synthesize_span_cached_meta(
            text=sp.text,
            lang=sp.lang,
            settings=settings,
            rate_scale=event.rate_scale,
            volume_db=effective_volume_db,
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
            volume_db=effective_volume_db,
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
    concurrency: Optional[int] = None,
    progress_cb: Optional[Callable[[int, int, str], None]] = None,
    cancel_event: Optional[asyncio.Event] = None,
) -> Path:
    """Synthesize all unique events (deduped by audio_key) and stitch into a chapter-marked offline MP3."""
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
    key_audio: dict[str, Optional[Path]] = {}
    uncached_events: list[DictationEvent] = []

    # Resolve instant disk-cache hits before launching network workers
    for ev in unique_events:
        k = ev.audio_key or ev.id
        cached_path = get_event_cached_clip_path(ev, settings, creds=creds)
        if cached_path is not None:
            key_audio[k] = cached_path
            done += 1
        else:
            uncached_events.append(ev)

    if progress_cb:
        progress_cb(done, total, "Preparing gentle voice clips...")

    effective_concurrency = (
        max(1, int(concurrency))
        if concurrency is not None
        else safe_concurrency_for_provider(settings.provider)
    )
    sem = asyncio.Semaphore(effective_concurrency)

    async def _worker(ev: DictationEvent) -> None:
        nonlocal done
        if cancel_event and cancel_event.is_set():
            return
        k = ev.audio_key or ev.id
        async with sem:
            if cancel_event and cancel_event.is_set():
                return
            path = await synthesize_event_audio(ev, settings, creds=creds)
            if cancel_event and cancel_event.is_set():
                return
            key_audio[k] = path
            done += 1
            if progress_cb:
                progress_cb(done, total, f"Synthesized {done} / {total} unique clips")

    if uncached_events:
        tasks = [asyncio.create_task(_worker(ev)) for ev in uncached_events]
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            for t in tasks:
                if not t.done():
                    t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

    if cancel_event and cancel_event.is_set():
        raise asyncio.CancelledError("Export cancelled.")

    if progress_cb:
        progress_cb(total, total, "Mastering and stitching final offline MP3...")

    mult = settings.writing_speed_multiplier
    q_by_id = {q.question_id: q for q in timeline.active_questions}
    last_q_id = ""
    sequence: list[tuple[str, Any]] = []
    for ev in timeline.events:
        if ev.question_id and ev.question_id != last_q_id and ev.question_id in q_by_id:
            q_entry = q_by_id[ev.question_id]
            q_lbl = (ev.question_label or f"Q{q_entry.number_label}").strip()
            preview = (q_entry.title_preview or "").strip()[:60]
            ch_title = f"{q_lbl} — {preview}" if preview else q_lbl
            sequence.append(("chapter", ch_title))
            last_q_id = ev.question_id

        if ev.kind == "pause":
            sec = (ev.base_pause_sec / mult) if ev.scalable_pause else ev.base_pause_sec
            sequence.append(("silence", round(sec, 3)))
        else:
            clip = key_audio.get(ev.audio_key or ev.id)
            if clip:
                if ev.kind == "chunk_repeat" and abs(ev.volume_db) >= 0.1:
                    sequence.append(("clip_vol", (clip, ev.volume_db)))
                else:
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
