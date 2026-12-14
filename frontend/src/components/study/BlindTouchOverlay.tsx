import { useCallback, useEffect, useRef, type TouchEvent } from "react";
import { AudioLines, Compass, FastForward, Play, Plus, RotateCcw, SkipForward, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { playSoftFeedbackClick } from "@/lib/audioEngine";
import { formatDurationExact, formatQTag } from "@/lib/questions";
import { cn } from "@/lib/utils";

const DOUBLE_TAP_WINDOW_MS = 230;
const SWIPE_THRESHOLD_PX = 65;

export function BlindTouchOverlay() {
  const {
    blindOverlayOpen,
    closeBlindOverlay,
    jumpDialogOpen,
    setJumpDialogOpen,
    timeline,
    allQuestions,
    currentIndex,
    playerTiming,
    currentQuestionInfo,
    flaggedQuestionIds,
    toggleFlagQuestion,
    isPlaying,
    waitingForTap,
    autoplayBlocked,
    dismissAutoplayBanner,
    startOrResume,
    prepCountdownActive,
    skipPrepCountdown,
    cancelPrepCountdown,
    isInWritingPause,
    isBetweenQuestionPause,
    skipBetweenQuestionPause,
    extendCurrentPause,
    blindStatusText,
    ringState,
    unlockMobileAudio,
    togglePlayPause,
    advanceManualTap,
    repeatCurrentChunk,
    repeatCurrentChunkSlow,
    skipToNextChunk,
    prevSentence,
  } = useStudyWhisper();

  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapTimeRef = useRef<number>(0);
  const singleTapTimerRef = useRef<number | null>(null);
  const lastTouchEndTimeRef = useRef<number>(0);

  // Lock background page scroll and support Escape key while Blind Overlay is open
  useEffect(() => {
    if (!blindOverlayOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !jumpDialogOpen) {
        closeBlindOverlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
    };
  }, [blindOverlayOpen, jumpDialogOpen, closeBlindOverlay]);

  const handleCanvasTap = useCallback(() => {
    unlockMobileAudio();

    // Never cancel prep countdown on an accidental canvas tap — explicit Cancel / Start Now buttons below control it
    if (prepCountdownActive) {
      return;
    }

    // If iOS blocked autoplay when launching Blind Mode via shortcut, 1 tap unlocks and starts immediately
    if (autoplayBlocked) {
      playSoftFeedbackClick();
      dismissAutoplayBanner();
      void startOrResume();
      return;
    }

    const now = Date.now();
    // Double tap within 230ms -> Repeat current chunk
    if (now - lastTapTimeRef.current < DOUBLE_TAP_WINDOW_MS) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapTimeRef.current = 0;
      playSoftFeedbackClick();
      repeatCurrentChunk();
      return;
    }

    lastTapTimeRef.current = now;

    // Zero-lag immediate Pause when actively playing (if user follows up with a 2nd tap <230ms, Repeat still fires cleanly!)
    if (isPlaying && !waitingForTap && !isBetweenQuestionPause) {
      playSoftFeedbackClick();
      togglePlayPause();
      return;
    }

    // Zero-lag immediate advance when waiting for tap or during inter-question breather
    if (waitingForTap || isBetweenQuestionPause) {
      playSoftFeedbackClick();
      if (isBetweenQuestionPause) skipBetweenQuestionPause();
      else advanceManualTap();
      return;
    }

    // When paused, brief 230ms disambiguation so double-tap repeats without starting playback twice
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      playSoftFeedbackClick();
      togglePlayPause();
    }, DOUBLE_TAP_WINDOW_MS);
  }, [
    prepCountdownActive,
    autoplayBlocked,
    dismissAutoplayBanner,
    startOrResume,
    isPlaying,
    waitingForTap,
    isBetweenQuestionPause,
    skipBetweenQuestionPause,
    advanceManualTap,
    unlockMobileAudio,
    repeatCurrentChunk,
    togglePlayPause,
  ]);

  const handleTouchStart = useCallback((e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  }, []);

  const handleTouchEnd = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      lastTouchEndTimeRef.current = Date.now();
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (!start || e.changedTouches.length === 0) {
        handleCanvasTap();
        return;
      }

      const endTouch = e.changedTouches[0];
      const dx = endTouch.clientX - start.x;
      const dy = endTouch.clientY - start.y;

      if (!prepCountdownActive && Math.abs(dx) > SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
        unlockMobileAudio();
        if (singleTapTimerRef.current !== null) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapTimeRef.current = 0;
        playSoftFeedbackClick();
        if (dx < 0) {
          // Swipe Left -> Next chunk / advance breather
          if (isBetweenQuestionPause) skipBetweenQuestionPause();
          else if (waitingForTap) advanceManualTap();
          else skipToNextChunk();
        } else {
          // Swipe Right -> Previous sentence
          prevSentence();
        }
        return;
      }

      // Swipe Up -> Slow Repeat (0.75x)
      if (!prepCountdownActive && dy < -SWIPE_THRESHOLD_PX && Math.abs(dy) > Math.abs(dx)) {
        unlockMobileAudio();
        if (singleTapTimerRef.current !== null) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapTimeRef.current = 0;
        playSoftFeedbackClick();
        repeatCurrentChunkSlow();
        return;
      }

      handleCanvasTap();
    },
    [
      prepCountdownActive,
      handleCanvasTap,
      unlockMobileAudio,
      isBetweenQuestionPause,
      skipBetweenQuestionPause,
      waitingForTap,
      advanceManualTap,
      skipToNextChunk,
      prevSentence,
      repeatCurrentChunkSlow,
    ],
  );

  const handleMouseClick = useCallback(() => {
    // Ignore synthetic click dispatched right after a touch gesture on mobile Safari/Chrome
    if (Date.now() - lastTouchEndTimeRef.current < 450) return;
    handleCanvasTap();
  }, [handleCanvasTap]);

  if (!blindOverlayOpen) {
    return null;
  }

  const totalEvents = timeline?.events.length ?? 0;
  const stepLabel = totalEvents > 0 ? `${Math.min(currentIndex + 1, totalEvents)} / ${totalEvents}` : "0 / 0";
  const currentQId = currentQuestionInfo.qId || currentQuestionInfo.entry?.question_id || "";
  const isCurrentFlagged = Boolean(currentQId && flaggedQuestionIds.has(currentQId));
  const questionTag =
    allQuestions.length >= 2 && currentQuestionInfo.entry
      ? formatQTag(currentQuestionInfo.entry)
      : "";
  const isSpeakingSymbol = ringState.timerText === "♪";

  const timerToneClass =
    ringState.tone === "success"
      ? "text-status-success"
      : ringState.tone === "info"
        ? "text-status-info"
        : ringState.tone === "warning"
          ? "text-status-warning"
          : ringState.tone === "destructive"
            ? "text-destructive"
            : "text-white/85";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Blind Touch Pad"
      className="fixed inset-0 z-[100] flex touch-manipulation select-none flex-col justify-between bg-black px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] text-white"
    >
      {/* Top Bar: Step Counter, Flag Q, Conditional Jump Q# (opens z-[120] JumpQuestionDialog above), Exit */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-medium tabular-nums text-white/90">
          {questionTag && (
            <>
              <span className="font-semibold text-white">{questionTag}</span>
              <span className="text-white/40">·</span>
            </>
          )}
          <span className="truncate">{stepLabel}</span>
          {totalEvents > 0 && playerTiming.totalSec > 0 && (
            <>
              <span className="hidden text-white/40 sm:inline">·</span>
              <span className="hidden text-white/80 sm:inline">
                {formatDurationExact(playerTiming.remainingSec)} left
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {currentQId && allQuestions.length >= 2 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-pressed={isCurrentFlagged}
              aria-label={isCurrentFlagged ? "Unflag current question" : "Flag current question"}
              className={cn(
                "h-10 w-10 rounded-full border text-white active:scale-95 transition-transform",
                isCurrentFlagged
                  ? "border-status-warning/60 bg-status-warning/25 text-status-warning hover:bg-status-warning/35 hover:text-status-warning"
                  : "border-white/20 bg-white/10 hover:bg-white/20 hover:text-white",
              )}
              onClick={(e) => {
                e.stopPropagation();
                playSoftFeedbackClick();
                toggleFlagQuestion(currentQId);
              }}
            >
              <Star className={cn("h-4 w-4", isCurrentFlagged && "fill-status-warning")} />
            </Button>
          )}

          {allQuestions.length >= 2 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-10 gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 text-xs font-medium text-white hover:bg-white/20 hover:text-white active:scale-95 transition-transform sm:px-3.5"
              onClick={(e) => {
                e.stopPropagation();
                setJumpDialogOpen(true);
              }}
            >
              <Compass className="h-4 w-4" />
              <span>Jump Q#</span>
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 text-xs font-medium text-white hover:bg-white/20 hover:text-white active:scale-95 transition-transform sm:px-3.5"
            onClick={(e) => {
              e.stopPropagation();
              closeBlindOverlay();
            }}
            aria-label="Exit Blind Touch Pad"
          >
            <X className="h-4 w-4" />
            <span>Exit</span>
          </Button>
        </div>
      </div>

      {/* Center Touch Canvas */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Touch pad: tap to play or pause, double tap to repeat, swipe left for next, swipe right for previous sentence, swipe up for slow repeat"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onClick={handleMouseClick}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !prepCountdownActive) {
            e.preventDefault();
            unlockMobileAudio();
            playSoftFeedbackClick();
            togglePlayPause();
          }
        }}
        className="flex flex-1 cursor-pointer flex-col items-center justify-center px-4 text-center outline-none"
      >
        {autoplayBlocked ? (
          <Button
            type="button"
            size="lg"
            className="h-14 gap-2.5 rounded-2xl bg-primary px-6 text-base font-semibold text-primary-foreground shadow-md hover:bg-primary/90 active:scale-[0.98]"
            onClick={(e) => {
              e.stopPropagation();
              unlockMobileAudio();
              playSoftFeedbackClick();
              dismissAutoplayBanner();
              void startOrResume();
            }}
          >
            <Play className="h-5 w-5 translate-x-0.5 fill-current" />
            <span>Tap to Start Audio</span>
          </Button>
        ) : (
          <>
            <span className="text-xs font-medium uppercase tracking-[0.18em] text-white/45">
              {ringState.statusText}
            </span>

            <p className="mt-3 max-w-md text-2xl font-semibold tracking-tight text-white/90 sm:text-3xl">
              {blindStatusText}
            </p>

            <div className="mt-6 flex min-h-[64px] items-center justify-center">
              {isSpeakingSymbol ? (
                <AudioLines className="h-12 w-12 text-primary" aria-hidden="true" />
              ) : (
                <span
                  className={cn(
                    "text-5xl font-light tracking-tight tabular-nums sm:text-6xl",
                    timerToneClass,
                  )}
                >
                  {ringState.timerText}
                </span>
              )}
            </div>
          </>
        )}

        <p className="mt-8 max-w-xs text-xs leading-relaxed text-white/35">
          {prepCountdownActive
            ? "Prep countdown active · Tap Start Now below to begin immediately"
            : autoplayBlocked
              ? "iPhone requires one tap to unlock Lock Screen & AirPods audio"
              : "Tap: Play / Pause · Double-tap: Repeat · Swipe ← Next · → Prev · ↑ 0.75× Slow"}
        </p>
      </div>

      {/* Bottom Thumb-Friendly Action Bar */}
      <div className="space-y-2.5 pt-4">
        {isInWritingPause && !prepCountdownActive && (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-10 gap-1.5 rounded-full border border-status-success/40 bg-status-success/15 px-4 text-xs font-semibold text-status-success hover:bg-status-success/25 hover:text-status-success active:scale-95 transition-transform"
              onClick={(e) => {
                e.stopPropagation();
                playSoftFeedbackClick();
                extendCurrentPause(5);
              }}
            >
              <Plus className="h-4 w-4" />
              <span>+5s Write Time</span>
            </Button>
          </div>
        )}

        {prepCountdownActive ? (
          <div className="grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="ghost"
              className="h-14 gap-2 rounded-2xl border border-white/15 bg-white/[0.08] text-base font-medium text-white hover:bg-white/15 hover:text-white active:scale-[0.98] transition-transform"
              onClick={(e) => {
                e.stopPropagation();
                playSoftFeedbackClick();
                cancelPrepCountdown();
              }}
            >
              <X className="h-5 w-5" />
              <span>Cancel</span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              className="h-14 gap-2 rounded-2xl border border-primary/50 bg-primary text-base font-semibold text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground active:scale-[0.98] transition-transform"
              onClick={(e) => {
                e.stopPropagation();
                unlockMobileAudio();
                playSoftFeedbackClick();
                skipPrepCountdown();
              }}
            >
              <Play className="h-5 w-5 fill-current" />
              <span>Start Now</span>
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="ghost"
              className="h-14 gap-2 rounded-2xl border border-white/15 bg-white/[0.08] text-base font-medium text-white hover:bg-white/15 hover:text-white active:scale-[0.98] transition-transform"
              onClick={(e) => {
                e.stopPropagation();
                unlockMobileAudio();
                playSoftFeedbackClick();
                repeatCurrentChunk();
              }}
            >
              <RotateCcw className="h-5 w-5" />
              <span>Repeat</span>
            </Button>

            <Button
              type="button"
              variant="ghost"
              className="h-14 gap-2 rounded-2xl border border-white/15 bg-white/[0.08] text-base font-medium text-white hover:bg-white/15 hover:text-white active:scale-[0.98] transition-transform"
              onClick={(e) => {
                e.stopPropagation();
                unlockMobileAudio();
                playSoftFeedbackClick();
                if (isBetweenQuestionPause) {
                  skipBetweenQuestionPause();
                } else if (waitingForTap) {
                  advanceManualTap();
                } else {
                  skipToNextChunk();
                }
              }}
            >
              {isBetweenQuestionPause ? (
                <>
                  <FastForward className="h-5 w-5" />
                  <span>Next Q</span>
                </>
              ) : (
                <>
                  <SkipForward className="h-5 w-5" />
                  <span>Next</span>
                </>
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
