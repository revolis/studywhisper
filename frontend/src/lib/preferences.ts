import type {
  AudioQuality,
  AudioQualityPref,
  DictationSettings,
  MoodPresetKey,
  PunctuationMode,
  QuestionSelection,
  StoredPreferences,
  StudyMode,
} from "@/types/studywhisper";
import { normalizeQuestionSelection } from "@/lib/questions";

export const PREFS_STORAGE_KEY = "studywhisper_prefs_v2";

export const DEFAULT_PREFERENCES: StoredPreferences = {
  studyMode: "understand_and_dictate",
  advanceMode: "auto",
  writingSpeed: 1.0,
  punctuationMode: "gentle_all",
  marksMode: "cue",
  cueStyle: "concise",
  chunkSizeEn: 5,
  chunkSizeNe: 4,
  chunkRepeatCount: 3,
  softAutoRepeat: true,
  chimesEnabled: true,
  gentleEqEnabled: true,
  stripCitations: true,
  announceEmphasis: false,
  dictateQuestionText: true,
  audioQualityMode: "auto",
  autoFailover: true,
  provider: "edge",
  nepaliFallback: "edge",
  voiceEn: "en-IN-NeerjaNeural",
  voiceNe: "ne-NP-HemkalaNeural",
  prepCooldownEnabled: false,
  prepCooldownSec: 180,
  betweenQuestionPauseSec: 0,
};

export interface MoodPresetSpec {
  key: MoodPresetKey;
  title: string;
  subtitle: string;
  label: string;
  studyMode: StudyMode;
  chunkRepeatCount: number;
  writingSpeed: number;
  punctuationMode: PunctuationMode;
}

export const MOOD_PRESETS: Record<MoodPresetKey, MoodPresetSpec> = {
  calm: {
    key: "calm",
    title: "Calm Study",
    subtitle: "3× repeat · 1.0x",
    label: "Calm Study (3× Repeat · 1.0x)",
    studyMode: "understand_and_dictate",
    chunkRepeatCount: 3,
    writingSpeed: 1.0,
    punctuationMode: "gentle_all",
  },
  memorize: {
    key: "memorize",
    title: "Deep Memorize",
    subtitle: "5× repeat · 0.9x",
    label: "Deep Memorize (5× Repeat · 0.9x)",
    studyMode: "understand_and_dictate",
    chunkRepeatCount: 5,
    writingSpeed: 0.9,
    punctuationMode: "important",
  },
  fast: {
    key: "fast",
    title: "Fast Copy",
    subtitle: "1× direct · 1.3x",
    label: "Fast Copy (1× · Direct · 1.3x)",
    studyMode: "direct_chunk",
    chunkRepeatCount: 1,
    writingSpeed: 1.3,
    punctuationMode: "minimal",
  },
  listen: {
    key: "listen",
    title: "Listen Only",
    subtitle: "Hands-free review",
    label: "Listen-Only Revision",
    studyMode: "listen_only",
    chunkRepeatCount: 1,
    writingSpeed: 1.0,
    punctuationMode: "none",
  },
};

export function speedLabel(val: number): string {
  if (val <= 0.7) return `${val.toFixed(1)}x (Extra Time)`;
  if (val <= 0.9) return `${val.toFixed(1)}x (Unhurried)`;
  if (val <= 1.1) return `${val.toFixed(1)}x (Comfortable)`;
  if (val <= 1.4) return `${val.toFixed(1)}x (Brisk)`;
  return `${val.toFixed(1)}x (Fast)`;
}

export function repeatCountBadgeText(count: number): string {
  const clamped = Math.max(1, Math.min(10, Math.round(count) || 3));
  if (clamped === 1) return "1× (No repeat)";
  if (clamped === 3) return "3× Default";
  return `${clamped}× per chunk`;
}

export function clampPrepCooldownSec(sec: number): number {
  const n = Math.round(Number(sec));
  if (!Number.isFinite(n) || n <= 0) return 180;
  return Math.max(5, Math.min(3600, n));
}

export function clampBetweenQuestionPauseSec(sec: number | undefined | null): number {
  const n = Math.round(Number(sec));
  if (!Number.isFinite(n) || n === 0) return 0;
  if (n < 0) return -1;
  return Math.max(1, Math.min(60, n));
}

export function formatCountdownClock(sec: number): string {
  const s = Math.max(0, Math.ceil(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function formatPrepDurationLabel(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m > 0 && r > 0) return `${m}m ${r}s`;
  if (m > 0) return `${m}m`;
  return `${r}s`;
}

export function matchActiveMoodPreset(
  studyMode: StudyMode,
  chunkRepeatCount: number,
): MoodPresetKey | null {
  for (const preset of Object.values(MOOD_PRESETS)) {
    if (
      studyMode === preset.studyMode &&
      (studyMode === "listen_only" || chunkRepeatCount === preset.chunkRepeatCount)
    ) {
      return preset.key;
    }
  }
  return null;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
}

export function resolveEffectiveAudioQuality(mode: AudioQualityPref): AudioQuality {
  if (mode === "low_data") return "low_data";
  if (mode === "standard") return "standard";
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (conn) {
    if (conn.saveData) return "low_data";
    const eff = String(conn.effectiveType || "").toLowerCase();
    if (eff === "slow-2g" || eff === "2g" || eff === "3g") return "low_data";
    if (typeof conn.downlink === "number" && conn.downlink > 0 && conn.downlink < 2.0) {
      return "low_data";
    }
  }
  return "standard";
}

export function loadStoredPreferences(): StoredPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<StoredPreferences>;
    const rawRepeat =
      parsed.chunkRepeatCount != null
        ? Number(parsed.chunkRepeatCount)
        : typeof parsed.softAutoRepeat === "boolean"
          ? parsed.softAutoRepeat
            ? 3
            : 1
          : DEFAULT_PREFERENCES.chunkRepeatCount;
    const clampedRepeat = Math.max(1, Math.min(10, Math.round(rawRepeat) || 3));
    const clampedSpeed = Math.max(
      0.5,
      Math.min(2.0, Number(parsed.writingSpeed) || DEFAULT_PREFERENCES.writingSpeed),
    );
    return {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      writingSpeed: clampedSpeed,
      chunkRepeatCount: clampedRepeat,
      softAutoRepeat: clampedRepeat > 1,
      chunkSizeEn: Math.max(2, Math.min(8, Number(parsed.chunkSizeEn) || 5)),
      chunkSizeNe: Math.max(2, Math.min(7, Number(parsed.chunkSizeNe) || 4)),
      prepCooldownEnabled: Boolean(parsed.prepCooldownEnabled),
      prepCooldownSec: clampPrepCooldownSec(
        parsed.prepCooldownSec != null
          ? Number(parsed.prepCooldownSec)
          : DEFAULT_PREFERENCES.prepCooldownSec,
      ),
      dictateQuestionText:
        typeof parsed.dictateQuestionText === "boolean"
          ? parsed.dictateQuestionText
          : DEFAULT_PREFERENCES.dictateQuestionText,
      betweenQuestionPauseSec: clampBetweenQuestionPauseSec(
        parsed.betweenQuestionPauseSec ?? DEFAULT_PREFERENCES.betweenQuestionPauseSec,
      ),
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function saveStoredPreferences(prefs: StoredPreferences): void {
  try {
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        ...prefs,
        softAutoRepeat: prefs.chunkRepeatCount > 1,
      }),
    );
  } catch {
    // ignore private mode / quota errors
  }
}

export function buildDictationSettings(
  prefs: StoredPreferences,
  questionSelection: QuestionSelection,
  overrideAudioQuality?: AudioQuality,
): DictationSettings {
  const repeatCount = Math.max(1, Math.min(10, Math.round(prefs.chunkRepeatCount) || 3));
  return {
    study_mode: prefs.studyMode,
    chunk_repeat_count: repeatCount,
    soft_auto_repeat: repeatCount > 1,
    punctuation_mode: prefs.punctuationMode,
    writing_speed_multiplier: prefs.writingSpeed,
    chunk_size_en: prefs.chunkSizeEn,
    chunk_size_ne: prefs.chunkSizeNe,
    chimes_enabled: prefs.chimesEnabled,
    gentle_eq_enabled: prefs.gentleEqEnabled,
    announce_emphasis: Boolean(prefs.announceEmphasis),
    dictate_question_text: prefs.dictateQuestionText !== false,
    cue_style: prefs.cueStyle,
    provider: prefs.provider,
    nepali_fallback_provider: prefs.nepaliFallback,
    voice_en: prefs.voiceEn,
    voice_ne: prefs.voiceNe,
    dictation_rate: 0.9,
    understand_rate: 0.96,
    cue_rate: 1.14,
    audio_quality: overrideAudioQuality ?? resolveEffectiveAudioQuality(prefs.audioQualityMode),
    auto_failover: prefs.autoFailover,
    parse: {
      strip_citations: prefs.stripCitations,
      marks_mode: prefs.marksMode,
      inline_english_in_nepali: "dictate",
      language_override: "auto",
    },
    question_selection: normalizeQuestionSelection(questionSelection),
  };
}

export function dictationSettingsToPrefs(
  settings?: Partial<DictationSettings> | null,
  fallback: StoredPreferences = DEFAULT_PREFERENCES,
): StoredPreferences {
  if (!settings || Object.keys(settings).length === 0) {
    return { ...fallback };
  }

  const rawRepeat =
    settings.chunk_repeat_count != null
      ? Number(settings.chunk_repeat_count)
      : typeof settings.soft_auto_repeat === "boolean"
        ? settings.soft_auto_repeat
          ? 3
          : 1
        : fallback.chunkRepeatCount;
  const clampedRepeat = Math.max(1, Math.min(10, Math.round(rawRepeat) || 3));

  const rawSpeed =
    settings.writing_speed_multiplier != null
      ? Number(settings.writing_speed_multiplier)
      : fallback.writingSpeed;
  const clampedSpeed = Math.max(0.5, Math.min(2.0, Math.round(rawSpeed * 10) / 10));

  const qualityMode: AudioQualityPref =
    settings.audio_quality === "low_data"
      ? "low_data"
      : settings.audio_quality === "standard"
        ? "standard"
        : fallback.audioQualityMode;

  return {
    ...fallback,
    studyMode: settings.study_mode || fallback.studyMode,
    writingSpeed: clampedSpeed,
    punctuationMode: settings.punctuation_mode || fallback.punctuationMode,
    marksMode: settings.parse?.marks_mode || fallback.marksMode,
    cueStyle: settings.cue_style || fallback.cueStyle,
    chunkSizeEn: Math.max(2, Math.min(8, Number(settings.chunk_size_en) || fallback.chunkSizeEn)),
    chunkSizeNe: Math.max(2, Math.min(7, Number(settings.chunk_size_ne) || fallback.chunkSizeNe)),
    chunkRepeatCount: clampedRepeat,
    softAutoRepeat: clampedRepeat > 1,
    chimesEnabled:
      typeof settings.chimes_enabled === "boolean"
        ? settings.chimes_enabled
        : fallback.chimesEnabled,
    gentleEqEnabled:
      typeof settings.gentle_eq_enabled === "boolean"
        ? settings.gentle_eq_enabled
        : fallback.gentleEqEnabled,
    stripCitations:
      typeof settings.parse?.strip_citations === "boolean"
        ? settings.parse.strip_citations
        : fallback.stripCitations,
    announceEmphasis:
      typeof settings.announce_emphasis === "boolean"
        ? settings.announce_emphasis
        : fallback.announceEmphasis,
    dictateQuestionText:
      typeof settings.dictate_question_text === "boolean"
        ? settings.dictate_question_text
        : fallback.dictateQuestionText,
    audioQualityMode: qualityMode,
    autoFailover:
      typeof settings.auto_failover === "boolean"
        ? settings.auto_failover
        : fallback.autoFailover,
    provider: settings.provider || fallback.provider,
    nepaliFallback: settings.nepali_fallback_provider || fallback.nepaliFallback,
    voiceEn: settings.voice_en || fallback.voiceEn,
    voiceNe: settings.voice_ne || fallback.voiceNe,
  };
}

export function shortVoiceName(voiceId: string | undefined | null, fallback: string): string {
  const raw = (voiceId || "").trim();
  if (!raw) return fallback;
  const neuralMatch = raw.match(/^[a-z]{2}-[A-Z]{2}-([A-Za-z]+?)(?:Multilingual)?Neural$/);
  if (neuralMatch) return neuralMatch[1];
  return raw;
}

export interface NoteSettingsSummary {
  modeLabel: string;
  repeatShort: string;
  speedShort: string;
  voiceEnShort: string;
  voiceNeShort: string;
  compactCardLine: string;
  workspaceSummaryLine: string;
}

export function formatNoteSettingsSummary(
  settings?: Partial<DictationSettings> | null,
  language?: string,
): NoteSettingsSummary {
  const p = dictationSettingsToPrefs(settings);
  const modeLabel =
    p.studyMode === "direct_chunk"
      ? "Direct Chunk"
      : p.studyMode === "listen_only"
        ? "Listen Only"
        : "Understand + Dictate";
  const repeatShort = p.studyMode === "listen_only" ? "Listen" : `${p.chunkRepeatCount}×`;
  const speedShort = `${p.writingSpeed.toFixed(1)}x`;
  const voiceEnShort = shortVoiceName(p.voiceEn, "Neerja");
  const voiceNeShort = shortVoiceName(p.voiceNe, "Hemkala");
  const primaryVoice = language === "ne" ? voiceNeShort : voiceEnShort;
  return {
    modeLabel,
    repeatShort,
    speedShort,
    voiceEnShort,
    voiceNeShort,
    compactCardLine: `${repeatShort} · ${primaryVoice}`,
    workspaceSummaryLine: `${modeLabel} · ${p.studyMode === "listen_only" ? "Hands-Free" : `${p.chunkRepeatCount}× Repeat`} · ${speedShort} · ${voiceEnShort} / ${voiceNeShort}`,
  };
}
