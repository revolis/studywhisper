import { useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  ChevronDown,
  Clock,
  Feather,
  Headphones,
  Loader2,
  Save,
  SlidersHorizontal,
  Volume2,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { apiEstimateTimeline } from "@/lib/api";
import { PrepCooldownControl } from "./PrepCooldownControl";
import {
  buildDictationSettings,
  dictationSettingsToPrefs,
  matchActiveMoodPreset,
  MOOD_PRESETS,
  repeatCountBadgeText,
  resolveEffectiveAudioQuality,
  speedLabel,
} from "@/lib/preferences";
import { formatDuration } from "@/lib/questions";
import { cn } from "@/lib/utils";
import type {
  AdvanceMode,
  AudioQualityPref,
  CueStyle,
  FallbackProviderName,
  GenerateJobStatus,
  Language,
  LibraryNote,
  MarksMode,
  MoodPresetKey,
  ProviderName,
  PunctuationMode,
  QuestionSelection,
  StoredPreferences,
  StudyMode,
} from "@/types/studywhisper";

const MOOD_CARDS: {
  key: MoodPresetKey;
  title: string;
  subtitle: string;
  icon: typeof Feather;
}[] = [
  { key: "calm", title: "Calm Study", subtitle: "3× repeat · 1.0x", icon: Feather },
  { key: "memorize", title: "Deep Memorize", subtitle: "5× repeat · 0.9x", icon: Brain },
  { key: "fast", title: "Fast Copy", subtitle: "1× direct · 1.3x", icon: Zap },
  { key: "listen", title: "Listen Only", subtitle: "Hands-free", icon: Headphones },
];

const REPEAT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

const PROVIDER_SHORT_LABELS: Record<ProviderName, string> = {
  edge: "Edge Free",
  gemini: "Gemini TTS",
  azure: "Azure Speech",
  aws: "AWS Polly",
};

const DEFAULT_SELECTION: QuestionSelection = {
  mode: "all",
  start_question: null,
  selected_questions: [],
  expression: "",
  include_preamble: true,
};

function formatSheetEta(progress: GenerateJobStatus): string {
  if (progress.percent >= 99 || (progress.total > 0 && progress.done >= progress.total)) {
    return "Finishing...";
  }
  if (progress.eta_sec != null && progress.eta_sec > 0) {
    return `~${formatDuration(progress.eta_sec)} left`;
  }
  return "Estimating...";
}

function NoteSettingsSheetBody({ note }: { note: LibraryNote }) {
  const {
    isOnline,
    voiceCatalog,
    providerStatus,
    currentNoteId,
    rawText,
    questionSelection,
    generatingNoteId,
    generateProgress,
    cancelNoteGeneration,
    saveNoteSettings,
    testVoiceSample,
    openSettingsSection,
    prefs,
    updatePrefs,
  } = useStudyWhisper();

  const [draft, setDraft] = useState<StoredPreferences>(() =>
    dictationSettingsToPrefs(note.settings),
  );
  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const [testingLang, setTestingLang] = useState<Language | null>(null);
  const [savingMode, setSavingMode] = useState<"save" | "generate" | null>(null);
  const [liveEstSec, setLiveEstSec] = useState<number | null>(() =>
    note.estimated_sec && note.estimated_sec > 0 ? note.estimated_sec : null,
  );
  const [isEstimating, setIsEstimating] = useState(false);
  const estReqIdRef = useRef(0);

  const noteSourceText = (note.id === currentNoteId ? rawText : note.raw_text || "").trim();

  // Live debounced duration preview inside Settings whenever repeat count, mode, speed, or chunking changes
  useEffect(() => {
    if (!noteSourceText || !isOnline) return;
    const reqId = ++estReqIdRef.current;
    const settingsPayload = buildDictationSettings(draft, DEFAULT_SELECTION);
    const timer = window.setTimeout(() => {
      setIsEstimating(true);
      void apiEstimateTimeline(noteSourceText, settingsPayload)
        .then((res) => {
          if (estReqIdRef.current === reqId && res.estimated_total_sec > 0) {
            setLiveEstSec(res.estimated_total_sec);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (estReqIdRef.current === reqId) {
            setIsEstimating(false);
          }
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [noteSourceText, isOnline, draft]);

  const patchDraft = (patch: Partial<StoredPreferences>) => {
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      if (patch.chunkRepeatCount != null) {
        const clamped = Math.max(1, Math.min(10, Math.round(patch.chunkRepeatCount) || 3));
        next.chunkRepeatCount = clamped;
        next.softAutoRepeat = clamped > 1;
      }
      if (patch.writingSpeed != null) {
        next.writingSpeed = Math.max(0.5, Math.min(2.0, Math.round(patch.writingSpeed * 10) / 10));
      }
      return next;
    });
  };

  const activeMood = useMemo(
    () => matchActiveMoodPreset(draft.studyMode, draft.chunkRepeatCount),
    [draft.studyMode, draft.chunkRepeatCount],
  );
  const effQuality = useMemo(
    () => resolveEffectiveAudioQuality(draft.audioQualityMode),
    [draft.audioQualityMode],
  );

  const activeProviderEntry = providerStatus[draft.provider];
  const providerReady = draft.provider === "edge" || Boolean(activeProviderEntry?.configured);
  const providerBadgeText = providerReady
    ? PROVIDER_SHORT_LABELS[draft.provider]
    : `${PROVIDER_SHORT_LABELS[draft.provider]} · Key Needed`;

  const enVoices = voiceCatalog[draft.provider]?.en || [];
  const neProvider: ProviderName =
    draft.provider === "aws" ? draft.nepaliFallback : draft.provider;
  const neVoices = voiceCatalog[neProvider]?.ne || [];

  const hasCurrentEnVoice = enVoices.some((v) => v.id === draft.voiceEn);
  const hasCurrentNeVoice = neVoices.some((v) => v.id === draft.voiceNe);

  const handleMoodClick = (key: MoodPresetKey) => {
    const preset = MOOD_PRESETS[key];
    if (!preset) return;
    patchDraft({
      studyMode: preset.studyMode,
      chunkRepeatCount: preset.chunkRepeatCount,
      softAutoRepeat: preset.chunkRepeatCount > 1,
      writingSpeed: preset.writingSpeed,
      punctuationMode: preset.punctuationMode,
    });
  };

  const handleProviderChange = (nextProv: ProviderName) => {
    const nextEnList = voiceCatalog[nextProv]?.en || [];
    const nextNeProv = nextProv === "aws" ? draft.nepaliFallback : nextProv;
    const nextNeList = voiceCatalog[nextNeProv]?.ne || [];

    const nextVoiceEn = nextEnList.some((v) => v.id === draft.voiceEn)
      ? draft.voiceEn
      : nextEnList.find((v) => v.id === "en-IN-NeerjaNeural")?.id ||
        nextEnList[0]?.id ||
        draft.voiceEn;

    const nextVoiceNe = nextNeList.some((v) => v.id === draft.voiceNe)
      ? draft.voiceNe
      : nextNeList.find((v) => v.id === "ne-NP-HemkalaNeural")?.id ||
        nextNeList[0]?.id ||
        draft.voiceNe;

    patchDraft({ provider: nextProv, voiceEn: nextVoiceEn, voiceNe: nextVoiceNe });
  };

  const handleNepaliFallbackChange = (nextFallback: FallbackProviderName) => {
    const nextNeList = voiceCatalog[nextFallback]?.ne || [];
    const nextVoiceNe = nextNeList.some((v) => v.id === draft.voiceNe)
      ? draft.voiceNe
      : nextNeList.find((v) => v.id === "ne-NP-HemkalaNeural")?.id ||
        nextNeList[0]?.id ||
        draft.voiceNe;

    patchDraft({ nepaliFallback: nextFallback, voiceNe: nextVoiceNe });
  };

  const handleTestVoice = async (lang: Language) => {
    setTestingLang(lang);
    try {
      await testVoiceSample(lang, {
        provider: draft.provider,
        nepaliFallback: draft.nepaliFallback,
        voiceEn: draft.voiceEn,
        voiceNe: draft.voiceNe,
        gentleEqEnabled: draft.gentleEqEnabled,
      });
    } finally {
      setTestingLang(null);
    }
  };

  const handleSubmit = async (andGenerate: boolean) => {
    setSavingMode(andGenerate ? "generate" : "save");
    try {
      const sel =
        note.id === currentNoteId
          ? questionSelection
          : note.settings?.question_selection || DEFAULT_SELECTION;
      const settingsPayload = buildDictationSettings(draft, sel);
      await saveNoteSettings(note.id, settingsPayload, andGenerate);
    } finally {
      setSavingMode(null);
    }
  };

  const noteHasText = Boolean(noteSourceText);
  const savedBaselineSec = note.estimated_sec && note.estimated_sec > 0 ? note.estimated_sec : null;
  const estDeltaSec =
    liveEstSec !== null && savedBaselineSec !== null
      ? Math.round(liveEstSec - savedBaselineSec)
      : 0;
  const isGeneratingThis = savingMode === "generate" || generatingNoteId === note.id;
  const activeGenProgress =
    isGeneratingThis &&
    generateProgress &&
    (!generateProgress.note_id || generateProgress.note_id === note.id)
      ? generateProgress
      : null;
  const isBusy = savingMode !== null || generatingNoteId === note.id;

  return (
    <>
      <SheetHeader className="shrink-0 border-b border-border px-5 pt-5 pb-3.5 text-left">
        <div className="flex items-start justify-between gap-2 pr-7">
          <div className="min-w-0 space-y-0.5">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-primary" />
              Note Settings
            </SheetTitle>
            <SheetDescription className="truncate text-xs">
              {note.title}
            </SheetDescription>
          </div>
          <button
            type="button"
            onClick={() => openSettingsSection("providers")}
            className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title="Configure TTS providers, pronunciation & API keys in Settings"
          >
            <Badge
              variant="secondary"
              className="gap-1.5 px-2.5 py-0.5 text-[11px] font-medium hover:bg-accent"
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  providerReady ? "bg-status-success" : "bg-status-warning",
                )}
              />
              {providerBadgeText}
            </Badge>
          </button>
        </div>
      </SheetHeader>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
        <div className="space-y-5 pb-2">
          {/* Quick Mood Presets */}
          <div className="space-y-2">
            <Label className="text-xs font-medium text-muted-foreground">Quick Mood Presets</Label>
            <div className="grid grid-cols-2 gap-2">
              {MOOD_CARDS.map((card) => {
                const Icon = card.icon;
                const isActive = activeMood === card.key;
                return (
                  <button
                    key={card.key}
                    type="button"
                    onClick={() => handleMoodClick(card.key)}
                    aria-pressed={isActive}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-all active:scale-[0.98]",
                      isActive
                        ? "border-primary/50 bg-primary/10 ring-1 ring-primary/25"
                        : "border-border bg-muted/35 hover:bg-muted/70",
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <Icon
                        className={cn(
                          "h-3.5 w-3.5",
                          isActive ? "text-primary" : "text-muted-foreground",
                        )}
                      />
                      {isActive && (
                        <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                      )}
                    </div>
                    <div className="text-xs font-semibold leading-tight text-foreground">
                      {card.title}
                    </div>
                    <div className="text-[11px] leading-tight text-muted-foreground tabular-nums">
                      {card.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <Separator />

          {/* Study Mode, Repeat 1x-10x, Pause Control, Writing Speed */}
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="nsStudyMode" className="text-xs font-medium text-foreground">
                Study Mode
              </Label>
              <Select
                value={draft.studyMode}
                onValueChange={(v) => patchDraft({ studyMode: v as StudyMode })}
              >
                <SelectTrigger
                  id="nsStudyMode"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="understand_and_dictate" className="rounded-lg text-xs">
                    Understand First + Dictate
                  </SelectItem>
                  <SelectItem value="direct_chunk" className="rounded-lg text-xs">
                    Direct Chunk Dictation
                  </SelectItem>
                  <SelectItem value="listen_only" className="rounded-lg text-xs">
                    Listen-Only Revision
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="nsRepeatCount" className="text-xs font-medium text-foreground">
                  Repeat Each Chunk
                </Label>
                <Badge variant="secondary" className="px-2 py-0 text-[10px] font-medium tabular-nums">
                  {repeatCountBadgeText(draft.chunkRepeatCount)}
                </Badge>
              </div>
              <Select
                value={String(draft.chunkRepeatCount)}
                disabled={draft.studyMode === "listen_only"}
                onValueChange={(v) => patchDraft({ chunkRepeatCount: Number(v) })}
              >
                <SelectTrigger
                  id="nsRepeatCount"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {REPEAT_OPTIONS.map((n) => (
                    <SelectItem key={n} value={String(n)} className="rounded-lg text-xs">
                      {n === 1
                        ? "1× — Say once (no repeat)"
                        : n === 3
                          ? "3× — Say + 2 soft repeats (Default)"
                          : `${n}× — Say + ${n - 1} soft ${n - 1 === 1 ? "repeat" : "repeats"}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="nsAdvanceMode" className="text-xs font-medium text-foreground">
                Pause Control
              </Label>
              <Select
                value={draft.advanceMode}
                onValueChange={(v) => patchDraft({ advanceMode: v as AdvanceMode })}
              >
                <SelectTrigger
                  id="nsAdvanceMode"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="auto" className="rounded-lg text-xs">
                    Hands-Free Auto Pauses
                  </SelectItem>
                  <SelectItem value="manual" className="rounded-lg text-xs">
                    Tap / Spacebar to Advance
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-medium text-foreground">Writing Pause Speed</Label>
                <span className="text-[11px] font-medium text-primary tabular-nums">
                  {speedLabel(draft.writingSpeed)}
                </span>
              </div>
              <Slider
                min={0.5}
                max={2.0}
                step={0.1}
                value={[draft.writingSpeed]}
                aria-label="Writing pause speed"
                onValueChange={([v]) => {
                  if (typeof v === "number") patchDraft({ writingSpeed: v });
                }}
                className="py-1"
              />
              <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
                <span>0.5x Slower</span>
                <span>1.0x</span>
                <span>2.0x Faster</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label
                  htmlFor="nsBetweenQuestionPause"
                  className="text-xs font-medium text-foreground"
                >
                  Pause Between Questions
                </Label>
                <span className="text-[10.5px] text-muted-foreground">Works offline</span>
              </div>
              <Select
                value={String(prefs.betweenQuestionPauseSec ?? 0)}
                onValueChange={(v) => updatePrefs({ betweenQuestionPauseSec: Number(v) })}
              >
                <SelectTrigger
                  id="nsBetweenQuestionPause"
                  className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="0" className="rounded-lg text-xs">
                    Off (Immediate)
                  </SelectItem>
                  <SelectItem value="5" className="rounded-lg text-xs">
                    5s (Page turn)
                  </SelectItem>
                  <SelectItem value="10" className="rounded-lg text-xs">
                    10s (Heading &amp; line)
                  </SelectItem>
                  <SelectItem value="-1" className="rounded-lg text-xs">
                    Tap to continue (Manual)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-start justify-between gap-3 rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <Label
                  htmlFor="nsDictateQuestionText"
                  className="cursor-pointer text-xs font-medium text-foreground"
                >
                  Dictate Question Text
                </Label>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Turn OFF if your printed past paper is beside you — announces &ldquo;Question N.
                  Write Answer.&rdquo; and skips reading the question prompt (~15–20% faster)
                </p>
              </div>
              <Switch
                id="nsDictateQuestionText"
                checked={draft.dictateQuestionText !== false}
                onCheckedChange={(checked) => patchDraft({ dictateQuestionText: checked })}
                className="mt-0.5 shrink-0"
              />
            </div>

            <PrepCooldownControl
              idPrefix="noteSettingsPrep"
              enabled={prefs.prepCooldownEnabled}
              durationSec={prefs.prepCooldownSec}
              onEnabledChange={(checked) => updatePrefs({ prepCooldownEnabled: checked })}
              onDurationChange={(sec) => updatePrefs({ prepCooldownSec: sec })}
            />
          </div>

          <Separator />

          {/* Voices Section */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Label className="text-xs font-semibold text-foreground">Voices</Label>
              <span className="text-[11px] text-muted-foreground">
                Default: Neerja EN · Hemkala नेपाली
              </span>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <Label htmlFor="nsVoiceEn" className="text-[11px] text-muted-foreground">
                  English Voice
                </Label>
                <div className="flex items-center gap-2">
                  <Select value={draft.voiceEn} onValueChange={(v) => patchDraft({ voiceEn: v })}>
                    <SelectTrigger
                      id="nsVoiceEn"
                      className="h-9 min-w-0 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue placeholder="Select English voice" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {!hasCurrentEnVoice && draft.voiceEn && (
                        <SelectItem value={draft.voiceEn} className="rounded-lg text-xs">
                          {draft.voiceEn}
                        </SelectItem>
                      )}
                      {enVoices.map((voice) => (
                        <SelectItem key={voice.id} value={voice.id} className="rounded-lg text-xs">
                          {voice.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleTestVoice("en")}
                    disabled={!isOnline || testingLang !== null}
                    className="h-9 shrink-0 gap-1.5 rounded-xl px-3 text-xs font-medium"
                    aria-label="Test English voice"
                  >
                    {testingLang === "en" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>Test</span>
                  </Button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Label htmlFor="nsVoiceNe" className="text-[11px] text-muted-foreground">
                    Nepali Voice (नेपाली)
                  </Label>
                  {draft.provider === "aws" && (
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                      via {PROVIDER_SHORT_LABELS[draft.nepaliFallback]}
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Select value={draft.voiceNe} onValueChange={(v) => patchDraft({ voiceNe: v })}>
                    <SelectTrigger
                      id="nsVoiceNe"
                      className="h-9 min-w-0 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue placeholder="Select Nepali voice" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {!hasCurrentNeVoice && draft.voiceNe && (
                        <SelectItem value={draft.voiceNe} className="rounded-lg text-xs">
                          {draft.voiceNe}
                        </SelectItem>
                      )}
                      {neVoices.map((voice) => (
                        <SelectItem key={voice.id} value={voice.id} className="rounded-lg text-xs">
                          {voice.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleTestVoice("ne")}
                    disabled={!isOnline || testingLang !== null}
                    className="h-9 shrink-0 gap-1.5 rounded-xl px-3 text-xs font-medium"
                    aria-label="Test Nepali voice"
                  >
                    {testingLang === "ne" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>Test</span>
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Collapsible Fine-Tune, Punctuation & Voice Engine */}
          <Collapsible open={fineTuneOpen} onOpenChange={setFineTuneOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/40 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>Fine-Tune, Punctuation &amp; Voice Engine</span>
                <ChevronDown
                  className={cn(
                    "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                    fineTuneOpen && "rotate-180",
                  )}
                />
              </button>
            </CollapsibleTrigger>

            <CollapsibleContent className="space-y-4 pt-4">
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="nsPunct" className="text-xs font-medium text-foreground">
                    Punctuation Cues
                  </Label>
                  <Select
                    value={draft.punctuationMode}
                    onValueChange={(v) => patchDraft({ punctuationMode: v as PunctuationMode })}
                  >
                    <SelectTrigger
                      id="nsPunct"
                      className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="gentle_all" className="rounded-lg text-xs">
                        Gentle All (Comma, Full Stop, Brackets)
                      </SelectItem>
                      <SelectItem value="important" className="rounded-lg text-xs">
                        Important Only (. , ? :)
                      </SelectItem>
                      <SelectItem value="minimal" className="rounded-lg text-xs">
                        Minimal (. ? :)
                      </SelectItem>
                      <SelectItem value="none" className="rounded-lg text-xs">
                        None (Silent Punctuation)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="nsMarks" className="text-xs font-medium text-foreground">
                      Marks Tags
                    </Label>
                    <Select
                      value={draft.marksMode}
                      onValueChange={(v) => patchDraft({ marksMode: v as MarksMode })}
                    >
                      <SelectTrigger
                        id="nsMarks"
                        className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-xl">
                        <SelectItem value="cue" className="rounded-lg text-xs">
                          Announce (Cue)
                        </SelectItem>
                        <SelectItem value="skip" className="rounded-lg text-xs">
                          Skip Marks
                        </SelectItem>
                        <SelectItem value="dictate" className="rounded-lg text-xs">
                          Dictate
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="nsCueStyle" className="text-xs font-medium text-foreground">
                      Guide Detail
                    </Label>
                    <Select
                      value={draft.cueStyle}
                      onValueChange={(v) => patchDraft({ cueStyle: v as CueStyle })}
                    >
                      <SelectTrigger
                        id="nsCueStyle"
                        className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-xl">
                        <SelectItem value="concise" className="rounded-lg text-xs">
                          Concise
                        </SelectItem>
                        <SelectItem value="guided" className="rounded-lg text-xs">
                          Guided
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="nsQuality" className="text-xs font-medium text-foreground">
                      Audio Quality / Data Saver
                    </Label>
                    <Badge
                      variant="secondary"
                      className="px-2 py-0 text-[10px] font-medium tabular-nums"
                    >
                      {effQuality === "low_data" ? "48 kbps" : "96 kbps"}
                    </Badge>
                  </div>
                  <Select
                    value={draft.audioQualityMode}
                    onValueChange={(v) => patchDraft({ audioQualityMode: v as AudioQualityPref })}
                  >
                    <SelectTrigger
                      id="nsQuality"
                      className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="auto" className="rounded-lg text-xs">
                        Auto (Smart Data Saver)
                      </SelectItem>
                      <SelectItem value="low_data" className="rounded-lg text-xs">
                        Low Data (48 kbps · School)
                      </SelectItem>
                      <SelectItem value="standard" className="rounded-lg text-xs">
                        Standard (96 kbps · Hi-Fi)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Chunk Word Size Sliders */}
              <div className="grid grid-cols-2 gap-3.5">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-xs font-medium text-foreground">EN Chunk</Label>
                    <span className="font-medium text-primary tabular-nums">
                      {draft.chunkSizeEn} words
                    </span>
                  </div>
                  <Slider
                    min={3}
                    max={7}
                    step={1}
                    value={[draft.chunkSizeEn]}
                    aria-label="English chunk word size"
                    onValueChange={([v]) => {
                      if (typeof v === "number") patchDraft({ chunkSizeEn: v });
                    }}
                    className="py-1"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-xs font-medium text-foreground">NE Chunk</Label>
                    <span className="font-medium text-primary tabular-nums">
                      {draft.chunkSizeNe} words
                    </span>
                  </div>
                  <Slider
                    min={2}
                    max={6}
                    step={1}
                    value={[draft.chunkSizeNe]}
                    aria-label="Nepali chunk word size"
                    onValueChange={([v]) => {
                      if (typeof v === "number") patchDraft({ chunkSizeNe: v });
                    }}
                    className="py-1"
                  />
                </div>
              </div>

              {/* iOS Grouped Switches */}
              <div className="ios-grouped-list">
                <div className="ios-grouped-row">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="nsChimes" className="text-xs font-medium text-foreground">
                      Soft Wooden Chimes
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Gentle cues for questions, headings, and dictation transitions
                    </p>
                  </div>
                  <Switch
                    id="nsChimes"
                    checked={draft.chimesEnabled}
                    onCheckedChange={(checked) => patchDraft({ chimesEnabled: checked })}
                  />
                </div>

                <div className="ios-grouped-row">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="nsGentleEq" className="text-xs font-medium text-foreground">
                      Gentle Close-to-Ear EQ
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Warm, soft tonal curve engineered for earbud study
                    </p>
                  </div>
                  <Switch
                    id="nsGentleEq"
                    checked={draft.gentleEqEnabled}
                    onCheckedChange={(checked) => patchDraft({ gentleEqEnabled: checked })}
                  />
                </div>

                <div className="ios-grouped-row">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="nsCitations" className="text-xs font-medium text-foreground">
                      Auto-Clean AI Citations
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Remove inline citation tags like [1] and [2]
                    </p>
                  </div>
                  <Switch
                    id="nsCitations"
                    checked={draft.stripCitations}
                    onCheckedChange={(checked) => patchDraft({ stripCitations: checked })}
                  />
                </div>

                <div className="ios-grouped-row">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="nsEmphasis" className="text-xs font-medium text-foreground">
                      Announce Bold / Underlined Terms
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Softly cue key bold or underlined phrases to underline in your notes
                    </p>
                  </div>
                  <Switch
                    id="nsEmphasis"
                    checked={draft.announceEmphasis}
                    onCheckedChange={(checked) => patchDraft({ announceEmphasis: checked })}
                  />
                </div>

                <div className="ios-grouped-row">
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor="nsFailover" className="text-xs font-medium text-foreground">
                      Cloud Backup Auto-Failover
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      Switch automatically to configured cloud voices if Edge stalls
                    </p>
                  </div>
                  <Switch
                    id="nsFailover"
                    checked={draft.autoFailover}
                    onCheckedChange={(checked) => patchDraft({ autoFailover: checked })}
                  />
                </div>
              </div>

              {/* TTS Voice Engine + Conditional AWS Nepali Fallback */}
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="nsProvider" className="text-xs font-medium text-foreground">
                    TTS Voice Engine
                  </Label>
                  <Select
                    value={draft.provider}
                    onValueChange={(v) => handleProviderChange(v as ProviderName)}
                  >
                    <SelectTrigger
                      id="nsProvider"
                      className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="edge" className="rounded-lg text-xs">
                        Edge Neural TTS (Free · Default)
                      </SelectItem>
                      <SelectItem value="gemini" className="rounded-lg text-xs">
                        Google Gemini TTS
                      </SelectItem>
                      <SelectItem value="azure" className="rounded-lg text-xs">
                        Microsoft Azure Speech
                      </SelectItem>
                      <SelectItem value="aws" className="rounded-lg text-xs">
                        Amazon Polly (AWS Credits)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {draft.provider === "aws" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="nsNeFallback" className="text-xs font-medium text-foreground">
                      AWS Nepali Fallback Voice
                    </Label>
                    <Select
                      value={draft.nepaliFallback}
                      onValueChange={(v) =>
                        handleNepaliFallbackChange(v as FallbackProviderName)
                      }
                    >
                      <SelectTrigger
                        id="nsNeFallback"
                        className="h-9 w-full rounded-xl border-border/80 bg-muted/35 text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="rounded-xl">
                        <SelectItem value="edge" className="rounded-lg text-xs">
                          Edge Neural TTS (Free)
                        </SelectItem>
                        <SelectItem value="gemini" className="rounded-lg text-xs">
                          Google Gemini TTS
                        </SelectItem>
                        <SelectItem value="azure" className="rounded-lg text-xs">
                          Microsoft Azure Speech
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </div>

      {/* Sticky Footer: Live Duration Preview + Live Progress Bar (when generating) + Save Settings / Save & Generate */}
      <div className="shrink-0 space-y-2.5 border-t border-border bg-card px-5 py-3.5">
        {noteHasText && !isGeneratingThis && (liveEstSec !== null || isEstimating) && (
          <div
            data-settings-live-duration
            className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/45 px-3 py-2 text-xs tabular-nums"
          >
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Clock className="h-3.5 w-3.5 shrink-0 text-primary/80" aria-hidden="true" />
              <span>Estimated Script &amp; Voice time</span>
            </span>
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              {isEstimating && liveEstSec === null ? (
                <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
              ) : (
                <>
                  <span>{formatDuration(liveEstSec)}</span>
                  {Math.abs(estDeltaSec) >= 2 && (
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-0.5 text-[10.5px] font-medium",
                        estDeltaSec < 0
                          ? "bg-status-success/12 text-status-success"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {estDeltaSec < 0
                        ? `−${formatDuration(Math.abs(estDeltaSec))}`
                        : `+${formatDuration(estDeltaSec)}`}
                    </span>
                  )}
                </>
              )}
            </span>
          </div>
        )}

        {isGeneratingThis && activeGenProgress && (
          <div className="space-y-1.5 rounded-xl border border-primary/25 bg-primary/8 px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-semibold text-primary">
                  Generating {activeGenProgress.percent}%
                </span>
                {activeGenProgress.total > 0 && (
                  <span className="text-muted-foreground">
                    {activeGenProgress.done}/{activeGenProgress.total} clips
                  </span>
                )}
                <span className="text-muted-foreground">
                  ({formatSheetEta(activeGenProgress)})
                </span>
              </div>
              <button
                type="button"
                onClick={() => void cancelNoteGeneration()}
                aria-label="Cancel script generation"
                title="Cancel generation"
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <Progress value={activeGenProgress.percent} className="h-1.5" />
          </div>
        )}

        <div className="flex items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            disabled={isBusy || !isOnline}
            onClick={() => void handleSubmit(false)}
            className="h-10 flex-1 gap-1.5 rounded-xl text-xs font-medium"
          >
            {savingMode === "save" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Settings
          </Button>

          <Button
            type="button"
            disabled={isBusy || !isOnline || !noteHasText}
            onClick={() => void handleSubmit(true)}
            className="h-10 flex-1 gap-1.5 rounded-xl text-xs font-semibold tabular-nums"
            title={
              noteHasText
                ? "Save settings and generate dictation script & pre-warm voice clips"
                : "Add Q&A text to this note first to generate script & voice"
            }
          >
            {isGeneratingThis ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wand2 className="h-3.5 w-3.5" />
            )}
            {isGeneratingThis
              ? activeGenProgress && activeGenProgress.total > 0
                ? `Generating ${activeGenProgress.percent}%`
                : "Generating..."
              : "Save & Generate"}
          </Button>
        </div>
      </div>
    </>
  );
}

export function NoteSettingsSheet() {
  const { noteSettingsTargetId, closeNoteSettings, libraryNotes } = useStudyWhisper();

  const targetNote = useMemo(() => {
    if (!noteSettingsTargetId) return null;
    return libraryNotes.find((n) => n.id === noteSettingsTargetId) || null;
  }, [noteSettingsTargetId, libraryNotes]);

  return (
    <Sheet
      open={Boolean(targetNote)}
      onOpenChange={(open) => {
        if (!open) closeNoteSettings();
      }}
    >
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        {targetNote && <NoteSettingsSheetBody key={targetNote.id} note={targetNote} />}
      </SheetContent>
    </Sheet>
  );
}
