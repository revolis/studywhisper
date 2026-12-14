import { useEffect, useMemo, useRef } from "react";
import { Check, ChevronLeft, ChevronRight, Compass, ListOrdered, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { formatQTag, formatQTooltip } from "@/lib/questions";
import { cn } from "@/lib/utils";

export function PlayerQuestionBar() {
  const {
    allQuestions,
    activeQuestions,
    currentQuestionInfo,
    completedQuestionIds,
    flaggedQuestionIds,
    toggleFlagQuestion,
    jumpToQuestion,
    jumpToAdjacentQuestion,
    setJumpDialogOpen,
    setLaunchPromptOpen,
    unlockMobileAudio,
  } = useStudyWhisper();

  const railRef = useRef<HTMLDivElement | null>(null);
  const activePillRef = useRef<HTMLButtonElement | null>(null);

  const activeIdSet = useMemo(
    () => new Set(activeQuestions.map((q) => q.question_id)),
    [activeQuestions],
  );

  // Smoothly center the active question pill inside the horizontal rail without shifting vertical page scroll
  useEffect(() => {
    const rail = railRef.current;
    const pill = activePillRef.current;
    if (!rail || !pill) return;
    const railRect = rail.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const pillLeftInRail = pillRect.left - railRect.left + rail.scrollLeft;
    const maxScroll = Math.max(0, rail.scrollWidth - rail.clientWidth);
    const targetLeft = Math.max(
      0,
      Math.min(maxScroll, pillLeftInRail - rail.clientWidth / 2 + pillRect.width / 2),
    );
    rail.scrollTo({
      left: targetLeft,
      behavior: "smooth",
    });
  }, [currentQuestionInfo.qId]);

  if (allQuestions.length < 2) {
    return null;
  }

  const currentTag = currentQuestionInfo.entry
    ? formatQTag(currentQuestionInfo.entry)
    : currentQuestionInfo.label || formatQTag(activeQuestions[0] || allQuestions[0]);
  const currentQId = currentQuestionInfo.qId || currentQuestionInfo.entry?.question_id || "";
  const isCurrentFlagged = Boolean(currentQId && flaggedQuestionIds.has(currentQId));
  const queuePos = currentQuestionInfo.activeIdx >= 0 ? currentQuestionInfo.activeIdx + 1 : 1;
  const queueTotal = activeQuestions.length;
  const totalCount = allQuestions.length;

  const badgeText =
    queueTotal > 0 && queueTotal < totalCount
      ? `${currentTag} (${queuePos}/${queueTotal} in queue · ${totalCount} total)`
      : `${currentTag} (${queuePos}/${totalCount} in queue)`;

  const isAtEndOfQueue =
    queueTotal === 0 || (currentQuestionInfo.activeIdx >= 0 && currentQuestionInfo.activeIdx >= queueTotal - 1);

  return (
    <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/50 p-3">
      {/* Top Row: Active Question Status Badge + Flag + Prev / Start Order / Jump / Next */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge
            variant="secondary"
            className="max-w-full truncate border border-border/70 bg-card px-2.5 py-1 text-xs font-medium tabular-nums text-foreground"
          >
            {badgeText}
          </Badge>

          {currentQId && (
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              data-flag-current-q
              aria-pressed={isCurrentFlagged}
              aria-label={isCurrentFlagged ? `Unflag ${currentTag}` : `Flag ${currentTag} as hard`}
              title={isCurrentFlagged ? `Flagged for review — tap to unflag` : `Flag ${currentTag} to review later`}
              onClick={() => toggleFlagQuestion(currentQId)}
              className={cn(
                "h-7 w-7 shrink-0 rounded-lg transition-colors",
                isCurrentFlagged
                  ? "border-status-warning/50 bg-status-warning/15 text-status-warning hover:bg-status-warning/25"
                  : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              <Star
                className={cn("h-3.5 w-3.5", isCurrentFlagged && "fill-status-warning text-status-warning")}
              />
            </Button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-7 rounded-lg bg-card px-2 text-xs font-medium"
            disabled={queueTotal === 0}
            onClick={() => {
              unlockMobileAudio();
              jumpToAdjacentQuestion(-1);
            }}
            aria-label="Previous question"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>Prev Q</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-7 rounded-lg bg-card px-2 text-xs font-medium"
            onClick={() => setLaunchPromptOpen(true)}
            aria-label="Open start question and queue options"
            title="Choose starting question, custom queue, or prep countdown"
          >
            <ListOrdered className="h-3.5 w-3.5 text-primary" />
            <span className="hidden sm:inline">Start Order</span>
          </Button>

          <Button
            type="button"
            variant="default"
            size="xs"
            className="h-7 rounded-lg px-2.5 text-xs font-medium"
            onClick={() => setJumpDialogOpen(true)}
            aria-label="Jump to any question"
          >
            <Compass className="h-3.5 w-3.5" />
            <span>Jump to Q#</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-7 rounded-lg bg-card px-2 text-xs font-medium"
            disabled={isAtEndOfQueue}
            onClick={() => {
              unlockMobileAudio();
              jumpToAdjacentQuestion(1);
            }}
            aria-label="Next question"
          >
            <span>Next Q</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Horizontal Quick-Jump Pill Rail */}
      <div
        ref={railRef}
        className="relative no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5"
        role="tablist"
        aria-label="Quick-jump questions"
      >
        {allQuestions.map((q) => {
          const isCurrent = q.question_id === currentQuestionInfo.qId;
          const isCompleted = completedQuestionIds.has(q.question_id);
          const isFlagged = flaggedQuestionIds.has(q.question_id);
          const isQueued = activeIdSet.has(q.question_id);

          return (
            <button
              key={q.question_id}
              ref={isCurrent ? activePillRef : undefined}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              title={formatQTooltip(
                q,
                [
                  isFlagged ? "[Flagged]" : "",
                  isQueued ? "" : "(outside current queue — tap to switch)",
                ]
                  .filter(Boolean)
                  .join(" "),
              )}
              onClick={() => {
                unlockMobileAudio();
                void jumpToQuestion(q, true);
              }}
              className={cn(
                "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs tabular-nums transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isCurrent &&
                  "border-primary bg-primary font-semibold text-primary-foreground shadow-xs",
                !isCurrent &&
                  isFlagged &&
                  isQueued &&
                  "border-status-warning/55 bg-status-warning/10 font-medium text-foreground hover:bg-status-warning/15",
                !isCurrent &&
                  !isFlagged &&
                  isCompleted &&
                  isQueued &&
                  "border-status-success/60 bg-status-success/10 font-medium text-foreground hover:bg-status-success/15",
                !isCurrent &&
                  !isFlagged &&
                  !isCompleted &&
                  isQueued &&
                  "border-border bg-card font-medium text-foreground hover:border-primary/50 hover:bg-accent/60",
                !isCurrent &&
                  !isQueued &&
                  "border-dashed border-border bg-transparent font-normal text-muted-foreground opacity-55 hover:bg-card/70 hover:text-foreground hover:opacity-100",
              )}
            >
              {!isCurrent && isCompleted && (
                <Check className="h-3 w-3 shrink-0 text-status-success" aria-hidden="true" />
              )}
              <span>{formatQTag(q)}</span>
              {isFlagged && (
                <Star
                  className={cn(
                    "h-2.5 w-2.5 shrink-0",
                    isCurrent
                      ? "fill-amber-200 text-amber-200"
                      : "fill-status-warning text-status-warning",
                  )}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
