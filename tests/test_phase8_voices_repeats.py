"""Phase 8 tests: Neerja + Hemkala default voices & 1-10x configurable chunk repeat count (default 3)."""

from fastapi.testclient import TestClient

from studywhisper.config import VOICE_CATALOG, default_voice_for
from studywhisper.models import DictationSettings
from studywhisper.server import app
from studywhisper.timeline import build_timeline_from_text


def test_default_voices_are_neerja_en_and_hemkala_ne():
    cfg = DictationSettings()
    assert cfg.voice_en == "en-IN-NeerjaNeural"
    assert cfg.voice_ne == "ne-NP-HemkalaNeural"
    assert default_voice_for("edge", "en") == "en-IN-NeerjaNeural"
    assert default_voice_for("edge", "ne") == "ne-NP-HemkalaNeural"
    assert default_voice_for("azure", "en") == "en-IN-NeerjaNeural"
    assert default_voice_for("azure", "ne") == "ne-NP-HemkalaNeural"
    assert VOICE_CATALOG["edge"]["en"][0]["id"] == "en-IN-NeerjaNeural"
    assert VOICE_CATALOG["edge"]["ne"][0]["id"] == "ne-NP-HemkalaNeural"


def test_default_chunk_repeat_count_is_three_and_supports_one_to_ten():
    sample = "Q1. What is Personal Selling?\nAns:\nPersonal Selling creates strong customer trust."

    # Default should be 3 times total (1 main chunk + 2 soft repeats per eligible chunk)
    default_cfg = DictationSettings()
    assert default_cfg.chunk_repeat_count == 3
    assert default_cfg.soft_auto_repeat is True

    tl_default = build_timeline_from_text(sample, default_cfg)
    first_chunk = next(e for e in tl_default.events if e.kind == "chunk" and len(e.text.split()) >= 2)
    repeats_for_first = [
        e for e in tl_default.events if e.kind == "chunk_repeat" and e.text == first_chunk.text
    ]
    assert len(repeats_for_first) == 2  # 1 main + 2 repeats = 3 times total!
    # All repeats must share the exact same deduplicated audio_key (zero extra TTS cost)
    assert len({e.audio_key for e in repeats_for_first}) == 1

    # Test 1 time (no repeat), 2 times, 5 times, and 10 times!
    for total_times in (1, 2, 5, 10):
        tl = build_timeline_from_text(sample, DictationSettings(chunk_repeat_count=total_times))
        c = next(e for e in tl.events if e.kind == "chunk" and len(e.text.split()) >= 2)
        reps = [e for e in tl.events if e.kind == "chunk_repeat" and e.text == c.text]
        assert len(reps) == total_times - 1, f"Expected {total_times - 1} repeats for {total_times}x"
        if reps:
            assert len({r.audio_key for r in reps}) == 1

    # Legacy compatibility: soft_auto_repeat=False without chunk_repeat_count resolves to 1x
    legacy_off = DictationSettings(soft_auto_repeat=False)
    assert legacy_off.chunk_repeat_count == 1
    assert legacy_off.soft_auto_repeat is False
    tl_off = build_timeline_from_text(sample, legacy_off)
    assert not any(e.kind == "chunk_repeat" for e in tl_off.events)


def test_api_voices_and_timeline_default_repeat_three():
    with TestClient(app) as client:
        v = client.get("/api/voices").json()
        assert v["voices"]["edge"]["en"][0]["id"] == "en-IN-NeerjaNeural"
        assert v["voices"]["edge"]["ne"][0]["id"] == "ne-NP-HemkalaNeural"

        r = client.post(
            "/api/timeline",
            json={
                "text": "Q1. Define MIS.\nAns:\nMarketing Information System supports business decisions.",
                "settings": {"chunk_repeat_count": 4},
            },
        )
        assert r.status_code == 200
        data = r.json()
        assert data["settings"]["chunk_repeat_count"] == 4
        assert data["settings"]["voice_en"] == "en-IN-NeerjaNeural"
        assert data["settings"]["voice_ne"] == "ne-NP-HemkalaNeural"
        first_chunk = next(e for e in data["events"] if e["kind"] == "chunk" and e["word_count"] >= 2)
        reps = [e for e in data["events"] if e["kind"] == "chunk_repeat" and e["text"] == first_chunk["text"]]
        assert len(reps) == 3  # 1 main + 3 repeats = 4x!
