import { useEffect, useMemo, useState } from "react";
import { Check, Compass, Play, Repeat2, RotateCw, Star } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { formatPrepDurationLabel } from "@/lib/preferences";
import {
  appendRemainingQuestionsCircular,
  estimateQuestionsDurationSec,
  evaluateExpressionLocally,
  findQuestionByQuery,
  formatDuration,
  formatQOptionLabel,
  formatQTag,
  formatQTooltip,
  formatQueueChain,
  getCustomBaseSelectedQuestions,
  getPreviewSelectedQuestions,
} from "@/lib/questions";
import type { QuestionEntry, QuestionSelection } from "@/types/studywhisper";
import { PrepCooldownControl } from "./PrepCooldownControl";

function LaunchPromptBody() {
  const {
    setLaunchPromptOpen,
    timeline,
    allQuestions,
    questionSelection,
    customExprInput,
    completedQuestionIds,
    flaggedQuestionIds,
    resumeInfo,
    resumeSavedProgress,
    launchFlaggedOrUnfinished,
    rememberLaunchChoiceForCurrentNote,
    previewQuestionExpression,
    launchWithSelection,
    unlockMobileAudio,
    prefs,
    updatePrefs,
  } = useStudyWhisper();

  const [fromInput, setFromInput] = useState("");
  const [fromSelect, setFromSelect] = useState(() => {
    const matched = findQuestionByQuery(questionSelection.start_question, allQuestions);
    return matched?.question_id || allQuestions[0]?.question_id || "";
  });
  // Default ON for circular wrap-around (e.g. Q11 -> Q12 -> ... -> Q18 -> Q1 -> ... -> Q10)
  const [wrapAround, setWrapAround] = useState<boolean>(() =>
    questionSelection.mode === "from" ? Boolean(questionSelection.wrap_around) : true,
  );

  const initialCustom = useMemo(() => {
    if (questionSelection.mode === "custom") {
      const base = getCustomBaseSelectedQuestions(allQuestions, questionSelection);
      if (base.length > 0) {
        const expr =
          questionSelection.expression ||
          base.map((q) => q.display_label || q.canonical_number).join(", ");
        return { ids: base.map((q) => q.question_id), expr };
      }
    }
    if (customExprInput.trim()) {
      const local = evaluateExpressionLocally(customExprInput, allQuestions);
      return { ids: local.matched_question_ids, expr: customExprInput };
    }
    return { ids: [] as string[], expr: "" };
  }, [allQuestions, questionSelection, customExprInput]);

  const [customInput, setCustomInput] = useState(() => initialCustom.expr);
  const [customIds, setCustomIds] = useState<string[]>(() => initialCustom.ids);
  const [continueAfterCustom, setContinueAfterCustom] = useState<boolean>(() =>
    questionSelection.mode === "custom" ? Boolean(questionSelection.continue_after_custom) : false,
  );
  const [continueFrom, setContinueFrom] = useState<string>(() => {
    const matched = findQuestionByQuery(questionSelection.continue_from, allQuestions);
    return matched?.question_id || allQuestions[0]?.question_id || "";
  });
  const [serverFeedback, setServerFeedback] = useState<{
    forExpr: string;
    text: string;
    isError?: boolean;
  } | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);

  const localFeedback = useMemo(() => {
    const trimmed = customInput.trim();
    if (!trimmed) return { text: "", isError: false };
    const local = evaluateExpressionLocally(trimmed, allQuestions);
    if (local.matched_question_ids.length > 0) {
      const chain = local.matched_labels.slice(0, 8).join(" → ");
      const suffix = local.matched_labels.length > 8 ? ` … (${local.matched_labels.length})` : "";
      const warn = local.invalid_tokens.length
        ? ` · Ignored: ${local.invalid_tokens.join(", ")}`
        : "";
      return { text: `Selected: ${chain}${suffix}${warn}`, isError: false };
    }
    return { text: `No matching questions for "${trimmed}"`, isError: true };
  }, [customInput, allQuestions]);

  // Debounced server confirmation for Option C expression input
  useEffect(() => {
    const trimmed = customInput.trim();
    if (!trimmed) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void previewQuestionExpression(trimmed).then((res) => {
        if (cancelled || !res) return;
        if (res.matched_question_ids.length > 0) {
          setCustomIds(res.matched_question_ids);
          const chain = res.matched_labels.slice(0, 8).join(" → ");
          const suffix = res.matched_labels.length > 8 ? ` … (${res.matched_labels.length})` : "";
          const warn = res.invalid_tokens.length
            ? ` · Ignored: ${res.invalid_tokens.join(", ")}`
            : "";
          setServerFeedback({
            forExpr: trimmed,
            text: `Selected: ${chain}${suffix}${warn}`,
            isError: false,
          });
        }
      });
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customInput, previewQuestionExpression]);

  const activeFeedback =
    serverFeedback && serverFeedback.forExpr === customInput.trim()
      ? serverFeedback
      : localFeedback;

  // Option B live preview (Start From Q# with optional circular wrap-around)
  const optionBAnchor = useMemo(() => {
    const query = fromInput.trim() || fromSelect;
    return (
      allQuestions.find((q) => q.question_id === query) ||
      findQuestionByQuery(query, allQuestions) ||
      allQuestions[0] ||
      null
    );
  }, [fromInput, fromSelect, allQuestions]);

  const optionBPreviewList = useMemo(() => {
    if (!optionBAnchor) return [];
    return getPreviewSelectedQuestions(allQuestions, {
      mode: "from",
      start_question: optionBAnchor.question_id,
      wrap_around: wrapAround,
      selected_questions: [],
      expression: "",
      include_preamble: true,
    });
  }, [allQuestions, optionBAnchor, wrapAround]);

  const optionBStartIdx = useMemo(() => {
    if (!optionBAnchor) return 0;
    return Math.max(
      0,
      allQuestions.findIndex((q) => q.question_id === optionBAnchor.question_id),
    );
  }, [allQuestions, optionBAnchor]);

  // Option C resolved picked questions & remaining non-repeating continuation preview
  const customPickedEntries = useMemo<QuestionEntry[]>(() => {
    const byId = new Map(allQuestions.map((q) => [q.question_id, q]));
    const out: QuestionEntry[] = [];
    for (const id of customIds) {
      const entry = byId.get(id);
      if (entry && !out.some((x) => x.question_id === entry.question_id)) {
        out.push(entry);
      }
    }
    return out;
  }, [allQuestions, customIds]);

  const remainingUnselected = useMemo(() => {
    const pickedSet = new Set(customPickedEntries.map((q) => q.question_id));
    return allQuestions.filter((q) => !pickedSet.has(q.question_id));
  }, [allQuestions, customPickedEntries]);

  // Ensure the dropdown always points to a valid remaining question if the chosen one was just selected
  const effectiveContinueFrom = useMemo(() => {
    if (!remainingUnselected.length) return "";
    const match =
      remainingUnselected.find((q) => q.question_id === continueFrom) ||
      findQuestionByQuery(continueFrom, remainingUnselected);
    return match ? match.question_id : remainingUnselected[0].question_id;
  }, [continueFrom, remainingUnselected]);

  const customFullPreview = useMemo(() => {
    if (!customPickedEntries.length) return [];
    if (!continueAfterCustom || !remainingUnselected.length) return customPickedEntries;
    return appendRemainingQuestionsCircular(
      allQuestions,
      customPickedEntries,
      effectiveContinueFrom,
    );
  }, [
    allQuestions,
    customPickedEntries,
    continueAfterCustom,
    remainingUnselected.length,
    effectiveContinueFrom,
  ]);

  const optionBDurationSec = useMemo(
    () => estimateQuestionsDurationSec(optionBPreviewList, timeline, prefs.writingSpeed),
    [optionBPreviewList, timeline, prefs.writingSpeed],
  );

  const customFullDurationSec = useMemo(
    () => estimateQuestionsDurationSec(customFullPreview, timeline, prefs.writingSpeed),
    [customFullPreview, timeline, prefs.writingSpeed],
  );

  const optionASummary = useMemo(() => {
    if (!allQuestions.length) return "Full Note";
    const selected = getPreviewSelectedQuestions(allQuestions, questionSelection);
    const totalSec = estimateQuestionsDurationSec(selected, timeline, prefs.writingSpeed);
    const timeSuffix = totalSec > 0 ? ` · ~${formatDuration(totalSec)}` : "";

    if (questionSelection.mode === "custom" && selected.length > 0) {
      const baseCount = getCustomBaseSelectedQuestions(allQuestions, questionSelection).length;
      const contTag =
        questionSelection.continue_after_custom && selected.length > baseCount
          ? ` + ${selected.length - baseCount} remaining`
          : "";
      return `Custom Queue: ${formatQueueChain(selected, 6)} (${baseCount}${contTag} Qs${timeSuffix})`;
    }
    if (questionSelection.mode === "from" && selected.length > 0) {
      const wrapTag = questionSelection.wrap_around ? " (wrapped)" : "";
      return `Start from ${formatQTag(selected[0])} → ${formatQTag(selected[selected.length - 1])}${wrapTag} (${selected.length} Qs${timeSuffix})`;
    }
    return `All Questions (${formatQTag(allQuestions[0])} → ${formatQTag(allQuestions[allQuestions.length - 1])} · ${allQuestions.length} Qs${timeSuffix})`;
  }, [allQuestions, questionSelection, timeline, prefs.writingSpeed]);

  const prepTag = prefs.prepCooldownEnabled
    ? ` (${formatPrepDurationLabel(prefs.prepCooldownSec)} prep)`
    : "";

  const handleOptionA = () => {
    unlockMobileAudio();
    void launchWithSelection(questionSelection, dontAskAgain);
  };

  const handleOptionAAllOverride = () => {
    unlockMobileAudio();
    const sel: QuestionSelection = {
      mode: "all",
      start_question: null,
      wrap_around: false,
      selected_questions: [],
      expression: "",
      continue_after_custom: false,
      continue_from: null,
      include_preamble: true,
    };
    void launchWithSelection(sel, dontAskAgain);
  };

  const handleOptionBStart = () => {
    const query = fromInput.trim() || fromSelect;
    const match =
      allQuestions.find((q) => q.question_id === query) ||
      findQuestionByQuery(query, allQuestions) ||
      allQuestions[0];
    if (!match) {
      toast.error(`Question "${query}" not found`);
      return;
    }
    unlockMobileAudio();
    const sel: QuestionSelection = {
      mode: "from",
      start_question: match.question_id,
      wrap_around: wrapAround,
      selected_questions: [],
      expression: "",
      continue_after_custom: false,
      continue_from: null,
      include_preamble: true,
    };
    void launchWithSelection(sel, dontAskAgain);
  };

  const handleToggleChip = (questionId: string) => {
    setCustomIds((prev) => {
      const exists = prev.includes(questionId);
      const next = exists ? prev.filter((id) => id !== questionId) : [...prev, questionId];
      const expr = next
        .map((qid) => {
          const q = allQuestions.find((item) => item.question_id === qid);
          return q ? q.display_label || q.canonical_number : qid;
        })
        .join(", ");
      setCustomInput(expr);
      return next;
    });
  };

  const handleOptionCStart = () => {
    const trimmed = customInput.trim();
    let orderedIds = [...customIds];
    if (trimmed) {
      const local = evaluateExpressionLocally(trimmed, allQuestions);
      if (local.matched_question_ids.length > 0) {
        orderedIds = local.matched_question_ids;
      }
    }
    if (!orderedIds.length) {
      toast.error("Select at least one question or type numbers like 12, 17, 9, 3");
      return;
    }
    unlockMobileAudio();
    const sel: QuestionSelection = {
      mode: "custom",
      start_question: null,
      wrap_around: false,
      selected_questions: orderedIds,
      expression: trimmed,
      continue_after_custom: continueAfterCustom && remainingUnselected.length > 0,
      continue_from:
        continueAfterCustom && remainingUnselected.length > 0
          ? effectiveContinueFrom || null
          : null,
      include_preamble: true,
    };
    void launchWithSelection(sel, dontAskAgain);
  };

  const optionBWrapRangeText = useMemo(() => {
    if (!optionBAnchor || optionBStartIdx === 0) return "";
    const firstQ = allQuestions[0];
    const prevQ = allQuestions[optionBStartIdx - 1];
    if (!firstQ || !prevQ) return "";
    return firstQ.question_id === prevQ.question_id
      ? formatQTag(firstQ)
      : `${formatQTag(firstQ)} → ${formatQTag(prevQ)}`;
  }, [allQuestions, optionBAnchor, optionBStartIdx]);

  const customPickedCount = customPickedEntries.length;
  const customRemainingSlice = customFullPreview.slice(customPickedCount);
  const unfinishedCount = useMemo(
    () => allQuestions.filter((q) => !completedQuestionIds.has(q.question_id)).length,
    [allQuestions, completedQuestionIds],
  );
  const showUnfinishedQuickChip = completedQuestionIds.size > 0 && unfinishedCount > 0;
  const showFlaggedQuickChip = flaggedQuestionIds.size > 0;

  return (
    <>
      <DialogHeader className="shrink-0 border-b border-border px-6 py-4 text-left">
        <DialogTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
          <Compass className="h-4 w-4 text-primary" />
          Where Would You Like to Start?
        </DialogTitle>
        <DialogDescription className="text-xs leading-relaxed">
          Detected <span className="font-semibold text-foreground">{allQuestions.length}</span>{" "}
          questions. Pick your starting question, custom random order, or prep countdown:
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-4">
        <div className="space-y-3.5">
          {/* Smart Resume Card (when saved mid-session progress exists) */}
          {resumeInfo.hasResume && (
            <div
              data-launch-resume-card
              className="rounded-xl border border-status-success/40 bg-status-success/10 p-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <RotateCw className="h-3.5 w-3.5 text-status-success" />
                    <span>Resume Where You Left Off</span>
                  </div>
                  <div className="text-xs tabular-nums text-muted-foreground">
                    Continue at{" "}
                    <span className="font-semibold text-foreground">{resumeInfo.questionLabel}</span>{" "}
                    (Step {resumeInfo.eventIndex + 1}
                    {resumeInfo.remainingSec > 0
                      ? ` · ~${formatDuration(resumeInfo.remainingSec)} left`
                      : ""}
                    )
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  data-launch-resume-btn
                  className="h-9 shrink-0 gap-1.5 rounded-xl bg-status-success px-4 text-xs font-semibold text-white hover:bg-status-success/90"
                  onClick={() => {
                    unlockMobileAudio();
                    void resumeSavedProgress(dontAskAgain);
                  }}
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>
                    Resume {resumeInfo.questionLabel}
                    {resumeInfo.remainingSec > 0
                      ? ` · ${formatDuration(resumeInfo.remainingSec)} left`
                      : ""}
                  </span>
                </Button>
              </div>
            </div>
          )}

          {/* 1-Tap Revision Quick Chips (Unfinished & Flagged Hard Qs) */}
          {(showUnfinishedQuickChip || showFlaggedQuickChip) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/35 px-3.5 py-2.5">
              <span className="text-[11px] font-medium text-muted-foreground">Quick study:</span>
              {showUnfinishedQuickChip && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-launch-unfinished-btn
                  className="h-7 gap-1.5 rounded-full bg-card px-3 text-xs font-medium"
                  onClick={() => {
                    unlockMobileAudio();
                    if (dontAskAgain) rememberLaunchChoiceForCurrentNote();
                    void launchFlaggedOrUnfinished("unfinished");
                  }}
                >
                  <Check className="h-3 w-3 text-status-success" />
                  <span>Unfinished Qs ({unfinishedCount})</span>
                </Button>
              )}
              {showFlaggedQuickChip && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-launch-flagged-btn
                  className="h-7 gap-1.5 rounded-full border-status-warning/40 bg-status-warning/10 px-3 text-xs font-medium text-status-warning hover:bg-status-warning/20 hover:text-status-warning"
                  onClick={() => {
                    unlockMobileAudio();
                    if (dontAskAgain) rememberLaunchChoiceForCurrentNote();
                    void launchFlaggedOrUnfinished("flagged");
                  }}
                >
                  <Star className="h-3 w-3 fill-status-warning text-status-warning" />
                  <span>Flagged Qs ({flaggedQuestionIds.size})</span>
                </Button>
              )}
            </div>
          )}
          {/* Option A: Current Selection / All */}
          <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-foreground">
                  Option A · Start with Current Selection
                </div>
                <div className="text-xs text-muted-foreground">{optionASummary}</div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {questionSelection.mode !== "all" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 rounded-xl text-xs"
                    onClick={handleOptionAAllOverride}
                  >
                    All Q1→End
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  className="h-9 gap-1.5 rounded-xl px-3.5 text-xs font-semibold"
                  onClick={handleOptionA}
                >
                  <Play className="h-3.5 w-3.5" />
                  {prefs.prepCooldownEnabled ? `Start${prepTag}` : "Start Now"}
                </Button>
              </div>
            </div>
          </div>

          {/* Option B: Start From Specific Question # (with Circular Wrap-Around Toggle) */}
          <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-foreground">
                Option B · Start From a Specific Question #
              </div>
              <div className="text-xs text-muted-foreground">
                Start speaking at any question (e.g. Q11) and follow up automatically in order.
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={fromInput}
                onChange={(e) => {
                  const v = e.target.value;
                  setFromInput(v);
                  const matched = findQuestionByQuery(v, allQuestions);
                  if (matched) setFromSelect(matched.question_id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleOptionBStart();
                  }
                }}
                placeholder="Q# (e.g. 11)"
                autoComplete="off"
                className="h-9 rounded-xl text-xs sm:w-28"
              />
              <Select
                value={fromSelect}
                onValueChange={(val) => {
                  setFromSelect(val);
                  setFromInput("");
                }}
              >
                <SelectTrigger className="h-9 min-w-0 flex-1 rounded-xl text-xs">
                  <SelectValue placeholder="Choose starting question" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {allQuestions.map((q) => (
                    <SelectItem key={q.question_id} value={q.question_id}>
                      {formatQOptionLabel(q)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-9 shrink-0 gap-1.5 rounded-xl px-3 text-xs font-semibold"
                onClick={handleOptionBStart}
              >
                <Play className="h-3.5 w-3.5" />
                Start From {optionBAnchor ? formatQTag(optionBAnchor) : "Q#"}
              </Button>
            </div>

            {/* Circular Wrap-Around Toggle */}
            <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/35 px-3 py-2">
              <div className="flex items-center justify-between gap-2.5">
                <Label
                  htmlFor="launchWrapAroundSwitch"
                  className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-foreground"
                >
                  <Repeat2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>
                    {optionBWrapRangeText
                      ? `After ${formatQTag(allQuestions[allQuestions.length - 1])}, wrap around through ${optionBWrapRangeText}`
                      : "Wrap around through earlier questions after last Q"}
                  </span>
                </Label>
                <Switch
                  id="launchWrapAroundSwitch"
                  checked={wrapAround}
                  onCheckedChange={setWrapAround}
                  aria-label="Wrap around through earlier questions"
                />
              </div>

              {optionBPreviewList.length > 0 && (
                <p className="text-[11px] tabular-nums text-muted-foreground">
                  <span className="font-medium text-foreground">
                    Order ({optionBPreviewList.length} Qs
                    {optionBDurationSec > 0 ? ` · ~${formatDuration(optionBDurationSec)}` : ""}):
                  </span>{" "}
                  {formatQueueChain(optionBPreviewList, 7)}
                </p>
              )}
            </div>
          </div>

          {/* Option C: Custom Random Questions + Only N Qs vs Non-Repeating Continuation */}
          <div className="space-y-2.5 rounded-xl border border-border bg-card p-4">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-foreground">
                Option C · Custom Random Questions in Exact Order
              </div>
              <div className="text-xs text-muted-foreground">
                Type numbers (e.g. 12, 17, 9, 3 or ५, ७, १३) or tap chips in the order you want.
              </div>
            </div>

            <div className="flex gap-2">
              <Input
                value={customInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomInput(val);
                  if (!val.trim()) {
                    setCustomIds([]);
                  } else {
                    const local = evaluateExpressionLocally(val, allQuestions);
                    setCustomIds(local.matched_question_ids);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleOptionCStart();
                  }
                }}
                placeholder="e.g. 12, 17, 9, 3  or  5, 7, 13"
                autoComplete="off"
                className="h-9 flex-1 rounded-xl text-xs"
              />
              <Button
                type="button"
                size="sm"
                className="h-9 shrink-0 gap-1.5 rounded-xl px-3.5 text-xs font-semibold"
                onClick={handleOptionCStart}
              >
                <Play className="h-3.5 w-3.5" />
                Start Queue
              </Button>
            </div>

            {activeFeedback.text && (
              <p
                className={`text-[11px] font-medium ${
                  activeFeedback.isError ? "text-destructive" : "text-primary"
                }`}
              >
                {activeFeedback.text}
              </p>
            )}

            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {allQuestions.map((q) => {
                const orderPos = customIds.indexOf(q.question_id);
                const selected = orderPos >= 0;
                const isDone = completedQuestionIds.has(q.question_id);
                const isFlagged = flaggedQuestionIds.has(q.question_id);
                return (
                  <button
                    key={q.question_id}
                    type="button"
                    title={formatQTooltip(q)}
                    onClick={() => handleToggleChip(q.question_id)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-primary bg-primary text-primary-foreground"
                        : isFlagged
                          ? "border-status-warning/45 bg-status-warning/10 text-foreground hover:bg-status-warning/15"
                          : isDone
                            ? "border-status-success/40 bg-status-success/8 text-foreground hover:bg-status-success/15"
                            : "border-border bg-muted/50 text-foreground hover:bg-muted"
                    }`}
                  >
                    {!selected && isDone && (
                      <Check className="h-3 w-3 text-status-success" aria-hidden="true" />
                    )}
                    <span>{formatQTag(q)}</span>
                    {isFlagged && (
                      <Star
                        className={`h-2.5 w-2.5 ${
                          selected
                            ? "fill-amber-200 text-amber-200"
                            : "fill-status-warning text-status-warning"
                        }`}
                        aria-hidden="true"
                      />
                    )}
                    {selected && (
                      <Badge
                        variant="secondary"
                        className="h-4 min-w-4 justify-center rounded-full bg-primary-foreground/20 px-1 text-[10px] font-bold text-primary-foreground tabular-nums"
                      >
                        {orderPos + 1}
                      </Badge>
                    )}
                  </button>
                );
              })}
            </div>

            {/* After Custom Selection: Only Selected N Qs vs Continue Remaining (No Repeats) */}
            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2.5">
                <div className="min-w-0 space-y-0.5">
                  <Label
                    htmlFor="launchContinueAfterCustomSwitch"
                    className="cursor-pointer text-[11px] font-semibold text-foreground"
                  >
                    {continueAfterCustom
                      ? customPickedCount > 0
                        ? `After these ${customPickedCount} Qs, continue remaining (no repeats)`
                        : "After selected Qs, continue remaining (no repeats)"
                      : customPickedCount > 0
                        ? `Only play these ${customPickedCount} selected ${customPickedCount === 1 ? "question" : "questions"}`
                        : "Only play selected questions"}
                  </Label>
                  <p className="text-[10.5px] leading-snug text-muted-foreground">
                    {continueAfterCustom
                      ? "Automatically skips already-spoken questions so nothing repeats."
                      : "Toggle ON to continue the rest of the set after finishing your selected Qs."}
                  </p>
                </div>

                <Switch
                  id="launchContinueAfterCustomSwitch"
                  checked={continueAfterCustom}
                  disabled={customPickedCount > 0 && remainingUnselected.length === 0}
                  onCheckedChange={setContinueAfterCustom}
                  aria-label="Continue remaining questions after custom selection without repeating"
                />
              </div>

              {continueAfterCustom && remainingUnselected.length > 0 && (
                <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2 sm:flex-row sm:items-center">
                  <Label
                    htmlFor="launchContinueFromSelect"
                    className="shrink-0 text-[11px] font-medium text-muted-foreground"
                  >
                    Then start remaining from:
                  </Label>
                  <Select value={effectiveContinueFrom} onValueChange={setContinueFrom}>
                    <SelectTrigger
                      id="launchContinueFromSelect"
                      className="h-8 min-w-0 flex-1 rounded-lg bg-card text-xs"
                    >
                      <SelectValue placeholder="Pick next question" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {remainingUnselected.map((q) => (
                        <SelectItem key={q.question_id} value={q.question_id}>
                          {formatQOptionLabel(q)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {customPickedCount > 0 && (
                <p className="text-[11px] leading-relaxed tabular-nums text-muted-foreground">
                  {continueAfterCustom && customRemainingSlice.length > 0 ? (
                    <>
                      <span className="font-medium text-foreground">
                        Full order ({customFullPreview.length} Qs · 0 repeats
                        {customFullDurationSec > 0 ? ` · ~${formatDuration(customFullDurationSec)}` : ""}):
                      </span>{" "}
                      {formatQueueChain(customPickedEntries, 5)}{" "}
                      <span className="font-semibold text-primary">then</span>{" "}
                      {formatQueueChain(customRemainingSlice, 5)}
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-foreground">
                        Only {customPickedCount}{" "}
                        {customPickedCount === 1 ? "question" : "questions"}
                        {customFullDurationSec > 0 ? ` (~${formatDuration(customFullDurationSec)})` : ""}:
                      </span>{" "}
                      {formatQueueChain(customPickedEntries, 7)}
                    </>
                  )}
                </p>
              )}
            </div>
          </div>

          {/* Pre-Start Prep Countdown ("Cooldown") Toggle — Default OFF, Default 3m with Custom Time */}
          <PrepCooldownControl
            idPrefix="launchPrep"
            enabled={prefs.prepCooldownEnabled}
            durationSec={prefs.prepCooldownSec}
            onEnabledChange={(checked) => updatePrefs({ prepCooldownEnabled: checked })}
            onDurationChange={(sec) => updatePrefs({ prepCooldownSec: sec })}
          />
        </div>
      </div>

      {/* Footer with Don't Ask Again Checkbox */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-background px-6 py-3.5">
        <div className="flex items-center gap-2">
          <Checkbox
            id="launchDontAskAgain"
            checked={dontAskAgain}
            onCheckedChange={(checked) => setDontAskAgain(checked === true)}
          />
          <Label
            htmlFor="launchDontAskAgain"
            className="cursor-pointer text-xs font-normal text-muted-foreground"
          >
            Don&apos;t ask again for this note
          </Label>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-xl text-xs"
          onClick={() => setLaunchPromptOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </>
  );
}

export function LaunchPromptDialog() {
  const { launchPromptOpen, setLaunchPromptOpen } = useStudyWhisper();

  return (
    <Dialog open={launchPromptOpen} onOpenChange={setLaunchPromptOpen}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-xl">
        {launchPromptOpen && <LaunchPromptBody />}
      </DialogContent>
    </Dialog>
  );
}
