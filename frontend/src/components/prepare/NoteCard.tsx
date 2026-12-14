import type React from "react";
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  GripVertical,
  Loader2,
  MoreHorizontal,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { stripMarkdownForSnippet } from "@/lib/markdown";
import { formatRelativeTime, getNoteColorStyle } from "@/lib/noteColors";
import { matchOfflinePackForNote } from "@/lib/offlineStorage";
import { formatNoteSettingsSummary } from "@/lib/preferences";
import { formatDuration } from "@/lib/questions";
import { cn } from "@/lib/utils";
import type {
  GenerateJobStatus,
  LibraryNote,
  NotesViewMode,
  OfflinePackRecord,
  ScriptStatus,
} from "@/types/studywhisper";

function formatCardEta(progress: GenerateJobStatus): string {
  if (progress.percent >= 99 || (progress.total > 0 && progress.done >= progress.total)) {
    return "Finishing...";
  }
  if (progress.eta_sec != null && progress.eta_sec > 0) {
    return `~${formatDuration(progress.eta_sec)} left`;
  }
  return "Estimating...";
}

export interface NoteCardProps {
  note: LibraryNote;
  offlinePack: OfflinePackRecord | null;
  viewMode: NotesViewMode;
  isOfflineOnly?: boolean;
  canReorder?: boolean;
  isDragging?: boolean;
  dropIndicator?: "before" | "after" | null;
  onDragHandlePointerDown?: (e: React.PointerEvent<HTMLButtonElement>, noteId: string) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}

function getSnippet(rawText: string): string {
  return stripMarkdownForSnippet(rawText || "");
}

export function NoteCard({
  note,
  offlinePack,
  viewMode,
  isOfflineOnly = false,
  canReorder = false,
  isDragging = false,
  dropIndicator = null,
  onDragHandlePointerDown,
  onMoveUp,
  onMoveDown,
}: NoteCardProps) {
  const {
    isOnline,
    offlinePacks,
    generatingNoteId,
    generateProgress,
    cancelNoteGeneration,
    packingNoteId,
    openNoteWorkspace,
    playNoteFromHome,
    generateScriptAndVoiceForNote,
    openNoteSettings,
    openNoteDownloadDialog,
    togglePinNote,
    duplicateNote,
    toggleArchiveNote,
    requestConfirmDelete,
  } = useStudyWhisper();

  const packMatch = matchOfflinePackForNote(offlinePacks, note);
  const effectivePack = packMatch.pack ?? offlinePack;
  const isPackStale = packMatch.pack ? packMatch.state === "stale" : false;

  const status: ScriptStatus =
    note.script_status || (effectivePack ? "ready" : "not_generated");
  const isPinned = Boolean(note.pinned);
  const isArchived = Boolean(note.archived);
  const isGeneratingThis = generatingNoteId === note.id;
  const cardProgress =
    isGeneratingThis &&
    generateProgress &&
    (!generateProgress.note_id || generateProgress.note_id === note.id)
      ? generateProgress
      : null;
  const isPackingThis = packingNoteId === note.id;

  const colorSpec = getNoteColorStyle(note.color);
  const settingsSummary = formatNoteSettingsSummary(note.settings, note.language);
  const snippet = (note.snippet || "").trim() || getSnippet(note.raw_text);
  const hasNoteText = Boolean(snippet || note.has_text);
  const categoryLabel = note.category || (note.language === "ne" ? "Nepali" : "General");
  const relTime = formatRelativeTime(note.updated_at || note.created_at || effectivePack?.packed_at);
  const questionCount = note.question_count ?? 0;
  const estimatedSec = note.estimated_sec || effectivePack?.timeline?.estimated_total_sec || 0;
  const completedCount = note.completed_question_ids?.length ?? 0;
  const flaggedCount = note.flagged_question_ids?.length ?? 0;
  const lastEventIndex = note.last_event_index ?? 0;
  const totalEvents = note.total_events || effectivePack?.timeline?.events?.length || 0;
  const displayedCompleted =
    questionCount > 0 ? Math.min(completedCount, questionCount) : completedCount;
  const allQuestionsDone = questionCount >= 2 && displayedCompleted >= questionCount;
  const resumePct =
    lastEventIndex > 0 && totalEvents > 0
      ? Math.max(1, Math.min(99, Math.round((lastEventIndex / totalEvents) * 100)))
      : 0;

  const studyProgressPill =
    completedCount > 0 && questionCount >= 2 ? (
      <span
        data-note-progress
        className={cn(
          "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.2 text-[10.5px] font-medium tabular-nums",
          allQuestionsDone
            ? "border-status-success/35 bg-status-success/12 text-status-success"
            : "border-primary/25 bg-primary/10 text-primary",
        )}
        title={
          allQuestionsDone
            ? `All ${questionCount} questions completed`
            : `${displayedCompleted} of ${questionCount} questions completed`
        }
      >
        ✓ {displayedCompleted}/{questionCount} Qs
      </span>
    ) : resumePct > 0 ? (
      <span
        data-note-progress
        className="inline-flex shrink-0 items-center rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.2 text-[10.5px] font-medium tabular-nums text-primary"
        title={`Resume at ${resumePct}% (step ${lastEventIndex + 1} of ${totalEvents})`}
      >
        {resumePct}% · Resume
      </span>
    ) : null;

  const flaggedPill =
    flaggedCount > 0 ? (
      <span
        data-note-flagged
        className="inline-flex shrink-0 items-center rounded-md border border-status-warning/35 bg-status-warning/12 px-1.5 py-0.2 text-[10.5px] font-medium tabular-nums text-status-warning"
        title={`${flaggedCount} flagged hard ${flaggedCount === 1 ? "question" : "questions"}`}
      >
        ★ {flaggedCount}
      </span>
    ) : null;

  const statusMeta =
    status === "ready"
      ? { dot: "bg-status-success", label: "Ready", textClass: "text-status-success" }
      : status === "stale"
        ? { dot: "bg-status-warning", label: "Needs Update", textClass: "text-status-warning" }
        : { dot: "bg-muted-foreground/45", label: "Draft", textClass: "text-muted-foreground" };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!canReorder) return;
    if (e.key === "ArrowUp" && onMoveUp) {
      e.preventDefault();
      onMoveUp();
    } else if (e.key === "ArrowDown" && onMoveDown) {
      e.preventDefault();
      onMoveDown();
    }
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isOfflineOnly && offlinePack) {
      requestConfirmDelete({
        kind: "pack",
        id: offlinePack.id,
        title: offlinePack.title,
      });
    } else {
      requestConfirmDelete({
        kind: "note",
        id: note.id,
        title: note.title || "Untitled Study Note",
      });
    }
  };

  const actionControls = (
    <div onClick={(e) => e.stopPropagation()} className="flex items-center">
      {/* Mobile (< md): Spacious 36px Play + single clean ⋯ More menu */}
      <div className="flex items-center gap-1.5 md:hidden">
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            void playNoteFromHome(note.id);
          }}
          disabled={isGeneratingThis || (!isOnline && !effectivePack)}
          className="h-9 gap-1.5 rounded-xl bg-primary/14 px-3.5 text-xs font-semibold text-primary hover:bg-primary/20 hover:text-primary dark:bg-primary/20 dark:hover:bg-primary/28"
        >
          {isGeneratingThis ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
          <span>
            {isGeneratingThis
              ? cardProgress && cardProgress.total > 0
                ? `${cardProgress.percent}%`
                : "Building..."
              : "Play"}
          </span>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              data-note-more-mobile
              onClick={(e) => e.stopPropagation()}
              aria-label="More note actions"
              className="h-9 w-9 shrink-0 rounded-xl border-border/60 bg-background/70 text-muted-foreground hover:text-foreground dark:bg-background/40"
            >
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64 rounded-xl p-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline || isGeneratingThis || !hasNoteText}
              onClick={(e) => {
                e.stopPropagation();
                void generateScriptAndVoiceForNote(note.id);
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
            >
              {status === "stale" ? (
                <RefreshCw className="h-4 w-4 shrink-0 text-status-warning" />
              ) : (
                <Wand2 className="h-4 w-4 shrink-0 text-primary" />
              )}
              <span>
                {status === "stale"
                  ? "Re-generate Script & Voice"
                  : status === "ready"
                    ? "Rebuild Script & Voice"
                    : "Build Script & Voice"}
              </span>
            </DropdownMenuItem>

            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline}
              onClick={(e) => {
                e.stopPropagation();
                openNoteSettings(note.id);
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
            >
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span>Note Settings</span>
            </DropdownMenuItem>

            <DropdownMenuItem
              onClick={(e) => {
                e.stopPropagation();
                openNoteDownloadDialog(note.id);
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
            >
              <Download
                className={cn(
                  "h-4 w-4 shrink-0",
                  isPackStale
                    ? "text-status-warning"
                    : effectivePack
                      ? "text-status-success"
                      : "text-primary",
                )}
              />
              <span>Download / Export (Offline, MP3, .md)</span>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            {!isArchived && (
              <DropdownMenuItem
                disabled={isOfflineOnly || !isOnline}
                onClick={(e) => {
                  e.stopPropagation();
                  void togglePinNote(note.id);
                }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
              >
                {isPinned ? (
                  <PinOff className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <Pin className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <span>{isPinned ? "Unpin Note" : "Pin to Top"}</span>
              </DropdownMenuItem>
            )}

            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline}
              onClick={(e) => {
                e.stopPropagation();
                void duplicateNote(note.id);
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
            >
              <Copy className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span>Duplicate Note</span>
            </DropdownMenuItem>

            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline}
              onClick={(e) => {
                e.stopPropagation();
                void toggleArchiveNote(note.id);
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs"
            >
              {isArchived ? (
                <ArchiveRestore className="h-4 w-4 shrink-0 text-primary" />
              ) : (
                <Archive className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
              <span>{isArchived ? "Restore from Archive" : "Archive Note"}</span>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            {effectivePack && !isOfflineOnly && (
              <DropdownMenuItem
                onClick={(e) => {
                  e.stopPropagation();
                  requestConfirmDelete({
                    kind: "pack",
                    id: effectivePack.id,
                    title: effectivePack.title,
                  });
                }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-destructive focus:text-destructive"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                <span>Remove Offline Pack</span>
              </DropdownMenuItem>
            )}

            <DropdownMenuItem
              disabled={!isOfflineOnly && !isOnline}
              onClick={handleDelete}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-destructive focus:text-destructive"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>{isOfflineOnly ? "Remove Offline Pack" : "Delete Note"}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Desktop (md+): Inline Play/Build/Settings/Download/Pin + safe ⋯ Lifecycle Menu */}
      <div className="hidden items-center gap-0.5 rounded-xl border border-border/50 bg-background/60 p-0.5 backdrop-blur-xs dark:bg-background/35 md:flex">
        {/* Play */}
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            void playNoteFromHome(note.id);
          }}
          disabled={isGeneratingThis || (!isOnline && !effectivePack)}
          className="h-7 gap-1 rounded-lg bg-primary/12 px-2.5 text-xs font-semibold text-primary hover:bg-primary/20 hover:text-primary dark:bg-primary/18 dark:hover:bg-primary/28"
        >
          {isGeneratingThis ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3 w-3 fill-current" />
          )}
          <span>
            {isGeneratingThis
              ? cardProgress && cardProgress.total > 0
                ? `${cardProgress.percent}%`
                : "Building..."
              : "Play"}
          </span>
        </Button>

        {/* Build / Re-generate Script directly from homepage */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={(e) => {
                e.stopPropagation();
                void generateScriptAndVoiceForNote(note.id);
              }}
              disabled={isOfflineOnly || !isOnline || isGeneratingThis || !hasNoteText}
              aria-label={
                status === "stale"
                  ? "Re-generate script and voice"
                  : status === "ready"
                    ? "Rebuild script and voice"
                    : "Build script and voice"
              }
              className={cn(
                "h-7 w-7 rounded-lg",
                status === "ready"
                  ? "text-status-success hover:bg-status-success/12 hover:text-status-success"
                  : status === "stale"
                    ? "text-status-warning hover:bg-status-warning/12 hover:text-status-warning"
                    : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isGeneratingThis ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : status === "ready" ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : status === "stale" ? (
                <RefreshCw className="h-3.5 w-3.5" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {!hasNoteText
              ? "Add note text first"
              : status === "ready"
                ? "Script Ready · Rebuild Script & Voice"
                : status === "stale"
                  ? "Re-generate Script & Voice"
                  : "Build Script & Voice"}
          </TooltipContent>
        </Tooltip>

        {/* Settings */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={(e) => {
                e.stopPropagation();
                openNoteSettings(note.id);
              }}
              disabled={isOfflineOnly || !isOnline}
              aria-label="Note settings"
              className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Note Settings</TooltipContent>
        </Tooltip>

        {/* 1-Tap Download & Export Dialog Trigger */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              data-note-download-btn
              onClick={(e) => {
                e.stopPropagation();
                openNoteDownloadDialog(note.id);
              }}
              aria-label="Download or export note"
              className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground"
            >
              {isPackingThis ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : effectivePack ? (
                <span className="relative inline-flex items-center justify-center">
                  <Download className="h-3.5 w-3.5" />
                  {isPackStale ? (
                    <span
                      className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-status-warning ring-1 ring-card"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2 className="absolute -bottom-1 -right-1 h-2.5 w-2.5 rounded-full bg-card text-status-success" />
                  )}
                </span>
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {isPackStale
              ? "Offline Pack Outdated · Download & Export"
              : effectivePack
                ? "Offline Ready · Download & Export"
                : "Download / Export (Offline, MP3, .md)"}
          </TooltipContent>
        </Tooltip>

        {/* Pin / Unpin (hidden when archived) */}
        {!isArchived && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  void togglePinNote(note.id);
                }}
                disabled={isOfflineOnly || !isOnline}
                aria-label={isPinned ? "Unpin note" : "Pin note"}
                className={cn(
                  "h-7 w-7 rounded-lg",
                  isPinned
                    ? "text-foreground hover:bg-accent/70"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{isPinned ? "Unpin note" : "Pin to top"}</TooltipContent>
          </Tooltip>
        )}

        {/* Lifecycle Overflow Menu: Duplicate / Archive / Delete (keeps Delete safely away from Pin) */}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  data-note-more-desktop
                  onClick={(e) => e.stopPropagation()}
                  aria-label="More note actions"
                  className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>More (Duplicate, Archive, Delete)</TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="end"
            className="w-52 rounded-xl p-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline}
              onClick={(e) => {
                e.stopPropagation();
                void duplicateNote(note.id);
              }}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs"
            >
              <Copy className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span>Duplicate Note</span>
            </DropdownMenuItem>

            <DropdownMenuItem
              disabled={isOfflineOnly || !isOnline}
              onClick={(e) => {
                e.stopPropagation();
                void toggleArchiveNote(note.id);
              }}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs"
            >
              {isArchived ? (
                <ArchiveRestore className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <Archive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              )}
              <span>{isArchived ? "Restore from Archive" : "Archive Note"}</span>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              disabled={!isOfflineOnly && !isOnline}
              onClick={handleDelete}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-destructive focus:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>{isOfflineOnly ? "Remove Offline Pack" : "Delete Note"}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  const dragHandle = (
    <button
      type="button"
      data-drag-handle
      tabIndex={canReorder ? 0 : -1}
      disabled={!canReorder}
      onPointerDown={(e) => {
        if (canReorder && onDragHandlePointerDown) {
          onDragHandlePointerDown(e, note.id);
        }
      }}
      onKeyDown={handleGripKeyDown}
      onClick={(e) => e.stopPropagation()}
      aria-label={canReorder ? "Drag to reorder note" : "Clear filters to reorder notes"}
      title={canReorder ? "Drag to reorder (or Arrow Up/Down)" : "Clear filters to reorder"}
      className={cn(
        "mt-0.5 inline-flex h-6 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/45 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        canReorder
          ? "touch-none cursor-grab hover:text-muted-foreground active:cursor-grabbing"
          : "cursor-default opacity-35",
      )}
    >
      <GripVertical className="h-4 w-4" />
    </button>
  );

  const dropIndicatorBar = dropIndicator ? (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-3 h-0.5 rounded-full bg-primary shadow-[0_0_6px_rgba(0,122,255,0.5)]",
        dropIndicator === "before" ? "-top-[5px]" : "-bottom-[5px]",
      )}
    />
  ) : null;

  const inlineProgressStrip = cardProgress ? (
    <div
      onClick={(e) => e.stopPropagation()}
      className="space-y-1.5 rounded-lg border border-primary/25 bg-background/75 px-2.5 py-2 dark:bg-background/45"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold text-primary">{cardProgress.percent}%</span>
          {cardProgress.total > 0 && (
            <span className="text-muted-foreground">
              {cardProgress.done}/{cardProgress.total} clips
            </span>
          )}
          <span className="text-muted-foreground">{formatCardEta(cardProgress)}</span>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void cancelNoteGeneration();
          }}
          aria-label="Cancel script generation"
          title="Cancel generation"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <Progress value={cardProgress.percent} className="h-1.5" />
    </div>
  ) : null;

  /* ── GRID MODE ─────────────────────────────────────────────────────── */
  if (viewMode === "grid") {
    return (
      <article
        data-note-drop-id={note.id}
        data-note-section={isPinned ? "pinned" : "notes"}
        className={cn(
          "relative flex flex-col justify-between rounded-xl border p-3.5 transition-all duration-150",
          colorSpec.cardClass,
          isDragging && "scale-[0.98] opacity-50 ring-2 ring-primary/50",
          dropIndicator && "ring-2 ring-primary/60",
        )}
      >
        {dropIndicatorBar}

        <div className="flex items-start gap-1.5">
          {dragHandle}

          <button
            type="button"
            onClick={() => void openNoteWorkspace(note.id)}
            className="block min-w-0 flex-1 cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex items-center gap-1.5">
              {isPinned && (
                <Pin className="h-3.5 w-3.5 shrink-0 text-foreground/65" aria-hidden="true" />
              )}
              <h2 className="line-clamp-1 min-w-0 flex-1 text-[14.5px] font-semibold leading-snug tracking-tight text-foreground">
                {note.title || "Untitled Study Note"}
              </h2>
            </div>

            <p
              className={cn(
                "mt-1.5 min-h-[2.25rem] line-clamp-2 text-xs leading-relaxed",
                snippet ? "text-muted-foreground" : "italic text-muted-foreground/70",
              )}
            >
              {snippet ||
                (hasNoteText
                  ? "Click to open and study this note."
                  : "No study text yet — click to open and paste Q&A notes.")}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground/85">{categoryLabel}</span>
              <span className="rounded bg-background/60 px-1.5 py-0.5 text-[10px] font-medium text-foreground/80 dark:bg-background/35">
                {note.language === "ne" ? "नेपाली" : "EN"}
              </span>
              <span className="tabular-nums">{settingsSummary.compactCardLine}</span>
              {questionCount >= 2 && completedCount === 0 && (
                <span className="tabular-nums">{questionCount} Qs</span>
              )}
              {studyProgressPill}
              {flaggedPill}
              {status !== "not_generated" && estimatedSec > 0 && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.25 text-[10.5px] font-medium tabular-nums",
                    status === "ready"
                      ? "border-border/55 bg-background/65 text-foreground/80 dark:bg-background/35"
                      : "border-border/45 bg-background/45 text-muted-foreground",
                  )}
                  title={
                    status === "ready"
                      ? `Total Script & Voice time: ${formatDuration(estimatedSec)}`
                      : `Estimated time with updated settings: ~${formatDuration(estimatedSec)}`
                  }
                >
                  <Clock className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
                  <span>{status === "ready" ? formatDuration(estimatedSec) : `~${formatDuration(estimatedSec)}`}</span>
                </span>
              )}
              <span
                className={cn("inline-flex items-center gap-1 font-medium", statusMeta.textClass)}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dot)} />
                {statusMeta.label}
              </span>
              {isArchived && (
                <span
                  data-note-archived
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/75 px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground"
                >
                  <Archive className="h-2.5 w-2.5" />
                  Archived
                </span>
              )}
              {effectivePack &&
                (isPackStale ? (
                  <span
                    data-offline-stale
                    className="inline-flex items-center gap-0.5 font-medium text-status-warning"
                    title="Note edited since packing — tap Download to update Offline Pack"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    Update Offline
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 font-medium text-status-success">
                    <CheckCircle2 className="h-3 w-3" />
                    Offline
                  </span>
                ))}
              {relTime && <span className="ml-auto tabular-nums">{relTime}</span>}
            </div>
          </button>
        </div>

        {inlineProgressStrip && <div className="mt-2.5">{inlineProgressStrip}</div>}

        <div className="mt-3 flex items-center justify-end border-t border-border/50 pt-2.5">
          {actionControls}
        </div>
      </article>
    );
  }

  /* ── LIST MODE (Default — Matching Reference Image 1 Pastel Horizontal Rows) ── */
  return (
    <article
      data-note-drop-id={note.id}
      data-note-section={isPinned ? "pinned" : "notes"}
      className={cn(
        "relative flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 transition-all duration-150",
        colorSpec.cardClass,
        isDragging && "scale-[0.99] opacity-50 ring-2 ring-primary/50",
        dropIndicator && "ring-2 ring-primary/60",
      )}
    >
      {dropIndicatorBar}

      <div className="flex flex-col justify-between gap-2.5 lg:flex-row lg:items-center">
        {/* Left: 6-dot Drag Handle + Clickable Pastel Note Body */}
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {dragHandle}

          <button
            type="button"
            onClick={() => void openNoteWorkspace(note.id)}
            className="block min-w-0 flex-1 cursor-pointer rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {isPinned && (
                <Pin className="h-3.5 w-3.5 shrink-0 text-foreground/65" aria-hidden="true" />
              )}
              <h2 className="max-w-full truncate text-[14.5px] font-semibold leading-snug tracking-tight text-foreground">
                {note.title || "Untitled Study Note"}
              </h2>
              <span className="shrink-0 rounded-md border border-border/50 bg-background/60 px-1.5 py-0.2 text-[10px] font-medium text-foreground/80 dark:bg-background/35">
                {note.language === "ne" ? "नेपाली" : "EN"}
              </span>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 text-[11px] font-medium",
                  statusMeta.textClass,
                )}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dot)} />
                {statusMeta.label}
              </span>
              {status !== "not_generated" && estimatedSec > 0 && (
                <span
                  data-note-duration
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.2 text-[10.5px] font-medium tabular-nums",
                    status === "ready"
                      ? "border-border/55 bg-background/65 text-foreground/80 dark:bg-background/35"
                      : "border-border/45 bg-background/45 text-muted-foreground",
                  )}
                  title={
                    status === "ready"
                      ? `Total generated Script & Voice time: ${formatDuration(estimatedSec)}`
                      : `Estimated Script & Voice time with updated settings: ~${formatDuration(estimatedSec)}`
                  }
                >
                  <Clock className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
                  <span>{status === "ready" ? formatDuration(estimatedSec) : `~${formatDuration(estimatedSec)}`}</span>
                </span>
              )}
              {studyProgressPill}
              {flaggedPill}
              {isArchived && (
                <span
                  data-note-archived
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 bg-muted/75 px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground"
                >
                  <Archive className="h-2.5 w-2.5" />
                  Archived
                </span>
              )}
              {effectivePack &&
                (isPackStale ? (
                  <span
                    data-offline-stale
                    className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-status-warning"
                    title="Note edited since packing — tap Download to update Offline Pack"
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    Update Offline
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-status-success">
                    <CheckCircle2 className="h-3 w-3" />
                    Offline
                  </span>
                ))}
            </div>

            <p
              className={cn(
                "mt-0.5 truncate text-xs leading-relaxed",
                snippet ? "text-muted-foreground" : "italic text-muted-foreground/70",
              )}
            >
              {snippet ||
                (hasNoteText
                  ? "Open note to view and edit Q&A notes."
                  : "No study text yet — open note to paste Q&A notes.")}
            </p>
          </button>
        </div>

        {/* Right: Category + Relative Timestamp + Compact StudyWhisper Actions */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:pl-7 lg:flex-nowrap lg:justify-end lg:gap-3 lg:pl-0">
          <div className="flex items-center gap-2 text-xs whitespace-nowrap">
            <span className="font-medium text-foreground/85">{categoryLabel}</span>
            <span className="text-[11px] text-muted-foreground/85 tabular-nums">
              {settingsSummary.repeatShort}
            </span>
            {relTime && (
              <span className="text-[11px] text-muted-foreground tabular-nums">{relTime}</span>
            )}
          </div>

          {actionControls}
        </div>
      </div>

      {inlineProgressStrip}
    </article>
  );
}
