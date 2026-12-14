import { memo, useCallback, useMemo } from "react";
import { Bell, Loader2, ScrollText, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { formatQTag } from "@/lib/questions";
import { cn } from "@/lib/utils";
import type { DictationEvent, QuestionEntry } from "@/types/studywhisper";

export interface ScriptPreviewCardProps {
  inSheet?: boolean;
  onStepSelected?: () => void;
}

interface RowVisualSpec {
  badgeText: string;
  badgeClass: string;
  bodyText: string;
  isChime: boolean;
}

function describeEvent(ev: DictationEvent, writingSpeed: number): RowVisualSpec {
  switch (ev.kind) {
    case "cue":
      return {
        badgeText: "cue",
        badgeClass: "border-border bg-secondary text-secondary-foreground",
        bodyText: ev.display_text || ev.text,
        isChime: false,
      };
    case "understand":
      return {
        badgeText: "understand",
        badgeClass: "border-status-info/25 bg-status-info/12 text-status-info",
        bodyText: ev.display_text || ev.text,
        isChime: false,
      };
    case "chunk":
      return {
        badgeText: "chunk",
        badgeClass: "border-primary/25 bg-primary/12 text-primary",
        bodyText: ev.display_text || ev.text,
        isChime: false,
      };
    case "chunk_repeat": {
      const match = ev.context_label?.match(/Repeat\s+(\d+\/\d+)/i);
      return {
        badgeText: match ? `rep ${match[1]}` : "repeat",
        badgeClass: "border-primary/20 bg-primary/5 text-primary/85",
        bodyText: ev.display_text || ev.text,
        isChime: false,
      };
    }
    case "punctuation":
      return {
        badgeText: "punct",
        badgeClass: "border-border/80 bg-muted text-muted-foreground",
        bodyText: ev.display_text || ev.text,
        isChime: false,
      };
    case "pause": {
      const safeSpeed = Math.max(0.4, writingSpeed || 1);
      const sec = ev.scalable_pause ? ev.base_pause_sec / safeSpeed : ev.base_pause_sec;
      const hint = ev.context_label?.includes("·")
        ? ev.context_label.split("·").pop()?.trim() || "Write pause"
        : ev.scalable_pause
          ? "Writing pause"
          : "Breath pause";
      return {
        badgeText: "pause",
        badgeClass: "border-status-success/25 bg-status-success/12 text-status-success",
        bodyText: `${sec.toFixed(1)}s · ${hint}`,
        isChime: false,
      };
    }
    case "chime": {
      const cleanName =
        ev.chime_name || (ev.display_text || "").replace(/^[^\w\u0900-\u097F]+/, "").trim() || "cue";
      return {
        badgeText: "chime",
        badgeClass: "border-border/70 bg-muted/70 text-muted-foreground",
        bodyText: cleanName,
        isChime: true,
      };
    }
  }
}

interface ScriptStepRowProps {
  event: DictationEvent;
  isActive: boolean;
  pauseSpeed: number;
  onSelect: (index: number) => void;
}

const ScriptStepRow = memo(function ScriptStepRow({
  event,
  isActive,
  pauseSpeed,
  onSelect,
}: ScriptStepRowProps) {
  const visual = describeEvent(event, pauseSpeed);

  return (
    <button
      type="button"
      onClick={() => onSelect(event.index)}
      className={cn(
        "flex w-full items-start gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_42px]",
        isActive
          ? "border-primary/40 bg-primary/10"
          : "border-transparent hover:border-border/70 hover:bg-muted/50",
      )}
    >
      <span className="mt-0.5 w-8 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground/75">
        {event.index + 1}
      </span>

      <span
        className={cn(
          "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium leading-none",
          visual.badgeClass,
        )}
      >
        {visual.isChime && <Bell className="h-2.5 w-2.5" />}
        {visual.badgeText}
      </span>

      <span
        className={cn(
          "min-w-0 flex-1 text-xs leading-relaxed break-words",
          event.kind === "chunk"
            ? "font-medium text-foreground"
            : event.kind === "pause" || event.kind === "chime"
              ? "text-muted-foreground tabular-nums"
              : "text-foreground/90",
        )}
      >
        {visual.bodyText}
      </span>
    </button>
  );
});

type SectionedScriptItem =
  | {
      kind: "divider";
      key: string;
      questionLabel: string;
      questionPreview: string;
      questionMarks: string | null;
    }
  | {
      kind: "step";
      key: string;
      event: DictationEvent;
    };

export function ScriptPreviewCard({
  inSheet = false,
  onStepSelected,
}: ScriptPreviewCardProps) {
  const {
    isOnline,
    currentNoteId,
    rawText,
    timeline,
    currentIndex,
    prefs,
    isGeneratingScript,
    generateScriptAndVoiceForNote,
    jumpToIndex,
    switchTab,
  } = useStudyWhisper();

  const handleSelectStep = useCallback(
    (index: number) => {
      jumpToIndex(index, true);
      switchTab("study");
      onStepSelected?.();
    },
    [jumpToIndex, switchTab, onStepSelected],
  );

  const items = useMemo<SectionedScriptItem[]>(() => {
    const events = timeline?.events;
    if (!events || !events.length) return [];

    const qById = new Map<string, QuestionEntry>();
    for (const q of timeline.all_questions || []) {
      qById.set(q.question_id, q);
    }

    const result: SectionedScriptItem[] = [];
    let lastQId = "";

    for (const ev of events) {
      if (ev.question_id && ev.question_id !== lastQId) {
        lastQId = ev.question_id;
        const entry = qById.get(ev.question_id);
        result.push({
          kind: "divider",
          key: `div-${ev.question_id}-${ev.index}`,
          questionLabel: entry ? formatQTag(entry) : ev.question_label || ev.question_id,
          questionPreview: entry?.title_preview || "",
          questionMarks: entry?.marks ?? null,
        });
      }
      result.push({
        kind: "step",
        key: `${ev.id}-${ev.index}`,
        event: ev,
      });
    }

    return result;
  }, [timeline]);

  const totalSteps = timeline?.events?.length ?? 0;

  const listBody =
    totalSteps === 0 ? (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <ScrollText className="h-5 w-5" />
        </div>
        <p className="text-sm font-medium text-foreground">No dictation script yet</p>
        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
          Click Generate Script &amp; Voice to inspect every spoken cue, chunk, repeat, and writing
          pause.
        </p>
        {isOnline && rawText.trim() && (
          <Button
            size="sm"
            disabled={isGeneratingScript}
            onClick={() => void generateScriptAndVoiceForNote(currentNoteId || undefined)}
            className="mt-2 h-9 gap-1.5 rounded-xl px-4 text-xs font-semibold"
          >
            {isGeneratingScript ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>{isGeneratingScript ? "Generating..." : "Generate Script & Voice"}</span>
          </Button>
        )}
      </div>
    ) : (
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          inSheet ? "px-3 py-3" : "max-h-[520px] px-2 pb-2 lg:max-h-[calc(100vh-14rem)]",
        )}
      >
        <div className="space-y-1 pb-4">
          {items.map((item) => {
            if (item.kind === "divider") {
              return (
                <div
                  key={item.key}
                  className="mt-2.5 mb-1 flex items-center gap-2 rounded-lg bg-muted/65 px-2.5 py-1.5 first:mt-0"
                >
                  <span className="shrink-0 rounded-md bg-primary/12 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
                    {item.questionLabel}
                  </span>
                  {item.questionPreview && (
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground/85">
                      {item.questionPreview}
                    </span>
                  )}
                  {item.questionMarks && (
                    <span className="shrink-0 text-[10px] font-medium text-muted-foreground">
                      {item.questionMarks}
                    </span>
                  )}
                </div>
              );
            }

            const ev = item.event;
            return (
              <ScriptStepRow
                key={item.key}
                event={ev}
                isActive={ev.index === currentIndex}
                pauseSpeed={ev.kind === "pause" && ev.scalable_pause ? prefs.writingSpeed : 1}
                onSelect={handleSelectStep}
              />
            );
          })}
        </div>
      </div>
    );

  if (inSheet) {
    return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{listBody}</div>;
  }

  return (
    <Card className="apple-card flex flex-col gap-3 py-5">
      <CardHeader className="flex shrink-0 flex-row items-center justify-between gap-3 px-5 pb-0">
        <div className="flex min-w-0 items-center gap-2">
          <ScrollText className="h-4 w-4 shrink-0 text-primary" />
          <CardTitle className="truncate text-[15px] font-semibold tracking-tight text-foreground">
            Script Preview
          </CardTitle>
        </div>

        <Badge
          variant="secondary"
          className="px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
        >
          {totalSteps} {totalSteps === 1 ? "step" : "steps"}
        </Badge>
      </CardHeader>

      <CardContent className="flex min-h-0 flex-1 flex-col overflow-hidden px-3">
        {listBody}
      </CardContent>
    </Card>
  );
}
