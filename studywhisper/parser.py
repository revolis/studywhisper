"""Bilingual (English + Nepali) Q&A and Markdown (.md) document structure parser."""

from __future__ import annotations

import re
from typing import Optional

from .cleaner import (
    clean_raw_text_preserving_markdown,
    detect_language,
    extract_emphasized_terms,
    extract_marks,
    strip_inline_markdown,
)
from .models import (
    BulletType,
    DocumentBlock,
    Language,
    ParsedDocument,
    ParseOptions,
)

# ── Pattern matchers for exam Q&A + Markdown structure ───────────────────────

# Markdown block-level matchers (inspected BEFORE stripping inline decorators)
MD_FENCE_RE = re.compile(r"^(?P<fence>`{3,}|~{3,})(?P<info>.*)$")
MD_DIVIDER_RE = re.compile(
    r"^(?:[-]{3,}|[*]{3,}|[_]{3,}|(?:-\s+){2,}-|(?:\*\s+){2,}\*|(?:_\s+){2,}_)$"
)
MD_HEADING_RE = re.compile(r"^(?P<hashes>#{1,6})\s+(?P<body>.+?)\s*#*$")
MD_BLOCKQUOTE_RE = re.compile(r"^>+\s*(?P<body>.*)$")
MD_TASK_LIST_RE = re.compile(r"^(?:[-*•])\s*\[[ xX✓✔]?\]\s+(?P<body>.+)$")
MD_TABLE_SEP_RE = re.compile(r"^\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)+\s*\|?$")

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
# English: "Q1.", "Q1:", "Q.1", "Q 13:", "Q No. 13:", "Q.No.13.", "Question 13:", "Q.No. 3(a)", "Question 4(i):"
# Nepali:  "प्रश्न १:", "प्रश्न १३.", "प्र.नं. १३:", "प्रश्न ३(क):", "प्र.नं. ५(ख)"
QUESTION_HEADER_RE = re.compile(
    r"^(?:"
    r"(?:Q\.?|Question)(?:\s*No\.?)?\s*(?P<en_num>[0-9०-९]+(?:\s*\((?:[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?)\s*(?:[:)\-ः]\s*|\.(?:\s+|(?=[^\d\s]))|\s+)"
    r"|(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?P<ne_num>[०-९0-9]+(?:\s*\((?:[क-ह]|[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?)\s*(?:[:)\-।ः]\s*|\.(?:\s+|(?=[^\d\s]))|\s+)"
    r")(?P<q_body>.+)$",
    re.IGNORECASE,
)

# Standalone question header line when the question text begins on the following line (e.g. "Q13:\nWhat is...?")
QUESTION_HEADER_ONLY_RE = re.compile(
    r"^(?:"
    r"(?:Q\.?|Question)(?:\s*No\.?)?\s*(?P<en_num>[0-9०-९]+(?:\s*\((?:[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?)\s*[:.)\-ः]?"
    r"|(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?P<ne_num>[०-९0-9]+(?:\s*\((?:[क-ह]|[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?)\s*[:.)\-।ः]?"
    r")$",
    re.IGNORECASE,
)

# Inline marks tag anywhere inside a line: "(2 Marks)", "(10 Marks)", "(5+10 Marks)", "[4 Marks]", "[४ अङ्क]", "(४+६=१०)"
INLINE_MARKS_RE = re.compile(
    r"[\[\(]\s*("
    r"[0-9०-९]+(?:\s*[+\-×x*]\s*[0-9०-९]+)*(?:\s*=\s*[0-9०-९]+)?\s*(?:marks?|अङ्क|अंक)"
    r"|[0-9०-९]+(?:\s*\+\s*[0-9०-९]+)+\s*=\s*[0-9०-९]+"
    r")\s*[\]\)]",
    re.IGNORECASE,
)

# Inline answer starter on the same line after a question: "What is X? Ans: ..." or "... उत्तर: ..."
INLINE_ANS_SPLIT_RE = re.compile(
    r"\s+(?=(?:Ans(?:wer)?\s*[:.\-]|उत्तर\s*[:.\-।ः]))",
    re.IGNORECASE,
)

# Exam prompt verbs that start a real question (either standalone or after '?' in multi-part prompts)
EXAM_PROMPT_START_RE = re.compile(
    r"^(?:Explain|Describe|Discuss|Differentiate|Distinguish|List|State|Give|Write|Point\s+out|"
    r"Enumerate|Highlight|Compare|Contrast|Evaluate|Analyze|Analyse|Define|Illustrate|Outline|"
    r"Elaborate|Clarify|Examine|Critically|Briefly|How|Why|What|Which|When|Where|Who|Show|"
    r"Calculate|Compute|Find|Solve|Prepare|Suggest|Justify|Comment|Interpret|Summarize|Narrate|"
    r"Trace|Review|Assess|Prove|Draw|Draft|Short\s+notes?\b|Notes?\s+on\b|"
    r"व्याख्या|चर्चा|लेख्नुहोस्|स्पष्ट|वर्णन|उल्लेख|छलफल|तुलना|भिन्नता|परिभाषा|अन्तर|के\s+हो|किन|कसरी|कस्तो|कुन)\b",
    re.IGNORECASE,
)

# Nepali exam prompt imperative endings inside a question sentence (SOV word order)
NEPALI_PROMPT_END_RE = re.compile(
    r"(?:गर्नुहोस्|लेख्नुहोस्|बताउनुहोस्|पार्नुहोस्|दिनुहोस्|गर्नुहोला|भन्नुहोस्|देखाउनुहोस्|छुट्याउनुहोस्|जनाउनुहोस्|बुझिन्छ)"
)

# Strong declarative answer phrasing indicating an answer-only entry (no question prompt)
_ANSWER_DECLARATIVE_EN_RE = re.compile(
    r"\b(?:refers\s+to|is\s+(?:a|an|the|defined\s+as|one\s+of|known\s+as|concerned\s+with|used\s+to|composed\s+of|any|all)|"
    r"are\s+(?:the|those|activities|factors|forces|elements|tools|methods|individuals|groups)|"
    r"consists?\s+of|means\s+(?:the|a|an|that)|involves\s+|includes\s+|represents\s+|focuses\s+on|"
    r"deals\s+with|plays\s+a|helps\s+|can\s+be\s+defined|comprises|encompasses|denotes|signifies|"
    r"implies|provides\s+|creates\s+|delivers\s+|enables\s+)\b",
    re.IGNORECASE,
)
_ANSWER_DECLARATIVE_NE_RE = re.compile(
    r"(?:भन्नाले|बुझाउँछ|गर्दछ|गर्छ|गर्छन्|हुन्छ|हुन्|रहेको\s+छ|मानिन्छ|भनिन्छ|पाइन्छ|पर्दछ|सकिन्छ|हो।|छन्।)"
)


def _is_answer_only_body(body: str) -> bool:
    """Return True when text immediately following `Q.No. N.` is a declarative answer rather than a question prompt."""
    clean = (body or "").strip()
    if not clean:
        return False
    if ANSWER_HEADER_RE.match(clean):
        return True
    if "?" in clean:
        return False
    if EXAM_PROMPT_START_RE.match(clean):
        return False
    if NEPALI_PROMPT_END_RE.search(clean):
        return False

    body_no_marks, marks = extract_marks(clean, allow_bare_formula=True)
    words = body_no_marks.split()
    has_decl = bool(_ANSWER_DECLARATIVE_EN_RE.search(body_no_marks) or _ANSWER_DECLARATIVE_NE_RE.search(body_no_marks))

    # Short prompt with marks like "Meaning of MIS [3 Marks]" is a heading/question, not an answer paragraph
    if marks and len(words) <= 14 and not has_decl:
        return False

    if has_decl:
        return True

    lang_guess = detect_language(body_no_marks)
    sents = split_sentences(body_no_marks, lang_guess)
    if len(sents) >= 2 and len(body_no_marks) >= 55:
        return True
    if len(words) >= 12 and body_no_marks.endswith((".", "।", "॥")):
        return True
    return False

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


def _is_table_row_line(line: str) -> bool:
    """Return True if line looks like a Markdown pipe-delimited table row with >= 2 columns."""
    if "|" not in line:
        return False
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    parts = re.split(r"(?<!\\)\|", stripped)
    return len(parts) >= 2


def _parse_table_cells(line: str) -> list[str]:
    """Parse a Markdown table row into clean cell strings with zero literal pipe/markdown symbols."""
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    raw_cells = re.split(r"(?<!\\)\|", stripped)
    return [strip_inline_markdown(c.replace(r"\|", " ").strip()) for c in raw_cells]


def _is_markdown_block_boundary(raw_line: Optional[str]) -> bool:
    """Return True when a raw line begins a distinct Markdown block (fence, divider, heading, quote, task, table)."""
    if not raw_line:
        return False
    return bool(
        MD_FENCE_RE.match(raw_line)
        or MD_DIVIDER_RE.match(raw_line)
        or MD_HEADING_RE.match(raw_line)
        or MD_BLOCKQUOTE_RE.match(raw_line)
        or MD_TASK_LIST_RE.match(raw_line)
        or _is_table_row_line(raw_line)
    )


def _next_non_empty(lines: list[str], after_idx: int) -> tuple[Optional[int], Optional[str]]:
    """Return (index, line) of the next non-empty line after `after_idx`."""
    j = after_idx + 1
    n = len(lines)
    while j < n:
        if lines[j]:
            return j, lines[j]
        j += 1
    return None, None


def _extract_body_emphasis(raw_segment: str, has_colon_title: bool = False) -> list[str]:
    """Extract emphasized key terms, skipping the label prefix on 'Title: Body' subpoints."""
    target = raw_segment
    if has_colon_title and ":" in raw_segment:
        target = raw_segment.split(":", 1)[1]
    return extract_emphasized_terms(target)


def _sanitize_code_line(raw_line: str, lang: Language) -> str:
    """Clean a code/formula block line so raw Markdown/code punctuation isn't spoken literally."""
    s = raw_line.strip()
    s = re.sub(r"^\s*#+\s*", "", s)
    s = s.replace("`", "").replace("|", " ").replace(">", " ")
    mult_word = " गुणा " if lang == "ne" else " times "
    s = re.sub(r"(?<=\S)\s*\*\s*(?=\S)", mult_word, s)
    s = s.replace("*", "")
    s = re.sub(r"[ ]{2,}", " ", s).strip()
    return s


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


def _is_standalone_heading_line(
    line: str,
    has_marks: bool,
    next_line_clean: Optional[str],
    next_line_raw: Optional[str] = None,
) -> bool:
    """Heuristically identify unnumbered headings like 'व्यक्तिगत बिक्रीको अर्थ [४ अङ्क]'."""
    if has_marks:
        return True
    # Short line with no sentence-ending punctuation (and not a colon lead-in)
    if line.endswith((".", "।", "?", "!", ",", ";", ":")):
        return False
    if not next_line_clean:
        return False
    # If the very next line begins a new question, divider, or ATX heading, this line is not a heading
    if next_line_raw and (MD_DIVIDER_RE.match(next_line_raw) or MD_HEADING_RE.match(next_line_raw)):
        return False
    if QUESTION_HEADER_RE.match(next_line_clean) or QUESTION_HEADER_ONLY_RE.match(next_line_clean):
        return False
    words = re.sub(r"\([^)]*\)", "", line).split()
    if 1 <= len(words) <= 10:
        return True
    return False


def _is_standalone_subpoint_title_colon(line: str, next_line_clean: Optional[str]) -> bool:
    """Detect standalone subheading ending with ':' followed by its paragraph on the next line.

    Example from user's Nepali Q&A:
        'ग्राहक सम्बन्ध विकास (Developing customer relationship):'
        'कुनै पनि कम्पनीले आफ्नो मुनाफालाई...'
    """
    if not line.endswith(":"):
        return False
    if not next_line_clean:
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


def _split_glued_question_body(
    q_body_raw: str,
    lang_local: Language,
) -> tuple[str, Optional[str], Optional[str]]:
    """Split a question line whose answer or sub-part is glued onto the same line.

    Returns (question_body, marks, trailing_after_or_None).
    """
    text = q_body_raw.strip()

    # Rule 1: Inline marks tag followed by glued answer/sub-part body
    # e.g. "What is customer value? (2 Marks) Customer value refers to..."
    # e.g. "(2 Marks) Customer value refers to..." (answer-only with marks!)
    m_im = INLINE_MARKS_RE.search(text)
    if m_im:
        before = text[: m_im.start()].strip()
        marks_str = m_im.group(1).strip()
        raw_after = text[m_im.end() :].strip()
        after = re.sub(r"^[:\-–—]\s*", "", raw_after).strip()
        # Guard against multi-part question continuations like "Define X (5 Marks) and explain Y (10 Marks)"
        is_q_continuation = bool(
            re.match(r"^(?:and|or)\s+", after, re.IGNORECASE) and INLINE_MARKS_RE.search(after)
        )
        if len(after) >= 8 and not is_q_continuation:
            return before, marks_str, after

    # Rule 2: Inline answer starter on same line ("What is X? Ans: ..." or "... उत्तर: ...")
    m_ans_inline = INLINE_ANS_SPLIT_RE.search(text)
    if m_ans_inline:
        before_raw = text[: m_ans_inline.start()].strip()
        after = text[m_ans_inline.end() :].strip()
        if before_raw and after:
            q_body, marks = extract_marks(before_raw, allow_bare_formula=True)
            return q_body, marks, after

    # Rule 3: '?' followed by a glued answer paragraph (ONLY when no trailing marks & not a 2nd exam prompt)
    q_body, trailing_marks = extract_marks(text, allow_bare_formula=True)
    if trailing_marks is None:
        q_idx = text.find("?")
        if q_idx != -1:
            before = text[: q_idx + 1].strip()
            after = text[q_idx + 1 :].strip()
            if before and len(after) >= 25 and not EXAM_PROMPT_START_RE.match(after):
                after_lang = detect_language(after)
                first_sent = split_sentences(after, after_lang)[0] if after else ""
                if (
                    first_sent
                    and not first_sent.endswith("?")
                    and not NEPALI_PROMPT_END_RE.search(first_sent)
                ):
                    return before, None, after

    # Rule 4: Answer-only question entry ("Q.No. 1. Customer value refers to..." with NO question prompt)
    if _is_answer_only_body(text):
        return "", trailing_marks, q_body

    return q_body, trailing_marks, None


def _split_inline_marks_heading(rest: str) -> Optional[tuple[str, str, str]]:
    """Detect glued sub-part headings like 'Meaning of marketing (5 Marks) Marketing is...'."""
    m_im = INLINE_MARKS_RE.search(rest)
    if not m_im:
        return None
    before = rest[: m_im.start()].strip()
    marks_str = m_im.group(1).strip()
    after = re.sub(r"^[:\-–—]\s*", "", rest[m_im.end() :]).strip()
    if not before or len(after) < 6:
        return None
    before_words = re.sub(r"\([^)]*\)", "", before).split()
    if 1 <= len(before_words) <= 16 and not before.endswith((".", "।", "?", "!")):
        return before, marks_str, after
    return None


def parse_document(raw_text: str, options: Optional[ParseOptions] = None) -> ParsedDocument:
    """Clean and parse raw pasted Q&A or Markdown (.md) text into structured DocumentBlocks."""
    opts = options or ParseOptions()
    cleaned, citations_removed = clean_raw_text_preserving_markdown(
        raw_text,
        strip_citations=opts.strip_citations,
    )

    # Preserve empty line markers so contiguous blockquotes, tables, and fenced blocks delimit cleanly
    all_lines = [ln.strip() for ln in cleaned.split("\n")]
    blocks: list[DocumentBlock] = []
    block_counter = 0

    def next_id() -> str:
        nonlocal block_counter
        block_counter += 1
        return f"blk_{block_counter:03d}"

    def _emit_question_or_answer(
        clean_header: str,
        raw_src: str,
        curr_idx: int,
    ) -> Optional[int]:
        """Try parsing `clean_header` as answer_header, question, or standalone question header.

        Returns the next line index `i` if matched, else None.
        """
        nonlocal total
        lang_local = detect_language(clean_header, opts.language_override)

        # Answer header first ("Q No.1 : Ans.", "प्रश्न १ उत्तर:")
        m_ans = ANSWER_HEADER_RE.match(clean_header)
        if m_ans:
            num = m_ans.group("en_q") or m_ans.group("en_a") or m_ans.group("ne_q") or m_ans.group("ne_a")
            trailing = (m_ans.group("trailing") or "").strip()
            ans_lang = detect_language(trailing, opts.language_override) if trailing else lang_local
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="answer_header",
                    language=ans_lang,
                    raw_text=raw_src,
                    clean_text=clean_header,
                    number_label=num,
                    body=trailing or None,
                    sentences=split_sentences(trailing, ans_lang) if trailing else [],
                )
            )
            return curr_idx + 1

        # Question header ("Q1.", "Q No. 13:", "Q.No. 3(a)", "प्रश्न १:", "प्रश्न ३(क):")
        m_q = QUESTION_HEADER_RE.match(clean_header)
        if m_q:
            num = re.sub(r"\s+", "", (m_q.group("en_num") or m_q.group("ne_num") or ""))
            q_body_raw = m_q.group("q_body").strip()
            q_body, marks, glued_after = _split_glued_question_body(q_body_raw, lang_local)
            q_lang = detect_language(q_body or glued_after or clean_header, opts.language_override)
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="question",
                    language=q_lang,
                    raw_text=raw_src,
                    clean_text=q_body,
                    number_label=num,
                    body=q_body,
                    marks=marks,
                    sentences=split_sentences(q_body, q_lang) if q_body else [],
                )
            )
            if glued_after:
                all_lines.insert(curr_idx + 1, glued_after)
                total += 1
            return curr_idx + 1

        # Standalone question header on its own line ("Q13:\nWhat is...?" OR answer-only "## Q.No. 1.\n\nCustomer value refers to...")
        m_q_only = QUESTION_HEADER_ONLY_RE.match(clean_header)
        if m_q_only:
            num = re.sub(r"\s+", "", (m_q_only.group("en_num") or m_q_only.group("ne_num") or ""))
            nxt_idx, nxt_raw = _next_non_empty(all_lines, curr_idx)
            nxt_clean = strip_inline_markdown(nxt_raw) if nxt_raw else None
            next_is_boundary = bool(
                not nxt_raw
                or not nxt_clean
                or _is_markdown_block_boundary(nxt_raw)
                or ANSWER_HEADER_RE.match(nxt_clean)
                or QUESTION_HEADER_RE.match(nxt_clean)
                or QUESTION_HEADER_ONLY_RE.match(nxt_clean)
                or _is_answer_only_body(nxt_clean)
            )
            if nxt_idx is not None and nxt_clean and not next_is_boundary:
                q_body, marks, glued_after = _split_glued_question_body(nxt_clean.strip(), lang_local)
                q_lang = detect_language(q_body or glued_after or clean_header, opts.language_override)
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="question",
                        language=q_lang,
                        raw_text=f"{raw_src}\n{nxt_raw}",
                        clean_text=q_body,
                        number_label=num,
                        body=q_body,
                        marks=marks,
                        sentences=split_sentences(q_body, q_lang) if q_body else [],
                    )
                )
                if glued_after:
                    all_lines.insert(nxt_idx + 1, glued_after)
                    total += 1
                return nxt_idx + 1
            # Answer-only standalone question header: infer language from upcoming answer if present
            q_only_lang = (
                detect_language(nxt_clean, opts.language_override)
                if nxt_clean
                else lang_local
            )
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="question",
                    language=q_only_lang,
                    raw_text=raw_src,
                    clean_text="",
                    number_label=num,
                    body="",
                    marks=None,
                    sentences=[],
                )
            )
            return curr_idx + 1

        return None

    i = 0
    total = len(all_lines)

    while i < total:
        raw_line = all_lines[i]
        if not raw_line:
            i += 1
            continue

        # ── A. Fenced Code / Formula Block (``` ... ```) ─────────────────────
        m_fence = MD_FENCE_RE.match(raw_line)
        if m_fence:
            fence_char = m_fence.group("fence")[0]
            fence_len = len(m_fence.group("fence"))
            closing_re = re.compile(rf"^{re.escape(fence_char)}{{{fence_len},}}\s*$")
            raw_inner: list[str] = []
            j = i + 1
            while j < total:
                if closing_re.match(all_lines[j]):
                    j += 1
                    break
                if all_lines[j]:
                    raw_inner.append(all_lines[j])
                j += 1
            if raw_inner:
                joined_raw = "\n".join(raw_inner)
                code_lang = detect_language(joined_raw, opts.language_override)
                clean_code_lines = [
                    c for c in (_sanitize_code_line(ln, code_lang) for ln in raw_inner) if c
                ]
                if clean_code_lines:
                    code_clean = "\n".join(clean_code_lines)
                    blocks.append(
                        DocumentBlock(
                            id=next_id(),
                            type="code_block",
                            language=code_lang,
                            raw_text="\n".join(all_lines[i:j]),
                            clean_text=code_clean,
                            body=code_clean,
                            sentences=clean_code_lines,
                        )
                    )
            i = j
            continue

        # ── B. Horizontal Rule / Divider (---, ***, ___) ─────────────────────
        if MD_DIVIDER_RE.match(raw_line):
            div_lang: Language
            if opts.language_override in ("en", "ne"):
                div_lang = opts.language_override
            elif blocks:
                div_lang = blocks[-1].language
            else:
                _, upcoming = _next_non_empty(all_lines, i)
                div_lang = detect_language(upcoming, opts.language_override) if upcoming else "en"
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="divider",
                    language=div_lang,
                    raw_text=raw_line,
                    clean_text="",
                )
            )
            i += 1
            continue

        # ── C. Markdown Table (| Header A | Header B | + | --- | --- |) ──────
        if (
            _is_table_row_line(raw_line)
            and i + 1 < total
            and MD_TABLE_SEP_RE.match(all_lines[i + 1])
        ):
            headers = _parse_table_cells(raw_line)
            j = i + 2
            row_num = 0
            while j < total and all_lines[j] and _is_table_row_line(all_lines[j]):
                row_raw = all_lines[j]
                j += 1
                if MD_TABLE_SEP_RE.match(row_raw):
                    continue
                cells = _parse_table_cells(row_raw)
                if not any(cells):
                    continue
                row_num += 1
                row_lang = detect_language(" ".join(headers + cells), opts.language_override)
                end_punct = "।" if row_lang == "ne" else "."

                paired_parts: list[str] = []
                for col_idx, cell in enumerate(cells):
                    if not cell:
                        continue
                    hdr = headers[col_idx] if col_idx < len(headers) else ""
                    segment = f"{hdr}: {cell}" if hdr else cell
                    if not segment.endswith((".", "।", "॥", "?", "!")):
                        segment = f"{segment}{end_punct}"
                    paired_parts.append(segment)

                if paired_parts:
                    row_text = " ".join(paired_parts)
                    blocks.append(
                        DocumentBlock(
                            id=next_id(),
                            type="table_row",
                            language=row_lang,
                            raw_text=row_raw,
                            clean_text=row_text,
                            number_label=str(row_num),
                            body=row_text,
                            sentences=split_sentences(row_text, row_lang),
                        )
                    )
            i = j
            continue

        # ── D. Blockquote (> ...) ────────────────────────────────────────────
        m_bq = MD_BLOCKQUOTE_RE.match(raw_line)
        if m_bq:
            quote_raw_lines: list[str] = []
            j = i
            while j < total and all_lines[j]:
                mq = MD_BLOCKQUOTE_RE.match(all_lines[j])
                if not mq:
                    break
                inner_q = mq.group("body").strip()
                if inner_q:
                    quote_raw_lines.append(inner_q)
                j += 1
            if quote_raw_lines:
                raw_joined = " ".join(quote_raw_lines)
                emph_terms = extract_emphasized_terms(raw_joined)
                clean_quote = strip_inline_markdown(raw_joined)
                if clean_quote:
                    bq_lang = detect_language(clean_quote, opts.language_override)
                    blocks.append(
                        DocumentBlock(
                            id=next_id(),
                            type="blockquote",
                            language=bq_lang,
                            raw_text="\n".join(all_lines[i:j]),
                            clean_text=clean_quote,
                            body=clean_quote,
                            emphasized_terms=emph_terms,
                            sentences=split_sentences(clean_quote, bq_lang),
                        )
                    )
            i = j
            continue

        # ── E. Markdown ATX Heading (#, ##, ###, ####+) ──────────────────────
        m_md_h = MD_HEADING_RE.match(raw_line)
        if m_md_h:
            hash_count = len(m_md_h.group("hashes"))
            heading_level = 1 if hash_count == 1 else (2 if hash_count == 2 else 3)
            inner_clean = strip_inline_markdown(m_md_h.group("body").strip())

            # Preserve multi-question detection on Markdown headers (e.g., "## Q1: ..." / "### प्रश्न १: ...")
            next_i = _emit_question_or_answer(inner_clean, raw_line, i)
            if next_i is not None:
                i = next_i
                continue

            if inner_clean:
                h_no_marks, h_marks = extract_marks(inner_clean, allow_bare_formula=False)
                h_lang = detect_language(h_no_marks, opts.language_override)
                num_label: Optional[str] = None
                btype: BulletType = "none"
                title_text = h_no_marks
                m_hnum = NUMBERED_ITEM_RE.match(h_no_marks)
                if m_hnum:
                    num_label = m_hnum.group(1)
                    title_text = m_hnum.group(2).strip()
                    btype = "nepali_number" if re.match(r"^[०-९]+$", num_label) else "number"
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=h_lang,
                        raw_text=raw_line,
                        clean_text=title_text,
                        number_label=num_label,
                        bullet_type=btype,
                        title=title_text,
                        marks=h_marks,
                        heading_level=heading_level,
                    )
                )
            i += 1
            continue

        # ── F. Markdown Task List Item (- [ ] ... / - [x] ...) ───────────────
        m_task = MD_TASK_LIST_RE.match(raw_line)
        if m_task:
            task_body_raw = m_task.group("body").strip()
            task_clean = strip_inline_markdown(task_body_raw)
            task_no_marks, task_marks = extract_marks(task_clean, allow_bare_formula=False)
            task_lang = detect_language(task_no_marks, opts.language_override)
            label_split = _split_label_colon(task_no_marks)
            if label_split:
                title, body = label_split
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=task_lang,
                        raw_text=raw_line,
                        clean_text=task_no_marks,
                        number_label="-",
                        bullet_type="dash",
                        title=title,
                        body=body,
                        marks=task_marks,
                        emphasized_terms=_extract_body_emphasis(task_body_raw, has_colon_title=True),
                        sentences=split_sentences(body, task_lang),
                    )
                )
            elif task_no_marks:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=task_lang,
                        raw_text=raw_line,
                        clean_text=task_no_marks,
                        number_label="-",
                        bullet_type="dash",
                        body=task_no_marks,
                        marks=task_marks,
                        emphasized_terms=_extract_body_emphasis(task_body_raw, has_colon_title=False),
                        sentences=split_sentences(task_no_marks, task_lang),
                    )
                )
            i += 1
            continue

        # ── G. Existing Q&A, Bullets, Headings, Subpoints & Paragraphs ───────
        # Strip inline markdown cleanly (check bullet prefix first so '* Item' is never confused with italic!)
        raw_dash = DASH_BULLET_RE.match(raw_line)
        if raw_dash:
            bullet_body_raw = raw_dash.group(1).strip()
            bullet_clean = strip_inline_markdown(bullet_body_raw)
            bullet_no_marks, marks = extract_marks(bullet_clean, allow_bare_formula=False)
            lang = detect_language(bullet_no_marks, opts.language_override)
            label_split = _split_label_colon(bullet_no_marks)
            if label_split:
                title, body = label_split
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=bullet_no_marks,
                        number_label="-",
                        bullet_type="dash",
                        title=title,
                        body=body,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(bullet_body_raw, has_colon_title=True),
                        sentences=split_sentences(body, lang),
                    )
                )
            elif bullet_no_marks:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=bullet_no_marks,
                        number_label="-",
                        bullet_type="dash",
                        body=bullet_no_marks,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(bullet_body_raw, has_colon_title=False),
                        sentences=split_sentences(bullet_no_marks, lang),
                    )
                )
            i += 1
            continue

        # Strip inline markdown (and any stray unformatted pipe) for regular lines
        line = strip_inline_markdown(raw_line)
        if "|" in line:
            line = re.sub(r"\s*\|\s*", ", ", line).strip(" ,")
        if not line:
            i += 1
            continue

        next_idx, next_raw = _next_non_empty(all_lines, i)
        next_line = strip_inline_markdown(next_raw) if next_raw else None
        lang = detect_language(line, opts.language_override)

        # 1 & 2. Check ANSWER HEADER and QUESTION HEADER
        next_i = _emit_question_or_answer(line, raw_line, i)
        if next_i is not None:
            i = next_i
            continue

        # 3. Extract optional trailing marks (e.g. "[3 Marks]", "[४ अङ्क]")
        line_no_marks, marks = extract_marks(line, allow_bare_formula=False)

        # 4. Check NUMBERED SECTION HEADING or NUMBERED POINT ("1. Meaning of MIS [3 Marks]")
        m_num = NUMBERED_ITEM_RE.match(line_no_marks)
        if m_num:
            num_label = m_num.group(1)
            rest = m_num.group(2).strip()
            is_nep_num = bool(re.match(r"^[०-९]+$", num_label))
            btype = "nepali_number" if is_nep_num else "number"

            # Check for glued sub-part heading with inline marks ("1. Meaning of MIS (5 Marks) MIS is...")
            inline_num_heading = _split_inline_marks_heading(rest) if not marks else None
            if inline_num_heading:
                h_title, h_marks, h_after = inline_num_heading
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=detect_language(h_title, opts.language_override),
                        raw_text=raw_line,
                        clean_text=h_title,
                        number_label=num_label,
                        bullet_type=btype,
                        title=h_title,
                        marks=h_marks,
                    )
                )
                all_lines.insert(i + 1, h_after)
                total += 1
                i += 1
                continue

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
                        raw_text=raw_line,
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
                        raw_text=raw_line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=title,
                        body=body,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(raw_line, has_colon_title=True),
                        sentences=split_sentences(body, lang),
                    )
                )
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        body=rest,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(raw_line, has_colon_title=False),
                        sentences=split_sentences(rest, lang),
                    )
                )
            i += 1
            continue

        # 5. Check EXPLICIT BULLETS: Roman (ii.), Letter (a.), Nepali (क.)
        bullet_match: Optional[tuple[BulletType, Optional[str], str]] = None
        m_nep = NEPALI_LETTER_RE.match(line_no_marks)
        if m_nep:
            bullet_match = ("nepali_letter", m_nep.group(1) or m_nep.group(2), m_nep.group(3).strip())
        else:
            # Check roman before single letter ONLY when clearly roman (ii, iii, iv, vi)
            m_rom = ROMAN_BULLET_RE.match(line_no_marks)
            if m_rom and len((m_rom.group(1) or m_rom.group(2) or "")) >= 2:
                bullet_match = ("roman", m_rom.group(1) or m_rom.group(2), m_rom.group(3).strip())
            else:
                m_let = LETTER_BULLET_RE.match(line_no_marks)
                if m_let:
                    bullet_match = ("letter", m_let.group(1) or m_let.group(2), m_let.group(3).strip())

        if bullet_match:
            btype, num_label, rest = bullet_match
            # Check for glued sub-part heading with inline marks: "A. Meaning of marketing (5 Marks) Marketing is..."
            inline_sub_heading = _split_inline_marks_heading(rest) if not marks else None
            if inline_sub_heading:
                h_title, h_marks, h_after = inline_sub_heading
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=detect_language(h_title, opts.language_override),
                        raw_text=raw_line,
                        clean_text=h_title,
                        number_label=num_label,
                        bullet_type=btype,
                        title=h_title,
                        marks=h_marks,
                    )
                )
                all_lines.insert(i + 1, h_after)
                total += 1
                i += 1
                continue

            label_split = _split_label_colon(rest)
            if (
                btype == "letter"
                and marks
                and not label_split
                and len(re.sub(r"\([^)]*\)", "", rest).split()) <= 16
            ):
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=rest,
                        marks=marks,
                    )
                )
                i += 1
                continue

            if label_split:
                title, body = label_split
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        title=title,
                        body=body,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(raw_line, has_colon_title=True),
                        sentences=split_sentences(body, lang),
                    )
                )
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=rest,
                        number_label=num_label,
                        bullet_type=btype,
                        body=rest,
                        marks=marks,
                        emphasized_terms=_extract_body_emphasis(raw_line, has_colon_title=False),
                        sentences=split_sentences(rest, lang),
                    )
                )
            i += 1
            continue

        # 6. Standalone Subpoint Heading ending in ':' followed by its paragraph on the next line
        #    e.g., "ग्राहक सम्बन्ध विकास (Developing customer relationship):" + next line body
        if _is_standalone_subpoint_title_colon(line_no_marks, next_line):
            title = line_no_marks[:-1].strip()
            next_no_marks = extract_marks(next_line, allow_bare_formula=False)[0] if next_line else ""
            next_is_header_or_point = bool(
                next_line
                and (
                    _is_markdown_block_boundary(next_raw)
                    or ANSWER_HEADER_RE.match(next_line)
                    or QUESTION_HEADER_RE.match(next_line)
                    or QUESTION_HEADER_ONLY_RE.match(next_line)
                    or NUMBERED_ITEM_RE.match(next_no_marks)
                    or DASH_BULLET_RE.match(next_no_marks)
                    or LETTER_BULLET_RE.match(next_no_marks)
                    or NEPALI_LETTER_RE.match(next_no_marks)
                    or _split_label_colon(next_no_marks) is not None
                )
            )
            _, next2_raw = _next_non_empty(all_lines, next_idx) if next_idx is not None else (None, None)
            next2_clean = strip_inline_markdown(next2_raw) if next2_raw else None
            if (
                next_idx is not None
                and next_line
                and next_raw
                and not next_is_header_or_point
                and not _is_standalone_subpoint_title_colon(next_line, next2_clean)
            ):
                body_clean, next_marks = extract_marks(next_line, allow_bare_formula=False)
                body_lang = detect_language(body_clean, opts.language_override)
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="subpoint",
                        language=body_lang,
                        raw_text=f"{raw_line}\n{next_raw}",
                        clean_text=f"{title}: {body_clean}",
                        title=title,
                        title_on_own_line=True,
                        body=body_clean,
                        marks=marks or next_marks,
                        emphasized_terms=extract_emphasized_terms(next_raw),
                        sentences=split_sentences(body_clean, body_lang),
                    )
                )
                i = next_idx + 1
                continue
            else:
                blocks.append(
                    DocumentBlock(
                        id=next_id(),
                        type="section_heading",
                        language=lang,
                        raw_text=raw_line,
                        clean_text=title,
                        title=title,
                        marks=marks,
                    )
                )
                i += 1
                continue

        # 7. Standalone unnumbered section heading (e.g., "व्यक्तिगत बिक्रीको अर्थ (...) [४ अङ्क]")
        if _is_standalone_heading_line(
            line_no_marks,
            has_marks=bool(marks),
            next_line_clean=next_line,
            next_line_raw=next_raw,
        ):
            blocks.append(
                DocumentBlock(
                    id=next_id(),
                    type="section_heading",
                    language=lang,
                    raw_text=raw_line,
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
                        raw_text=raw_line,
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
                    raw_text=raw_line,
                    clean_text=line_no_marks,
                    title=title,
                    body=body,
                    marks=marks,
                    emphasized_terms=_extract_body_emphasis(raw_line, has_colon_title=True),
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
                raw_text=raw_line,
                clean_text=line_no_marks,
                body=line_no_marks,
                marks=marks,
                emphasized_terms=extract_emphasized_terms(raw_line),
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
