import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import type {
  AppTab,
  AudioQuality,
  AutoSaveStatus,
  CredentialsPayload,
  CurrentQuestionInfo,
  DeepLinkConfig,
  DetectQuestionsResponse,
  DictationEvent,
  DictationSettings,
  DictationTimeline,
  ExportedFileItem,
  ExportJob,
  FallbackProviderName,
  GenerateJobStatus,
  IosLibraryMenuItem,
  Language,
  LibraryNote,
  MoodPresetKey,
  NetworkConfig,
  NoteColor,
  NoteMetaPatch,
  NotesViewMode,
  OfflinePackMatchState,
  OfflinePackProgress,
  OfflinePackRecord,
  PlayerRingState,
  PlayerTimingSummary,
  ProviderName,
  ProviderStatusMap,
  QuestionEntry,
  QuestionSelection,
  QuestionSelectionMode,
  RemoteCommand,
  RemoteStatePayload,
  ReorderNoteItem,
  ResolvedTheme,
  ResumeInfo,
  SampleItem,
  ScriptStatus,
  SettingsSectionId,
  ShortcutRecipe,
  StoredPreferences,
  ThemePreference,
  VoiceCatalog,
} from "@/types/studywhisper";
import {
  ApiError,
  apiBuildTimeline,
  apiCancelMp3Export,
  apiCancelNoteGeneration,
  apiDeleteExport,
  apiDeleteNote,
  apiDetectQuestions,
  apiDuplicateNote,
  apiFetchSpellAudio,
  apiGenerateNoteScript,
  apiGetAuthStatus,
  apiGetExportStatus,
  apiGetGenerateStatus,
  apiGetHealth,
  apiGetIosLibraryMenu,
  apiGetIosRecipes,
  apiGetNetworkConfig,
  apiGetNote,
  apiGetSamples,
  apiGetVoices,
  apiImportSampleAsNote,
  apiListExports,
  apiListLibrary,
  apiLoginPin,
  apiLogout,
  apiSaveCredentials,
  apiSaveNote,
  apiSendRemoteCommand,
  apiStartMp3Export,
  apiStartNoteGeneration,
  apiTestVoiceSample,
  apiUpdateNetworkConfig,
  apiUpdateNoteProgress,
  apiUpdateNoteSettings,
  apiUpdateNoteStudyProgress,
  createCategory,
  fetchCategories,
  patchNoteMeta,
  removeCategory,
  reorderLibraryNotes,
  setUnauthorizedHandler,
  UnauthorizedError,
} from "@/lib/api";
import { StudyAudioEngine } from "@/lib/audioEngine";
import {
  loadOfflinePacksFromDB,
  matchOfflinePackForNote,
} from "@/lib/offlineStorage";
import {
  DEFAULT_CATEGORIES,
  suggestTitleFromText,
} from "@/lib/noteColors";
import {
  buildDictationSettings,
  clampBetweenQuestionPauseSec,
  clampPrepCooldownSec,
  DEFAULT_PREFERENCES,
  dictationSettingsToPrefs,
  loadStoredPreferences,
  matchActiveMoodPreset,
  MOOD_PRESETS,
  resolveEffectiveAudioQuality,
  saveStoredPreferences,
} from "@/lib/preferences";
import {
  clearLocalStudyProgress,
  loadAllLocalStudyProgress,
  loadLocalStudyProgress,
  mergeStudyProgress,
  saveLocalStudyProgress,
} from "@/lib/studyProgress";
import {
  buildTimelineLocallyFromPack,
  computeTimelineTiming,
  evaluateExpressionLocally,
  findQuestionByQuery,
  formatDuration,
  formatQTag,
  getCustomBaseSelectedQuestions,
  getNoteSignature,
  getPreviewSelectedQuestions,
  normalizeQuestionSelection,
} from "@/lib/questions";
import { parseDeepLinkParams } from "@/hooks/useDeepLink";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useOfflinePacker } from "@/hooks/useOfflinePacker";
import { useRemoteControl } from "@/hooks/useRemoteControl";
import { useTheme } from "@/hooks/useTheme";

export interface ConfirmDeleteTarget {
  kind: "note" | "pack";
  id: string;
  title: string;
}

export interface BuildTimelineOptions {
  keepCompleted?: boolean;
  overrideText?: string;
  overrideSelection?: QuestionSelection;
  overridePrefs?: StoredPreferences;
}

const NOTES_VIEW_STORAGE_KEY = "studywhisper_notes_view_v1";

function loadStoredNotesViewMode(): NotesViewMode {
  try {
    const raw = localStorage.getItem(NOTES_VIEW_STORAGE_KEY);
    if (raw === "grid" || raw === "list") return raw;
  } catch {
    // ignore storage errors
  }
  return "list";
}

function sortNotesCanonical(notes: LibraryNote[]): LibraryNote[] {
  return [...notes].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const orderDiff = (a.sort_order ?? 0) - (b.sort_order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
  });
}

const DEFAULT_SELECTION: QuestionSelection = {
  mode: "all",
  start_question: null,
  wrap_around: true,
  selected_questions: [],
  expression: "",
  continue_after_custom: false,
  continue_from: null,
  include_preamble: true,
};

function mergeNoteSettingsWithSessionPrefs(
  settings: Partial<DictationSettings> | null | undefined,
  sessionPrefs: StoredPreferences,
): StoredPreferences {
  return {
    ...dictationSettingsToPrefs(settings, sessionPrefs),
    advanceMode: sessionPrefs.advanceMode,
    prepCooldownEnabled: sessionPrefs.prepCooldownEnabled,
    prepCooldownSec: sessionPrefs.prepCooldownSec,
    betweenQuestionPauseSec: sessionPrefs.betweenQuestionPauseSec,
  };
}

function doesFullTimelineMatchScriptPrefs(
  fullTl: DictationTimeline | null,
  p: StoredPreferences,
): boolean {
  if (!fullTl?.settings) return false;
  const s = fullTl.settings;
  return (
    s.study_mode === p.studyMode &&
    (s.chunk_repeat_count ?? (s.soft_auto_repeat === false ? 1 : 3)) === p.chunkRepeatCount &&
    s.punctuation_mode === p.punctuationMode &&
    s.cue_style === p.cueStyle &&
    s.chunk_size_en === p.chunkSizeEn &&
    s.chunk_size_ne === p.chunkSizeNe &&
    s.chimes_enabled === p.chimesEnabled &&
    Boolean(s.announce_emphasis) === Boolean(p.announceEmphasis) &&
    (s.dictate_question_text ?? true) === (p.dictateQuestionText !== false) &&
    (s.parse?.marks_mode ?? "cue") === p.marksMode &&
    (s.parse?.strip_citations ?? true) === p.stripCitations
  );
}

const DEFAULT_RING: PlayerRingState = {
  fraction: 1,
  tone: "primary",
  timerText: "Ready",
  statusText: "Press Play",
};

const DEFAULT_NETWORK_CONFIG: NetworkConfig = {
  lan_url: "",
  public_base_url: "",
  effective_phone_url: "",
};

function derivePhraseDisplay(
  tl: DictationTimeline | null,
  idx: number,
  allQuestions: QuestionEntry[],
): { phrase: string; upcoming: string; contextLabel: string } {
  if (!tl || !tl.events.length) {
    return {
      phrase: "Press Play to begin your gentle study dictation.",
      upcoming: "",
      contextLabel: "Ready to study",
    };
  }
  const events = tl.events;
  const safeIdx = Math.max(0, Math.min(idx, events.length - 1));
  const ev: DictationEvent = events[safeIdx];

  let phrase = "";
  if (ev.display_text && ev.kind !== "chime") {
    phrase = ev.display_text;
  } else {
    // Look ahead inside the same question so chime events never show stale text from a previous question
    for (let j = safeIdx + 1; j < Math.min(events.length, safeIdx + 5); j++) {
      if (ev.question_id && events[j].question_id && events[j].question_id !== ev.question_id) {
        break;
      }
      if (events[j].display_text && events[j].kind !== "chime" && events[j].kind !== "pause") {
        phrase = events[j].display_text;
        break;
      }
    }
    if (!phrase && ev.question_id) {
      const qEntry = allQuestions.find((q) => q.question_id === ev.question_id);
      if (qEntry?.title_preview) phrase = qEntry.title_preview;
    }
    if (!phrase) {
      for (let j = safeIdx - 1; j >= Math.max(0, safeIdx - 4); j--) {
        if (events[j].display_text && events[j].kind !== "chime" && events[j].kind !== "pause") {
          phrase = events[j].display_text;
          break;
        }
      }
    }
  }

  let upcoming = "";
  for (let j = safeIdx + 1; j < events.length; j++) {
    if (events[j].kind === "chunk" || events[j].kind === "understand") {
      upcoming = events[j].display_text;
      break;
    }
  }

  return {
    phrase: phrase || "Press Play to begin your gentle study dictation.",
    upcoming: upcoming ? `Up next: ${upcoming}` : "End of answer",
    contextLabel: ev.context_label || ev.kind,
  };
}

export interface StudyWhisperContextValue {
  // Navigation, Theme & Connectivity
  activeTab: AppTab;
  switchTab: (tab: AppTab) => void;
  settingsSection: SettingsSectionId;
  setSettingsSection: (section: SettingsSectionId) => void;
  openSettingsSection: (section: SettingsSectionId) => void;
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
  isOnline: boolean;

  // Auth & PIN Lock Gate
  authEnabled: boolean;
  authenticated: boolean;
  authChecked: boolean;
  publicUnprotectedWarning: boolean;
  shortcutToken: string;
  pinLockOpen: boolean;
  pinError: string;
  loginWithPin: (pin: string) => Promise<boolean>;
  lockAndLogout: () => Promise<void>;

  // Modals & Overlays
  libraryOpen: boolean;
  setLibraryOpen: (open: boolean) => void;
  newNoteDialogOpen: boolean;
  setNewNoteDialogOpen: (open: boolean) => void;
  noteSettingsTargetId: string | null;
  openNoteSettings: (noteId: string) => void;
  closeNoteSettings: () => void;
  downloadDialogNoteId: string | null;
  openNoteDownloadDialog: (noteId: string) => void;
  closeNoteDownloadDialog: () => void;
  apiKeysOpen: boolean;
  setApiKeysOpen: (open: boolean) => void;
  launchPromptOpen: boolean;
  setLaunchPromptOpen: (open: boolean) => void;
  jumpDialogOpen: boolean;
  setJumpDialogOpen: (open: boolean) => void;
  blindOverlayOpen: boolean;
  openBlindOverlay: () => void;
  closeBlindOverlay: () => void;
  confirmDeleteTarget: ConfirmDeleteTarget | null;
  requestConfirmDelete: (target: ConfirmDeleteTarget) => void;
  closeConfirmDelete: () => void;
  executeConfirmDelete: () => Promise<void>;

  // Notes-First Workspace & Generation Lifecycle (Phase 9 & Phase 10 Canvas)
  openedNoteId: string | null;
  currentNote: LibraryNote | null;
  scriptStatus: ScriptStatus;
  generatingNoteId: string | null;
  isGeneratingScript: boolean;
  generateProgress: GenerateJobStatus | null;
  cancelNoteGeneration: () => Promise<void>;
  packingNoteId: string | null;
  categories: string[];
  addCategory: (name: string) => Promise<boolean>;
  deleteCategory: (name: string) => Promise<boolean>;
  notesViewMode: NotesViewMode;
  setNotesViewMode: (mode: NotesViewMode) => void;
  updateNoteMeta: (noteId: string, meta: NoteMetaPatch) => Promise<LibraryNote | null>;
  togglePinNote: (noteId: string) => Promise<void>;
  duplicateNote: (noteId: string) => Promise<LibraryNote | null>;
  toggleArchiveNote: (noteId: string) => Promise<void>;
  reorderNotes: (items: ReorderNoteItem[]) => Promise<void>;
  openNoteWorkspace: (noteId: string) => Promise<void>;
  closeNoteWorkspace: () => void;
  createNewNote: (
    title: string,
    initialText?: string,
    opts?: { category?: string; color?: NoteColor; pinned?: boolean; openAfterCreate?: boolean },
  ) => Promise<LibraryNote | null>;
  importSampleAsNote: (sampleId: string) => Promise<LibraryNote | null>;
  saveNoteSettings: (
    noteId: string,
    settings: DictationSettings,
    andGenerate?: boolean,
  ) => Promise<LibraryNote | null>;
  generateScriptAndVoiceForNote: (
    noteId?: string,
    overrideSettings?: DictationSettings,
  ) => Promise<DictationTimeline | null>;
  playNoteFromHome: (noteId: string) => Promise<void>;
  packNoteFromHome: (noteId: string) => Promise<OfflinePackRecord | null>;
  exportNoteMp3FromHome: (noteId: string) => Promise<void>;

  // Note Editor & Timeline
  noteTitle: string;
  setNoteTitle: (title: string) => void;
  rawText: string;
  setRawText: (text: string) => void;
  currentNoteId: string | null;
  isDirty: boolean;
  autoSaveStatus: AutoSaveStatus;
  flushUnsavedNote: () => Promise<LibraryNote | null>;
  samples: SampleItem[];
  loadSample: (sampleId: string) => Promise<void>;
  saveCurrentNote: () => Promise<LibraryNote | null>;
  timeline: DictationTimeline | null;
  isBuildingTimeline: boolean;
  buildTimeline: (silent?: boolean, opts?: BuildTimelineOptions) => Promise<DictationTimeline | null>;
  startStudyFlow: () => Promise<void>;
  rememberLaunchChoiceForCurrentNote: () => void;

  // Question Navigator & Custom Queue
  allQuestions: QuestionEntry[];
  activeQuestions: QuestionEntry[];
  questionSelection: QuestionSelection;
  customExprInput: string;
  setCustomExprInput: (expr: string) => void;
  setQuestionMode: (mode: QuestionSelectionMode) => void;
  setStartQuestion: (canonicalNumber: string, autoRebuild?: boolean) => Promise<void>;
  setWrapAround: (enabled: boolean) => Promise<void>;
  setCustomContinuation: (enabled: boolean, continueFrom?: string | null) => Promise<void>;
  toggleCustomQuestionChip: (questionId: string) => Promise<void>;
  applyCustomExpression: (expr: string, silentToast?: boolean) => Promise<boolean>;
  previewQuestionExpression: (expr: string) => Promise<DetectQuestionsResponse | null>;
  selectAllCustomQuestions: () => Promise<void>;
  clearCustomQuestions: () => void;
  reverseCustomQuestions: () => Promise<void>;
  launchWithSelection: (selection: QuestionSelection, rememberForNote: boolean) => Promise<void>;

  // Preferences, Voices, Providers & Mood Presets
  prefs: StoredPreferences;
  updatePrefs: (
    patch: Partial<StoredPreferences>,
    opts?: { rebuild?: boolean; invalidateAudio?: boolean },
  ) => void;
  applyMoodPreset: (key: MoodPresetKey) => void;
  activeMoodPreset: MoodPresetKey | null;
  effectiveAudioQuality: AudioQuality;
  voiceCatalog: VoiceCatalog;
  providerStatus: ProviderStatusMap;
  saveCredentials: (payload: CredentialsPayload) => Promise<boolean>;
  testVoiceSample: (
    lang: Language,
    override?: {
      provider?: ProviderName;
      nepaliFallback?: FallbackProviderName;
      voiceEn?: string;
      voiceNe?: string;
      gentleEqEnabled?: boolean;
    },
  ) => Promise<void>;

  // Eyes-Free Study Player
  currentIndex: number;
  playerTiming: PlayerTimingSummary;
  isPlaying: boolean;
  waitingForTap: boolean;
  prepCountdownActive: boolean;
  prepCountdownRemainingSec: number;
  prepCountdownTotalSec: number;
  skipPrepCountdown: () => void;
  cancelPrepCountdown: () => void;
  isInWritingPause: boolean;
  isBetweenQuestionPause: boolean;
  skipBetweenQuestionPause: () => void;
  eyesFreeHidden: boolean;
  toggleEyesFreeHidden: () => void;
  autoplayBlocked: boolean;
  dismissAutoplayBanner: () => void;
  ringState: PlayerRingState;
  blindStatusText: string;
  currentPhrase: string;
  upcomingPreview: string;
  currentContextLabel: string;
  currentQuestionInfo: CurrentQuestionInfo;
  completedQuestionIds: Set<string>;
  flaggedQuestionIds: Set<string>;
  toggleFlagQuestion: (questionId: string) => void;
  toggleCompleteQuestion: (questionId: string) => void;
  resumeInfo: ResumeInfo;
  resumeSavedProgress: (rememberForNote?: boolean) => Promise<void>;
  launchFlaggedOrUnfinished: (kind: "flagged" | "unfinished") => Promise<void>;
  unlockMobileAudio: () => void;
  startOrResume: (opts?: { allowPrepCooldown?: boolean }) => Promise<void>;
  stopPlayback: () => void;
  togglePlayPause: () => void;
  advanceManualTap: () => void;
  jumpToIndex: (idx: number, autoPlay?: boolean) => void;
  repeatCurrentChunk: () => void;
  repeatCurrentChunkSlow: () => void;
  isSpellingChunk: boolean;
  spellCurrentChunk: () => Promise<void>;
  extendCurrentPause: (extraSec?: number) => void;
  skipToNextChunk: () => void;
  prevSentence: () => void;
  jumpToQuestion: (target: string | QuestionEntry, autoPlay?: boolean) => Promise<boolean>;
  jumpToAdjacentQuestion: (delta: -1 | 1) => void;
  adjustPauseSpeed: (delta: number) => void;
  changeLiveRepeatCount: (count: number) => Promise<void>;
  toggleAdvanceMode: () => void;

  // Offline School Packs
  offlinePacks: OfflinePackRecord[];
  activeOfflinePack: OfflinePackRecord | null;
  activeOfflinePackState: OfflinePackMatchState;
  packProgress: OfflinePackProgress;
  isPackingOffline: boolean;
  packCurrentNote: () => Promise<OfflinePackRecord | null>;
  packSpecificNote: (note: {
    id?: string | null;
    title: string;
    raw_text: string;
  }) => Promise<OfflinePackRecord | null>;
  cancelOfflinePack: () => void;
  loadOfflinePack: (pack: OfflinePackRecord, switchToStudy?: boolean) => void;
  removeOfflinePackById: (packId: string) => Promise<void>;
  refreshOfflinePacks: () => Promise<void>;

  // Server Library
  libraryNotes: LibraryNote[];
  libraryLoading: boolean;
  refreshLibraryNotes: () => Promise<void>;
  openLibraryNote: (note: LibraryNote) => Promise<void>;
  deleteLibraryNoteById: (noteId: string) => Promise<void>;

  // Offline MP3 Export
  exportTitle: string;
  setExportTitle: (t: string) => void;
  exportBitrate: string;
  setExportBitrate: (b: string) => void;
  exportJob: ExportJob | null;
  isExporting: boolean;
  exportsList: ExportedFileItem[];
  startMp3Export: (override?: {
    text?: string;
    title?: string;
    settings?: DictationSettings;
  }) => Promise<void>;
  cancelMp3Export: () => Promise<void>;
  deleteExportedMp3: (filename: string) => Promise<void>;
  refreshExportsList: () => Promise<void>;

  // iPhone 17 & Apple Shortcuts Hub
  remoteConnected: boolean;
  networkConfig: NetworkConfig;
  qrCacheBuster: number;
  refreshQr: () => void;
  iosRecipes: ShortcutRecipe[];
  iosLibraryItems: IosLibraryMenuItem[];
  refreshIosHub: () => Promise<void>;
  savePublicBaseUrl: (url: string) => Promise<boolean>;
  testRemoteRecipe: (recipe: ShortcutRecipe) => Promise<void>;
  applyDeepLink: (cfg: DeepLinkConfig) => Promise<void>;
  getEffectiveBaseUrl: () => string;
}

const StudyWhisperContext = createContext<StudyWhisperContextValue | null>(null);

export function StudyWhisperProvider({ children }: { children: ReactNode }) {
  const { theme, resolvedTheme, setTheme } = useTheme();

  // Connectivity
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  );

  // Navigation
  const [activeTab, setActiveTab] = useState<AppTab>("prepare");
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("general");

  // Auth
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [authChecked, setAuthChecked] = useState(false);
  const [publicUnprotectedWarning, setPublicUnprotectedWarning] = useState(false);
  const [shortcutToken, setShortcutToken] = useState("");
  const [pinLockOpen, setPinLockOpen] = useState(false);
  const [pinError, setPinError] = useState("");
  const appBootedRef = useRef(false);

  // Modals & Overlays
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [newNoteDialogOpen, setNewNoteDialogOpen] = useState(false);
  const [noteSettingsTargetId, setNoteSettingsTargetId] = useState<string | null>(null);
  const [downloadDialogNoteId, setDownloadDialogNoteId] = useState<string | null>(null);
  const [apiKeysOpen, setApiKeysOpenState] = useState(false);
  const [launchPromptOpen, setLaunchPromptOpen] = useState(false);
  const [jumpDialogOpen, setJumpDialogOpen] = useState(false);
  const [blindOverlayOpen, setBlindOverlayOpen] = useState(false);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<ConfirmDeleteTarget | null>(null);

  // Notes-First Workspace & Generation State (Phase 9, 10 & 13)
  const [openedNoteId, setOpenedNoteId] = useState<string | null>(null);
  const [scriptStatus, setScriptStatus] = useState<ScriptStatus>("not_generated");
  const [generatingNoteId, setGeneratingNoteId] = useState<string | null>(null);
  const [generateProgress, setGenerateProgress] = useState<GenerateJobStatus | null>(null);
  const activeGenerateJobIdRef = useRef<string | null>(null);
  const [packingNoteId, setPackingNoteId] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>(() => [...DEFAULT_CATEGORIES]);
  const [notesViewMode, setNotesViewModeState] = useState<NotesViewMode>(() =>
    loadStoredNotesViewMode(),
  );
  const fullGeneratedTimelineRef = useRef<DictationTimeline | null>(null);

  const setNotesViewMode = useCallback((mode: NotesViewMode) => {
    setNotesViewModeState(mode);
    try {
      localStorage.setItem(NOTES_VIEW_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  // Note & Timeline
  const [noteTitle, setNoteTitleState] = useState("");
  const [rawText, setRawTextState] = useState("");
  const [currentNoteId, setCurrentNoteId] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState<AutoSaveStatus>("idle");
  const [samples, setSamples] = useState<SampleItem[]>([]);
  const [timeline, setTimeline] = useState<DictationTimeline | null>(null);
  const [isBuildingTimeline, setIsBuildingTimeline] = useState(false);
  const lastBuiltTextRef = useRef("");
  const lastSavedTitleRef = useRef("");
  const lastSavedTextRef = useRef("");
  const autoSaveTimerRef = useRef<number | null>(null);
  const flushInFlightRef = useRef<Promise<LibraryNote | null> | null>(null);
  const skipLaunchPromptKeyRef = useRef<string | null>(null);
  const detectDebounceRef = useRef<number | null>(null);

  // Question Navigator
  const [allQuestions, setAllQuestions] = useState<QuestionEntry[]>([]);
  const [activeQuestions, setActiveQuestions] = useState<QuestionEntry[]>([]);
  const [questionSelection, setQuestionSelection] = useState<QuestionSelection>(DEFAULT_SELECTION);
  const [customExprInput, setCustomExprInput] = useState("");
  const lastAppliedCustomInputRef = useRef("");

  // Preferences, Voices & Providers
  const [prefs, setPrefs] = useState<StoredPreferences>(() => loadStoredPreferences());
  const [voiceCatalog, setVoiceCatalog] = useState<VoiceCatalog>({});
  const [providerStatus, setProviderStatus] = useState<ProviderStatusMap>({});
  const [effectiveAudioQuality, setEffectiveAudioQuality] = useState<AudioQuality>(() =>
    resolveEffectiveAudioQuality(loadStoredPreferences().audioQualityMode),
  );

  // Player state
  const [currentIndex, setCurrentIndex] = useState(0);
  const [stepElapsedSec, setStepElapsedSec] = useState(0);
  const [isSessionCompleted, setIsSessionCompleted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [waitingForTap, setWaitingForTap] = useState(false);
  const [prepCountdownActive, setPrepCountdownActive] = useState(false);
  const [prepCountdownRemainingSec, setPrepCountdownRemainingSec] = useState(0);
  const [prepCountdownTotalSec, setPrepCountdownTotalSec] = useState(0);
  const [isInWritingPause, setIsInWritingPause] = useState(false);
  const [isBetweenQuestionPause, setIsBetweenQuestionPause] = useState(false);
  const [isSpellingChunk, setIsSpellingChunk] = useState(false);
  const isSpellingChunkRef = useRef(false);
  const [eyesFreeHidden, setEyesFreeHidden] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [ringState, setRingState] = useState<PlayerRingState>(DEFAULT_RING);
  const [blindStatusText, setBlindStatusText] = useState("Tap anywhere to Play");
  const [completedQuestionIds, setCompletedQuestionIds] = useState<Set<string>>(() => new Set());
  const [flaggedQuestionIds, setFlaggedQuestionIds] = useState<Set<string>>(() => new Set());
  const [currentQuestionId, setCurrentQuestionId] = useState("");

  // Offline Packs & Library
  const [offlinePacks, setOfflinePacks] = useState<OfflinePackRecord[]>([]);
  const [libraryNotes, setLibraryNotes] = useState<LibraryNote[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);

  // Export
  const [exportTitle, setExportTitle] = useState("");
  const [exportBitrate, setExportBitrate] = useState("96k");
  const [exportJob, setExportJob] = useState<ExportJob | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportsList, setExportsList] = useState<ExportedFileItem[]>([]);
  const exportPollTimerRef = useRef<number | null>(null);
  const activeExportJobIdRef = useRef<string | null>(null);

  // iPhone 17 & Shortcuts Hub
  const [networkConfig, setNetworkConfig] = useState<NetworkConfig>(DEFAULT_NETWORK_CONFIG);
  const [qrCacheBuster, setQrCacheBuster] = useState(0);
  const [iosRecipes, setIosRecipes] = useState<ShortcutRecipe[]>([]);
  const [iosLibraryItems, setIosLibraryItems] = useState<IosLibraryMenuItem[]>([]);

  // Active matched offline pack (with staleness detection) & active LibraryNote metadata
  const currentNote = useMemo(() => {
    const id = openedNoteId || currentNoteId;
    if (!id) return null;
    return libraryNotes.find((n) => n.id === id) || null;
  }, [libraryNotes, openedNoteId, currentNoteId]);
  const activeOfflinePackMatch = useMemo(
    () =>
      matchOfflinePackForNote(offlinePacks, {
        id: currentNoteId,
        raw_text: rawText,
        text_signature: currentNote?.text_signature,
      }),
    [offlinePacks, currentNoteId, rawText, currentNote?.text_signature],
  );
  const activeOfflinePack = activeOfflinePackMatch.pack;
  const activeOfflinePackState = activeOfflinePackMatch.state;

  // Refs mirroring reactive state for imperative audio engine & SSE callbacks (zero stale closures)
  const timelineRef = useRef(timeline);
  const prefsRef = useRef(prefs);
  const rawTextRef = useRef(rawText);
  const noteTitleRef = useRef(noteTitle);
  const currentNoteIdRef = useRef(currentNoteId);
  const openedNoteIdRef = useRef(openedNoteId);
  const scriptStatusRef = useRef(scriptStatus);
  const libraryNotesRef = useRef(libraryNotes);
  const questionSelectionRef = useRef(questionSelection);
  const allQuestionsRef = useRef(allQuestions);
  const activeQuestionsRef = useRef(activeQuestions);
  const activeOfflinePackRef = useRef(activeOfflinePack);
  const activeOfflinePackStateRef = useRef(activeOfflinePackState);
  const offlinePacksRef = useRef(offlinePacks);
  const blindOverlayOpenRef = useRef(blindOverlayOpen);
  const isPlayingRef = useRef(isPlaying);
  const waitingForTapRef = useRef(waitingForTap);
  const prepCountdownActiveRef = useRef(prepCountdownActive);
  const currentIndexRef = useRef(currentIndex);
  const currentQuestionIdRef = useRef(currentQuestionId);
  const completedQuestionIdsRef = useRef(completedQuestionIds);
  const flaggedQuestionIdsRef = useRef(flaggedQuestionIds);
  const isDirtyRef = useRef(isDirty);
  const authEnabledRef = useRef(authEnabled);
  const authenticatedRef = useRef(authenticated);
  const samplesRef = useRef(samples);
  const progressPersistTimerRef = useRef<number | null>(null);
  const speedSyncTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    timelineRef.current = timeline;
    prefsRef.current = prefs;
    rawTextRef.current = rawText;
    noteTitleRef.current = noteTitle;
    currentNoteIdRef.current = currentNoteId;
    openedNoteIdRef.current = openedNoteId;
    scriptStatusRef.current = scriptStatus;
    libraryNotesRef.current = libraryNotes;
    questionSelectionRef.current = questionSelection;
    allQuestionsRef.current = allQuestions;
    activeQuestionsRef.current = activeQuestions;
    activeOfflinePackRef.current = activeOfflinePack;
    activeOfflinePackStateRef.current = activeOfflinePackState;
    offlinePacksRef.current = offlinePacks;
    blindOverlayOpenRef.current = blindOverlayOpen;
    isPlayingRef.current = isPlaying;
    waitingForTapRef.current = waitingForTap;
    prepCountdownActiveRef.current = prepCountdownActive;
    currentIndexRef.current = currentIndex;
    currentQuestionIdRef.current = currentQuestionId;
    completedQuestionIdsRef.current = completedQuestionIds;
    flaggedQuestionIdsRef.current = flaggedQuestionIds;
    isDirtyRef.current = isDirty;
    authEnabledRef.current = authEnabled;
    authenticatedRef.current = authenticated;
    samplesRef.current = samples;
  });

  const upsertLocalLibraryNote = useCallback((saved: LibraryNote) => {
    const slim: LibraryNote = { ...saved };
    delete slim.generated_timeline;
    setLibraryNotes((prev) => {
      const idx = prev.findIndex((n) => n.id === slim.id);
      const merged =
        idx >= 0
          ? prev.map((n) => (n.id === slim.id ? slim : n))
          : [slim, ...prev];
      const next = sortNotesCanonical(merged);
      libraryNotesRef.current = next;
      return next;
    });
  }, []);

  const refreshCategories = useCallback(async () => {
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return;
    try {
      const list = await fetchCategories();
      if (list.length) {
        setCategories(list);
      }
    } catch {
      // ignore
    }
  }, []);

  const addCategory = useCallback(async (name: string): Promise<boolean> => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error("Enter a subject name.");
      return false;
    }
    try {
      const updated = await createCategory(trimmed);
      if (updated.length) {
        setCategories(updated);
      }
      toast.success(`Added subject "${trimmed}"`);
      return true;
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Could not add subject");
      }
      return false;
    }
  }, []);

  const deleteCategory = useCallback(
    async (name: string): Promise<boolean> => {
      if (name === "General") {
        toast.error("Cannot delete General category.");
        return false;
      }
      try {
        const updated = await removeCategory(name);
        if (updated.length) {
          setCategories(updated);
        }
        setLibraryNotes((prev) => {
          const next = prev.map((n) =>
            n.category === name ? { ...n, category: "General" } : n,
          );
          libraryNotesRef.current = next;
          return next;
        });
        toast(`Removed "${name}" — notes moved to General`);
        return true;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Could not remove subject");
        }
        return false;
      }
    },
    [],
  );

  const updateNoteMeta = useCallback(
    async (noteId: string, meta: NoteMetaPatch): Promise<LibraryNote | null> => {
      const prevNotes = libraryNotesRef.current;
      const target = prevNotes.find((n) => n.id === noteId);

      // Optimistic update for snappy Apple-native responsiveness
      if (target) {
        const targetPinned = meta.pinned !== undefined ? meta.pinned : Boolean(target.pinned);
        let nextSortOrder = target.sort_order ?? 0;
        if (meta.pinned !== undefined && meta.pinned !== Boolean(target.pinned)) {
          const groupOrders = prevNotes
            .filter((n) => Boolean(n.pinned) === targetPinned)
            .map((n) => n.sort_order ?? 0);
          nextSortOrder = groupOrders.length ? Math.min(...groupOrders) - 1 : 0;
        }
        const optimistic: LibraryNote = {
          ...target,
          category: meta.category !== undefined ? meta.category : target.category,
          color: meta.color !== undefined ? meta.color : target.color,
          pinned: targetPinned,
          archived: meta.archived !== undefined ? meta.archived : Boolean(target.archived),
          sort_order: nextSortOrder,
        };
        const nextList = sortNotesCanonical(
          prevNotes.map((n) => (n.id === noteId ? optimistic : n)),
        );
        libraryNotesRef.current = nextList;
        setLibraryNotes(nextList);
      }

      try {
        const updated = await patchNoteMeta(noteId, meta);
        upsertLocalLibraryNote(updated);
        if (meta.category) {
          setCategories((prev) =>
            prev.includes(meta.category as string) ? prev : [...prev, meta.category as string],
          );
        }
        return updated;
      } catch (err) {
        // Rollback optimistic change
        libraryNotesRef.current = prevNotes;
        setLibraryNotes(prevNotes);
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to update note");
        }
        return null;
      }
    },
    [upsertLocalLibraryNote],
  );

  const togglePinNote = useCallback(
    async (noteId: string) => {
      const existing = libraryNotesRef.current.find((n) => n.id === noteId);
      const nextPinned = !existing?.pinned;
      const updated = await updateNoteMeta(noteId, { pinned: nextPinned });
      if (updated) {
        toast(nextPinned ? "Pinned to top" : "Unpinned");
      }
    },
    [updateNoteMeta],
  );

  const reorderNotes = useCallback(async (items: ReorderNoteItem[]) => {
    if (!items.length) return;
    const prevNotes = libraryNotesRef.current;
    const map = new Map(items.map((item) => [item.id, item]));

    // 0ms optimistic reorder so pointer drop settles instantaneously
    const optimistic = sortNotesCanonical(
      prevNotes.map((n) => {
        const patch = map.get(n.id);
        return patch ? { ...n, pinned: patch.pinned, sort_order: patch.sort_order } : n;
      }),
    );
    libraryNotesRef.current = optimistic;
    setLibraryNotes(optimistic);

    try {
      const fresh = await reorderLibraryNotes(items);
      if (fresh.length) {
        const sorted = sortNotesCanonical(fresh);
        libraryNotesRef.current = sorted;
        setLibraryNotes(sorted);
      }
    } catch (err) {
      libraryNotesRef.current = prevNotes;
      setLibraryNotes(prevNotes);
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Failed to save note order");
      }
    }
  }, []);

  const notifyToast = useCallback((msg: string, variant: "info" | "success" | "error" = "info") => {
    if (variant === "success") toast.success(msg);
    else if (variant === "error") toast.error(msg);
    else toast(msg);
  }, []);

  // Re-evaluate effective audio quality when prefs or network connection changes
  useEffect(() => {
    const syncQuality = () =>
      setEffectiveAudioQuality(resolveEffectiveAudioQuality(prefsRef.current.audioQualityMode));
    syncQuality();
    const nav = navigator as Navigator & {
      connection?: EventTarget;
      mozConnection?: EventTarget;
      webkitConnection?: EventTarget;
    };
    const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
    conn?.addEventListener?.("change", syncQuality);
    return () => conn?.removeEventListener?.("change", syncQuality);
  }, [prefs.audioQualityMode]);

  // Derived current question info
  const getCurrentQuestionInfoFromRefs = useCallback((): CurrentQuestionInfo => {
    const events = timelineRef.current?.events || [];
    const safeIdx = Math.min(currentIndexRef.current, Math.max(0, events.length - 1));
    const ev = events[safeIdx];
    const qId =
      ev?.question_id ||
      currentQuestionIdRef.current ||
      activeQuestionsRef.current[0]?.question_id ||
      "";
    const entry = allQuestionsRef.current.find((q) => q.question_id === qId) || null;
    const activeIdx = activeQuestionsRef.current.findIndex((q) => q.question_id === qId);
    const label = ev?.question_label || (entry ? formatQTag(entry) : "");
    return { qId, entry, activeIdx, label };
  }, []);

  const currentQuestionInfo = useMemo<CurrentQuestionInfo>(() => {
    const events = timeline?.events || [];
    const safeIdx = Math.min(currentIndex, Math.max(0, events.length - 1));
    const ev = events[safeIdx];
    const qId = ev?.question_id || currentQuestionId || activeQuestions[0]?.question_id || "";
    const entry = allQuestions.find((q) => q.question_id === qId) || null;
    const activeIdx = activeQuestions.findIndex((q) => q.question_id === qId);
    const label = ev?.question_label || (entry ? formatQTag(entry) : "");
    return { qId, entry, activeIdx, label };
  }, [timeline, currentIndex, currentQuestionId, activeQuestions, allQuestions]);

  const phraseDisplay = useMemo(
    () => derivePhraseDisplay(timeline, currentIndex, allQuestions),
    [timeline, currentIndex, allQuestions],
  );

  // Live duration & remaining time strictly scoped to the active timeline's events (e.g. only 3 selected Qs)
  const timelineTimingTable = useMemo(
    () => computeTimelineTiming(timeline?.events, prefs.writingSpeed),
    [timeline, prefs.writingSpeed],
  );

  const playerTiming = useMemo<PlayerTimingSummary>(() => {
    const totalSec = timelineTimingTable.totalSec;
    const remainingSec = isSessionCompleted
      ? 0
      : timelineTimingTable.getRemainingAt(currentIndex, stepElapsedSec);
    const elapsedSec = Math.max(0, totalSec - remainingSec);
    const isSubsetQueue =
      allQuestions.length >= 2 &&
      activeQuestions.length > 0 &&
      activeQuestions.length < allQuestions.length;
    return {
      totalSec,
      remainingSec,
      elapsedSec,
      isSubsetQueue,
      getRemainingAt: timelineTimingTable.getRemainingAt,
    };
  }, [
    timelineTimingTable,
    isSessionCompleted,
    currentIndex,
    stepElapsedSec,
    allQuestions.length,
    activeQuestions.length,
  ]);

  const playerTimingRef = useRef(playerTiming);
  useLayoutEffect(() => {
    playerTimingRef.current = playerTiming;
  });

  // Persist per-note study progress locally (100% offline-safe) + sync to backend when online
  const persistStudyProgress = useCallback(
    (opts?: {
      immediate?: boolean;
      eventIndex?: number;
      questionId?: string;
      completed?: Set<string>;
      flagged?: Set<string>;
    }) => {
      const noteId = currentNoteIdRef.current;
      if (!noteId) return;

      const idx = opts?.eventIndex !== undefined ? opts.eventIndex : currentIndexRef.current;
      const evAtIdx = timelineRef.current?.events?.[idx];
      const qId =
        opts?.questionId !== undefined
          ? opts.questionId
          : evAtIdx?.question_id || currentQuestionIdRef.current || "";
      const completedArr = Array.from(opts?.completed ?? completedQuestionIdsRef.current);
      const flaggedArr = Array.from(opts?.flagged ?? flaggedQuestionIdsRef.current);
      const totalEvs = timelineRef.current?.events?.length || 0;

      // 1. Always save locally first so iPhone Safari reloads & offline school sessions never lose progress
      saveLocalStudyProgress(noteId, {
        lastEventIndex: idx,
        lastQuestionId: qId,
        completedQuestionIds: completedArr,
        flaggedQuestionIds: flaggedArr,
      });

      // 2. Reflect immediately on Homepage note cards
      setLibraryNotes((prev) => {
        if (!prev.some((n) => n.id === noteId)) return prev;
        const next = prev.map((n) =>
          n.id === noteId
            ? {
                ...n,
                last_event_index: idx,
                last_question_id: qId,
                completed_question_ids: completedArr,
                flagged_question_ids: flaggedArr,
                ...(totalEvs > 0 ? { total_events: Math.max(n.total_events || 0, totalEvs) } : {}),
              }
            : n,
        );
        libraryNotesRef.current = next;
        return next;
      });

      // 3. Sync to backend (debounced during ticking playback, immediate on explicit check/flag/Q-complete)
      if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return;

      const sendNow = () => {
        void apiUpdateNoteStudyProgress(noteId, {
          last_event_index: idx,
          last_question_id: qId,
          completed_question_ids: completedArr,
          flagged_question_ids: flaggedArr,
        }).then((res) => {
          if (!res) {
            // Backwards-compatible fallback to legacy /progress endpoint if needed
            void apiUpdateNoteProgress(noteId, idx);
          }
        });
      };

      if (progressPersistTimerRef.current !== null) {
        window.clearTimeout(progressPersistTimerRef.current);
        progressPersistTimerRef.current = null;
      }
      if (opts?.immediate) {
        sendNow();
      } else {
        progressPersistTimerRef.current = window.setTimeout(() => {
          progressPersistTimerRef.current = null;
          sendNow();
        }, 1200);
      }
    },
    [],
  );

  const persistProgressDebounced = useCallback(
    (idx: number) => {
      persistStudyProgress({ immediate: false, eventIndex: idx });
    },
    [persistStudyProgress],
  );

  // Restore persisted per-note completed/flagged questions & resume position (merging offline local + server)
  const restoreStudyProgressForNote = useCallback(
    (noteId: string | null, serverNote?: LibraryNote | null) => {
      if (!noteId) {
        setCompletedQuestionIds(new Set());
        completedQuestionIdsRef.current = new Set();
        setFlaggedQuestionIds(new Set());
        flaggedQuestionIdsRef.current = new Set();
        return null;
      }
      const merged = mergeStudyProgress(loadLocalStudyProgress(noteId), serverNote);
      const nextCompleted = new Set(merged.completedQuestionIds);
      const nextFlagged = new Set(merged.flaggedQuestionIds);
      completedQuestionIdsRef.current = nextCompleted;
      setCompletedQuestionIds(nextCompleted);
      flaggedQuestionIdsRef.current = nextFlagged;
      setFlaggedQuestionIds(nextFlagged);
      if (merged.lastQuestionId) {
        currentQuestionIdRef.current = merged.lastQuestionId;
        setCurrentQuestionId(merged.lastQuestionId);
      }
      return merged;
    },
    [],
  );

  // Forward-declared ref for pushRemoteState so audioEngine callbacks can trigger it cleanly
  const pushRemoteStateRef = useRef<(immediate?: boolean) => void>(() => {});
  const startOrResumeRef = useRef<(opts?: { allowPrepCooldown?: boolean }) => Promise<void>>(
    async () => {},
  );

  // Single imperative StudyAudioEngine instance (lives for full app lifetime; stored in useState to stay render-pure)
  const [engine] = useState<StudyAudioEngine>(
    () =>
      new StudyAudioEngine({
        getTimeline: () => timelineRef.current,
        getSettings: () => buildDictationSettings(prefsRef.current, questionSelectionRef.current),
        getWritingSpeed: () => prefsRef.current.writingSpeed,
        getAdvanceMode: () => prefsRef.current.advanceMode,
        getBetweenQuestionPauseSec: () => prefsRef.current.betweenQuestionPauseSec,
        getNoteTitle: () => noteTitleRef.current,
        shouldPreferOfflineCache: () => {
          if (!navigator.onLine) return true;
          if (activeOfflinePackStateRef.current !== "fresh") return false;
          const pack = activeOfflinePackRef.current;
          if (!pack || !pack.settings) return false;
          const p = prefsRef.current;
          return (
            pack.settings.provider === p.provider &&
            pack.settings.voice_en === p.voiceEn &&
            pack.settings.voice_ne === p.voiceNe &&
            pack.settings.study_mode === p.studyMode
          );
        },
        isBlindOverlayOpen: () => blindOverlayOpenRef.current,
        onIndexChange: (idx) => {
          currentIndexRef.current = idx;
          setCurrentIndex(idx);
          setStepElapsedSec(0);
          setIsSessionCompleted(false);
          const ev = timelineRef.current?.events?.[idx];
          if (ev?.question_id) {
            currentQuestionIdRef.current = ev.question_id;
            setCurrentQuestionId(ev.question_id);
          }
          pushRemoteStateRef.current(false);
        },
        onStepElapsedChange: (elapsedSec) => {
          setStepElapsedSec(elapsedSec);
        },
        onPlayingChange: (playing, waiting) => {
          isPlayingRef.current = playing;
          waitingForTapRef.current = waiting;
          setIsPlaying(playing);
          setWaitingForTap(waiting);
          pushRemoteStateRef.current(true);
        },
        onPrepCountdownChange: (active, remainingSec, totalSec) => {
          prepCountdownActiveRef.current = active;
          setPrepCountdownActive(active);
          setPrepCountdownRemainingSec(remainingSec);
          setPrepCountdownTotalSec(totalSec);
        },
        onWritingPauseChange: (active) => {
          setIsInWritingPause(active);
        },
        onBetweenQuestionChange: (active) => {
          setIsBetweenQuestionPause(active);
        },
        onRingChange: (ring) => setRingState(ring),
        onBlindStatusChange: (status) => setBlindStatusText(status),
        onQuestionCompleted: (qId) => {
          setCompletedQuestionIds((prev) => {
            if (prev.has(qId)) return prev;
            const next = new Set(prev);
            next.add(qId);
            completedQuestionIdsRef.current = next;
            persistStudyProgress({ immediate: true, completed: next });
            pushRemoteStateRef.current(false);
            return next;
          });
        },
        onAutoplayBlocked: () => setAutoplayBlocked(true),
        onAutoplaySucceeded: () => setAutoplayBlocked(false),
        onFailoverTriggered: (prov) =>
          toast.info(`Switched to cloud backup voice (${prov}) for uninterrupted study`),
        onToast: notifyToast,
        onPersistProgress: persistProgressDebounced,
        onComplete: () => {
          setIsSessionCompleted(true);
          setStepElapsedSec(0);
          toast.success("Dictation finished! Great study session.");
        },
        onMediaPlay: () => {
          if (waitingForTapRef.current) {
            engine.advanceManualTap();
          } else {
            void startOrResumeRef.current();
          }
        },
        onMediaPause: () => {
          if (waitingForTapRef.current) {
            engine.advanceManualTap();
          } else {
            engine.stopPlayback();
          }
        },
        onMediaRepeat: () => engine.repeatCurrentChunk(),
        onMediaNext: () => engine.skipToNextChunk(),
        onMediaPrevSentence: () => engine.prevSentence(),
      }),
  );

  const getEngine = useCallback(() => engine, [engine]);

  const unlockMobileAudio = useCallback(() => {
    getEngine().unlockMobileAudio();
  }, []);

  const stopPlayback = useCallback(() => {
    getEngine().stopPlayback();
  }, []);

  const skipPrepCountdown = useCallback(() => {
    getEngine().skipPrepCountdown();
  }, []);

  const cancelPrepCountdown = useCallback(() => {
    getEngine().stopPlayback();
  }, []);

  const skipBetweenQuestionPause = useCallback(() => {
    getEngine().skipBetweenQuestionPause();
  }, []);

  const repeatCurrentChunkSlow = useCallback(() => {
    getEngine().unlockMobileAudio();
    getEngine().repeatCurrentChunkSlow();
  }, []);

  const spellCurrentChunk = useCallback(async () => {
    getEngine().unlockMobileAudio();
    if (isSpellingChunkRef.current) return;
    if (!navigator.onLine) {
      toast("Spell It Out needs an internet connection — try Slow Repeat (0.75×) offline.");
      return;
    }
    const events = timelineRef.current?.events;
    if (!events || !events.length) {
      toast("Load a study script first.");
      return;
    }

    const safeIdx = Math.max(0, Math.min(currentIndexRef.current, events.length - 1));
    let targetEv: DictationEvent | null = null;
    const isSpellableKind = (ev: DictationEvent) =>
      (ev.kind === "chunk" || ev.kind === "chunk_repeat" || ev.kind === "understand") &&
      Boolean((ev.text || ev.display_text || "").trim());

    if (isSpellableKind(events[safeIdx])) {
      targetEv = events[safeIdx];
    } else {
      for (let i = safeIdx - 1; i >= 0; i--) {
        if (isSpellableKind(events[i])) {
          targetEv = events[i];
          break;
        }
      }
      if (!targetEv) {
        for (let i = safeIdx; i >= 0; i--) {
          if (events[i].kind !== "pause" && events[i].kind !== "chime" && (events[i].text || events[i].display_text || "").trim()) {
            targetEv = events[i];
            break;
          }
        }
      }
      if (!targetEv) {
        for (let i = safeIdx + 1; i < events.length; i++) {
          if (isSpellableKind(events[i])) {
            targetEv = events[i];
            break;
          }
        }
      }
    }

    const targetText = (targetEv?.text || targetEv?.display_text || "").trim();
    if (!targetText) {
      toast("No spoken phrase to spell at this step.");
      return;
    }

    const targetLang: Language =
      targetEv?.language || (/[\u0900-\u097F]/.test(targetText) ? "ne" : "en");

    isSpellingChunkRef.current = true;
    setIsSpellingChunk(true);
    // Pause active timeline playback cleanly without losing currentIndex while fetching spelling MP3
    getEngine().stopPlayback("Fetching spelling...");
    try {
      const settings = buildDictationSettings(prefsRef.current, questionSelectionRef.current);
      const blob = await apiFetchSpellAudio(targetText, targetLang, settings);
      await getEngine().playOneShotBlob(blob, "Spelling");
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Could not spell this phrase");
      }
    } finally {
      isSpellingChunkRef.current = false;
      setIsSpellingChunk(false);
    }
  }, []);

  const extendCurrentPause = useCallback((extraSec = 5) => {
    getEngine().extendCurrentPause(extraSec);
  }, []);

  const toggleFlagQuestion = useCallback(
    (questionId: string) => {
      if (!questionId) return;
      const next = new Set(flaggedQuestionIdsRef.current);
      const wasFlagged = next.has(questionId);
      if (wasFlagged) next.delete(questionId);
      else next.add(questionId);
      flaggedQuestionIdsRef.current = next;
      setFlaggedQuestionIds(next);
      persistStudyProgress({ immediate: true, flagged: next });
      pushRemoteStateRef.current(false);
      const qEntry = allQuestionsRef.current.find((q) => q.question_id === questionId);
      const label = qEntry ? formatQTag(qEntry) : questionId;
      toast(wasFlagged ? `Unflagged ${label}` : `Flagged ${label} for review`);
    },
    [persistStudyProgress],
  );

  const toggleCompleteQuestion = useCallback(
    (questionId: string) => {
      if (!questionId) return;
      const next = new Set(completedQuestionIdsRef.current);
      if (next.has(questionId)) next.delete(questionId);
      else next.add(questionId);
      completedQuestionIdsRef.current = next;
      setCompletedQuestionIds(next);
      persistStudyProgress({ immediate: true, completed: next });
      pushRemoteStateRef.current(false);
    },
    [persistStudyProgress],
  );

  const refreshQr = useCallback(() => {
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return;
    setQrCacheBuster(Date.now());
  }, []);

  const refreshNetworkConfig = useCallback(async (): Promise<NetworkConfig | null> => {
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return null;
    try {
      const cfg = await apiGetNetworkConfig();
      setNetworkConfig({
        lan_ip: cfg.lan_ip || "",
        lan_url: cfg.lan_url || "",
        public_base_url: cfg.public_base_url || "",
        effective_phone_url: cfg.effective_phone_url || cfg.lan_url || window.location.origin,
      });
      return cfg;
    } catch {
      return null;
    }
  }, []);

  const refreshIosHub = useCallback(async () => {
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return;
    try {
      refreshQr();
      const [, recData, menuData] = await Promise.all([
        refreshNetworkConfig(),
        apiGetIosRecipes(),
        apiGetIosLibraryMenu(),
      ]);
      setIosRecipes(recData.recipes || []);
      setIosLibraryItems(menuData.items || []);
    } catch {
      // handled cleanly by unauthorized hook or offline state
    }
  }, [refreshNetworkConfig, refreshQr]);

  const refreshExportsList = useCallback(async () => {
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return;
    try {
      const files = await apiListExports();
      setExportsList(files);
    } catch {
      // ignore
    }
  }, []);

  const refreshLibraryNotes = useCallback(async () => {
    const packs = await loadOfflinePacksFromDB();
    setOfflinePacks(packs);
    offlinePacksRef.current = packs;
    if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) {
      setLibraryNotes([]);
      libraryNotesRef.current = [];
      return;
    }
    setLibraryLoading(true);
    try {
      const notes = await apiListLibrary(true);
      const localMap = loadAllLocalStudyProgress();
      const hydrated = notes.map((n) => {
        const local = localMap[n.id];
        if (!local) return n;
        const merged = mergeStudyProgress(local, n);
        return {
          ...n,
          last_event_index: merged.lastEventIndex,
          last_question_id: merged.lastQuestionId,
          completed_question_ids: merged.completedQuestionIds,
          flagged_question_ids: merged.flaggedQuestionIds,
        };
      });
      setLibraryNotes(hydrated);
      libraryNotesRef.current = hydrated;
    } catch {
      // ignore
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  const switchTab = useCallback(
    (tab: AppTab) => {
      setActiveTab(tab);
      if (tab === "settings") {
        void refreshExportsList();
        void refreshIosHub();
        void refreshNetworkConfig();
        if (!libraryNotesRef.current.length) {
          void refreshLibraryNotes();
        }
        refreshQr();
      }
    },
    [refreshExportsList, refreshIosHub, refreshNetworkConfig, refreshLibraryNotes, refreshQr],
  );

  const openSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      setSettingsSection(section);
      setNoteSettingsTargetId(null);
      setDownloadDialogNoteId(null);
      setLibraryOpen(false);
      setNewNoteDialogOpen(false);
      setLaunchPromptOpen(false);
      setJumpDialogOpen(false);
      switchTab("settings");
    },
    [switchTab],
  );

  const setApiKeysOpen = useCallback(
    (open: boolean) => {
      if (open) {
        openSettingsSection("providers");
      }
      setApiKeysOpenState(false);
    },
    [openSettingsSection],
  );

  const openNoteDownloadDialog = useCallback(
    (noteId: string) => {
      setDownloadDialogNoteId(noteId);
      const found = libraryNotesRef.current.find((n) => n.id === noteId);
      if (found?.title) {
        setExportTitle(found.title);
      } else if (noteId === currentNoteIdRef.current && noteTitleRef.current) {
        setExportTitle(noteTitleRef.current);
      }
      void refreshExportsList();
    },
    [refreshExportsList],
  );

  const closeNoteDownloadDialog = useCallback(() => {
    setDownloadDialogNoteId(null);
  }, []);

  // Apply a freshly built timeline into state
  const applyBuiltTimeline = useCallback(
    (
      tl: DictationTimeline,
      text: string,
      textChanged: boolean,
      opts: BuildTimelineOptions = {},
      silent = false,
      offlineLocal = false,
    ): DictationTimeline => {
      timelineRef.current = tl;
      lastBuiltTextRef.current = text;
      setTimeline(tl);
      setAllQuestions(tl.all_questions || []);
      setActiveQuestions(tl.active_questions || []);
      allQuestionsRef.current = tl.all_questions || [];
      activeQuestionsRef.current = tl.active_questions || [];

      getEngine().setCurrentIndex(0);
      setStepElapsedSec(0);
      setIsSessionCompleted(false);
      setRingState(DEFAULT_RING);

      if (textChanged && !opts.keepCompleted) {
        setCompletedQuestionIds(new Set());
        completedQuestionIdsRef.current = new Set();
        setFlaggedQuestionIds(new Set());
        flaggedQuestionIdsRef.current = new Set();
        setCurrentQuestionId("");
        currentQuestionIdRef.current = "";
      }

      if (tl.active_questions?.length) {
        const firstId = tl.active_questions[0].question_id;
        setCurrentQuestionId(firstId);
        currentQuestionIdRef.current = firstId;
      }

      if (!silent) {
        const qMsg =
          (tl.all_questions?.length || 0) >= 2
            ? ` · ${tl.active_questions.length}/${tl.all_questions.length} Qs`
            : "";
        const offlineTag = offlineLocal ? " · Offline Pack" : "";
        toast.success(
          `Script ready: ${tl.chunk_count} chunks (~${formatDuration(tl.estimated_total_sec)})${qMsg}${offlineTag}`,
        );
      }
      pushRemoteStateRef.current(true);
      return tl;
    },
    [],
  );

  const buildTimeline = useCallback(
    async (silent = false, opts: BuildTimelineOptions = {}): Promise<DictationTimeline | null> => {
      const text = (opts.overrideText ?? rawTextRef.current).trim();
      if (!text) {
        if (!silent) toast.error("Paste your Q&A notes first.");
        return null;
      }

      const textChanged = text !== lastBuiltTextRef.current;
      getEngine().stopPlayback();
      getEngine().invalidateAudioCache();

      const selToUse = opts.overrideSelection ?? questionSelectionRef.current;
      const prefsToUse = opts.overridePrefs ?? prefsRef.current;
      const settings = buildDictationSettings(prefsToUse, selToUse);
      const packMatch = matchOfflinePackForNote(offlinePacksRef.current, {
        id: currentNoteIdRef.current,
        raw_text: text,
      });
      const matchingPack = packMatch.pack;

      // Zero-signal offline mode: slice full packed timeline locally (including live repeat count!) with ZERO network calls
      if (!navigator.onLine) {
        if (matchingPack?.timeline) {
          if (packMatch.state === "stale" && !silent) {
            toast("Offline: playing last packed version (note was edited since packing)");
          }
          const localTl = buildTimelineLocallyFromPack(
            matchingPack.timeline,
            normalizeQuestionSelection(selToUse),
            prefsToUse.chunkRepeatCount,
          );
          return applyBuiltTimeline(localTl, text, textChanged, opts, silent, true);
        }
        if (!silent) {
          toast.error("You are offline. Open a School Pack from Library to study without signal.");
        }
        return null;
      }

      setIsBuildingTimeline(true);
      try {
        const tl = await apiBuildTimeline(text, settings);
        return applyBuiltTimeline(tl, text, textChanged, opts, silent, false);
      } catch (err) {
        if (err instanceof UnauthorizedError) return null;
        if (matchingPack?.timeline) {
          if (packMatch.state === "stale" && !silent) {
            toast("Server unreachable: playing last packed version");
          }
          const localTl = buildTimelineLocallyFromPack(
            matchingPack.timeline,
            normalizeQuestionSelection(selToUse),
            prefsToUse.chunkRepeatCount,
          );
          return applyBuiltTimeline(localTl, text, textChanged, opts, silent, true);
        }
        toast.error(err instanceof Error ? err.message : "Failed to parse notes");
        return null;
      } finally {
        setIsBuildingTimeline(false);
      }
    },
    [applyBuiltTimeline],
  );

  const startOrResume = useCallback(
    async (opts?: { allowPrepCooldown?: boolean }) => {
      getEngine().unlockMobileAudio();
      setAutoplayBlocked(false);
      const currentRaw = rawTextRef.current.trim();
      if (!timelineRef.current || currentRaw !== lastBuiltTextRef.current) {
        const tl = await buildTimeline(true);
        if (!tl) return;
      }
      const tl = timelineRef.current;
      const firstStart = tl?.active_questions?.[0]?.start_event_index ?? 0;
      const isAtFreshStart =
        currentIndexRef.current === 0 ||
        (typeof firstStart === "number" &&
          firstStart >= 0 &&
          currentIndexRef.current === firstStart);
      const usePrep =
        prefsRef.current.prepCooldownEnabled &&
        prefsRef.current.prepCooldownSec > 0 &&
        (opts?.allowPrepCooldown ?? isAtFreshStart);
      setIsSessionCompleted(false);
      setStepElapsedSec(0);
      getEngine().startPlayback({
        prepCooldownSec: usePrep ? prefsRef.current.prepCooldownSec : 0,
      });
    },
    [buildTimeline],
  );

  useLayoutEffect(() => {
    startOrResumeRef.current = startOrResume;
  }, [startOrResume]);

  const togglePlayPause = useCallback(() => {
    if (prepCountdownActiveRef.current) {
      getEngine().stopPlayback();
    } else if (waitingForTapRef.current) {
      getEngine().advanceManualTap();
    } else if (isPlayingRef.current) {
      getEngine().stopPlayback();
    } else {
      void startOrResume();
    }
  }, [startOrResume]);

  const jumpToIndex = useCallback((idx: number, autoPlay = true) => {
    getEngine().unlockMobileAudio();
    setAutoplayBlocked(false);
    getEngine().jumpToIndex(idx, autoPlay);
  }, []);

  const jumpToQuestion = useCallback(
    async (target: string | QuestionEntry, autoPlay = true): Promise<boolean> => {
      const targetQ = findQuestionByQuery(target, allQuestionsRef.current);
      if (!targetQ) {
        toast.error(
          `Question "${typeof target === "string" ? target : target?.question_id}" not found in this set.`,
        );
        return false;
      }

      getEngine().unlockMobileAudio();
      getEngine().stopPlayback();
      setJumpDialogOpen(false);
      setAutoplayBlocked(false);

      const activeList = timelineRef.current?.active_questions || [];
      const activeMatch = activeList.find(
        (q) =>
          q.question_id === targetQ.question_id &&
          typeof q.start_event_index === "number" &&
          q.start_event_index >= 0,
      );

      if (activeMatch) {
        setCurrentQuestionId(targetQ.question_id);
        currentQuestionIdRef.current = targetQ.question_id;
        getEngine().jumpToIndex(activeMatch.start_event_index, autoPlay);
        toast(`Jumped to ${formatQTag(targetQ)}: ${(targetQ.title_preview || "").slice(0, 44)}`);
        return true;
      }

      // Target question is NOT in current filtered timeline (e.g. started "from Q11", now jumping back to Q6).
      // Automatically rebuild timeline starting from targetQ -> end (works BOTH online AND offline via School Pack!)
      const nextSel: QuestionSelection = {
        mode: "from",
        start_question: targetQ.question_id,
        wrap_around: questionSelectionRef.current.wrap_around ?? true,
        selected_questions: [],
        expression: "",
        continue_after_custom: false,
        continue_from: null,
        include_preamble: true,
      };
      questionSelectionRef.current = nextSel;
      setQuestionSelection(nextSel);
      setRingState({
        fraction: 1,
        tone: "primary",
        timerText: "...",
        statusText: `Loading ${formatQTag(targetQ)}`,
      });

      const tl = await buildTimeline(true, {
        keepCompleted: true,
        overrideSelection: nextSel,
      });
      if (!tl) return false;

      const rebuiltMatch = (tl.active_questions || []).find(
        (q) =>
          q.question_id === targetQ.question_id &&
          typeof q.start_event_index === "number" &&
          q.start_event_index >= 0,
      );
      const startIdx = rebuiltMatch ? rebuiltMatch.start_event_index : 0;
      setCurrentQuestionId(targetQ.question_id);
      currentQuestionIdRef.current = targetQ.question_id;
      getEngine().jumpToIndex(startIdx, autoPlay);
      toast(`Switched to ${formatQTag(targetQ)} → end`);
      return true;
    },
    [buildTimeline],
  );

  const jumpToAdjacentQuestion = useCallback(
    (delta: -1 | 1) => {
      const list = activeQuestionsRef.current;
      if (!list.length) return;
      const { activeIdx, entry } = getCurrentQuestionInfoFromRefs();
      const baseIdx = activeIdx >= 0 ? activeIdx : 0;

      // If student taps Next Q after completing >= 80% of the current question's events, mark it done!
      if (delta === 1 && entry) {
        const span = Math.max(0, (entry.end_event_index ?? 0) - (entry.start_event_index ?? 0));
        const progressed = currentIndexRef.current - (entry.start_event_index ?? 0);
        if (span === 0 || progressed / span >= 0.8) {
          if (!completedQuestionIdsRef.current.has(entry.question_id)) {
            const nextDone = new Set(completedQuestionIdsRef.current);
            nextDone.add(entry.question_id);
            completedQuestionIdsRef.current = nextDone;
            setCompletedQuestionIds(nextDone);
            persistStudyProgress({ immediate: true, completed: nextDone });
          }
        }
      }

      const nextIdx = baseIdx + delta;
      if (nextIdx < 0) {
        void jumpToQuestion(list[0], true);
        return;
      }
      if (nextIdx >= list.length) {
        toast("Already on the last question in queue.");
        return;
      }
      void jumpToQuestion(list[nextIdx], true);
    },
    [getCurrentQuestionInfoFromRefs, jumpToQuestion, persistStudyProgress],
  );

  // Preferences updates
  const updatePrefs = useCallback(
    (
      patch: Partial<StoredPreferences>,
      opts?: { rebuild?: boolean; invalidateAudio?: boolean },
    ) => {
      const next: StoredPreferences = { ...prefsRef.current, ...patch };
      if (patch.chunkRepeatCount != null) {
        const clamped = Math.max(1, Math.min(10, Math.round(patch.chunkRepeatCount) || 3));
        next.chunkRepeatCount = clamped;
        next.softAutoRepeat = clamped > 1;
      }
      if (patch.writingSpeed != null) {
        next.writingSpeed = Math.max(0.5, Math.min(2.0, Math.round(patch.writingSpeed * 10) / 10));
      }
      if (patch.prepCooldownSec != null) {
        next.prepCooldownSec = clampPrepCooldownSec(patch.prepCooldownSec);
      }
      if (patch.betweenQuestionPauseSec != null) {
        next.betweenQuestionPauseSec = clampBetweenQuestionPauseSec(patch.betweenQuestionPauseSec);
      }
      prefsRef.current = next;
      setPrefs(next);
      saveStoredPreferences(next);

      if (opts?.invalidateAudio) {
        getEngine().invalidateAudioCache();
      }
      if (opts?.rebuild && rawTextRef.current.trim()) {
        void buildTimeline(true, { overridePrefs: next });
      }
      pushRemoteStateRef.current(false);
    },
    [buildTimeline],
  );

  const adjustPauseSpeed = useCallback(
    (delta: number) => {
      const next = Math.max(
        0.5,
        Math.min(2.0, Math.round((prefsRef.current.writingSpeed + delta) * 10) / 10),
      );
      updatePrefs({ writingSpeed: next });
      getEngine().rescaleActivePause(next);

      // Debounce-sync ephemeral writing_speed_multiplier to the active saved note so Frontpage time stays in sync
      const noteId = currentNoteIdRef.current;
      if (noteId && navigator.onLine && (!authEnabledRef.current || authenticatedRef.current)) {
        if (speedSyncTimerRef.current !== null) {
          window.clearTimeout(speedSyncTimerRef.current);
        }
        speedSyncTimerRef.current = window.setTimeout(async () => {
          speedSyncTimerRef.current = null;
          if (currentNoteIdRef.current !== noteId) return;
          const savedNote = libraryNotesRef.current.find((n) => n.id === noteId);
          const baseSettings = buildDictationSettings(
            dictationSettingsToPrefs(savedNote?.settings, prefsRef.current),
            savedNote?.settings?.question_selection || DEFAULT_SELECTION,
          );
          const patched: DictationSettings = {
            ...baseSettings,
            writing_speed_multiplier: prefsRef.current.writingSpeed,
          };
          try {
            const updated = await apiUpdateNoteSettings(noteId, patched);
            upsertLocalLibraryNote(updated);
          } catch {
            // ignore silent background sync errors
          }
        }, 550);
      }
    },
    [updatePrefs, upsertLocalLibraryNote],
  );

  const toggleAdvanceMode = useCallback(() => {
    const next = prefsRef.current.advanceMode === "auto" ? "manual" : "auto";
    updatePrefs({ advanceMode: next });
    toast(
      next === "auto"
        ? "Switched to Hands-Free Auto Pauses"
        : "Switched to Tap / Spacebar Advance",
    );
  }, [updatePrefs]);

  const applyMoodPreset = useCallback(
    (key: MoodPresetKey) => {
      const preset = MOOD_PRESETS[key];
      if (!preset) return;
      updatePrefs(
        {
          studyMode: preset.studyMode,
          chunkRepeatCount: preset.chunkRepeatCount,
          softAutoRepeat: preset.chunkRepeatCount > 1,
          writingSpeed: preset.writingSpeed,
          punctuationMode: preset.punctuationMode,
        },
        { rebuild: true },
      );
      toast(`Mood applied: ${preset.label}`);
    },
    [updatePrefs],
  );

  const changeLiveRepeatCount = useCallback(
    async (count: number) => {
      const nextCount = Math.max(1, Math.min(10, Math.round(count) || 3));
      const wasPlaying = isPlayingRef.current;
      const prevQId = currentQuestionIdRef.current;
      const nextPrefs: StoredPreferences = {
        ...prefsRef.current,
        chunkRepeatCount: nextCount,
        softAutoRepeat: nextCount > 1,
      };
      prefsRef.current = nextPrefs;
      setPrefs(nextPrefs);
      saveStoredPreferences(nextPrefs);

      // Invalidate cached full timeline so subsequent queue/selection switches always use the new repeat count
      const prevFullTl = fullGeneratedTimelineRef.current;
      fullGeneratedTimelineRef.current = null;

      if (rawTextRef.current.trim()) {
        let tl: DictationTimeline | null = null;
        if (!navigator.onLine) {
          const packBase =
            matchOfflinePackForNote(offlinePacksRef.current, {
              id: currentNoteIdRef.current,
              raw_text: rawTextRef.current,
            }).pack?.timeline || prevFullTl;
          if (packBase) {
            getEngine().stopPlayback();
            const localTl = buildTimelineLocallyFromPack(
              packBase,
              normalizeQuestionSelection(questionSelectionRef.current),
              nextCount,
            );
            tl = applyBuiltTimeline(
              localTl,
              rawTextRef.current.trim(),
              false,
              { keepCompleted: true },
              true,
              true,
            );
          }
        }
        if (!tl) {
          tl = await buildTimeline(true, { keepCompleted: true, overridePrefs: nextPrefs });
        }
        if (tl) {
          if (prevQId) {
            const targetQ = tl.active_questions.find((q) => q.question_id === prevQId);
            if (targetQ && targetQ.start_event_index >= 0) {
              getEngine().jumpToIndex(targetQ.start_event_index, wasPlaying);
            } else if (wasPlaying) {
              getEngine().jumpToIndex(0, true);
            }
          } else if (wasPlaying) {
            getEngine().jumpToIndex(0, true);
          }
        }
      }
      toast(nextCount === 1 ? "Chunk repeat off (1×)" : `Repeating each chunk ${nextCount}×`);

      // Sync repeat count & updated total time back to the active saved note (instant cache-only refresh keeps Ready!)
      const noteId = currentNoteIdRef.current;
      if (noteId && navigator.onLine && (!authEnabledRef.current || authenticatedRef.current)) {
        const savedNote = libraryNotesRef.current.find((n) => n.id === noteId);
        const baseSettings = buildDictationSettings(
          dictationSettingsToPrefs(savedNote?.settings, nextPrefs),
          savedNote?.settings?.question_selection || DEFAULT_SELECTION,
        );
        const patched: DictationSettings = {
          ...baseSettings,
          chunk_repeat_count: nextCount,
          soft_auto_repeat: nextCount > 1,
          writing_speed_multiplier: nextPrefs.writingSpeed,
        };
        try {
          if (scriptStatusRef.current === "ready") {
            const res = await apiStartNoteGeneration(noteId, {
              settings: patched,
              prewarm_audio: true,
              only_if_cached: true,
            });
            if (res && !res.skipped_uncached && res.status === "completed") {
              if (res.note) upsertLocalLibraryNote(res.note);
              if (res.timeline && currentNoteIdRef.current === noteId) {
                fullGeneratedTimelineRef.current = res.timeline;
              }
              return;
            }
          }
          const updated = await apiUpdateNoteSettings(noteId, patched);
          upsertLocalLibraryNote(updated);
          if (currentNoteIdRef.current === noteId) {
            const nextStatus: ScriptStatus = updated.script_status || "not_generated";
            setScriptStatus(nextStatus);
            scriptStatusRef.current = nextStatus;
          }
        } catch {
          // ignore silent background sync errors
        }
      }
    },
    [applyBuiltTimeline, buildTimeline, upsertLocalLibraryNote],
  );

  // Question Navigator actions
  const resetQuestionSelection = useCallback((clearCompleted = true) => {
    questionSelectionRef.current = { ...DEFAULT_SELECTION };
    setQuestionSelection({ ...DEFAULT_SELECTION });
    setCustomExprInput("");
    lastAppliedCustomInputRef.current = "";
    if (clearCompleted) {
      setCompletedQuestionIds(new Set());
      completedQuestionIdsRef.current = new Set();
      setFlaggedQuestionIds(new Set());
      flaggedQuestionIdsRef.current = new Set();
      setCurrentQuestionId("");
      currentQuestionIdRef.current = "";
    }
  }, []);

  const previewQuestionExpression = useCallback(
    async (expr: string): Promise<DetectQuestionsResponse | null> => {
      const trimmed = (expr || "").trim();
      if (!trimmed) return null;
      const text = rawTextRef.current.trim();
      if (!text) return null;
      if (!navigator.onLine && allQuestionsRef.current.length) {
        return evaluateExpressionLocally(trimmed, allQuestionsRef.current);
      }
      try {
        const fullSettings = buildDictationSettings(prefsRef.current, questionSelectionRef.current);
        return await apiDetectQuestions(text, fullSettings.parse, trimmed, fullSettings);
      } catch {
        if (allQuestionsRef.current.length) {
          return evaluateExpressionLocally(trimmed, allQuestionsRef.current);
        }
        return null;
      }
    },
    [],
  );

  const applySelectionToActiveTimeline = useCallback(
    async (next: QuestionSelection) => {
      // Phase 9: if the current note hasn't been generated yet, keep Script Preview hidden!
      if (!timelineRef.current) {
        const preview = getPreviewSelectedQuestions(allQuestionsRef.current, next);
        setActiveQuestions(preview);
        activeQuestionsRef.current = preview;
        return;
      }
      if (
        fullGeneratedTimelineRef.current &&
        doesFullTimelineMatchScriptPrefs(fullGeneratedTimelineRef.current, prefsRef.current)
      ) {
        const sliced = buildTimelineLocallyFromPack(
          fullGeneratedTimelineRef.current,
          normalizeQuestionSelection(next),
        );
        applyBuiltTimeline(sliced, rawTextRef.current.trim(), false, { keepCompleted: true }, true, false);
        return;
      }
      await buildTimeline(true, { overrideSelection: next });
    },
    [applyBuiltTimeline, buildTimeline],
  );

  const setQuestionMode = useCallback(
    (mode: QuestionSelectionMode) => {
      const cur = questionSelectionRef.current;
      if (cur.mode === mode) return;
      const next: QuestionSelection = {
        ...cur,
        mode,
        start_question:
          mode === "from"
            ? cur.start_question || allQuestionsRef.current[0]?.canonical_number || null
            : cur.start_question,
        wrap_around: mode === "from" ? (cur.wrap_around ?? true) : Boolean(cur.wrap_around),
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);

      if (mode === "all" || mode === "from") {
        void applySelectionToActiveTimeline(next);
      } else if (mode === "custom" && (next.selected_questions.length || next.expression)) {
        void applySelectionToActiveTimeline(next);
      }
    },
    [applySelectionToActiveTimeline],
  );

  const setStartQuestion = useCallback(
    async (canonicalNumber: string, autoRebuild = true) => {
      const cur = questionSelectionRef.current;
      const next: QuestionSelection = {
        ...cur,
        mode: "from",
        start_question: canonicalNumber,
        wrap_around: cur.mode === "from" ? Boolean(cur.wrap_around) : (cur.wrap_around ?? true),
        expression: "",
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);
      if (autoRebuild) {
        await applySelectionToActiveTimeline(next);
      }
    },
    [applySelectionToActiveTimeline],
  );

  const setWrapAround = useCallback(
    async (enabled: boolean) => {
      const cur = questionSelectionRef.current;
      const next: QuestionSelection = {
        ...cur,
        mode: "from",
        start_question: cur.start_question || allQuestionsRef.current[0]?.canonical_number || null,
        wrap_around: enabled,
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);
      await applySelectionToActiveTimeline(next);
    },
    [applySelectionToActiveTimeline],
  );

  const setCustomContinuation = useCallback(
    async (enabled: boolean, continueFrom?: string | null) => {
      const cur = questionSelectionRef.current;
      const next: QuestionSelection = {
        ...cur,
        mode: "custom",
        continue_after_custom: enabled,
        continue_from:
          continueFrom !== undefined
            ? continueFrom
            : enabled
              ? cur.continue_from || allQuestionsRef.current[0]?.canonical_number || "1"
              : null,
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);
      if (next.selected_questions.length || next.expression.trim()) {
        await applySelectionToActiveTimeline(next);
      }
    },
    [applySelectionToActiveTimeline],
  );

  const toggleCustomQuestionChip = useCallback(
    async (questionId: string) => {
      const cur = questionSelectionRef.current;
      const list = [...cur.selected_questions];
      const idx = list.indexOf(questionId);
      if (idx >= 0) list.splice(idx, 1);
      else list.push(questionId);

      const next: QuestionSelection = {
        ...cur,
        mode: "custom",
        selected_questions: list,
        expression: "",
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);

      const picked = getCustomBaseSelectedQuestions(allQuestionsRef.current, next);
      const formatted = picked.map((q) => q.display_label || q.canonical_number).join(", ");
      setCustomExprInput(formatted);
      lastAppliedCustomInputRef.current = formatted;

      if (picked.length) {
        await applySelectionToActiveTimeline(next);
      }
    },
    [applySelectionToActiveTimeline],
  );

  const applyCustomExpression = useCallback(
    async (expr: string, silentToast = false): Promise<boolean> => {
      const trimmed = (expr || "").trim();
      setCustomExprInput(trimmed);
      if (!trimmed) {
        const next: QuestionSelection = {
          ...questionSelectionRef.current,
          mode: "custom",
          selected_questions: [],
          expression: "",
        };
        questionSelectionRef.current = next;
        setQuestionSelection(next);
        lastAppliedCustomInputRef.current = "";
        return false;
      }

      const data = await previewQuestionExpression(trimmed);
      if (!data || !data.matched_question_ids.length) {
        if (!silentToast) toast.error(`No matching questions found for "${trimmed}"`);
        return false;
      }

      if (data.questions.length) {
        setAllQuestions(data.questions);
        allQuestionsRef.current = data.questions;
      }
      const next: QuestionSelection = {
        ...questionSelectionRef.current,
        mode: "custom",
        selected_questions: [...data.matched_question_ids],
        expression: trimmed,
      };
      questionSelectionRef.current = next;
      setQuestionSelection(next);
      lastAppliedCustomInputRef.current = trimmed;

      await applySelectionToActiveTimeline(next);
      if (!silentToast) {
        toast.success(`Queue applied: ${data.matched_labels.join(" → ")}`);
      }
      return true;
    },
    [previewQuestionExpression, applySelectionToActiveTimeline],
  );

  const selectAllCustomQuestions = useCallback(async () => {
    const all = allQuestionsRef.current;
    const next: QuestionSelection = {
      ...questionSelectionRef.current,
      mode: "custom",
      selected_questions: all.map((q) => q.question_id),
      expression: "",
    };
    questionSelectionRef.current = next;
    setQuestionSelection(next);
    const formatted = all.map((q) => q.display_label || q.canonical_number).join(", ");
    setCustomExprInput(formatted);
    lastAppliedCustomInputRef.current = formatted;
    await applySelectionToActiveTimeline(next);
  }, [applySelectionToActiveTimeline]);

  const clearCustomQuestions = useCallback(() => {
    const next: QuestionSelection = {
      ...questionSelectionRef.current,
      mode: "custom",
      selected_questions: [],
      expression: "",
    };
    questionSelectionRef.current = next;
    setQuestionSelection(next);
    setCustomExprInput("");
    lastAppliedCustomInputRef.current = "";
  }, []);

  const reverseCustomQuestions = useCallback(async () => {
    const cur = questionSelectionRef.current;
    const base = cur.selected_questions.length
      ? [...cur.selected_questions]
      : allQuestionsRef.current.map((q) => q.question_id);
    base.reverse();
    const next: QuestionSelection = {
      ...cur,
      mode: "custom",
      selected_questions: base,
      expression: "",
    };
    questionSelectionRef.current = next;
    setQuestionSelection(next);
    const picked = getCustomBaseSelectedQuestions(allQuestionsRef.current, next);
    const formatted = picked.map((q) => q.display_label || q.canonical_number).join(", ");
    setCustomExprInput(formatted);
    lastAppliedCustomInputRef.current = formatted;
    await applySelectionToActiveTimeline(next);
  }, [applySelectionToActiveTimeline]);

  const markNoteClean = useCallback((title: string, text: string, status: AutoSaveStatus = "idle") => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    lastSavedTitleRef.current = title;
    lastSavedTextRef.current = text;
    isDirtyRef.current = false;
    setIsDirty(false);
    setAutoSaveStatus(status);
  }, []);

  const flushUnsavedNote = useCallback(
    async (silent = true): Promise<LibraryNote | null> => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const noteId = currentNoteIdRef.current;
      if (!noteId || !isDirtyRef.current) return null;
      if (!navigator.onLine || (authEnabledRef.current && !authenticatedRef.current)) return null;
      if (flushInFlightRef.current) return flushInFlightRef.current;

      const raw = rawTextRef.current;
      const trimmed = raw.trim();
      const title =
        noteTitleRef.current.trim() ||
        (trimmed ? trimmed.split("\n")[0].slice(0, 60) : "Untitled Study Note");
      const lang =
        timelineRef.current?.document?.primary_language ||
        (/[\u0900-\u097F]/.test(trimmed) ? "ne" : "en");

      setAutoSaveStatus("saving");
      const promise = (async (): Promise<LibraryNote | null> => {
        try {
          const saved = await apiSaveNote({
            id: noteId,
            title,
            raw_text: raw,
            language: lang,
            settings: buildDictationSettings(prefsRef.current, questionSelectionRef.current),
            last_event_index: currentIndexRef.current,
          });
          if (currentNoteIdRef.current === saved.id) {
            const nextStatus: ScriptStatus = saved.script_status || "not_generated";
            setScriptStatus(nextStatus);
            scriptStatusRef.current = nextStatus;
            const stillSame =
              rawTextRef.current === raw && (noteTitleRef.current.trim() || title) === title;
            lastSavedTitleRef.current = saved.title;
            lastSavedTextRef.current = raw;
            if (stillSame) {
              isDirtyRef.current = false;
              setIsDirty(false);
              setAutoSaveStatus("saved");
            } else {
              isDirtyRef.current = true;
              setIsDirty(true);
              setAutoSaveStatus("dirty");
            }
          }
          upsertLocalLibraryNote(saved);
          return saved;
        } catch (err) {
          if (currentNoteIdRef.current === noteId) {
            setAutoSaveStatus("dirty");
          }
          if (!silent && !(err instanceof UnauthorizedError)) {
            toast.error(err instanceof Error ? err.message : "Failed to auto-save note");
          }
          return null;
        } finally {
          flushInFlightRef.current = null;
        }
      })();
      flushInFlightRef.current = promise;
      return promise;
    },
    [upsertLocalLibraryNote],
  );

  const scheduleAutoSave = useCallback(() => {
    if (!currentNoteIdRef.current) return;
    isDirtyRef.current = true;
    setIsDirty(true);
    setAutoSaveStatus("dirty");
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void flushUnsavedNote(true);
    }, 1500);
  }, [flushUnsavedNote]);

  // Warn before closing/reloading browser tab when unsaved edits exist
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const setNoteTitle = useCallback(
    (title: string) => {
      noteTitleRef.current = title;
      setNoteTitleState(title);
      if (currentNoteIdRef.current && title !== lastSavedTitleRef.current) {
        scheduleAutoSave();
      }
    },
    [scheduleAutoSave],
  );

  // Note text setter with debounced live question auto-detect & silent 1.5s auto-save
  const setRawText = useCallback(
    (text: string) => {
      rawTextRef.current = text;
      setRawTextState(text);
      if (currentNoteIdRef.current && text !== lastSavedTextRef.current) {
        scheduleAutoSave();
      }
      if (scriptStatusRef.current === "ready" && text.trim() !== lastBuiltTextRef.current) {
        setScriptStatus("stale");
        scriptStatusRef.current = "stale";
      }
      if (detectDebounceRef.current !== null) {
        window.clearTimeout(detectDebounceRef.current);
      }
      detectDebounceRef.current = window.setTimeout(async () => {
        const trimmed = text.trim();
        if (!trimmed) {
          setAllQuestions([]);
          setActiveQuestions([]);
          allQuestionsRef.current = [];
          activeQuestionsRef.current = [];
          return;
        }
        if (!navigator.onLine) return;
        try {
          const fullSettings = buildDictationSettings(prefsRef.current, questionSelectionRef.current);
          const data = await apiDetectQuestions(trimmed, fullSettings.parse, "", fullSettings);
          setAllQuestions(data.questions || []);
          allQuestionsRef.current = data.questions || [];
        } catch {
          // ignore debounced detect errors
        }
      }, 450);
    },
    [scheduleAutoSave],
  );

  const loadSample = useCallback(
    async (sampleId: string) => {
      const found = samplesRef.current.find((s) => s.id === sampleId);
      if (!found) {
        toast.error("Sample not available yet — refresh to reload samples.");
        return;
      }
      setCurrentNoteId(null);
      currentNoteIdRef.current = null;
      resetQuestionSelection(true);
      setNoteTitleState(found.title);
      noteTitleRef.current = found.title;
      setExportTitle(found.title);
      rawTextRef.current = found.text;
      setRawTextState(found.text);
      markNoteClean(found.title, found.text, "idle");
      await buildTimeline(false, {
        overrideText: found.text,
        overrideSelection: { ...DEFAULT_SELECTION },
      });
    },
    [resetQuestionSelection, markNoteClean, buildTimeline],
  );

  const saveCurrentNote = useCallback(async (): Promise<LibraryNote | null> => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const raw = rawTextRef.current;
    const trimmed = raw.trim();
    const title =
      noteTitleRef.current.trim() ||
      (trimmed ? trimmed.split("\n")[0].slice(0, 60) : "Untitled Study Note");
    const lang =
      timelineRef.current?.document?.primary_language ||
      (/[\u0900-\u097F]/.test(trimmed) ? "ne" : "en");
    setAutoSaveStatus("saving");
    try {
      const saved = await apiSaveNote({
        id: currentNoteIdRef.current,
        title,
        raw_text: raw,
        language: lang,
        settings: buildDictationSettings(prefsRef.current, questionSelectionRef.current),
        last_event_index: currentIndexRef.current,
      });
      setCurrentNoteId(saved.id);
      currentNoteIdRef.current = saved.id;
      setOpenedNoteId(saved.id);
      openedNoteIdRef.current = saved.id;
      setNoteTitleState(saved.title);
      noteTitleRef.current = saved.title;
      setExportTitle(saved.title);
      markNoteClean(saved.title, raw, "saved");
      const nextStatus: ScriptStatus = saved.script_status || "not_generated";
      setScriptStatus(nextStatus);
      scriptStatusRef.current = nextStatus;
      upsertLocalLibraryNote(saved);
      toast.success("Note saved!");
      return saved;
    } catch (err) {
      setAutoSaveStatus(isDirtyRef.current ? "dirty" : "idle");
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Failed to save note");
      }
      return null;
    }
  }, [upsertLocalLibraryNote, markNoteClean]);

  const openLibraryNote = useCallback(
    async (noteInput: LibraryNote) => {
      let note = noteInput;
      // Slim homepage list omits heavy raw_text — fetch full note on demand
      if (!(note.raw_text || "").trim() && note.id && navigator.onLine) {
        try {
          const full = await apiGetNote(note.id);
          upsertLocalLibraryNote(full);
          note = full;
        } catch (err) {
          if (err instanceof UnauthorizedError) return;
        }
      }
      setCurrentNoteId(note.id);
      currentNoteIdRef.current = note.id;
      setOpenedNoteId(note.id);
      openedNoteIdRef.current = note.id;
      setNoteTitleState(note.title);
      noteTitleRef.current = note.title;
      setExportTitle(note.title);
      rawTextRef.current = note.raw_text;
      setRawTextState(note.raw_text);
      markNoteClean(note.title, note.raw_text, "idle");
      resetQuestionSelection(true);

      let nextSel: QuestionSelection = { ...DEFAULT_SELECTION };
      if (note.settings?.question_selection) {
        const qs = note.settings.question_selection;
        nextSel = {
          mode: qs.mode || "all",
          start_question: qs.start_question || null,
          wrap_around: Boolean(qs.wrap_around),
          selected_questions: Array.isArray(qs.selected_questions) ? [...qs.selected_questions] : [],
          expression: qs.expression || "",
          continue_after_custom: Boolean(qs.continue_after_custom),
          continue_from: qs.continue_from || null,
          include_preamble: qs.include_preamble !== false,
        };
        questionSelectionRef.current = nextSel;
        setQuestionSelection(nextSel);
        if (qs.expression) {
          setCustomExprInput(qs.expression);
          lastAppliedCustomInputRef.current = qs.expression;
        }
      }

      setLibraryOpen(false);
      const tl = await buildTimeline(true, {
        overrideText: note.raw_text,
        overrideSelection: nextSel,
      });
      const mergedProgress = restoreStudyProgressForNote(note.id, note);
      const resumeIdx = mergedProgress?.lastEventIndex || note.last_event_index || 0;
      if (tl && resumeIdx > 0 && resumeIdx < tl.events.length) {
        getEngine().setCurrentIndex(resumeIdx);
        toast(`Loaded "${note.title}" (resume at step ${resumeIdx + 1})`);
      } else {
        toast(`Loaded "${note.title}"`);
      }
    },
    [
      upsertLocalLibraryNote,
      resetQuestionSelection,
      markNoteClean,
      buildTimeline,
      restoreStudyProgressForNote,
    ],
  );

  const loadNoteById = useCallback(
    async (
      noteId: string,
      opts?: { skipBuild?: boolean; ignoreSavedSelection?: boolean; ignoreResume?: boolean },
    ): Promise<LibraryNote | null> => {
      const hydrateFromOfflinePack = (): LibraryNote | null => {
        const pack = offlinePacksRef.current.find(
          (p) => p.id === noteId || p.id === `note:${noteId}`,
        );
        if (!pack || !pack.timeline) return null;
        setCurrentNoteId(pack.id);
        currentNoteIdRef.current = pack.id;
        setOpenedNoteId(pack.id);
        openedNoteIdRef.current = pack.id;
        setNoteTitleState(pack.title || "");
        noteTitleRef.current = pack.title || "";
        setExportTitle(pack.title || "");
        rawTextRef.current = pack.raw_text || "";
        setRawTextState(pack.raw_text || "");
        markNoteClean(pack.title || "", pack.raw_text || "", "idle");
        if (pack.settings) {
          const packPrefs = mergeNoteSettingsWithSessionPrefs(pack.settings, prefsRef.current);
          prefsRef.current = packPrefs;
          setPrefs(packPrefs);
          saveStoredPreferences(packPrefs);
        }
        resetQuestionSelection(true);
        fullGeneratedTimelineRef.current = pack.timeline;
        setScriptStatus("ready");
        scriptStatusRef.current = "ready";
        const merged = restoreStudyProgressForNote(pack.id, null);
        if (!opts?.skipBuild) {
          const localTl = buildTimelineLocallyFromPack(
            pack.timeline,
            normalizeQuestionSelection(DEFAULT_SELECTION),
            prefsRef.current.chunkRepeatCount,
          );
          applyBuiltTimeline(localTl, pack.raw_text || "", true, { keepCompleted: true }, true, true);
          const resumeIdx = merged?.lastEventIndex || 0;
          if (!opts?.ignoreResume && resumeIdx > 0 && resumeIdx < localTl.events.length) {
            getEngine().setCurrentIndex(resumeIdx);
          }
        }
        return {
          id: pack.id,
          title: pack.title,
          raw_text: pack.raw_text,
          language: pack.language,
          settings: pack.settings,
          script_status: "ready",
          generated_timeline: pack.timeline,
        };
      };

      // Zero-signal offline shortcut deep-link path: load directly from IndexedDB School Pack
      if (!navigator.onLine) {
        const offlineNote = hydrateFromOfflinePack();
        if (offlineNote) return offlineNote;
        toast.error("You are offline and this note is not packed for school yet.");
        return null;
      }

      try {
        const note = await apiGetNote(noteId);
        setCurrentNoteId(note.id);
        currentNoteIdRef.current = note.id;
        setOpenedNoteId(note.id);
        openedNoteIdRef.current = note.id;
        setNoteTitleState(note.title || "");
        noteTitleRef.current = note.title || "";
        setExportTitle(note.title || "");
        rawTextRef.current = note.raw_text || "";
        setRawTextState(note.raw_text || "");
        markNoteClean(note.title || "", note.raw_text || "", "idle");
        const notePrefs = mergeNoteSettingsWithSessionPrefs(note.settings, prefsRef.current);
        prefsRef.current = notePrefs;
        setPrefs(notePrefs);
        saveStoredPreferences(notePrefs);
        resetQuestionSelection(true);
        if (note.generated_timeline) {
          fullGeneratedTimelineRef.current = note.generated_timeline;
        }

        let nextSel: QuestionSelection = { ...DEFAULT_SELECTION };
        if (!opts?.ignoreSavedSelection && note.settings?.question_selection) {
          const qs = note.settings.question_selection;
          nextSel = {
            mode: qs.mode || "all",
            start_question: qs.start_question || null,
            wrap_around: Boolean(qs.wrap_around),
            selected_questions: Array.isArray(qs.selected_questions) ? [...qs.selected_questions] : [],
            expression: qs.expression || "",
            continue_after_custom: Boolean(qs.continue_after_custom),
            continue_from: qs.continue_from || null,
            include_preamble: qs.include_preamble !== false,
          };
          questionSelectionRef.current = nextSel;
          setQuestionSelection(nextSel);
          if (qs.expression) {
            setCustomExprInput(qs.expression);
            lastAppliedCustomInputRef.current = qs.expression;
          }
        }
        if (!opts?.skipBuild) {
          const tl = await buildTimeline(true, {
            overrideText: note.raw_text,
            overrideSelection: nextSel,
          });
          const mergedProgress = restoreStudyProgressForNote(note.id, note);
          const resumeIdx = mergedProgress?.lastEventIndex || note.last_event_index || 0;
          if (tl && !opts?.ignoreResume && resumeIdx > 0 && resumeIdx < tl.events.length) {
            getEngine().setCurrentIndex(resumeIdx);
          }
        } else {
          restoreStudyProgressForNote(note.id, note);
        }
        return note;
      } catch (err) {
        if (err instanceof UnauthorizedError) return null;
        const offlineNote = hydrateFromOfflinePack();
        if (offlineNote) return offlineNote;
        toast.error(err instanceof Error ? err.message : "Could not load note.");
        return null;
      }
    },
    [
      resetQuestionSelection,
      markNoteClean,
      buildTimeline,
      applyBuiltTimeline,
      restoreStudyProgressForNote,
    ],
  );

  const deleteLibraryNoteById = useCallback(
    async (noteId: string) => {
      try {
        await apiDeleteNote(noteId);
        clearLocalStudyProgress(noteId);
        if (currentNoteIdRef.current === noteId) {
          setCurrentNoteId(null);
          currentNoteIdRef.current = null;
          markNoteClean("", "", "idle");
          setTimeline(null);
          timelineRef.current = null;
          fullGeneratedTimelineRef.current = null;
          setScriptStatus("not_generated");
          scriptStatusRef.current = "not_generated";
        }
        if (openedNoteIdRef.current === noteId) {
          setOpenedNoteId(null);
          openedNoteIdRef.current = null;
        }
        if (noteSettingsTargetId === noteId) {
          setNoteSettingsTargetId(null);
        }
        if (downloadDialogNoteId === noteId) {
          setDownloadDialogNoteId(null);
        }
        await refreshLibraryNotes();
        toast("Deleted note");
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to delete note");
        }
      }
    },
    [refreshLibraryNotes, noteSettingsTargetId, downloadDialogNoteId],
  );

  const rememberLaunchChoiceForCurrentNote = useCallback(() => {
    skipLaunchPromptKeyRef.current = getNoteSignature(rawTextRef.current.trim());
  }, []);

  const startStudyFlow = useCallback(async () => {
    getEngine().unlockMobileAudio();
    const currentRaw = rawTextRef.current.trim();
    if (!currentRaw) {
      toast.error("Paste your Q&A notes first.");
      return;
    }
    if (questionSelectionRef.current.mode === "custom") {
      const typed = customExprInput.trim();
      if (typed && typed !== lastAppliedCustomInputRef.current) {
        await applyCustomExpression(typed, true);
      }
    }
    if (!timelineRef.current || currentRaw !== lastBuiltTextRef.current) {
      const tl = await buildTimeline(true);
      if (!tl) return;
    }

    if (
      allQuestionsRef.current.length >= 2 &&
      skipLaunchPromptKeyRef.current !== getNoteSignature(currentRaw)
    ) {
      setLaunchPromptOpen(true);
      return;
    }

    switchTab("study");
    await startOrResume({ allowPrepCooldown: true });
  }, [customExprInput, applyCustomExpression, buildTimeline, switchTab, startOrResume]);

  const launchWithSelection = useCallback(
    async (selection: QuestionSelection, rememberForNote: boolean) => {
      getEngine().unlockMobileAudio();
      if (rememberForNote) {
        rememberLaunchChoiceForCurrentNote();
      }
      setLaunchPromptOpen(false);

      const normalized = normalizeQuestionSelection(selection);
      const prevNorm = normalizeQuestionSelection(questionSelectionRef.current);
      const changed = JSON.stringify(normalized) !== JSON.stringify(prevNorm);

      questionSelectionRef.current = normalized;
      setQuestionSelection(normalized);
      if (normalized.mode === "custom") {
        const basePicked = getCustomBaseSelectedQuestions(allQuestionsRef.current, normalized);
        const displayExpr =
          normalized.expression ||
          basePicked.map((q) => q.display_label || q.canonical_number).join(", ");
        setCustomExprInput(displayExpr);
        lastAppliedCustomInputRef.current = displayExpr;
      }

      if (changed || !timelineRef.current) {
        if (
          fullGeneratedTimelineRef.current &&
          doesFullTimelineMatchScriptPrefs(fullGeneratedTimelineRef.current, prefsRef.current) &&
          rawTextRef.current.trim() === lastBuiltTextRef.current
        ) {
          const sliced = buildTimelineLocallyFromPack(
            fullGeneratedTimelineRef.current,
            normalized,
          );
          applyBuiltTimeline(
            sliced,
            rawTextRef.current.trim(),
            false,
            { keepCompleted: true },
            true,
            !navigator.onLine,
          );
          const firstStart = sliced.active_questions?.[0]?.start_event_index;
          getEngine().setCurrentIndex(
            typeof firstStart === "number" && firstStart >= 0 ? firstStart : 0,
          );
        } else {
          const tl = await buildTimeline(true, { overrideSelection: normalized });
          if (!tl) return;
          const firstStart = tl.active_questions?.[0]?.start_event_index;
          getEngine().setCurrentIndex(
            typeof firstStart === "number" && firstStart >= 0 ? firstStart : 0,
          );
        }
      } else if (timelineRef.current) {
        const firstStart = timelineRef.current.active_questions?.[0]?.start_event_index;
        getEngine().setCurrentIndex(
          typeof firstStart === "number" && firstStart >= 0 ? firstStart : 0,
        );
      }

      switchTab("study");
      await startOrResume({ allowPrepCooldown: true });
    },
    [
      rememberLaunchChoiceForCurrentNote,
      applyBuiltTimeline,
      buildTimeline,
      switchTab,
      startOrResume,
    ],
  );

  const resumeInfo = useMemo<ResumeInfo>(() => {
    const events = timeline?.events || [];
    if (
      !events.length ||
      currentIndex <= 0 ||
      isSessionCompleted ||
      currentIndex >= events.length - 1
    ) {
      return {
        hasResume: false,
        eventIndex: 0,
        questionId: "",
        questionLabel: "",
        remainingSec: playerTiming.totalSec,
      };
    }
    const ev = events[currentIndex];
    const qId = ev?.question_id || currentQuestionInfo.qId || "";
    const qEntry = allQuestions.find((q) => q.question_id === qId) || currentQuestionInfo.entry;
    const questionLabel = qEntry
      ? formatQTag(qEntry)
      : currentQuestionInfo.label || `Step ${currentIndex + 1}`;
    return {
      hasResume: true,
      eventIndex: currentIndex,
      questionId: qId,
      questionLabel,
      remainingSec: playerTiming.getRemainingAt(currentIndex, stepElapsedSec),
    };
  }, [
    timeline,
    currentIndex,
    isSessionCompleted,
    currentQuestionInfo,
    allQuestions,
    playerTiming,
    stepElapsedSec,
  ]);

  const resumeSavedProgress = useCallback(
    async (rememberForNote = false) => {
      getEngine().unlockMobileAudio();
      if (rememberForNote) {
        rememberLaunchChoiceForCurrentNote();
      }
      setLaunchPromptOpen(false);
      switchTab("study");
      await startOrResume({ allowPrepCooldown: true });
    },
    [rememberLaunchChoiceForCurrentNote, switchTab, startOrResume],
  );

  const launchFlaggedOrUnfinished = useCallback(
    async (kind: "flagged" | "unfinished") => {
      const all = allQuestionsRef.current;
      if (!all.length) {
        toast("Open a multi-question note first.");
        return;
      }
      const targets =
        kind === "flagged"
          ? all.filter((q) => flaggedQuestionIdsRef.current.has(q.question_id))
          : all.filter((q) => !completedQuestionIdsRef.current.has(q.question_id));
      if (!targets.length) {
        toast(
          kind === "flagged"
            ? "No flagged questions yet — star a hard question while studying."
            : "Every question in this note is already marked done!",
        );
        return;
      }
      const sel: QuestionSelection = {
        mode: "custom",
        start_question: null,
        wrap_around: false,
        selected_questions: targets.map((q) => q.question_id),
        expression: targets.map((q) => q.display_label || q.canonical_number).join(", "),
        continue_after_custom: false,
        continue_from: null,
        include_preamble: true,
      };
      await launchWithSelection(sel, false);
    },
    [launchWithSelection],
  );

  // Offline Packer hook
  const {
    packProgress,
    isPackingOffline,
    packNoteForSchool,
    removeOfflinePack,
    cancelPackDownload: cancelOfflinePack,
  } = useOfflinePacker({
    prefs,
    currentNoteId,
    onPacksUpdated: (packs, newlyPacked) => {
      setOfflinePacks(packs);
      offlinePacksRef.current = packs;
      if (newlyPacked && newlyPacked.raw_text.trim() === rawTextRef.current.trim()) {
        const sliced = buildTimelineLocallyFromPack(
          newlyPacked.timeline,
          normalizeQuestionSelection(questionSelectionRef.current),
          prefsRef.current.chunkRepeatCount,
        );
        applyBuiltTimeline(sliced, newlyPacked.raw_text, false, { keepCompleted: true }, true, false);
      }
    },
    onToast: notifyToast,
  });

  const packCurrentNote = useCallback(() => {
    const existing = libraryNotesRef.current.find((n) => n.id === currentNoteIdRef.current);
    return packNoteForSchool({
      id: currentNoteIdRef.current,
      title: noteTitleRef.current,
      raw_text: rawTextRef.current,
      category: existing?.category,
      color: existing?.color,
      pinned: existing?.pinned,
      sort_order: existing?.sort_order,
    });
  }, [packNoteForSchool]);

  const packSpecificNote = useCallback(
    async (note: { id?: string | null; title: string; raw_text: string }) => {
      let rawTextToPack = note.raw_text || "";
      let titleToPack = note.title || "";
      let prefsOverride: StoredPreferences | undefined;
      if (!rawTextToPack.trim() && note.id && navigator.onLine) {
        try {
          const full = await apiGetNote(note.id);
          rawTextToPack = full.raw_text || "";
          titleToPack = full.title || titleToPack;
          prefsOverride = dictationSettingsToPrefs(full.settings);
        } catch {
          // fall through to packNoteForSchool validation
        }
      }
      return packNoteForSchool({
        id: note.id,
        title: titleToPack,
        raw_text: rawTextToPack,
        prefsOverride,
      });
    },
    [packNoteForSchool],
  );

  const loadOfflinePack = useCallback(
    (pack: OfflinePackRecord, goToStudy = false) => {
      if (!pack || !pack.timeline) return;
      setCurrentNoteId(pack.id);
      currentNoteIdRef.current = pack.id;
      setOpenedNoteId(pack.id);
      openedNoteIdRef.current = pack.id;
      resetQuestionSelection(true);
      setNoteTitleState(pack.title || "");
      noteTitleRef.current = pack.title || "";
      setExportTitle(pack.title || "");
      rawTextRef.current = pack.raw_text || "";
      setRawTextState(pack.raw_text || "");
      markNoteClean(pack.title || "", pack.raw_text || "", "idle");
      if (pack.settings) {
        const packPrefs = mergeNoteSettingsWithSessionPrefs(pack.settings, prefsRef.current);
        prefsRef.current = packPrefs;
        setPrefs(packPrefs);
        saveStoredPreferences(packPrefs);
      }

      fullGeneratedTimelineRef.current = pack.timeline;
      const localTl = buildTimelineLocallyFromPack(
        pack.timeline,
        normalizeQuestionSelection(DEFAULT_SELECTION),
        prefsRef.current.chunkRepeatCount,
      );
      applyBuiltTimeline(localTl, pack.raw_text || "", true, {}, true, true);
      const restoredOffline = restoreStudyProgressForNote(pack.id, null);
      if (
        restoredOffline &&
        restoredOffline.lastEventIndex > 0 &&
        restoredOffline.lastEventIndex < localTl.events.length
      ) {
        getEngine().setCurrentIndex(restoredOffline.lastEventIndex);
      }
      setScriptStatus("ready");
      scriptStatusRef.current = "ready";
      setLibraryOpen(false);
      if (goToStudy) {
        setActiveTab("study");
      }
      toast.success(`Loaded offline pack "${pack.title}"`);
    },
    [resetQuestionSelection, markNoteClean, applyBuiltTimeline, restoreStudyProgressForNote],
  );

  // ── Phase 9: Notes-First Workspace, Per-Note Settings & Script Generation ──

  const openNoteSettings = useCallback((noteId: string) => {
    setNoteSettingsTargetId(noteId);
  }, []);

  const closeNoteSettings = useCallback(() => {
    setNoteSettingsTargetId(null);
  }, []);

  const closeNoteWorkspace = useCallback(() => {
    setOpenedNoteId(null);
    openedNoteIdRef.current = null;
    void (async () => {
      await flushUnsavedNote(true);
      if (navigator.onLine && (!authEnabledRef.current || authenticatedRef.current)) {
        void refreshLibraryNotes();
      }
    })();
  }, [flushUnsavedNote, refreshLibraryNotes]);

  const duplicateNote = useCallback(
    async (noteId: string): Promise<LibraryNote | null> => {
      if (!noteId) return null;
      if (!navigator.onLine) {
        toast.error("Connect online to duplicate a note.");
        return null;
      }
      if (noteId === currentNoteIdRef.current && isDirtyRef.current) {
        await flushUnsavedNote(true);
      }
      try {
        const created = await apiDuplicateNote(noteId);
        upsertLocalLibraryNote(created);
        toast.success("Duplicated note");
        return created;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to duplicate note");
        }
        return null;
      }
    },
    [flushUnsavedNote, upsertLocalLibraryNote],
  );

  const toggleArchiveNote = useCallback(
    async (noteId: string) => {
      if (!noteId) return;
      const existing = libraryNotesRef.current.find((n) => n.id === noteId);
      const nextArchived = !existing?.archived;
      const updated = await updateNoteMeta(noteId, {
        archived: nextArchived,
        ...(nextArchived ? { pinned: false } : {}),
      });
      if (updated) {
        if (nextArchived && openedNoteIdRef.current === noteId) {
          closeNoteWorkspace();
        }
        toast(nextArchived ? "Archived note" : "Restored from Archive");
      }
    },
    [updateNoteMeta, closeNoteWorkspace],
  );

  const hydrateNoteIntoWorkspace = useCallback(
    async (note: LibraryNote, openInWorkspace: boolean) => {
      if (detectDebounceRef.current !== null) {
        window.clearTimeout(detectDebounceRef.current);
        detectDebounceRef.current = null;
      }

      setCurrentNoteId(note.id);
      currentNoteIdRef.current = note.id;
      if (openInWorkspace) {
        setOpenedNoteId(note.id);
        openedNoteIdRef.current = note.id;
      }
      setNoteTitleState(note.title || "");
      noteTitleRef.current = note.title || "";
      setExportTitle(note.title || "");
      rawTextRef.current = note.raw_text || "";
      setRawTextState(note.raw_text || "");
      markNoteClean(note.title || "", note.raw_text || "", "idle");

      const notePrefs = mergeNoteSettingsWithSessionPrefs(note.settings, prefsRef.current);
      prefsRef.current = notePrefs;
      setPrefs(notePrefs);
      saveStoredPreferences(notePrefs);
      getEngine().invalidateAudioCache();
      resetQuestionSelection(true);

      let nextSel: QuestionSelection = { ...DEFAULT_SELECTION };
      if (note.settings?.question_selection) {
        const qs = note.settings.question_selection;
        nextSel = {
          mode: qs.mode || "all",
          start_question: qs.start_question || null,
          wrap_around: Boolean(qs.wrap_around),
          selected_questions: Array.isArray(qs.selected_questions) ? [...qs.selected_questions] : [],
          expression: qs.expression || "",
          continue_after_custom: Boolean(qs.continue_after_custom),
          continue_from: qs.continue_from || null,
          include_preamble: qs.include_preamble !== false,
        };
        questionSelectionRef.current = nextSel;
        setQuestionSelection(nextSel);
        if (qs.expression) {
          setCustomExprInput(qs.expression);
          lastAppliedCustomInputRef.current = qs.expression;
        }
      }

      const status: ScriptStatus =
        note.script_status || (note.generated_timeline ? "ready" : "not_generated");
      setScriptStatus(status);
      scriptStatusRef.current = status;

      if (note.generated_timeline && (status === "ready" || status === "stale")) {
        fullGeneratedTimelineRef.current = note.generated_timeline;
        const normalizedSel = normalizeQuestionSelection(nextSel);
        const sliced =
          normalizedSel.mode === "all"
            ? note.generated_timeline
            : buildTimelineLocallyFromPack(note.generated_timeline, normalizedSel);
        applyBuiltTimeline(sliced, (note.raw_text || "").trim(), true, {}, true, false);
        const mergedProgress = restoreStudyProgressForNote(note.id, note);
        const resumeIdx = mergedProgress?.lastEventIndex || note.last_event_index || 0;
        if (resumeIdx > 0 && resumeIdx < sliced.events.length) {
          getEngine().setCurrentIndex(resumeIdx);
        }
      } else {
        // Not generated yet: keep Script Preview cleanly hidden until Generate Script & Voice!
        fullGeneratedTimelineRef.current = null;
        timelineRef.current = null;
        lastBuiltTextRef.current = "";
        setTimeline(null);
        setRingState(DEFAULT_RING);
        getEngine().setCurrentIndex(0);
        setAllQuestions([]);
        setActiveQuestions([]);
        allQuestionsRef.current = [];
        activeQuestionsRef.current = [];
        restoreStudyProgressForNote(note.id, note);

        const trimmed = (note.raw_text || "").trim();
        if (trimmed && navigator.onLine) {
          try {
            const fullSettings = buildDictationSettings(notePrefs, nextSel);
            const det = await apiDetectQuestions(trimmed, fullSettings.parse, "", fullSettings);
            const qs = det.questions || [];
            setAllQuestions(qs);
            allQuestionsRef.current = qs;
            const preview = getPreviewSelectedQuestions(qs, nextSel);
            setActiveQuestions(preview);
            activeQuestionsRef.current = preview;
          } catch {
            // ignore detection errors on open
          }
        }
      }
    },
    [resetQuestionSelection, markNoteClean, applyBuiltTimeline, restoreStudyProgressForNote],
  );

  const openNoteWorkspace = useCallback(
    async (noteId: string) => {
      setActiveTab("prepare");
      // Offline zero-signal path: open matching IndexedDB School Pack seamlessly
      if (!navigator.onLine) {
        const pack = offlinePacksRef.current.find(
          (p) => p.id === noteId || p.id === `note:${noteId}`,
        );
        if (pack) {
          loadOfflinePack(pack, false);
          return;
        }
        toast.error("You are offline. Open an Offline-Ready note pack to study without signal.");
        return;
      }

      try {
        const fullNote = await apiGetNote(noteId);
        upsertLocalLibraryNote(fullNote);
        await hydrateNoteIntoWorkspace(fullNote, true);
      } catch (err) {
        if (err instanceof UnauthorizedError) return;
        const pack = offlinePacksRef.current.find(
          (p) => p.id === noteId || p.id === `note:${noteId}`,
        );
        if (pack) {
          loadOfflinePack(pack, false);
          return;
        }
        toast.error(err instanceof Error ? err.message : "Could not open note.");
      }
    },
    [loadOfflinePack, upsertLocalLibraryNote, hydrateNoteIntoWorkspace],
  );

  const createNewNote = useCallback(
    async (
      title: string,
      initialText = "",
      opts?: { category?: string; color?: NoteColor; pinned?: boolean; openAfterCreate?: boolean },
    ): Promise<LibraryNote | null> => {
      const cleanedTitle =
        title.trim() || suggestTitleFromText(initialText) || "Untitled Study Note";
      const lang = /[\u0900-\u097F]/.test(initialText) ? "ne" : "en";
      try {
        const saved = await apiSaveNote({
          id: null,
          title: cleanedTitle,
          raw_text: initialText,
          language: lang,
          category: opts?.category,
          color: opts?.color,
          pinned: opts?.pinned,
          settings: buildDictationSettings(DEFAULT_PREFERENCES, DEFAULT_SELECTION),
          last_event_index: 0,
        });
        upsertLocalLibraryNote(saved);
        if (saved.category) {
          setCategories((prev) =>
            prev.includes(saved.category as string) ? prev : [...prev, saved.category as string],
          );
        }
        setNewNoteDialogOpen(false);
        setActiveTab("prepare");
        const shouldOpen = opts?.openAfterCreate !== false;
        if (shouldOpen) {
          await hydrateNoteIntoWorkspace(
            { ...saved, script_status: "not_generated", generated_timeline: null },
            true,
          );
        }
        toast.success(`Created "${saved.title}"`);
        return saved;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to create note");
        }
        return null;
      }
    },
    [upsertLocalLibraryNote, hydrateNoteIntoWorkspace],
  );

  const importSampleAsNote = useCallback(
    async (sampleId: string): Promise<LibraryNote | null> => {
      try {
        const created = await apiImportSampleAsNote(sampleId);
        upsertLocalLibraryNote(created);
        setActiveTab("prepare");
        await hydrateNoteIntoWorkspace(
          { ...created, script_status: "not_generated", generated_timeline: null },
          true,
        );
        toast.success(
          `Imported "${created.title}" — customize settings & click Generate Script & Voice`,
        );
        return created;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to import sample");
        }
        return null;
      }
    },
    [upsertLocalLibraryNote, hydrateNoteIntoWorkspace],
  );

  const cancelNoteGeneration = useCallback(async () => {
    const jobId = activeGenerateJobIdRef.current;
    activeGenerateJobIdRef.current = null;
    setGenerateProgress(null);
    setGeneratingNoteId(null);
    setIsBuildingTimeline(false);
    if (!jobId) return;
    try {
      await apiCancelNoteGeneration(jobId);
    } catch {
      // ignore if job already finished
    }
    toast("Generation cancelled — completed clips stay cached");
  }, []);

  const generateScriptAndVoiceForNote = useCallback(
    async (
      noteId?: string,
      overrideSettings?: DictationSettings,
    ): Promise<DictationTimeline | null> => {
      let targetId = noteId || currentNoteIdRef.current;
      const isEditingCurrent = !noteId || noteId === currentNoteIdRef.current;

      if (isEditingCurrent) {
        const currentRaw = rawTextRef.current.trim();
        if (!currentRaw) {
          toast.error("Paste your Q&A notes before generating script & voice.");
          return null;
        }
        // Auto-save unsaved workspace edits before generating
        const title = noteTitleRef.current.trim() || currentRaw.split("\n")[0].slice(0, 60);
        const lang = /[\u0900-\u097F]/.test(currentRaw) ? "ne" : "en";
        const settingsToSave =
          overrideSettings ?? buildDictationSettings(prefsRef.current, questionSelectionRef.current);
        try {
          const saved = await apiSaveNote({
            id: targetId,
            title,
            raw_text: rawTextRef.current,
            language: lang,
            settings: settingsToSave,
            last_event_index: currentIndexRef.current,
          });
          targetId = saved.id;
          setCurrentNoteId(saved.id);
          currentNoteIdRef.current = saved.id;
          if (openedNoteIdRef.current !== null || !noteId) {
            setOpenedNoteId(saved.id);
            openedNoteIdRef.current = saved.id;
          }
          setNoteTitleState(saved.title);
          noteTitleRef.current = saved.title;
          markNoteClean(saved.title, rawTextRef.current, "saved");
          upsertLocalLibraryNote(saved);
        } catch (err) {
          if (!(err instanceof UnauthorizedError)) {
            toast.error(err instanceof Error ? err.message : "Failed to save note before generating");
          }
          return null;
        }
      }

      if (!targetId) {
        toast.error("Select or create a note first.");
        return null;
      }

      const applyCompletedGeneration = (
        noteObj: LibraryNote | null | undefined,
        tlObj: DictationTimeline,
        meta?: { totalClips?: number; elapsedSec?: number; questionCount?: number },
      ): DictationTimeline => {
        if (noteObj) {
          upsertLocalLibraryNote(noteObj);
        }
        if (targetId === currentNoteIdRef.current) {
          if (noteObj?.settings) {
            const nextPrefs = mergeNoteSettingsWithSessionPrefs(
              noteObj.settings,
              prefsRef.current,
            );
            prefsRef.current = nextPrefs;
            setPrefs(nextPrefs);
            saveStoredPreferences(nextPrefs);
          }
          fullGeneratedTimelineRef.current = tlObj;
          getEngine().stopPlayback();
          getEngine().invalidateAudioCache();

          const sel = normalizeQuestionSelection(questionSelectionRef.current);
          const sliced =
            sel.mode === "all" ? tlObj : buildTimelineLocallyFromPack(tlObj, sel);
          applyBuiltTimeline(
            sliced,
            (noteObj?.raw_text || rawTextRef.current).trim(),
            false,
            { keepCompleted: true },
            true,
            false,
          );
          setScriptStatus("ready");
          scriptStatusRef.current = "ready";
        }

        const qCount = meta?.questionCount ?? tlObj.all_questions?.length ?? 0;
        const clips = meta?.totalClips ?? 0;
        const elapsed =
          typeof meta?.elapsedSec === "number" && meta.elapsedSec >= 0.5
            ? ` (${formatDuration(Math.round(meta.elapsedSec))})`
            : "";
        const qPart = qCount >= 2 ? `${qCount} Qs · ` : "";
        const clipPart = clips > 0 ? `${clips} clips` : `${tlObj.chunk_count} chunks`;
        toast.success(`Script & voice ready — ${qPart}${clipPart}${elapsed}`);
        return tlObj;
      };

      // Cancel any stale poll loop id cleanly
      activeGenerateJobIdRef.current = null;
      setGeneratingNoteId(targetId);
      setIsBuildingTimeline(true);
      setGenerateProgress({
        job_id: "",
        note_id: targetId,
        status: "running",
        phase: "starting",
        done: 0,
        total: 0,
        cached_hits: 0,
        synthesized: 0,
        total_bytes: 0,
        percent: 2,
        elapsed_sec: 0,
        eta_sec: null,
        clips_per_sec: 0,
        question_count: 0,
        chunk_count: 0,
        estimated_sec: 0,
        message: "Parsing note & checking audio cache...",
      });

      try {
        let job: GenerateJobStatus;
        try {
          job = await apiStartNoteGeneration(targetId, {
            settings: overrideSettings,
            prewarm_audio: true,
          });
        } catch (startErr) {
          // Backwards-compatible fallback if talking to a pre-Phase-13 server (404)
          if (startErr instanceof ApiError && startErr.status === 404) {
            const legacy = await apiGenerateNoteScript(targetId, {
              settings: overrideSettings,
              prewarm_audio: true,
            });
            return applyCompletedGeneration(legacy.note, legacy.timeline, {
              totalClips: legacy.prewarmed_clips,
              questionCount: legacy.timeline.all_questions?.length || 0,
            });
          }
          throw startErr;
        }

        const jobId = job.job_id;
        activeGenerateJobIdRef.current = jobId;
        setGenerateProgress(job);

        let latest = job;
        let consecutiveErrors = 0;

        while (latest.status === "running") {
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 450);
          });
          // User clicked Cancel or another job superseded this one
          if (activeGenerateJobIdRef.current !== jobId) {
            return null;
          }
          try {
            latest = await apiGetGenerateStatus(jobId);
            consecutiveErrors = 0;
            if (activeGenerateJobIdRef.current !== jobId) {
              return null;
            }
            setGenerateProgress(latest);
          } catch (pollErr) {
            if (pollErr instanceof UnauthorizedError) {
              return null;
            }
            consecutiveErrors++;
            if (consecutiveErrors >= 6) {
              throw pollErr;
            }
          }
        }

        if (activeGenerateJobIdRef.current !== jobId) {
          return null;
        }

        if (latest.status === "cancelled") {
          toast("Generation cancelled — completed clips stay cached");
          return null;
        }

        if (latest.status === "failed") {
          toast.error(latest.error || "Failed to generate script & voice");
          return null;
        }

        // Completed! Extract note & timeline (with safe fetch fallback)
        let finalNote = latest.note ?? null;
        let finalTimeline = latest.timeline ?? null;
        if (!finalTimeline) {
          const fetched = await apiGetNote(targetId);
          finalNote = fetched;
          finalTimeline = fetched.generated_timeline ?? null;
        }
        if (!finalTimeline) {
          toast.error("Generation completed but timeline was unavailable.");
          return null;
        }

        return applyCompletedGeneration(finalNote, finalTimeline, {
          totalClips: latest.total,
          elapsedSec: latest.elapsed_sec,
          questionCount: latest.question_count || finalTimeline.all_questions?.length || 0,
        });
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to generate script & voice");
        }
        return null;
      } finally {
        activeGenerateJobIdRef.current = null;
        setGenerateProgress(null);
        setGeneratingNoteId(null);
        setIsBuildingTimeline(false);
      }
    },
    [upsertLocalLibraryNote, applyBuiltTimeline],
  );

  const saveNoteSettings = useCallback(
    async (
      noteId: string,
      settings: DictationSettings,
      andGenerate = false,
    ): Promise<LibraryNote | null> => {
      if (andGenerate) {
        const tl = await generateScriptAndVoiceForNote(noteId, settings);
        if (tl) {
          setNoteSettingsTargetId(null);
        }
        return libraryNotesRef.current.find((n) => n.id === noteId) || null;
      }

      if (noteId === currentNoteIdRef.current && isDirtyRef.current) {
        await flushUnsavedNote(true);
      }

      try {
        const updated = await apiUpdateNoteSettings(noteId, settings);
        upsertLocalLibraryNote(updated);
        if (noteId === currentNoteIdRef.current) {
          const nextPrefs = mergeNoteSettingsWithSessionPrefs(updated.settings, prefsRef.current);
          prefsRef.current = nextPrefs;
          setPrefs(nextPrefs);
          saveStoredPreferences(nextPrefs);
          getEngine().invalidateAudioCache();
          const nextStatus: ScriptStatus = updated.script_status || "not_generated";
          setScriptStatus(nextStatus);
          scriptStatusRef.current = nextStatus;
          if (nextStatus !== "ready") {
            fullGeneratedTimelineRef.current = null;
          }
          // Immediately refresh active Player & Script Preview duration for the updated settings
          if (timelineRef.current && rawTextRef.current.trim()) {
            void buildTimeline(true, { keepCompleted: true, overridePrefs: nextPrefs });
          } else if (rawTextRef.current.trim() && navigator.onLine) {
            const fullSettings = buildDictationSettings(nextPrefs, questionSelectionRef.current);
            void apiDetectQuestions(rawTextRef.current.trim(), fullSettings.parse, "", fullSettings)
              .then((det) => {
                if (currentNoteIdRef.current !== noteId) return;
                const qs = det.questions || [];
                setAllQuestions(qs);
                allQuestionsRef.current = qs;
                const preview = getPreviewSelectedQuestions(qs, questionSelectionRef.current);
                setActiveQuestions(preview);
                activeQuestionsRef.current = preview;
              })
              .catch(() => {});
          }
        }
        setNoteSettingsTargetId(null);
        toast.success("Note settings saved");
        return updated;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to save note settings");
        }
        return null;
      }
    },
    [generateScriptAndVoiceForNote, upsertLocalLibraryNote, buildTimeline],
  );

  const playNoteFromHome = useCallback(
    async (noteId: string) => {
      // Critical iOS Safari lock-screen audio gesture unlock synchronously inside tap handler
      getEngine().unlockMobileAudio();

      if (!navigator.onLine) {
        const pack = offlinePacksRef.current.find(
          (p) => p.id === noteId || p.id === `note:${noteId}`,
        );
        if (!pack) {
          toast.error("Connect online once to pack this note for offline play.");
          return;
        }
        loadOfflinePack(pack, false);
        await startStudyFlow();
        return;
      }

      try {
        const fullNote = await apiGetNote(noteId);
        upsertLocalLibraryNote(fullNote);
        if (!(fullNote.raw_text || "").trim()) {
          await hydrateNoteIntoWorkspace(fullNote, true);
          setActiveTab("prepare");
          toast("Add Q&A text to this note first, then click Generate Script & Voice.");
          return;
        }

        await hydrateNoteIntoWorkspace(fullNote, true);

        const isReady =
          fullNote.script_status === "ready" && Boolean(fullNote.generated_timeline);
        if (!isReady) {
          const generated = await generateScriptAndVoiceForNote(fullNote.id);
          if (!generated) return;
        }

        await startStudyFlow();
      } catch (err) {
        if (err instanceof UnauthorizedError) return;
        const pack = offlinePacksRef.current.find(
          (p) => p.id === noteId || p.id === `note:${noteId}`,
        );
        if (pack) {
          loadOfflinePack(pack, false);
          await startStudyFlow();
          return;
        }
        toast.error(err instanceof Error ? err.message : "Could not play note");
      }
    },
    [
      loadOfflinePack,
      upsertLocalLibraryNote,
      hydrateNoteIntoWorkspace,
      generateScriptAndVoiceForNote,
      startStudyFlow,
    ],
  );

  const packNoteFromHome = useCallback(
    async (noteId: string): Promise<OfflinePackRecord | null> => {
      let note = libraryNotesRef.current.find((n) => n.id === noteId) || null;
      // Slim homepage list omits heavy raw_text — always fetch full note before packing
      if ((!note || !(note.raw_text || "").trim()) && navigator.onLine) {
        try {
          const full = await apiGetNote(noteId);
          upsertLocalLibraryNote(full);
          note = full;
        } catch {
          // keep fallback note if any
        }
      }
      if (!note) {
        toast.error("Note not found.");
        return null;
      }
      if (!(note.raw_text || "").trim()) {
        toast.error("Add Q&A text to this note before packing for offline study.");
        return null;
      }
      setPackingNoteId(noteId);
      try {
        const notePrefs = dictationSettingsToPrefs(note.settings);
        return await packNoteForSchool({
          id: note.id,
          title: note.title,
          raw_text: note.raw_text,
          category: note.category,
          color: note.color,
          pinned: note.pinned,
          sort_order: note.sort_order,
          prefsOverride: notePrefs,
        });
      } finally {
        setPackingNoteId(null);
      }
    },
    [packNoteForSchool, upsertLocalLibraryNote],
  );

  const removeOfflinePackById = useCallback(
    async (packId: string) => {
      await removeOfflinePack(packId, offlinePacksRef.current);
    },
    [removeOfflinePack],
  );

  const refreshOfflinePacks = useCallback(async () => {
    const packs = await loadOfflinePacksFromDB();
    setOfflinePacks(packs);
    offlinePacksRef.current = packs;
  }, []);

  // Delete confirmation dialog actions
  const requestConfirmDelete = useCallback((target: ConfirmDeleteTarget) => {
    setConfirmDeleteTarget(target);
  }, []);

  const closeConfirmDelete = useCallback(() => {
    setConfirmDeleteTarget(null);
  }, []);

  const executeConfirmDelete = useCallback(async () => {
    if (!confirmDeleteTarget) return;
    const target = confirmDeleteTarget;
    setConfirmDeleteTarget(null);
    if (target.kind === "note") {
      await deleteLibraryNoteById(target.id);
    } else {
      await removeOfflinePackById(target.id);
    }
  }, [confirmDeleteTarget, deleteLibraryNoteById, removeOfflinePackById]);

  // Blind Touch Overlay open/close with Wake Lock
  const openBlindOverlay = useCallback(() => {
    setBlindOverlayOpen(true);
    blindOverlayOpenRef.current = true;
    void getEngine().acquireWakeLock();
  }, []);

  const closeBlindOverlay = useCallback(() => {
    setBlindOverlayOpen(false);
    blindOverlayOpenRef.current = false;
    if (!isPlayingRef.current) {
      void getEngine().releaseWakeLock();
    }
  }, []);

  // Deep-link application (used on boot AND by Shortcut Builder "Test Launch" AND by SSE `start`)
  const applyDeepLink = useCallback(
    async (cfg: DeepLinkConfig) => {
      const {
        note = "",
        sample = "",
        mode = "",
        start = "",
        queue = "",
        jump = "",
        tab = "",
        section,
        blind = false,
        autoplay = false,
        wrap,
        prep,
        repeat,
      } = cfg || {};

      let loadedText = rawTextRef.current;

      if (note) {
        const loaded = await loadNoteById(note, {
          skipBuild: true,
          ignoreSavedSelection: true,
          ignoreResume: true,
        });
        if (loaded) loadedText = loaded.raw_text;
      } else if (sample) {
        const found = samplesRef.current.find((s) => s.id === sample);
        if (found) {
          setCurrentNoteId(null);
          currentNoteIdRef.current = null;
          resetQuestionSelection(true);
          setNoteTitleState(found.title);
          noteTitleRef.current = found.title;
          setExportTitle(found.title);
          rawTextRef.current = found.text;
          setRawTextState(found.text);
          markNoteClean(found.title, found.text, "idle");
          loadedText = found.text;
        }
      } else if (!loadedText.trim() && samplesRef.current.length) {
        const fallback =
          samplesRef.current.find((s) => s.id === "nepali_marketing") || samplesRef.current[0];
        if (fallback) {
          setNoteTitleState(fallback.title);
          noteTitleRef.current = fallback.title;
          setExportTitle(fallback.title);
          rawTextRef.current = fallback.text;
          setRawTextState(fallback.text);
          markNoteClean(fallback.title, fallback.text, "idle");
          loadedText = fallback.text;
        }
      }

      // Apply optional Phase 12–14 deep-link preferences (prep countdown & chunk repeat count)
      let effectivePrefs = prefsRef.current;
      if (prep !== undefined || repeat !== undefined) {
        const patch: Partial<StoredPreferences> = {};
        if (prep !== undefined) {
          patch.prepCooldownEnabled = prep > 0;
          if (prep > 0) patch.prepCooldownSec = clampPrepCooldownSec(prep);
        }
        if (repeat !== undefined) {
          const clampedRepeat = Math.max(1, Math.min(10, Math.round(repeat)));
          patch.chunkRepeatCount = clampedRepeat;
          patch.softAutoRepeat = clampedRepeat > 1;
        }
        effectivePrefs = { ...effectivePrefs, ...patch };
        prefsRef.current = effectivePrefs;
        setPrefs(effectivePrefs);
        saveStoredPreferences(effectivePrefs);
      }

      const cleanMode = String(mode || "").toLowerCase();
      const cleanStart = String(start || "").trim();
      const cleanQueue = String(queue || "").trim();

      let nextSel: QuestionSelection = { ...DEFAULT_SELECTION };
      if (cleanMode === "custom" || (!cleanMode && cleanQueue)) {
        nextSel = {
          mode: "custom",
          start_question: null,
          wrap_around: false,
          selected_questions: [],
          expression: cleanQueue,
          include_preamble: true,
        };
        setCustomExprInput(cleanQueue);
        lastAppliedCustomInputRef.current = cleanQueue;
      } else if (cleanMode === "from" || (!cleanMode && cleanStart)) {
        nextSel = {
          mode: "from",
          start_question: cleanStart || null,
          wrap_around: wrap !== undefined ? Boolean(wrap) : true,
          selected_questions: [],
          expression: "",
          include_preamble: true,
        };
      } else if (cleanMode === "all") {
        nextSel = { ...DEFAULT_SELECTION };
      }

      questionSelectionRef.current = nextSel;
      setQuestionSelection(nextSel);

      let tl: DictationTimeline | null = null;
      if (loadedText.trim()) {
        if (
          !navigator.onLine &&
          fullGeneratedTimelineRef.current
        ) {
          const localTl = buildTimelineLocallyFromPack(
            fullGeneratedTimelineRef.current,
            normalizeQuestionSelection(nextSel),
            effectivePrefs.chunkRepeatCount,
          );
          tl = applyBuiltTimeline(
            localTl,
            loadedText.trim(),
            false,
            { keepCompleted: true },
            true,
            true,
          );
        } else {
          tl = await buildTimeline(true, {
            keepCompleted: true,
            overrideText: loadedText,
            overrideSelection: nextSel,
            overridePrefs: effectivePrefs,
          });
        }
        if (tl) {
          if (nextSel.mode === "custom" && tl.active_question_ids?.length) {
            const syncedSel: QuestionSelection = {
              ...nextSel,
              selected_questions: [...tl.active_question_ids],
            };
            questionSelectionRef.current = syncedSel;
            setQuestionSelection(syncedSel);
          }
          skipLaunchPromptKeyRef.current = getNoteSignature(loadedText);

          const firstStart = tl.active_questions?.[0]?.start_event_index;
          if (typeof firstStart === "number" && firstStart >= 0) {
            getEngine().setCurrentIndex(firstStart);
            setCurrentQuestionId(tl.active_questions[0].question_id);
            currentQuestionIdRef.current = tl.active_questions[0].question_id;
          }
        }
      }

      const hasPlaybackIntent = Boolean(
        note || sample || mode || start || queue || jump || blind || autoplay,
      );
      const normalizedTab = String(tab || "").trim().toLowerCase();
      if (normalizedTab === "ios") {
        setSettingsSection(section ?? "iphone");
        switchTab("settings");
      } else if (normalizedTab === "export") {
        switchTab("prepare");
      } else if (normalizedTab === "settings") {
        if (section) setSettingsSection(section);
        switchTab("settings");
      } else {
        const validTabs: AppTab[] = ["prepare", "study", "settings"];
        const resolvedTab: AppTab = validTabs.includes(normalizedTab as AppTab)
          ? (normalizedTab as AppTab)
          : hasPlaybackIntent
            ? "study"
            : "prepare";
        switchTab(resolvedTab);
      }

      if (jump && allQuestionsRef.current.length) {
        await jumpToQuestion(jump, Boolean(autoplay));
      } else if (autoplay && tl) {
        await startOrResume();
      }

      if (blind) {
        openBlindOverlay();
      }

      pushRemoteStateRef.current(true);
    },
    [
      loadNoteById,
      resetQuestionSelection,
      markNoteClean,
      applyBuiltTimeline,
      buildTimeline,
      switchTab,
      jumpToQuestion,
      startOrResume,
      openBlindOverlay,
    ],
  );

  // Remote SSE Command Handler (all 15 Apple Shortcuts actions)
  const handleRemoteCommand = useCallback(
    async (cmd: RemoteCommand) => {
      const action = String(cmd.action || "").toLowerCase();
      const p = cmd.payload || {};

      if (action === "play") {
        switchTab("study");
        await startOrResume();
      } else if (action === "pause" || action === "stop") {
        stopPlayback();
        toast("Paused via Apple Shortcut");
      } else if (action === "toggle") {
        if (prepCountdownActiveRef.current) {
          stopPlayback();
          toast("Cancelled prep countdown via Apple Shortcut");
        } else if (waitingForTapRef.current) {
          getEngine().advanceManualTap();
        } else if (isPlayingRef.current) {
          stopPlayback();
          toast("Paused via Apple Shortcut");
        } else {
          await startOrResume();
        }
      } else if (action === "repeat") {
        getEngine().repeatCurrentChunk();
      } else if (action === "next") {
        if (waitingForTapRef.current) getEngine().advanceManualTap();
        else getEngine().skipToNextChunk();
      } else if (action === "prev") {
        getEngine().prevSentence();
      } else if (action === "next_q") {
        jumpToAdjacentQuestion(1);
      } else if (action === "prev_q") {
        jumpToAdjacentQuestion(-1);
      } else if (action === "jump") {
        const targetQ = (p.q ?? p.question ?? p.start_question) as string | undefined;
        if (!targetQ) return;
        if (allQuestionsRef.current.length < 2) {
          toast(`Remote Jump Q${targetQ}: load a multi-question note first.`);
          return;
        }
        switchTab("study");
        await jumpToQuestion(String(targetQ), true);
      } else if (action === "load_note") {
        if (typeof p.note_id === "string" && p.note_id) {
          const loaded = await loadNoteById(p.note_id);
          if (loaded) toast(`Loaded "${loaded.title}" via Shortcut`);
        }
      } else if (action === "start") {
        await applyDeepLink({
          note: String(p.note_id || ""),
          sample: String(p.sample || ""),
          mode: String(p.mode || ""),
          start: String(p.start_question || p.start || ""),
          queue: String(p.expression || p.queue || ""),
          jump: String(p.q || ""),
          tab: "study",
          blind: Boolean(p.blind),
          autoplay: true,
        });
      } else if (action === "speed") {
        if (p.value != null && !Number.isNaN(Number(p.value))) {
          const next = Math.max(0.5, Math.min(2.0, Math.round(Number(p.value) * 10) / 10));
          updatePrefs({ writingSpeed: next });
          toast(`Writing speed set to ${next.toFixed(1)}x`);
        } else if (p.delta != null && !Number.isNaN(Number(p.delta))) {
          adjustPauseSpeed(Number(p.delta));
          toast(`Writing speed: ${prefsRef.current.writingSpeed.toFixed(1)}x`);
        }
      } else if (action === "advance_mode") {
        const reqMode = String(p.mode || "").toLowerCase();
        const nextMode =
          reqMode === "auto" || reqMode === "manual"
            ? reqMode
            : prefsRef.current.advanceMode === "auto"
              ? "manual"
              : "auto";
        updatePrefs({ advanceMode: nextMode });
        toast(nextMode === "auto" ? "Mode: Auto-Timed Pauses" : "Mode: Tap-to-Next");
      } else if (action === "blind_mode") {
        const shouldOpen =
          typeof p.open === "boolean" ? p.open : !blindOverlayOpenRef.current;
        if (shouldOpen) {
          switchTab("study");
          openBlindOverlay();
        } else {
          closeBlindOverlay();
        }
      }
    },
    [
      switchTab,
      startOrResume,
      stopPlayback,
      jumpToAdjacentQuestion,
      jumpToQuestion,
      loadNoteById,
      applyDeepLink,
      updatePrefs,
      adjustPauseSpeed,
      openBlindOverlay,
      closeBlindOverlay,
    ],
  );

  const buildRemoteStatePayload = useCallback((): RemoteStatePayload => {
    const qInfo = getCurrentQuestionInfoFromRefs();
    return {
      playing: Boolean(isPlayingRef.current),
      waiting_for_tap: Boolean(waitingForTapRef.current),
      note_id: currentNoteIdRef.current || "",
      note_title: noteTitleRef.current || "",
      current_question_label: qInfo.label || "",
      current_question_num:
        qInfo.entry?.display_label || qInfo.entry?.canonical_number || "",
      total_questions: allQuestionsRef.current.length,
      event_index: currentIndexRef.current,
      total_events: timelineRef.current?.events?.length || 0,
      writing_speed: prefsRef.current.writingSpeed,
      advance_mode: prefsRef.current.advanceMode,
      remaining_sec: Math.round(playerTimingRef.current.remainingSec || 0),
      completed_count: completedQuestionIdsRef.current.size,
      flagged_count: flaggedQuestionIdsRef.current.size,
    };
  }, [getCurrentQuestionInfoFromRefs]);

  const { remoteConnected, pushRemoteState, disconnectRemote } = useRemoteControl({
    enabled: authChecked && (!authEnabled || authenticated),
    isOnline,
    onCommand: (cmd) => void handleRemoteCommand(cmd),
    buildStatePayload: buildRemoteStatePayload,
  });

  useLayoutEffect(() => {
    pushRemoteStateRef.current = pushRemoteState;
  }, [pushRemoteState]);

  // Voices, Health & Credentials
  const refreshVoicesAndHealth = useCallback(async () => {
    const [vData, hData, sList] = await Promise.all([
      apiGetVoices(),
      apiGetHealth(),
      apiGetSamples(),
    ]);
    const catalog = vData.voices || {};
    setVoiceCatalog(catalog);
    setProviderStatus(vData.providers || {});
    setSamples(sList);
    samplesRef.current = sList;

    // Validate stored voices against active provider catalog (defaults: en-IN-NeerjaNeural + ne-NP-HemkalaNeural)
    const p = prefsRef.current;
    const enList = catalog[p.provider]?.en || [];
    const neProv = p.provider === "aws" ? p.nepaliFallback : p.provider;
    const neList = catalog[neProv]?.ne || [];
    let nextEn = p.voiceEn;
    let nextNe = p.voiceNe;
    if (enList.length && !enList.some((v) => v.id === nextEn)) {
      nextEn =
        enList.find((v) => v.id === "en-IN-NeerjaNeural")?.id || enList[0].id;
    }
    if (neList.length && !neList.some((v) => v.id === nextNe)) {
      nextNe =
        neList.find((v) => v.id === "ne-NP-HemkalaNeural")?.id || neList[0].id;
    }
    if (nextEn !== p.voiceEn || nextNe !== p.voiceNe) {
      const updated = { ...p, voiceEn: nextEn, voiceNe: nextNe };
      prefsRef.current = updated;
      setPrefs(updated);
      saveStoredPreferences(updated);
    }

    setPublicUnprotectedWarning(Boolean(hData.public_unprotected_warning));

    if (hData.phone_url) {
      setNetworkConfig((prev) => ({
        ...prev,
        lan_url: hData.lan_url || prev.lan_url,
        public_base_url: hData.public_base_url ?? prev.public_base_url,
        effective_phone_url: hData.phone_url || prev.effective_phone_url,
      }));
    }
  }, []);

  const saveCredentials = useCallback(async (payload: CredentialsPayload): Promise<boolean> => {
    try {
      const data = await apiSaveCredentials(payload);
      setProviderStatus(data.providers || {});
      toast.success("API settings saved locally!");
      return true;
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Failed to save credentials");
      }
      return false;
    }
  }, []);

  const testVoiceSample = useCallback(
    async (
      lang: Language,
      override?: {
        provider?: ProviderName;
        nepaliFallback?: FallbackProviderName;
        voiceEn?: string;
        voiceNe?: string;
        gentleEqEnabled?: boolean;
      },
    ) => {
      const p = prefsRef.current;
      const baseProvider = override?.provider ?? p.provider;
      const baseFallback = override?.nepaliFallback ?? p.nepaliFallback;
      const effProvider = lang === "ne" && baseProvider === "aws" ? baseFallback : baseProvider;
      const voice = lang === "ne" ? (override?.voiceNe ?? p.voiceNe) : (override?.voiceEn ?? p.voiceEn);
      const gentleEq = override?.gentleEqEnabled ?? p.gentleEqEnabled;
      toast(`Testing ${lang === "ne" ? "Nepali" : "English"} voice (${effProvider})...`);
      try {
        const blob = await apiTestVoiceSample({
          provider: effProvider,
          language: lang,
          voice,
          gentle_eq_enabled: gentleEq,
          rate: 0.9,
        });
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        await audio.play();
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Voice test failed");
        }
      }
    },
    [],
  );

  // Offline MP3 Export
  const startMp3Export = useCallback(
    async (override?: {
      text?: string;
      title?: string;
      settings?: DictationSettings;
    }) => {
      const text = (override?.text ?? rawTextRef.current).trim();
      if (!text) {
        toast.error("Select or open a Study Note first to export an offline MP3.");
        switchTab("prepare");
        return;
      }
      if (!override?.settings && questionSelectionRef.current.mode === "custom") {
        const typed = customExprInput.trim();
        if (typed && typed !== lastAppliedCustomInputRef.current) {
          await applyCustomExpression(typed, true);
        }
      }

      const title =
        (override?.title ?? exportTitle).trim() ||
        noteTitleRef.current.trim() ||
        "StudyWhisper_Notes";
      setIsExporting(true);
      setExportJob({
        job_id: "",
        status: "running",
        done: 0,
        total: 100,
        message: "Starting export...",
        filename: "",
        download_url: "",
        size_bytes: 0,
      });

      try {
        const job = await apiStartMp3Export({
          text,
          title,
          bitrate: exportBitrate,
          settings:
            override?.settings ??
            buildDictationSettings(prefsRef.current, questionSelectionRef.current),
        });
        activeExportJobIdRef.current = job.job_id;
        setExportJob(job);

        if (exportPollTimerRef.current !== null) {
          window.clearInterval(exportPollTimerRef.current);
        }
        exportPollTimerRef.current = window.setInterval(async () => {
          if (activeExportJobIdRef.current !== job.job_id) return;
          try {
            const latest = await apiGetExportStatus(job.job_id);
            if (activeExportJobIdRef.current !== job.job_id) return;
            setExportJob(latest);
            if (latest.status === "completed") {
              if (exportPollTimerRef.current !== null) {
                window.clearInterval(exportPollTimerRef.current);
                exportPollTimerRef.current = null;
              }
              activeExportJobIdRef.current = null;
              setIsExporting(false);
              toast.success("Offline MP3 ready!");
              void refreshExportsList();
            } else if (latest.status === "cancelled") {
              if (exportPollTimerRef.current !== null) {
                window.clearInterval(exportPollTimerRef.current);
                exportPollTimerRef.current = null;
              }
              activeExportJobIdRef.current = null;
              setIsExporting(false);
              toast("MP3 export cancelled");
            } else if (latest.status === "failed") {
              if (exportPollTimerRef.current !== null) {
                window.clearInterval(exportPollTimerRef.current);
                exportPollTimerRef.current = null;
              }
              activeExportJobIdRef.current = null;
              setIsExporting(false);
              toast.error(latest.error || "Export failed");
            }
          } catch {
            // transient poll failure; retry next tick
          }
        }, 700);
      } catch (err) {
        activeExportJobIdRef.current = null;
        setIsExporting(false);
        if (!(err instanceof UnauthorizedError)) {
          const msg = err instanceof Error ? err.message : "Export failed to start";
          setExportJob((prev) => (prev ? { ...prev, status: "failed", message: msg, error: msg } : null));
          toast.error(msg);
        }
      }
    },
    [exportTitle, exportBitrate, customExprInput, applyCustomExpression, switchTab, refreshExportsList],
  );

  const cancelMp3Export = useCallback(async () => {
    const jobId = activeExportJobIdRef.current;
    activeExportJobIdRef.current = null;
    if (exportPollTimerRef.current !== null) {
      window.clearInterval(exportPollTimerRef.current);
      exportPollTimerRef.current = null;
    }
    setIsExporting(false);
    setExportJob((prev) =>
      prev && prev.status === "running"
        ? { ...prev, status: "cancelled", message: "Export cancelled" }
        : null,
    );
    if (jobId) {
      try {
        await apiCancelMp3Export(jobId);
      } catch {
        // ignore if job already finished
      }
    }
    toast("MP3 export cancelled");
  }, []);

  const deleteExportedMp3 = useCallback(async (filename: string) => {
    try {
      await apiDeleteExport(filename);
      setExportsList((prev) => prev.filter((item) => item.filename !== filename));
      setExportJob((prev) => (prev && prev.filename === filename ? null : prev));
      toast("Deleted exported MP3");
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Could not delete exported MP3");
      }
    }
  }, []);

  const exportNoteMp3FromHome = useCallback(
    async (noteId: string) => {
      openNoteDownloadDialog(noteId);
    },
    [openNoteDownloadDialog],
  );

  // iOS Hub helpers
  const getEffectiveBaseUrl = useCallback(() => {
    return (networkConfig.effective_phone_url || window.location.origin).replace(/\/+$/, "");
  }, [networkConfig.effective_phone_url]);

  const savePublicBaseUrl = useCallback(
    async (urlValue: string): Promise<boolean> => {
      try {
        await apiUpdateNetworkConfig(urlValue);
        await refreshNetworkConfig();
        refreshQr();
        await refreshIosHub();
        toast.success(
          urlValue.trim()
            ? "Custom server URL saved — QR & Shortcuts updated!"
            : "Reverted to local Wi-Fi LAN URL.",
        );
        return true;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          toast.error(err instanceof Error ? err.message : "Failed to save custom server URL");
        }
        return false;
      }
    },
    [refreshNetworkConfig, refreshQr, refreshIosHub],
  );

  const testRemoteRecipe = useCallback(async (recipe: ShortcutRecipe) => {
    if (!recipe.test_action) return;
    try {
      const data = await apiSendRemoteCommand(recipe.test_action, recipe.test_payload || {});
      toast.success(
        `${data.spoken_confirmation || "Command sent!"} (${data.delivered_to} connected)`,
      );
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        toast.error(err instanceof Error ? err.message : "Remote command failed");
      }
    }
  }, []);

  // Auth & Boot Lifecycle (Phase 9/10: ZERO sample auto-load — lands cleanly on Notes Homepage)
  const bootAuthenticatedApp = useCallback(async () => {
    if (appBootedRef.current) {
      refreshQr();
      await Promise.all([refreshLibraryNotes(), refreshCategories(), refreshIosHub()]);
      return;
    }
    appBootedRef.current = true;
    await Promise.all([
      refreshVoicesAndHealth(),
      refreshNetworkConfig(),
      refreshLibraryNotes(),
      refreshCategories(),
    ]);
    refreshQr();

    const deepLink = parseDeepLinkParams();
    if (deepLink) {
      await applyDeepLink(deepLink);
    }
  }, [
    refreshVoicesAndHealth,
    refreshNetworkConfig,
    refreshLibraryNotes,
    refreshCategories,
    refreshQr,
    refreshIosHub,
    applyDeepLink,
  ]);

  const bootOfflineOnlyApp = useCallback(async () => {
    appBootedRef.current = true;
    const packs = await loadOfflinePacksFromDB();
    setOfflinePacks(packs);
    offlinePacksRef.current = packs;

    const deepLink = parseDeepLinkParams();
    if (deepLink) {
      await applyDeepLink(deepLink);
    }
  }, [applyDeepLink]);

  const handleUnauthorized = useCallback(() => {
    setAuthEnabled(true);
    authEnabledRef.current = true;
    setAuthenticated(false);
    authenticatedRef.current = false;
    setShortcutToken("");
    getEngine().stopPlayback();
    disconnectRemote();
    setPinError("Session locked — enter your PIN to continue.");
    setPinLockOpen(true);
  }, [disconnectRemote]);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  const loginWithPin = useCallback(
    async (pin: string): Promise<boolean> => {
      const trimmed = pin.trim();
      if (!trimmed) {
        setPinError("Please enter your PIN.");
        return false;
      }
      setPinError("");
      try {
        const data = await apiLoginPin(trimmed);
        setAuthenticated(true);
        authenticatedRef.current = true;
        setShortcutToken(data.shortcut_token || "");
        setPinLockOpen(false);
        setPinError("");
        toast.success("Unlocked StudyWhisper!");
        await bootAuthenticatedApp();
        return true;
      } catch (err) {
        setPinError(err instanceof Error ? err.message : "Incorrect PIN. Please try again.");
        return false;
      }
    },
    [bootAuthenticatedApp],
  );

  const lockAndLogout = useCallback(async () => {
    getEngine().stopPlayback();
    disconnectRemote();
    await apiLogout();
    setAuthenticated(false);
    authenticatedRef.current = false;
    setShortcutToken("");
    setPinError("");
    setPinLockOpen(true);
    toast("StudyWhisper locked.");
  }, [disconnectRemote]);

  // App Initialization (Exact Phase 7 Auth + Offline Boot Ordering)
  useEffect(() => {
    let cancelled = false;

    const runInit = async () => {
      // 1. Register root Service Worker (/sw.js)
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
      }

      // 2. Load IndexedDB offline school packs FIRST (0ms, works with 0 signal)
      const packs = await loadOfflinePacksFromDB();
      if (cancelled) return;
      setOfflinePacks(packs);
      offlinePacksRef.current = packs;

      // 3. If offline, boot straight into Offline-Only mode (never block on /api/auth/status)
      if (!navigator.onLine) {
        setAuthChecked(true);
        await bootOfflineOnlyApp();
        return;
      }

      // 4. Online: check GET /api/auth/status BEFORE any protected /api/* calls
      try {
        const authData = await apiGetAuthStatus();
        if (cancelled) return;
        setAuthEnabled(Boolean(authData.auth_enabled));
        authEnabledRef.current = Boolean(authData.auth_enabled);
        setAuthenticated(Boolean(authData.authenticated));
        authenticatedRef.current = Boolean(authData.authenticated);
        setShortcutToken(authData.shortcut_token || "");
        setAuthChecked(true);

        if (authData.auth_enabled && !authData.authenticated) {
          setPinLockOpen(true);
          return;
        }
      } catch {
        if (cancelled) return;
        setAuthChecked(true);
        await bootOfflineOnlyApp();
        return;
      }

      await bootAuthenticatedApp();
    };

    void runInit();
    return () => {
      cancelled = true;
    };
  }, [bootAuthenticatedApp, bootOfflineOnlyApp]);

  // Online/Offline & Visibility Lifecycle Listeners
  useEffect(() => {
    const onOnline = async () => {
      setIsOnline(true);
      toast.success("Back online!");
      if (!authEnabledRef.current || authenticatedRef.current) {
        try {
          if (!samplesRef.current.length) {
            await refreshVoicesAndHealth();
          }
          await Promise.all([refreshNetworkConfig(), refreshLibraryNotes(), refreshCategories()]);
          refreshQr();
        } catch {
          // ignore
        }
      }
    };
    const onOffline = () => {
      setIsOnline(false);
      toast("Offline Mode — studying seamlessly from School Packs");
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (isPlayingRef.current || blindOverlayOpenRef.current) {
          void getEngine().acquireWakeLock();
        }
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshVoicesAndHealth, refreshNetworkConfig, refreshQr]);

  // Global Study Player & Blind Overlay Keyboard Shortcuts
  const anyModalOpen =
    libraryOpen ||
    newNoteDialogOpen ||
    Boolean(noteSettingsTargetId) ||
    Boolean(downloadDialogNoteId) ||
    apiKeysOpen ||
    launchPromptOpen ||
    jumpDialogOpen ||
    pinLockOpen ||
    Boolean(confirmDeleteTarget);

  useKeyboardShortcuts({
    active: activeTab === "study" || blindOverlayOpen,
    anyModalOpen,
    canJumpQuestions: allQuestions.length >= 2,
    onSpace: togglePlayPause,
    onRepeat: () => getEngine().repeatCurrentChunk(),
    onOpenJump: () => setJumpDialogOpen(true),
    onNextChunk: () => getEngine().skipToNextChunk(),
    onPrevSentence: () => getEngine().prevSentence(),
    onSpeedUp: () => adjustPauseSpeed(0.1),
    onSpeedDown: () => adjustPauseSpeed(-0.1),
  });

  const activeMoodPreset = useMemo(
    () => matchActiveMoodPreset(prefs.studyMode, prefs.chunkRepeatCount),
    [prefs.studyMode, prefs.chunkRepeatCount],
  );

  const value: StudyWhisperContextValue = {
    activeTab,
    switchTab,
    settingsSection,
    setSettingsSection,
    openSettingsSection,
    theme,
    resolvedTheme,
    setTheme,
    isOnline,

    authEnabled,
    authenticated,
    authChecked,
    publicUnprotectedWarning,
    shortcutToken,
    pinLockOpen,
    pinError,
    loginWithPin,
    lockAndLogout,

    libraryOpen,
    setLibraryOpen,
    newNoteDialogOpen,
    setNewNoteDialogOpen,
    noteSettingsTargetId,
    openNoteSettings,
    closeNoteSettings,
    downloadDialogNoteId,
    openNoteDownloadDialog,
    closeNoteDownloadDialog,
    apiKeysOpen,
    setApiKeysOpen,
    launchPromptOpen,
    setLaunchPromptOpen,
    jumpDialogOpen,
    setJumpDialogOpen,
    blindOverlayOpen,
    openBlindOverlay,
    closeBlindOverlay,
    confirmDeleteTarget,
    requestConfirmDelete,
    closeConfirmDelete,
    executeConfirmDelete,

    openedNoteId,
    currentNote,
    scriptStatus,
    generatingNoteId,
    isGeneratingScript: generatingNoteId !== null,
    generateProgress,
    cancelNoteGeneration,
    packingNoteId,
    categories,
    addCategory,
    deleteCategory,
    notesViewMode,
    setNotesViewMode,
    updateNoteMeta,
    togglePinNote,
    duplicateNote,
    toggleArchiveNote,
    reorderNotes,
    openNoteWorkspace,
    closeNoteWorkspace,
    createNewNote,
    importSampleAsNote,
    saveNoteSettings,
    generateScriptAndVoiceForNote,
    playNoteFromHome,
    packNoteFromHome,
    exportNoteMp3FromHome,

    noteTitle,
    setNoteTitle,
    rawText,
    setRawText,
    currentNoteId,
    isDirty,
    autoSaveStatus,
    flushUnsavedNote,
    samples,
    loadSample,
    saveCurrentNote,
    timeline,
    isBuildingTimeline,
    buildTimeline,
    startStudyFlow,
    rememberLaunchChoiceForCurrentNote,

    allQuestions,
    activeQuestions,
    questionSelection,
    customExprInput,
    setCustomExprInput,
    setQuestionMode,
    setStartQuestion,
    setWrapAround,
    setCustomContinuation,
    toggleCustomQuestionChip,
    applyCustomExpression,
    previewQuestionExpression,
    selectAllCustomQuestions,
    clearCustomQuestions,
    reverseCustomQuestions,
    launchWithSelection,

    prefs,
    updatePrefs,
    applyMoodPreset,
    activeMoodPreset,
    effectiveAudioQuality,
    voiceCatalog,
    providerStatus,
    saveCredentials,
    testVoiceSample,

    currentIndex,
    playerTiming,
    isPlaying,
    waitingForTap,
    prepCountdownActive,
    prepCountdownRemainingSec,
    prepCountdownTotalSec,
    skipPrepCountdown,
    cancelPrepCountdown,
    isInWritingPause,
    isBetweenQuestionPause,
    skipBetweenQuestionPause,
    eyesFreeHidden,
    toggleEyesFreeHidden: () => setEyesFreeHidden((v) => !v),
    autoplayBlocked,
    dismissAutoplayBanner: () => setAutoplayBlocked(false),
    ringState,
    blindStatusText,
    currentPhrase: phraseDisplay.phrase,
    upcomingPreview: phraseDisplay.upcoming,
    currentContextLabel: phraseDisplay.contextLabel,
    currentQuestionInfo,
    completedQuestionIds,
    flaggedQuestionIds,
    toggleFlagQuestion,
    toggleCompleteQuestion,
    resumeInfo,
    resumeSavedProgress,
    launchFlaggedOrUnfinished,
    unlockMobileAudio,
    startOrResume,
    stopPlayback,
    togglePlayPause,
    advanceManualTap: () => getEngine().advanceManualTap(),
    jumpToIndex,
    repeatCurrentChunk: () => getEngine().repeatCurrentChunk(),
    repeatCurrentChunkSlow,
    isSpellingChunk,
    spellCurrentChunk,
    extendCurrentPause,
    skipToNextChunk: () => getEngine().skipToNextChunk(),
    prevSentence: () => getEngine().prevSentence(),
    jumpToQuestion,
    jumpToAdjacentQuestion,
    adjustPauseSpeed,
    changeLiveRepeatCount,
    toggleAdvanceMode,

    offlinePacks,
    activeOfflinePack,
    activeOfflinePackState,
    packProgress,
    isPackingOffline,
    packCurrentNote,
    packSpecificNote,
    cancelOfflinePack,
    loadOfflinePack,
    removeOfflinePackById,
    refreshOfflinePacks,

    libraryNotes,
    libraryLoading,
    refreshLibraryNotes,
    openLibraryNote,
    deleteLibraryNoteById,

    exportTitle,
    setExportTitle,
    exportBitrate,
    setExportBitrate,
    exportJob,
    isExporting,
    exportsList,
    startMp3Export,
    cancelMp3Export,
    deleteExportedMp3,
    refreshExportsList,

    remoteConnected,
    networkConfig,
    qrCacheBuster,
    refreshQr,
    iosRecipes,
    iosLibraryItems,
    refreshIosHub,
    savePublicBaseUrl,
    testRemoteRecipe,
    applyDeepLink,
    getEffectiveBaseUrl,
  };

  return <StudyWhisperContext.Provider value={value}>{children}</StudyWhisperContext.Provider>;
}

export function useStudyWhisper(): StudyWhisperContextValue {
  const ctx = useContext(StudyWhisperContext);
  if (!ctx) {
    throw new Error("useStudyWhisper must be used inside StudyWhisperProvider");
  }
  return ctx;
}
