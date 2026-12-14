"""Phase 12 tests: Rich Markdown (.md) & AI copy-paste structural parser + smart EN/NE voice guidance."""

from __future__ import annotations

from fastapi.testclient import TestClient

from studywhisper.cleaner import clean_raw_text
from studywhisper.models import DictationSettings
from studywhisper.parser import parse_document
from studywhisper.questions import group_blocks_into_questions
from studywhisper.server import app
from studywhisper.timeline import build_timeline_from_text

FORBIDDEN_SPOKEN_MARKDOWN = ("*", "#", ">", "|", "`", "~~", "<u>", "</u>", "<mark>", "</mark>", "---")


def _assert_no_raw_markdown_spoken(events) -> None:
    for ev in events:
        if ev.kind == "pause":
            continue
        for sym in FORBIDDEN_SPOKEN_MARKDOWN:
            assert sym not in ev.text, f"Raw Markdown symbol {sym!r} leaked into spoken event: {ev.text!r}"


def test_markdown_headings_en_ne_and_question_detection():
    """ATX headings (#/##/###/####) set heading_level cleanly and still detect Q&A headers."""
    md = """# Marketing Management

## Q1: What is Market Segmentation? [5 Marks]
### Ans:
## Meaning of Segmentation
Market segmentation divides buyers into clear groups.

### Key Benefits
It improves targeting efficiency.

#### Deep Note
Focused campaigns save budget.

# नेपाली बजारशास्त्र
## प्रश्न २: व्यक्तिगत बिक्री भनेको के हो? [४ अङ्क]
### उत्तर:
### मुख्य विशेषता
प्रत्यक्ष भेटघाट हुन्छ।"""

    doc = parse_document(md)
    questions = group_blocks_into_questions(doc)
    assert len(questions) == 2
    assert [q.canonical_number for q in questions] == ["1", "2"]
    assert [q.language for q in questions] == ["en", "ne"]

    headings = [b for b in doc.blocks if b.type == "section_heading"]
    assert [(h.title, h.heading_level, h.language) for h in headings] == [
        ("Marketing Management", 1, "en"),
        ("Meaning of Segmentation", 2, "en"),
        ("Key Benefits", 3, "en"),
        ("Deep Note", 3, "en"),
        ("नेपाली बजारशास्त्र", 1, "ne"),
        ("मुख्य विशेषता", 3, "ne"),
    ]

    # Verify concise bilingual voice cues
    tl_concise = build_timeline_from_text(md, DictationSettings(cue_style="concise", study_mode="direct_chunk"))
    cue_texts = [e.text for e in tl_concise.events if e.kind == "cue"]
    assert "Main heading." in cue_texts
    assert "Heading." in cue_texts
    assert "Subheading." in cue_texts
    assert "मुख्य शीर्षक।" in cue_texts
    assert "उपशीर्षक।" in cue_texts
    _assert_no_raw_markdown_spoken(tl_concise.events)

    # Verify guided bilingual voice cues
    tl_guided = build_timeline_from_text(md, DictationSettings(cue_style="guided", study_mode="direct_chunk"))
    guided_cues = [e.text for e in tl_guided.events if e.kind == "cue"]
    assert "Main heading. Write and underline." in guided_cues
    assert "Subheading. Write on a new line." in guided_cues
    assert "मुख्य शीर्षक लेख्नुहोस् र रेखांकित गर्नुहोस्।" in guided_cues
    assert "नयाँ लाइनमा उपशीर्षक लेख्नुहोस्।" in guided_cues
    _assert_no_raw_markdown_spoken(tl_guided.events)


def test_inline_markdown_stripped_zero_raw_symbols_and_preserves_zwj_and_snake_case():
    """Inline Markdown & HTML tags strip cleanly while preserving Nepali ZWJ/ZWNJ and snake_case."""
    zwj = "\u200d"
    zwnj = "\u200c"
    nep_zwj_word = f"प्र{zwj}यत्{zwnj}न"
    md = (
        f"Study **bold term**, *italic note*, _under italic_, ~~old strike~~, "
        f"<u>underlined concept</u>, <mark>key highlight</mark>, `snake_case_var`, "
        f"[Official Guide](https://example.com/study), ![Flow Diagram](https://example.com/fig.png), "
        f"and escaped \\*star\\* \\#hash.\n\n"
        f"नेपालीमा **{nep_zwj_word}** र *महत्त्वपूर्ण* अवधारणा बुझ्नुपर्छ [1]।"
    )

    cleaned, removed = clean_raw_text(md, strip_citations=True)
    assert removed == 1
    assert "snake_case_var" in cleaned
    assert nep_zwj_word in cleaned
    assert "Official Guide" in cleaned
    assert "https://example.com" not in cleaned
    for sym in ("*", "#", "`", "~~", "<u>", "<mark>"):
        assert sym not in cleaned

    tl = build_timeline_from_text(md, DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1))
    _assert_no_raw_markdown_spoken(tl.events)
    all_spoken = " ".join(e.text for e in tl.events if e.kind == "chunk")
    assert "snake_case_var" in all_spoken
    assert "Official Guide" in all_spoken
    assert "Flow Diagram" in all_spoken
    assert nep_zwj_word in all_spoken


def test_blockquotes_dividers_task_lists_code_blocks_and_tables_en_ne():
    """Blockquotes, horizontal rules, task lists, fenced code blocks, and EN/NE tables parse & voice cleanly."""
    md = """# Study Summary

> Marketing focuses on **creating value**.
> Customer satisfaction builds loyalty.

---

- [ ] Review pricing strategies.
- [x] Practice: Solve past exam questions.

```
Profit = Revenue - Cost
ROI = Net Profit * 100
```

| Basis | Advertising | Personal Selling |
| --- | --- | --- |
| Communication | One-way mass message | Two-way face-to-face |
| Cost | Lower per viewer | Higher per contact |

---

# नेपाली सारांश

> व्यक्तिगत बिक्रीले **ग्राहक विश्वास** बढाउँछ।

---

```
नाफा = आम्दानी - खर्च
```

| आधार | मूल्य |
| --- | --- |
| विवरण | उच्च लागत |"""

    doc = parse_document(md)
    types = [b.type for b in doc.blocks]
    assert "blockquote" in types
    assert "divider" in types
    assert "subpoint" in types
    assert "code_block" in types
    assert "table_row" in types

    # Blockquotes merged cleanly
    bqs = [b for b in doc.blocks if b.type == "blockquote"]
    assert len(bqs) == 2
    assert "creating value" in bqs[0].clean_text and "builds loyalty" in bqs[0].clean_text
    assert bqs[0].language == "en"
    assert bqs[1].language == "ne"

    # Task list items parsed as dash subpoints without checkboxes
    tasks = [b for b in doc.blocks if b.type == "subpoint" and b.bullet_type == "dash"]
    assert len(tasks) == 2
    assert "[ ]" not in tasks[0].clean_text and "[x]" not in tasks[1].clean_text
    assert tasks[1].title == "Practice"

    # Tables skip separator rows and pair Header: Cell cleanly with zero literal '|'
    rows = [b for b in doc.blocks if b.type == "table_row"]
    assert len(rows) == 3
    assert "Basis: Communication." in rows[0].clean_text
    assert "Advertising: One-way mass message." in rows[0].clean_text
    assert "आधार: विवरण।" in rows[2].clean_text
    assert "मूल्य: उच्च लागत।" in rows[2].clean_text
    assert all("|" not in r.clean_text and "---" not in r.clean_text for r in rows)

    # Fenced code blocks parsed cleanly without backticks or raw '*'
    codes = [b for b in doc.blocks if b.type == "code_block"]
    assert len(codes) == 2
    assert "Profit = Revenue - Cost" in codes[0].sentences[0]
    assert "times" in codes[0].sentences[1]
    assert "*" not in codes[0].clean_text and "`" not in codes[0].clean_text

    # Build timeline and verify all EN & NE structural voice cues and ZERO raw Markdown symbols
    tl = build_timeline_from_text(md, DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1))
    _assert_no_raw_markdown_spoken(tl.events)
    cues = [e.text for e in tl.events if e.kind == "cue"]
    assert "Important note." in cues
    assert "महत्त्वपूर्ण बुँदा।" in cues
    assert "Next section." in cues
    assert "अर्को खण्ड।" in cues
    assert "Table row 1." in cues
    assert "Table row 2." in cues
    assert "तालिका पङ्क्ति १।" in cues
    assert "Formula or note block." in cues
    assert "सूत्र वा विशेष खण्ड।" in cues


def test_announce_emphasis_off_by_default_and_on_emits_underline_cues():
    """announce_emphasis defaults to False (unchanged timelines) and emits EN/NE underline cues (max 3) when True."""
    md = """The **marketing mix** balances <u>price elasticity</u>, **brand equity**, and **channel reach** in exams.

नेपाली बजारमा **व्यक्तिगत बिक्री** र <u>ग्राहक सम्बन्ध</u> अत्यन्तै महत्त्वपूर्ण छन्।"""

    doc = parse_document(md)
    assert doc.blocks[0].emphasized_terms == [
        "marketing mix",
        "price elasticity",
        "brand equity",
        "channel reach",
    ]
    assert doc.blocks[1].emphasized_terms == ["व्यक्तिगत बिक्री", "ग्राहक सम्बन्ध"]

    # Default announce_emphasis=False emits zero underline cues
    cfg_off = DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1)
    assert cfg_off.announce_emphasis is False
    tl_off = build_timeline_from_text(md, cfg_off)
    assert not any("Underline key terms" in e.text or "रेखांकित गर्ने मुख्य शब्द" in e.text for e in tl_off.events)

    # announce_emphasis=True emits concise cues capped to 3 terms per block
    cfg_on = DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1, announce_emphasis=True)
    tl_on = build_timeline_from_text(md, cfg_on)
    cues_on = [e.text for e in tl_on.events if e.kind == "cue"]
    assert "Underline key terms: marketing mix, price elasticity, brand equity." in cues_on
    assert "रेखांकित गर्ने मुख्य शब्द: व्यक्तिगत बिक्री, ग्राहक सम्बन्ध।" in cues_on
    _assert_no_raw_markdown_spoken(tl_on.events)


def test_plain_ai_multi_paragraph_paste_and_api_timeline():
    """Plain AI multi-paragraph paste and rich Markdown both work end-to-end via POST /api/timeline."""
    plain_ai = """4. Economic conditions

Economic factors such as inflation, income levels, and interest rates directly shape consumer demand.

During inflation, household purchasing power declines and buyers prioritize essential products.

5. Government policies

Government policies regulate taxation, licensing, and fair market competition."""

    doc = parse_document(plain_ai)
    assert [(b.type, b.number_label, b.title) for b in doc.blocks] == [
        ("section_heading", "4", "Economic conditions"),
        ("paragraph", None, None),
        ("paragraph", None, None),
        ("section_heading", "5", "Government policies"),
        ("paragraph", None, None),
    ]

    tl = build_timeline_from_text(plain_ai, DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1))
    cues = [e.text for e in tl.events if e.kind == "cue"]
    assert "Heading 4." in cues
    assert "Heading 5." in cues
    assert "New paragraph." in cues

    # Full API test with Markdown + announce_emphasis=True
    rich_md = """# Exam Revision

## Q1. What is **Strategic Planning**?
Ans:
> **Strategic planning** sets long-term direction for an organization.

---

| Stage | Purpose |
| --- | --- |
| Formulation | Define **mission** and goals |"""

    with TestClient(app) as client:
        resp = client.post(
            "/api/timeline",
            json={
                "text": rich_md,
                "settings": {
                    "study_mode": "direct_chunk",
                    "chunk_repeat_count": 1,
                    "announce_emphasis": True,
                },
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["settings"]["announce_emphasis"] is True
        block_types = {b["type"] for b in data["document"]["blocks"]}
        assert {"section_heading", "question", "answer_header", "blockquote", "divider", "table_row"} <= block_types
        assert len(data["all_questions"]) == 1

        spoken_texts = [e["text"] for e in data["events"] if e["kind"] != "pause"]
        for txt in spoken_texts:
            for sym in FORBIDDEN_SPOKEN_MARKDOWN:
                assert sym not in txt, f"Raw Markdown {sym!r} in API event: {txt!r}"
        assert any("Underline key terms: Strategic planning." == t for t in spoken_texts)
