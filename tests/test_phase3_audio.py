"""Phase 3 tests: Soft harmonic chimes, gentle FFmpeg mastering, live Edge TTS EN+NE & MP3 export."""

from pathlib import Path

import pytest

from studywhisper.audio import get_chime_mp3, get_ffmpeg_exe
from studywhisper.models import DictationSettings
from studywhisper.samples import SHORT_BILINGUAL_DEMO
from studywhisper.synthesizer import export_timeline_to_mp3, synthesize_span_cached
from studywhisper.timeline import build_timeline_from_text


def test_ffmpeg_and_chime_generation():
    exe = get_ffmpeg_exe()
    assert Path(exe).exists()

    for name in ("question", "section", "understand", "dictate", "point", "done"):
        chime_mp3 = get_chime_mp3(name)
        assert chime_mp3.exists()
        assert chime_mp3.stat().st_size > 1000


@pytest.mark.asyncio
async def test_live_edge_tts_english_nepali_and_mp3_export(tmp_path: Path):
    cfg = DictationSettings(
        study_mode="understand_and_dictate",
        soft_auto_repeat=True,
        punctuation_mode="gentle_all",
        provider="edge",
        gentle_eq_enabled=True,
        chimes_enabled=True,
    )

    # 1. Verify English & Nepali single-span synthesis + cache hit
    en_clip = await synthesize_span_cached("Personal Selling builds customer trust.", "en", cfg, 0.90, 0.0, False)
    ne_clip = await synthesize_span_cached("व्यक्तिगत बिक्री अत्यन्तै उपयुक्त माध्यम हो।", "ne", cfg, 0.90, 0.0, False)
    assert en_clip.exists() and en_clip.stat().st_size > 3000
    assert ne_clip.exists() and ne_clip.stat().st_size > 3000

    # Second call must return exact same cached path instantaneously
    ne_clip_2 = await synthesize_span_cached("व्यक्तिगत बिक्री अत्यन्तै उपयुक्त माध्यम हो।", "ne", cfg, 0.90, 0.0, False)
    assert ne_clip_2 == ne_clip

    # 2. Export full bilingual demo (EN + NE + inline English parentheticals + chimes + pauses) to offline MP3!
    timeline = build_timeline_from_text(SHORT_BILINGUAL_DEMO, cfg)
    out_mp3 = tmp_path / "bilingual_study_demo.mp3"
    progress_log: list[tuple[int, int]] = []
    await export_timeline_to_mp3(
        timeline,
        out_mp3,
        title="Bilingual Demo",
        progress_cb=lambda cur, tot, _msg: progress_log.append((cur, tot)),
    )
    assert out_mp3.exists()
    assert out_mp3.stat().st_size > 50_000  # Real multi-second mastered MP3!
    assert len(progress_log) >= 2
