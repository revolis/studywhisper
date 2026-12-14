"""Pre-cleaning, language detection, marks extraction, and bilingual span utilities."""

from __future__ import annotations

import re
from typing import Optional

from .models import Language, LanguageOverride, LanguageSpan

DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
LATIN_RE = re.compile(r"[A-Za-z]")
# Speakable EN/NE letters & digits — explicitly excludes Devanagari punctuation (। \u0964, ॥ \u0965, ॰ \u0970)
SPEAKABLE_CHAR_RE = re.compile(r"[A-Za-z0-9\u0904-\u0939\u093D-\u0963\u0966-\u096F\u0971-\u097F]")


def has_speakable_text(text: str) -> bool:
    """Return True iff `text` contains at least one speakable English or Devanagari letter/digit."""
    return bool(SPEAKABLE_CHAR_RE.search(text or ""))

# AI chatbot citation patterns like [1], [2], [1, 2], [1-3], [1][2], 【1†source】 (never strip Markdown links [1](url))
CITATION_RE = re.compile(
    r"(?:\s*(?:\[\s*\d+(?:\s*[-,–]\s*\d+)*\s*\](?!\()|【[^】]*】))+"
)

# Bracketed marks annotations: [3 Marks], [४ अङ्क], [5 marks], (4 Marks), (४ अङ्क), [10 × 2 = 20 Marks]
BRACKET_MARKS_RE = re.compile(
    r"\s*[\[\(]\s*([0-9०-९]+(?:\s*[+\-×x*]\s*[0-9०-९]+)*(?:\s*=\s*[0-9०-९]+)?\s*(?:marks?|अङ्क|अंक)?)\s*[\]\)]\s*$",
    re.IGNORECASE,
)

# Trailing bare marks breakdown on question lines, e.g. "3+5+7=15" or "४+६=१०"
TRAILING_BARE_MARKS_RE = re.compile(
    r"\s+([0-9०-९]+(?:\s*\+\s*[0-9०-९]+)+\s*=\s*[0-9०-९]+)\s*$"
)

# Markdown inline & heading decorators
MD_IMAGE_RE = re.compile(r"!\[([^\]\n]*)\]\([^)\n]+\)")
MD_LINK_RE = re.compile(r"\[([^\]\n]+)\]\([^)\n]+\)")
MD_BOLD_ITALIC_STAR_RE = re.compile(r"\*\*\*([^\*\n]+?)\*\*\*")
MD_BOLD_ITALIC_UNDER_RE = re.compile(r"(?<![A-Za-z0-9_])___([^_\n]+?)___(?![A-Za-z0-9_])")
MD_BOLD_RE = re.compile(r"\*\*((?:(?!\*\*).)+?)\*\*")
MD_UNDER_BOLD_RE = re.compile(r"(?<![A-Za-z0-9_])__((?:(?!__).)+?)__(?![A-Za-z0-9_])")
MD_ITALIC_STAR_RE = re.compile(r"(?<!\*)\*([^\s\*\n](?:[^\*\n]*?[^\s\*\n])?)\*(?!\*)")
MD_ITALIC_UNDER_RE = re.compile(r"(?<![A-Za-z0-9_])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_(?![A-Za-z0-9_])")
MD_STRIKE_RE = re.compile(r"~~([^~\n]+?)~~")
MD_DBL_CODE_RE = re.compile(r"``([^`\n]+?)``")
MD_CODE_RE = re.compile(r"`([^`\n]+?)`")
MD_HTML_BR_RE = re.compile(r"<br\s*/?>", re.IGNORECASE)
MD_HTML_INLINE_TAG_RE = re.compile(
    r"</?(?:u|mark|strong|em|b|i|s|del|ins|code|span|sub|sup)(?:\s+[^>]*)?>",
    re.IGNORECASE,
)
MD_ESCAPED_PUNCT_RE = re.compile(r"\\([.,!?:;()\[\]\-])")
MD_ESCAPED_DECOR_RE = re.compile(r"\\([\\`*_{}#>|~])")
MD_EMPH_EXTRACT_RE = re.compile(
    r"\*\*((?:(?!\*\*).)+?)\*\*"
    r"|(?<![A-Za-z0-9_])__((?:(?!__).)+?)__(?![A-Za-z0-9_])"
    r"|<u>([^<\n]+?)</u>"
    r"|<mark>([^<\n]+?)</mark>",
    re.IGNORECASE,
)
MD_HEADING_PREFIX_RE = re.compile(r"^\s*#{1,6}\s+")

# LaTeX display/inline math patterns (supports single \, Turndown-escaped \\, and CommonMark/TipTap-unescaped [...])
_LATEX_CMD_HINT_RE = re.compile(
    r"\\+(?:text|mathrm|mathbf|textbf|textit|operatorname|frac|times|div|cdot|pm|sqrt|sum|le|leq|ge|geq|neq|approx)\b"
)
_LATEX_DISPLAY_ESCAPED_RE = re.compile(r"\\\[([\s\S]*?)\\\]")
_LATEX_DISPLAY_BRACKET_RE = re.compile(
    r"\[([^\[\]]*\\+(?:text|mathrm|mathbf|textbf|textit|operatorname|frac|times|div|cdot|pm|sqrt|sum|le|leq|ge|geq|neq|approx)\b[^\[\]]*)\]"
)
_LATEX_DISPLAY_DOLLAR_RE = re.compile(r"\$\$([\s\S]*?)\$\$")
_LATEX_INLINE_PAREN_RE = re.compile(r"\\\(([\s\S]*?)\\\)")
_LATEX_TEXT_WRAP_RE = re.compile(r"\\(?:text|mathrm|mathbf|textbf|textit|operatorname)\s*\{([^{}]*)\}")

# Non-LaTeX Turndown-escaped brackets: \[10 × 2 = 20 Marks\] -> [10 × 2 = 20 Marks]
_ESCAPED_BRACKET_OPEN_RE = re.compile(r"\\\[")
_ESCAPED_BRACKET_CLOSE_RE = re.compile(r"\\\]")

# Mid-line glued Question header detector:
# - Unambiguous markers (`Q.No. 3.`, `Question 3:`, `प्रश्न ३:`, `प्र.नं. ३:`) may even be glued with ZERO space before them (e.g. `PublicsQ.No. 3.`, `control.Q.No. 4.`, `Costs## Q.No. 2.`)
# - Short single-letter `Q1.` / `Q.1.` requires a non-letter boundary before `Q` (so acronyms like `FAQ1.` never false-split)
_INLINE_QUESTION_MARKER_RE = re.compile(
    r"(?:"
    r"(?:(?<=\s)|(?<=[.?!।;:,)\]#]))?(?:#{1,6}\s*)?(?:Q\s*\.\s*No\.?|Question(?:\s+No\.?)?)\s*[0-9०-९]+(?:\s*\((?:[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?\s*(?:(?<=\))(?=\s)|[:)\-ः]|\.(?!\d))"
    r"|(?:(?<=^)|(?<=[\s.?!।;:,)\]#]))(?:#{1,6}\s*)?Q\.?\s*[0-9०-९]+(?:\s*\((?:[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?\s*(?:(?<=\))(?=\s)|[:)\-ः]|\.(?!\d))"
    r"|(?:#{1,6}\s*)?(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*[०-९0-9]+(?:\s*\((?:[क-ह]|[a-zA-Z]|[ivxIVX]{1,4})\)|[a-zA-Z])?\s*(?:(?<=\))(?=\s)|[:)\-।ः]|\.(?!\d))"
    r")",
    re.IGNORECASE,
)

# Prose words that indicate a reference to a question ("see Q.No. 5", "from Q1.") rather than a new question
_REF_PREPOSITIONS = frozenset(
    {
        "see",
        "refer",
        "from",
        "in",
        "of",
        "for",
        "to",
        "per",
        "under",
        "about",
        "like",
        "check",
        "compare",
        "regarding",
        "with",
        "than",
        "between",
        "and",
        "or",
        "as",
    }
)

# Mid-line GROUP A / GROUP B / GROUP C splitters (uppercase only so prose like "group 2" is untouched)
_INLINE_GROUP_MARKER_RE = re.compile(r"\b(GROUP\s+[A-Z0-9]+\s*(?:[-–:]|(?=\s+[A-Z])))")

# Mid-line glued sub-part heading with marks: "... profitability. B. Differences between ... (10 Marks)"
_INLINE_SUBPART_MARKS_RE = re.compile(
    r"(?<=[.?!।\)])\s+(?=[A-Z]\.\s+[^.!?\n]{3,95}?\(\s*[0-9०-९]+(?:\s*\+\s*[0-9०-९]+)?\s*(?:marks?|अङ्क|अंक)\s*\))",
    re.IGNORECASE,
)

DEVANAGARI_DIGITS = str.maketrans("0123456789", "०१२३४५६७८९")
ASCII_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")


def _extract_brace_arg(src: str, pos: int) -> tuple[str, int]:
    """Read a balanced `{...}` group starting at `pos`, returning (inner_text, next_pos)."""
    n = len(src)
    while pos < n and src[pos].isspace():
        pos += 1
    if pos >= n or src[pos] != "{":
        return "", pos
    depth = 0
    start = pos + 1
    i = pos
    while i < n:
        ch = src[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return src[start:i], i + 1
        i += 1
    return src[start:], n


def _replace_latex_fracs(expr: str) -> str:
    """Convert all (possibly nested) `\\frac{A}{B}` into `A divided by B`."""
    work = expr
    for _ in range(8):
        idx = work.find("\\frac")
        if idx == -1:
            break
        num, after_num = _extract_brace_arg(work, idx + 5)
        den, after_den = _extract_brace_arg(work, after_num)
        if not num and not den:
            work = work[:idx] + work[idx + 5 :]
            continue
        replacement = f" {num.strip()} divided by {den.strip()} "
        work = work[:idx] + replacement + work[after_den:]
    return work


def _latex_inner_to_spoken(inner: str) -> str:
    """Convert a LaTeX math expression into crisp, natural spoken English."""
    s = inner.strip()
    # Collapse Turndown-doubled backslashes before commands (e.g. \\text -> \text, \\frac -> \frac)
    s = re.sub(r"\\{2,}(?=[A-Za-z])", r"\\", s)
    # Unwrap \text{...}, \mathrm{...}, \mathbf{...} iteratively
    for _ in range(8):
        nxt = _LATEX_TEXT_WRAP_RE.sub(r" \1 ", s)
        if nxt == s:
            break
        s = nxt
    s = _replace_latex_fracs(s)
    # Common math command words
    cmd_map = (
        (r"\\times\b", " times "),
        (r"\\cdot\b", " times "),
        (r"\\div\b", " divided by "),
        (r"\\pm\b", " plus or minus "),
        (r"\\approx\b", " approximately "),
        (r"\\neq\b", " not equal to "),
        (r"\\leq?\b", " less than or equal to "),
        (r"\\geq?\b", " greater than or equal to "),
        (r"\\sqrt\b", " square root of "),
        (r"\\left\b|\\right\b", " "),
        (r"\\,|\\;|\\:|\\!", " "),
    )
    for pat, rep in cmd_map:
        s = re.sub(pat, rep, s)
    # Strip any remaining unknown backslash commands cleanly
    s = re.sub(r"\\[A-Za-z]+", " ", s)
    s = s.replace("=", " equals ").replace("+", " plus ").replace("−", " minus ")
    s = re.sub(r"(?<=\s)-(?=\s)", " minus ", s)
    s = s.replace("{", " ").replace("}", " ").replace("\\", " ")
    s = re.sub(r"[ ]{2,}", " ", s).strip()
    return s


def convert_latex_and_unescape_brackets(text: str) -> str:
    """Convert LaTeX math expressions (escaped, unescaped TipTap `[...]`, or bare) to spoken English and unescape non-LaTeX brackets."""

    def _sub_display(match: re.Match[str]) -> str:
        inner = match.group(1)
        if _LATEX_CMD_HINT_RE.search(inner):
            spoken = _latex_inner_to_spoken(inner)
            return f"\n{spoken}\n" if spoken else ""
        # Non-LaTeX Turndown-escaped bracket like \[10 × 2 = 20 Marks\] -> [10 × 2 = 20 Marks]
        return f"[{inner}]"

    def _sub_unescaped_bracket_latex(match: re.Match[str]) -> str:
        inner = match.group(1)
        spoken = _latex_inner_to_spoken(inner)
        return f"\n{spoken}\n" if spoken else ""

    def _sub_dollar_or_paren(match: re.Match[str]) -> str:
        inner = match.group(1)
        if _LATEX_CMD_HINT_RE.search(inner):
            return f" {_latex_inner_to_spoken(inner)} "
        return match.group(0)

    out = _LATEX_DISPLAY_ESCAPED_RE.sub(_sub_display, text)
    out = _LATEX_DISPLAY_DOLLAR_RE.sub(_sub_dollar_or_paren, out)
    out = _LATEX_INLINE_PAREN_RE.sub(_sub_dollar_or_paren, out)
    # Handle TipTap / CommonMark-unescaped display math like "[ \text{Price}=\frac{A}{B} ]"
    out = _LATEX_DISPLAY_BRACKET_RE.sub(_sub_unescaped_bracket_latex, out)
    # Clean any stray single escaped brackets left over from Turndown
    out = _ESCAPED_BRACKET_OPEN_RE.sub("[", out)
    out = _ESCAPED_BRACKET_CLOSE_RE.sub("]", out)

    # Final safety net: convert bare inline LaTeX commands outside brackets (e.g. "Price = \frac{A}{B}")
    if _LATEX_CMD_HINT_RE.search(out):
        fixed_lines: list[str] = []
        for ln in out.split("\n"):
            if _LATEX_CMD_HINT_RE.search(ln):
                fixed_lines.append(_latex_inner_to_spoken(ln))
            else:
                fixed_lines.append(ln)
        out = "\n".join(fixed_lines)

    return out


def _split_midline_questions_in_line(line: str) -> str:
    """Split mid-line glued Question markers, GROUP headers, and lettered sub-part marks headings onto new lines."""
    if not line or "|" in line or line.startswith(("```", "~~~", ">")):
        return line

    # 1. Split mid-line GROUP A / GROUP B / GROUP C headers if preceded by content
    def _group_repl(m: re.Match[str]) -> str:
        if m.start() == 0:
            return m.group(0)
        before = line[: m.start()].rstrip()
        if not before:
            return m.group(0)
        return "\n" + m.group(0)

    work = _INLINE_GROUP_MARKER_RE.sub(_group_repl, line)

    # 2. Split mid-line Question markers onto new lines (guarding prose references like "see Q.No. 5")
    out_segments: list[str] = []
    for seg in work.split("\n"):
        pieces: list[str] = []
        last_pos = 0
        for m in _INLINE_QUESTION_MARKER_RE.finditer(seg):
            start = m.start()
            if start == 0:
                continue
            prefix = seg[last_pos:start]
            prefix_stripped = prefix.rstrip()
            if not prefix_stripped:
                continue
            # Do not split Markdown ATX heading prefix ("## Q1:") or bold wrapper ("**Q1.")
            if re.match(r"^(?:#{1,6}\s*|\*\*|__|\*|[-•]\s*)$", prefix_stripped):
                continue
            # Guard against prose references like "see Q.No. 5", "refer to Question 3:"
            # Note: if preceded by sentence/bracket boundary (., ?, !, ), ], ।) or glued directly with no space, ALWAYS split!
            had_space_before = len(prefix) > len(prefix_stripped)
            if had_space_before and prefix_stripped[-1] not in ".?!)]।:;#":
                prev_word_m = re.search(r"([A-Za-z]+)\s*$", prefix_stripped)
                if prev_word_m and prev_word_m.group(1).lower() in _REF_PREPOSITIONS:
                    continue
            pieces.append(prefix_stripped)
            last_pos = start
        tail = seg[last_pos:].strip()
        if tail:
            pieces.append(tail)
        out_segments.extend(pieces if pieces else [seg])

    # 3. Split mid-line glued sub-part headings with marks ("... profitability. B. Differences ... (10 Marks)")
    final_segments: list[str] = []
    for seg in out_segments:
        sub_parts = _INLINE_SUBPART_MARKS_RE.split(seg)
        for sp in sub_parts:
            sp_clean = sp.strip()
            if sp_clean:
                final_segments.append(sp_clean)

    return "\n".join(final_segments)


def to_nepali_digits(text: str) -> str:
    """Convert ASCII digits to Devanagari numerals."""
    return text.translate(DEVANAGARI_DIGITS)


def to_ascii_digits(text: str) -> str:
    """Convert Devanagari numerals to ASCII digits."""
    return text.translate(ASCII_DIGITS)


def strip_inline_markdown(text: str) -> str:
    """Strip inline Markdown & safe HTML formatting while preserving Nepali ZWJ/ZWNJ and snake_case.

    Ensures raw Markdown decorators (`*`, `#`, `>`, `|`, `` ` ``, `~~`) never leak into spoken text.
    """
    s = text
    s = MD_IMAGE_RE.sub(r"\1", s)
    s = MD_LINK_RE.sub(r"\1", s)
    s = MD_DBL_CODE_RE.sub(r"\1", s)
    s = MD_CODE_RE.sub(r"\1", s)
    s = MD_HTML_BR_RE.sub(" ", s)
    s = MD_HTML_INLINE_TAG_RE.sub("", s)
    s = MD_STRIKE_RE.sub(r"\1", s)
    s = MD_BOLD_ITALIC_STAR_RE.sub(r"\1", s)
    s = MD_BOLD_ITALIC_UNDER_RE.sub(r"\1", s)
    s = MD_BOLD_RE.sub(r"\1", s)
    s = MD_UNDER_BOLD_RE.sub(r"\1", s)
    s = MD_ITALIC_STAR_RE.sub(r"\1", s)
    s = MD_ITALIC_UNDER_RE.sub(r"\1", s)
    s = MD_ESCAPED_PUNCT_RE.sub(r"\1", s)
    s = MD_ESCAPED_DECOR_RE.sub("", s)
    # Remove any stray unmatched inline markdown decorators (e.g. broken AI paste)
    s = s.replace("`", "").replace("~~", "")
    s = re.sub(r"\*{2,}", "", s)
    s = re.sub(r"\s+([.,।?!;:])", r"\1", s)
    s = re.sub(r"[ ]{2,}", " ", s).strip()
    return s


def extract_emphasized_terms(raw_text: str, max_terms: int = 5) -> list[str]:
    """Extract concise distinct **bold** / __bold__ / <u>underline</u> / <mark> terms (1–5 words).

    Ignores spans that cover the entire line/block so headings or full bold sentences
    are not falsely flagged as inline terms to underline.
    """
    full_clean = strip_inline_markdown(raw_text).strip(" .:।?!;-")
    terms: list[str] = []
    seen_lower: set[str] = set()

    for m in MD_EMPH_EXTRACT_RE.finditer(raw_text):
        raw_inner = m.group(1) or m.group(2) or m.group(3) or m.group(4) or ""
        clean_term = strip_inline_markdown(raw_inner).strip(" .:।?!;,-")
        if not clean_term:
            continue
        words = clean_term.split()
        if not (1 <= len(words) <= 5):
            continue
        if full_clean and clean_term.lower() == full_clean.lower():
            continue
        low = clean_term.lower()
        if low in seen_lower:
            continue
        seen_lower.add(low)
        terms.append(clean_term)
        if len(terms) >= max_terms:
            break
    return terms


def _normalize_whitespace_and_citations(
    text: str,
    strip_citations: bool = True,
) -> tuple[str, int]:
    """Normalize line endings, harmless invisibles (keeping ZWJ/ZWNJ!), smart quotes, and AI citations."""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("\ufeff", "").replace("\u200b", "").replace("\u00a0", " ")
    cleaned = cleaned.replace("\t", " ")

    # Normalize fancy smart quotes & dashes gently
    cleaned = cleaned.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    cleaned = cleaned.replace("—", " - ").replace("–", "-")

    # Convert LaTeX math blocks to clean spoken text & unescape non-LaTeX Turndown brackets
    cleaned = convert_latex_and_unescape_brackets(cleaned)

    citations_removed = 0
    if strip_citations:
        def _count_and_strip(match: re.Match[str]) -> str:
            nonlocal citations_removed
            tokens = re.findall(r"\[[^\]]+\]|【[^】]+】", match.group(0))
            citations_removed += max(1, len(tokens))
            return ""

        cleaned = CITATION_RE.sub(_count_and_strip, cleaned)

    return cleaned, citations_removed


def clean_raw_text_preserving_markdown(
    text: str,
    strip_citations: bool = True,
) -> tuple[str, int]:
    """Clean invisible artifacts & AI citations while keeping Markdown block/inline markers intact for parser.py.

    Preserves `#` headings, `>` blockquotes, `---` dividers, `|` tables, ``` fences,
    `- [ ]` task lists, and `**bold**` / `<u>` emphasis markers, plus Nepali ZWJ/ZWNJ.
    """
    cleaned, citations_removed = _normalize_whitespace_and_citations(text, strip_citations=strip_citations)
    out_lines: list[str] = []
    in_fence = False
    for raw_line in cleaned.split("\n"):
        line = re.sub(r"[ ]{2,}", " ", raw_line).strip()
        if re.match(r"^(?:`{3,}|~{3,})", line):
            in_fence = not in_fence
            out_lines.append(line)
            continue
        if in_fence:
            out_lines.append(line)
            continue
        # Collapse stray space before punctuation caused by citation stripping (avoid altering divider/table)
        if not re.match(r"^(?:[-*_]{3,}|`{3,}|~{3,})", line) and "|" not in line:
            line = re.sub(r"\s+([.,।?!;:])", r"\1", line)
        # Split mid-line glued Question markers, GROUP headers, and lettered sub-part marks headings
        if line:
            split_block = _split_midline_questions_in_line(line)
            out_lines.extend(split_block.split("\n"))
        else:
            out_lines.append("")

    result = re.sub(r"\n{3,}", "\n\n", "\n".join(out_lines)).strip()
    return result, citations_removed


def clean_raw_text(text: str, strip_citations: bool = True) -> tuple[str, int]:
    """Clean raw pasted AI/study text (including Markdown decorators) while preserving Nepali Unicode ZWJ/ZWNJ.

    Returns (cleaned_text, citations_removed_count).
    """
    cleaned, citations_removed = _normalize_whitespace_and_citations(text, strip_citations=strip_citations)

    # Process line by line to clean markdown while keeping structure intact
    out_lines: list[str] = []
    for raw_line in cleaned.split("\n"):
        line = MD_HEADING_PREFIX_RE.sub("", raw_line)
        line = strip_inline_markdown(line)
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
        if "=" in nep or "+" in nep or "×" in nep:
            spoken_formula = (
                nep.replace("×", " गुणा ")
                .replace("+", " प्लस ")
                .replace("=", " बराबर ")
            )
            spoken_formula = re.sub(r"\s+", " ", spoken_formula).strip()
            return f"अङ्क विभाजन: {spoken_formula}"
        if "अङ्क" not in nep and "अंक" not in nep:
            return f"{nep} अङ्कको लागि"
        return f"{nep}को लागि"
    else:
        eng = to_ascii_digits(clean)
        eng = re.sub(r"अङ्क|अंक", "marks", eng)
        if "=" in eng or "+" in eng or "×" in eng:
            spoken_formula = (
                eng.replace("×", " times ")
                .replace("+", " plus ")
                .replace("=", " equals ")
            )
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
            return [LanguageSpan(lang="en", text=stripped)] if has_speakable_text(stripped) else []
        # Split on Devanagari runs, dropping punctuation-only spans like bare '।'
        spans: list[LanguageSpan] = []
        last = 0
        for m in re.finditer(r"[\u0900-\u097F][\u0900-\u097F\s०-९]*", stripped):
            before = stripped[last : m.start()].strip()
            if before and has_speakable_text(before):
                spans.append(LanguageSpan(lang="en", text=before))
            ne_part = m.group(0).strip()
            if ne_part and has_speakable_text(ne_part):
                spans.append(LanguageSpan(lang="ne", text=ne_part))
            last = m.end()
        tail = stripped[last:].strip()
        if tail and has_speakable_text(tail):
            spans.append(LanguageSpan(lang="en", text=tail))
        if spans:
            return spans
        return [LanguageSpan(lang="en", text=stripped)] if has_speakable_text(stripped) else []

    # Base language is Nepali ('ne')
    if not LATIN_RE.search(stripped):
        return [LanguageSpan(lang="ne", text=stripped)] if has_speakable_text(stripped) else []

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

    # Merge adjacent spans of the same language & same parenthetical flag, dropping punctuation-only spans (e.g. trailing '।')
    merged: list[LanguageSpan] = []
    for sp in spans:
        if not has_speakable_text(sp.text):
            continue
        if (
            merged
            and merged[-1].lang == sp.lang
            and merged[-1].is_parenthetical == sp.is_parenthetical
        ):
            merged[-1].text = f"{merged[-1].text} {sp.text}".strip()
        else:
            merged.append(sp)

    if merged:
        return merged
    return [LanguageSpan(lang="ne", text=stripped)] if has_speakable_text(stripped) else []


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
