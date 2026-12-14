"""Core Pydantic schemas for StudyWhisper."""

from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field, model_validator

Language = Literal["en", "ne"]
LanguageOverride = Literal["auto", "en", "ne"]
BlockType = Literal[
    "question",
    "answer_header",
    "section_heading",
    "leadin_intro",
    "subpoint",
    "paragraph",
    "blockquote",
    "divider",
    "table_row",
    "code_block",
]
BulletType = Literal["none", "number", "letter", "roman", "dash", "nepali_letter", "nepali_number"]
StudyMode = Literal["understand_and_dictate", "direct_chunk", "listen_only"]
MarksMode = Literal["cue", "skip", "dictate"]
PunctuationMode = Literal["gentle_all", "important", "minimal", "none"]
InlineEnglishMode = Literal["dictate", "cue_only", "skip"]
ProviderName = Literal["edge", "gemini", "azure", "aws"]
FallbackProviderName = Literal["edge", "gemini", "azure"]
AudioQuality = Literal["standard", "low_data"]
CueStyle = Literal["concise", "guided"]
EventKind = Literal[
    "chime",
    "cue",
    "understand",
    "chunk",
    "chunk_repeat",
    "punctuation",
    "pause",
]
ChimeName = Literal["question", "section", "understand", "dictate", "point", "done"]


class LanguageSpan(BaseModel):
    """A single language-tagged span inside a spoken phrase."""

    lang: Language
    text: str
    is_parenthetical: bool = False


class ParseOptions(BaseModel):
    """Controls how raw pasted Q&A text is cleaned and parsed."""

    strip_citations: bool = True
    marks_mode: MarksMode = "cue"
    inline_english_in_nepali: InlineEnglishMode = "dictate"
    language_override: LanguageOverride = "auto"


class QuestionEntry(BaseModel):
    """Metadata and timeline bounds for a single detected question in a Q&A set."""

    order_index: int
    question_id: str
    number_label: str
    canonical_number: str
    display_label: str = ""
    group_label: str = ""
    language: Language
    title_preview: str
    marks: Optional[str] = None
    block_ids: list[str] = Field(default_factory=list)
    start_event_index: int = 0
    end_event_index: int = 0
    chunk_count: int = 0
    estimated_sec: float = 0.0


class QuestionSelection(BaseModel):
    """Controls which questions are included and in what playback order."""

    mode: Literal["all", "from", "custom"] = "all"
    start_question: Optional[str] = None
    wrap_around: bool = False
    selected_questions: list[str] = Field(default_factory=list)
    expression: str = ""
    continue_after_custom: bool = False
    continue_from: Optional[str] = None
    include_preamble: bool = True


class DictationSettings(BaseModel):
    """Full configuration for dictation pacing, cues, voice providers, and audio."""

    study_mode: StudyMode = "understand_and_dictate"
    chunk_repeat_count: int = Field(default=3, ge=1, le=10)
    soft_auto_repeat: bool = True
    punctuation_mode: PunctuationMode = "gentle_all"
    writing_speed_multiplier: float = Field(default=1.0, ge=0.4, le=2.5)
    chunk_size_en: int = Field(default=5, ge=2, le=8)
    chunk_size_ne: int = Field(default=4, ge=2, le=7)
    chimes_enabled: bool = True
    gentle_eq_enabled: bool = True
    cue_style: CueStyle = "concise"
    announce_emphasis: bool = False
    dictate_question_text: bool = True

    # Voice & TTS provider settings (Default: Neerja EN + Hemkala NE)
    provider: ProviderName = "edge"
    nepali_fallback_provider: FallbackProviderName = "edge"
    audio_quality: AudioQuality = "standard"
    auto_failover: bool = True
    voice_en: str = "en-IN-NeerjaNeural"
    voice_ne: str = "ne-NP-HemkalaNeural"
    dictation_rate: float = Field(default=0.90, ge=0.70, le=1.20)
    understand_rate: float = Field(default=0.96, ge=0.75, le=1.25)
    cue_rate: float = Field(default=1.14, ge=0.85, le=1.35)

    # Parse options & question queue selection bundled for convenience
    parse: ParseOptions = Field(default_factory=ParseOptions)
    question_selection: QuestionSelection = Field(default_factory=QuestionSelection)

    @model_validator(mode="before")
    @classmethod
    def _sync_repeat_fields(cls, data: Any) -> Any:
        """Keep `chunk_repeat_count` (1..10, default 3) and legacy `soft_auto_repeat` in sync."""
        if not isinstance(data, dict):
            return data
        out = dict(data)
        has_count = out.get("chunk_repeat_count") is not None
        has_flag = "soft_auto_repeat" in out and out["soft_auto_repeat"] is not None

        if has_count:
            try:
                cnt = int(out["chunk_repeat_count"])
            except (TypeError, ValueError):
                cnt = 3
            cnt = max(1, min(10, cnt))
            out["chunk_repeat_count"] = cnt
            out["soft_auto_repeat"] = cnt > 1
        elif has_flag:
            if out["soft_auto_repeat"] is False:
                out["chunk_repeat_count"] = 1
            else:
                out["chunk_repeat_count"] = 3
        return out


class DocumentBlock(BaseModel):
    """Structured element extracted from raw Q&A text."""

    id: str
    type: BlockType
    language: Language
    raw_text: str
    clean_text: str
    number_label: Optional[str] = None
    bullet_type: BulletType = "none"
    title: Optional[str] = None
    title_on_own_line: bool = False
    body: Optional[str] = None
    marks: Optional[str] = None
    heading_level: Optional[int] = None
    emphasized_terms: list[str] = Field(default_factory=list)
    sentences: list[str] = Field(default_factory=list)


class ParsedDocument(BaseModel):
    """Complete parsed Q&A document."""

    primary_language: Language
    languages_detected: list[Language]
    citations_removed: int = 0
    blocks: list[DocumentBlock]


class DictationEvent(BaseModel):
    """Atomic unit in the dictation timeline."""

    id: str
    index: int
    kind: EventKind
    language: Language
    text: str = ""
    display_text: str = ""
    context_label: str = ""
    spans: list[LanguageSpan] = Field(default_factory=list)
    chime_name: Optional[ChimeName] = None
    base_pause_sec: float = 0.0
    scalable_pause: bool = True
    volume_db: float = 0.0
    rate_scale: float = 1.0
    block_id: str = ""
    sentence_index: int = 0
    word_count: int = 0
    question_id: str = ""
    question_label: str = ""
    audio_key: str = ""


class DictationTimeline(BaseModel):
    """Executable dictation script generated from a ParsedDocument."""

    document: ParsedDocument
    settings: DictationSettings
    events: list[DictationEvent]
    estimated_writing_pause_sec: float = 0.0
    estimated_total_sec: float = 0.0
    chunk_count: int = 0
    sentence_count: int = 0
    all_questions: list[QuestionEntry] = Field(default_factory=list)
    active_questions: list[QuestionEntry] = Field(default_factory=list)
    active_question_ids: list[str] = Field(default_factory=list)
