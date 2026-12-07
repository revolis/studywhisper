"""Bilingual (English + Nepali) Q&A document structure parser."""

from __future__ import annotations

import re
from typing import Optional

from .cleaner import (
    clean_raw_text,
    detect_language,
    extract_marks,
    to_ascii_digits,
)
from .models import (
    BulletType,
    DocumentBlock,
    Language,
    ParsedDocument,
    ParseOptions,
)

# ── Pattern matchers for exam Q&A structure ──────────────────────────────────

# Answer header patterns (check BEFORE question patterns because "Q No.1 : Ans." contains Q!)
ANSWER_HEADER_RE = re.compile(
    r"^(?:"
    r"(?:(?:Q\.?|Question)(?:\s*No\.?)?\s*(?P<en_q>[0-9०-९]+[a-zA-Z]?)\s*[:.)\-ः]?\s*)?"
    r"(?:Ans(?:wer)?)(?:\s+(?P<en_a>[0-9०-९]+[a-zA-Z]?)\s*[:\-]\s*|\.(?:\s*[:\-]?\s*|\s*$)|\s*[:\-]\s*|\s*$)"
    r"|(?:(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?P<ne_q>[०-९0-9]+[a-zA-Z]?)\s*(?:को)?\s*)?"
    r"उत्तर(?:\s+(?P<ne_a>[०-९0-9]+[a-zA-Z]?)\s*[:\-ः]\s*|\s*[:.\-।ः]\s*|\s*$)"
    r")(?P<trailing>.*)$",
    re.IGNORECASE,
)

# Question header patterns:
# English: "Q1.", "Q1:", "Q.1", "Q 13:", "Q No. 13:", "Q.No.13.", "Question 13:", "Question No. 13:"
# Nepali:  "प्रश्न १:", "प्रश्न १३.", "प्र.नं. १३:", "प्र. नं. १३.", "प्र. १:"
QUESTION_HEADER_RE = re.compile(
    r"^(?:"
    r"(?:Q\.?|Question)(?:\s*No\.?)?\s*(?P<en_num>[0-9०-९]+[a-zA-Z]?)\s*(?:[:)\-ः]\s*|\.(?:\s+|(?=[^\d\s]))|\s+)"
    r"|(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?P<ne_num>[०-९0-9]+[a-zA-Z]?)\s*(?:[:.)\-।ः]\s*|\s+)"
    r")(?P<q_body>.+)$",
    re.IGNORECASE,
)

# Standalone question header line when the question text begins on the following line (e.g. "Q13:\nWhat is...?")
QUESTION_HEADER_ONLY_RE = re.compile(
    r"^(?:"
    r"(?:Q\.?|Question)(?:\s*No\.?)?\s*(?P<en_num>[0-9०-९]+[a-zA-Z]?)\s*[:.)\-ः]?"
    r"|(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?P<ne_num>[०-९0-9]+[a-zA-Z]?)\s*[:.)\-।ः]?"
    r")$",
    re.IGNORECASE,
)

# Numbered section heading: "1. Meaning of MIS [3 Marks]" or "१. व्यक्तिगत बिक्री..."
NUMBERED_ITEM_RE = re.compile(r"^([0-9]+|[०-९]+)\s*[.)]\s+(.+)$")

# Lettered/roman/Nepali/dash bullet markers
LETTER_BULLET_RE = re.compile(r"^(?:\(([a-zA-Z])\)|([a-zA-Z])[.)])\s+(.+)$")
ROMAN_BULLET_RE = re.compile(r"^(?:\(([ivxlcdm]+)\)|([ivxlcdm]+)[.)])\s+(.+)$", re.IGNORECASE)
NEPALI_LETTER_RE = re.compile(r"^(?:\(([क-ह])\)|([क-ह])[.)])\s+(.+)$")
DASH_BULLET_RE = re.compile(r"^(?:[-•*▪▸➤])\s+(.+)$")

# Lead-in intro indicators (lines introducing a list)
LEADIN_HINTS_RE = re.compile(
    r"(?:"
    r"\b(?:following|consist(?:s)? of|includes?|as follows|below|listed below)\b"
    r"|\b(?:points?|roles?|types?|features?|components?|factors?|steps?|causes?|effects?|reasons?)\s+(?:are|include)\b"
    r"|निम्न(?:लिखित)?\s*(?:छन्|अनुसार|बमोजिम|बुँदा|प्रकार|रूपमा)?"
    r"|तपसिल\s*(?:अनुसार|बमोजिम)?"
    r"|स्पष्ट\s+पार्न\s+सकिन्छ"
    r"|उल्लेख\s+गर्न\s+सकिन्छ"
    r"|देहाय\s*(?:बमोजिम|अनुसार)"
    r")",
    re.IGNORECASE,
)

# Abbreviations that should NOT end an English sentence
EN_ABBREV_RE = re.compile(
    r"\b(?:e\.g|i\.e|vs|etc|Dr|Mr|Mrs|Ms|Prof|No|Fig|Sec|Rs|St|Jr|Sr|Inc|Ltd|Co|U\.S|U\.K)\.$",
    re.IGNORECASE,
)


def split_sentences(text: str, lang: Language) -> list[str]:
    """Split a paragraph or block body into clean sentences (English & Nepali)."""
    text = text.strip()
    if not text:
        return []

    sentences: list[str] = []
    buf: list[str] = []
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]
        buf.append(ch)

        # Devanagari danda (।) or double danda (॥)
        if ch in ("।", "॥", "?", "!"):
            # Consume any immediately following closing quotes/brackets
            while i + 1 < n and text[i + 1] in ('"', "'", ")", "]"):
                i += 1
                buf.append(text[i])
            candidate = "".join(buf).strip()
            if candidate:
                sentences.append(candidate)
            buf = []
        elif ch == ".":
            # Check if it's a decimal number (3.5), ellipsis, or abbreviation (No. / e.g.)
            prev_char = text[i - 1] if i > 0 else ""
            next_char = text[i + 1] if i + 1 < n else ""
            current_so_far = "".join(buf)

            is_decimal = prev_char.isdigit() and next_char.isdigit()
            is_abbrev = bool(EN_ABBREV_RE.search(current_so_far))
            is_single_initial = bool(re.search(r"\b[A-Z]\.$", current_so_far))
            followed_by_boundary = (next_char == "") or next_char.isspace() or next_char in ('"', "'", ")", "]")

            if followed_by_boundary and not is_decimal and not is_abbrev and not is_single_initial:
                while i + 1 < n and text[i + 1] in ('"', "'", ")", "]"):
                    i += 1
                    buf.append(text[i])
                candidate = "".join(buf).strip()
                if candidate:
                    sentences.append(candidate)
                buf = []
        i += 1

    remainder = "".join(buf).strip()
    if remainder:
        sentences.append(remainder)

    return sentences


def _split_label_colon(line: str) -> Optional[tuple[str, str]]:
    """Detect AI-style subpoint 'Short Title: Body explanation...'.

    Returns (title, body) if the line starts with a concise heading/label before ':',
    otherwise None.
    """
    if ":" not in line:
        return None
    colon_idx = line.find(":")
    title = line[:colon_idx].strip()
    body = line[colon_idx + 1 :].strip()

    if not title or not body:
        return None

    # Ignore URLs like http:// or time 10:30
    if body.startswith("//") or (title[-1].isdigit() and body[0].isdigit()):
        return None

    # A subpoint title should NOT contain sentence-ending punctuation
    if any(p in title for p in (".", "।", "?", "!")):
        return None

    # Word count check (ignore parenthetical gloss when counting words)
    title_no_paren = re.sub(r"\([^)]*\)", "", title).strip()
    words = title_no_paren.split()
    total_words = title.split()
    if not (1 <= len(words) <= 9 and len(total_words) <= 14):
        return None

    # Exclude lead-in clauses like "Its key roles include: ..." if body isn't a standalone explanation
    if LEADIN_HINTS_RE.search(title):
        return None

    return title, body


def _is_standalone_heading_line(line: str, has_marks: bool, next_line: Optional[str]) -> bool:
    """Heuristically identify unnumbered headings like 'व्यक्तिगत बिक्रीको अर्थ [४ अङ्क]'."""
    if has_marks:
        return True
    # Short line with no sentence-ending punctuation (and not a colon lead-in)
    if line.endswith((".", "।", "?", "!", ",", ";", ":")):
        return False
    if not next_line:
        return False
    # If the very next line begins a new question, this line is the end of the previous answer, not a heading
    if QUESTION_HEADER_RE.match(next_line) or QUESTION_HEADER_ONLY_RE.match(next_line):
        return False
    words = re.sub(r"\([^)]*\)", "", line).split()
    if 1 <= len(words) <= 10:
        return True
    return False


def _is_standalone_subpoint_title_colon(line: str, next_line: Optional[str]) -> bool:
    """Detect standalone subheading ending with ':' followed by its paragraph on the next line.

    Example from user's Nepali Q&A:
        'ग्राहक सम्बन्ध विकास (Developing customer relationship):'
        'कुनै पनि कम्पनीले आफ्नो मुनाफालाई...'
    """
    if not line.endswith(":"):
        return False
    if not next_line:
        return False
    stem = line[:-1].strip()
    if not stem:
        return False
    if any(p in stem for p in (".", "।", "?", "!")):
        return False
    if LEADIN_HINTS_RE.search(stem):
        return False
    stem_no_paren = re.sub(r"\([^)]*\)", "", stem).strip()
    words = stem_no_paren.split()
    return 1 <= len(words) <= 9


def parse_document(raw_text: str, options: Optional[ParseOptions] = None) -> ParsedDocument:
    """Clean and parse raw pasted Q&A text into structured DocumentBlocks."""
    opts = options or ParseOptions()
    cleaned, citations_removed = clean_raw_text(raw_text, strip_citations=opts.strip_citations)

    raw_lines = [ln.strip() for ln in cleaned.split("\n") if ln.strip()]
    blocks: list[DocumentBlock] = []
    block_counter = 0

    def next_id() -> str:
        nonlocal block_counter
        block_counter += 1
        return f"blk_{block_counter:03d}"

    i = 0
    total = len(raw_lines)

    while i < total:
        line = raw_lines[i]
        next_line = raw_lines[i + 1] if i + 1 < total else None
        lang = detect_language(line, opts.language_override)

        # 1. Check ANSWER HEADER first (catches "Q No.1 : Ans." and "प्रश्न १ उत्तर:")
        m_ans = ANSWER_HEADER_RE.match(line)
        if m_ans:
            num = m_ans.group("en_q") or m_ans.group("en_a") or m_ans.group("ne_q") or m_ans.group("ne_a")
            trailing = (m_ans.group("trailing") or "").strip()
            ans_lang = detect_language(trailing, opts.language_override) if trailing else lang
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="answer_header",
                    language=ans_lang,
                    raw_text=line,
                    clean_text=line,
                    number_label=num,
                    body=trailing or None,
                    sentences=split_sentences(trailing, ans_lang) if trailing else [],
                )
            )
            i += 1
            continue

        # 2. Check QUESTION HEADER ("Q No.1: ...", "प्रश्न १: ...", "प्र.नं. १३: ...")
        m_q = QUESTION_HEADER_RE.match(line)
        if m_q:
            num = m_q.group("en_num") or m_q.group("ne_num")
            q_body_raw = m_q.group("q_body").strip()
            q_body, marks = extract_marks(q_body_raw, allow_bare_formula=True)
            q_lang = detect_language(q_body, opts.language_override) if q_body else lang
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="question",
                    language=q_lang,
                    raw_text=line,
                    clean_text=q_body,
                    number_label=num,
                    body=q_body,
                    marks=marks,
                    sentences=split_sentences(q_body, q_lang),
                )
            )
            i += 1
            continue

        # 2b. Standalone QUESTION HEADER on its own line ("Q13:" followed by question text on next line)
        m_q_only = QUESTION_HEADER_ONLY_RE.match(line)
        if m_q_only:
            num = m_q_only.group("en_num") or m_q_only.group("ne_num")
            next_is_boundary = bool(
                not next_line
                or ANSWER_HEADER_RE.match(next_line)
                or QUESTION_HEADER_RE.match(next_line)
                or QUESTION_HEADER_ONLY_RE.match(next_line)
            )
            if next_line and not next_is_boundary:
                q_body, marks = extract_marks(next_line.strip(), allow_bare_formula=True)
                q_lang = detect_language(q_body, opts.language_override) if q_body else lang
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="question",
                        language=q_lang,
                        raw_text=f"{line}\n{next_line}",
                        clean_text=q_body,
                        number_label=num,
                        body=q_body,
                        marks=marks,
                        sentences=split_sentences(q_body, q_lang),
                    )
                )
                i += 2
                continue
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="question",
                    language=lang,
                    raw_text=line,
                    clean_text="",
                    number_label=num,
                    body="",
                    marks=None,
                    sentences=[],
                )
            )
            i += 1
            continue

        # 3. Extract optional trailing marks (e.g. "[3 Marks]", "[४ अङ्क]")
        line_no_marks, marks = extract_marks(line, allow_bare_formula=False)

        # 4. Check NUMBERED SECTION HEADING or NUMBERED POINT ("1. Meaning of MIS [3 Marks]")
        m_num = NUMBERED_ITEM_RE.match(line_no_marks)
        if m_num:
            num_label = m_num.group(1)
            rest = m_num.group(2).strip()
            is_nep_num = bool(re.match(r"^[०-९]+$", num_label))
            btype: BulletType = "nepali_number" if is_nep_num else "number"

            # Check if it's a section heading (has marks OR short title with no sentence punctuation)
            label_split = _split_label_colon(rest)
            if marks or (
                not label_split
                and not rest.endswith((".", "।", "?", "!", ":"))
                and len(re.sub(r"\([^)]*\)", "", rest).split()) <= 14
            ):
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=lang,
                        raw_text=line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=rest,
                        marks=marks,
                    )
                )
            elif label_split:
                title, body = label_split
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=title,
                        body=body,
                        marks=marks,
                        sentences=split_sentences(body, lang),
                    )
                )
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        body=rest,
                        marks=marks,
                        sentences=split_sentences(rest, lang),
                    )
                )
            i += 1
            continue

        # 5. Check EXPLICIT BULLETS: Dash (- / •), Roman (i.), Letter (a.), Nepali (क.)
        bullet_match: Optional[tuple[BulletType, Optional[str], str]] = None
        m_dash = DASH_BULLET_RE.match(line_no_marks)
        if m_dash:
            bullet_match = ("dash", "-", m_dash.group(1).strip())
        else:
            m_nep = NEPALI_LETTER_RE.match(line_no_marks)
            if m_nep:
                bullet_match = ("nepali_letter", m_nep.group(1) or m_nep.group(2), m_nep.group(3).strip())
            else:
                # Check roman before single letter ONLY when clearly roman (ii, iii, iv, vi) or 'i)'
                m_rom = ROMAN_BULLET_RE.match(line_no_marks)
                if m_rom and len((m_rom.group(1) or m_rom.group(2) or "")) >= 2:
                    bullet_match = ("roman", m_rom.group(1) or m_rom.group(2), m_rom.group(3).strip())
                else:
                    m_let = LETTER_BULLET_RE.match(line_no_marks)
                    if m_let:
                        bullet_match = ("letter", m_let.group(1) or m_let.group(2), m_let.group(3).strip())

        if bullet_match:
            btype, num_label, rest = bullet_match
            label_split = _split_label_colon(rest)
            if label_split:
                title, body = label_split
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=title,
                        body=body,
                        marks=marks,
                        sentences=split_sentences(body, lang),
                    )
                )
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        body=rest,
                        marks=marks,
                        sentences=split_sentences(rest, lang),
                    )
                )
            i += 1
            continue

        # 6. Standalone Subpoint Heading ending in ':' followed by its paragraph on the next line
        #    e.g., "ग्राहक सम्बन्ध विकास (Developing customer relationship):" + next line body
        if _is_standalone_subpoint_title_colon(line_no_marks, next_line):
            title = line_no_marks[:-1].strip()
            # Check if next line is an actual body paragraph (not another header/question/subpoint!)
            next_no_marks = extract_marks(next_line, allow_bare_formula=False)[0] if next_line else ""
            next_is_header_or_point = bool(
                next_line
                and (
                    ANSWER_HEADER_RE.match(next_line)
                    or QUESTION_HEADER_RE.match(next_line)
                    or QUESTION_HEADER_ONLY_RE.match(next_line)
                    or NUMBERED_ITEM_RE.match(next_no_marks)
                    or DASH_BULLET_RE.match(next_no_marks)
                    or LETTER_BULLET_RE.match(next_no_marks)
                    or NEPALI_LETTER_RE.match(next_no_marks)
                    or _split_label_colon(next_no_marks) is not None
                )
            )
            if next_line and not next_is_header_or_point and not _is_standalone_subpoint_title_colon(next_line, raw_lines[i + 2] if i + 2 < total else None):
                body_clean, next_marks = extract_marks(next_line, allow_bare_formula=False)
                body_lang = detect_language(body_clean, opts.language_override)
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=body_lang,
                        raw_text=f"{line}\n{next_line}",
                        clean_text=f"{title}: {body_clean}",
                        title=title,
                        title_on_own_line=True,
                        body=body_clean,
                        marks=marks or next_marks,
                        sentences=split_sentences(body_clean, body_lang),
                    )
                )
                i += 2
                continue
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=lang,
                        raw_text=line,
                        clean_text=title,
                        title=title,
                        marks=marks,
                    )
                )
                i += 1
                continue

        # 7. Standalone unnumbered section heading (e.g., "व्यक्तिगत बिक्रीको अर्थ (...) [४ अङ्क]")
        if _is_standalone_heading_line(line_no_marks, has_marks=bool(marks), next_line=next_line):
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="section_heading",
                    language=lang,
                    raw_text=line,
                    clean_text=line_no_marks,
                    title=line_no_marks,
                    marks=marks,
                )
            )
            i += 1
            continue

        # 8. Lead-in intro line ending with ':' (e.g., "यसका मुख्य पक्षहरू निम्न छन्:")
        if line_no_marks.endswith(":") and not _split_label_colon(line_no_marks):
            sents = split_sentences(line_no_marks, lang)
            if len(sents) == 1:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="leadin_intro",
                        language=lang,
                        raw_text=line,
                        clean_text=line_no_marks,
                        body=line_no_marks,
                        marks=marks,
                        sentences=sents,
                    )
                )
                i += 1
                continue

        # 9. Implicit AI-copied subpoint ("Label: Body explanation...")
        label_split = _split_label_colon(line_no_marks)
        if label_split:
            title, body = label_split
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="subpoint",
                    language=lang,
                    raw_text=line,
                    clean_text=line_no_marks,
                    title=title,
                    body=body,
                    marks=marks,
                    sentences=split_sentences(body, lang),
                )
            )
            i += 1
            continue

        # 10. Regular paragraph
        blocks.append(
            DocumentBlock(
                id=next_id(),
                type="paragraph",
                language=lang,
                raw_text=line,
                clean_text=line_no_marks,
                body=line_no_marks,
                marks=marks,
                sentences=split_sentences(line_no_marks, lang),
            )
        )
        i += 1

    # Summarize detected languages
    langs_seen: list[Language] = []
    ne_weight = 0
    en_weight = 0
    for b in blocks:
        if b.language not in langs_seen:
            langs_seen.append(b.language)
        w = len(b.clean_text)
        if b.language == "ne":
            ne_weight += w
        else:
            en_weight += w

    primary: Language = "ne" if ne_weight > en_weight else "en"
    if not langs_seen:
        langs_seen = [primary]

    return ParsedDocument(
        primary_language=primary,
        languages_detected=langs_seen,
        citations_removed=citations_removed,
        blocks=blocks,
    )
