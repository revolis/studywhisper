"""Phase 5 tests: Multi-question detection, start-from, custom ordered queues, jump bounds, API, and subset MP3 export."""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from studywhisper.config import EXPORTS_DIR
from studywhisper.models import DictationSettings, ParseOptions, QuestionSelection
from studywhisper.parser import parse_document
from studywhisper.questions import (
    format_question_label,
    group_blocks_into_questions,
    parse_question_expression,
    parse_question_expression_detailed,
    resolve_selection,
)
from studywhisper.samples import MULTI_QUESTION_SET_SAMPLE
from studywhisper.server import app
from studywhisper.timeline import build_timeline_from_text


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_parser_multi_question_variants_english_and_nepali():
    """All EN & NE question header variants parse cleanly with or without Ans: lines and blank lines."""
    raw = """Q1. What is Planning?
Planning sets organizational goals and actions.

Q2: What is Organizing?
Ans: Organizing allocates resources to achieve plans.

Q.3 What is Staffing?
Ans:
Staffing recruits and trains capable people.

Q 4: What is Directing?

Directing guides employees toward targets.

Q No. 5: What is Controlling? [3 Marks]
Ans. Controlling measures actual performance against standards.

Q.No.6. What is Coordination?
Coordination harmonizes team efforts.

Question 7: What is Decision Making?
Decision making selects the best alternative.

प्रश्न ८: व्यवस्थापन भनेको के हो? [२ अङ्क]
उत्तर:
व्यवस्थापन भन्नाले स्रोतहरूको प्रभावकारी परिचालन हो।

प्रश्न १३. बजार विभाजन (Market Segmentation) भन्नाले के बुझिन्छ? [५ अङ्क]
बजार विभाजनले ठूलो बजारलाई सानो समूहमा बाँड्छ।

प्र.नं. १४: सञ्चारको महत्व लेख्नुहोस्।
प्र.नं. १४ उत्तर: सञ्चारले सङ्गठनमा स्पष्टता ल्याउँछ।

Q15:
What is Leadership? [4 Marks]
Ans:
Leadership inspires people to reach common goals."""

    doc = parse_document(raw)
    questions = group_blocks_into_questions(doc)
    assert len(questions) == 11
    assert [q.canonical_number for q in questions] == [
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7",
        "8",
        "13",
        "14",
        "15",
    ]
    assert [q.language for q in questions] == [
        "en",
        "en",
        "en",
        "en",
        "en",
        "en",
        "en",
        "ne",
        "ne",
        "ne",
        "en",
    ]
    # Every question group should capture its question block + answer block(s)
    for q in questions:
        assert len(q.block_ids) >= 2, f"Question {q.canonical_number} missing answer blocks"
        assert len(q.title_preview) <= 90

    q13 = next(q for q in questions if q.canonical_number == "13")
    assert q13.number_label == "१३"
    assert q13.marks == "५ अङ्क"
    assert format_question_label(q13.language, q13.number_label) == "प्रश्न १३"

    q15 = next(q for q in questions if q.canonical_number == "15")
    assert "Leadership" in q15.title_preview
    assert q15.marks == "4 Marks"


def test_15_question_sample_detection_en_and_ne():
    """Built-in MULTI_QUESTION_SET_SAMPLE cleanly detects all 15 EN + NE questions."""
    doc = parse_document(MULTI_QUESTION_SET_SAMPLE, ParseOptions(strip_citations=True))
    questions = group_blocks_into_questions(doc)
    assert len(questions) == 15
    assert [q.order_index for q in questions] == list(range(15))
    assert [q.question_id for q in questions] == [f"q_{i:03d}" for i in range(1, 16)]
    assert [q.canonical_number for q in questions] == [str(i) for i in range(1, 16)]

    # Verify bilingual mix (English + Nepali questions present)
    langs = {q.language for q in questions}
    assert langs == {"en", "ne"}
    assert questions[3].number_label == "४" and questions[3].language == "ne"
    assert questions[6].number_label == "७" and questions[6].language == "ne"
    assert questions[12].number_label == "13" and questions[12].language == "en"
    assert all(len(q.title_preview) <= 90 for q in questions)


def test_parse_question_expression_lists_ranges_open_ended_and_custom_order():
    doc = parse_document(MULTI_QUESTION_SET_SAMPLE)
    available = group_blocks_into_questions(doc)

    # Comma / space / Q-prefix / Nepali digits lists
    for expr in ("5, 7, 13", "5 7 13", "Q5, Q7, Q13", "५, ७, १३", "प्रश्न ५, प्र.नं. ७, Q No. 13"):
        res = parse_question_expression(expr, available)
        assert [q.canonical_number for q in res] == ["5", "7", "13"], f"Failed expr: {expr}"

    # Arbitrary custom order (must NOT sort!)
    res_order = parse_question_expression("11, 6", available)
    assert [q.canonical_number for q in res_order] == ["11", "6"]

    # Range + extra item
    res_range = parse_question_expression("3-6, 13", available)
    assert [q.canonical_number for q in res_range] == ["3", "4", "5", "6", "13"]

    # Open-ended starts
    assert [q.canonical_number for q in parse_question_expression("from 3", available)] == [
        str(i) for i in range(3, 16)
    ]
    assert [q.canonical_number for q in parse_question_expression("3+", available)] == [
        str(i) for i in range(3, 16)
    ]
    assert [q.canonical_number for q in parse_question_expression("q13+", available)] == ["13", "14", "15"]
    assert [q.canonical_number for q in parse_question_expression("from १३", available)] == ["13", "14", "15"]

    # Deduplication preserving exact requested order
    res_dedup = parse_question_expression("5, 7, 5, 3-6, 7", available)
    assert [q.canonical_number for q in res_dedup] == ["5", "7", "3", "4", "6"]

    # Invalid tokens cleanly reported without failing valid matches
    matched, invalid = parse_question_expression_detailed("5, 99, foo, 13", available)
    assert [q.canonical_number for q in matched] == ["5", "13"]
    assert invalid == ["99", "foo"]


def test_resolve_selection_from_mode_english_and_nepali():
    # Test "from Q3" and "from Q13" on 15-question sample
    doc = parse_document(MULTI_QUESTION_SET_SAMPLE)

    sel_from_3 = resolve_selection(doc, QuestionSelection(mode="from", start_question="3"))
    assert [q.canonical_number for q in sel_from_3.selected_questions] == [str(i) for i in range(3, 16)]

    sel_from_13 = resolve_selection(doc, QuestionSelection(mode="from", start_question="Q13"))
    assert [q.canonical_number for q in sel_from_13.selected_questions] == ["13", "14", "15"]

    # Match by question_id and Nepali numeral on a Nepali-numbered Q&A set containing प्रश्न १३
    nepali_set = """प्रश्न १: पहिलो प्रश्न?
उत्तर: पहिलो उत्तर हो।

प्रश्न १२: बाह्रौं प्रश्न?
उत्तर: बाह्रौं उत्तर हो।

प्रश्न १३: तेह्रौं प्रश्न? [५ अङ्क]
उत्तर: तेह्रौं उत्तर हो।

प्रश्न १४: चौधौं प्रश्न?
उत्तर: चौधौं उत्तर हो।"""
    ne_doc = parse_document(nepali_set)

    for start_val in ("प्रश्न १३", "१३", "13", "q_003"):
        sel_ne = resolve_selection(ne_doc, QuestionSelection(mode="from", start_question=start_val))
        assert [q.canonical_number for q in sel_ne.selected_questions] == ["13", "14"], (
            f"Failed start_question={start_val!r}"
        )

    # Invalid selection falls back cleanly without crashing
    sel_bad = resolve_selection(ne_doc, QuestionSelection(mode="from", start_question="99"))
    assert sel_bad.used_fallback is True
    assert len(sel_bad.selected_questions) == 4
    assert sel_bad.invalid_tokens == ["99"]


def test_timeline_exact_event_indices_and_question_metadata():
    """Verify exact start/end event indices, question_id/question_label tagging, and all_questions bounds."""
    # 1. Custom ordered queue: 11, 6
    cfg_11_6 = DictationSettings(
        study_mode="direct_chunk",
        soft_auto_repeat=False,
        question_selection=QuestionSelection(mode="custom", expression="11, 6"),
    )
    tl = build_timeline_from_text(MULTI_QUESTION_SET_SAMPLE, cfg_11_6)

    assert len(tl.all_questions) == 15
    assert [q.canonical_number for q in tl.active_questions] == ["11", "6"]
    assert tl.active_question_ids == ["q_011", "q_006"]

    q11, q6 = tl.active_questions
    assert q11.start_event_index == 0
    assert q11.end_event_index > q11.start_event_index
    assert q6.start_event_index == q11.end_event_index + 1
    assert q6.end_event_index > q6.start_event_index
    assert q11.chunk_count > 0 and q11.estimated_sec > 0
    assert q6.chunk_count > 0 and q6.estimated_sec > 0

    # Every event inside [start_event_index, end_event_index] must match question_id & question_label
    for q in tl.active_questions:
        expected_label = format_question_label(q.language, q.number_label)
        slice_events = tl.events[q.start_event_index : q.end_event_index + 1]
        assert len(slice_events) > 0
        assert slice_events[0].kind == "chime" and slice_events[0].chime_name == "question"
        for ev in slice_events:
            assert ev.question_id == q.question_id
            assert ev.question_label == expected_label
            assert tl.events[ev.index].id == ev.id

    # In all_questions: active entries have matching bounds, excluded entries have -1 / -1
    all_by_id = {q.question_id: q for q in tl.all_questions}
    assert all_by_id["q_011"].start_event_index == q11.start_event_index
    assert all_by_id["q_011"].end_event_index == q11.end_event_index
    assert all_by_id["q_006"].start_event_index == q6.start_event_index
    assert all_by_id["q_006"].end_event_index == q6.end_event_index
    for q in tl.all_questions:
        if q.question_id not in {"q_011", "q_006"}:
            assert q.start_event_index == -1
            assert q.end_event_index == -1
            assert q.chunk_count > 0
            assert q.estimated_sec > 0

    # 2. Custom selected_questions list (empty expression) with mixed EN + NE ("5, 7, 13")
    cfg_list = DictationSettings(
        study_mode="direct_chunk",
        soft_auto_repeat=False,
        question_selection=QuestionSelection(
            mode="custom",
            expression="",
            selected_questions=["q_005", "q_007", "q_013"],
        ),
    )
    tl_list = build_timeline_from_text(MULTI_QUESTION_SET_SAMPLE, cfg_list)
    assert tl_list.active_question_ids == ["q_005", "q_007", "q_013"]
    q7_active = tl_list.active_questions[1]
    assert q7_active.language == "ne"
    assert tl_list.events[q7_active.start_event_index].question_label == "प्रश्न ७"


def test_api_samples_detect_and_filtered_timeline(client: TestClient):
    # 1. GET /api/samples exposes multi_question_set
    samples_resp = client.get("/api/samples").json()
    sample_ids = [s["id"] for s in samples_resp["samples"]]
    assert "multi_question_set" in sample_ids
    mq_sample = next(s for s in samples_resp["samples"] if s["id"] == "multi_question_set")
    assert "15-Question" in mq_sample["title"]

    # 2. POST /api/questions/detect with empty expression returns all 15 questions
    det_all = client.post(
        "/api/questions/detect",
        json={"text": MULTI_QUESTION_SET_SAMPLE, "parse": {}, "expression": ""},
    )
    assert det_all.status_code == 200
    body_all = det_all.json()
    assert body_all["total_questions"] == 15
    assert len(body_all["questions"]) == 15
    assert len(body_all["matched_question_ids"]) == 15
    assert body_all["invalid_tokens"] == []
    assert all(q["estimated_sec"] > 0 for q in body_all["questions"])

    # 3. POST /api/questions/detect with custom expression + invalid token
    det_expr = client.post(
        "/api/questions/detect",
        json={"text": MULTI_QUESTION_SET_SAMPLE, "parse": {}, "expression": "5, 7, 13, 99"},
    )
    assert det_expr.status_code == 200
    body_expr = det_expr.json()
    assert body_expr["total_questions"] == 15
    assert body_expr["matched_question_ids"] == ["q_005", "q_007", "q_013"]
    assert body_expr["matched_labels"] == ["Q5", "प्रश्न ७", "Q13"]
    assert body_expr["invalid_tokens"] == ["99"]

    # 4. POST /api/questions/detect with range expression "3-6, 13"
    det_range = client.post(
        "/api/questions/detect",
        json={"text": MULTI_QUESTION_SET_SAMPLE, "parse": {}, "expression": "3-6, 13"},
    ).json()
    assert det_range["matched_question_ids"] == ["q_003", "q_004", "q_005", "q_006", "q_013"]
    assert det_range["invalid_tokens"] == []

    # 5. POST /api/timeline honors mode="from" and mode="custom"
    tl_full = client.post("/api/timeline", json={"text": MULTI_QUESTION_SET_SAMPLE}).json()
    tl_from_13 = client.post(
        "/api/timeline",
        json={
            "text": MULTI_QUESTION_SET_SAMPLE,
            "settings": {
                "question_selection": {"mode": "from", "start_question": "13"},
            },
        },
    ).json()
    assert len(tl_from_13["all_questions"]) == 15
    assert tl_from_13["active_question_ids"] == ["q_013", "q_014", "q_015"]
    assert len(tl_from_13["events"]) < len(tl_full["events"])
    assert tl_from_13["events"][0]["question_id"] == "q_013"
    assert tl_from_13["events"][0]["question_label"] == "Q13"

    tl_custom = client.post(
        "/api/timeline",
        json={
            "text": MULTI_QUESTION_SET_SAMPLE,
            "settings": {
                "question_selection": {"mode": "custom", "expression": "11, 6"},
            },
        },
    ).json()
    assert tl_custom["active_question_ids"] == ["q_011", "q_006"]
    assert tl_custom["events"][0]["question_id"] == "q_011"
    q6_entry = tl_custom["active_questions"][1]
    assert tl_custom["events"][q6_entry["start_event_index"]]["question_id"] == "q_006"


def test_api_subset_offline_mp3_export(client: TestClient):
    """Offline MP3 export honors question_selection and exports only the requested subset."""
    full_tl = client.post(
        "/api/timeline",
        json={
            "text": MULTI_QUESTION_SET_SAMPLE,
            "settings": {"study_mode": "direct_chunk", "soft_auto_repeat": False},
        },
    ).json()
    full_playable = sum(1 for e in full_tl["events"] if e["kind"] != "pause")

    start = client.post(
        "/api/export/start",
        json={
            "text": MULTI_QUESTION_SET_SAMPLE,
            "title": "Phase5_Subset_Q5_Q13",
            "settings": {
                "study_mode": "direct_chunk",
                "soft_auto_repeat": False,
                "question_selection": {
                    "mode": "custom",
                    "expression": "5, 13",
                },
            },
        },
    )
    assert start.status_code == 200
    job = start.json()
    assert job["active_question_ids"] == ["q_005", "q_013"]
    assert job["active_question_count"] == 2
    assert job["total_question_count"] == 15
    assert 0 < job["total"] < full_playable // 3

    job_id = job["job_id"]
    status = job
    for _ in range(120):
        status = client.get(f"/api/export/status/{job_id}").json()
        if status["status"] in ("completed", "failed"):
            break
        time.sleep(0.5)

    assert status["status"] == "completed", f"Subset export failed: {status.get('error')}"
    assert status["size_bytes"] > 30_000

    dl = client.get(status["download_url"])
    assert dl.status_code == 200
    assert dl.headers["content-type"] == "audio/mpeg"
    assert len(dl.content) == status["size_bytes"]

    # Clean up generated test export MP3
    (EXPORTS_DIR / status["filename"]).unlink(missing_ok=True)
