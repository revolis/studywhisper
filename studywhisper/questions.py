"""Multi-question detection, grouping, expression parsing, and queue selection."""

from __future__ import annotations

import re
from typing import Optional

from pydantic import BaseModel, Field

from .cleaner import to_ascii_digits, to_nepali_digits
from .models import (
    DocumentBlock,
    Language,
    ParsedDocument,
    QuestionEntry,
    QuestionSelection,
)

# Prefix normalization patterns for question expressions and single-token selectors
_EN_Q_PREFIX_RE = re.compile(
    r"(?:^|(?<=[\s,;:\-]))(?:question|q\.?)\s*(?:no\.?\s*)?(?=\d)",
    re.IGNORECASE,
)
_NE_Q_PREFIX_RE = re.compile(
    r"(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?=\d)",
)
_RANGE_TO_END_RE = re.compile(
    r"(q?_?\d+[a-z]?)\s*(?:-|to|\.\.|देखि)\s*end\b",
    re.IGNORECASE,
)
_RANGE_RE = re.compile(
    r"(q?_?\d+[a-z]?)\s*(?:-|to|\.\.|देखि)\s*(q?_?\d+[a-z]?)",
    re.IGNORECASE,
)
_FROM_PREFIX_RE = re.compile(
    r"\b(?:from|start(?:ing)?(?:\s+(?:at|from))?)\s+(q?_?\d+[a-z]?)\b",
    re.IGNORECASE,
)
_OPEN_SUFFIX_RE = re.compile(
    r"(q?_?\d+[a-z]?)\s*(?:\+|onwards?\b|देखि)",
    re.IGNORECASE,
)
_TRAILING_DASH_RE = re.compile(
    r"(q?_?\d+[a-z]?)-(?=\s*(?:,|;|$))",
    re.IGNORECASE,
)
_PURE_INT_RE = re.compile(r"^\d+$")

# Exam section / group headers: "GROUP A", "Section B", "Part 1", "समूह क", "खण्ड ख"
_GROUP_HEADING_RE = re.compile(
    r"^(?:(?P<en_kind>GROUP|SECTION|PART)\s+(?P<en_id>[A-Z0-9]+)\b|(?P<ne_kind>समूह|खण्ड|भाग)\s+(?P<ne_id>[क-ह०-९A-Z0-9]+))",
    re.IGNORECASE,
)
_OCCURRENCE_TOKEN_RE = re.compile(r"^(?:q\.?)?([0-9]+(?:\([^)]+\)|[a-z]+)?)\s*#\s*(\d+)$", re.IGNORECASE)


class SelectionResult(BaseModel):
    """Resolved question queue and active DocumentBlocks for timeline generation."""

    all_questions: list[QuestionEntry] = Field(default_factory=list)
    selected_questions: list[QuestionEntry] = Field(default_factory=list)
    preamble_blocks: list[DocumentBlock] = Field(default_factory=list)
    selected_blocks: list[DocumentBlock] = Field(default_factory=list)
    invalid_tokens: list[str] = Field(default_factory=list)
    used_fallback: bool = False


def format_question_label(language: Language, number_label: str) -> str:
    """Format a compact display label for a question (e.g. 'Q3' or 'प्रश्न ३')."""
    clean = (number_label or "").strip()
    if language == "ne":
        return f"प्रश्न {to_nepali_digits(clean)}" if clean else "प्रश्न"
    return f"Q{to_ascii_digits(clean)}" if clean else "Q"


def _canonicalize_number(raw: str) -> str:
    """Normalize a question number label to lowercase ASCII (e.g. '१३' -> '13', '03' -> '3', '३(क)' -> '3(क)')."""
    ascii_num = re.sub(r"\s+", "", to_ascii_digits((raw or "").strip())).lower()
    if _PURE_INT_RE.match(ascii_num):
        return str(int(ascii_num))
    # Strip leading zeros before sub-question suffix like '03(a)' -> '3(a)'
    m_sub = re.match(r"^0*(\d+)(\([^)]+\)|[a-z]+)$", ascii_num)
    if m_sub:
        return f"{int(m_sub.group(1))}{m_sub.group(2)}"
    return ascii_num


def _compact_subq(val: str) -> str:
    """Normalize '3(a)' and '3a' to the same compact key '3a' for forgiving matching."""
    return re.sub(r"[()\s]+", "", _canonicalize_number(val)).lower()


def _norm_display_key(val: str) -> str:
    """Normalize display labels like 'GA·Q1', 'ga-q1', 'GA Q1' to a uniform lookup key."""
    ascii_v = to_ascii_digits((val or "").strip()).lower()
    return re.sub(r"[\s·•.\-_]+", "", ascii_v)


def _extract_group_info(text: str) -> Optional[tuple[str, str]]:
    """Return (group_label, compact_code) for exam section headings like 'GROUP A - Brief...' or 'समूह क'."""
    clean = (text or "").strip()
    if not clean or len(clean.split()) > 14:
        return None
    m = _GROUP_HEADING_RE.match(clean)
    if not m:
        return None
    if m.group("en_kind") and m.group("en_id"):
        kind_raw = m.group("en_kind").strip().capitalize()
        gid = m.group("en_id").strip().upper()
        prefix_letter = kind_raw[0].upper()  # G / S / P
        return f"{kind_raw} {gid}", f"{prefix_letter}{gid}"
    if m.group("ne_kind") and m.group("ne_id"):
        kind_ne = m.group("ne_kind").strip()
        gid_ne = m.group("ne_id").strip()
        return f"{kind_ne} {gid_ne}", f"{kind_ne} {gid_ne}"
    return None


def _make_title_preview(text: str, max_len: int = 90) -> str:
    """Create a clean single-line question title preview of at most `max_len` characters."""
    collapsed = re.sub(r"\s+", " ", (text or "").strip())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 3].rstrip() + "..."


def get_preamble_blocks(doc: ParsedDocument) -> list[DocumentBlock]:
    """Return any DocumentBlocks appearing before the first `question` block."""
    preamble: list[DocumentBlock] = []
    for blk in doc.blocks:
        if blk.type == "question":
            break
        preamble.append(blk)
    return preamble


def group_blocks_into_questions(doc: ParsedDocument) -> list[QuestionEntry]:
    """Group each `question` block with all following blocks until the next `question` block.

    Tracks active exam groups (`GROUP A`, `Group B`, `समूह क`) and disambiguates duplicate
    question numbers (e.g. `GA·Q1` vs `GB·Q1`, or `Q1 (#1)` vs `Q1 (#2)`) via `display_label`
    while keeping `display_label=""` when all question numbers are unique.
    """
    entries: list[QuestionEntry] = []
    entry_group_codes: list[str] = []
    current: Optional[QuestionEntry] = None
    active_group_label = ""
    active_group_code = ""

    for blk in doc.blocks:
        if blk.type == "question":
            order_idx = len(entries)
            raw_num = re.sub(r"\s+", "", (blk.number_label or "").strip())
            if not raw_num:
                raw_num = to_nepali_digits(str(order_idx + 1)) if blk.language == "ne" else str(order_idx + 1)
            canonical = _canonicalize_number(raw_num)
            preview_src = blk.clean_text or blk.body or ""
            current = QuestionEntry(
                order_index=order_idx,
                question_id=f"q_{order_idx + 1:03d}",
                number_label=raw_num,
                canonical_number=canonical,
                display_label="",
                group_label=active_group_label,
                language=blk.language,
                title_preview=_make_title_preview(preview_src, max_len=90),
                marks=blk.marks,
                block_ids=[blk.id],
            )
            entries.append(current)
            entry_group_codes.append(active_group_code)
        else:
            # Track group headings (even if placed between questions) for subsequent questions
            grp = _extract_group_info(blk.title or blk.clean_text or "")
            if grp is not None:
                active_group_label, active_group_code = grp
            if current is not None:
                current.block_ids.append(blk.id)
                if not current.title_preview:
                    fallback_src = blk.title or blk.body or blk.clean_text or ""
                    if fallback_src.strip():
                        current.title_preview = _make_title_preview(fallback_src, max_len=90)

    # Disambiguate colliding canonical question numbers cleanly via display_label
    canon_counts: dict[str, int] = {}
    for q in entries:
        key = q.canonical_number.lower()
        canon_counts[key] = canon_counts.get(key, 0) + 1

    # Check whether group codes uniquely distinguish collisions for each duplicated number
    occ_seen: dict[str, int] = {}
    combo_counts: dict[tuple[str, str], int] = {}
    for q, gcode in zip(entries, entry_group_codes):
        key = q.canonical_number.lower()
        if canon_counts.get(key, 0) > 1:
            combo_counts[(key, gcode)] = combo_counts.get((key, gcode), 0) + 1

    for q, gcode in zip(entries, entry_group_codes):
        key = q.canonical_number.lower()
        if canon_counts.get(key, 0) > 1:
            occ_seen[key] = occ_seen.get(key, 0) + 1
            base_lbl = format_question_label(q.language, q.number_label)
            if gcode and combo_counts.get((key, gcode), 0) == 1:
                q.display_label = f"{gcode}·{base_lbl}"
            else:
                q.display_label = f"{base_lbl} (#{occ_seen[key]})"

    # Final fallback if an empty question had no following blocks at all
    for q in entries:
        if not q.title_preview:
            q.title_preview = q.display_label or format_question_label(q.language, q.number_label)

    return entries


def _normalize_expression_text(expr: str) -> str:
    """Normalize English/Nepali question queue expressions into canonical compact tokens."""
    work = to_ascii_digits(expr.strip())
    work = work.replace("–", "-").replace("—", "-").replace("−", "-")
    work = work.replace(";", ",").replace("।", ",").replace("،", ",")
    work = _EN_Q_PREFIX_RE.sub("q", work)
    work = _NE_Q_PREFIX_RE.sub("q", work)
    work = _RANGE_TO_END_RE.sub(r"\1+", work)
    work = _RANGE_RE.sub(r"\1-\2", work)
    work = _FROM_PREFIX_RE.sub(r"\1+", work)
    work = _OPEN_SUFFIX_RE.sub(r"\1+", work)
    work = _TRAILING_DASH_RE.sub(r"\1+", work)
    work = re.sub(r"\+{2,}", "+", work)
    return work


def _clean_single_selector(raw: str) -> str:
    """Normalize a single question identifier ('Q13', 'प्रश्न १३', 'q_013', '#5', '13.')."""
    s = to_ascii_digits((raw or "").strip())
    s = _EN_Q_PREFIX_RE.sub("q", s)
    s = _NE_Q_PREFIX_RE.sub("q", s)
    s = s.strip().lstrip("#").rstrip(".:,")
    return s.lower()


def _find_question_index(token: str, available: list[QuestionEntry]) -> Optional[int]:
    """Find the index of a matching QuestionEntry by question_id, display_label, occurrence, canonical_number, or sub-Q."""
    raw_trimmed = (token or "").strip()
    if not raw_trimmed:
        return None

    norm = _clean_single_selector(raw_trimmed)
    norm_disp = _norm_display_key(raw_trimmed)

    # 1. Exact question_id match (e.g. "q_013")
    for idx, q in enumerate(available):
        if q.question_id.lower() == norm:
            return idx

    # 2. Disambiguated display_label match (e.g. "GA·Q1", "ga-q1", "Q1 (#2)")
    if norm_disp:
        for idx, q in enumerate(available):
            if q.display_label and _norm_display_key(q.display_label) == norm_disp:
                return idx

    # 3. Explicit occurrence selector (e.g. "1#2" or "Q1#2" -> 2nd question numbered 1)
    m_occ = _OCCURRENCE_TOKEN_RE.match(to_ascii_digits(raw_trimmed))
    if m_occ:
        target_c = _canonicalize_number(m_occ.group(1))
        target_occ = max(1, int(m_occ.group(2)))
        seen_occ = 0
        for idx, q in enumerate(available):
            if q.canonical_number.lower() == target_c or _compact_subq(q.canonical_number) == _compact_subq(target_c):
                seen_occ += 1
                if seen_occ == target_occ:
                    return idx
        return None

    # 4. Strip optional leading 'q' prefix (e.g. "q13" -> "13", "q3(a)" -> "3(a)")
    num_candidate = norm[1:] if norm.startswith("q") and not norm.startswith("q_") and len(norm) > 1 else norm
    canonical_candidate = _canonicalize_number(num_candidate)

    # 5. Match exact canonical_number or ASCII-normalized number_label
    for idx, q in enumerate(available):
        if q.canonical_number.lower() == canonical_candidate:
            return idx
        if _canonicalize_number(q.number_label) == canonical_candidate:
            return idx

    # 6. Forgiving sub-question match ("3a" <-> "3(a)", "3क" <-> "3(क)")
    compact_cand = _compact_subq(num_candidate)
    if compact_cand:
        for idx, q in enumerate(available):
            if _compact_subq(q.canonical_number) == compact_cand:
                return idx

    return None


def parse_question_expression_detailed(
    expr: str,
    available: list[QuestionEntry],
) -> tuple[list[QuestionEntry], list[str]]:
    """Parse a flexible question expression into ordered, deduplicated QuestionEntries + invalid tokens.

    Supports:
    - Comma/space lists: "5, 7, 13", "5 7 13", "Q5, Q7, Q13", "५, ७, १३", "प्रश्न ५, प्र.नं. १३"
    - Ranges (including reverse): "3-6, 13", "Q3 to Q6", "३-६", "6-3"
    - Open-ended starts: "from 3", "from Q13", "3+", "q13+", "१३+", "13-", "१३ देखि"
    - Arbitrary custom order: "11, 6" -> [Q11, Q6]
    - Exact question IDs: "q_011, q_006"
    """
    raw = (expr or "").strip()
    if not raw or not available:
        if raw and not available:
            tokens = [t for t in re.split(r"[,\s;]+", raw) if t]
            return [], tokens
        return [], []

    normalized = _normalize_expression_text(raw)
    if normalized.lower() in ("all", "*"):
        return list(available), []

    # Collapse "Q1 (#2)" -> "Q1#2" so display labels with spaces stay atomic even in space-separated lists
    normalized = re.sub(r"\s+\(#(\d+)\)", r"#\1", normalized)

    # Split on commas first so multi-word display labels (e.g. "समूह क·प्रश्न १") match intact before whitespace split
    raw_tokens: list[str] = []
    for comma_part in normalized.split(","):
        part = comma_part.strip()
        if not part:
            continue
        if _find_question_index(part, available) is not None:
            raw_tokens.append(part)
        else:
            raw_tokens.extend(t.strip() for t in part.split() if t.strip())
    matched: list[QuestionEntry] = []
    seen_ids: set[str] = set()
    invalid_tokens: list[str] = []

    def _add_entry(entry: QuestionEntry) -> None:
        if entry.question_id not in seen_ids:
            seen_ids.add(entry.question_id)
            matched.append(entry)

    for tok in raw_tokens:
        low = tok.lower()
        if low in ("all", "*"):
            for q in available:
                _add_entry(q)
            continue

        # Direct match before range splitting so hyphenated display labels like "GA-Q1" resolve cleanly
        direct_idx = _find_question_index(tok, available)
        if direct_idx is not None and not tok.endswith("+"):
            _add_entry(available[direct_idx])
            continue

        # Open-ended start: "3+", "q13+", "q_013+", "GA·Q1+"
        if tok.endswith("+") and len(tok) > 1:
            base = tok[:-1]
            start_idx = _find_question_index(base, available)
            if start_idx is not None:
                for q in available[start_idx:]:
                    _add_entry(q)
            else:
                invalid_tokens.append(tok)
            continue

        # Range: "3-6", "q3-q6", "q_003-q_006", "6-3"
        if "-" in tok and not tok.startswith("-") and not tok.endswith("-"):
            parts = tok.split("-", 1)
            left_tok, right_tok = parts[0].strip(), parts[1].strip()
            idx_a = _find_question_index(left_tok, available)
            idx_b = _find_question_index(right_tok, available)

            if idx_a is not None and idx_b is not None:
                step = 1 if idx_a <= idx_b else -1
                for i in range(idx_a, idx_b + step, step):
                    _add_entry(available[i])
                continue

            # Fallback for numeric ranges when an endpoint number is absent from available questions
            left_num = _clean_single_selector(left_tok)
            right_num = _clean_single_selector(right_tok)
            if left_num.startswith("q") and not left_num.startswith("q_"):
                left_num = left_num[1:]
            if right_num.startswith("q") and not right_num.startswith("q_"):
                right_num = right_num[1:]

            if _PURE_INT_RE.match(left_num) and _PURE_INT_RE.match(right_num):
                lo, hi = int(left_num), int(right_num)
                if lo <= hi:
                    hits = [
                        q
                        for q in available
                        if _PURE_INT_RE.match(q.canonical_number) and lo <= int(q.canonical_number) <= hi
                    ]
                else:
                    hits = [
                        q
                        for q in reversed(available)
                        if _PURE_INT_RE.match(q.canonical_number) and hi <= int(q.canonical_number) <= lo
                    ]
                if hits:
                    for q in hits:
                        _add_entry(q)
                    continue

            invalid_tokens.append(tok)
            continue

        # Single question token
        idx = _find_question_index(tok, available)
        if idx is not None:
            _add_entry(available[idx])
        else:
            invalid_tokens.append(tok)

    return matched, invalid_tokens


def parse_question_expression(expr: str, available: list[QuestionEntry]) -> list[QuestionEntry]:
    """Parse a flexible question expression and return deduplicated QuestionEntries in requested order."""
    matched, _ = parse_question_expression_detailed(expr, available)
    return matched


def resolve_selection(
    doc: ParsedDocument,
    selection: Optional[QuestionSelection] = None,
) -> SelectionResult:
    """Resolve a QuestionSelection against a ParsedDocument into active questions and ordered blocks."""
    sel = selection or QuestionSelection()
    preamble_blocks = get_preamble_blocks(doc)
    all_questions = group_blocks_into_questions(doc)
    block_by_id = {b.id: b for b in doc.blocks}

    # Plain notes without any explicit Q# headers: pass all blocks through untouched
    if not all_questions:
        return SelectionResult(
            all_questions=[],
            selected_questions=[],
            preamble_blocks=preamble_blocks,
            selected_blocks=list(doc.blocks),
            invalid_tokens=[],
            used_fallback=False,
        )

    selected_questions: list[QuestionEntry] = []
    invalid_tokens: list[str] = []
    used_fallback = False

    if sel.mode == "all":
        selected_questions = list(all_questions)

    elif sel.mode == "from":
        start_raw = (sel.start_question or "").strip()
        if not start_raw:
            selected_questions = list(all_questions)
        else:
            # Strip optional leading "from" / trailing "+" so both "13", "Q13", "प्रश्न १३", "from 13", "13+" work
            norm_start = _normalize_expression_text(start_raw).rstrip("+").strip()
            start_idx = _find_question_index(norm_start, all_questions)
            if start_idx is not None:
                if sel.wrap_around and start_idx > 0:
                    selected_questions = all_questions[start_idx:] + all_questions[:start_idx]
                else:
                    selected_questions = all_questions[start_idx:]
            else:
                invalid_tokens.append(start_raw)
                used_fallback = True
                selected_questions = list(all_questions)

    elif sel.mode == "custom":
        expr = (sel.expression or "").strip()
        if expr:
            matched, expr_invalid = parse_question_expression_detailed(expr, all_questions)
            selected_questions = matched
            invalid_tokens.extend(expr_invalid)

        # Use selected_questions list when expression is empty (or fell through with no matches)
        if not selected_questions and sel.selected_questions:
            seen_ids: set[str] = set()
            for item in sel.selected_questions:
                idx = _find_question_index(item, all_questions)
                if idx is not None:
                    q = all_questions[idx]
                    if q.question_id not in seen_ids:
                        seen_ids.add(q.question_id)
                        selected_questions.append(q)
                elif item.strip():
                    invalid_tokens.append(item.strip())

        if not selected_questions:
            used_fallback = True
            selected_questions = list(all_questions)
        elif sel.continue_after_custom:
            # After finishing the custom picked questions, continue circularly from continue_from
            # (defaulting to the first question) without repeating any already-selected question.
            seen_ids = {q.question_id for q in selected_questions}
            cont_raw = (sel.continue_from or "").strip()
            cont_idx: Optional[int] = None
            if cont_raw:
                norm_cont = _normalize_expression_text(cont_raw).rstrip("+").strip()
                cont_idx = _find_question_index(norm_cont, all_questions)
                if cont_idx is None:
                    invalid_tokens.append(cont_raw)
            if cont_idx is None:
                cont_idx = 0
            total = len(all_questions)
            for offset in range(total):
                cand = all_questions[(cont_idx + offset) % total]
                if cand.question_id not in seen_ids:
                    seen_ids.add(cand.question_id)
                    selected_questions.append(cand)

    # Decide whether to include preamble blocks before Q1
    starts_at_beginning = bool(
        selected_questions and selected_questions[0].question_id == all_questions[0].question_id
    )
    include_preamble_now = sel.include_preamble and (
        sel.mode == "all"
        or used_fallback
        or (sel.mode == "from" and starts_at_beginning)
    )

    selected_blocks: list[DocumentBlock] = []
    if include_preamble_now:
        selected_blocks.extend(preamble_blocks)
    for q in selected_questions:
        for bid in q.block_ids:
            blk = block_by_id.get(bid)
            if blk is not None:
                selected_blocks.append(blk)

    return SelectionResult(
        all_questions=all_questions,
        selected_questions=selected_questions,
        preamble_blocks=preamble_blocks,
        selected_blocks=selected_blocks,
        invalid_tokens=invalid_tokens,
        used_fallback=used_fallback,
    )
