import { lazy, Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { StudyWhisperProvider, useStudyWhisper } from "@/context/StudyWhisperContext";
import { AppHeader } from "@/components/layout/AppHeader";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { OfflineBanner } from "@/components/layout/OfflineBanner";
import { PrepareView } from "@/components/prepare/PrepareView";
import { StudyPlayerView } from "@/components/study/StudyPlayerView";

const SettingsView = lazy(() =>
  import("@/components/settings/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const BlindTouchOverlay = lazy(() =>
  import("@/components/study/BlindTouchOverlay").then((m) => ({ default: m.BlindTouchOverlay })),
);
const NewNoteDialog = lazy(() =>
  import("@/components/modals/NewNoteDialog").then((m) => ({ default: m.NewNoteDialog })),
);
const NoteSettingsSheet = lazy(() =>
  import("@/components/modals/NoteSettingsSheet").then((m) => ({ default: m.NoteSettingsSheet })),
);
const NoteDownloadDialog = lazy(() =>
  import("@/components/modals/NoteDownloadDialog").then((m) => ({
    default: m.NoteDownloadDialog,
  })),
);
const LaunchPromptDialog = lazy(() =>
  import("@/components/modals/LaunchPromptDialog").then((m) => ({ default: m.LaunchPromptDialog })),
);
const JumpQuestionDialog = lazy(() =>
  import("@/components/modals/JumpQuestionDialog").then((m) => ({ default: m.JumpQuestionDialog })),
);
const ConfirmDeleteDialog = lazy(() =>
  import("@/components/modals/ConfirmDeleteDialog").then((m) => ({
    default: m.ConfirmDeleteDialog,
  })),
);
const PinLockOverlay = lazy(() =>
  import("@/components/modals/PinLockOverlay").then((m) => ({ default: m.PinLockOverlay })),
);

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false,
  );

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isMobile;
}

/** Keeps lazy modal chunks unloaded until first opened, then preserves exit animations. */
function useLazyMount(active: boolean): boolean {
  const [mounted, setMounted] = useState(active);
  if (active && !mounted) {
    setMounted(true);
  }
  return mounted || active;
}

/** Gentle, non-disruptive Service Worker update notification (never reloads mid-dictation). */
function useServiceWorkerUpdatePrompt(): void {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    const sw = navigator.serviceWorker;
    const hadControllerAtBoot = Boolean(sw.controller);
    let cancelled = false;
    let refreshRequested = false;
    let toastShown = false;
    let trackedReg: ServiceWorkerRegistration | null = null;

    const showUpdateToast = (waitingWorker: ServiceWorker | null) => {
      if (cancelled || toastShown) return;
      toastShown = true;
      toast("New StudyWhisper version ready", {
        id: "sw-update-ready",
        description: "Tap Refresh when you are ready to load the latest update.",
        duration: Infinity,
        action: {
          label: "Refresh",
          onClick: () => {
            refreshRequested = true;
            if (waitingWorker) {
              waitingWorker.postMessage({ type: "SKIP_WAITING" });
            } else {
              window.location.reload();
            }
          },
        },
      });
    };

    const onUpdateFound = () => {
      const installing = trackedReg?.installing;
      if (!installing) return;
      const onStateChange = () => {
        if (installing.state === "installed" && sw.controller) {
          showUpdateToast(trackedReg?.waiting ?? installing);
        }
      };
      installing.addEventListener("statechange", onStateChange);
    };

    const onControllerChange = () => {
      if (refreshRequested) {
        window.location.reload();
        return;
      }
      if (hadControllerAtBoot) {
        showUpdateToast(null);
      }
    };

    sw.addEventListener("controllerchange", onControllerChange);

    void sw.getRegistration().then((reg) => {
      if (cancelled || !reg) return;
      trackedReg = reg;
      if (reg.waiting && sw.controller) {
        showUpdateToast(reg.waiting);
      }
      reg.addEventListener("updatefound", onUpdateFound);
    });

    return () => {
      cancelled = true;
      sw.removeEventListener("controllerchange", onControllerChange);
      if (trackedReg) {
        trackedReg.removeEventListener("updatefound", onUpdateFound);
      }
    };
  }, []);
}

function StudyWhisperShell() {
  const {
    activeTab,
    resolvedTheme,
    blindOverlayOpen,
    newNoteDialogOpen,
    noteSettingsTargetId,
    downloadDialogNoteId,
    launchPromptOpen,
    jumpDialogOpen,
    confirmDeleteTarget,
    pinLockOpen,
  } = useStudyWhisper();
  const isMobile = useIsMobileViewport();
  useServiceWorkerUpdatePrompt();

  const mountBlindOverlay = useLazyMount(blindOverlayOpen);
  const mountNewNote = useLazyMount(newNoteDialogOpen);
  const mountNoteSettings = useLazyMount(noteSettingsTargetId !== null);
  const mountNoteDownload = useLazyMount(downloadDialogNoteId !== null);
  const mountLaunchPrompt = useLazyMount(launchPromptOpen);
  const mountJumpDialog = useLazyMount(jumpDialogOpen);
  const mountConfirmDelete = useLazyMount(confirmDeleteTarget !== null);
  const mountPinLock = useLazyMount(pinLockOpen);

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <AppHeader />
      <OfflineBanner />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-5 sm:px-6 md:pb-10">
        {activeTab === "prepare" && <PrepareView />}
        {activeTab === "study" && <StudyPlayerView />}
        {activeTab === "settings" && (
          <Suspense fallback={null}>
            <SettingsView />
          </Suspense>
        )}
      </main>

      <MobileBottomNav />

      {/* Code-Split Overlays & Modals */}
      <Suspense fallback={null}>
        {mountBlindOverlay && <BlindTouchOverlay />}
        {mountNewNote && <NewNoteDialog />}
        {mountNoteSettings && <NoteSettingsSheet />}
        {mountNoteDownload && <NoteDownloadDialog />}
        {mountLaunchPrompt && <LaunchPromptDialog />}
        {mountJumpDialog && <JumpQuestionDialog />}
        {mountConfirmDelete && <ConfirmDeleteDialog />}
        {mountPinLock && <PinLockOverlay />}
      </Suspense>

      <Toaster
        theme={resolvedTheme}
        position={isMobile ? "top-center" : "bottom-right"}
        offset={isMobile ? { top: "calc(4.75rem + env(safe-area-inset-top))" } : undefined}
        mobileOffset={{
          top: "calc(4.75rem + env(safe-area-inset-top))",
          left: "1rem",
          right: "1rem",
        }}
        closeButton
      />
    </div>
  );
}

export default function App() {
  return (
    <TooltipProvider delayDuration={300}>
      <StudyWhisperProvider>
        <StudyWhisperShell />
      </StudyWhisperProvider>
    </TooltipProvider>
  );
}
