import { useState } from "react";
import { Clock, Eye, EyeOff, FastForward, Play, Plus, Smartphone, Timer, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Toggle } from "@/components/ui/toggle";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { formatCountdownClock, formatPrepDurationLabel } from "@/lib/preferences";
import { formatDurationExact } from "@/lib/questions";
import { cn } from "@/lib/utils";
import { PrepCooldownControl } from "@/components/modals/PrepCooldownControl";
import { LiveAdjustBar } from "./LiveAdjustBar";
import { PhaseRing } from "./PhaseRing";
import { PlayerQuestionBar } from "./PlayerQuestionBar";
import { TransportControls } from "./TransportControls";

export function StudyPlayerView() {
  const {
    isOnline,
    remoteConnected,
    activeOfflinePack,
    timeline,
    allQuestions,
    activeQuestions,
    currentIndex,
    playerTiming,
    isPlaying,
    prepCountdownActive,
    prepCountdownRemainingSec,
    skipPrepCountdown,
    cancelPrepCountdown,
    isInWritingPause,
    isBetweenQuestionPause,
    skipBetweenQuestionPause,
    extendCurrentPause,
    prefs,
    updatePrefs,
    eyesFreeHidden,
    toggleEyesFreeHidden,
    autoplayBlocked,
    dismissAutoplayBanner,
    currentPhrase,
    upcomingPreview,
    currentContextLabel,
    unlockMobileAudio,
    startOrResume,
    jumpToIndex,
    openBlindOverlay,
  } = useStudyWhisper();

  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [prepDrawerOpen, setPrepDrawerOpen] = useState(false);

  const totalEvents = timeline?.events.length ?? 0;
  const maxIndex = Math.max(0, totalEvents - 1);
  const effectiveIndex = scrubValue !== null ? Math.min(scrubValue, maxIndex) : Math.min(currentIndex, maxIndex);
  const stepCounterText = totalEvents > 0 ? `${effectiveIndex + 1} / ${totalEvents}` : "0 / 0";
  const effectiveRemainingSec =
    scrubValue !== null
      ? playerTiming.getRemainingAt(effectiveIndex, 0)
      : playerTiming.remainingSec;

  // Remote / Offline status telemetry pill
  const statusPill = !isOnline
    ? {
        dotClass: activeOfflinePack ? "bg-status-success" : "bg-status-warning",
        label: activeOfflinePack ? "Offline Pack" : "Offline",
      }
    : remoteConnected
      ? {
          dotClass: "bg-status-success",
          label: "Shortcut Ready",
        }
      : {
          dotClass: "bg-status-warning",
          label: "Reconnecting",
        };

  return (
    <div className="mx-auto max-w-2xl">
      <section
        className="apple-card space-y-4 p-4 sm:space-y-6 sm:p-8"
        aria-label="Eyes-Free Study Player"
      >
        {/* Quiet Top Meta Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            <Badge
              variant="secondary"
              className="max-w-[140px] truncate px-2 py-0.5 text-[11px] font-medium sm:max-w-[240px] sm:px-2.5 sm:text-xs"
            >
              {currentContextLabel || "Ready to study"}
            </Badge>

            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground sm:px-2.5"
              title={
                !isOnline
                  ? activeOfflinePack
                    ? "Zero-signal offline School Pack active"
                    : "Offline — open a School Pack from Library"
                  : remoteConnected
                    ? "Apple Shortcuts & Remote Control connected"
                    : "Reconnecting to Apple Shortcuts remote stream"
              }
            >
              <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", statusPill.dotClass)} />
              <span>{statusPill.label}</span>
            </span>

            {!prepCountdownActive && (
              <button
                type="button"
                onClick={() => setPrepDrawerOpen((open) => !open)}
                aria-expanded={prepDrawerOpen}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors",
                  prefs.prepCooldownEnabled
                    ? "border-status-warning/35 bg-status-warning/10 text-status-warning hover:bg-status-warning/20"
                    : "border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                title="Configure pre-start prep countdown timer"
              >
                <Timer className="h-3 w-3 shrink-0" />
                <span>
                  {prefs.prepCooldownEnabled
                    ? `Prep ${formatPrepDurationLabel(prefs.prepCooldownSec)}`
                    : "Prep Off"}
                </span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="hidden px-1.5 text-xs font-medium tabular-nums text-muted-foreground sm:inline">
              {stepCounterText}
            </span>

            <Toggle
              variant="outline"
              size="sm"
              pressed={eyesFreeHidden}
              onPressedChange={toggleEyesFreeHidden}
              className="h-8 gap-1.5 rounded-lg px-2 text-xs font-medium sm:px-2.5"
              aria-label={eyesFreeHidden ? "Show phrase text" : "Hide phrase text"}
            >
              {eyesFreeHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              <span>{eyesFreeHidden ? "Show Text" : "Hide Text"}</span>
            </Toggle>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-2 text-xs font-medium sm:px-2.5"
              onClick={() => {
                unlockMobileAudio();
                openBlindOverlay();
              }}
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span>Blind Pad</span>
            </Button>
          </div>
        </div>

        {/* Inline Prep Countdown Configuration Drawer */}
        {prepDrawerOpen && !prepCountdownActive && (
          <PrepCooldownControl
            idPrefix="playerPrep"
            enabled={prefs.prepCooldownEnabled}
            durationSec={prefs.prepCooldownSec}
            onEnabledChange={(checked) => updatePrefs({ prepCooldownEnabled: checked })}
            onDurationChange={(sec) => updatePrefs({ prepCooldownSec: sec })}
          />
        )}

        {/* Conditional iOS Autoplay Gesture Banner */}
        {autoplayBlocked && (
          <button
            type="button"
            onClick={() => {
              unlockMobileAudio();
              dismissAutoplayBanner();
              void startOrResume();
            }}
            className="flex w-full cursor-pointer items-center justify-center gap-3 rounded-xl bg-primary px-4 py-3.5 text-left text-primary-foreground shadow-sm transition-transform hover:bg-primary/95 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20">
              <Play className="h-4 w-4 translate-x-0.5 fill-current" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-tight">
                Tap Anywhere to Start Dictation
              </span>
              <span className="mt-0.5 block text-xs text-primary-foreground/85">
                Unlocks iPhone AirPods, Lock Screen &amp; Dynamic Island audio
              </span>
            </span>
          </button>
        )}

        {/* Active Pre-Start Prep Countdown Banner (Set phone aside & ready pen/paper) */}
        {prepCountdownActive && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-3 rounded-xl border border-status-warning/40 bg-status-warning/10 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-status-warning/20 text-status-warning">
                <Timer className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight text-foreground tabular-nums">
                  Starting in {formatCountdownClock(prepCountdownRemainingSec)}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Set your phone aside and ready your pen &amp; paper.
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 rounded-xl px-2.5 text-xs font-medium"
                onClick={() => cancelPrepCountdown()}
              >
                <X className="h-3.5 w-3.5" />
                <span>Cancel</span>
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 rounded-xl px-3 text-xs font-semibold"
                onClick={() => {
                  unlockMobileAudio();
                  skipPrepCountdown();
                }}
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Start Now</span>
              </Button>
            </div>
          </div>
        )}

        {/* Question Quick-Jump Bar (multi-question sets only) */}
        {allQuestions.length >= 2 && <PlayerQuestionBar />}

        {/* Centered 128px SVG Phase Ring + Live Contextual Pause Actions */}
        <div className="space-y-2.5 pt-1">
          <PhaseRing />

          {(isInWritingPause || isBetweenQuestionPause) && (
            <div className="flex items-center justify-center gap-2">
              {isInWritingPause && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-extend-pause-btn
                  className="h-8 gap-1 rounded-full border-status-success/40 bg-status-success/10 px-3 text-xs font-semibold text-status-success hover:bg-status-success/20 hover:text-status-success active:scale-95 transition-transform"
                  onClick={() => extendCurrentPause(5)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>+5s Write Time</span>
                </Button>
              )}
              {isBetweenQuestionPause && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-skip-breather-btn
                  className="h-8 gap-1.5 rounded-full border-status-warning/40 bg-status-warning/10 px-3.5 text-xs font-semibold text-status-warning hover:bg-status-warning/20 hover:text-status-warning active:scale-95 transition-transform"
                  onClick={() => {
                    unlockMobileAudio();
                    skipBetweenQuestionPause();
                  }}
                >
                  <FastForward className="h-3.5 w-3.5" />
                  <span>Skip Breather</span>
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Active Phrase Stage & Quiet Up-Next Preview */}
        <div className="space-y-2">
          <div
            className={cn(
              "flex min-h-[88px] items-center justify-center px-2 text-center text-xl font-semibold leading-relaxed tracking-tight text-foreground transition-all duration-200 sm:text-2xl",
              eyesFreeHidden && !prepCountdownActive && "select-none opacity-20 blur-md",
            )}
            aria-hidden={eyesFreeHidden && !prepCountdownActive}
          >
            <p className="max-w-xl break-words">
              {prepCountdownActive
                ? "Put your phone aside & ready pen and paper"
                : currentPhrase}
            </p>
          </div>

          <p
            className={cn(
              "min-h-[20px] truncate px-4 text-center text-xs text-muted-foreground transition-all duration-200",
              eyesFreeHidden && !prepCountdownActive && "select-none opacity-20 blur-sm",
            )}
            aria-hidden={eyesFreeHidden && !prepCountdownActive}
          >
            {prepCountdownActive ? `Up first: ${currentPhrase}` : upcomingPreview}
          </p>
        </div>

        {/* Interactive Timeline Scrubber */}
        <div className="space-y-1.5 px-1">
          <Slider
            min={0}
            max={maxIndex}
            step={1}
            value={[effectiveIndex]}
            disabled={totalEvents <= 1}
            onValueChange={(vals) => {
              if (vals.length > 0) setScrubValue(vals[0]);
            }}
            onValueCommit={(vals) => {
              setScrubValue(null);
              if (vals.length > 0) {
                jumpToIndex(vals[0], isPlaying);
              }
            }}
            aria-label="Dictation timeline position"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span>{totalEvents > 0 ? `Step ${effectiveIndex + 1} / ${totalEvents}` : "No script loaded"}</span>
              {playerTiming.isSubsetQueue && (
                <span
                  data-player-queue-scope
                  className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                >
                  {activeQuestions.length} of {allQuestions.length} Qs
                </span>
              )}
            </span>
            {totalEvents > 0 && playerTiming.totalSec > 0 ? (
              <span
                data-player-time-summary
                className="inline-flex items-center gap-1.5 font-medium"
                aria-label={`${formatDurationExact(effectiveRemainingSec)} remaining out of ${formatDurationExact(playerTiming.totalSec)} total`}
              >
                <Clock className="h-3 w-3 shrink-0 text-primary/80" aria-hidden="true" />
                <span data-player-remaining className="text-foreground">
                  {formatDurationExact(effectiveRemainingSec)} left
                </span>
                <span className="text-muted-foreground/55" aria-hidden="true">
                  ·
                </span>
                <span data-player-total className="text-muted-foreground">
                  {formatDurationExact(playerTiming.totalSec)} total
                </span>
              </span>
            ) : (
              <span>—</span>
            )}
          </div>
        </div>

        {/* Circular Apple Media Transport Cluster */}
        <TransportControls />

        {/* Live Pace, Repeat, Advance Mode & Spell Bar */}
        <LiveAdjustBar />

        {/* Desktop-Only Keyboard Shortcut Hint */}
        <div className="hidden flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-muted-foreground sm:flex">
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              Space
            </kbd>
            Play/Pause
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              R
            </kbd>
            Repeat
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              ←
            </kbd>
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              →
            </kbd>
            Prev / Next
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              ↑
            </kbd>
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              ↓
            </kbd>
            Pace
          </span>
          {allQuestions.length >= 2 && (
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                G
              </kbd>
              Jump Q#
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
