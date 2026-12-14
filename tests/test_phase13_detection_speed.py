"""Phase 13 tests: Glued/mid-line Q&A detection, LaTeX cleanup, soft-repeat audio reuse, and async generation API."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx
import pytest

from studywhisper import audio, server, storage, synthesizer
from studywhisper.models import DictationEvent, DictationSettings, LanguageSpan
from studywhisper.parser import parse_document
from studywhisper.questions import group_blocks_into_questions
from studywhisper.samples import MULTI_QUESTION_SET_SAMPLE
from studywhisper.timeline import build_timeline_from_text

# Realistic 19-question glued exam paste mirroring real-world AI/Turndown copy-paste bugs
GLUED_19Q_EXAM_PASTE = (
    r"GROUP A – Brief Answer Questions \[10 × 2 = 20 Marks\] Q.No. 1. What is customer value? (2 Marks) "
    "Customer value refers to the difference between total customer benefits and total customer costs.\n\n"
    "Customer Value = Total Benefits - Total Costs Q.No. 2. What do you know about customer satisfaction? (2 Marks) "
    "Customer satisfaction measures how well perceived performance meets expectations.\n\n"
    "- If performance exceeds expectations, the customer is delighted. Q.No. 3. Point out the components of the microenvironment. (2 Marks) "
    "The microenvironment consists of forces close to the firm.\n"
    "1. Company\n2. Suppliers\n3. Competitors\n4. Customers\n5. Intermediaries\n"
    "6. Publics Q.No. 4. Write the meaning of the marketing information system. (2 Marks) "
    "A Marketing Information System collects, analyzes, and distributes timely marketing data for managers. "
    "Q.No. 5. What is social media marketing? (2 Marks) "
    "Social media marketing promotes products and builds engagement across social platforms.\n\n"
    "Platforms include Facebook and YouTube. Q.No. 6. Give the meaning of brand equity. (2 Marks) "
    "Brand equity is the added value a brand name gives to a product.\n\n"
    "Strong brands earn customer loyalty. Q.No. 7. What is target profit pricing? (2 Marks) "
    "Target profit pricing sets a price to achieve a desired profit at an expected sales volume. "
    r"\[ \\text{Price}=\\frac{\\text{Total Cost}+\\text{Target Profit}}{\\text{Expected Sales Units}} \]"
    "\n\n"
    "Q.No. 8. Give the meaning of retailing. (2 Marks) "
    "Retailing includes all activities involved in selling goods directly to final consumers.\n\n"
    "Examples include supermarkets and online stores. Q.No. 9. What are the differences between advertising and publicity? (2 Marks) "
    "Advertising is paid promotion by an identified sponsor while publicity is unpaid media coverage.\n\n"
    "Q.No. 10. Give the meaning of integrated marketing communication. (2 Marks) "
    "IMC coordinates promotional tools to deliver a clear and consistent brand message.\n\n"
    r"GROUP B – Descriptive Answer Questions \[5 × 10 = 50 Marks\]"
    "\n\n"
    "In the examination, attempt any five questions. All six questions are answered below. "
    "Q.No. 11. Discuss the demographic environment of Nepal. (10 Marks) "
    "Meaning of demographic environment: Demography studies human population size, density, and age distribution.\n\n"
    "Q.No. 12. Describe the consumer buying decision process. (10 Marks) "
    "The process begins with need recognition and ends with post-purchase evaluation.\n\n"
    "Q.No. 13. Discuss the new product development process. (10 Marks) "
    "New product development systematically creates and launches improved products.\n\n"
    "Q.No. 14. Explain the requirements for effective market segmentation. (10 Marks) "
    "Segments should be measurable, accessible, substantial, and actionable.\n\n"
    "Q.No. 15. Describe the external factors affecting pricing decisions. (10 Marks) "
    "Demand, competition, economic conditions, and government regulations shape prices.\n\n"
    "Q.No. 16. Explain the concept and objectives of promotion. (10 Marks) "
    "Promotion informs, persuades, and reminds target buyers about offerings.\n\n"
    r"GROUP C – Analytical Answer Questions \[2 × 15 = 30 Marks\]"
    "\n\n"
    "Attempt any two questions. Each question follows a 5+10 marks allocation. "
    "Q.No. 17. What is marketing? Differentiate between production concept and product concept. (5+10 Marks) "
    "A. Meaning of marketing (5 Marks) Marketing is a social and managerial process of creating customer value.\n\n"
    "5. Goal-oriented process: Marketing drives growth and profitability. "
    "B. Differences between production concept and product concept (10 Marks) "
    "Production concept focuses on affordability and availability.\n\n"
    "Q.No. 18. What is service? Explain the marketing strategies for service firms. (5+10 Marks) "
    "A. Meaning of service (5 Marks) A service is an intangible activity offered to satisfy customer needs.\n\n"
    "B. Marketing strategies for service firms (10 Marks) Service firms rely on internal and interactive marketing.\n\n"
    "Q.No. 19. What is marketing logistics? Describe the major logistics functions. (5+10 Marks) "
    "A. Meaning of marketing logistics (5 Marks) Marketing logistics controls the physical flow of goods.\n\n"
    "Typical physical flow runs from suppliers to final consumers. B. Major functions of marketing logistics (10 Marks)\n"
    "1. Order processing: Capturing and fulfilling customer orders rapidly.\n"
)


def test_glued_midline_19_questions_subparts_and_latex_cleanup():
    """All 19/19 glued questions, sub-part headings, GROUP headers, and LaTeX formulas parse cleanly."""
    doc = parse_document(GLUED_19Q_EXAM_PASTE)
    questions = group_blocks_into_questions(doc)

    assert len(questions) == 19
    assert [q.canonical_number for q in questions] == [str(n) for n in range(1, 20)]

    # Every question must have extracted marks, concise title (answer NOT swallowed), and separate answer blocks
    for q in questions:
        assert q.marks is not None and "Marks" in q.marks
        assert len(q.block_ids) >= 2, f"Q{q.canonical_number} swallowed its answer into the question block"
        assert "refers to" not in q.title_preview.lower()
        assert "a. meaning" not in q.title_preview.lower()

    assert questions[0].title_preview == "What is customer value?"
    assert questions[3].title_preview == "Write the meaning of the marketing information system."
    assert questions[4].title_preview == "What is social media marketing?"
    assert questions[16].marks == "5+10 Marks"

    # GROUP A/B/C and glued A./B. sub-parts must be parsed as clean section_heading blocks
    headings = [b for b in doc.blocks if b.type == "section_heading"]
    heading_titles = [b.clean_text for b in headings]
    assert any("GROUP A" in t for t in heading_titles)
    assert any("GROUP B" in t for t in heading_titles)
    assert any("GROUP C" in t for t in heading_titles)
    assert any(b.number_label == "A" and b.clean_text == "Meaning of marketing" and b.marks == "5 Marks" for b in headings)
    assert any(
        b.number_label == "B"
        and "Differences between production concept and product concept" in b.clean_text
        and b.marks == "10 Marks"
        for b in headings
    )
    assert any(
        b.number_label == "B" and b.clean_text == "Major functions of marketing logistics" and b.marks == "10 Marks"
        for b in headings
    )

    # LaTeX formula must become natural spoken English with ZERO raw backslash commands or escaped brackets
    all_clean = "\n".join(b.clean_text for b in doc.blocks)
    assert "Price equals Total Cost plus Target Profit divided by Expected Sales Units" in all_clean
    for forbidden in ("\\text", "\\frac", "\\[", "\\]", "\\\\"):
        assert forbidden not in all_clean


def test_nepali_inline_qa_question_split_and_prose_reference_guards():
    """Inline Nepali Q&A, bare '?' glued answers, multi-part prompts, and prose refs all behave cleanly."""
    sample = (
        "प्रश्न १: बजारीकरण भनेको के हो? उत्तर: बजारीकरण भनेको ग्राहकको आवश्यकता पहिचान गरी पूरा गर्ने प्रक्रिया हो।\n"
        "यो व्यापारको आधार हो। प्र.नं. २: बजार विभाजन के हो? (५ अङ्क) बजार विभाजनले ग्राहकलाई समान समूहमा बाँड्छ।\n"
        "प्रश्न ३: व्यक्तिगत विक्रय भनेको के हो? नेपाली बजारीकरणमा यसको सान्दर्भिकताको बारेमा चर्चा गर्नुहोस्। (४+६=१०)\n"
        "उत्तर: व्यक्तिगत विक्रय प्रत्यक्ष संवादमा आधारित हुन्छ।\n"
        "Q4. What is inflation? Explain its major causes.\n"
        "Ans: Inflation is a sustained rise in the general price level. As noted in Q.No. 1. and see Question 2: above, prices matter.\n"
        "Q5. What is liquidity? Liquidity refers to how quickly an asset can be converted into cash without losing market value.\n"
    )
    doc = parse_document(sample)
    questions = group_blocks_into_questions(doc)

    # Exactly 5 real questions (prose refs "in Q.No. 1." and "see Question 2:" must NOT spawn bogus questions)
    assert len(questions) == 5
    assert [q.canonical_number for q in questions] == ["1", "2", "3", "4", "5"]

    # Q1 split cleanly before "उत्तर:"
    q1_blk = next(b for b in doc.blocks if b.id == questions[0].block_ids[0])
    assert q1_blk.clean_text == "बजारीकरण भनेको के हो?"
    assert len(questions[0].block_ids) >= 2

    # Q2 split mid-line and after "(५ अङ्क)"
    q2_blk = next(b for b in doc.blocks if b.id == questions[1].block_ids[0])
    assert q2_blk.clean_text == "बजार विभाजन के हो?"
    assert q2_blk.marks == "५ अङ्क"
    assert len(questions[1].block_ids) >= 2

    # Q3 kept its two-sentence Nepali SOV question intact
    q3_blk = next(b for b in doc.blocks if b.id == questions[2].block_ids[0])
    assert "चर्चा गर्नुहोस्" in q3_blk.clean_text
    assert q3_blk.marks == "४+६=१०"

    # Q4 kept "Explain its major causes." inside the question (not falsely split after '?')
    q4_blk = next(b for b in doc.blocks if b.id == questions[3].block_ids[0])
    assert "Explain its major causes." in q4_blk.clean_text

    # Q5 split glued declarative answer cleanly after '?'
    q5_blk = next(b for b in doc.blocks if b.id == questions[4].block_ids[0])
    assert q5_blk.clean_text == "What is liquidity?"
    assert len(questions[4].block_ids) >= 2


def test_soft_repeat_audio_key_reuse_concurrency_and_disk_cache_lookup(tmp_path, monkeypatch):
    """chunk_repeat reuses parent chunk's audio_key, cuts unique clips >= 35%, and disk-cache checks work in 0ms."""
    tl = build_timeline_from_text(
        MULTI_QUESTION_SET_SAMPLE,
        DictationSettings(chunk_repeat_count=3),
    )
    playable = [e for e in tl.events if e.kind != "pause"]
    chunks = [e for e in playable if e.kind == "chunk"]
    repeats = [e for e in playable if e.kind == "chunk_repeat"]
    assert len(chunks) > 30
    assert len(repeats) > 60

    chunk_keys_by_text = {(c.language, c.text): c.audio_key for c in chunks}
    for rep in repeats:
        assert rep.volume_db == -1.8
        assert rep.rate_scale == tl.settings.dictation_rate
        assert rep.audio_key == chunk_keys_by_text[(rep.language, rep.text)]

    # Measure reduction compared to legacy separate-repeat synthesis
    unique_now = len({e.audio_key for e in playable})
    legacy_keys = {
        (e.kind, e.language, e.text, round(e.rate_scale, 2), round(e.volume_db, 1))
        for e in playable
    }
    reduction_ratio = 1.0 - (unique_now / len(legacy_keys))
    assert reduction_ratio >= 0.35, f"Expected >= 35% clip reduction, got {reduction_ratio:.1%}"

    # Provider-adaptive safe concurrency levels
    assert synthesizer.safe_concurrency_for_provider("edge") == 12
    assert synthesizer.safe_concurrency_for_provider("azure") == 10
    assert synthesizer.safe_concurrency_for_provider("aws") == 10
    assert synthesizer.safe_concurrency_for_provider("gemini") == 4

    # Instant disk cache check: chunk & chunk_repeat resolve to the exact same cached MP3 file
    clips_dir = tmp_path / "clips"
    chimes_dir = tmp_path / "chimes"
    clips_dir.mkdir(parents=True, exist_ok=True)
    chimes_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)
    monkeypatch.setattr(synthesizer, "CHIMES_DIR", chimes_dir)

    cfg = DictationSettings(provider="edge", voice_en="en-IN-NeerjaNeural")
    ev_chunk = DictationEvent(
        id="evt_c1",
        index=0,
        kind="chunk",
        language="en",
        text="Customer value drives loyalty",
        spans=[LanguageSpan(lang="en", text="Customer value drives loyalty")],
        rate_scale=0.90,
        volume_db=0.0,
    )
    ev_repeat = ev_chunk.model_copy(
        update={"id": "evt_r1", "kind": "chunk_repeat", "volume_db": -1.8}
    )

    assert synthesizer.is_event_audio_cached(ev_chunk, cfg) is False
    assert synthesizer.is_event_audio_cached(ev_repeat, cfg) is False

    _, expected_mp3 = synthesizer._span_cache_key_and_path(
        text="Customer value drives loyalty",
        lang="en",
        provider="edge",
        voice="en-IN-NeerjaNeural",
        settings=cfg,
        rate_scale=0.90,
        volume_db=0.0,
        is_cue=False,
    )
    expected_mp3.write_bytes(b"ID3" + b"\x00" * 512)

    assert synthesizer.is_event_audio_cached(ev_chunk, cfg) is True
    assert synthesizer.is_event_audio_cached(ev_repeat, cfg) is True
    assert synthesizer.get_event_cached_clip_path(ev_repeat, cfg) == expected_mp3


def test_stitch_sequence_supports_soft_repeat_volume(tmp_path, monkeypatch):
    """Offline MP3 stitcher supports ('clip_vol', (Path, -1.8)) alongside ('clip', Path) without extra TTS."""
    chimes_dir = tmp_path / "chimes"
    chimes_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(audio, "CHIMES_DIR", chimes_dir)

    chime_mp3 = audio.get_chime_mp3("dictate", bitrate="96k")
    out_mp3 = tmp_path / "soft_repeat_export.mp3"
    audio.stitch_sequence_to_mp3(
        [
            ("clip", chime_mp3),
            ("silence", 0.15),
            ("clip_vol", (chime_mp3, -1.8)),
        ],
        out_mp3,
        title="Soft Repeat Export Test",
        bitrate="96k",
    )
    assert out_mp3.exists() and out_mp3.stat().st_size > 800


@pytest.mark.asyncio
async def test_async_generate_start_poll_cache_hits_and_cancel(tmp_path, monkeypatch):
    """Async tracked generation API reports live progress/ETA, hits instant cache on 2nd run, and cancels cleanly."""
    # Isolate DB and audio cache dirs completely so user's real library & clips are untouched
    db_file = tmp_path / "phase13_test.db"
    clips_dir = tmp_path / "clips"
    chimes_dir = tmp_path / "chimes"
    clips_dir.mkdir(parents=True, exist_ok=True)
    chimes_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(storage, "DB_FILE", db_file)
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)
    monkeypatch.setattr(synthesizer, "CHIMES_DIR", chimes_dir)
    monkeypatch.setattr(server, "CLIPS_DIR", clips_dir)
    monkeypatch.setattr(server, "CHIMES_DIR", chimes_dir)
    storage.init_db()
    server.GENERATE_JOBS.clear()

    def _target_cache_file(ev: DictationEvent, cfg: DictationSettings) -> Path:
        bitrate = synthesizer.bitrate_for_settings(cfg)
        if ev.kind == "chime":
            suffix = "" if bitrate == "96k" else f"_{bitrate}"
            return chimes_dir / f"chime_{ev.chime_name}{suffix}.mp3"
        spans = ev.spans or [LanguageSpan(lang=ev.language, text=ev.text.strip())]
        is_cue = ev.kind in ("cue", "punctuation")
        eff_vol = 0.0 if ev.kind == "chunk_repeat" else ev.volume_db
        part_paths: list[Path] = []
        for sp in spans:
            prov, voice = synthesizer._resolve_provider_and_voice(sp.lang, cfg)
            _, sp_path = synthesizer._span_cache_key_and_path(
                text=sp.text,
                lang=sp.lang,
                provider=prov,
                voice=voice,
                settings=cfg,
                rate_scale=ev.rate_scale,
                volume_db=eff_vol,
                is_cue=is_cue,
            )
            sp_path.write_bytes(b"ID3" + b"\x11" * 320)
            part_paths.append(sp_path)
        if len(part_paths) == 1:
            return part_paths[0]
        parts_sig = ";".join(p.name for p in part_paths)
        ev_key = synthesizer._cache_key("ev2", cfg.audio_quality, bitrate, parts_sig)
        ev_mp3 = clips_dir / f"ev_{ev_key}.mp3"
        ev_mp3.write_bytes(b"ID3" + b"\x22" * 420)
        return ev_mp3

    synth_calls = 0
    delay_sec = 0.005

    async def fake_synth_event_meta(
        ev: DictationEvent,
        cfg: DictationSettings,
        creds: Any = None,
    ) -> tuple[Path, str, bool]:
        nonlocal synth_calls
        await asyncio.sleep(delay_sec)
        synth_calls += 1
        p = _target_cache_file(ev, cfg)
        if not p.exists():
            p.write_bytes(b"ID3" + b"\x33" * 300)
        return p, "edge", False

    monkeypatch.setattr(server, "synthesize_event_audio_meta", fake_synth_event_meta)

    sample_note_text = (
        "GROUP A - Short Questions [2 × 2 = 4 Marks] "
        "Q.No. 1. What is capital budgeting? (2 Marks) Capital budgeting evaluates long-term investment projects. "
        "Q.No. 2. What is working capital? (2 Marks) Working capital funds day-to-day business operations."
    )

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 1. Create note in isolated library
        created = await client.post(
            "/api/library",
            json={"title": "Finance Async Test", "raw_text": sample_note_text, "language": "en"},
        )
        assert created.status_code == 200
        note_id = created.json()["id"]

        # 2. First async generation run -> polls cleanly to 100% completed
        started = await client.post(
            f"/api/library/{note_id}/generate/start",
            json={"prewarm_audio": True},
        )
        assert started.status_code == 200
        s_data = started.json()
        assert s_data["ok"] is True
        assert s_data["note_id"] == note_id
        assert s_data["question_count"] == 2
        assert s_data["total"] > 0
        assert s_data["cached_hits"] == 0
        job_id = s_data["job_id"]

        final_status = s_data
        for _ in range(120):
            if final_status["status"] in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0.02)
            polled = await client.get(f"/api/generate/status/{job_id}")
            assert polled.status_code == 200
            final_status = polled.json()

        assert final_status["status"] == "completed"
        assert final_status["percent"] == 100
        assert final_status["done"] == final_status["total"]
        assert final_status["synthesized"] == final_status["total"]
        assert final_status["eta_sec"] == 0.0
        assert final_status["total_bytes"] > 0
        assert final_status["note"]["script_status"] == "ready"
        assert final_status["note"]["question_count"] == 2
        assert len(final_status["timeline"]["all_questions"]) == 2
        assert synth_calls == final_status["total"]

        # 3. Second async generation run -> instant 100% cache hit, ZERO network synthesis calls!
        calls_before_second = synth_calls
        second = await client.post(
            f"/api/library/{note_id}/generate/start",
            json={"prewarm_audio": True},
        )
        assert second.status_code == 200
        sec_data = second.json()
        assert sec_data["ok"] is True
        assert sec_data["status"] == "completed"
        assert sec_data["percent"] == 100
        assert sec_data["cached_hits"] == sec_data["total"]
        assert sec_data["synthesized"] == 0
        assert sec_data["eta_sec"] == 0.0
        assert sec_data["timeline"] is not None
        assert synth_calls == calls_before_second

        # 4. Mid-flight cancellation halts cleanly while keeping already-cached clips intact
        delay_sec = 0.08
        created2 = await client.post(
            "/api/library",
            json={
                "title": "Cancel Test Note",
                "raw_text": (
                    "Q1. What is portfolio diversification? (5 Marks) "
                    "Portfolio diversification spreads investments across uncorrelated asset classes to reduce unsystematic risk. "
                    "Q2. What is systematic risk? (5 Marks) "
                    "Systematic risk reflects market-wide macroeconomic shocks affecting nearly all securities simultaneously."
                ),
                "language": "en",
            },
        )
        assert created2.status_code == 200
        nid2 = created2.json()["id"]

        started2 = await client.post(
            f"/api/library/{nid2}/generate/start",
            json={"prewarm_audio": True},
        )
        assert started2.status_code == 200
        s2 = started2.json()
        assert s2["status"] == "running"
        job_id_2 = s2["job_id"]

        cancelled = await client.post(f"/api/generate/cancel/{job_id_2}")
        assert cancelled.status_code == 200
        c_data = cancelled.json()
        assert c_data["ok"] is True
        assert c_data["status"] == "cancelled"

        # Allow task cancellation cleanup to settle and verify status stays cancelled
        await asyncio.sleep(0.05)
        after_cancel = await client.get(f"/api/generate/status/{job_id_2}")
        assert after_cancel.status_code == 200
        assert after_cancel.json()["status"] == "cancelled"

        # 5. Unknown job IDs return clean 404
        assert (await client.get("/api/generate/status/gen_missing_123")).status_code == 404
        assert (await client.post("/api/generate/cancel/gen_missing_123")).status_code == 404


@pytest.mark.asyncio
async def test_tiptap_unescaped_latex_and_symbol_only_tts_guard(monkeypatch):
    """TipTap-unescaped '[ \\text{...}=\\frac{...}{...} ]', bare LaTeX, and symbol-only chunks never break TTS."""
    raw = (
        "Q1. What is target profit pricing? (2 Marks) "
        "Target profit pricing sets price to earn a desired return. "
        r"[ \text{Price}=\frac{\text{Total Cost}+\text{Target Profit}}{\text{Expected Sales Units}} ]"
        "\n\n"
        r"Also remember bare formula: \text{ROI} = \frac{\text{Net Profit}}{\text{Cost}}."
        "\n\n"
        "[ ] — = / ..."
    )
    doc = parse_document(raw)
    all_clean = "\n".join(b.clean_text for b in doc.blocks)
    assert "Price equals Total Cost plus Target Profit divided by Expected Sales Units" in all_clean
    assert "ROI equals Net Profit divided by Cost" in all_clean
    assert "\\text" not in all_clean
    assert "\\frac" not in all_clean

    # Every emitted spoken event in the timeline MUST contain speakable EN/NE alphanumeric chars
    tl = build_timeline_from_text(raw, DictationSettings())
    spoken_events = [e for e in tl.events if e.kind not in ("pause", "chime")]
    assert len(spoken_events) > 0
    for ev in spoken_events:
        assert synthesizer.SPEAKABLE_CHAR_RE.search(ev.text), f"Unspeakable event leaked: {ev!r}"
        for sp in ev.spans:
            assert synthesizer.SPEAKABLE_CHAR_RE.search(sp.text), f"Unspeakable span leaked: {sp!r}"

    # Belt-and-suspenders: synthesizer itself never invokes TTS providers on symbol-only events
    provider_called = False

    async def fail_if_called(*_args, **_kwargs):
        nonlocal provider_called
        provider_called = True
        raise AssertionError("TTS provider must not be called for symbol-only events")

    monkeypatch.setattr(synthesizer, "synthesize_raw_clip", fail_if_called)
    sym_ev = DictationEvent(
        id="evt_sym",
        index=0,
        kind="chunk",
        language="en",
        text="]",
        spans=[LanguageSpan(lang="en", text="]")],
    )
    path, prov, did_fb = await synthesizer.synthesize_event_audio_meta(sym_ev, DictationSettings())
    assert path is None and prov == "" and did_fb is False
    assert provider_called is False


@pytest.mark.asyncio
async def test_nepali_danda_after_parenthetical_never_sent_to_tts(tmp_path, monkeypatch):
    """Trailing Devanagari danda ('।', '॥') after '(English)' is never synthesized as a standalone span."""
    from studywhisper.cleaner import has_speakable_text, split_bilingual_spans

    assert has_speakable_text("।") is False
    assert has_speakable_text("॥") is False
    assert has_speakable_text("बजारीकरण") is True

    spans = split_bilingual_spans("बजारीकरण (Marketing)।", base_lang="ne")
    assert [(s.lang, s.text) for s in spans] == [("ne", "बजारीकरण"), ("en", "Marketing")]

    tl = build_timeline_from_text(
        "प्रश्न १: व्यक्तिगत बिक्री के हो? (४ अङ्क) उत्तर: यो प्रत्यक्ष संवाद प्रक्रिया हो (Marketing)।",
        DictationSettings(),
    )
    for ev in tl.events:
        if ev.kind in ("pause", "chime"):
            continue
        assert has_speakable_text(ev.text), f"Non-speakable event text: {ev!r}"
        for sp in ev.spans:
            assert has_speakable_text(sp.text), f"Punctuation-only span leaked: {sp!r}"

    # Even if a legacy event explicitly contains ('ne', '।'), synthesizer filters it before calling TTS!
    clips_dir = tmp_path / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(synthesizer, "CLIPS_DIR", clips_dir)

    synthesized_texts: list[str] = []

    async def fake_span_meta(text: str, lang, **_kwargs):
        synthesized_texts.append(text)
        out = clips_dir / f"fake_{len(synthesized_texts)}.mp3"
        out.write_bytes(b"ID3" + b"\x00" * 300)
        return out, "edge", False

    def fake_join(part_paths, out_mp3, *_args):
        out_mp3.write_bytes(b"ID3" + b"\x00" * 400)
        return out_mp3

    monkeypatch.setattr(synthesizer, "synthesize_span_cached_meta", fake_span_meta)
    monkeypatch.setattr(synthesizer, "join_clips_with_micro_gap", fake_join)

    legacy_ev = DictationEvent(
        id="evt_legacy_danda",
        index=0,
        kind="understand",
        language="ne",
        text="बजारीकरण (Marketing)।",
        spans=[
            LanguageSpan(lang="ne", text="बजारीकरण"),
            LanguageSpan(lang="en", text="Marketing", is_parenthetical=True),
            LanguageSpan(lang="ne", text="।"),
        ],
    )
    out_path, _, _ = await synthesizer.synthesize_event_audio_meta(legacy_ev, DictationSettings())
    assert out_path is not None and out_path.exists()
    assert synthesized_texts == ["बजारीकरण", "Marketing"]
    assert "।" not in synthesized_texts


def test_answer_only_and_zero_space_glued_questions():
    """Answer-only Q.No. entries with zero spaces before/after markers and stray mid-line ## parse cleanly."""
    messy = (
        "## Q.No. 1.Customer value refers to the difference between the total benefits received by a customer "
        "from a product or service and the total costs incurred in obtaining it. It represents the customer's "
        "overall assessment of the worth of a product.\n\n"
        "Customer Value = Total Customer Benefits − Total Customer Costs## Q.No. 2.Customer satisfaction refers "
        "to the degree to which the perceived performance of a product or service meets or exceeds customer expectations.\n\n"
        "- If performance is below expectations, the customer is dissatisfied.\n"
        "- If performance exceeds expectations, the customer is delighted.## Q.No. 3.The microenvironment consists "
        "of forces close to an organization that directly affect its ability to serve customers.\n\n"
        "1. The company\n"
        "6. PublicsQ.No. 4.A Marketing Information System (MkIS) is an organized system of people, equipment and "
        "procedures designed to collect and distribute marketing information.Q.No. 5.Retailing refers to all "
        "business activities involved in selling goods and services directly to final consumers.\n\n"
        "प्रश्न ६:व्यक्तिगत बिक्री भन्नाले सम्भाव्य ग्राहकसँग प्रत्यक्ष भेटेर कुराकानी गर्ने कार्यलाई बुझाउँछ।"
    )

    doc = parse_document(messy)
    qs = group_blocks_into_questions(doc)
    assert [q.canonical_number for q in qs] == ["1", "2", "3", "4", "5", "6"]

    # Every answer-only question block should keep clean_text='' and separate its answer into following blocks
    q_blocks = [b for b in doc.blocks if b.type == "question"]
    assert len(q_blocks) == 6
    for qb in q_blocks:
        assert qb.clean_text == "", f"Answer-only Q{qb.number_label} swallowed answer into question block"

    # Every QuestionEntry still gets a helpful answer preview for Launch Prompt / Jump Q#
    assert qs[0].title_preview.startswith("Customer value refers to")
    assert qs[1].title_preview.startswith("Customer satisfaction refers to")
    assert qs[2].title_preview.startswith("The microenvironment consists")
    assert qs[3].title_preview.startswith("A Marketing Information System")
    assert qs[4].title_preview.startswith("Retailing refers to")
    assert qs[5].language == "ne" and "व्यक्तिगत बिक्री" in qs[5].title_preview

    # After Format Q&A (standalone "## Q.No. 1." followed by blank line + answer paragraph), parser still treats it as answer-only!
    formatted_like = (
        "## Q.No. 1.\n\n"
        "Customer value refers to the difference between total benefits and total costs.\n\n"
        "## Q.No. 2.\n\n"
        "Customer satisfaction refers to meeting or exceeding customer expectations."
    )
    tl_fmt = build_timeline_from_text(formatted_like, DictationSettings(study_mode="direct_chunk", chunk_repeat_count=1))
    assert [q.canonical_number for q in tl_fmt.all_questions] == ["1", "2"]
    cues = [e.text for e in tl_fmt.events if e.kind == "cue"]
    assert "Question 1." in cues
    assert "New line. Write Answer." in cues
    assert "Question 2." in cues



