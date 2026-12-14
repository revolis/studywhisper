import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Headphones,
  Loader2,
  Palette,
  Pin,
  PinOff,
  RefreshCw,
  Save,
  ScrollText,
  SlidersHorizontal,
} from "lucide-react";
import { LiquidGlassButton } from "@/components/liquid-glass/button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { downloadNoteAsMarkdown } from "@/lib/markdown";
import { getNoteColorStyle, NOTE_COLOR_LIST } from "@/lib/noteColors";
import { buildDictationSettings, formatNoteSettingsSummary } from "@/lib/preferences";
import { formatDuration } from "@/lib/questions";
import { cn } from "@/lib/utils";
import { NoteEditorCard } from "./NoteEditorCard";
import { QuestionNavigatorCard } from "./QuestionNavigatorCard";
import { ScriptPreviewCard } from "./ScriptPreviewCard";

function cleanTitleFromFilename(filename: string): string {
  return filename
    .replace(/\.(?:md|markdown|txt)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function NoteWorkspaceView() {
  const {
    isOnline,
    currentNoteId,
    currentNote,
    noteTitle,
    setNoteTitle,
    rawText,
    setRawText,
    isDirty,
    autoSaveStatus,
    saveCurrentNote,
    closeNoteWorkspace,
    openNoteSettings,
    openNoteDownloadDialog,
    categories,
    updateNoteMeta,
    togglePinNote,
    prefs,
    questionSelection,
    timeline,
    playerTiming,
    scriptStatus,
    generatingNoteId,
    isGeneratingScript,
    generateProgress,
    generateScriptAndVoiceForNote,
    startStudyFlow,
    unlockMobileAudio,
    allQuestions,
    activeQuestions,
    activeOfflinePack,
    activeOfflinePackState,
    isPackingOffline,
  } = useStudyWhisper();

  const [isSaving, setIsSaving] = useState(false);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [scriptDrawerOpen, setScriptDrawerOpen] = useState(false);

  const settingsSummary = useMemo(() => {
    const liveSettings = buildDictationSettings(prefs, questionSelection);
    return formatNoteSettingsSummary(liveSettings, currentNote?.language);
  }, [prefs, questionSelection, currentNote?.language]);

  const isPackStale = activeOfflinePackState === "stale";
  const isPinned = Boolean(currentNote?.pinned);
  const currentCategory =
    currentNote?.category || (currentNote?.language === "ne" ? "Nepali" : "General");
  const currentColorSpec = getNoteColorStyle(currentNote?.color);
  const totalSteps = timeline?.events?.length ?? 0;
  const workspaceDurationSec =
    playerTiming.totalSec > 0
      ? playerTiming.totalSec
      : scriptStatus !== "not_generated"
        ? currentNote?.estimated_sec || 0
        : 0;
  const isGeneratingCurrent =
    isGeneratingScript && (!generatingNoteId || generatingNoteId === currentNoteId);
  const activeGenProgress =
    isGeneratingCurrent &&
    generateProgress &&
    (!generateProgress.note_id || !currentNoteId || generateProgress.note_id === currentNoteId)
      ? generateProgress
      : null;

  const handleSave = useCallback(async () => {
    if (isSaving || !isOnline) return;
    setIsSaving(true);
    try {
      await saveCurrentNote();
    } finally {
      setIsSaving(false);
    }
  }, [isSaving, isOnline, saveCurrentNote]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  const effectiveSaveState =
    isSaving || autoSaveStatus === "saving"
      ? "saving"
      : isDirty || autoSaveStatus === "dirty"
        ? "dirty"
        : autoSaveStatus === "saved"
          ? "saved"
          : "idle";

  const handlePlayWorkspace = async () => {
    unlockMobileAudio();
    if (!rawText.trim()) {
      await startStudyFlow();
      return;
    }
    if (isOnline && (scriptStatus !== "ready" || !timeline)) {
      const generated = await generateScriptAndVoiceForNote(currentNoteId || undefined);
      if (!generated) return;
    }
    await startStudyFlow();
  };

  const handleImportMarkdownIntoNote = (filename: string, content: string) => {
    setRawText(content);
    if (!noteTitle.trim() || noteTitle.trim() === "Untitled Study Note") {
      const derived = cleanTitleFromFilename(filename);
      if (derived) setNoteTitle(derived);
    }
  };

  const statusPill =
    scriptStatus === "ready"
      ? {
          label: "Ready",
          dotClass: "bg-status-success",
          badgeClass: "border-status-success/30 bg-status-success/10 text-status-success",
        }
      : scriptStatus === "stale"
        ? {
            label: "Needs Re-generate",
            dotClass: "bg-status-warning",
            badgeClass: "border-status-warning/35 bg-status-warning/10 text-status-warning",
          }
        : {
            label: "Not Generated",
            dotClass: "bg-muted-foreground/45",
            badgeClass: "border-border bg-muted text-muted-foreground",
          };

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      {/* Compact Top Document Bar */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={closeNoteWorkspace}
            className="h-9 shrink-0 gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Notes</span>
          </Button>

          <Input
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            placeholder="Note name, e.g. English Q&A 2026"
            aria-label="Note title"
            className="h-9 min-w-[180px] flex-1 rounded-xl border-border/80 bg-card text-sm font-semibold tracking-tight shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
          />

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleSave()}
              disabled={effectiveSaveState === "saving" || !isOnline}
              data-autosave-status={effectiveSaveState}
              className={cn(
                "relative h-9 gap-1.5 rounded-xl px-3 text-xs font-medium transition-colors",
                effectiveSaveState === "dirty" &&
                  "border border-status-warning/40 bg-status-warning/10 text-foreground hover:bg-status-warning/15",
                effectiveSaveState === "saved" &&
                  "text-status-success hover:text-status-success",
              )}
              aria-label={
                effectiveSaveState === "saving"
                  ? "Saving note"
                  : effectiveSaveState === "dirty"
                    ? "Unsaved changes — save note"
                    : effectiveSaveState === "saved"
                      ? "All changes saved"
                      : "Save note"
              }
              title={
                !isOnline
                  ? "Reconnect online to save note changes"
                  : effectiveSaveState === "saving"
                    ? "Auto-saving changes..."
                    : effectiveSaveState === "dirty"
                      ? "Unsaved changes · Click or press Ctrl+S / Cmd+S to save now"
                      : effectiveSaveState === "saved"
                        ? "All changes saved"
                        : "Save note (Ctrl+S / Cmd+S)"
              }
            >
              {effectiveSaveState === "saving" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : effectiveSaveState === "saved" ? (
                <Check className="h-3.5 w-3.5 text-status-success" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {effectiveSaveState === "dirty" && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                  aria-hidden="true"
                />
              )}
              <span className="hidden sm:inline">
                {effectiveSaveState === "saving"
                  ? "Saving..."
                  : effectiveSaveState === "dirty"
                    ? "Unsaved"
                    : effectiveSaveState === "saved"
                      ? "Saved"
                      : "Save"}
              </span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (currentNoteId) openNoteSettings(currentNoteId);
              }}
              disabled={!currentNoteId || !isOnline}
              className="h-9 gap-1.5 rounded-xl px-3 text-xs font-medium"
              aria-label="Open Note Settings"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Settings</span>
            </Button>

            {/* Toggleable Right-Side Script Preview Sheet Trigger */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setScriptDrawerOpen(true)}
              className={cn(
                "h-9 gap-1.5 rounded-xl px-3 text-xs font-medium",
                totalSteps > 0 && "border-primary/30 text-foreground",
              )}
              aria-label={totalSteps > 0 ? `Open Script Preview (${totalSteps} steps)` : "Open Script Preview"}
            >
              <ScrollText className={cn("h-3.5 w-3.5", totalSteps > 0 && "text-primary")} />
              <span>Script</span>
              {totalSteps > 0 && (
                <span className="rounded-md bg-primary/12 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-primary">
                  {totalSteps}
                </span>
              )}
            </Button>

            {/* 1-Tap Unified Download & Export Dialog Trigger */}
            <Button
              variant="outline"
              size="sm"
              data-workspace-download-btn
              disabled={!currentNoteId}
              onClick={() => {
                if (currentNoteId) openNoteDownloadDialog(currentNoteId);
              }}
              className="h-9 gap-1.5 rounded-xl px-3 text-xs font-medium"
              aria-label="Download and export note"
              title={
                isPackStale
                  ? "Offline pack needs update · Open Download & Export"
                  : activeOfflinePack
                    ? "Offline Ready · Open Download & Export"
                    : "Download & Export (Offline Pack, MP3, .md)"
              }
            >
              {isPackingOffline ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : activeOfflinePack ? (
                <span className="relative inline-flex items-center">
                  <Download className="h-3.5 w-3.5" />
                  {isPackStale ? (
                    <span
                      data-workspace-offline-stale
                      className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-status-warning ring-1 ring-card"
                      aria-label="Offline pack needs update"
                    />
                  ) : (
                    <CheckCircle2 className="absolute -bottom-1 -right-1 h-2.5 w-2.5 rounded-full bg-card text-status-success" />
                  )}
                </span>
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">Download</span>
            </Button>

            <LiquidGlassButton
              material="tinted"
              size="sm"
              iconPosition="start"
              icon={isGeneratingScript ? <Loader2 className="animate-spin" /> : <Headphones />}
              onClick={() => handlePlayWorkspace()}
              disabled={isGeneratingScript}
              className="h-9 rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/92"
            >
              {isGeneratingCurrent
                ? activeGenProgress && activeGenProgress.total > 0
                  ? `${activeGenProgress.percent}%`
                  : "Generating..."
                : "Play"}
            </LiquidGlassButton>
          </div>
        </div>

        {/* Subtle Quiet Metadata Strip */}
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-xs transition-colors",
            currentColorSpec.cardClass,
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={cn(
                "gap-1.5 px-2 py-0.5 text-[11px] font-medium",
                statusPill.badgeClass,
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", statusPill.dotClass)} />
              {statusPill.label}
            </Badge>
            {workspaceDurationSec > 0 && (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/60 bg-background/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-foreground/85 dark:bg-background/40"
                title={
                  playerTiming.isSubsetQueue
                    ? `Selected ${activeQuestions.length} of ${allQuestions.length} questions`
                    : "Total Script & Voice time"
                }
              >
                <Clock className="h-3 w-3 shrink-0 text-primary/80" aria-hidden="true" />
                <span>
                  {playerTiming.isSubsetQueue
                    ? `${activeQuestions.length}/${allQuestions.length} Qs · ${formatDuration(workspaceDurationSec)}`
                    : formatDuration(workspaceDurationSec)}
                </span>
              </span>
            )}
            <span className="truncate text-[11px] text-muted-foreground tabular-nums">
              {settingsSummary.workspaceSummaryLine}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {currentNoteId && (
              <Select
                value={currentCategory}
                disabled={!isOnline}
                onValueChange={(cat) => void updateNoteMeta(currentNoteId, { category: cat })}
              >
                <SelectTrigger
                  aria-label="Note category"
                  size="sm"
                  className="h-7 w-auto min-w-[98px] rounded-lg border-border/70 bg-background/75 px-2 text-xs dark:bg-background/40"
                >
                  <SelectValue placeholder="Category" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {!categories.includes(currentCategory) && (
                    <SelectItem value={currentCategory} className="rounded-lg text-xs">
                      {currentCategory}
                    </SelectItem>
                  )}
                  {categories.map((cat) => (
                    <SelectItem key={cat} value={cat} className="rounded-lg text-xs">
                      {cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {currentNoteId && (
              <DropdownMenu open={colorMenuOpen} onOpenChange={setColorMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={!isOnline}
                    aria-label="Change note color"
                    className="h-7 gap-1.5 rounded-lg border-border/70 bg-background/75 px-2 text-xs font-medium dark:bg-background/40"
                  >
                    <span
                      className={cn(
                        "h-3 w-3 rounded-full",
                        currentColorSpec.id === "default" && "border border-border",
                      )}
                      style={{ backgroundColor: currentColorSpec.dotHex }}
                    />
                    <Palette className="h-3 w-3 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto rounded-xl p-2.5">
                  <DropdownMenuLabel className="px-0.5 pt-0 pb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Note Color
                  </DropdownMenuLabel>
                  <div
                    role="radiogroup"
                    aria-label="Choose note pastel color"
                    className="grid grid-cols-6 gap-2"
                  >
                    {NOTE_COLOR_LIST.map((spec) => {
                      const active = currentColorSpec.id === spec.id;
                      return (
                        <button
                          key={spec.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          aria-label={spec.label}
                          title={spec.label}
                          onClick={() => {
                            setColorMenuOpen(false);
                            void updateNoteMeta(currentNoteId, { color: spec.id });
                          }}
                          style={{ backgroundColor: spec.dotHex }}
                          className={cn(
                            "h-6 w-6 rounded-full transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                            spec.id === "default" && "border border-border/80",
                            active &&
                              "scale-105 ring-2 ring-foreground ring-offset-2 ring-offset-popover",
                          )}
                        />
                      );
                    })}
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {currentNoteId && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!isOnline}
                onClick={() => void togglePinNote(currentNoteId)}
                aria-label={isPinned ? "Unpin note" : "Pin note"}
                aria-pressed={isPinned}
                className={cn(
                  "h-7 gap-1 rounded-lg border-border/70 bg-background/75 px-2 text-xs font-medium dark:bg-background/40",
                  isPinned && "border-foreground/30 text-foreground",
                )}
              >
                {isPinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                <span>{isPinned ? "Pinned" : "Pin"}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Conditional Stale Notice Strip */}
        {scriptStatus === "stale" && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-status-warning/35 bg-status-warning/10 px-3.5 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              <AlertTriangle className="h-4 w-4 shrink-0 text-status-warning" />
              <span>Text or note settings changed since last generation.</span>
            </div>
            <Button
              variant="secondary"
              size="xs"
              disabled={isGeneratingScript || !isOnline}
              onClick={() => void generateScriptAndVoiceForNote(currentNoteId || undefined)}
              className="h-7 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            >
              {isGeneratingScript ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              <span>Re-generate Script &amp; Voice</span>
            </Button>
          </div>
        )}
      </div>

      {/* Document-First Rich Markdown Canvas + Clean Study Bar */}
      <NoteEditorCard
        onOpenScript={() => setScriptDrawerOpen(true)}
        onImportMarkdownFile={handleImportMarkdownIntoNote}
        onDownloadMarkdown={() => downloadNoteAsMarkdown(noteTitle, rawText)}
        onRequestSave={() => void handleSave()}
      />

      {/* Multi-Question Queue Navigator beneath the document when 2+ questions detected */}
      {allQuestions.length >= 2 && <QuestionNavigatorCard />}

      {/* Toggleable Right-Side Script Preview Sheet Drawer */}
      <Sheet open={scriptDrawerOpen} onOpenChange={setScriptDrawerOpen}>
        <SheetContent
          side="right"
          className="flex h-dvh w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        >
          <SheetHeader className="shrink-0 border-b border-border px-5 py-4 pr-12 text-left">
            <div className="flex items-center gap-2">
              <ScrollText className="h-4 w-4 shrink-0 text-primary" />
              <SheetTitle className="text-[15px] font-semibold tracking-tight text-foreground">
                Script Preview
              </SheetTitle>
              <Badge
                variant="secondary"
                className="px-2 py-0.5 text-[11px] font-medium tabular-nums"
              >
                {totalSteps} {totalSteps === 1 ? "step" : "steps"}
              </Badge>
              {playerTiming.totalSec > 0 && (
                <Badge
                  variant="outline"
                  className="gap-1 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                >
                  <Clock className="h-3 w-3 shrink-0 text-primary/80" aria-hidden="true" />
                  {formatDuration(playerTiming.totalSec)}
                </Badge>
              )}
            </div>
            <SheetDescription className="text-xs text-muted-foreground">
              Tap any step to jump straight into Eyes-Free Study Player.
            </SheetDescription>
          </SheetHeader>

          <ScriptPreviewCard inSheet onStepSelected={() => setScriptDrawerOpen(false)} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
