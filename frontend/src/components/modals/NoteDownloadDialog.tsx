import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Clock,
  Download,
  FileAudio,
  FileDown,
  FileText,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { LiquidGlassButton } from "@/components/liquid-glass/button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { apiDetectQuestions, apiGetNote } from "@/lib/api";
import { downloadNoteAsMarkdown } from "@/lib/markdown";
import { formatRelativeTime } from "@/lib/noteColors";
import { matchOfflinePackForNote } from "@/lib/offlineStorage";
import { buildDictationSettings, dictationSettingsToPrefs } from "@/lib/preferences";
import {
  estimateQuestionsDurationSec,
  evaluateExpressionLocally,
  formatBytes,
  formatDuration,
  formatQTag,
  formatQueueChain,
  getPreviewSelectedQuestions,
} from "@/lib/questions";
import { cn } from "@/lib/utils";
import type {
  LibraryNote,
  QuestionEntry,
  QuestionSelection,
  ScriptStatus,
} from "@/types/studywhisper";

const BITRATE_OPTIONS = [
  { value: "64k", label: "64k · Ultra-Compact" },
  { value: "96k", label: "96k · Balanced (Recommended)" },
  { value: "128k", label: "128k · Studio" },
] as const;

const DEFAULT_SELECTION: QuestionSelection = {
  mode: "all",
  start_question: null,
  selected_questions: [],
  expression: "",
  include_preamble: true,
};

type DownloadTab = "offline" | "mp3" | "history";
type Mp3ScopeMode = "all" | "current" | "custom";

function NoteDownloadDialogBody({ noteId }: { noteId: string }) {
  const {
    isOnline,
    currentNoteId,
    noteTitle,
    rawText,
    libraryNotes,
    timeline,
    scriptStatus,
    allQuestions,
    activeQuestions,
    questionSelection,
    prefs,
    offlinePacks,
    packProgress,
    isPackingOffline,
    packingNoteId,
    packCurrentNote,
    packNoteFromHome,
    cancelOfflinePack,
    exportBitrate,
    setExportBitrate,
    exportJob,
    isExporting,
    exportsList,
    startMp3Export,
    cancelMp3Export,
    deleteExportedMp3,
    refreshExportsList,
    requestConfirmDelete,
  } = useStudyWhisper();

  const isCurrentNote = noteId === currentNoteId;
  const summaryNote = useMemo(
    () => libraryNotes.find((n) => n.id === noteId) || null,
    [libraryNotes, noteId],
  );

  const [activeTab, setActiveTab] = useState<DownloadTab>("offline");
  const [fetchedNote, setFetchedNote] = useState<LibraryNote | null>(null);
  const [loadingFullNote, setLoadingFullNote] = useState(false);
  const [detectedQuestions, setDetectedQuestions] = useState<QuestionEntry[]>([]);

  const initialPackMatch = useMemo(
    () => matchOfflinePackForNote(offlinePacks, summaryNote ?? { id: noteId }),
    [offlinePacks, summaryNote, noteId],
  );

  const resolvedTitle = isCurrentNote
    ? noteTitle.trim() || summaryNote?.title || "Study Note"
    : fetchedNote?.title || summaryNote?.title || initialPackMatch.pack?.title || "Study Note";

  const [mp3TitleDraft, setMp3TitleDraft] = useState<string | null>(null);
  const mp3Title = mp3TitleDraft ?? resolvedTitle;

  const hasCurrentSubsetQueue = isCurrentNote && questionSelection.mode !== "all";
  const [scopeMode, setScopeMode] = useState<Mp3ScopeMode>(
    hasCurrentSubsetQueue ? "current" : "all",
  );
  const [customExpr, setCustomExpr] = useState("");
  const [cancellingExport, setCancellingExport] = useState(false);
  const [deletingFilename, setDeletingFilename] = useState<string | null>(null);
  const [refreshingHistory, setRefreshingHistory] = useState(false);

  // Fetch full note when opened from slim homepage card (so .md, Q detection & MP3 always have full text)
  useEffect(() => {
    let cancelled = false;
    const needsFullNote =
      isOnline &&
      ((!isCurrentNote && (!summaryNote?.raw_text?.trim() || !summaryNote?.generated_timeline)) ||
        (isCurrentNote && !rawText.trim()));

    if (!needsFullNote) return;

    const load = async () => {
      setLoadingFullNote(true);
      try {
        const full = await apiGetNote(noteId);
        if (!cancelled) setFetchedNote(full);
      } catch {
        // Offline / deleted note fallback uses cached pack or summary cleanly
      } finally {
        if (!cancelled) setLoadingFullNote(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [noteId, isOnline, isCurrentNote, summaryNote?.raw_text, summaryNote?.generated_timeline, rawText]);

  const resolvedText = isCurrentNote
    ? rawText
    : fetchedNote?.raw_text || summaryNote?.raw_text || initialPackMatch.pack?.raw_text || "";

  const packMatch = useMemo(
    () =>
      matchOfflinePackForNote(offlinePacks, {
        id: noteId,
        raw_text: resolvedText,
        text_signature: fetchedNote?.text_signature ?? summaryNote?.text_signature,
      }),
    [offlinePacks, noteId, resolvedText, fetchedNote?.text_signature, summaryNote?.text_signature],
  );
  const effectivePack = packMatch.pack;
  const isPackStale = packMatch.state === "stale";

  const notePrefs = useMemo(() => {
    if (isCurrentNote) return prefs;
    return dictationSettingsToPrefs(
      fetchedNote?.settings ?? summaryNote?.settings ?? effectivePack?.settings,
    );
  }, [isCurrentNote, prefs, fetchedNote?.settings, summaryNote?.settings, effectivePack?.settings]);

  const resolvedTimeline = isCurrentNote
    ? timeline
    : fetchedNote?.generated_timeline ?? effectivePack?.timeline ?? null;

  const knownQuestions = useMemo(() => {
    if (isCurrentNote && allQuestions.length > 0) return allQuestions;
    if (resolvedTimeline?.all_questions?.length) return resolvedTimeline.all_questions;
    return detectedQuestions;
  }, [isCurrentNote, allQuestions, resolvedTimeline, detectedQuestions]);

  // Detect questions on demand if note has text but no generated timeline yet
  useEffect(() => {
    let cancelled = false;
    const trimmed = resolvedText.trim();
    if (!trimmed || !isOnline) return;
    if (isCurrentNote && allQuestions.length > 0) return;
    if (resolvedTimeline?.all_questions?.length) return;

    const run = async () => {
      try {
        const baseSettings = buildDictationSettings(notePrefs, DEFAULT_SELECTION);
        const det = await apiDetectQuestions(trimmed, baseSettings.parse, "", baseSettings);
        if (!cancelled) setDetectedQuestions(det.questions || []);
      } catch {
        // ignore transient detection failure
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [resolvedText, isOnline, isCurrentNote, allQuestions.length, resolvedTimeline, notePrefs]);

  const resolvedStatus: ScriptStatus = isCurrentNote
    ? scriptStatus
    : fetchedNote?.script_status ??
      summaryNote?.script_status ??
      (effectivePack ? "ready" : "not_generated");

  const baseDurationSec =
    resolvedTimeline?.estimated_total_sec ||
    fetchedNote?.estimated_sec ||
    summaryNote?.estimated_sec ||
    0;

  const effectiveScopeMode: Mp3ScopeMode =
    scopeMode === "current" && !hasCurrentSubsetQueue ? "all" : scopeMode;

  const customEval = useMemo(() => {
    if (effectiveScopeMode !== "custom" || knownQuestions.length < 2) return null;
    if (!customExpr.trim()) {
      return {
        matchedQuestions: [] as QuestionEntry[],
        invalidTokens: [] as string[],
      };
    }
    const res = evaluateExpressionLocally(customExpr, knownQuestions);
    const byId = new Map(knownQuestions.map((q) => [q.question_id, q]));
    const matchedQuestions = res.matched_question_ids
      .map((id) => byId.get(id))
      .filter((q): q is QuestionEntry => Boolean(q));
    return { matchedQuestions, invalidTokens: res.invalid_tokens };
  }, [effectiveScopeMode, customExpr, knownQuestions]);

  const scopedQuestions = useMemo(() => {
    if (knownQuestions.length < 2) return knownQuestions;
    if (effectiveScopeMode === "current" && isCurrentNote) {
      const preview = getPreviewSelectedQuestions(knownQuestions, questionSelection);
      return preview.length ? preview : activeQuestions;
    }
    if (effectiveScopeMode === "custom") {
      return customEval?.matchedQuestions ?? [];
    }
    return knownQuestions;
  }, [
    knownQuestions,
    effectiveScopeMode,
    isCurrentNote,
    questionSelection,
    activeQuestions,
    customEval,
  ]);

  const estDurationSec = useMemo(() => {
    if (knownQuestions.length >= 2 && scopedQuestions.length > 0) {
      const subsetSec = estimateQuestionsDurationSec(
        scopedQuestions,
        resolvedTimeline,
        notePrefs.writingSpeed,
      );
      if (subsetSec > 0) return subsetSec;
      if (baseDurationSec > 0) {
        return Math.round((baseDurationSec * scopedQuestions.length) / knownQuestions.length);
      }
    }
    return baseDurationSec;
  }, [knownQuestions.length, scopedQuestions, resolvedTimeline, notePrefs.writingSpeed, baseDurationSec]);

  const bitrateKbps = Number.parseInt(exportBitrate, 10) || 96;
  const estSizeBytes =
    estDurationSec > 0 ? Math.round((estDurationSec * bitrateKbps * 1000) / 8) : 0;

  const chapterMarkerLabel = useMemo(() => {
    if (scopedQuestions.length < 2) return null;
    const first = formatQTag(scopedQuestions[0]);
    const last = formatQTag(scopedQuestions[scopedQuestions.length - 1]);
    return `Includes ${first}–${last} Chapter Markers`;
  }, [scopedQuestions]);

  const hasText = Boolean(resolvedText.trim());
  const isPackingThis = isPackingOffline && (!packingNoteId || packingNoteId === noteId);
  const showPackProgress =
    isPackingThis || (packProgress.active && (!packingNoteId || packingNoteId === noteId));

  const packBitrate =
    effectivePack?.settings?.audio_quality === "standard" ? "96 kbps" : "48 kbps";

  const exportPct =
    typeof exportJob?.percent === "number"
      ? Math.min(100, Math.max(0, Math.round(exportJob.percent)))
      : exportJob && exportJob.total > 0
        ? Math.min(100, Math.round((exportJob.done / exportJob.total) * 100))
        : exportJob?.status === "completed"
          ? 100
          : 0;

  const statusMeta =
    resolvedStatus === "ready"
      ? {
          label: "Ready",
          dotClass: "bg-status-success",
          badgeClass: "border-status-success/30 bg-status-success/10 text-status-success",
        }
      : resolvedStatus === "stale"
        ? {
            label: "Needs Update",
            dotClass: "bg-status-warning",
            badgeClass: "border-status-warning/35 bg-status-warning/10 text-status-warning",
          }
        : {
            label: "Draft",
            dotClass: "bg-muted-foreground/45",
            badgeClass: "border-border bg-muted text-muted-foreground",
          };

  const handlePackOffline = async () => {
    if (isCurrentNote) {
      await packCurrentNote();
    } else {
      await packNoteFromHome(noteId);
    }
  };

  const handleStartMp3Export = async () => {
    let selection: QuestionSelection = { ...DEFAULT_SELECTION };
    if (knownQuestions.length >= 2) {
      if (effectiveScopeMode === "current" && isCurrentNote) {
        selection = { ...questionSelection };
      } else if (effectiveScopeMode === "custom") {
        selection = {
          mode: "custom",
          start_question: null,
          selected_questions: scopedQuestions.map((q) => q.question_id),
          expression: customExpr.trim(),
          include_preamble: true,
        };
      }
    }
    const settingsPayload = buildDictationSettings(notePrefs, selection);
    await startMp3Export({
      text: resolvedText,
      title: mp3Title.trim() || resolvedTitle,
      settings: settingsPayload,
    });
  };

  const handleCancelExport = async () => {
    if (cancellingExport) return;
    setCancellingExport(true);
    try {
      await cancelMp3Export();
    } finally {
      setCancellingExport(false);
    }
  };

  const handleDeleteExport = async (filename: string) => {
    if (deletingFilename) return;
    setDeletingFilename(filename);
    try {
      await deleteExportedMp3(filename);
    } finally {
      setDeletingFilename(null);
    }
  };

  const handleRefreshHistory = async () => {
    if (refreshingHistory) return;
    setRefreshingHistory(true);
    try {
      await refreshExportsList();
    } finally {
      setRefreshingHistory(false);
    }
  };

  return (
    <>
      {/* Pinned Dialog Header */}
      <DialogHeader className="shrink-0 space-y-2 border-b border-border px-5 pt-5 pb-3.5 text-left">
        <div className="flex items-center gap-2 pr-7">
          <Download className="h-4 w-4 shrink-0 text-primary" />
          <DialogTitle className="line-clamp-1 text-base font-semibold tracking-tight text-foreground">
            {resolvedTitle}
          </DialogTitle>
        </div>
        <DialogDescription asChild>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Badge
              variant="outline"
              className={cn(
                "gap-1.5 px-2 py-0.5 text-[11px] font-medium",
                statusMeta.badgeClass,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dotClass)} />
              {statusMeta.label}
              {baseDurationSec > 0 && ` · ${formatDuration(baseDurationSec)}`}
            </Badge>
            {knownQuestions.length >= 2 && (
              <Badge variant="secondary" className="px-2 py-0.5 text-[11px] font-medium tabular-nums">
                {knownQuestions.length} Qs
              </Badge>
            )}
            {effectivePack && (
              <Badge
                variant="outline"
                className={cn(
                  "gap-1 px-2 py-0.5 text-[11px] font-medium",
                  isPackStale
                    ? "border-status-warning/35 bg-status-warning/10 text-status-warning"
                    : "border-status-success/30 bg-status-success/10 text-status-success",
                )}
              >
                {isPackStale ? (
                  <AlertTriangle className="h-3 w-3" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                {isPackStale ? "Pack Outdated" : "Offline Ready"}
              </Badge>
            )}
            {loadingFullNote && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading note...
              </span>
            )}
          </div>
        </DialogDescription>
      </DialogHeader>

      {/* Cupertino 3-Tab Switcher + Scrollable Body */}
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as DownloadTab)}
        className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden"
      >
        <div className="shrink-0 border-b border-border/60 bg-muted/25 px-5 py-2.5">
          <TabsList className="cupertino-tabs-list grid w-full grid-cols-3">
            <TabsTrigger value="offline" className="cupertino-tabs-trigger gap-1.5">
              <HardDriveDownload className="h-3.5 w-3.5" />
              <span>Offline Pack</span>
            </TabsTrigger>
            <TabsTrigger value="mp3" className="cupertino-tabs-trigger gap-1.5">
              <FileAudio className="h-3.5 w-3.5" />
              <span>MP3 File</span>
            </TabsTrigger>
            <TabsTrigger value="history" className="cupertino-tabs-trigger gap-1.5">
              <FileText className="h-3.5 w-3.5" />
              <span>.md &amp; History</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {/* ── TAB 1: Offline Pack (Zero-Signal School Mode) ── */}
          <TabsContent value="offline" className="mt-0 space-y-4">
            <div
              className={cn(
                "space-y-2 rounded-xl border p-4",
                effectivePack
                  ? isPackStale
                    ? "border-status-warning/35 bg-status-warning/10"
                    : "border-status-success/30 bg-status-success/10"
                  : "border-border bg-muted/35",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {effectivePack ? (
                    isPackStale ? (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-status-warning" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-status-success" />
                    )
                  ) : (
                    <HardDriveDownload className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="text-sm font-semibold text-foreground">
                    {effectivePack
                      ? isPackStale
                        ? "Update Recommended — note edited"
                        : "Offline Ready"
                      : "Not Saved Offline"}
                  </span>
                </div>
                {effectivePack && effectivePack.total_bytes > 0 && (
                  <Badge variant="secondary" className="text-[11px] font-medium tabular-nums">
                    {formatBytes(effectivePack.total_bytes)}
                  </Badge>
                )}
              </div>

              {effectivePack ? (
                <p className="text-xs leading-relaxed text-muted-foreground tabular-nums">
                  {effectivePack.clip_count} cached audio clips · {packBitrate}
                  {effectivePack.packed_at
                    ? ` · Saved ${formatRelativeTime(effectivePack.packed_at)}`
                    : ""}
                  . Ready for zero-signal classroom &amp; airplane-mode study.
                </p>
              ) : (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Download every audio clip and question into your device&apos;s offline cache so
                  you can study and jump between questions with zero internet signal.
                </p>
              )}
            </div>

            {showPackProgress && (
              <div className="space-y-2 rounded-xl border border-primary/25 bg-primary/8 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {packProgress.message || "Packing audio clips for offline study..."}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-semibold tabular-nums text-primary">
                      {packProgress.percent}%
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={cancelOfflinePack}
                      className="h-6 gap-1 rounded-lg px-2 text-[11px] text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                    >
                      <X className="h-3 w-3" />
                      <span>Cancel</span>
                    </Button>
                  </div>
                </div>
                <Progress value={packProgress.percent} className="h-2" />
              </div>
            )}

            <div className="space-y-2.5">
              <LiquidGlassButton
                material="tinted"
                size="md"
                iconPosition="start"
                icon={isPackingOffline ? <Loader2 className="animate-spin" /> : <HardDriveDownload />}
                disabled={!isOnline || isPackingOffline || !hasText}
                onClick={() => handlePackOffline()}
                className="h-11 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-xs hover:bg-primary/92"
              >
                {isPackingThis
                  ? `Packing Offline (${packProgress.percent}%)...`
                  : effectivePack
                    ? "Update Offline Study Pack"
                    : "Save for Offline Study"}
              </LiquidGlassButton>

              {effectivePack && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    requestConfirmDelete({
                      kind: "pack",
                      id: effectivePack.id,
                      title: effectivePack.title,
                    })
                  }
                  className="h-9 w-full gap-1.5 rounded-xl border-destructive/25 text-xs font-medium text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Remove Offline Pack</span>
                </Button>
              )}
            </div>
          </TabsContent>

          {/* ── TAB 2: MP3 File (Single Master Offline MP3) ── */}
          <TabsContent value="mp3" className="mt-0 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="dlMp3Title" className="text-xs font-medium text-muted-foreground">
                MP3 Title
              </Label>
              <Input
                id="dlMp3Title"
                value={mp3Title}
                onChange={(e) => setMp3TitleDraft(e.target.value)}
                placeholder="StudyWhisper_Notes"
                className="h-9 rounded-xl text-sm"
              />
            </div>

            {knownQuestions.length >= 2 && (
              <div className="space-y-2">
                <Label className="text-xs font-medium text-muted-foreground">Question Scope</Label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setScopeMode("all")}
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                      effectiveScopeMode === "all"
                        ? "border-primary bg-primary/12 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    All Questions ({knownQuestions.length} Qs)
                  </button>

                  {hasCurrentSubsetQueue && (
                    <button
                      type="button"
                      onClick={() => setScopeMode("current")}
                      className={cn(
                        "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                        effectiveScopeMode === "current"
                          ? "border-primary bg-primary/12 text-primary"
                          : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Current Queue ({activeQuestions.length} Qs)
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setScopeMode("custom")}
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                      effectiveScopeMode === "custom"
                        ? "border-primary bg-primary/12 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Custom Qs
                  </button>
                </div>

                {effectiveScopeMode === "custom" && (
                  <div className="space-y-1.5 pt-0.5">
                    <Input
                      value={customExpr}
                      onChange={(e) => setCustomExpr(e.target.value)}
                      placeholder="e.g. 1, 3, 5-8 or १, ३"
                      aria-label="Custom question numbers for MP3"
                      className="h-9 rounded-xl text-xs"
                    />
                    {customExpr.trim() && customEval && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {customEval.matchedQuestions.length > 0 ? (
                          <span className="font-medium text-foreground">
                            {formatQueueChain(customEval.matchedQuestions, 6)} (
                            {customEval.matchedQuestions.length} Qs
                            {estDurationSec > 0 ? ` · ~${formatDuration(estDurationSec)}` : ""})
                          </span>
                        ) : (
                          <span className="text-destructive">No matching questions found</span>
                        )}
                        {customEval.invalidTokens.length > 0 && (
                          <span className="text-status-warning">
                            Ignored: {customEval.invalidTokens.join(", ")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="dlMp3Bitrate" className="text-xs font-medium text-muted-foreground">
                Audio Quality
              </Label>
              <Select value={exportBitrate} onValueChange={setExportBitrate}>
                <SelectTrigger id="dlMp3Bitrate" className="h-9 w-full rounded-xl text-xs">
                  <SelectValue placeholder="Choose bitrate" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {BITRATE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="rounded-lg text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Live Metadata Pills: Estimated Duration/Size + Chapter Markers */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                data-download-mp3-size
                className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-muted/45 px-2.5 py-1 font-medium tabular-nums text-foreground/85"
              >
                <FileAudio className="h-3 w-3 text-primary" />
                {estSizeBytes > 0
                  ? `Est. ~${formatDuration(estDurationSec)} · ~${formatBytes(estSizeBytes)} (${bitrateKbps} kbps)`
                  : `Ready to master at ${bitrateKbps} kbps`}
              </span>

              {chapterMarkerLabel && (
                <span
                  data-download-mp3-chapters
                  className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1 font-medium text-primary"
                >
                  <Bookmark className="h-3 w-3" />
                  <span>{chapterMarkerLabel}</span>
                </span>
              )}
            </div>

            <LiquidGlassButton
              material="tinted"
              size="md"
              iconPosition="start"
              icon={isExporting ? <Loader2 className="animate-spin" /> : <Download />}
              disabled={
                isExporting ||
                !isOnline ||
                !hasText ||
                (effectiveScopeMode === "custom" && scopedQuestions.length === 0)
              }
              onClick={() => handleStartMp3Export()}
              className="h-11 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-xs hover:bg-primary/92"
            >
              {isExporting ? "Mastering Offline MP3..." : "Generate & Master Offline MP3"}
            </LiquidGlassButton>

            {exportJob && (
              <div className="space-y-2.5 rounded-xl border border-border bg-muted/40 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {exportJob.message ||
                      (exportJob.status === "completed"
                        ? "MP3 Ready!"
                        : exportJob.status === "cancelled"
                          ? "Export cancelled"
                          : "Preparing...")}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    {exportJob.status === "running" &&
                      exportJob.eta_sec != null &&
                      exportJob.eta_sec > 0 && (
                        <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          ~{formatDuration(exportJob.eta_sec)} left
                        </span>
                      )}
                    <span className="font-semibold tabular-nums text-primary">{exportPct}%</span>
                    {exportJob.status === "running" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={cancellingExport}
                        onClick={() => void handleCancelExport()}
                        className="h-6 gap-1 rounded-lg px-2 text-[11px] text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                      >
                        <X className="h-3 w-3" />
                        <span>Cancel</span>
                      </Button>
                    )}
                  </div>
                </div>
                <Progress value={exportPct} className="h-2" />

                {exportJob.status === "completed" && exportJob.download_url && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      asChild
                      size="sm"
                      className="gap-1.5 rounded-xl bg-status-success text-white hover:bg-status-success/90"
                    >
                      <a
                        href={exportJob.download_url}
                        download={exportJob.filename || "studywhisper.mp3"}
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download MP3 to Device
                      </a>
                    </Button>
                    {exportJob.size_bytes > 0 && (
                      <Badge variant="secondary" className="rounded-full text-xs tabular-nums">
                        {formatBytes(exportJob.size_bytes)}
                      </Badge>
                    )}
                  </div>
                )}

                {exportJob.status === "failed" && exportJob.error && (
                  <p className="text-xs text-destructive">{exportJob.error}</p>
                )}
              </div>
            )}
          </TabsContent>

          {/* ── TAB 3: .md & History ── */}
          <TabsContent value="history" className="mt-0 space-y-4">
            {/* Markdown Study File (.md) */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 p-3.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-foreground">
                  Markdown Study File (.md)
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Clean portable Markdown copy compatible with Apple Notes, Obsidian &amp; Notion.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!hasText}
                onClick={() => downloadNoteAsMarkdown(resolvedTitle, resolvedText)}
                className="h-9 shrink-0 gap-1.5 rounded-xl px-3.5 text-xs font-medium"
              >
                <FileDown className="h-3.5 w-3.5 text-primary" />
                <span>Download as .md</span>
              </Button>
            </div>

            <Separator />

            {/* Previously Exported MP3s */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    Previously Exported MP3s
                  </span>
                  <Badge variant="secondary" className="px-2 py-0 text-[10px] tabular-nums">
                    {exportsList.length}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!isOnline || refreshingHistory}
                  onClick={() => void handleRefreshHistory()}
                  aria-label="Refresh exported MP3 history"
                  className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", refreshingHistory && "animate-spin")} />
                </Button>
              </div>

              {exportsList.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
                  No exported MP3 files yet. Switch to MP3 File to master your first offline MP3.
                </div>
              ) : (
                <div className="ios-grouped-list">
                  {exportsList.map((item) => {
                    const isDeleting = deletingFilename === item.filename;
                    return (
                      <div key={item.filename} className="ios-grouped-row gap-3 px-3.5 py-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <FileAudio className="h-4 w-4 shrink-0 text-primary" />
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-foreground">
                              {item.filename}
                            </div>
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              {formatBytes(item.size_bytes)}
                              {item.modified_at
                                ? ` · ${formatRelativeTime(item.modified_at)}`
                                : ""}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            asChild
                            variant="secondary"
                            size="xs"
                            className="h-7 gap-1 rounded-lg px-2.5 text-[11px] font-medium"
                          >
                            <a href={item.download_url} download={item.filename}>
                              <Download className="h-3 w-3" />
                              <span>Download</span>
                            </a>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={isDeleting || !isOnline}
                            onClick={() => void handleDeleteExport(item.filename)}
                            aria-label={`Delete ${item.filename}`}
                            className="h-7 w-7 rounded-lg text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                          >
                            {isDeleting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </TabsContent>
        </div>
      </Tabs>
    </>
  );
}

export function NoteDownloadDialog() {
  const { downloadDialogNoteId, closeNoteDownloadDialog } = useStudyWhisper();

  return (
    <Dialog
      open={Boolean(downloadDialogNoteId)}
      onOpenChange={(open) => {
        if (!open) closeNoteDownloadDialog();
      }}
    >
      <DialogContent
        data-note-download-dialog
        className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-lg"
      >
        {downloadDialogNoteId && (
          <NoteDownloadDialogBody key={downloadDialogNoteId} noteId={downloadDialogNoteId} />
        )}
      </DialogContent>
    </Dialog>
  );
}

export default NoteDownloadDialog;
