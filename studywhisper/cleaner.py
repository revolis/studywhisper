"""Pre-cleaning, language detection, marks extraction, and bilingual span utilities."""

from __future__ import annotations

import re
from typing import Optional

from .models import Language, LanguageOverride, LanguageSpan

DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
LATIN_RE = re.compile(r"[A-Za-z]")

# AI chatbot citation patterns like [1], [2], [1, 2], [1-3], [1][2], 【1†source】
CITATION_RE = re.compile(
    r"(?:\s*(?:\[\s*\d+(?:\s*[-,–]\s*\d+)*\s*\]|【[^】]*】))+"
)

# Bracketed marks annotations: [3 Marks], [४ अङ्क], [5 marks], (4 Marks), (४ अङ्क)
BRACKET_MARKS_RE = re.compile(
    r"\s*[\[\(]\s*([0-9०-९]+(?:\s*\+\s*[0-9०-९]+)*(?:\s*=\s*[0-9०-९]+)?\s*(?:marks?|अङ्क|अंक)?)\s*[\]\)]\s*$",
    re.IGNORECASE,
)

# Trailing bare marks breakdown on question lines, e.g. "3+5+7=15" or "४+६=१०"
TRAILING_BARE_MARKS_RE = re.compile(
    r"\s+([0-9०-९]+(?:\s*\+\s*[0-9०-९]+)+\s*=\s*[0-9०-९]+)\s*$"
)

# Markdown bold/italic/code decorators
MD_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
MD_UNDER_BOLD_RE = re.compile(r"__(.+?)__")
MD_CODE_RE = re.compile(r"`([^`]+)`")
MD_HEADING_PREFIX_RE = re.compile(r"^\s*#{1,6}\s+")

DEVANAGARI_DIGITS = str.maketrans("0123456789", "०१२३४५६७८९")
ASCII_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")


def to_nepali_digits(text: str) -> str:
    """Convert ASCII digits to Devanagari numerals."""
    return text.translate(DEVANAGARI_DIGITS)


def to_ascii_digits(text: str) -> str:
    """Convert Devanagari numerals to ASCII digits."""
    return text.translate(ASCII_DIGITS)


def clean_raw_text(text: str, strip_citations: bool = True) -> tuple[str, int]:
    """Clean raw pasted AI/study text while preserving Nepali Unicode ZWJ/ZWNJ.

    Returns (cleaned_text, citations_removed_count).
    """
    # Normalize line endings & harmless invisible whitespace (keep ZWJ \u200d & ZWNJ \u200c!)
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("\ufeff", "").replace("\u200b", "").replace("\u00a0", " ")
    cleaned = cleaned.replace("\t", " ")

    # Normalize fancy smart quotes & dashes gently
    cleaned = cleaned.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    cleaned = cleaned.replace("—", " - ").replace("–", "-")

    citations_removed = 0
    if strip_citations:
        def _count_and_strip(match: re.Match[str]) -> str:
            nonlocal citations_removed
            # Count individual bracket tokens inside the matched run
            tokens = re.findall(r"\[[^\]]+\]|【[^】]+】", match.group(0))
            citations_removed += max(1, len(tokens))
            return ""

        cleaned = CITATION_RE.sub(_count_and_strip, cleaned)

    # Process line by line to clean markdown while keeping structure intact
    out_lines: list[str] = []
    for raw_line in cleaned.split("\n"):
        line = MD_HEADING_PREFIX_RE.sub("", raw_line)
        line = MD_BOLD_RE.sub(r"\1", line)
        line = MD_UNDER_BOLD_RE.sub(r"\1", line)
        line = MD_CODE_RE.sub(r"\1", line)
        # Collapse extra spaces before punctuation caused by citation stripping
        line = re.sub(r"\s+([.,।?!;:])", r"\1", line)
        line = re.sub(r"[ ]{2,}", " ", line).strip()
        out_lines.append(line)

    # Collapse 3+ consecutive blank lines to at most 1 blank line
    result = re.sub(r"\n{3,}", "\n\n", "\n".join(out_lines)).strip()
    return result, citations_removed


def detect_language(text: str, override: LanguageOverride = "auto") -> Language:
    """Detect whether a text snippet is primarily Nepali ('ne') or English ('en').

    Ignores parenthetical translations when determining base language so a Nepali
    heading with a long English parenthetical still classifies as 'ne'.
    """
    if override in ("en", "ne"):
        return override

    # Strip parenthetical spans first for base language detection
    base = re.sub(r"\([^)]*\)", " ", text)
    dev_base = len(DEVANAGARI_RE.findall(base))
    lat_base = len(LATIN_RE.findall(base))

    if dev_base > 0 or lat_base > 0:
        if dev_base >= 2 and dev_base >= lat_base * 0.35:
            return "ne"
        if lat_base > dev_base:
            return "en"

    # Fallback to full string
    dev_all = len(DEVANAGARI_RE.findall(text))
    lat_all = len(LATIN_RE.findall(text))
    if dev_all >= 2 and dev_all >= lat_all * 0.25:
        return "ne"
    return "en"


def extract_marks(text: str, allow_bare_formula: bool = False) -> tuple[str, Optional[str]]:
    """Extract trailing marks metadata like '[3 Marks]', '[४ अङ्क]', '(४+६=१०)', or '3+5+7=15'.

    Returns (text_without_marks, extracted_marks_or_None).
    """
    work = text.strip()
    m = BRACKET_MARKS_RE.search(work)
    if m:
        candidate = m.group(1).strip()
        # Only treat as marks if it mentions marks/अङ्क OR has a '+'/'=' formula
        has_keyword = bool(re.search(r"marks?|अङ्क|अंक|\+|=", candidate, re.IGNORECASE))
        if has_keyword:
            stripped = work[: m.start()].strip()
            return stripped, candidate

    if allow_bare_formula:
        m2 = TRAILING_BARE_MARKS_RE.search(work)
        if m2:
            stripped = work[: m2.start()].strip()
            return stripped, m2.group(1).strip()

    return work, None


def format_marks_cue(marks: str, lang: Language) -> str:
    """Turn raw marks string like '3 Marks', '४ अङ्क', '3+5+7=15', '४+६=१०' into natural spoken cue."""
    clean = marks.strip()
    if lang == "ne":
        nep = to_nepali_digits(clean)
        nep = re.sub(r"\bmarks?\b", "अङ्क", nep, flags=re.IGNORECASE)
        if "=" in nep or "+" in nep:
            spoken_formula = nep.replace("+", " प्लस ").replace("=", " बराबर ")
            spoken_formula = re.sub(r"\s+", " ", spoken_formula).strip()
            return f"अङ्क विभाजन: {spoken_formula}"
        if "अङ्क" not in nep and "अंक" not in nep:
            return f"{nep} अङ्कको लागि"
        return f"{nep}को लागि"
    else:
        eng = to_ascii_digits(clean)
        eng = re.sub(r"अङ्क|अंक", "marks", eng)
        if "=" in eng or "+" in eng:
            spoken_formula = eng.replace("+", " plus ").replace("=", " equals ")
            spoken_formula = re.sub(r"\s+", " ", spoken_formula).strip()
            return f"Marks breakdown: {spoken_formula}"
        if "mark" not in eng.lower():
            return f"For {eng} marks"
        return f"For {eng}"


# Pattern matching parenthetical English inside Nepali: e.g. "(Personal Selling)", "(Push strategy)"
INLINE_PAREN_EN_RE = re.compile(r"\(([A-Za-z][A-Za-z0-9\s\-/&'.]{1,80})\)")
# Pattern matching bare English word sequences inside Nepali (at least 2 ASCII letters)
INLINE_BARE_EN_RE = re.compile(r"\b([A-Za-z][A-Za-z0-9\-/']*(?:\s+[A-Za-z][A-Za-z0-9\-/']*)*)\b")


def split_bilingual_spans(
    text: str,
    base_lang: Language,
    inline_english_mode: str = "dictate",
) -> list[LanguageSpan]:
    """Split a piece of text into language-tagged spans for seamless voice switching.

    For English text, returns a single 'en' span unless substantial Devanagari is embedded.
    For Nepali text, cleanly isolates parenthetical English terms like '(Personal Selling)'
    so the English voice pronounces them naturally.
    """
    stripped = text.strip()
    if not stripped:
        return []

    if base_lang == "en":
        # Check if there is embedded Devanagari inside English
        if not DEVANAGARI_RE.search(stripped):
            return [LanguageSpan(lang="en", text=stripped)]
        # Split on Devanagari runs
        spans: list[LanguageSpan] = []
        last = 0
        for m in re.finditer(r"[\u0900-\u097F][\u0900-\u097F\s०-९]*", stripped):
            before = stripped[last : m.start()].strip()
            if before:
                spans.append(LanguageSpan(lang="en", text=before))
            ne_part = m.group(0).strip()
            if ne_part:
                spans.append(LanguageSpan(lang="ne", text=ne_part))
            last = m.end()
        tail = stripped[last:].strip()
        if tail:
            spans.append(LanguageSpan(lang="en", text=tail))
        return spans or [LanguageSpan(lang="en", text=stripped)]

    # Base language is Nepali ('ne')
    if not LATIN_RE.search(stripped):
        return [LanguageSpan(lang="ne", text=stripped)]

    spans = []
    last = 0

    # First handle parenthetical English runs like "(Personal Selling)"
    for m in INLINE_PAREN_EN_RE.finditer(stripped):
        before = stripped[last : m.start()].strip()
        if before:
            spans.extend(_split_bare_english_in_nepali(before))
        en_inner = m.group(1).strip()
        if en_inner and inline_english_mode != "skip":
            spans.append(LanguageSpan(lang="en", text=en_inner, is_parenthetical=True))
        last = m.end()

    tail = stripped[last:].strip()
    if tail:
        spans.extend(_split_bare_english_in_nepali(tail))

    # Merge adjacent spans of the same language & same parenthetical flag
    merged: list[LanguageSpan] = []
    for sp in spans:
        if not sp.text.strip():
            continue
        if (
            merged
            and merged[-1].lang == sp.lang
            and merged[-1].is_parenthetical == sp.is_parenthetical
        ):
            merged[-1].text = f"{merged[-1].text} {sp.text}".strip()
        else:
            merged.append(sp)

    return merged or [LanguageSpan(lang="ne", text=stripped)]


def _split_bare_english_in_nepali(segment: str) -> list[LanguageSpan]:
    """Split non-parenthetical English words embedded inside a Nepali segment."""
    if not LATIN_RE.search(segment):
        return [LanguageSpan(lang="ne", text=segment)]

    out: list[LanguageSpan] = []
    last = 0
    for m in INLINE_BARE_EN_RE.finditer(segment):
        token = m.group(1).strip()
        # Require at least 2 Latin letters to switch voices
        if len(LATIN_RE.findall(token)) < 2:
            continue
        before = segment[last : m.start()].strip()
        if before:
            out.append(LanguageSpan(lang="ne", text=before))
        out.append(LanguageSpan(lang="en", text=token))
        last = m.end()
    tail = segment[last:].strip()
    if tail:
        out.append(LanguageSpan(lang="ne", text=tail))
    return out
