"""Gentle near-ear audio mastering, soft harmonic chimes, and FFmpeg MP3 stitching."""

from __future__ import annotations

import math
import shutil
import struct
import subprocess
import tempfile
import uuid
import wave
from pathlib import Path
from typing import Any, Optional

from .config import CHIMES_DIR, ensure_data_dirs
from .models import ChimeName

SAMPLE_RATE = 24000


def get_ffmpeg_exe() -> str:
    """Locate FFmpeg binary (system PATH first, then bundled imageio-ffmpeg)."""
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def _run_ffmpeg(args: list[str]) -> None:
    exe = get_ffmpeg_exe()
    cmd = [exe, "-hide_banner", "-loglevel", "error", "-y", *args]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg failed ({proc.returncode}): {proc.stderr.strip()}")


# ── Pure-Python Soft Harmonic Chime Generator ────────────────────────────────

CHIME_RECIPES: dict[ChimeName, list[tuple[float, float, float, float]]] = {
    # Each tuple: (start_sec, duration_sec, freq_hz, amplitude)
    "question": [
        (0.00, 0.24, 523.25, 0.16),  # C5 warm chime
        (0.11, 0.30, 783.99, 0.15),  # G5 gentle rise
    ],
    "section": [
        (0.00, 0.28, 659.25, 0.15),  # E5 calm marimba bell
    ],
    "understand": [
        (0.00, 0.18, 587.33, 0.12),  # D5 airy cue
        (0.08, 0.22, 739.99, 0.11),  # F#5 soft lift
    ],
    "dictate": [
        (0.00, 0.15, 440.00, 0.13),  # A4 ultra-soft wooden tap ("pen ready")
    ],
    "point": [
        (0.00, 0.18, 698.46, 0.12),  # F5 delicate droplet
    ],
    "done": [
        (0.00, 0.24, 523.25, 0.13),  # C5
        (0.11, 0.26, 659.25, 0.13),  # E5
        (0.22, 0.38, 783.99, 0.14),  # G5 peaceful resolve
    ],
}


def _synthesize_chime_wav(name: ChimeName, out_wav: Path) -> None:
    """Synthesize a warm, non-fatiguing marimba/singing-bowl chime directly to WAV."""
    notes = CHIME_RECIPES[name]
    total_sec = max(s + d for s, d, _, _ in notes) + 0.04
    total_samples = int(total_sec * SAMPLE_RATE)
    buf = [0.0] * total_samples

    for start_s, dur_s, freq, amp in notes:
        start_i = int(start_s * SAMPLE_RATE)
        n_samp = int(dur_s * SAMPLE_RATE)
        for i in range(n_samp):
            idx = start_i + i
            if idx >= total_samples:
                break
            t = i / SAMPLE_RATE
            # Soft 10ms attack + smooth exponential bell decay
            attack = min(1.0, t / 0.012)
            decay = math.exp(-t * (5.8 / max(0.12, dur_s)))
            # Fundamental + very faint warm 2nd harmonic for wooden/bell softness
            wave_val = (
                0.85 * math.sin(2.0 * math.pi * freq * t)
                + 0.15 * math.sin(2.0 * math.pi * (freq * 2.0) * t) * math.exp(-t * 14.0)
            )
            buf[idx] += amp * attack * decay * wave_val

    # Write 16-bit mono PCM WAV
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for sample in buf:
            clamped = max(-0.95, min(0.95, sample))
            frames.extend(struct.pack("<h", int(clamped * 32767)))
        wf.writeframes(bytes(frames))


def get_chime_mp3(name: ChimeName, bitrate: str = "96k") -> Path:
    """Return path to cached gentle MP3 chime, synthesizing on first access."""
    ensure_data_dirs()
    suffix = "" if bitrate == "96k" else f"_{bitrate}"
    mp3_path = CHIMES_DIR / f"chime_{name}{suffix}.mp3"
    if mp3_path.exists() and mp3_path.stat().st_size > 200:
        return mp3_path

    uid = uuid.uuid4().hex[:8]
    wav_path = CHIMES_DIR / f"chime_{name}{suffix}.{uid}.wav"
    tmp_mp3 = CHIMES_DIR / f"chime_{name}{suffix}.{uid}.tmp.mp3"
    _synthesize_chime_wav(name, wav_path)
    try:
        _run_ffmpeg(
            [
                "-threads",
                "1",
                "-i",
                str(wav_path),
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                "1",
                "-c:a",
                "libmp3lame",
                "-compression_level",
                "0",
                "-b:a",
                bitrate,
                str(tmp_mp3),
            ]
        )
        tmp_mp3.replace(mp3_path)
    finally:
        try:
            wav_path.unlink(missing_ok=True)
            tmp_mp3.unlink(missing_ok=True)
        except OSError:
            pass
    return mp3_path


# ── Gentle Near-Ear Mastering Filter Chain ───────────────────────────────────


def build_gentle_filter_chain(gentle_eq: bool = True, volume_db: float = 0.0) -> str:
    """Build FFmpeg audio filter graph for calm, warm, non-fatiguing earphone clarity.

    Softens harsh >7.8kHz sibilance while keeping speech & Nepali aspirated consonants
    crystal clear even at gentle listening volume.
    """
    filters: list[str] = [
        # Trim dead leading/trailing silence so dictation pauses are exact
        "silenceremove=start_periods=1:start_silence=0.03:start_threshold=-46dB",
        "areverse",
        "silenceremove=start_periods=1:start_silence=0.03:start_threshold=-46dB",
        "areverse",
    ]
    if gentle_eq:
        filters.extend(
            [
                "highpass=f=75",
                "lowpass=f=7800",
                "equalizer=f=240:t=q:w=1.2:g=1.6",   # subtle warm close-to-ear body
                "equalizer=f=3100:t=q:w=1.4:g=1.1",  # gentle consonant clarity
                "equalizer=f=6300:t=q:w=1.6:g=-2.6", # soften harsh sibilance
                "acompressor=threshold=-20dB:ratio=2.2:attack=15:release=120:makeup=1.2",
            ]
        )

    # Smooth micro-fades (12ms) prevent digital clicks between stitched chunks
    filters.append("afade=t=in:st=0:d=0.012")
    if abs(volume_db) >= 0.1:
        filters.append(f"volume={volume_db:.1f}dB")

    return ",".join(filters)


def master_audio_to_mp3(
    input_path: Path,
    output_mp3: Path,
    gentle_eq: bool = True,
    volume_db: float = 0.0,
    bitrate: str = "96k",
) -> Path:
    """Process a raw TTS file through the gentle ear-care filter chain into clean MP3."""
    af = build_gentle_filter_chain(gentle_eq=gentle_eq, volume_db=volume_db)
    output_mp3.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = output_mp3.with_name(f"{output_mp3.stem}.{uuid.uuid4().hex[:8]}.tmp.mp3")
    try:
        _run_ffmpeg(
            [
                "-threads",
                "1",
                "-i",
                str(input_path),
                "-af",
                af,
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                "1",
                "-c:a",
                "libmp3lame",
                "-compression_level",
                "0",
                "-b:a",
                bitrate,
                str(tmp_out),
            ]
        )
        tmp_out.replace(output_mp3)
    finally:
        try:
            tmp_out.unlink(missing_ok=True)
        except OSError:
            pass
    return output_mp3


def pcm_bytes_to_wav(pcm_bytes: bytes, out_wav: Path, sample_rate: int = 24000) -> Path:
    """Wrap raw 16-bit mono signed PCM bytes (e.g. from Gemini TTS) into a standard WAV."""
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return out_wav


def join_clips_with_micro_gap(
    clip_paths: list[Path],
    output_mp3: Path,
    gap_sec: float = 0.07,
    bitrate: str = "96k",
) -> Path:
    """Concatenate multiple language-span MP3 clips smoothly with a tiny breath gap."""
    if len(clip_paths) == 1:
        shutil.copy2(clip_paths[0], output_mp3)
        return output_mp3

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        gap_wav = tmp / "gap.wav"
        _write_silence_wav(gap_sec, gap_wav)

        # Decode each clip to uniform PCM WAV, then concat cleanly without MP3 frame glitches
        wav_parts: list[Path] = []
        for idx, cp in enumerate(clip_paths):
            w = tmp / f"part_{idx:03d}.wav"
            _run_ffmpeg(["-threads", "1", "-i", str(cp), "-ar", str(SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le", str(w)])
            wav_parts.append(w)
            if idx < len(clip_paths) - 1 and gap_sec > 0.01:
                wav_parts.append(gap_wav)

        concat_list = tmp / "list.txt"
        concat_list.write_text(
            "\n".join(f"file '{p.as_posix()}'" for p in wav_parts),
            encoding="utf-8",
        )
        tmp_out = output_mp3.with_name(f"{output_mp3.stem}.{uuid.uuid4().hex[:8]}.tmp.mp3")
        try:
            _run_ffmpeg(
                [
                    "-threads",
                    "1",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_list),
                    "-ar",
                    str(SAMPLE_RATE),
                    "-ac",
                    "1",
                    "-c:a",
                    "libmp3lame",
                    "-compression_level",
                    "0",
                    "-b:a",
                    bitrate,
                    str(tmp_out),
                ]
            )
            tmp_out.replace(output_mp3)
        finally:
            try:
                tmp_out.unlink(missing_ok=True)
            except OSError:
                pass
    return output_mp3


def _write_silence_wav(duration_sec: float, out_wav: Path) -> None:
    n_samples = max(1, int(round(duration_sec * SAMPLE_RATE)))
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(b"\x00\x00" * n_samples)


def _wav_duration_ms(wav_path: Path) -> int:
    """Return exact duration of a PCM WAV file in milliseconds."""
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate() or SAMPLE_RATE
        return int(round((frames / float(rate)) * 1000.0))


def _escape_ffmetadata(value: str) -> str:
    """Escape special characters per FFmpeg FFMETADATA1 syntax."""
    s = str(value or "").replace("\\", "\\\\")
    s = s.replace("=", "\\=").replace(";", "\\;").replace("#", "\\#")
    s = s.replace("\r", " ").replace("\n", " ")
    return s.strip()


def _write_ffmetadata_file(
    out_path: Path,
    title: str,
    chapters: list[tuple[int, int, str]],
) -> None:
    """Write FFmpeg FFMETADATA1 file with album tags and exact millisecond chapter entries."""
    lines = [
        ";FFMETADATA1",
        f"title={_escape_ffmetadata(title)}",
        "artist=StudyWhisper",
        "album=Study Dictation Notes",
        "",
    ]
    for start_ms, end_ms, ch_title in chapters:
        safe_start = max(0, int(start_ms))
        safe_end = max(safe_start + 1, int(end_ms))
        lines.extend(
            [
                "[CHAPTER]",
                "TIMEBASE=1/1000",
                f"START={safe_start}",
                f"END={safe_end}",
                f"title={_escape_ffmetadata(ch_title)}",
                "",
            ]
        )
    out_path.write_text("\n".join(lines), encoding="utf-8")


def stitch_sequence_to_mp3(
    items: list[tuple[str, Any]],
    output_mp3: Path,
    title: str = "StudyWhisper Dictation",
    bitrate: str = "96k",
    chapters: Optional[list[tuple[int, int, str]]] = None,
) -> Path:
    """Stitch ('clip', Path), ('clip_vol', (Path, volume_db)), ('silence', sec), and ('chapter', title) into one MP3.

    Uses lossless intermediate PCM concatenation so pauses are millisecond-accurate,
    embeds native ID3v2 chapter markers when chapter markers are supplied, and avoids
    MP3 frame-boundary clicks.
    """
    output_mp3.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        decoded_cache: dict[tuple[str, float], Path] = {}
        duration_cache: dict[tuple[str, float], int] = {}
        silence_cache: dict[int, Path] = {}
        list_entries: list[str] = []

        elapsed_ms = 0
        derived_chapters: list[tuple[int, int, str]] = []
        open_chapter_start: Optional[int] = None
        open_chapter_title: Optional[str] = None

        for kind, val in items:
            if kind == "chapter":
                ch_title = str(val or "").strip()
                if not ch_title:
                    continue
                if open_chapter_title is not None and open_chapter_start is not None and elapsed_ms > open_chapter_start:
                    derived_chapters.append((open_chapter_start, elapsed_ms, open_chapter_title))
                open_chapter_start = elapsed_ms
                open_chapter_title = ch_title
            elif kind in ("clip", "clip_vol"):
                if kind == "clip_vol":
                    src_raw, vol_raw = val
                    src = Path(src_raw)
                    vol_db = round(float(vol_raw), 1)
                else:
                    src = Path(val)
                    vol_db = 0.0
                cache_key = (str(src.resolve()), vol_db)
                if cache_key not in decoded_cache:
                    wav_out = tmp / f"clip_{len(decoded_cache):04d}.wav"
                    decode_args = ["-threads", "1", "-i", str(src)]
                    if abs(vol_db) >= 0.1:
                        decode_args.extend(["-af", f"volume={vol_db:.1f}dB"])
                    decode_args.extend(
                        ["-ar", str(SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le", str(wav_out)]
                    )
                    _run_ffmpeg(decode_args)
                    decoded_cache[cache_key] = wav_out
                    duration_cache[cache_key] = _wav_duration_ms(wav_out)
                list_entries.append(f"file '{decoded_cache[cache_key].as_posix()}'")
                elapsed_ms += duration_cache[cache_key]
            elif kind == "silence":
                sec = float(val)
                if sec <= 0.02:
                    continue
                ms_key = int(round(sec * 1000))
                if ms_key not in silence_cache:
                    s_wav = tmp / f"sil_{ms_key}.wav"
                    _write_silence_wav(ms_key / 1000.0, s_wav)
                    silence_cache[ms_key] = s_wav
                list_entries.append(f"file '{silence_cache[ms_key].as_posix()}'")
                elapsed_ms += ms_key

        if open_chapter_title is not None and open_chapter_start is not None and elapsed_ms > open_chapter_start:
            derived_chapters.append((open_chapter_start, elapsed_ms, open_chapter_title))

        if not list_entries:
            raise ValueError("Cannot export empty dictation sequence.")

        concat_file = tmp / "sequence.txt"
        concat_file.write_text("\n".join(list_entries), encoding="utf-8")

        resolved_chapters = chapters if chapters is not None else derived_chapters
        valid_chapters = [
            (s, e, t) for (s, e, t) in resolved_chapters if e > s and str(t or "").strip()
        ]

        tmp_out = output_mp3.with_name(f"{output_mp3.stem}.{uuid.uuid4().hex[:8]}.tmp.mp3")
        try:
            if valid_chapters:
                meta_file = tmp / "chapters.txt"
                _write_ffmetadata_file(meta_file, title=title, chapters=valid_chapters)
                ffmpeg_args = [
                    "-threads",
                    "1",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_file),
                    "-i",
                    str(meta_file),
                    "-map_metadata",
                    "1",
                    "-id3v2_version",
                    "3",
                    "-ar",
                    str(SAMPLE_RATE),
                    "-ac",
                    "1",
                    "-c:a",
                    "libmp3lame",
                    "-compression_level",
                    "0",
                    "-b:a",
                    bitrate,
                    str(tmp_out),
                ]
            else:
                ffmpeg_args = [
                    "-threads",
                    "1",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    str(concat_file),
                    "-ar",
                    str(SAMPLE_RATE),
                    "-ac",
                    "1",
                    "-c:a",
                    "libmp3lame",
                    "-compression_level",
                    "0",
                    "-b:a",
                    bitrate,
                    "-metadata",
                    f"title={title}",
                    "-metadata",
                    "artist=StudyWhisper",
                    "-metadata",
                    "album=Study Dictation Notes",
                    str(tmp_out),
                ]
            _run_ffmpeg(ffmpeg_args)
            tmp_out.replace(output_mp3)
        finally:
            try:
                tmp_out.unlink(missing_ok=True)
            except OSError:
                pass
    return output_mp3
