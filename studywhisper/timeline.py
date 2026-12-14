"""Bilingual Director + Dictation Timeline builder (StudyWhisper Brain)."""

from __future__ import annotations

import hashlib
import re
from typing import Optional

from .chunker import ChunkSegment, chunk_sentence
from .cleaner import (
    SPEAKABLE_CHAR_RE,
    format_marks_cue,
    has_speakable_text,
    split_bilingual_spans,
    to_nepali_digits,
)
from .models import (
    ChimeName,
    DictationEvent,
    DictationSettings,
    DictationTimeline,
    DocumentBlock,
    Language,
    LanguageSpan,
    ParsedDocument,
    PunctuationMode,
    QuestionEntry,
    QuestionSelection,
)
from .parser import parse_document
from .questions import format_question_label, resolve_selection
from .timing import (
    estimate_spoken_duration_sec,
    estimate_writing_pause_sec,
    split_pause_for_repeats,
)

# ── Bilingual Punctuation Vocabularies ───────────────────────────────────────

PUNCT_SPOKEN: dict[Language, dict[str, str]] = {
    "en": {
        ",": "comma",
        ".": "full stop",
        "।": "full stop",
        "॥": "full stop",
        "?": "question mark",
        "!": "exclamation mark",
        ":": "colon",
        ";": "semicolon",
        "(": "open bracket",
        ")": "close bracket",
        '"': "quote",
    },
    "ne": {
        ",": "कमा",
        ".": "पूर्णविराम",
        "।": "पूर्णविराम",
        "॥": "पूर्णविराम",
        "?": "प्रश्न चिन्ह",
        "!": "विस्मयादिबोधक",
        ":": "कोलन",
        ";": "अर्धविराम",
        "(": "कोष्ठक सुरु",
        ")": "कोष्ठक बन्द",
        '"': "उद्धरण",
    },
}

PUNCT_ALLOWED: dict[PunctuationMode, set[str]] = {
    "gentle_all": {",", ".", "।", "॥", "?", "!", ":", ";", "(", ")", '"'},
    "important": {",", ".", "।", "॥", "?", ":"},
    "minimal": {".", "।", "॥", "?", ":"},
    "none": set(),
}


def _cue_text(lang: Language, key: str, style: str = "concise", label: Optional[str] = None) -> str:
    """Return crisp, natural bilingual structural director cues."""
    if lang == "ne":
        nep_label = to_nepali_digits(label) if label else ""
        concise_map = {
            "question": f"प्रश्न {nep_label}।" if nep_label else "प्रश्न।",
            "answer": "नयाँ लाइनमा उत्तर लेख्नुहोस्।",
            "main_heading_num": f"मुख्य शीर्षक {nep_label}।" if nep_label else "मुख्य शीर्षक।",
            "main_heading": "मुख्य शीर्षक।",
            "heading_num": f"शीर्षक {nep_label}।" if nep_label else "शीर्षक।",
            "heading": "शीर्षक।",
            "subheading_num": f"उपशीर्षक {nep_label}।" if nep_label else "उपशीर्षक।",
            "subheading": "उपशीर्षक।",
            "blockquote": "महत्त्वपूर्ण बुँदा।",
            "divider": "अर्को खण्ड।",
            "table_row": f"तालिका पङ्क्ति {nep_label}।" if nep_label else "तालिका पङ्क्ति।",
            "code_block": "सूत्र वा विशेष खण्ड।",
            "new_paragraph": "नयाँ अनुच्छेद।",
            "new_line": "नयाँ लाइन।",
            "point_generic": "अर्को बुँदा।",
            "point_dash": "अर्को बुँदा, ड्यास।",
            "point_label": f"बुँदा {nep_label}।" if nep_label else "अर्को बुँदा।",
            "done": "उत्तर समाप्त भयो।",
        }
        guided_map = {
            "question": f"प्रश्न नम्बर {nep_label} लेख्नुहोस्।" if nep_label else "प्रश्न लेख्नुहोस्।",
            "answer": "नयाँ लाइनमा उत्तर कोलन लेख्नुहोस्।",
            "main_heading_num": (
                f"मुख्य शीर्षक {nep_label} लेख्नुहोस् र रेखांकित गर्नुहोस्।"
                if nep_label
                else "मुख्य शीर्षक लेख्नुहोस् र रेखांकित गर्नुहोस्।"
            ),
            "main_heading": "मुख्य शीर्षक लेख्नुहोस् र रेखांकित गर्नुहोस्।",
            "heading_num": f"नयाँ शीर्षक नम्बर {nep_label} लेख्नुहोस्।" if nep_label else "शीर्षक लेख्नुहोस्।",
            "heading": "शीर्षक लेख्नुहोस् र रेखांकित गर्नुहोस्।",
            "subheading_num": (
                f"नयाँ लाइनमा उपशीर्षक {nep_label} लेख्नुहोस्।"
                if nep_label
                else "नयाँ लाइनमा उपशीर्षक लेख्नुहोस्।"
            ),
            "subheading": "नयाँ लाइनमा उपशीर्षक लेख्नुहोस्।",
            "blockquote": "महत्त्वपूर्ण बुँदा, अलग्गै लेख्नुहोस्।",
            "divider": "अर्को खण्ड।",
            "table_row": f"तालिका पङ्क्ति {nep_label}।" if nep_label else "तालिका पङ्क्ति।",
            "code_block": "सूत्र वा विशेष खण्ड।",
            "new_paragraph": "अनुच्छेद परिवर्तन गर्नुहोस्।",
            "new_line": "नयाँ लाइनबाट लेख्नुहोस्।",
            "point_generic": "नयाँ लाइनमा अर्को बुँदा लेख्नुहोस्।",
            "point_dash": "नयाँ लाइनमा ड्यास दिएर लेख्नुहोस्।",
            "point_label": f"नयाँ लाइनमा बुँदा {nep_label} लेख्नुहोस्।" if nep_label else "अर्को बुँदा लेख्नुहोस्।",
            "done": "यो उत्तर समाप्त भयो। राम्रो अभ्यास गर्नुभयो।",
        }
        return (guided_map if style == "guided" else concise_map)[key]

    # English
    concise_map = {
        "question": f"Question {label}." if label else "Question.",
        "answer": "New line. Write Answer.",
        "main_heading_num": f"Main heading {label}." if label else "Main heading.",
        "main_heading": "Main heading.",
        "heading_num": f"Heading {label}." if label else "Heading.",
        "heading": "Heading.",
        "subheading_num": f"Subheading {label}." if label else "Subheading.",
        "subheading": "Subheading.",
        "blockquote": "Important note.",
        "divider": "Next section.",
        "table_row": f"Table row {label}." if label else "Table row.",
        "code_block": "Formula or note block.",
        "new_paragraph": "New paragraph.",
        "new_line": "New line.",
        "point_generic": "New point.",
        "point_dash": "Next point, dash.",
        "point_label": f"Point {label}." if label else "New point.",
        "done": "Answer complete.",
    }
    guided_map = {
        "question": f"Question number {label}. Write the question." if label else "Write the question.",
        "answer": "Go to a new line and write Answer colon.",
        "main_heading_num": (
            f"Main heading {label}. Write and underline."
            if label
            else "Main heading. Write and underline."
        ),
        "main_heading": "Main heading. Write and underline.",
        "heading_num": f"Heading number {label}. Write and underline." if label else "Write the heading.",
        "heading": "Write the heading and underline it.",
        "subheading_num": (
            f"Subheading {label}. Write on a new line."
            if label
            else "Subheading. Write on a new line."
        ),
        "subheading": "Subheading. Write on a new line.",
        "blockquote": "Important note. Write separately or indent.",
        "divider": "Next section.",
        "table_row": f"Table row {label}." if label else "Table row.",
        "code_block": "Formula or note block.",
        "new_paragraph": "Start a new paragraph.",
        "new_line": "Start on a new line.",
        "point_generic": "New line, next point.",
        "point_dash": "New line, put a dash.",
        "point_label": f"New line, point {label}." if label else "New line, next point.",
        "done": "Answer complete. Great job.",
    }
    return (guided_map if style == "guided" else concise_map)[key]


_has_speakable_text = has_speakable_text


def compute_event_audio_key(event: DictationEvent) -> str:
    """Compute a deterministic content-hash audio_key for client & offline-pack deduplication.

    Repeated chimes, punctuation cues ('comma', 'full stop', 'पूर्णविराम'), director cues,
    and soft chunk repeats share the exact same audio_key so they are synthesized and
    downloaded only once (client playback & offline MP3 export apply volume_db attenuation).
    """
    if event.kind == "pause":
        return ""
    if event.kind == "chime":
        payload = f"chime|{event.chime_name or ''}"
    else:
        if event.spans:
            span_sig = ";".join(f"{sp.lang}:{sp.text.strip()}" for sp in event.spans if sp.text.strip())
        else:
            span_sig = event.text.strip()
        key_kind = "chunk" if event.kind == "chunk_repeat" else event.kind
        key_vol = 0.0 if event.kind == "chunk_repeat" else event.volume_db
        payload = (
            f"{key_kind}|{event.language}|{span_sig}|"
            f"{round(event.rate_scale, 2):.2f}|{round(key_vol, 1):.1f}"
        )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]
    return f"ak_{digest}"


class TimelineBuilder:
    """Converts a ParsedDocument + DictationSettings into a rich DictationTimeline."""

    def __init__(
        self,
        doc: ParsedDocument,
        settings: DictationSettings,
        *,
        _compute_excluded_metrics: bool = True,
        _emit_closing_cue: bool = True,
    ) -> None:
        self.doc = doc
        self.settings = settings
        self.events: list[DictationEvent] = []
        self._counter = 0
        self._chunk_count = 0
        self._sentence_count = 0
        self._current_question_id = ""
        self._current_question_label = ""
        self._compute_excluded_metrics = _compute_excluded_metrics
        self._emit_closing_cue = _emit_closing_cue

    def _add(self, event: DictationEvent) -> None:
        if not event.question_id and self._current_question_id:
            event.question_id = self._current_question_id
        if not event.question_label and self._current_question_label:
            event.question_label = self._current_question_label
        if not event.audio_key and event.kind != "pause":
            event.audio_key = compute_event_audio_key(event)
        self.events.append(event)

    def _next_id(self) -> tuple[str, int]:
        idx = self._counter
        self._counter += 1
        return f"evt_{idx:04d}", idx

    def _emit_chime(self, name: ChimeName, lang: Language, block_id: str, context: str = "") -> None:
        if not self.settings.chimes_enabled:
            return
        eid, idx = self._next_id()
        self._add(
            DictationEvent(
                id=eid,
                index=idx,
                kind="chime",
                language=lang,
                chime_name=name,
                display_text=f"♪ {name}",
                context_label=context,
                block_id=block_id,
                volume_db=-4.0,
            )
        )

    def _emit_cue(self, text: str, lang: Language, block_id: str, context: str = "") -> None:
        if not _has_speakable_text(text):
            return
        raw_spans = split_bilingual_spans(
            text,
            base_lang=lang,
            inline_english_mode=self.settings.parse.inline_english_in_nepali,
        ) or [LanguageSpan(lang=lang, text=text)]
        spans = [sp for sp in raw_spans if _has_speakable_text(sp.text)]
        if not spans:
            return
        eid, idx = self._next_id()
        self._add(
            DictationEvent(
                id=eid,
                index=idx,
                kind="cue",
                language=lang,
                text=text,
                display_text=text,
                context_label=context,
                spans=spans,
                volume_db=-3.0,
                rate_scale=self.settings.cue_rate,
                block_id=block_id,
                word_count=len(text.split()),
            )
        )

    def _emit_emphasis_cue(self, blk: DocumentBlock, context: str) -> None:
        """When announce_emphasis is ON, softly cue concise bold/underlined terms to underline."""
        if not self.settings.announce_emphasis or not blk.emphasized_terms:
            return
        terms = blk.emphasized_terms[:3]
        joined = ", ".join(terms)
        if blk.language == "ne":
            cue_str = f"रेखांकित गर्ने मुख्य शब्द: {joined}।"
        else:
            cue_str = f"Underline key terms: {joined}."
        self._emit_cue(cue_str, blk.language, blk.id, context=f"{context} · Underline")
        self._emit_pause(
            0.85,
            blk.language,
            blk.id,
            display_text=joined,
            context=f"{context} · Underline",
            scalable=True,
        )

    def _emit_punct(self, symbol: str, lang: Language, block_id: str, sent_idx: int, context: str = "") -> None:
        allowed = PUNCT_ALLOWED[self.settings.punctuation_mode]
        if symbol not in allowed:
            return
        spoken = PUNCT_SPOKEN[lang].get(symbol)
        if not spoken:
            return
        eid, idx = self._next_id()
        self._add(
            DictationEvent(
                id=eid,
                index=idx,
                kind="punctuation",
                language=lang,
                text=spoken,
                display_text=f"{symbol} ({spoken})",
                context_label=context,
                spans=[LanguageSpan(lang=lang, text=spoken)],
                volume_db=-3.8,
                # Brisk gentle delivery so punctuation never drags down study time
                rate_scale=min(1.30, self.settings.cue_rate + 0.06),
                block_id=block_id,
                sentence_index=sent_idx,
                word_count=len(spoken.split()),
            )
        )

    def _emit_pause(
        self,
        base_sec: float,
        lang: Language,
        block_id: str,
        display_text: str = "",
        context: str = "",
        scalable: bool = True,
        sent_idx: int = 0,
    ) -> None:
        if base_sec <= 0.05:
            return
        eid, idx = self._next_id()
        self._add(
            DictationEvent(
                id=eid,
                index=idx,
                kind="pause",
                language=lang,
                display_text=display_text,
                context_label=context,
                base_pause_sec=round(base_sec, 2),
                scalable_pause=scalable,
                block_id=block_id,
                sentence_index=sent_idx,
            )
        )

    def _emit_understand_sentence(
        self, sentence: str, lang: Language, block_id: str, sent_idx: int, context: str
    ) -> None:
        if not _has_speakable_text(sentence):
            return
        raw_spans = split_bilingual_spans(
            sentence,
            base_lang=lang,
            inline_english_mode=self.settings.parse.inline_english_in_nepali,
        )
        spans = [sp for sp in raw_spans if _has_speakable_text(sp.text)]
        if not spans:
            return
        eid, idx = self._next_id()
        self._add(
            DictationEvent(
                id=eid,
                index=idx,
                kind="understand",
                language=lang,
                text=sentence,
                display_text=sentence,
                context_label=context,
                spans=spans,
                volume_db=-0.5,
                rate_scale=self.settings.understand_rate,
                block_id=block_id,
                sentence_index=sent_idx,
                word_count=len(sentence.split()),
            )
        )

    def _emit_dictated_text(
        self,
        text: str,
        lang: Language,
        block_id: str,
        sent_idx: int,
        context: str,
        is_heading: bool = False,
        allow_understand_preview: bool = True,
    ) -> None:
        """Emit full understand+dictate, direct_chunk, or listen_only sequence for a sentence/heading."""
        text = text.strip()
        if not text or not _has_speakable_text(text):
            return

        self._sentence_count += 1
        mode = self.settings.study_mode

        # Mode 3: Listen-Only Revision (smooth continuous reading)
        if mode == "listen_only":
            self._emit_understand_sentence(text, lang, block_id, sent_idx, context)
            self._emit_pause(0.85, lang, block_id, display_text=text, context=context, scalable=False, sent_idx=sent_idx)
            return

        # Break into semantic chunks & punctuation first so we know if sentence needs understand preview
        segments = chunk_sentence(
            text,
            lang=lang,
            chunk_size_en=self.settings.chunk_size_en,
            chunk_size_ne=self.settings.chunk_size_ne,
            inline_english_mode=self.settings.parse.inline_english_in_nepali,
        )
        word_chunk_count = sum(
            1 for s in segments if s.kind == "words" and _has_speakable_text(s.text)
        )

        # Mode 1: Understand-First + Dictate (skip redundant preview on tiny 1-chunk sentences)
        if (
            mode == "understand_and_dictate"
            and allow_understand_preview
            and (word_chunk_count >= 2 or len(text.split()) >= 6)
        ):
            self._emit_chime("understand", lang, block_id, context=context)
            self._emit_understand_sentence(text, lang, block_id, sent_idx, context=f"{context} · Listen to understand")
            self._emit_pause(
                1.15,
                lang,
                block_id,
                display_text=text,
                context=f"{context} · Ready to write",
                scalable=False,
                sent_idx=sent_idx,
            )
            self._emit_chime("dictate", lang, block_id, context=context)

        # Walk segments and attach trailing punctuation cleanly before final writing pause
        i = 0
        n = len(segments)
        while i < n:
            seg = segments[i]
            if seg.kind == "punct":
                # Opening punctuation (like '(' or '"') announced briskly right before the next words
                self._emit_punct(seg.text, lang, block_id, sent_idx, context=context)
                if seg.text in ("(", '"'):
                    self._emit_pause(0.25, lang, block_id, display_text=seg.text, context=context, scalable=False, sent_idx=sent_idx)
                i += 1
                continue

            # Guard against symbol-only chunks (e.g. stray "[", "]", "-", "=") that cause Edge/Gemini TTS errors
            speakable_spans = [sp for sp in seg.spans if _has_speakable_text(sp.text)]
            if not _has_speakable_text(seg.text) or not speakable_spans:
                i += 1
                continue

            # seg.kind == "words"
            self._chunk_count += 1
            eid, idx = self._next_id()
            self._add(
                DictationEvent(
                    id=eid,
                    index=idx,
                    kind="chunk",
                    language=seg.lang,
                    text=seg.text,
                    display_text=seg.text,
                    context_label=context,
                    spans=speakable_spans,
                    volume_db=0.0,
                    rate_scale=self.settings.dictation_rate,
                    block_id=block_id,
                    sentence_index=sent_idx,
                    word_count=seg.word_count,
                )
            )

            # Collect immediately following closing/trailing punctuation symbols (e.g., ')', ',', '.', '।')
            trailing_puncts: list[ChunkSegment] = []
            j = i + 1
            while j < n and segments[j].kind == "punct" and segments[j].text not in ("(",):
                trailing_puncts.append(segments[j])
                j += 1

            # Calculate handwriting pause for this chunk
            write_pause = estimate_writing_pause_sec(
                seg.text,
                lang=seg.lang,
                is_heading=is_heading,
                is_parenthetical=seg.is_parenthetical,
            )
            if trailing_puncts:
                write_pause = round(write_pause + 0.30 * len(trailing_puncts), 2)

            # Configurable Chunk Repeats (1..10 total plays; default 3 = 1 main + 2 soft repeats)
            effective_repeats = (
                self.settings.chunk_repeat_count
                if self.settings.soft_auto_repeat
                else 1
            )
            should_repeat = (
                effective_repeats > 1
                and not is_heading
                and (seg.word_count >= 2 or len(seg.text) >= 6)
            )

            if should_repeat:
                inter_pauses, p_after = split_pause_for_repeats(write_pause, effective_repeats)
                for rep_idx, gap_sec in enumerate(inter_pauses, start=2):
                    self._emit_pause(
                        gap_sec,
                        seg.lang,
                        block_id,
                        display_text=seg.text,
                        context=f"{context} · Writing",
                        scalable=True,
                        sent_idx=sent_idx,
                    )
                    r_eid, r_idx = self._next_id()
                    self._add(
                        DictationEvent(
                            id=r_eid,
                            index=r_idx,
                            kind="chunk_repeat",
                            language=seg.lang,
                            text=seg.text,
                            display_text=seg.text,
                            context_label=f"{context} · Repeat {rep_idx}/{effective_repeats}",
                            spans=speakable_spans,
                            volume_db=-1.8,
                            rate_scale=self.settings.dictation_rate,
                            block_id=block_id,
                            sentence_index=sent_idx,
                            word_count=seg.word_count,
                        )
                    )
                # Announce brisk gentle punctuation right after the final repeat so it lands naturally at the end
                for tp in trailing_puncts:
                    self._emit_punct(tp.text, lang, block_id, sent_idx, context=context)
                self._emit_pause(
                    p_after,
                    seg.lang,
                    block_id,
                    display_text=seg.text,
                    context=f"{context} · Finish writing",
                    scalable=True,
                    sent_idx=sent_idx,
                )
            else:
                for tp in trailing_puncts:
                    self._emit_punct(tp.text, lang, block_id, sent_idx, context=context)
                self._emit_pause(
                    write_pause,
                    seg.lang,
                    block_id,
                    display_text=seg.text,
                    context=f"{context} · Writing",
                    scalable=True,
                    sent_idx=sent_idx,
                )

            i = j

    def _emit_block(
        self,
        blk: DocumentBlock,
        prev_block_type: Optional[str],
        next_block_type: Optional[str] = None,
    ) -> str:
        """Emit all DictationEvents for a single DocumentBlock and return its type."""
        style = self.settings.cue_style
        marks_mode = self.settings.parse.marks_mode
        lang = blk.language

        if blk.type == "question":
            ctx = format_question_label(lang, blk.number_label or "") if blk.number_label else (
                "प्रश्न" if lang == "ne" else "Question"
            )
            self._emit_chime("question", lang, blk.id, context=ctx)

            if not self.settings.dictate_question_text:
                # Skip dictating the question prompt (student already has printed paper beside notebook)
                self._emit_cue(
                    _cue_text(lang, "question", "concise", blk.number_label),
                    lang,
                    blk.id,
                    context=ctx,
                )
                if blk.marks and marks_mode == "cue":
                    self._emit_cue(format_marks_cue(blk.marks, lang), lang, blk.id, context=ctx)
                self._emit_pause(1.0, lang, blk.id, display_text=ctx, context=ctx, scalable=True)
                if next_block_type != "answer_header":
                    self._emit_cue(_cue_text(lang, "answer", style, blk.number_label), lang, blk.id, context=ctx)
                    self._emit_pause(
                        1.4,
                        lang,
                        blk.id,
                        display_text="Ans:" if lang == "en" else "उत्तर:",
                        context=ctx,
                        scalable=False,
                    )
                return blk.type

            self._emit_cue(_cue_text(lang, "question", style, blk.number_label), lang, blk.id, context=ctx)
            self._emit_pause(1.2, lang, blk.id, display_text=ctx, context=ctx, scalable=True)

            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)

            if blk.marks:
                if marks_mode == "cue":
                    self._emit_cue(format_marks_cue(blk.marks, lang), lang, blk.id, context=ctx)
                elif marks_mode == "dictate":
                    self._emit_dictated_text(
                        blk.marks,
                        lang,
                        blk.id,
                        len(blk.sentences),
                        context=ctx,
                        allow_understand_preview=False,
                    )

            if not blk.sentences and next_block_type != "answer_header":
                # Answer-only question header (no question text, answer follows immediately)
                self._emit_cue(_cue_text(lang, "answer", style, blk.number_label), lang, blk.id, context=ctx)

            self._emit_pause(1.8, lang, blk.id, display_text=ctx, context=ctx, scalable=False)

        elif blk.type == "answer_header":
            ctx = "Answer"
            self._emit_chime("section", lang, blk.id, context=ctx)
            self._emit_cue(_cue_text(lang, "answer", style, blk.number_label), lang, blk.id, context=ctx)
            self._emit_pause(
                2.0,
                lang,
                blk.id,
                display_text="Ans:" if lang == "en" else "उत्तर:",
                context=ctx,
                scalable=True,
            )
            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)

        elif blk.type == "section_heading":
            if blk.heading_level == 1:
                ctx = f"Main Heading {blk.number_label}" if blk.number_label else "Main Heading"
                cue_key = "main_heading_num" if blk.number_label else "main_heading"
            elif blk.heading_level == 3:
                ctx = f"Subheading {blk.number_label}" if blk.number_label else "Subheading"
                cue_key = "subheading_num" if blk.number_label else "subheading"
            else:
                ctx = f"Heading {blk.number_label}" if blk.number_label else "Heading"
                cue_key = "heading_num" if blk.number_label else "heading"
            self._emit_chime("section", lang, blk.id, context=ctx)
            self._emit_cue(_cue_text(lang, cue_key, style, blk.number_label), lang, blk.id, context=ctx)
            if blk.marks and marks_mode == "cue":
                self._emit_cue(format_marks_cue(blk.marks, lang), lang, blk.id, context=ctx)
            self._emit_pause(0.75, lang, blk.id, display_text=blk.title or "", context=ctx, scalable=False)

            heading_text = blk.title or blk.clean_text
            if blk.marks and marks_mode == "dictate":
                heading_text = f"{heading_text} [{blk.marks}]"
            self._emit_dictated_text(
                heading_text,
                lang,
                blk.id,
                0,
                context=ctx,
                is_heading=True,
                allow_understand_preview=False,
            )
            # Extra pause to underline the heading & start a new line
            self._emit_pause(1.3, lang, blk.id, display_text=heading_text, context=f"{ctx} · Underline", scalable=True)

        elif blk.type == "divider":
            ctx = "Next Section"
            self._emit_chime("section", lang, blk.id, context=ctx)
            self._emit_pause(0.5, lang, blk.id, display_text="---", context=ctx, scalable=False)
            self._emit_cue(_cue_text(lang, "divider", style), lang, blk.id, context=ctx)
            self._emit_pause(0.7, lang, blk.id, display_text=ctx, context=ctx, scalable=False)

        elif blk.type == "blockquote":
            ctx = "Important Note"
            self._emit_chime("point", lang, blk.id, context=ctx)
            self._emit_cue(_cue_text(lang, "blockquote", style), lang, blk.id, context=ctx)
            self._emit_pause(0.85, lang, blk.id, display_text=ctx, context=ctx, scalable=True)
            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)
            self._emit_emphasis_cue(blk, ctx)

        elif blk.type == "table_row":
            ctx = f"Table Row {blk.number_label}" if blk.number_label else "Table Row"
            self._emit_chime("point", lang, blk.id, context=ctx)
            self._emit_cue(_cue_text(lang, "table_row", style, blk.number_label), lang, blk.id, context=ctx)
            self._emit_pause(0.75, lang, blk.id, display_text=ctx, context=ctx, scalable=True)
            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)

        elif blk.type == "code_block":
            ctx = "Formula Block"
            self._emit_chime("point", lang, blk.id, context=ctx)
            self._emit_cue(_cue_text(lang, "code_block", style), lang, blk.id, context=ctx)
            self._emit_pause(0.85, lang, blk.id, display_text=ctx, context=ctx, scalable=True)
            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(
                    sent,
                    lang,
                    blk.id,
                    s_idx,
                    context=ctx,
                    allow_understand_preview=False,
                )

        elif blk.type == "leadin_intro":
            ctx = "Intro"
            if prev_block_type in ("paragraph", "subpoint", "blockquote", "table_row", "code_block"):
                self._emit_cue(_cue_text(lang, "new_line", style), lang, blk.id, context=ctx)
                self._emit_pause(0.7, lang, blk.id, context=ctx, scalable=False)
            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)

        elif blk.type == "subpoint":
            ctx = blk.title or (f"Point {blk.number_label}" if blk.number_label else "Point")
            self._emit_chime("point", lang, blk.id, context=ctx)

            # Announce the bullet/point marker
            if blk.bullet_type == "dash":
                cue = _cue_text(lang, "point_dash", style)
            elif blk.number_label:
                cue = _cue_text(lang, "point_label", style, blk.number_label)
            else:
                cue = _cue_text(lang, "point_generic", style)
            self._emit_cue(cue, lang, blk.id, context=ctx)
            self._emit_pause(0.85, lang, blk.id, display_text=ctx, context=ctx, scalable=True)

            # If subpoint has a short heading/label before ':', dictate it cleanly + colon
            if blk.title:
                self._emit_dictated_text(
                    blk.title,
                    lang,
                    blk.id,
                    0,
                    context=f"Point Title · {blk.title}",
                    is_heading=True,
                    allow_understand_preview=False,
                )
                self._emit_punct(":", lang, blk.id, 0, context=ctx)
                if blk.title_on_own_line:
                    self._emit_cue(_cue_text(lang, "new_line", style), lang, blk.id, context=ctx)
                    self._emit_pause(0.9, lang, blk.id, display_text=blk.title, context=ctx, scalable=True)
                else:
                    self._emit_pause(0.55, lang, blk.id, display_text=f"{blk.title}:", context=ctx, scalable=False)

            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx + 1, context=ctx)
            self._emit_emphasis_cue(blk, ctx)

        elif blk.type == "paragraph":
            ctx = "Paragraph"
            if prev_block_type in ("paragraph", "subpoint", "blockquote", "table_row", "code_block"):
                self._emit_cue(_cue_text(lang, "new_paragraph", style), lang, blk.id, context=ctx)
                self._emit_pause(1.1, lang, blk.id, display_text=ctx, context=ctx, scalable=True)

            for s_idx, sent in enumerate(blk.sentences):
                self._emit_dictated_text(sent, lang, blk.id, s_idx, context=ctx)
            self._emit_emphasis_cue(blk, ctx)

        return blk.type

    def _estimate_events_duration(self, events: list[DictationEvent]) -> tuple[float, float]:
        """Return (writing_pause_sec, spoken_and_chime_sec) for a list of DictationEvents."""
        mult = self.settings.writing_speed_multiplier
        total_pause = 0.0
        total_speech = 0.0
        for ev in events:
            if ev.kind == "pause":
                eff = (ev.base_pause_sec / mult) if ev.scalable_pause else ev.base_pause_sec
                total_pause += eff
            elif ev.kind == "chime":
                total_speech += 0.35
            elif ev.text:
                total_speech += estimate_spoken_duration_sec(ev.text, ev.language, ev.rate_scale)
        return total_pause, total_speech

    def _estimate_excluded_question(
        self,
        q: QuestionEntry,
        block_by_id: dict[str, DocumentBlock],
    ) -> tuple[int, float]:
        """Compute accurate chunk_count and estimated_sec for a question omitted from the active queue."""
        q_blocks = [block_by_id[bid] for bid in q.block_ids if bid in block_by_id]
        if not q_blocks:
            return 0, 0.0
        sub_doc = ParsedDocument(
            primary_language=q.language,
            languages_detected=[q.language],
            citations_removed=0,
            blocks=q_blocks,
        )
        sub_settings = self.settings.model_copy(
            update={"question_selection": QuestionSelection(mode="all")}
        )
        sub_tl = TimelineBuilder(
            sub_doc,
            sub_settings,
            _compute_excluded_metrics=False,
            _emit_closing_cue=False,
        ).build()
        return sub_tl.chunk_count, sub_tl.estimated_total_sec

    def _resolve_end_language(self, active_blocks: list[DocumentBlock]) -> Language:
        """Choose completion cue language matching the active selection."""
        ne_w = sum(len(b.clean_text) for b in active_blocks if b.language == "ne")
        en_w = sum(len(b.clean_text) for b in active_blocks if b.language == "en")
        if ne_w == 0 and en_w == 0:
            return self.doc.primary_language
        return "ne" if ne_w > en_w else "en"

    def build(self) -> DictationTimeline:
        style = self.settings.cue_style
        selection_res = resolve_selection(self.doc, self.settings.question_selection)
        block_by_id = {b.id: b for b in self.doc.blocks}

        all_questions_out: list[QuestionEntry] = []
        active_questions_out: list[QuestionEntry] = []

        if not selection_res.all_questions:
            # Plain note without explicit Q# headers
            prev_block_type: Optional[str] = None
            self._current_question_id = ""
            self._current_question_label = ""
            plain_blocks = selection_res.selected_blocks
            for b_idx, blk in enumerate(plain_blocks):
                nxt_type = plain_blocks[b_idx + 1].type if b_idx + 1 < len(plain_blocks) else None
                prev_block_type = self._emit_block(blk, prev_block_type, next_block_type=nxt_type)
        else:
            # Emit preamble blocks if included in selection
            selected_block_ids = {b.id for b in selection_res.selected_blocks}
            prev_block_type = None
            self._current_question_id = ""
            self._current_question_label = ""
            active_preamble = [blk for blk in selection_res.preamble_blocks if blk.id in selected_block_ids]
            for b_idx, blk in enumerate(active_preamble):
                nxt_type = active_preamble[b_idx + 1].type if b_idx + 1 < len(active_preamble) else None
                prev_block_type = self._emit_block(blk, prev_block_type, next_block_type=nxt_type)

            # Emit each selected question in exact playback order and capture event bounds
            active_by_id: dict[str, QuestionEntry] = {}
            for q in selection_res.selected_questions:
                self._current_question_id = q.question_id
                self._current_question_label = format_question_label(q.language, q.number_label)
                start_idx = len(self.events)
                chunks_before = self._chunk_count
                prev_block_type = None

                q_blocks = [block_by_id[bid] for bid in q.block_ids if bid in block_by_id]
                for b_idx, blk in enumerate(q_blocks):
                    nxt_type = q_blocks[b_idx + 1].type if b_idx + 1 < len(q_blocks) else None
                    prev_block_type = self._emit_block(blk, prev_block_type, next_block_type=nxt_type)

                if len(self.events) > start_idx:
                    end_idx = len(self.events) - 1
                    q_pause, q_speech = self._estimate_events_duration(self.events[start_idx : end_idx + 1])
                    q_est_sec = round(q_pause + q_speech, 1)
                else:
                    start_idx = -1
                    end_idx = -1
                    q_est_sec = 0.0

                q_chunks = self._chunk_count - chunks_before
                populated = q.model_copy(
                    update={
                        "start_event_index": start_idx,
                        "end_event_index": end_idx,
                        "chunk_count": q_chunks,
                        "estimated_sec": q_est_sec,
                    }
                )
                active_questions_out.append(populated)
                active_by_id[populated.question_id] = populated

            # Reset question context before closing completion cue
            self._current_question_id = ""
            self._current_question_label = ""

            # Build full all_questions list in document order with exact active bounds or -1 if excluded
            for q in selection_res.all_questions:
                if q.question_id in active_by_id:
                    all_questions_out.append(active_by_id[q.question_id])
                else:
                    if self._compute_excluded_metrics:
                        est_chunks, est_sec = self._estimate_excluded_question(q, block_by_id)
                    else:
                        est_chunks, est_sec = 0, 0.0
                    all_questions_out.append(
                        q.model_copy(
                            update={
                                "start_event_index": -1,
                                "end_event_index": -1,
                                "chunk_count": est_chunks,
                                "estimated_sec": est_sec,
                            }
                        )
                    )

        # Closing gentle completion cue
        if self._emit_closing_cue and selection_res.selected_blocks:
            end_lang = self._resolve_end_language(selection_res.selected_blocks)
            self._emit_pause(0.8, end_lang, "end", scalable=False)
            self._emit_chime("done", end_lang, "end", context="Complete")
            self._emit_cue(_cue_text(end_lang, "done", style), end_lang, "end", context="Complete")

        total_pause, total_speech = self._estimate_events_duration(self.events)

        return DictationTimeline(
            document=self.doc,
            settings=self.settings,
            events=self.events,
            estimated_writing_pause_sec=round(total_pause, 1),
            estimated_total_sec=round(total_pause + total_speech, 1),
            chunk_count=self._chunk_count,
            sentence_count=self._sentence_count,
            all_questions=all_questions_out,
            active_questions=active_questions_out,
            active_question_ids=[q.question_id for q in active_questions_out],
        )


def build_timeline_from_text(
    raw_text: str,
    settings: Optional[DictationSettings] = None,
) -> DictationTimeline:
    """One-call convenience helper: clean -> parse -> build dictation timeline."""
    cfg = settings or DictationSettings()
    doc = parse_document(raw_text, options=cfg.parse)
    return TimelineBuilder(doc, cfg).build()
