"""Bilingual (English + Nepali) semantic phrase chunker with zero-word-loss guarantee."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

from .cleaner import detect_language, split_bilingual_spans
from .models import Language, LanguageSpan

# Words that naturally START a new semantic phrase in English
EN_CLAUSE_STARTERS = {
    "and", "or", "but", "which", "that", "who", "whom", "whose", "where", "when",
    "while", "because", "since", "although", "though", "unless", "until", "if",
    "through", "from", "with", "without", "concerning", "regarding", "including",
    "between", "among", "within", "during", "after", "before", "under", "over",
    "into", "onto", "towards", "about", "against", "across", "to", "for", "by",
    "such", "as", "whether",
}

# Weak/dangling words that should NOT sit stranded at the very END of an English chunk
EN_DANGLING_ENDS = {
    "a", "an", "the", "of", "in", "to", "for", "with", "from", "by", "at", "on",
    "and", "or", "but", "nor", "as", "its", "their", "his", "her", "our", "your",
    "this", "that", "these", "those", "is", "are", "was", "were", "be", "has",
    "have", "had", "will", "would", "can", "could", "should", "may", "might",
    "into", "through", "between", "among", "within", "regarding", "concerning",
}

# Nepali phrase connectors & postpositional transitions
NE_CLAUSE_STARTERS = {
    "र", "तथा", "वा", "अथवा", "तर", "यद्यपि", "किनभने", "जसले", "जसको",
    "जसबाट", "जस्ता", "भन्नाले", "हुँदा", "गर्न", "गर्दा", "गरेर", "गरी",
    "लागि", "माध्यमबाट", "सन्दर्भमा", "अनुसार", "साथै", "विशेष", "यसरी",
}

NE_DANGLING_ENDS = {
    "र", "तथा", "वा", "अथवा", "तर", "कुनै", "यस", "उक्त", "त्यस", "यो",
    "अत्यन्तै", "विशेष", "विभिन्न", "आफ्ना", "आफ्नो", "सम्पूर्ण", "प्रमुख",
}

# Tokenize into punctuation symbols OR word runs (preserving hyphens/apostrophes inside words)
PUNCT_CHARS = set(",.;:?!।॥()\"")
TOKEN_RE = re.compile(r'([,.;:?!।॥()"])|([^\s,.;:?!।॥()"]+)')


@dataclass
class ChunkSegment:
    """A single ordered segment emitted by the chunker: either spoken words or punctuation."""

    kind: Literal["words", "punct"]
    text: str
    lang: Language
    spans: list[LanguageSpan] = field(default_factory=list)
    word_count: int = 0
    is_parenthetical: bool = False


def _choose_split_index(
    words: list[str],
    lang: Language,
    target_words: int,
    max_chars: int,
) -> int:
    """Pick the most natural phrase break index in `words` (1 <= k <= len(words))."""
    n = len(words)
    if n <= 2:
        return n

    # Check if the whole remaining clause comfortably fits in a single chunk
    full_chars = sum(len(w) for w in words) + (n - 1)
    if n <= target_words and full_chars <= max_chars:
        return n
    if n == target_words + 1 and full_chars <= max_chars + 4:
        return n

    min_w = 2
    max_w = min(n, target_words + 1)

    starters = EN_CLAUSE_STARTERS if lang == "en" else NE_CLAUSE_STARTERS
    danglers = EN_DANGLING_ENDS if lang == "en" else NE_DANGLING_ENDS

    best_k = min(target_words, n)
    best_score = -1e9

    for k in range(min_w, max_w + 1):
        left = words[:k]
        right_len = n - k
        char_len = sum(len(w) for w in left) + (k - 1)

        # Hard guard: avoid huge chunks except if even 2 words exceed max_chars
        if char_len > max_chars + 8 and k > min_w:
            continue

        score = 0.0

        # Prefer closeness to ideal target words (3-5 for EN, 3-4 for NE)
        ideal = max(3, target_words - 1) if char_len > max_chars * 0.8 else target_words
        score -= abs(k - ideal) * 0.9

        # Prefer comfortable character length (15..max_chars)
        if 14 <= char_len <= max_chars:
            score += 2.0
        elif char_len > max_chars:
            score -= (char_len - max_chars) * 0.45

        # Strongly avoid leaving a lonely 1-word orphan tail!
        if right_len == 1:
            score -= 6.0
        elif right_len == 0:
            if char_len <= max_chars + 4:
                score += 1.5
            else:
                score -= 5.0

        # Phrase boundary awareness
        if k < n:
            last_word = left[-1].lower().strip("-'")
            next_word = words[k].lower().strip("-'")
            if next_word in starters and k >= 3:
                score += 4.2
            elif next_word in starters and k == 2 and char_len >= 12:
                score += 2.5
            if last_word in danglers:
                score -= 5.5

        if score > best_score:
            best_score = score
            best_k = k

    return max(1, min(best_k, n))


def split_clause_into_chunks(
    words: list[str],
    lang: Language,
    target_words: int = 5,
    max_chars: int = 36,
    inline_english_mode: str = "dictate",
    is_parenthetical: bool = False,
) -> list[ChunkSegment]:
    """Split a punctuation-free list of words into natural semantic ChunkSegments."""
    if not words:
        return []

    segments: list[ChunkSegment] = []
    idx = 0
    n = len(words)

    while idx < n:
        remaining = words[idx:]
        k = _choose_split_index(remaining, lang, target_words=target_words, max_chars=max_chars)
        piece_words = remaining[:k]
        piece_text = " ".join(piece_words)
        piece_lang = detect_language(piece_text) if is_parenthetical else lang
        spans = split_bilingual_spans(
            piece_text,
            base_lang=piece_lang,
            inline_english_mode=inline_english_mode,
        )
        segments.append(
            ChunkSegment(
                kind="words",
                text=piece_text,
                lang=piece_lang,
                spans=spans,
                word_count=len(piece_words),
                is_parenthetical=is_parenthetical,
            )
        )
        idx += k

    return segments


def chunk_sentence(
    sentence: str,
    lang: Language,
    chunk_size_en: int = 5,
    chunk_size_ne: int = 4,
    inline_english_mode: str = "dictate",
) -> list[ChunkSegment]:
    """Break a sentence into ordered word chunks and punctuation markers.

    Guarantees 100% preservation of every non-skipped word in original order.
    """
    sentence = sentence.strip()
    if not sentence:
        return []

    out: list[ChunkSegment] = []
    word_buf: list[str] = []
    in_parens = False

    def flush_words() -> None:
        nonlocal word_buf
        if not word_buf:
            return
        buf_text = " ".join(word_buf)
        effective_lang = detect_language(buf_text) if in_parens else lang

        # Handle Nepali inline-English parenthetical skip option
        if in_parens and lang == "ne" and effective_lang == "en" and inline_english_mode == "skip":
            word_buf = []
            return

        target = chunk_size_en if effective_lang == "en" else chunk_size_ne
        max_ch = 38 if effective_lang == "en" else 30
        out.extend(
            split_clause_into_chunks(
                word_buf,
                lang=effective_lang,
                target_words=target,
                max_chars=max_ch,
                inline_english_mode=inline_english_mode,
                is_parenthetical=in_parens,
            )
        )
        word_buf = []

    tokens = TOKEN_RE.findall(sentence)
    for punct, word in tokens:
        if word:
            # Keep decimal / acronym dots attached when tokenizer saw bare word
            word_buf.append(word)
        elif punct:
            # Special case: check if '.' is inside an abbreviation like e.g. or decimal 3.5
            # Wait: regex splits on '.', so let's re-stitch decimal numbers like 3 . 5 -> 3.5
            flush_words()
            if punct == "(":
                in_parens = True
                out.append(ChunkSegment(kind="punct", text=punct, lang=lang))
            elif punct == ")":
                # If we skipped an inline-English parenthetical, also remove the empty '(' just before it
                if (
                    lang == "ne"
                    and inline_english_mode == "skip"
                    and out
                    and out[-1].kind == "punct"
                    and out[-1].text == "("
                ):
                    out.pop()
                else:
                    out.append(ChunkSegment(kind="punct", text=punct, lang=lang))
                in_parens = False
            else:
                out.append(ChunkSegment(kind="punct", text=punct, lang=lang))

    flush_words()

    # Post-pass: merge accidental splits of decimal numbers (e.g. "3", ".", "5" -> "3.5")
    # and abbreviations like "No", "." -> "No."
    cleaned_out = _repair_inline_dots(out)
    return cleaned_out


def _repair_inline_dots(segments: list[ChunkSegment]) -> list[ChunkSegment]:
    """Re-merge decimals (3.5) and common abbreviations (e.g., No., Dr.) split on '.'."""
    if len(segments) < 2:
        return segments

    result: list[ChunkSegment] = []
    i = 0
    n = len(segments)
    abbrevs = {"no", "dr", "mr", "mrs", "ms", "prof", "rs", "fig", "sec", "vs", "etc", "e", "i"}

    while i < n:
        cur = segments[i]
        # Pattern: [words ending in digit] + [punct '.'] + [words starting with digit] -> decimal
        if (
            cur.kind == "words"
            and i + 2 < n
            and segments[i + 1].kind == "punct"
            and segments[i + 1].text == "."
            and segments[i + 2].kind == "words"
            and cur.text[-1].isdigit()
            and segments[i + 2].text[0].isdigit()
        ):
            merged_text = f"{cur.text}.{segments[i + 2].text}"
            result.append(
                ChunkSegment(
                    kind="words",
                    text=merged_text,
                    lang=cur.lang,
                    spans=split_bilingual_spans(merged_text, cur.lang),
                    word_count=len(merged_text.split()),
                    is_parenthetical=cur.is_parenthetical,
                )
            )
            i += 3
            continue

        # Pattern: [words ending in short abbrev like 'No'] + [punct '.'] + [more words]
        if (
            cur.kind == "words"
            and i + 1 < n
            and segments[i + 1].kind == "punct"
            and segments[i + 1].text == "."
            and cur.text.split()[-1].lower() in abbrevs
            and i + 2 < n
        ):
            cur_copy = ChunkSegment(
                kind="words",
                text=cur.text + ".",
                lang=cur.lang,
                spans=split_bilingual_spans(cur.text + ".", cur.lang),
                word_count=cur.word_count,
                is_parenthetical=cur.is_parenthetical,
            )
            result.append(cur_copy)
            i += 2
            continue

        result.append(cur)
        i += 1

    return result
