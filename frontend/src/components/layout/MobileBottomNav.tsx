import { Button } from "@ui-sdk/react/button";
import { FileText, Headphones, Settings } from "lucide-react";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { cn } from "@/lib/utils";
import type { AppTab } from "@/types/studywhisper";

const MOBILE_TABS: { id: AppTab; label: string; icon: typeof FileText }[] = [
  { id: "prepare", label: "Notes", icon: FileText },
  { id: "study", label: "Player", icon: Headphones },
  { id: "settings", label: "Settings", icon: Settings },
];

export function MobileBottomNav() {
  const {
    activeTab,
    switchTab,
    openedNoteId,
    closeNoteWorkspace,
    isPlaying,
    publicUnprotectedWarning,
    prefs,
    providerStatus,
  } = useStudyWhisper();

  const activePaidProviderUnconfigured =
    prefs.provider !== "edge" &&
    Object.keys(providerStatus).length > 0 &&
    providerStatus[prefs.provider]?.configured === false;
  const showSettingsAlert = publicUnprotectedWarning || activePaidProviderUnconfigured;

  const activeIdx = Math.max(
    0,
    MOBILE_TABS.findIndex((t) => t.id === activeTab),
  );

  return (
    <nav
      role="tablist"
      aria-label="Primary Navigation"
      data-mobile-dock
      className="liquid-glass-dock fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-40 w-[min(calc(100%-1.5rem),340px)] rounded-full p-1.5 md:hidden"
    >
      {/* Inner 3-column track with smooth spring-sliding Liquid Glass active capsule */}
      <div className="relative grid grid-cols-3 items-center">
        <span
          aria-hidden="true"
          data-dock-indicator
          className="liquid-dock-indicator pointer-events-none absolute inset-y-0 left-0 w-1/3 rounded-full"
          style={{
            transform: `translate3d(${activeIdx * 100}%, 0, 0)`,
          }}
        />

        {MOBILE_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          const showLiveDot = tab.id === "study" && isPlaying;
          const showAlertBadge = tab.id === "settings" && showSettingsAlert;

          return (
            <Button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-dock-tab={tab.id}
              onClick={() => {
                if (tab.id === "prepare" && activeTab === "prepare" && openedNoteId !== null) {
                  closeNoteWorkspace();
                } else {
                  switchTab(tab.id);
                }
              }}
              className={cn(
                "liquid-dock-tab z-10 cursor-pointer select-none outline-none transition-transform duration-150 active:scale-[0.94] focus-visible:ring-2 focus-visible:ring-[#007AFF] dark:focus-visible:ring-[#38BDF8]",
                isActive ? "liquid-dock-tab-active" : "liquid-dock-tab-inactive",
              )}
            >
              <span
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 leading-none transition-colors duration-200",
                  isActive
                    ? "text-[#007AFF] dark:text-[#38BDF8]"
                    : "text-foreground/80 dark:text-white/85",
                )}
              >
                <span className="relative inline-flex items-center justify-center">
                  <Icon className="h-[21px] w-[21px]" strokeWidth={isActive ? 2.25 : 1.85} />
                  {showLiveDot && (
                    <span
                      className="absolute -right-1.5 -top-0.5 flex h-2 w-2"
                      aria-label="Currently playing"
                    >
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-status-success opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-status-success ring-1 ring-background/80" />
                    </span>
                  )}
                  {showAlertBadge && (
                    <span
                      data-settings-alert-badge
                      className="absolute -right-2 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#FF3B30] px-1 text-[10px] font-bold leading-none text-white shadow-xs ring-1 ring-white/40 dark:ring-black/50"
                      aria-label="Settings attention required"
                    >
                      !
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-semibold tracking-tight">{tab.label}</span>
              </span>
            </Button>
          );
        })}
      </div>
    </nav>
  );
}
