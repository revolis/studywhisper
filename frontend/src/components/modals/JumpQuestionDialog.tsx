import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Compass, CornerDownLeft, Search, Star } from "lucide-react";
import { toast } from "sonner";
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
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  findQuestionByQuery,
  formatDuration,
  formatQTag,
  normalizeDigits,
} from "@/lib/questions";
import { cn } from "@/lib/utils";
import type { QuestionEntry } from "@/types/studywhisper";

type JumpFilter = "all" | "unfinished" | "flagged";

export function JumpQuestionDialog() {
  const {
    jumpDialogOpen,
    setJumpDialogOpen,
    allQuestions,
    activeQuestions,
    currentQuestionInfo,
    completedQuestionIds,
    flaggedQuestionIds,
    toggleCompleteQuestion,
    toggleFlagQuestion,
    jumpToQuestion,
    unlockMobileAudio,
  } = useStudyWhisper();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<JumpFilter>("all");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!jumpDialogOpen) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(t);
  }, [jumpDialogOpen]);

  const activeIds = useMemo(
    () => new Set(activeQuestions.map((q) => q.question_id)),
    [activeQuestions],
  );

  const currentQId = currentQuestionInfo.qId || currentQuestionInfo.entry?.question_id || "";

  const unfinishedCount = useMemo(
    () => allQuestions.filter((q) => !completedQuestionIds.has(q.question_id)).length,
    [allQuestions, completedQuestionIds],
  );
  const flaggedCount = useMemo(
    () => allQuestions.filter((q) => flaggedQuestionIds.has(q.question_id)).length,
    [allQuestions, flaggedQuestionIds],
  );

  const filteredQuestions = useMemo(() => {
    let base = allQuestions;
    if (filter === "unfinished") {
      base = allQuestions.filter((q) => !completedQuestionIds.has(q.question_id));
    } else if (filter === "flagged") {
      base = allQuestions.filter((q) => flaggedQuestionIds.has(q.question_id));
    }

    const trimmed = query.trim();
    if (!trimmed) return base;
    const norm = normalizeDigits(trimmed).toLowerCase();
    const directMatch = findQuestionByQuery(trimmed, base);

    return base.filter((q) => {
      if (directMatch && q.question_id === directMatch.question_id) return true;
      const tag = formatQTag(q).toLowerCase();
      const canon = normalizeDigits(q.canonical_number || "").toLowerCase();
      const title = (q.title_preview || "").toLowerCase();
      return tag.includes(norm) || canon.includes(norm) || title.includes(norm);
    });
  }, [allQuestions, filter, completedQuestionIds, flaggedQuestionIds, query]);

  const executeJump = (target: QuestionEntry) => {
    unlockMobileAudio();
    setQuery("");
    setFilter("all");
    setJumpDialogOpen(false);
    void jumpToQuestion(target, true);
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setQuery("");
      setFilter("all");
    }
    setJumpDialogOpen(open);
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      if (filteredQuestions.length > 0) {
        executeJump(filteredQuestions[0]);
      }
      return;
    }

    const exact = findQuestionByQuery(trimmed, allQuestions) || filteredQuestions[0];
    if (!exact) {
      toast.error(`Question "${trimmed}" not found in this note`);
      return;
    }
    executeJump(exact);
  };

  const currentTag = currentQuestionInfo.entry
    ? formatQTag(currentQuestionInfo.entry)
    : currentQuestionInfo.label || "";

  return (
    <Dialog open={jumpDialogOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        overlayClassName="z-[120]"
        className="z-[120] flex max-h-[85dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-lg"
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 pt-5 pb-3.5 text-left">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Compass className="h-4 w-4 text-primary" />
            Instant Jump to Question
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            {currentTag
              ? `Currently on ${currentTag}. Tap any question to jump, or toggle ✓ Done / ★ Flag:`
              : "Stop the current question and start any question immediately."}
          </DialogDescription>

          {/* Spotlight Input Row */}
          <form onSubmit={handleSubmit} className="mt-2.5 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                id="jumpQInput"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Type Q# or keyword (e.g. 6, Q13, ६) + Enter"
                autoComplete="off"
                className="h-10 rounded-xl pl-9 text-xs"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              className="h-10 shrink-0 gap-1.5 rounded-xl px-3.5 text-xs font-semibold"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
              Jump
            </Button>
          </form>

          {/* Filter Pills + Compact Legend */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg bg-muted/70 p-0.5">
              {(
                [
                  { id: "all", label: `All (${allQuestions.length})` },
                  { id: "unfinished", label: `Unfinished (${unfinishedCount})` },
                  { id: "flagged", label: `Flagged (${flaggedCount})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-jump-filter={item.id}
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    "cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium tabular-nums transition-colors",
                    filter === item.id
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-status-warning" />
                Current
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-status-success" />
                Done
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-primary" />
                Queue
              </span>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
          {filteredQuestions.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {query.trim()
                ? `No questions match “${query}”.`
                : filter === "flagged"
                  ? "No flagged questions yet — tap ★ on any question below."
                  : "Every question is marked done!"}
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredQuestions.map((q) => {
                const isCurrent = q.question_id === currentQId;
                const isCompleted = completedQuestionIds.has(q.question_id);
                const isFlagged = flaggedQuestionIds.has(q.question_id);
                const isInQueue = activeIds.has(q.question_id);
                const qTag = formatQTag(q);

                return (
                  <div
                    key={q.question_id}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 transition-colors",
                      isCurrent
                        ? "border-status-warning/50 bg-status-warning/10"
                        : isCompleted
                          ? "border-status-success/30 bg-status-success/6 hover:bg-status-success/12"
                          : isInQueue
                            ? "border-border bg-card hover:bg-muted/60"
                            : "border-border/60 bg-muted/25 text-muted-foreground hover:bg-muted/50",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => executeJump(q)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span
                        className={cn(
                          "inline-flex h-7 min-w-10 shrink-0 items-center justify-center rounded-lg px-2 text-xs font-semibold tabular-nums",
                          isCurrent
                            ? "bg-status-warning text-white"
                            : isCompleted
                              ? "bg-status-success/15 text-status-success"
                              : isInQueue
                                ? "bg-primary/12 text-primary"
                                : "bg-muted text-muted-foreground",
                        )}
                      >
                        {qTag}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-foreground">
                          {q.title_preview || `Question ${q.number_label || q.canonical_number}`}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground">
                          {q.estimated_sec > 0 && <span>~{formatDuration(q.estimated_sec)}</span>}
                          {q.marks && <span>· {q.marks}</span>}
                          {isCurrent ? (
                            <Badge className="h-4 rounded-full bg-status-warning px-1.5 text-[9.5px] font-semibold text-white">
                              Current
                            </Badge>
                          ) : !isInQueue ? (
                            <span className="text-[10px] text-muted-foreground/80">· Auto-switch</span>
                          ) : null}
                        </div>
                      </div>
                    </button>

                    {/* Done & Flag Toggles */}
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-jump-toggle-done={q.question_id}
                        aria-pressed={isCompleted}
                        aria-label={isCompleted ? `Mark ${qTag} not done` : `Mark ${qTag} done`}
                        title={isCompleted ? "Marked done (tap to undo)" : "Mark question done"}
                        onClick={() => toggleCompleteQuestion(q.question_id)}
                        className={cn(
                          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isCompleted
                            ? "border-status-success/50 bg-status-success/15 text-status-success hover:bg-status-success/25"
                            : "border-border bg-card/80 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        data-jump-toggle-flag={q.question_id}
                        aria-pressed={isFlagged}
                        aria-label={isFlagged ? `Unflag ${qTag}` : `Flag ${qTag} as hard`}
                        title={isFlagged ? "Flagged for review (tap to unflag)" : "Flag hard question"}
                        onClick={() => toggleFlagQuestion(q.question_id)}
                        className={cn(
                          "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isFlagged
                            ? "border-status-warning/50 bg-status-warning/15 text-status-warning hover:bg-status-warning/25"
                            : "border-border bg-card/80 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <Star className={cn("h-3.5 w-3.5", isFlagged && "fill-status-warning")} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
