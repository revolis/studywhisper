"""Handwriting-aware dynamic pause calculator for English and Nepali."""

from __future__ import annotations

from .models import Language


def compute_script_writing_weight(text: str, lang: Language) -> float:
    """Estimate relative pen-stroke effort for writing `text` neatly by hand.

    Accounts for Devanagari matras, halant conjuncts (संयुक्त अक्षर), uppercase
    letters, digits, and word spacing.
    """
    weight = 0.0
    for ch in text:
        cp = ord(ch)
        if ch.isspace():
            # Nepali words require drawing the top headline (डिका) too
            weight += 0.55 if lang == "ne" else 0.42
        elif 0x0904 <= cp <= 0x0939:
            # Devanagari base consonants & independent vowels
            weight += 1.25
        elif (0x093E <= cp <= 0x094C) or (0x0901 <= cp <= 0x0903):
            # Devanagari vowel matras & nasalization signs
            weight += 0.65
        elif cp == 0x094D:
            # Halant / conjunct ligature (takes extra careful stroke)
            weight += 0.85
        elif 0x0966 <= cp <= 0x096F:
            # Devanagari digits
            weight += 1.30
        elif "A" <= ch <= "Z":
            weight += 1.30
        elif "0" <= ch <= "9":
            weight += 1.30
        elif "a" <= ch <= "z":
            weight += 1.00
        elif ch in ".,।?!:;()-/\"'":
            weight += 0.55
        else:
            weight += 1.00
    return weight


def estimate_writing_pause_sec(
    text: str,
    lang: Language,
    is_heading: bool = False,
    is_parenthetical: bool = False,
) -> float:
    """Estimate comfortable base pen-on-paper writing pause in seconds (at 1.0x speed).

    Calibrated to ~18-20 WPM neat study handwriting with cognitive start-buffer
    and natural overlap while the speaker finishes the final word of the chunk.
    """
    stripped = text.strip()
    if not stripped:
        return 0.6

    weight = compute_script_writing_weight(stripped, lang)
    if lang == "ne":
        base = 0.75 + weight * 0.205
    else:
        base = 0.65 + weight * 0.185

    # Short acronyms / parentheticals still need brief attention to write cleanly
    if is_parenthetical and base < 1.8:
        base = max(base, 1.8)

    if is_heading:
        base += 0.9

    # Keep sane bounds (even tiny 1-word chunks need >= 1.35s; huge terms capped gently at 9.5s)
    return round(max(1.35, min(base, 9.5)), 2)


def split_pause_for_soft_repeat(total_pause_sec: float) -> tuple[float, float]:
    """Split a chunk's writing pause around a gentle soft auto-repeat.

    Returns (pause_before_repeat, pause_after_repeat):
    - Gives a brief pause (~32%) as you begin writing the first 1-2 words,
    - Then the soft repeat speaks while your pen keeps moving,
    - Then the remaining pause (~58%) lets you finish cleanly without rushing.
    """
    before = round(max(0.85, min(total_pause_sec * 0.32, 2.0)), 2)
    after = round(max(1.0, total_pause_sec * 0.58), 2)
    return before, after


def split_pause_for_repeats(total_pause_sec: float, repeat_count: int) -> tuple[list[float], float]:
    """Split pauses smoothly for 1..10 total chunk speakings.

    Returns (inter_repeat_pauses, final_finish_pause):
    - repeat_count == 1: no repeats, full pause after the single play.
    - repeat_count == 2: classic 2-play dictation split (original + 1 soft repeat).
    - repeat_count 3..10: calm, rhythmic inter-repeat gaps (1.0s-1.85s) so even
      high repeat counts (5x-10x) feel steady for writing & memorization, followed
      by a comfortable closing pause to finish writing.
    """
    count = max(1, min(10, int(repeat_count)))
    if count <= 1:
        return [], round(total_pause_sec, 2)
    if count == 2:
        before, after = split_pause_for_soft_repeat(total_pause_sec)
        return [before], after

    inter = round(max(1.0, min(1.85, total_pause_sec * 0.28)), 2)
    final = round(max(1.15, total_pause_sec * 0.48), 2)
    return [inter] * (count - 1), final


def estimate_spoken_duration_sec(text: str, lang: Language, rate_scale: float = 1.0) -> float:
    """Roughly estimate spoken audio length for timeline preview before TTS runs."""
    words = max(1, len(text.split()))
    # ~2.3 words/sec for English at 1.0x, ~1.9 words/sec for Nepali at 1.0x
    wps = (1.9 if lang == "ne" else 2.35) * max(0.5, rate_scale)
    return round(max(0.35, words / wps), 2)
