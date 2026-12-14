import { useState } from "react";
import { Timer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { clampPrepCooldownSec, formatPrepDurationLabel } from "@/lib/preferences";
import { cn } from "@/lib/utils";

const PREP_PRESETS: { label: string; sec: number; isDefault?: boolean }[] = [
  { label: "30s", sec: 30 },
  { label: "1m", sec: 60 },
  { label: "2m", sec: 120 },
  { label: "3m", sec: 180, isDefault: true },
  { label: "5m", sec: 300 },
];

export interface PrepCooldownControlProps {
  enabled: boolean;
  durationSec: number;
  onEnabledChange: (enabled: boolean) => void;
  onDurationChange: (sec: number) => void;
  idPrefix?: string;
}

export function PrepCooldownControl({
  enabled,
  durationSec,
  onEnabledChange,
  onDurationChange,
  idPrefix = "prepCooldown",
}: PrepCooldownControlProps) {
  const safeSec = clampPrepCooldownSec(durationSec);
  const derivedMin = Math.floor(safeSec / 60);
  const derivedSec = safeSec % 60;

  const [editingField, setEditingField] = useState<"min" | "sec" | null>(null);
  const [draftMin, setDraftMin] = useState(() => String(derivedMin));
  const [draftSec, setDraftSec] = useState(() => String(derivedSec));

  const displayMin = editingField === "min" ? draftMin : String(derivedMin);
  const displaySec = editingField === "sec" ? draftSec : String(derivedSec);

  const commitCustomParts = (nextMinStr: string, nextSecStr: string, finalize = false) => {
    const cleanMin = Math.max(0, Math.min(60, parseInt(nextMinStr.replace(/\D/g, ""), 10) || 0));
    const cleanSec = Math.max(0, Math.min(59, parseInt(nextSecStr.replace(/\D/g, ""), 10) || 0));
    const total = cleanMin * 60 + cleanSec;
    if (total >= 5) {
      onDurationChange(clampPrepCooldownSec(total));
    } else if (finalize) {
      onDurationChange(5);
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-muted/35 p-3.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className={cn(
              "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors",
              enabled
                ? "border-status-warning/40 bg-status-warning/15 text-status-warning"
                : "border-border bg-card text-muted-foreground",
            )}
          >
            <Timer className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Label
                htmlFor={`${idPrefix}Switch`}
                className="cursor-pointer text-xs font-semibold text-foreground"
              >
                Prep Countdown Timer
              </Label>
              {enabled ? (
                <Badge
                  variant="outline"
                  className="border-status-warning/40 bg-status-warning/10 px-1.5 py-0 text-[10px] font-semibold tabular-nums text-status-warning"
                >
                  {formatPrepDurationLabel(safeSec)}
                </Badge>
              ) : (
                <span className="text-[10px] font-medium text-muted-foreground">Off · Instant</span>
              )}
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              {enabled
                ? "Time to set your phone aside & ready pen and paper before dictation starts."
                : "Starts immediately. Turn ON for a 3-minute (or custom) prep countdown."}
            </p>
          </div>
        </div>

        <Switch
          id={`${idPrefix}Switch`}
          checked={enabled}
          onCheckedChange={onEnabledChange}
          aria-label="Toggle pre-start prep countdown timer"
        />
      </div>

      {enabled && (
        <div className="space-y-2.5 border-t border-border/70 pt-2.5">
          {/* Quick Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            {PREP_PRESETS.map((preset) => {
              const active = safeSec === preset.sec;
              return (
                <button
                  key={preset.sec}
                  type="button"
                  onClick={() => {
                    setEditingField(null);
                    onDurationChange(preset.sec);
                  }}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium tabular-nums transition-colors",
                    active
                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                      : "border-border bg-card text-foreground hover:bg-muted",
                  )}
                >
                  <span>{preset.label}</span>
                  {preset.isDefault && !active && (
                    <span className="text-[10px] text-muted-foreground">def</span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Custom Minutes & Seconds */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-medium text-muted-foreground">Custom:</span>
            <div className="flex items-center gap-1">
              <Input
                id={`${idPrefix}Min`}
                type="text"
                inputMode="numeric"
                value={displayMin}
                onFocus={() => {
                  setDraftMin(String(derivedMin));
                  setEditingField("min");
                }}
                onChange={(e) => {
                  const raw = e.target.value.replace(/\D/g, "").slice(0, 2);
                  setDraftMin(raw);
                  commitCustomParts(raw, String(derivedSec), false);
                }}
                onBlur={() => {
                  commitCustomParts(draftMin, String(derivedSec), true);
                  setEditingField(null);
                }}
                aria-label="Custom countdown minutes"
                className="h-8 w-14 rounded-lg bg-card px-2 text-center text-xs font-medium tabular-nums"
              />
              <span className="text-[11px] text-muted-foreground">min</span>
            </div>

            <div className="flex items-center gap-1">
              <Input
                id={`${idPrefix}Sec`}
                type="text"
                inputMode="numeric"
                value={displaySec}
                onFocus={() => {
                  setDraftSec(String(derivedSec));
                  setEditingField("sec");
                }}
                onChange={(e) => {
                  const raw = e.target.value.replace(/\D/g, "").slice(0, 2);
                  setDraftSec(raw);
                  commitCustomParts(String(derivedMin), raw, false);
                }}
                onBlur={() => {
                  commitCustomParts(String(derivedMin), draftSec, true);
                  setEditingField(null);
                }}
                aria-label="Custom countdown seconds"
                className="h-8 w-14 rounded-lg bg-card px-2 text-center text-xs font-medium tabular-nums"
              />
              <span className="text-[11px] text-muted-foreground">sec</span>
            </div>

            <span className="text-[11px] text-muted-foreground">
              (min 5s · can skip anytime)
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
