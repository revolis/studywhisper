import {
  HardDrive,
  KeyRound,
  SlidersHorizontal,
  Smartphone,
} from "lucide-react";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { cn } from "@/lib/utils";
import type { SettingsSectionId } from "@/types/studywhisper";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import { IosShortcutsSettingsSection } from "./IosShortcutsSettingsSection";
import { ProvidersSettingsSection } from "./ProvidersSettingsSection";
import { StorageSecuritySettingsSection } from "./StorageSecuritySettingsSection";

const SECTIONS: {
  id: SettingsSectionId;
  label: string;
  shortLabel: string;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: "general", label: "General & Defaults", shortLabel: "General", icon: SlidersHorizontal },
  { id: "providers", label: "Voices & AI", shortLabel: "Providers", icon: KeyRound },
  { id: "iphone", label: "iPhone 17 & Shortcuts", shortLabel: "iPhone 17", icon: Smartphone },
  { id: "storage", label: "Backup & Storage", shortLabel: "Storage", icon: HardDrive },
];

export function SettingsView() {
  const {
    settingsSection,
    setSettingsSection,
    prefs,
    providerStatus,
    publicUnprotectedWarning,
  } = useStudyWhisper();

  const providersNeedsAttention =
    prefs.provider !== "edge" && !providerStatus[prefs.provider]?.configured;
  const storageNeedsAttention = publicUnprotectedWarning;

  const hasAlertForSection = (id: SettingsSectionId): boolean => {
    if (id === "providers") return providersNeedsAttention;
    if (id === "storage") return storageNeedsAttention;
    return false;
  };

  return (
    <div data-settings-page className="mx-auto max-w-5xl space-y-5">
      {/* Page Header */}
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          Settings
        </h1>
        <p className="text-xs leading-relaxed text-muted-foreground sm:text-sm">
          Configure dictation defaults, voices, iPhone 17 shortcuts, backups &amp; security.
        </p>
      </div>

      {/* Mobile (< lg): Clean horizontally scrollable segmented pill strip */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 lg:hidden"
      >
        {SECTIONS.map((sec) => {
          const Icon = sec.icon;
          const active = settingsSection === sec.id;
          const showAlert = hasAlertForSection(sec.id);
          return (
            <button
              key={sec.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-settings-tab={sec.id}
              onClick={() => setSettingsSection(sec.id)}
              className={cn(
                "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-all",
                active
                  ? "border-primary/40 bg-primary/12 text-primary shadow-2xs"
                  : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{sec.shortLabel}</span>
              {showAlert && (
                <span
                  aria-label="Needs attention"
                  className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-white"
                >
                  !
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Desktop (lg+) 2-Pane Layout: Sticky Left Rail + Main Content Pane */}
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <nav
          aria-label="Settings sections"
          className="apple-card hidden w-56 shrink-0 space-y-1 p-2 lg:sticky lg:top-20 lg:block"
        >
          {SECTIONS.map((sec) => {
            const Icon = sec.icon;
            const active = settingsSection === sec.id;
            const showAlert = hasAlertForSection(sec.id);
            return (
              <button
                key={sec.id}
                type="button"
                data-settings-nav={sec.id}
                aria-current={active ? "page" : undefined}
                onClick={() => setSettingsSection(sec.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-xs transition-colors",
                  active
                    ? "bg-primary/12 font-semibold text-primary"
                    : "font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
              >
                <span className="inline-flex min-w-0 items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{sec.label}</span>
                </span>
                {showAlert && (
                  <span
                    aria-label="Needs attention"
                    className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-white"
                  >
                    !
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="min-w-0 flex-1">
          {settingsSection === "general" && <GeneralSettingsSection />}
          {settingsSection === "providers" && <ProvidersSettingsSection />}
          {settingsSection === "iphone" && <IosShortcutsSettingsSection />}
          {settingsSection === "storage" && <StorageSecuritySettingsSection />}
        </div>
      </div>
    </div>
  );
}

export default SettingsView;
