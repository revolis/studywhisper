import { useState } from "react";
import { HardDrive, ShieldAlert, WifiOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStudyWhisper } from "@/context/StudyWhisperContext";

export function OfflineBanner() {
  const {
    isOnline,
    publicUnprotectedWarning,
    switchTab,
    closeNoteWorkspace,
    openSettingsSection,
  } = useStudyWhisper();
  const [warningDismissed, setWarningDismissed] = useState(false);

  const showOffline = !isOnline;
  const showSecurityWarning = publicUnprotectedWarning && !warningDismissed;

  if (!showOffline && !showSecurityWarning) return null;

  return (
    <>
      {showOffline && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-border bg-status-info/10 px-4 py-2 text-foreground"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-2.5 text-xs font-medium">
            <span className="inline-flex items-center gap-1.5 text-status-info">
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span>Offline Mode · Studying from School Pack</span>
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 rounded-full px-3 text-xs"
              onClick={() => {
                switchTab("prepare");
                closeNoteWorkspace();
              }}
            >
              <HardDrive className="h-3.5 w-3.5" />
              <span>School Packs</span>
            </Button>
          </div>
        </div>
      )}

      {showSecurityWarning && (
        <div
          role="alert"
          data-public-unprotected-banner
          className="border-b border-status-warning/30 bg-status-warning/10 px-4 py-2 text-foreground"
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-foreground">
              <ShieldAlert className="h-4 w-4 shrink-0 text-status-warning" />
              <span className="leading-snug">
                <strong className="font-semibold text-status-warning">PIN lock not set:</strong>{" "}
                Public URL is configured without <code className="font-mono text-[11px]">STUDYWHISPER_PIN</code>. Set a PIN before sharing or using paid cloud voices publicly.
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="h-7 rounded-full border-status-warning/40 bg-background/80 px-2.5 text-[11px] font-medium hover:bg-status-warning/15"
                onClick={() => openSettingsSection("storage")}
              >
                Settings
              </Button>
              <button
                type="button"
                onClick={() => setWarningDismissed(true)}
                aria-label="Dismiss PIN security warning"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-status-warning/15 hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
