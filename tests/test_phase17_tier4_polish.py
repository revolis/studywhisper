"""Phase 17 Tier 4 tests: Sub-questions, duplicate Q disambiguation, pronunciation glossary, spell-it-out, cloud usage + circuit controls, and note archive/duplicate."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from studywhisper import config, providers, server, storage, synthesizer
from studywhisper.models import DictationSettings, QuestionSelection
from studywhisper.parser import parse_document
from studywhisper.questions import (
    group_blocks_into_questions,
    parse_question_expression_detailed,
    resolve_selection,
)


def test_subquestion_labels_and_duplicate_group_disambiguation():
    """Sub-questions (Q.No. 3(a), प्रश्न ३(क)) and duplicate Group A/B Q1s parse & resolve unambiguously."""
    exam_text = (
        "GROUP A - Short Questions [2 × 2 = 4 Marks]\n"
        "Q.No. 1. What is customer value? (2 Marks) Customer value compares benefits against costs.\n"
        "Q.No. 3(a) Define systematic risk. (2 Marks) Systematic risk affects the whole market.\n"
        "Q 3(b): Define unsystematic risk. (2 Marks) Unsystematic risk is firm-specific.\n\n"
        "GROUP B - Long Questions [2 × 10 = 20 Marks]\n"
        "Q.No. 1. Discuss capital budgeting techniques. (10 Marks) NPV and IRR evaluate long-term projects.\n"
        "प्रश्न ३(क): व्यक्तिगत विक्रय के हो? (५ अङ्क) व्यक्तिगत विक्रय प्रत्यक्ष संवाद प्रक्रिया हो।\n"
        "प्र.नं. ५(ख) बजार विभाजन के हो? (५ अङ्क) बजार विभाजनले ग्राहकलाई समूहमा बाँड्छ।\n"
    )
    doc = parse_document(exam_text)
    qs = group_blocks_into_questions(doc)

    assert len(qs) == 6
    assert [q.canonical_number for q in qs] == ["1", "3(a)", "3(b)", "1", "3(क)", "5(ख)"]
    assert qs[0].group_label == "Group A"
    assert qs[0].display_label == "GA·Q1"
    assert qs[3].group_label == "Group B"
    assert qs[3].display_label == "GB·Q1"
    # Unique sub-questions keep clean empty display_label
    assert qs[1].display_label == ""
    assert qs[2].display_label == ""
    assert qs[4].display_label == ""
    assert qs[5].display_label == ""

    # Expression resolution for duplicate group labels, occurrence shorthand, and sub-questions
    matched, invalid = parse_question_expression_detailed("GB·Q1, GA·Q1, 3a, ३(क)", qs)
    assert invalid == []
    assert [q.question_id for q in matched] == [qs[3].question_id, qs[0].question_id, qs[1].question_id, qs[4].question_id]

    # Un-grouped duplicate Q1s fall back cleanly to Q1 (#1) / Q1 (#2) and resolve via expression
    no_group_dups = (
        "Q1. First meaning of finance.\nAns: Finance studies money management.\n\n"
        "Q1. Second question about risk.\nAns: Risk measures return uncertainty.\n"
    )
    qs2 = group_blocks_into_questions(parse_document(no_group_dups))
    assert [q.display_label for q in qs2] == ["Q1 (#1)", "Q1 (#2)"]
    sel2 = resolve_selection(parse_document(no_group_dups), QuestionSelection(mode="custom", expression="Q1 (#2)"))
    assert [q.question_id for q in sel2.selected_questions] == ["q_002"]

    # Detect endpoint returns disambiguated matched_labels
    with TestClient(server.app) as client:
        r = client.post("/api/questions/detect", json={"text": exam_text, "expression": "GA·Q1, GB·Q1"})
        assert r.status_code == 200
        d = r.json()
        assert d["total_questions"] == 6
        assert d["matched_labels"] == ["GA·Q1", "GB·Q1"]
        assert d["matched_question_ids"] == [qs[0].question_id, qs[3].question_id]


@pytest.mark.asyncio
async def test_glossary_api_tts_substitution_and_spell_endpoint(tmp_path, monkeypatch):
    """Glossary CRUD persists alongside credentials, rewrites TTS text only, and /api/audio/spell spells terms clearly."""
    cfg_file = tmp_path / "config.json"
    clips_dir = tmp_path / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config, "CONFIG_FILE", cfg_file)
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)

    # Pre-seed an API key to confirm glossary saves never overwrite credentials
    config.save_credentials({"gemini_api_key": "AIza_keep_me_safe"})

    with TestClient(server.app) as client:
        g0 = client.get("/api/settings/glossary").json()
        assert g0["use_defaults"] is True
        assert g0["defaults"]["WACC"] == "W A C C"
        assert g0["defaults"]["MkIS"] == "M K I S"
        assert g0["custom"] == {}

        g1 = client.post(
            "/api/settings/glossary",
            json={"use_defaults": True, "custom": {"EBITDA": "E B I T D A", "NRB": "Nepal Rastra Bank"}},
        ).json()
        assert g1["custom"]["EBITDA"] == "E B I T D A"
        assert g1["custom"]["NRB"] == "Nepal Rastra Bank"
        # Existing credential must remain completely intact!
        assert config.load_credentials().gemini_api_key == "AIza_keep_me_safe"

    # Verify TTS substitution transforms acronyms cleanly without touching non-matching words ("missing")
    spoken_en = synthesizer.apply_pronunciation_glossary(
        "Compute WACC, MkIS, and EBITDA in Rs. 500 without missing details.",
        "en",
    )
    assert "W A C C" in spoken_en
    assert "M K I S" in spoken_en
    assert "E B I T D A" in spoken_en
    assert "Rupees 500" in spoken_en
    assert "missing" in spoken_en  # MIS must NOT match inside "missing"

    spoken_ne = synthesizer.apply_pronunciation_glossary("कुल लागत रू. ५०० हुन्छ।", "ne")
    assert "रुपैयाँ ५००" in spoken_ne

    # Changing custom glossary changes cache key for transformed text immediately
    cfg_tts = DictationSettings()
    key_before, _ = synthesizer._span_cache_key_and_path(
        text="Compute EBITDA today", lang="en", provider="edge", voice="en-IN-NeerjaNeural",
        settings=cfg_tts, rate_scale=0.90, volume_db=0.0, is_cue=False,
    )
    config.save_glossary({"EBITDA": "Ee-bit-dah"}, use_defaults=True)
    key_after, _ = synthesizer._span_cache_key_and_path(
        text="Compute EBITDA today", lang="en", provider="edge", voice="en-IN-NeerjaNeural",
        settings=cfg_tts, rate_scale=0.90, volume_db=0.0, is_cue=False,
    )
    assert key_before != key_after

    # Test format_text_for_spelling + POST /api/audio/spell (mocked synth)
    sp_single, sp_lang = synthesizer.format_text_for_spelling("WACC", "en")
    assert sp_single == "W, A, C, C" and sp_lang == "en"
    sp_phrase, _ = synthesizer.format_text_for_spelling("What is oligopoly pricing?", "en")
    assert "o, l, i, g, o, p, o, l, y" in sp_phrase.lower()
    sp_ne, sp_ne_lang = synthesizer.format_text_for_spelling("बजारीकरण", "ne")
    assert sp_ne_lang == "ne" and "ब" in sp_ne and "," in sp_ne

    fake_mp3 = tmp_path / "spell_fake.mp3"
    fake_mp3.write_bytes(b"ID3" + b"\x44" * 512)
    captured_spell: dict[str, Any] = {}

    async def fake_synth_span(**kwargs):
        captured_spell.update(kwargs)
        return fake_mp3

    monkeypatch.setattr(server, "synthesize_span_cached", fake_synth_span)
    with TestClient(server.app) as client:
        r_spell = client.post("/api/audio/spell", json={"text": "Retailing", "language": "en"})
        assert r_spell.status_code == 200
        assert r_spell.headers["content-type"].startswith("audio/mpeg")
        assert captured_spell["text"] == "R, e, t, a, i, l, i, n, g"
        assert captured_spell["rate_scale"] == 0.82
        assert client.post("/api/audio/spell", json={"text": "   ---  ", "language": "en"}).status_code == 400


def test_provider_usage_tracking_and_failover_circuit_endpoints(tmp_path, monkeypatch):
    """provider_usage records fresh TTS chars/clips/failovers and /api/providers/reset-failover resets circuit cleanly."""
    db_file = tmp_path / "usage.db"
    monkeypatch.setattr(storage, "DB_FILE", db_file)
    storage.init_db()
    providers.edge_failover_circuit.reset()

    storage.record_provider_usage("edge", 1200, is_failover=False)
    storage.record_provider_usage("edge", 300, is_failover=False)
    storage.record_provider_usage("azure", 25000, is_failover=True)
    providers.edge_failover_circuit.trip("Edge 503 test")

    try:
        with TestClient(server.app) as client:
            u = client.get("/api/providers/usage").json()
            assert len(u["month"]) == 7
            by_p = {item["provider"]: item for item in u["providers"]}
            assert by_p["edge"]["chars_count"] == 1500
            assert by_p["edge"]["clips_count"] == 2
            assert by_p["edge"]["est_cost_usd"] == 0.0
            assert by_p["azure"]["chars_count"] == 25000
            assert by_p["azure"]["failover_count"] == 1
            assert by_p["azure"]["est_cost_usd"] == 0.4

            assert u["edge_circuit"]["is_open"] is True
            assert u["edge_circuit"]["cooldown_remaining_sec"] > 0
            assert u["edge_circuit"]["recent_failures"] >= 1

            reset_r = client.post("/api/providers/reset-failover").json()
            assert reset_r["ok"] is True
            assert reset_r["edge_circuit"]["is_open"] is False
            assert reset_r["edge_circuit"]["cooldown_remaining_sec"] == 0.0
    finally:
        providers.edge_failover_circuit.reset()


def test_note_archive_meta_and_duplicate_lifecycle(tmp_path, monkeypatch):
    """Archiving preserves ready script & unpins cleanly; duplicating clones content/settings with fresh progress."""
    db_file = tmp_path / "lifecycle.db"
    monkeypatch.setattr(storage, "DB_FILE", db_file)
    storage.init_db()

    with TestClient(server.app) as client:
        orig = client.post(
            "/api/library",
            json={
                "title": "Marketing Revision",
                "raw_text": "Q1. What is product mix?\nAns: Product mix is the set of all product lines.",
                "language": "en",
                "category": "Revision",
                "color": "blue",
                "pinned": True,
            },
        ).json()
        nid = orig["id"]
        assert orig["archived"] is False

        # Generate + mark progress
        gen = client.post(f"/api/library/{nid}/generate", json={"prewarm_audio": False}).json()
        assert gen["note"]["script_status"] == "ready"
        client.patch(
            f"/api/library/{nid}/study-progress",
            json={"last_event_index": 8, "completed_question_ids": ["q_001"], "flagged_question_ids": ["q_001"]},
        )

        # Archive note -> unpins automatically, preserves script_status == "ready"
        arch = client.patch(f"/api/library/{nid}/meta", json={"archived": True}).json()
        assert arch["archived"] is True
        assert arch["pinned"] is False
        assert arch["script_status"] == "ready"

        # Restore from archive
        unarch = client.patch(f"/api/library/{nid}/meta", json={"archived": False}).json()
        assert unarch["archived"] is False
        assert unarch["script_status"] == "ready"

        # Duplicate note -> "(Copy)", same raw_text/category/color, fresh progress & not_generated
        dup_r = client.post(f"/api/library/{nid}/duplicate")
        assert dup_r.status_code == 200
        dup = dup_r.json()
        assert dup["id"] != nid
        assert dup["title"] == "Marketing Revision (Copy)"
        assert dup["raw_text"] == orig["raw_text"]
        assert dup["category"] == "Revision"
        assert dup["color"] == "blue"
        assert dup["pinned"] is False
        assert dup["archived"] is False
        assert dup["last_event_index"] == 0
        assert dup["completed_question_ids"] == []
        assert dup["flagged_question_ids"] == []
        assert dup["script_status"] == "not_generated"

        # Unknown note returns 404
        assert client.post("/api/library/no_such_note_xyz/duplicate").status_code == 404
