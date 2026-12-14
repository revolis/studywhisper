import {
  CheckCircle2,
  Clock,
  HardDriveDownload,
  Languages,
  Loader2,
  RefreshCw,
  ScrollText,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { RichMarkdownEditor } from "@/components/editor/RichMarkdownEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { stripMarkdownForSnippet } from "@/lib/markdown";
import { formatBytes, formatDuration } from "@/lib/questions";
import type { GenerateJobStatus } from "@/types/studywhisper";

function formatGenerateEta(progress: GenerateJobStatus | null): string {
  if (!progress) return "Estimating...";
  if (progress.percent >= 99 || (progress.total > 0 && progress.done >= progress.total)) {
    return "Finishing...";
  }
  if (progress.eta_sec != null && progress.eta_sec > 0) {
    return `~${formatDuration(progress.eta_sec)} left`;
  }
  return "Estimating...";
}

export interface NoteEditorCardProps {
  onOpenScript?: () => void;
  onImportMarkdownFile?: (filename: string, content: string) => void;
  onDownloadMarkdown?: () => void;
  onRequestSave?: () => void;
}

export function NoteEditorCard({
  onOpenScript,
  onImportMarkdownFile,
  onDownloadMarkdown,
  onRequestSave,
}: NoteEditorCardProps) {
  const {
    isOnline,
    currentNoteId,
    rawText,
    setRawText,
    timeline,
    scriptStatus,
    generatingNoteId,
    isGeneratingScript,
    generateProgress,
    generateScriptAndVoiceForNote,
    cancelNoteGeneration,
    allQuestions,
    activeQuestions,
    activeOfflinePack,
    packProgress,
    isPackingOffline,
    packCurrentNote,
    requestConfirmDelete,
  } = useStudyWhisper();

  const detectedLangs = timeline?.document?.languages_detected || [];
  const primaryLang = timeline?.document?.primary_language;
  const languageLabel =
    detectedLangs.length > 1
      ? "EN + नेपाली"
      : primaryLang === "ne"
        ? "नेपाली"
        : primaryLang === "en"
          ? "English"
          : null;

  const citationsRemoved = timeline?.document?.citations_removed ?? 0;
  const showPackProgress =
    isPackingOffline || packProgress.active || Boolean(packProgress.message);

  const packQuestionCount = activeOfflinePack?.timeline?.all_questions?.length ?? 0;
  const packBitrate =
    activeOfflinePack?.settings?.audio_quality === "standard" ? "96 kbps" : "48 kbps";

  const hasGeneratedScript = timeline !== null;
  const totalSteps = timeline?.events?.length ?? 0;
  const plainForCount = stripMarkdownForSnippet(rawText);
  const wordCount = plainForCount ? plainForCount.split(/\s+/).length : 0;

  const isGeneratingCurrent =
    isGeneratingScript && (!generatingNoteId || generatingNoteId === currentNoteId);
  const activeGenProgress =
    isGeneratingCurrent &&
    generateProgress &&
    (!generateProgress.note_id || !currentNoteId || generateProgress.note_id === currentNoteId)
      ? generateProgress
      : null;

  return (
    <div className="space-y-3">
      {/* Spacious Document-First Shadcn TipTap Markdown Editor */}
      <RichMarkdownEditor
        value={rawText}
        onChange={setRawText}
        placeholder="Paste directly from ChatGPT, Gemini, or Claude — or write your English & नेपाली Q&A notes in Markdown..."
        minHeightClass="min-h-[340px]"
        className="shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none"
        onImportMarkdownFile={onImportMarkdownFile}
        onDownloadMarkdown={onDownloadMarkdown}
        onRequestSave={onRequestSave}
      />

      {/* Quiet Bottom Action, Stats & Offline Pack Strip */}
      <div className="apple-card space-y-3 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={hasGeneratedScript && scriptStatus === "ready" ? "secondary" : "default"}
              onClick={() => void generateScriptAndVoiceForNote(currentNoteId || undefined)}
              disabled={isGeneratingScript || !isOnline}
              className="h-9 gap-1.5 rounded-xl px-4 text-xs font-semibold shadow-xs"
              title={
                !isOnline
                  ? "Connect online to generate script and pre-warm voice clips"
                  : "Build dictation script and cache voice audio for this note"
              }
            >
              {isGeneratingScript ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : hasGeneratedScript ? (
                <RefreshCw className="h-3.5 w-3.5" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {isGeneratingCurrent
                  ? activeGenProgress && activeGenProgress.total > 0
                    ? `Generating ${activeGenProgress.percent}%...`
                    : "Generating Script & Voice..."
                  : hasGeneratedScript
                    ? "Re-generate Script & Voice"
                    : "Generate Script & Voice"}
              </span>
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={() => void packCurrentNote()}
              disabled={isPackingOffline || !isOnline}
              className="h-9 gap-1.5 rounded-xl px-3.5 text-xs font-medium"
              title={
                !isOnline
                  ? "Connect once to save audio clips for offline school study"
                  : "Save full note audio into device cache for zero-signal offline study"
              }
            >
              {isPackingOffline ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <HardDriveDownload className="h-3.5 w-3.5" />
              )}
              <span>{isPackingOffline ? "Packing..." : "Pack for School"}</span>
            </Button>

            {hasGeneratedScript && onOpenScript && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onOpenScript}
                className="h-9 gap-1.5 rounded-xl px-3 text-xs font-medium text-primary hover:bg-primary/10 hover:text-primary"
              >
                <ScrollText className="h-3.5 w-3.5" />
                <span>View Script ({totalSteps})</span>
              </Button>
            )}
          </div>

          <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
            {wordCount} {wordCount === 1 ? "word" : "words"}
          </span>
        </div>

        {/* Quiet Stats Badges */}
        {(timeline || allQuestions.length >= 2) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {languageLabel && (
              <Badge
                variant="secondary"
                className="gap-1 px-2.5 py-0.5 text-[11px] font-medium"
              >
                <Languages className="h-3 w-3 text-muted-foreground" />
                {languageLabel}
              </Badge>
            )}
            {timeline && (
              <>
                <Badge
                  variant="secondary"
                  className="px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
                >
                  {timeline.chunk_count} chunks
                </Badge>
                <Badge
                  variant="secondary"
                  className="px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
                >
                  {timeline.sentence_count} sentences
                </Badge>
                <Badge
                  variant="secondary"
                  className="gap-1 px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
                >
                  <Clock className="h-3 w-3 text-muted-foreground" />
                  ~{formatDuration(timeline.estimated_total_sec)}
                </Badge>
              </>
            )}
            {allQuestions.length >= 2 && (
              <Badge
                variant="outline"
                className="border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-primary"
              >
                {activeQuestions.length > 0 && activeQuestions.length !== allQuestions.length
                  ? `${activeQuestions.length}/${allQuestions.length} Qs`
                  : `${allQuestions.length} Qs`}
              </Badge>
            )}
            {citationsRemoved > 0 && (
              <Badge
                variant="secondary"
                className="px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
              >
                {citationsRemoved} {citationsRemoved === 1 ? "citation" : "citations"} cleaned
              </Badge>
            )}
          </div>
        )}

        {/* Live Generation Progress Card with Progress Bar, ETA & Cancel */}
        {isGeneratingCurrent && (
          <div className="space-y-2.5 rounded-xl border border-primary/25 bg-primary/8 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                <span className="truncate font-medium text-foreground">
                  {activeGenProgress?.message || "Preparing script & voice clips..."}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Badge
                  variant="secondary"
                  className="bg-primary/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary"
                >
                  {activeGenProgress?.percent ?? 0}%
                </Badge>
                <Badge
                  variant="outline"
                  className="gap-1 border-border/80 bg-card/85 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                >
                  <Clock className="h-3 w-3" />
                  {formatGenerateEta(activeGenProgress)}
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void cancelNoteGeneration()}
                  aria-label="Cancel script generation"
                  className="h-6 gap-1 rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                >
                  <X className="h-3 w-3" />
                  <span>Cancel</span>
                </Button>
              </div>
            </div>

            <Progress value={activeGenProgress?.percent ?? 0} className="h-2" />

            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                {activeGenProgress && activeGenProgress.total > 0 && (
                  <span className="font-medium text-foreground/85">
                    {activeGenProgress.done} / {activeGenProgress.total} clips
                  </span>
                )}
                {activeGenProgress && activeGenProgress.cached_hits > 0 && (
                  <span>{activeGenProgress.cached_hits} cached</span>
                )}
                {activeGenProgress && activeGenProgress.clips_per_sec > 0 && (
                  <span>{activeGenProgress.clips_per_sec.toFixed(1)} clips/s</span>
                )}
                {activeGenProgress && activeGenProgress.question_count >= 1 && (
                  <span>
                    {activeGenProgress.question_count}{" "}
                    {activeGenProgress.question_count === 1 ? "Q" : "Qs"} detected
                  </span>
                )}
              </div>
              <span className="text-muted-foreground/85">
                100% pre-warmed for smooth, zero-stall playback
              </span>
            </div>
          </div>
        )}

        {/* Live Offline Pack Progress Bar */}
        {showPackProgress && (
          <div className="space-y-2 rounded-xl border border-border/80 bg-muted/45 px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium text-foreground">
                {packProgress.message || "Preparing offline school pack..."}
              </span>
              <span className="shrink-0 font-semibold tabular-nums text-primary">
                {packProgress.percent}%
              </span>
            </div>
            <Progress value={packProgress.percent} className="h-1.5" />
          </div>
        )}

        {/* Active Offline Ready Strip */}
        {activeOfflinePack && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-status-success/25 bg-status-success/10 px-3.5 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <Badge
                variant="outline"
                className="gap-1 border-status-success/35 bg-status-success/15 px-2 py-0.5 text-[11px] font-semibold text-status-success"
              >
                <CheckCircle2 className="h-3 w-3" />
                Offline Ready
              </Badge>
              <span className="truncate text-muted-foreground tabular-nums">
                {packQuestionCount >= 1
                  ? `${packQuestionCount} ${packQuestionCount === 1 ? "Q" : "Qs"} · `
                  : ""}
                {activeOfflinePack.clip_count} clips · {packBitrate}
                {activeOfflinePack.total_bytes > 0
                  ? ` · ${formatBytes(activeOfflinePack.total_bytes)}`
                  : ""}
              </span>
            </div>

            <Button
              variant="ghost"
              size="xs"
              onClick={() =>
                requestConfirmDelete({
                  kind: "pack",
                  id: activeOfflinePack.id,
                  title: activeOfflinePack.title,
                })
              }
              className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-3 w-3" />
              <span>Remove Pack</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
