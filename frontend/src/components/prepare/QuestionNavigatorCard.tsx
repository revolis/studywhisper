import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  CheckSquare,
  Clock,
  Eraser,
  ListOrdered,
  Play,
  Repeat2,
  Search,
  Star,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  estimateQuestionsDurationSec,
  findQuestionByQuery,
  formatDuration,
  formatQOptionLabel,
  formatQTag,
  formatQTooltip,
  formatQueueChain,
  getCustomBaseSelectedQuestions,
  getPreviewSelectedQuestions,
} from "@/lib/questions";
import { cn } from "@/lib/utils";
import type { DetectQuestionsResponse, QuestionSelectionMode } from "@/types/studywhisper";

export function QuestionNavigatorCard() {
  const {
    allQuestions,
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
    completedQuestionIds,
    flaggedQuestionIds,
    launchFlaggedOrUnfinished,
    timeline,
    prefs,
  } = useStudyWhisper();

  const [fromFilterInput, setFromFilterInput] = useState("");
  const [exprPreviewState, setExprPreviewState] = useState<{
    expr: string;
    data: DetectQuestionsResponse;
  } | null>(null);
  const previewReqIdRef = useRef(0);

  const trimmedCustomExpr = customExprInput.trim();

  // Live debounced expression feedback in Custom Queue mode
  useEffect(() => {
    if (questionSelection.mode !== "custom" || !trimmedCustomExpr) {
      return;
    }

    const reqId = ++previewReqIdRef.current;
    const timer = window.setTimeout(() => {
      void previewQuestionExpression(trimmedCustomExpr).then((res) => {
        if (previewReqIdRef.current === reqId && res) {
          setExprPreviewState({ expr: trimmedCustomExpr, data: res });
        }
      });
    }, 240);

    return () => window.clearTimeout(timer);
  }, [trimmedCustomExpr, questionSelection.mode, previewQuestionExpression]);

  const exprPreview =
    trimmedCustomExpr && exprPreviewState?.expr === trimmedCustomExpr
      ? exprPreviewState.data
      : null;

  const previewQuestions = useMemo(
    () => getPreviewSelectedQuestions(allQuestions, questionSelection),
    [allQuestions, questionSelection],
  );

  const selectedStartEntry = useMemo(() => {
    if (!allQuestions.length) return null;
    return findQuestionByQuery(questionSelection.start_question, allQuestions) || allQuestions[0];
  }, [allQuestions, questionSelection.start_question]);

  const selectedStartIndex = useMemo(() => {
    if (!selectedStartEntry) return 0;
    const idx = allQuestions.findIndex((q) => q.question_id === selectedStartEntry.question_id);
    return idx >= 0 ? idx : 0;
  }, [allQuestions, selectedStartEntry]);

  const matchedFromInput = useMemo(() => {
    const trimmed = fromFilterInput.trim();
    if (!trimmed) return null;
    return findQuestionByQuery(trimmed, allQuestions);
  }, [fromFilterInput, allQuestions]);

  const customBaseQuestions = useMemo(
    () => getCustomBaseSelectedQuestions(allQuestions, questionSelection),
    [allQuestions, questionSelection],
  );

  const customRemainingUnselected = useMemo(() => {
    const pickedSet = new Set(customBaseQuestions.map((q) => q.question_id));
    return allQuestions.filter((q) => !pickedSet.has(q.question_id));
  }, [allQuestions, customBaseQuestions]);

  const effectiveNavContinueFrom = useMemo(() => {
    if (!customRemainingUnselected.length) return "";
    const match = findQuestionByQuery(questionSelection.continue_from, customRemainingUnselected);
    return match ? match.canonical_number : customRemainingUnselected[0].canonical_number;
  }, [questionSelection.continue_from, customRemainingUnselected]);

  const customOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    customBaseQuestions.forEach((q, idx) => {
      map.set(q.question_id, idx + 1);
    });
    return map;
  }, [customBaseQuestions]);

  const totalPreviewSec = useMemo(() => {
    const sum = estimateQuestionsDurationSec(previewQuestions, timeline, prefs.writingSpeed);
    if (sum > 0) return sum;
    return timeline?.estimated_total_sec || 0;
  }, [previewQuestions, timeline, prefs.writingSpeed]);

  const completedCount = useMemo(
    () => allQuestions.filter((q) => completedQuestionIds.has(q.question_id)).length,
    [allQuestions, completedQuestionIds],
  );
  const unfinishedCount = Math.max(0, allQuestions.length - completedCount);
  const flaggedCount = useMemo(
    () => allQuestions.filter((q) => flaggedQuestionIds.has(q.question_id)).length,
    [allQuestions, flaggedQuestionIds],
  );
  const showQuickRevisionBar =
    (completedCount > 0 && unfinishedCount > 0) || flaggedCount > 0;

  if (allQuestions.length < 2) {
    return null;
  }

  const handleApplyFromInput = () => {
    if (matchedFromInput) {
      void setStartQuestion(
        matchedFromInput.canonical_number || matchedFromInput.question_id,
        true,
      );
      setFromFilterInput("");
    }
  };

  const modeBadgeLabel =
    questionSelection.mode === "all"
      ? `All (${allQuestions.length})`
      : questionSelection.mode === "from"
        ? `From ${formatQTag(selectedStartEntry)}`
        : `Custom (${previewQuestions.length})`;

  const queueChainText = formatQueueChain(previewQuestions, 8);

  return (
    <Card id="questionNavCard" className="apple-card gap-4 py-5">
      <CardHeader className="flex flex-row items-center justify-between gap-3 px-5 pb-0">
        <div className="flex min-w-0 items-center gap-2">
          <ListOrdered className="h-4 w-4 shrink-0 text-primary" />
          <CardTitle className="truncate text-[15px] font-semibold tracking-tight text-foreground">
            Question Queue
          </CardTitle>
        </div>
        <Badge
          variant="secondary"
          className="px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
        >
          {allQuestions.length} detected
        </Badge>
      </CardHeader>

      <CardContent className="space-y-4 px-5">
        {showQuickRevisionBar && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/35 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
              {completedCount > 0 && (
                <span className="font-medium text-status-success">
                  ✓ {completedCount}/{allQuestions.length} done
                </span>
              )}
              {flaggedCount > 0 && (
                <span className="font-medium text-status-warning">
                  ★ {flaggedCount} flagged
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {completedCount > 0 && unfinishedCount > 0 && (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => void launchFlaggedOrUnfinished("unfinished")}
                  className="h-7 gap-1 rounded-lg px-2.5 text-xs font-medium"
                >
                  <Play className="h-3 w-3 text-primary" />
                  <span>Study Unfinished ({unfinishedCount})</span>
                </Button>
              )}
              {flaggedCount > 0 && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void launchFlaggedOrUnfinished("flagged")}
                  className="h-7 gap-1 rounded-lg border-status-warning/35 bg-status-warning/10 px-2.5 text-xs font-medium text-status-warning hover:bg-status-warning/15 hover:text-status-warning"
                >
                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>Study Flagged ({flaggedCount})</span>
                </Button>
              )}
            </div>
          </div>
        )}

        <Tabs
          value={questionSelection.mode}
          onValueChange={(v) => setQuestionMode(v as QuestionSelectionMode)}
          className="gap-3.5"
        >
          <TabsList className="cupertino-tabs-list grid w-full grid-cols-3">
            <TabsTrigger value="all" className="cupertino-tabs-trigger">
              All Questions
            </TabsTrigger>
            <TabsTrigger value="from" className="cupertino-tabs-trigger">
              Start From Q#
            </TabsTrigger>
            <TabsTrigger value="custom" className="cupertino-tabs-trigger">
              Custom Queue
            </TabsTrigger>
          </TabsList>

          {/* Mode 1: All Questions */}
          <TabsContent value="all" className="space-y-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Dictating all {allQuestions.length} questions in sequence. Tap any question chip to
              start from that question instead.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {allQuestions.map((q) => {
                const isDone = completedQuestionIds.has(q.question_id);
                const isFlagged = flaggedQuestionIds.has(q.question_id);
                const statusSuffix = [
                  isDone ? "done" : "",
                  isFlagged ? "flagged" : "",
                  "click to start from here",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    title={formatQTooltip(q, `(${statusSuffix})`)}
                    onClick={() => void setStartQuestion(q.canonical_number || q.question_id, true)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-xl border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-all hover:border-primary/40 hover:bg-primary/5 active:scale-95",
                      isFlagged
                        ? "border-status-warning/40"
                        : isDone
                          ? "border-status-success/35"
                          : "border-border",
                    )}
                  >
                    <span className="tabular-nums">{formatQTag(q)}</span>
                    {isDone && (
                      <span
                        className="text-[10px] font-semibold text-status-success"
                        aria-label="Completed"
                      >
                        ✓
                      </span>
                    )}
                    {isFlagged && (
                      <span
                        className="text-[10px] font-semibold text-status-warning"
                        aria-label="Flagged"
                      >
                        ★
                      </span>
                    )}
                    {q.language === "ne" && (
                      <span className="rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">
                        ने
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </TabsContent>

          {/* Mode 2: Start From Q# */}
          <TabsContent value="from" className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1 sm:max-w-[200px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={fromFilterInput}
                  onChange={(e) => setFromFilterInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleApplyFromInput();
                    }
                  }}
                  placeholder="Type Q# (3, 13, १३)"
                  aria-label="Type starting question number"
                  className="h-9 rounded-xl border-border/80 bg-muted/35 pl-8 pr-2.5 text-xs focus-visible:bg-card"
                />
              </div>

              {fromFilterInput.trim() && matchedFromInput && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleApplyFromInput}
                  className="h-9 shrink-0 gap-1 rounded-xl px-3 text-xs font-medium"
                >
                  <Check className="h-3.5 w-3.5 text-primary" />
                  <span>Start {formatQTag(matchedFromInput)}</span>
                </Button>
              )}

              <Select
                value={selectedStartEntry?.canonical_number || selectedStartEntry?.question_id || ""}
                onValueChange={(val) => void setStartQuestion(val, true)}
              >
                <SelectTrigger
                  aria-label="Choose starting question"
                  className="h-9 w-full min-w-0 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs"
                >
                  <SelectValue placeholder="Choose starting question" />
                </SelectTrigger>
                <SelectContent className="max-h-72 rounded-xl">
                  {allQuestions.map((q) => (
                    <SelectItem
                      key={q.question_id}
                      value={q.canonical_number || q.question_id}
                      className="rounded-lg text-xs"
                    >
                      {formatQOptionLabel(q)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {fromFilterInput.trim() && !matchedFromInput && (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>No question matched &ldquo;{fromFilterInput.trim()}&rdquo;.</span>
              </p>
            )}

            <div className="flex flex-wrap gap-1.5">
              {allQuestions.map((q, idx) => {
                const isAnchor = idx === selectedStartIndex;
                const isIncluded = Boolean(questionSelection.wrap_around) || idx >= selectedStartIndex;
                const isWrappedTail = Boolean(questionSelection.wrap_around) && idx < selectedStartIndex;
                const isHighlightedMatch = matchedFromInput?.question_id === q.question_id;
                const isDone = completedQuestionIds.has(q.question_id);
                const isFlagged = flaggedQuestionIds.has(q.question_id);
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    title={formatQTooltip(
                      q,
                      isWrappedTail ? "(plays after last Q via wrap-around)" : "",
                    )}
                    onClick={() => void setStartQuestion(q.canonical_number || q.question_id, true)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-all active:scale-95",
                      isAnchor
                        ? "border-primary bg-primary text-primary-foreground shadow-xs"
                        : isWrappedTail
                          ? "border-primary/20 bg-primary/5 text-foreground/85 hover:border-primary/45"
                          : isIncluded
                            ? "border-primary/25 bg-primary/10 text-foreground hover:border-primary/45"
                            : "border-dashed border-border bg-card/60 text-muted-foreground opacity-55 hover:opacity-100",
                      isHighlightedMatch && !isAnchor && "ring-2 ring-primary/50 opacity-100",
                    )}
                  >
                    <span className="tabular-nums">{formatQTag(q)}</span>
                    {isDone && (
                      <span
                        className={cn(
                          "text-[10px] font-semibold",
                          isAnchor ? "text-primary-foreground/90" : "text-status-success",
                        )}
                        aria-label="Completed"
                      >
                        ✓
                      </span>
                    )}
                    {isFlagged && (
                      <span
                        className={cn(
                          "text-[10px] font-semibold",
                          isAnchor ? "text-amber-200" : "text-status-warning",
                        )}
                        aria-label="Flagged"
                      >
                        ★
                      </span>
                    )}
                    {q.language === "ne" && (
                      <span
                        className={cn(
                          "rounded px-1 text-[10px] font-medium",
                          isAnchor
                            ? "bg-primary-foreground/20 text-primary-foreground"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        ने
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2.5 rounded-xl border border-border/70 bg-muted/35 px-3 py-2">
              <Label
                htmlFor="navWrapAroundSwitch"
                className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-foreground"
              >
                <Repeat2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span>Wrap around through earlier questions after last Q</span>
              </Label>
              <Switch
                id="navWrapAroundSwitch"
                checked={Boolean(questionSelection.wrap_around)}
                onCheckedChange={(checked) => void setWrapAround(checked)}
              />
            </div>
          </TabsContent>

          {/* Mode 3: Custom Queue */}
          <TabsContent value="custom" className="space-y-3">
            <div className="flex items-center gap-2">
              <Input
                value={customExprInput}
                onChange={(e) => setCustomExprInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyCustomExpression(customExprInput);
                  }
                }}
                placeholder="5, 7, 13 or 3-6, 13 or 11, 6 or ५, ७, १३"
                aria-label="Custom question queue expression"
                className="h-9 flex-1 rounded-xl border-border/80 bg-muted/35 text-xs focus-visible:bg-card"
              />
              <Button
                size="sm"
                onClick={() => void applyCustomExpression(customExprInput)}
                className="h-9 shrink-0 rounded-xl px-3.5 text-xs font-medium"
              >
                Apply
              </Button>
            </div>

            {/* Live Debounced Expression Feedback */}
            {customExprInput.trim() && exprPreview && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {exprPreview.matched_labels.length > 0 ? (
                  <span className="text-muted-foreground">
                    Order:{" "}
                    <span className="font-medium text-foreground">
                      {exprPreview.matched_labels.slice(0, 10).join(" → ")}
                      {exprPreview.matched_labels.length > 10 ? " → …" : ""}
                    </span>
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-destructive">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    No matching questions found
                  </span>
                )}
                {exprPreview.invalid_tokens.length > 0 && (
                  <span className="text-status-warning">
                    Ignored: {exprPreview.invalid_tokens.join(", ")}
                  </span>
                )}
              </div>
            )}

            {/* Quick Queue Controls */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                onClick={() => void selectAllCustomQuestions()}
                className="h-7 gap-1 rounded-lg px-2.5 text-xs"
              >
                <CheckSquare className="h-3 w-3" />
                <span>Select All</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={clearCustomQuestions}
                className="h-7 gap-1 rounded-lg px-2.5 text-xs"
              >
                <Eraser className="h-3 w-3" />
                <span>Clear</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={() => void reverseCustomQuestions()}
                className="h-7 gap-1 rounded-lg px-2.5 text-xs"
              >
                <ArrowLeftRight className="h-3 w-3" />
                <span>Reverse</span>
              </Button>
            </div>

            {/* Tactile Ordered Question Chips */}
            <div className="flex flex-wrap gap-1.5">
              {allQuestions.map((q) => {
                const orderNum = customOrderMap.get(q.question_id);
                const isSelected = orderNum !== undefined;
                const isDone = completedQuestionIds.has(q.question_id);
                const isFlagged = flaggedQuestionIds.has(q.question_id);
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    title={formatQTooltip(
                      q,
                      isSelected ? `(#${orderNum} in queue)` : "(click to add)",
                    )}
                    onClick={() => void toggleCustomQuestionChip(q.question_id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-all active:scale-95",
                      isSelected
                        ? "border-primary/40 bg-primary/10 text-foreground shadow-[0_1px_2px_rgba(0,122,255,0.08)]"
                        : "border-border bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                    )}
                  >
                    {isSelected && (
                      <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-foreground">
                        {orderNum}
                      </span>
                    )}
                    <span className="tabular-nums">{formatQTag(q)}</span>
                    {isDone && (
                      <span
                        className="text-[10px] font-semibold text-status-success"
                        aria-label="Completed"
                      >
                        ✓
                      </span>
                    )}
                    {isFlagged && (
                      <span
                        className="text-[10px] font-semibold text-status-warning"
                        aria-label="Flagged"
                      >
                        ★
                      </span>
                    )}
                    {q.language === "ne" && (
                      <span className="rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">
                        ने
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Continue Remaining Questions Toggle (No Repeats) */}
            <div className="space-y-2 rounded-xl border border-border/70 bg-muted/35 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2.5">
                <Label
                  htmlFor="navContinueAfterCustomSwitch"
                  className="cursor-pointer text-xs font-medium text-foreground"
                >
                  {questionSelection.continue_after_custom
                    ? `After selected ${customBaseQuestions.length || "N"} Qs, continue remaining (no repeats)`
                    : `Only play selected ${customBaseQuestions.length || "N"} questions`}
                </Label>
                <Switch
                  id="navContinueAfterCustomSwitch"
                  checked={Boolean(questionSelection.continue_after_custom)}
                  disabled={customBaseQuestions.length > 0 && customRemainingUnselected.length === 0}
                  onCheckedChange={(checked) =>
                    void setCustomContinuation(checked, checked ? effectiveNavContinueFrom : null)
                  }
                />
              </div>

              {questionSelection.continue_after_custom && customRemainingUnselected.length > 0 && (
                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2 sm:flex-row sm:items-center">
                  <Label
                    htmlFor="navContinueFromSelect"
                    className="shrink-0 text-[11px] font-medium text-muted-foreground"
                  >
                    Then start remaining from:
                  </Label>
                  <Select
                    value={effectiveNavContinueFrom}
                    onValueChange={(val) => void setCustomContinuation(true, val)}
                  >
                    <SelectTrigger
                      id="navContinueFromSelect"
                      className="h-8 min-w-0 flex-1 rounded-lg bg-card text-xs"
                    >
                      <SelectValue placeholder="Choose next question" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {customRemainingUnselected.map((q) => (
                        <SelectItem key={q.question_id} value={q.canonical_number}>
                          {formatQOptionLabel(q)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>

        {/* Bottom Active Queue Summary Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/55 px-3.5 py-2.5 text-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="shrink-0 border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary"
            >
              {modeBadgeLabel}
            </Badge>
            <span className="truncate font-medium text-foreground">
              {queueChainText || "No questions selected yet"}
            </span>
          </div>

          {previewQuestions.length > 0 && totalPreviewSec > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
              <Clock className="h-3 w-3" />
              ~{formatDuration(totalPreviewSec)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
