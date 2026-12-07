"""Phase 2 tests: Semantic chunking, zero-word-loss, handwriting timing, and bilingual timeline."""

import re

from studywhisper.chunker import chunk_sentence
from studywhisper.models import DictationSettings
from studywhisper.samples import ENGLISH_SAMPLE_QA, NEPALI_SAMPLE_QA
from studywhisper.timeline import build_timeline_from_text
from studywhisper.timing import estimate_writing_pause_sec, split_pause_for_soft_repeat


def _extract_words(text: str) -> list[str]:
    cleaned = re.sub(r'[,.;:?!।॥()"]', " ", text)
    return [w for w in cleaned.split() if w]


def test_chunker_zero_word_loss_english():
    sent = (
        "A Marketing Information System (MIS) refers to a method through which "
        "management regularly obtains information from various sources to solve "
        "problems and make decisions concerning marketing plans, programs, policies, and strategies."
    )
    segs = chunk_sentence(sent, lang="en", chunk_size_en=5)
    word_segs = [s for s in segs if s.kind == "words"]
    assert len(word_segs) >= 6
    # Verify 100% word preservation in exact order
    reconstructed = []
    for s in word_segs:
        reconstructed.extend(_extract_words(s.text))
    assert reconstructed == _extract_words(sent)
    # No chunk should end with a stranded weak article/preposition
    for s in word_segs[:-1]:
        assert s.text.split()[-1].lower() not in {"a", "an", "the", "of"}


def test_chunker_zero_word_loss_nepali_with_inline_english():
    sent = (
        "यस विधिमा ग्राहक तथा विक्रेताबीच प्रत्यक्ष (Face-to-face) भेटघाट हुन्छ "
        "र धकेल्ने बिक्री (Push strategy) प्रभावकारी बनाउन सकिन्छ।"
    )
    segs = chunk_sentence(sent, lang="ne", chunk_size_ne=4)
    word_segs = [s for s in segs if s.kind == "words"]
    en_segs = [s for s in word_segs if s.lang == "en"]
    assert any("Face-to-face" in s.text for s in en_segs)
    assert any("Push strategy" in s.text for s in en_segs)
    reconstructed = []
    for s in word_segs:
        reconstructed.extend(_extract_words(s.text))
    assert reconstructed == _extract_words(sent)


def test_handwriting_timing_scales_with_length_and_script():
    short_en = estimate_writing_pause_sec("is a", "en")
    long_en = estimate_writing_pause_sec("A Marketing Information System", "en")
    nep_complex = estimate_writing_pause_sec("सङ्गठनको प्रतिनिधिको रूपमा", "ne")

    assert 1.3 <= short_en <= 2.2
    assert long_en > short_en + 3.0
    assert nep_complex >= 4.5

    before, after = split_pause_for_soft_repeat(long_en)
    assert 0.85 <= before <= 2.0
    assert after >= 1.5


def test_timeline_understand_and_dictate_english_and_nepali():
    cfg = DictationSettings(
        study_mode="understand_and_dictate",
        soft_auto_repeat=True,
        punctuation_mode="gentle_all",
    )

    tl_en = build_timeline_from_text(ENGLISH_SAMPLE_QA, cfg)
    assert tl_en.document.primary_language == "en"
    assert tl_en.chunk_count >= 50
    assert any(e.kind == "understand" for e in tl_en.events)
    assert any(e.kind == "chunk_repeat" for e in tl_en.events)
    assert any(e.kind == "punctuation" and e.text == "full stop" for e in tl_en.events)
    assert any(e.kind == "punctuation" and e.text == "comma" for e in tl_en.events)
    assert any(e.kind == "cue" and "Question 1" in e.text for e in tl_en.events)

    tl_ne = build_timeline_from_text(NEPALI_SAMPLE_QA, cfg)
    assert tl_ne.document.primary_language == "ne"
    assert tl_ne.chunk_count >= 50
    assert any(e.kind == "cue" and "प्रश्न १" in e.text for e in tl_ne.events)
    assert any(e.kind == "punctuation" and e.text == "पूर्णविराम" for e in tl_ne.events)
    assert any(e.kind == "punctuation" and e.text == "कमा" for e in tl_ne.events)
    # Inline English inside Nepali must switch voice language cleanly!
    assert any(e.kind == "chunk" and e.language == "en" and "Personal Selling" in e.text for e in tl_ne.events)


def test_direct_chunk_and_listen_only_modes():
    direct_cfg = DictationSettings(study_mode="direct_chunk", soft_auto_repeat=False, punctuation_mode="minimal")
    tl_direct = build_timeline_from_text(ENGLISH_SAMPLE_QA, direct_cfg)
    assert not any(e.kind == "understand" for e in tl_direct.events)
    assert not any(e.kind == "chunk_repeat" for e in tl_direct.events)
    assert not any(e.kind == "punctuation" and e.text == "comma" for e in tl_direct.events)
    assert any(e.kind == "punctuation" and e.text == "full stop" for e in tl_direct.events)

    listen_cfg = DictationSettings(study_mode="listen_only")
    tl_listen = build_timeline_from_text(NEPALI_SAMPLE_QA, listen_cfg)
    assert any(e.kind == "understand" for e in tl_listen.events)
    assert not any(e.kind == "chunk" for e in tl_listen.events)
