/* Exact Pydantic-matching TypeScript interfaces for StudyWhisper (Phases 1–8) */

export type Language = "en" | "ne";
export type LanguageOverride = "auto" | "en" | "ne";
export type BlockType =
  | "question"
  | "answer_header"
  | "section_heading"
  | "leadin_intro"
  | "subpoint"
  | "paragraph"
  | "blockquote"
  | "divider"
  | "table_row"
  | "code_block";
export type BulletType =
  | "none"
  | "number"
  | "letter"
  | "roman"
  | "dash"
  | "nepali_letter"
  | "nepali_number";
export type StudyMode = "understand_and_dictate" | "direct_chunk" | "listen_only";
export type AdvanceMode = "auto" | "manual";
export type MarksMode = "cue" | "skip" | "dictate";
export type PunctuationMode = "gentle_all" | "important" | "minimal" | "none";
export type InlineEnglishMode = "dictate" | "cue_only" | "skip";
export type ProviderName = "edge" | "gemini" | "azure" | "aws";
export type FallbackProviderName = "edge" | "gemini" | "azure";
export type CueStyle = "concise" | "guided";
export type AudioQuality = "standard" | "low_data";
export type AudioQualityPref = "auto" | "low_data" | "standard";
export type EventKind =
  | "chime"
  | "cue"
  | "understand"
  | "chunk"
  | "chunk_repeat"
  | "punctuation"
  | "pause";
export type ChimeName = "question" | "section" | "understand" | "dictate" | "point" | "done";
export type QuestionSelectionMode = "all" | "from" | "custom";
export type AppTab = "prepare" | "study" | "settings";
export type SettingsSectionId = "general" | "providers" | "iphone" | "storage";
export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type MoodPresetKey = "calm" | "memorize" | "fast" | "listen";
export type ScriptStatus = "not_generated" | "ready" | "stale";
export type NoteColor =
  | "default"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "blue"
  | "purple"
  | "pink";
export type NotesViewMode = "list" | "grid";

export interface ReorderNoteItem {
  id: string;
  pinned: boolean;
  sort_order: number;
}

export interface NoteMetaPatch {
  category?: string;
  color?: NoteColor;
  pinned?: boolean;
  archived?: boolean;
}

export interface LanguageSpan {
  lang: Language;
  text: string;
  is_parenthetical?: boolean;
}

export interface ParseOptions {
  strip_citations: boolean;
  marks_mode: MarksMode;
  inline_english_in_nepali: InlineEnglishMode;
  language_override: LanguageOverride;
}

export interface QuestionEntry {
  order_index: number;
  question_id: string;
  number_label: string;
  canonical_number: string;
  display_label?: string;
  group_label?: string;
  language: Language;
  title_preview: string;
  marks?: string | null;
  block_ids: string[];
  start_event_index: number;
  end_event_index: number;
  chunk_count: number;
  estimated_sec: number;
}

export interface QuestionSelection {
  mode: QuestionSelectionMode;
  start_question: string | null;
  wrap_around?: boolean;
  selected_questions: string[];
  expression: string;
  continue_after_custom?: boolean;
  continue_from?: string | null;
  include_preamble: boolean;
}

export interface DictationSettings {
  study_mode: StudyMode;
  chunk_repeat_count: number;
  soft_auto_repeat: boolean;
  punctuation_mode: PunctuationMode;
  writing_speed_multiplier: number;
  chunk_size_en: number;
  chunk_size_ne: number;
  chimes_enabled: boolean;
  gentle_eq_enabled: boolean;
  announce_emphasis?: boolean;
  dictate_question_text?: boolean;
  cue_style: CueStyle;
  provider: ProviderName;
  nepali_fallback_provider: FallbackProviderName;
  audio_quality: AudioQuality;
  auto_failover: boolean;
  voice_en: string;
  voice_ne: string;
  dictation_rate: number;
  understand_rate: number;
  cue_rate: number;
  parse: ParseOptions;
  question_selection: QuestionSelection;
}

export interface DocumentBlock {
  id: string;
  type: BlockType;
  language: Language;
  raw_text: string;
  clean_text: string;
  number_label?: string | null;
  bullet_type: BulletType;
  title?: string | null;
  title_on_own_line: boolean;
  body?: string | null;
  marks?: string | null;
  heading_level?: number | null;
  emphasized_terms?: string[];
  sentences: string[];
}

export interface ParsedDocument {
  primary_language: Language;
  languages_detected: Language[];
  citations_removed: number;
  blocks: DocumentBlock[];
}

export interface DictationEvent {
  id: string;
  index: number;
  kind: EventKind;
  language: Language;
  text: string;
  display_text: string;
  context_label: string;
  spans: LanguageSpan[];
  chime_name?: ChimeName | null;
  base_pause_sec: number;
  scalable_pause: boolean;
  volume_db: number;
  rate_scale: number;
  block_id: string;
  sentence_index: number;
  word_count: number;
  question_id: string;
  question_label: string;
  audio_key: string;
}

export interface DictationTimeline {
  document: ParsedDocument;
  settings: DictationSettings;
  events: DictationEvent[];
  estimated_writing_pause_sec: number;
  estimated_total_sec: number;
  chunk_count: number;
  sentence_count: number;
  all_questions: QuestionEntry[];
  active_questions: QuestionEntry[];
  active_question_ids: string[];
}

/* ── Backend REST / SSE Contracts ──────────────────────────────────────── */

export interface VoiceOption {
  id: string;
  label: string;
}

export type VoiceCatalog = Partial<
  Record<ProviderName, { en?: VoiceOption[]; ne?: VoiceOption[] }>
>;

export interface ProviderStatusEntry {
  name: string;
  configured: boolean;
  masked_key?: string;
  model?: string;
  region?: string;
}

export type ProviderStatusMap = Partial<Record<ProviderName, ProviderStatusEntry>>;

export interface VoicesResponse {
  providers: ProviderStatusMap;
  voices: VoiceCatalog;
}

export interface HealthResponse {
  status: string;
  version: string;
  lan_ip?: string;
  lan_url?: string;
  public_base_url?: string;
  phone_url?: string;
  auth_enabled?: boolean;
  public_unprotected_warning?: boolean;
}

export interface SampleItem {
  id: string;
  title: string;
  language: Language;
  text: string;
}

export interface NetworkConfig {
  lan_ip?: string;
  lan_url: string;
  public_base_url: string;
  effective_phone_url: string;
}

export interface AuthStatusResponse {
  auth_enabled: boolean;
  authenticated: boolean;
  shortcut_token: string;
}

export interface AuthLoginResponse {
  ok: boolean;
  authenticated: boolean;
  shortcut_token: string;
}

export interface DetectQuestionsResponse {
  total_questions: number;
  questions: QuestionEntry[];
  matched_question_ids: string[];
  matched_labels: string[];
  invalid_tokens: string[];
}

export interface PreparePackClip {
  audio_key: string;
  clip_name: string;
  url: string;
  size_bytes: number;
  provider: string;
}

export interface PreparePackResponse {
  total_events: number;
  total_unique: number;
  total_bytes: number;
  audio_quality: AudioQuality;
  clips: PreparePackClip[];
}

export interface ExportJob {
  job_id: string;
  status: "running" | "completed" | "cancelled" | "failed";
  done: number;
  total: number;
  percent?: number;
  eta_sec?: number | null;
  message: string;
  filename: string;
  download_url: string;
  size_bytes: number;
  error?: string | null;
  active_question_ids?: string[];
  active_question_count?: number;
  total_question_count?: number;
}

export interface ExportedFileItem {
  filename: string;
  size_bytes: number;
  modified_at: string;
  download_url: string;
}

export interface LibraryNote {
  id: string;
  title: string;
  raw_text: string;
  snippet?: string;
  text_signature?: string;
  has_text?: boolean;
  language: string;
  category?: string;
  color?: NoteColor;
  pinned?: boolean;
  archived?: boolean;
  sort_order?: number;
  settings?: Partial<DictationSettings> & { question_selection?: QuestionSelection };
  last_event_index?: number;
  last_question_id?: string;
  completed_question_ids?: string[];
  flagged_question_ids?: string[];
  total_events?: number;
  script_status?: ScriptStatus;
  generated_at?: string;
  question_count?: number;
  chunk_count?: number;
  estimated_sec?: number;
  generated_timeline?: DictationTimeline | null;
  created_at?: string;
  updated_at?: string;
}

export interface GenerateNoteResponse {
  ok: boolean;
  note: LibraryNote;
  timeline: DictationTimeline;
  prewarmed_clips: number;
  total_bytes: number;
}

export interface GenerateJobStatus {
  ok?: boolean;
  skipped_uncached?: boolean;
  remaining?: number;
  job_id: string;
  note_id: string;
  status: "running" | "completed" | "cancelled" | "failed";
  phase: string;
  done: number;
  total: number;
  cached_hits: number;
  synthesized: number;
  total_bytes: number;
  percent: number;
  elapsed_sec: number;
  eta_sec: number | null;
  clips_per_sec: number;
  question_count: number;
  chunk_count: number;
  estimated_sec: number;
  message: string;
  error?: string | null;
  note?: LibraryNote | null;
  timeline?: DictationTimeline | null;
}

export interface EstimateTimelineResponse {
  estimated_total_sec: number;
  estimated_writing_pause_sec: number;
  question_count: number;
  active_question_count: number;
  chunk_count: number;
  event_count: number;
}

export interface CredentialsPayload {
  gemini_api_key?: string;
  gemini_model?: string;
  azure_speech_key?: string;
  azure_speech_region?: string;
  aws_access_key_id?: string;
  aws_secret_access_key?: string;
  aws_region?: string;
}

export interface IosLibraryMenuItem {
  id: string;
  title: string;
  language: string;
  total_questions: number;
  question_labels: string[];
  last_event_index: number;
  updated_at: string;
  launch_url: string;
  menu_label: string;
}

export interface IosLibraryMenuResponse {
  count: number;
  items: IosLibraryMenuItem[];
  menu_map: Record<string, string>;
  titles: string[];
}

export interface ShortcutRecipe {
  id: string;
  title: string;
  icon: string;
  category: string;
  description: string;
  method: "GET" | "POST" | string;
  url: string;
  launch_template?: string;
  content_type?: string;
  body?: string;
  params_hint?: string;
  steps?: string[];
  testable?: boolean;
  test_action?: string | null;
  test_payload?: Record<string, unknown>;
}

export interface RemoteCommand {
  id?: string;
  action: string;
  payload?: Record<string, unknown>;
  timestamp?: string;
}

export interface RemoteStatePayload {
  playing: boolean;
  waiting_for_tap: boolean;
  note_id: string;
  note_title: string;
  current_question_label: string;
  current_question_num: string;
  total_questions: number;
  event_index: number;
  total_events: number;
  writing_speed: number;
  advance_mode: AdvanceMode;
  remaining_sec?: number;
  completed_count?: number;
  flagged_count?: number;
}

export interface RemoteCommandResult {
  ok: boolean;
  action: string;
  delivered_to: number;
  spoken_confirmation?: string;
  command?: RemoteCommand;
}

/* ── Frontend Domain State Models ──────────────────────────────────────── */

export interface OfflinePackRecord {
  id: string;
  title: string;
  raw_text: string;
  text_signature: string;
  language: string;
  category?: string;
  color?: NoteColor;
  pinned?: boolean;
  archived?: boolean;
  sort_order?: number;
  timeline: DictationTimeline;
  settings: DictationSettings;
  packed_at: string;
  clip_count: number;
  total_bytes: number;
  clip_keys: string[];
}

export interface OfflinePackProgress {
  active: boolean;
  done: number;
  total: number;
  downloadedBytes: number;
  percent: number;
  message: string;
}

export interface StoredPreferences {
  studyMode: StudyMode;
  advanceMode: AdvanceMode;
  writingSpeed: number;
  punctuationMode: PunctuationMode;
  marksMode: MarksMode;
  cueStyle: CueStyle;
  chunkSizeEn: number;
  chunkSizeNe: number;
  chunkRepeatCount: number;
  softAutoRepeat: boolean;
  chimesEnabled: boolean;
  gentleEqEnabled: boolean;
  stripCitations: boolean;
  announceEmphasis: boolean;
  dictateQuestionText: boolean;
  audioQualityMode: AudioQualityPref;
  autoFailover: boolean;
  provider: ProviderName;
  nepaliFallback: FallbackProviderName;
  voiceEn: string;
  voiceNe: string;
  prepCooldownEnabled: boolean;
  prepCooldownSec: number;
  betweenQuestionPauseSec: number;
}

export interface DeepLinkConfig {
  note?: string;
  sample?: string;
  mode?: string;
  start?: string;
  queue?: string;
  jump?: string;
  tab?: string;
  section?: SettingsSectionId;
  blind?: boolean;
  autoplay?: boolean;
  wrap?: boolean;
  prep?: number;
  repeat?: number;
}

export type RingTone = "primary" | "success" | "info" | "warning" | "destructive";

export interface PlayerRingState {
  fraction: number;
  tone: RingTone;
  timerText: string;
  statusText: string;
}

export interface CurrentQuestionInfo {
  qId: string;
  entry: QuestionEntry | null;
  activeIdx: number;
  label: string;
}

export interface PlayerTimingSummary {
  totalSec: number;
  remainingSec: number;
  elapsedSec: number;
  isSubsetQueue: boolean;
  getRemainingAt: (index: number, elapsedInStepSec?: number) => number;
}

export type AutoSaveStatus = "idle" | "dirty" | "saving" | "saved";

export interface ResumeInfo {
  hasResume: boolean;
  eventIndex: number;
  questionId: string;
  questionLabel: string;
  remainingSec: number;
}

export interface StudyProgressUpdatePayload {
  last_event_index?: number;
  last_question_id?: string;
  completed_question_ids?: string[];
  flagged_question_ids?: string[];
}

export interface StudyProgressResponse {
  ok: boolean;
  last_event_index: number;
  last_question_id: string;
  completed_question_ids: string[];
  flagged_question_ids: string[];
}

export interface StorageStats {
  clip_count: number;
  clip_bytes: number;
  export_count: number;
  export_bytes: number;
  db_bytes: number;
  max_cache_mb: number;
}

export interface LibraryBackupPayload {
  version: number;
  exported_at: string;
  categories: string[];
  notes: Record<string, unknown>[];
}

export type OfflinePackMatchState = "none" | "fresh" | "stale";

export interface GlossaryResponse {
  use_defaults: boolean;
  defaults: Record<string, string>;
  custom: Record<string, string>;
}

export interface ProviderUsageEntry {
  provider: string;
  chars_count: number;
  clips_count: number;
  failover_count: number;
  est_cost_usd: number;
}

export interface EdgeCircuitStatus {
  is_open: boolean;
  cooldown_remaining_sec: number;
  recent_failures: number;
  threshold: number;
  cooldown_sec: number;
}

export interface ProviderUsageResponse {
  month: string;
  providers: ProviderUsageEntry[];
  edge_circuit: EdgeCircuitStatus;
}
