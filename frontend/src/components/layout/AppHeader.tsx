import { useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  FileText,
  Headphones,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Settings,
  Sparkles,
  Sun,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import type { AppTab, ThemePreference } from "@/types/studywhisper";

const NAV_ITEMS: { id: AppTab; label: string; icon: typeof FileText }[] = [
  { id: "prepare", label: "Notes", icon: FileText },
  { id: "study", label: "Player", icon: Headphones },
  { id: "settings", label: "Settings", icon: Settings },
];

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark (OLED)", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

const SAMPLE_META: Record<string, { label: string; hint: string }> = {
  nepali_marketing: { label: "Nepali Q&A Sample", hint: "नेपाली Marketing note" },
  english_mis: { label: "English Q&A Sample", hint: "MIS Management note" },
  multi_question_set: { label: "15-Question Exam Set", hint: "Q1–Q15 bilingual pack" },
  short_bilingual: { label: "Quick Bilingual Test", hint: "Short EN + नेपाली demo" },
};

export function AppHeader() {
  const {
    activeTab,
    switchTab,
    openedNoteId,
    closeNoteWorkspace,
    theme,
    resolvedTheme,
    setTheme,
    isOnline,
    isPlaying,
    publicUnprotectedWarning,
    prefs,
    providerStatus,
    authEnabled,
    authenticated,
    lockAndLogout,
    samples,
    importSampleAsNote,
  } = useStudyWhisper();

  const [importingSampleId, setImportingSampleId] = useState<string | null>(null);
  // Capture whether Notes was already active before Radix TabsTrigger fires onValueChange on mousedown
  const notesWasActiveAtPressRef = useRef(false);

  const activePaidProviderUnconfigured =
    prefs.provider !== "edge" &&
    Object.keys(providerStatus).length > 0 &&
    providerStatus[prefs.provider]?.configured === false;
  const showSettingsAlert = publicUnprotectedWarning || activePaidProviderUnconfigured;

  const ThemeIcon = theme === "system" ? Monitor : resolvedTheme === "dark" ? Moon : Sun;

  const handleGoToNotesHome = () => {
    switchTab("prepare");
    if (openedNoteId !== null) {
      closeNoteWorkspace();
    }
  };

  const handleImportSample = async (sampleId: string) => {
    setImportingSampleId(sampleId);
    try {
      await importSampleAsNote(sampleId);
    } finally {
      setImportingSampleId(null);
    }
  };

  return (
    <header className="glass-bar sticky top-0 z-40 border-b border-border pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        {/* Left: Brand */}
        <button
          type="button"
          onClick={handleGoToNotesHome}
          className="flex items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <img
            src="/static/icon.svg?v=2"
            alt="StudyWhisper"
            className="h-8 w-8 shrink-0 drop-shadow-[0_1px_2px_rgba(46,24,52,0.22)]"
          />
          <div className="min-w-0 leading-tight">
            <div className="text-[15px] font-semibold tracking-tight text-foreground">
              StudyWhisper
            </div>
            <div className="hidden text-[11px] text-muted-foreground sm:block">
              English &amp; नेपाली · Eyes-Free Dictation
            </div>
          </div>
        </button>

        {/* Center: Cupertino Segmented Tabs (Desktop) */}
        <div className="hidden md:block">
          <Tabs value={activeTab} onValueChange={(v) => switchTab(v as AppTab)}>
            <TabsList className="cupertino-tabs-list">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const showLiveDot = item.id === "study" && isPlaying;
                const showAlertBadge = item.id === "settings" && showSettingsAlert;
                return (
                  <TabsTrigger
                    key={item.id}
                    value={item.id}
                    onPointerDown={
                      item.id === "prepare"
                        ? () => {
                            notesWasActiveAtPressRef.current = activeTab === "prepare";
                          }
                        : undefined
                    }
                    onClick={
                      item.id === "prepare"
                        ? (e) => {
                            const wasAlreadyOnNotes =
                              e.detail === 0
                                ? activeTab === "prepare"
                                : notesWasActiveAtPressRef.current;
                            notesWasActiveAtPressRef.current = false;
                            if (wasAlreadyOnNotes && openedNoteId !== null) {
                              closeNoteWorkspace();
                            }
                          }
                        : undefined
                    }
                    className="cupertino-tabs-trigger gap-1.5"
                  >
                    <span className="relative inline-flex items-center">
                      <Icon className="h-3.5 w-3.5" />
                      {showLiveDot && (
                        <span
                          className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-status-success"
                          aria-label="Playing"
                        />
                      )}
                      {showAlertBadge && (
                        <span
                          data-header-settings-alert
                          className="absolute -right-1.5 -top-1.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#FF3B30] px-0.5 text-[9px] font-bold leading-none text-white"
                          aria-label="Settings attention required"
                        >
                          !
                        </span>
                      )}
                    </span>
                    <span>{item.label}</span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
        </div>

        {/* Right: Dedicated Samples DropdownMenu, Theme Dropdown (T1), Conditional Lock */}
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!isOnline || importingSampleId !== null}
                    className="h-9 gap-1.5 rounded-xl px-2.5 text-muted-foreground hover:text-foreground"
                    aria-label="Import a built-in study sample as a new note"
                  >
                    {importingSampleId ? (
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    <span className="hidden text-xs font-medium sm:inline">Samples</span>
                    <ChevronDown className="hidden h-3 w-3 opacity-70 sm:inline" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Import a Sample Note</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-60 rounded-xl">
              <DropdownMenuLabel className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Import Sample as New Note
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {samples.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-muted-foreground">
                  {isOnline ? "Loading samples..." : "Reconnect to import samples"}
                </div>
              ) : (
                samples.map((s) => {
                  const meta = SAMPLE_META[s.id];
                  return (
                    <DropdownMenuItem
                      key={s.id}
                      onClick={() => void handleImportSample(s.id)}
                      className="flex flex-col items-start gap-0.5 rounded-lg py-2"
                    >
                      <span className="text-xs font-medium text-foreground">
                        {meta?.label || s.title}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {meta?.hint || (s.language === "ne" ? "नेपाली sample" : "English sample")}
                      </span>
                    </DropdownMenuItem>
                  );
                })
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 rounded-xl text-muted-foreground hover:text-foreground"
                    aria-label="Switch appearance theme"
                  >
                    <ThemeIcon className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Appearance ({theme})</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-40 rounded-xl">
              {THEME_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = theme === opt.value;
                return (
                  <DropdownMenuItem
                    key={opt.value}
                    onClick={() => setTheme(opt.value)}
                    className="flex items-center justify-between gap-2 rounded-lg text-xs font-medium"
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                      {opt.label}
                    </span>
                    {active && <Check className="h-3.5 w-3.5 text-primary" />}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          {authEnabled && authenticated && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => void lockAndLogout()}
                  aria-label="Lock StudyWhisper and sign out"
                >
                  <Lock className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Lock StudyWhisper</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </header>
  );
}
