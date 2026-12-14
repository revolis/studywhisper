"""Phase 11 tests: Circular wrap-around start-from & non-repeating custom continuation ordering."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from studywhisper.models import DictationSettings, QuestionSelection
from studywhisper.parser import parse_document
from studywhisper.questions import resolve_selection
from studywhisper.server import app
from studywhisper.timeline import build_timeline_from_text

NEPALI_DIGITS = str.maketrans("0123456789", "०१२३४५६७८९")


def _build_18_question_bilingual_set() -> str:
    """Generate an 18-question EN + NE Q&A exam set matching the user's exact 18-Q scenario."""
    blocks: list[str] = []
    for i in range(1, 19):
        if i in (4, 9, 12, 17):
            num_ne = str(i).translate(NEPALI_DIGITS)
            blocks.append(
                f"प्रश्न {num_ne}: बजारशास्त्र विषयको प्रश्न नम्बर {num_ne} स्पष्ट पार्नुहोस्।\n"
                f"उत्तर: प्रश्न नम्बर {num_ne} को संक्षिप्त र स्पष्ट उत्तर यहाँ लेखिएको छ।"
            )
        else:
            blocks.append(
                f"Q{i}. Explain key concept number {i} in marketing management.\n"
                f"Ans: Concept number {i} helps managers make clear strategic decisions."
            )
    return "\n\n".join(blocks)


EIGHTEEN_Q_SET = _build_18_question_bilingual_set()


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def test_from_mode_circular_wrap_around_18_questions():
    """Selecting Q11 out of 18 with wrap_around=True plays Q11..Q18 then wraps Q1..Q10 with zero duplicates."""
    doc = parse_document(EIGHTEEN_Q_SET)

    # 1. Start from Q11 with wrap_around=True -> Q11..Q18, Q1..Q10
    res_wrap = resolve_selection(
        doc,
        QuestionSelection(mode="from", start_question="11", wrap_around=True),
    )
    nums = [q.canonical_number for q in res_wrap.selected_questions]
    expected = [str(i) for i in range(11, 19)] + [str(i) for i in range(1, 11)]
    assert nums == expected
    assert len(nums) == 18
    assert len(set(nums)) == 18
    assert res_wrap.used_fallback is False
    assert res_wrap.invalid_tokens == []

    # 2. Start from Q11 with wrap_around=False -> Q11..Q18 only (8 Qs)
    res_no_wrap = resolve_selection(
        doc,
        QuestionSelection(mode="from", start_question="11", wrap_around=False),
    )
    assert [q.canonical_number for q in res_no_wrap.selected_questions] == [
        str(i) for i in range(11, 19)
    ]

    # 3. Start from Q1 with wrap_around=True -> Q1..Q18 (no duplicate wrap)
    res_q1 = resolve_selection(
        doc,
        QuestionSelection(mode="from", start_question="1", wrap_around=True),
    )
    assert [q.canonical_number for q in res_q1.selected_questions] == [str(i) for i in range(1, 19)]

    # 4. Start from last question Q18 with wrap_around=True -> Q18, Q1..Q17
    res_q18 = resolve_selection(
        doc,
        QuestionSelection(mode="from", start_question="Q18", wrap_around=True),
    )
    assert [q.canonical_number for q in res_q18.selected_questions] == ["18"] + [
        str(i) for i in range(1, 18)
    ]


def test_custom_random_4_questions_only_vs_non_repeating_continuation():
    """Custom random picks (12, 17, 9, 3) support 'Only 4 Qs' OR non-repeating continuation from any Q#."""
    doc = parse_document(EIGHTEEN_Q_SET)

    # 1. Only the 4 selected questions (continue_after_custom=False)
    res_only_4 = resolve_selection(
        doc,
        QuestionSelection(
            mode="custom",
            expression="12, 17, 9, 3",
            continue_after_custom=False,
        ),
    )
    assert [q.canonical_number for q in res_only_4.selected_questions] == ["12", "17", "9", "3"]

    # 2. Continue after the 4 selected starting from default Q1 -> never repeats 12, 17, 9, 3!
    res_cont_q1 = resolve_selection(
        doc,
        QuestionSelection(
            mode="custom",
            expression="12, 17, 9, 3",
            continue_after_custom=True,
            continue_from=None,
        ),
    )
    nums_q1 = [q.canonical_number for q in res_cont_q1.selected_questions]
    expected_q1 = ["12", "17", "9", "3"] + [
        str(i) for i in range(1, 19) if i not in {12, 17, 9, 3}
    ]
    assert nums_q1 == expected_q1
    assert len(nums_q1) == 18
    assert len(set(nums_q1)) == 18

    # 3. Continue after the 4 selected starting from Q15 -> wraps around cleanly with zero repeats!
    res_cont_q15 = resolve_selection(
        doc,
        QuestionSelection(
            mode="custom",
            expression="12, 17, 9, 3",
            continue_after_custom=True,
            continue_from="15",
        ),
    )
    nums_q15 = [q.canonical_number for q in res_cont_q15.selected_questions]
    expected_q15 = ["12", "17", "9", "3", "15", "16", "18", "1", "2", "4", "5", "6", "7", "8", "10", "11", "13", "14"]
    assert nums_q15 == expected_q15
    assert len(nums_q15) == 18
    assert len(set(nums_q15)) == 18

    # 4. Selected via question_ids + Nepali numeral continue_from pointing at an already-spoken Q (१२ -> skips 12!)
    res_cont_already = resolve_selection(
        doc,
        QuestionSelection(
            mode="custom",
            selected_questions=["q_012", "q_017", "q_009", "q_003"],
            continue_after_custom=True,
            continue_from="१२",
        ),
    )
    nums_already = [q.canonical_number for q in res_cont_already.selected_questions]
    expected_already = ["12", "17", "9", "3", "13", "14", "15", "16", "18", "1", "2", "4", "5", "6", "7", "8", "10", "11"]
    assert nums_already == expected_already
    assert len(nums_already) == 18
    assert len(set(nums_already)) == 18


def test_timeline_and_api_bounds_for_wrap_around_and_custom_continuation(client: TestClient):
    """TimelineBuilder and POST /api/timeline produce contiguous, duplicate-free event bounds."""
    # Wrap-around timeline via build_timeline_from_text
    tl_wrap = build_timeline_from_text(
        EIGHTEEN_Q_SET,
        DictationSettings(
            study_mode="direct_chunk",
            chunk_repeat_count=1,
            question_selection=QuestionSelection(
                mode="from",
                start_question="11",
                wrap_around=True,
            ),
        ),
    )
    assert len(tl_wrap.all_questions) == 18
    assert len(tl_wrap.active_questions) == 18
    assert [q.canonical_number for q in tl_wrap.active_questions] == (
        [str(i) for i in range(11, 19)] + [str(i) for i in range(1, 11)]
    )
    assert tl_wrap.active_questions[0].start_event_index == 0
    for idx in range(1, len(tl_wrap.active_questions)):
        prev_q = tl_wrap.active_questions[idx - 1]
        cur_q = tl_wrap.active_questions[idx]
        assert cur_q.start_event_index == prev_q.end_event_index + 1
        assert tl_wrap.events[cur_q.start_event_index].question_id == cur_q.question_id

    # POST /api/timeline with wrap_around=True
    resp_wrap = client.post(
        "/api/timeline",
        json={
            "text": EIGHTEEN_Q_SET,
            "settings": {
                "study_mode": "direct_chunk",
                "chunk_repeat_count": 1,
                "question_selection": {
                    "mode": "from",
                    "start_question": "11",
                    "wrap_around": True,
                },
            },
        },
    )
    assert resp_wrap.status_code == 200
    body_wrap = resp_wrap.json()
    assert body_wrap["active_question_ids"][:3] == ["q_011", "q_012", "q_013"]
    assert body_wrap["active_question_ids"][7:10] == ["q_018", "q_001", "q_002"]
    assert body_wrap["active_question_ids"][-1] == "q_010"
    assert len(body_wrap["active_question_ids"]) == 18

    # POST /api/timeline with custom 4 + non-repeating continuation from Q6
    resp_cont = client.post(
        "/api/timeline",
        json={
            "text": EIGHTEEN_Q_SET,
            "settings": {
                "study_mode": "direct_chunk",
                "chunk_repeat_count": 1,
                "question_selection": {
                    "mode": "custom",
                    "expression": "12, 17, 9, 3",
                    "continue_after_custom": True,
                    "continue_from": "6",
                },
            },
        },
    )
    assert resp_cont.status_code == 200
    body_cont = resp_cont.json()
    expected_ids = [
        f"q_{n:03d}"
        for n in [12, 17, 9, 3, 6, 7, 8, 10, 11, 13, 14, 15, 16, 18, 1, 2, 4, 5]
    ]
    assert body_cont["active_question_ids"] == expected_ids
    assert len(set(body_cont["active_question_ids"])) == 18
    assert body_cont["events"][0]["question_id"] == "q_012"
