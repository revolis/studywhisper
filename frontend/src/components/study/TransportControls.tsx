import { Pause, Play, RotateCcw, SkipBack, SkipForward, StepForward } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { cn } from "@/lib/utils";

export function TransportControls() {
  const {
    timeline,
    currentIndex,
    isPlaying,
    waitingForTap,
    prepCountdownActive,
    isBetweenQuestionPause,
    prefs,
    unlockMobileAudio,
    togglePlayPause,
    advanceManualTap,
    skipBetweenQuestionPause,
    repeatCurrentChunk,
    repeatCurrentChunkSlow,
    skipToNextChunk,
    prevSentence,
  } = useStudyWhisper();

  const hasEvents = Boolean(timeline && timeline.events.length > 0);
  const showPauseIcon = isPlaying && !waitingForTap;
  const playLabel = prepCountdownActive
    ? "Cancel"
    : showPauseIcon
      ? "Pause"
      : currentIndex > 0 || waitingForTap
        ? "Resume"
        : "Play";
  const showNextChunkPill =
    !prepCountdownActive &&
    (waitingForTap || isBetweenQuestionPause || prefs.advanceMode === "manual");

  return (
    <div className="space-y-3">
      {/* Centered Circular Apple Media Transport Cluster (C1) */}
      <div className="flex items-start justify-center gap-2.5 sm:gap-5">
        {/* Previous Sentence */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-14 items-center justify-center">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!hasEvents || prepCountdownActive}
              className="h-10 w-10 rounded-full text-foreground hover:bg-muted active:scale-95 transition-transform sm:h-11 sm:w-11"
              onClick={() => {
                unlockMobileAudio();
                prevSentence();
              }}
              aria-label="Previous sentence"
            >
              <SkipBack className="h-4.5 w-4.5 sm:h-5 sm:w-5" />
            </Button>
          </div>
          <span className="text-[11px] font-medium text-muted-foreground">Sentence</span>
        </div>

        {/* Repeat Current Chunk */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-14 items-center justify-center">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              disabled={!hasEvents || prepCountdownActive}
              className="h-10 w-10 rounded-full active:scale-95 transition-transform sm:h-11 sm:w-11"
              onClick={() => {
                unlockMobileAudio();
                repeatCurrentChunk();
              }}
              aria-label="Repeat current chunk"
            >
              <RotateCcw className="h-4.5 w-4.5 sm:h-5 sm:w-5" />
            </Button>
          </div>
          <span className="text-[11px] font-medium text-muted-foreground">Repeat</span>
        </div>

        {/* Primary Centerpiece Play / Pause */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-14 items-center justify-center">
            <Button
              type="button"
              variant="default"
              size="icon"
              className="h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 active:scale-95 transition-transform"
              onClick={() => {
                unlockMobileAudio();
                togglePlayPause();
              }}
              aria-label={playLabel}
            >
              {showPauseIcon ? (
                <Pause className="h-6 w-6 fill-current" />
              ) : (
                <Play className="h-6 w-6 translate-x-0.5 fill-current" />
              )}
            </Button>
          </div>
          <span className="text-[11px] font-medium text-foreground">{playLabel}</span>
        </div>

        {/* Slow Repeat (0.75x) */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-14 items-center justify-center">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              disabled={!hasEvents || prepCountdownActive}
              data-slow-repeat-btn
              className="h-10 w-10 rounded-full text-[11px] font-semibold tabular-nums active:scale-95 transition-transform sm:h-11 sm:w-11 sm:text-xs"
              onClick={() => {
                unlockMobileAudio();
                repeatCurrentChunkSlow();
              }}
              aria-label="Slow repeat current chunk at 0.75x speed"
              title="Slow repeat current chunk at 0.75× (100% offline)"
            >
              0.75×
            </Button>
          </div>
          <span className="text-[11px] font-medium text-muted-foreground">Slow</span>
        </div>

        {/* Skip to Next Chunk */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex h-14 items-center justify-center">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              disabled={!hasEvents || prepCountdownActive}
              className="h-10 w-10 rounded-full active:scale-95 transition-transform sm:h-11 sm:w-11"
              onClick={() => {
                unlockMobileAudio();
                skipToNextChunk();
              }}
              aria-label="Skip to next chunk"
            >
              <SkipForward className="h-4.5 w-4.5 sm:h-5 sm:w-5" />
            </Button>
          </div>
          <span className="text-[11px] font-medium text-muted-foreground">Skip</span>
        </div>
      </div>

      {/* Conditional Next Chunk / Next Question Pill */}
      {showNextChunkPill && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!hasEvents}
            className={cn(
              "h-9 gap-1.5 rounded-full px-4 text-xs font-medium active:scale-95 transition-all",
              waitingForTap &&
                "bg-status-info/15 text-foreground ring-2 ring-status-info/45 hover:bg-status-info/25",
            )}
            onClick={() => {
              unlockMobileAudio();
              if (isBetweenQuestionPause) {
                skipBetweenQuestionPause();
              } else if (waitingForTap) {
                advanceManualTap();
              } else {
                skipToNextChunk();
              }
            }}
          >
            <StepForward className="h-4 w-4" />
            <span>
              {isBetweenQuestionPause
                ? "Tap for Next Question"
                : waitingForTap
                  ? "Tap for Next Chunk"
                  : "Next Chunk"}
            </span>
          </Button>
        </div>
      )}
    </div>
  );
}
