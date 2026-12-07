"""Phase 1 tests: AI pre-cleaner, language detection, bilingual spans, and Q&A parser."""

from studywhisper.cleaner import clean_raw_text, detect_language, extract_marks, split_bilingual_spans
from studywhisper.models import ParseOptions
from studywhisper.parser import parse_document
from studywhisper.samples import ENGLISH_SAMPLE_QA, NEPALI_SAMPLE_QA


def test_clean_removes_ai_citations_but_keeps_marks_and_nepali_zwj():
    raw = "व्यक्तिगत बिक्री [1]। strategies [1][2]. Meaning [3 Marks]\nHeading [४ अङ्क]"
    cleaned, removed = clean_raw_text(raw, strip_citations=True)
    assert removed >= 3
    assert "[1]" not in cleaned
    assert "[2]" not in cleaned
    assert "[3 Marks]" in cleaned
    assert "[४ अङ्क]" in cleaned
    assert "बिक्री।" in cleaned
    assert "strategies." in cleaned


def test_nepali_sample_full_parse():
    doc = parse_document(NEPALI_SAMPLE_QA, ParseOptions(strip_citations=True))
    assert doc.primary_language == "ne"
    assert doc.citations_removed >= 12

    # First two blocks must be Question 1 and Answer Header
    assert doc.blocks[0].type == "question"
    assert doc.blocks[0].number_label == "१"
    assert doc.blocks[0].marks == "४+६=१०"
    assert doc.blocks[1].type == "answer_header"

    # Must detect the two major Nepali section headings with marks
    headings = [b for b in doc.blocks if b.type == "section_heading"]
    assert len(headings) == 2
    assert headings[0].marks == "४ अङ्क"
    assert headings[1].marks == "६ अङ्क"

    # Must detect BOTH inline "Label: Body" subpoints (3) AND next-line "Heading:\nParagraph" subpoints (4)
    subpoints = [b for b in doc.blocks if b.type == "subpoint"]
    assert len(subpoints) == 7
    inline_subpoints = [s for s in subpoints if not s.title_on_own_line]
    ownline_subpoints = [s for s in subpoints if s.title_on_own_line]
    assert len(inline_subpoints) == 3
    assert len(ownline_subpoints) == 4
    assert ownline_subpoints[0].title == "ग्राहक सम्बन्ध विकास (Developing customer relationship)"
    assert len(ownline_subpoints[0].sentences) == 2


def test_english_sample_full_parse():
    doc = parse_document(ENGLISH_SAMPLE_QA, ParseOptions(strip_citations=True))
    assert doc.primary_language == "en"
    assert doc.citations_removed >= 15

    assert doc.blocks[0].type == "question"
    assert doc.blocks[0].number_label == "1"
    assert doc.blocks[0].marks == "3+5+7=15"
    assert doc.blocks[1].type == "answer_header"

    # 3 numbered section headings with 3, 5, 7 marks
    headings = [b for b in doc.blocks if b.type == "section_heading"]
    assert len(headings) == 3
    assert [h.number_label for h in headings] == ["1", "2", "3"]
    assert [h.marks for h in headings] == ["3 Marks", "5 Marks", "7 Marks"]

    # 3 + 4 + 6 = 13 subpoints detected automatically from "Title: Body" AI paste!
    subpoints = [b for b in doc.blocks if b.type == "subpoint"]
    assert len(subpoints) == 13
    assert subpoints[0].title == "Purpose and Availability"
    assert subpoints[3].title == "Internal Record System"
    assert subpoints[-1].title == "Evaluation and Control"


def test_explicit_bullets_and_mixed_languages():
    mixed = """Q2. List three features:
Ans:
a. Fast speed: Saves time.
b) Easy use: Simple UI.
- Clear voice: Good for earphones.
क) पहिलो बुँदा: यो नेपाली वाक्य हो।"""
    doc = parse_document(mixed)
    subpoints = [b for b in doc.blocks if b.type == "subpoint"]
    assert len(subpoints) == 4
    assert [(s.bullet_type, s.number_label, s.language) for s in subpoints] == [
        ("letter", "a", "en"),
        ("letter", "b", "en"),
        ("dash", "-", "en"),
        ("nepali_letter", "क", "ne"),
    ]


def test_bilingual_inline_parenthetical_splitting():
    text = "व्यक्तिगत बिक्री (Personal Selling) भन्नाले प्रत्यक्ष (Face-to-face) भेटघाट हुन्छ।"
    assert detect_language(text) == "ne"
    spans = split_bilingual_spans(text, base_lang="ne")
    langs = [(s.lang, s.text, s.is_parenthetical) for s in spans]
    assert ("en", "Personal Selling", True) in langs
    assert ("en", "Face-to-face", True) in langs
    assert langs[0][0] == "ne"
