import { AudioLines } from "lucide-react";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import type { RingTone } from "@/types/studywhisper";

const RING_RADIUS = 52;
const CIRCUMFERENCE = 326.72;

const TONE_COLORS: Record<RingTone, string> = {
  primary: "var(--primary)",
  success: "var(--status-success)",
  info: "var(--status-info)",
  warning: "var(--status-warning)",
  destructive: "var(--destructive)",
};

export function PhaseRing() {
  const { ringState } = useStudyWhisper();

  const clampedFraction = Math.max(0, Math.min(1, Number.isFinite(ringState.fraction) ? ringState.fraction : 1));
  const dashOffset = CIRCUMFERENCE * (1 - clampedFraction);
  const strokeColor = TONE_COLORS[ringState.tone] || TONE_COLORS.primary;
  const isSpeakingSymbol = ringState.timerText === "♪";

  return (
    <div
      className="relative mx-auto flex h-32 w-32 items-center justify-center"
      aria-label={`${ringState.statusText}: ${isSpeakingSymbol ? "Speaking" : ringState.timerText}`}
    >
      <svg
        width="128"
        height="128"
        viewBox="0 0 120 120"
        className="h-32 w-32 -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="60"
          cy="60"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="6"
          className="stroke-muted"
        />
        <circle
          cx="60"
          cy="60"
          r={RING_RADIUS}
          fill="none"
          stroke={strokeColor}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset,stroke] duration-150 ease-linear"
        />
      </svg>

      <div className="absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
        {isSpeakingSymbol ? (
          <div className="flex h-7 items-center justify-center">
            <AudioLines className="h-6 w-6" style={{ color: strokeColor }} aria-hidden="true" />
            <span className="sr-only">Speaking</span>
          </div>
        ) : (
          <span className="text-2xl font-semibold leading-none tracking-tight tabular-nums text-foreground">
            {ringState.timerText}
          </span>
        )}
        <span className="mt-1.5 max-w-[96px] truncate text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {ringState.statusText}
        </span>
      </div>
    </div>
  );
}
