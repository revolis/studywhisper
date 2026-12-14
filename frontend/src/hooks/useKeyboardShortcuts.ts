import { useEffect } from "react";

interface UseKeyboardShortcutsOptions {
  active: boolean;
  anyModalOpen: boolean;
  canJumpQuestions: boolean;
  onSpace: () => void;
  onRepeat: () => void;
  onOpenJump: () => void;
  onNextChunk: () => void;
  onPrevSentence: () => void;
  onSpeedUp: () => void;
  onSpeedDown: () => void;
}

export function useKeyboardShortcuts({
  active,
  anyModalOpen,
  canJumpQuestions,
  onSpace,
  onRepeat,
  onOpenJump,
  onNextChunk,
  onPrevSentence,
  onSpeedUp,
  onSpeedDown,
}: UseKeyboardShortcutsOptions) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!active || anyModalOpen) return;
      const tag = document.activeElement?.tagName;
      if (tag && ["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;

      if (e.code === "Space") {
        e.preventDefault();
        onSpace();
      } else if (e.key === "r" || e.key === "R") {
        onRepeat();
      } else if (e.key === "g" || e.key === "G" || e.key === "j" || e.key === "J") {
        if (canJumpQuestions) {
          e.preventDefault();
          onOpenJump();
        }
      } else if (e.code === "ArrowRight") {
        onNextChunk();
      } else if (e.code === "ArrowLeft") {
        onPrevSentence();
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        onSpeedUp();
      } else if (e.code === "ArrowDown") {
        e.preventDefault();
        onSpeedDown();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    active,
    anyModalOpen,
    canJumpQuestions,
    onSpace,
    onRepeat,
    onOpenJump,
    onNextChunk,
    onPrevSentence,
    onSpeedUp,
    onSpeedDown,
  ]);
}
