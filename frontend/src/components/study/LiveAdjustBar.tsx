import { Hand, Loader2, Minus, Plus, SpellCheck2, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useStudyWhisper } from "@/context/StudyWhisperContext";

const REPEAT_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export function LiveAdjustBar() {
  const {
    isOnline,
    timeline,
    prefs,
    adjustPauseSpeed,
    changeLiveRepeatCount,
    toggleAdvanceMode,
    isSpellingChunk,
    spellCurrentChunk,
  } = useStudyWhisper();

  const isAutoMode = prefs.advanceMode === "auto";

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border/70 bg-muted/50 p-2 sm:gap-2.5 sm:p-2.5">
      {/* Control 1: Writing Speed Stepper */}
      <div
        className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5"
        role="group"
        aria-label="Writing pause pace"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="h-7 w-7 rounded-md"
          disabled={prefs.writingSpeed <= 0.5}
          onClick={() => adjustPauseSpeed(-0.1)}
          aria-label="Slower writing pace"
        >
          <Minus className="h-3.5 w-3.5" />
        </Button>
        <span
          className="min-w-[3.25rem] px-1.5 text-center text-xs font-semibold tabular-nums text-foreground"
          title="Writing pause speed multiplier"
        >
          {prefs.writingSpeed.toFixed(1)}x
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="h-7 w-7 rounded-md"
          disabled={prefs.writingSpeed >= 2.0}
          onClick={() => adjustPauseSpeed(0.1)}
          aria-label="Faster writing pace"
        >
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Control 2: Live Repeat Select (1x–10x synced with Prepare settings) */}
      <div className="inline-flex items-center gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Repeat</span>
        <Select
          value={String(prefs.chunkRepeatCount)}
          onValueChange={(value) => void changeLiveRepeatCount(Number(value))}
        >
          <SelectTrigger
            size="sm"
            className="h-8 w-[4.75rem] rounded-lg bg-card px-2.5 text-xs font-semibold tabular-nums"
            aria-label="Chunk repeat count"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="center">
            {REPEAT_COUNTS.map((count) => (
              <SelectItem key={count} value={String(count)} className="text-xs tabular-nums">
                {count}×
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Control 3: Advance Mode Toggle */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1.5 rounded-lg bg-card px-2.5 text-xs font-medium"
        onClick={toggleAdvanceMode}
        aria-label={isAutoMode ? "Advance mode: Auto-Timed. Click to switch to Tap-to-Next" : "Advance mode: Tap-to-Next. Click to switch to Auto-Timed"}
      >
        {isAutoMode ? (
          <>
            <Timer className="h-3.5 w-3.5 text-primary" />
            <span>Auto-Timed</span>
          </>
        ) : (
          <>
            <Hand className="h-3.5 w-3.5 text-status-info" />
            <span>Tap-to-Next</span>
          </>
        )}
      </Button>

      {/* Control 4: On-Demand "Spell It Out" */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-spell-chunk
        disabled={isSpellingChunk || !timeline || !isOnline}
        className="h-8 gap-1.5 rounded-lg bg-card px-2.5 text-xs font-medium"
        onClick={() => void spellCurrentChunk()}
        title={
          !isOnline
            ? "Spell It Out requires an internet connection"
            : "Spell out tricky words or acronyms in the current phrase"
        }
        aria-label="Spell out current phrase"
      >
        {isSpellingChunk ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        ) : (
          <SpellCheck2 className="h-3.5 w-3.5 text-primary" />
        )}
        <span>{isSpellingChunk ? "Spelling..." : "Spell"}</span>
      </Button>
    </div>
  );
}
