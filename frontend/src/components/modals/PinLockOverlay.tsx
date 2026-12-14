import { useEffect, useRef, useState } from "react";
import { Loader2, Lock, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStudyWhisper } from "@/context/StudyWhisperContext";

export function PinLockOverlay() {
  const { pinLockOpen, pinError, loginWithPin } = useStudyWhisper();

  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!pinLockOpen) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(t);
  }, [pinLockOpen]);

  if (!pinLockOpen) return null;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = pin.trim();
    if (!cleaned || submitting) return;

    setSubmitting(true);
    try {
      const ok = await loginWithPin(cleaned);
      if (ok) {
        setPin("");
      } else {
        setShakeCount((c) => c + 1);
        setPin("");
        inputRef.current?.focus();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id="pinLockOverlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pinLockHeading"
      className="fixed inset-0 z-[150] flex items-center justify-center bg-background/85 p-4 backdrop-blur-2xl"
    >
      <div
        key={shakeCount}
        className={`apple-card w-full max-w-sm p-6 sm:p-7 ${
          shakeCount > 0 ? "animate-pin-shake" : ""
        }`}
      >
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="relative mb-3">
            <img
              src="/static/icon.svg?v=2"
              alt="StudyWhisper"
              className="h-14 w-14 drop-shadow-[0_4px_10px_rgba(46,24,52,0.28)]"
            />
            <span className="absolute -right-1 -bottom-1 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-primary shadow-xs">
              <Lock className="h-3 w-3" />
            </span>
          </div>
          <h1
            id="pinLockHeading"
            className="text-xl font-semibold tracking-tight text-foreground"
          >
            StudyWhisper
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Personal Study Vault · Enter PIN to Unlock
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} autoComplete="off" className="space-y-3.5">
          <div className="space-y-1.5">
            <Input
              ref={inputRef}
              id="pinInput"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter PIN / Passcode"
              aria-label="Personal PIN"
              required
              className="h-12 rounded-xl text-center text-lg font-semibold tracking-[0.25em]"
            />

            {pinError && (
              <p
                id="pinErrorMsg"
                role="alert"
                className="text-center text-xs font-medium text-destructive"
              >
                {pinError}
              </p>
            )}
          </div>

          <Button
            type="submit"
            size="lg"
            id="btnPinUnlock"
            disabled={submitting || !pin.trim()}
            className="h-11 w-full gap-2 rounded-xl text-sm font-semibold"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Unlock className="h-4 w-4" />
            )}
            {submitting ? "Verifying PIN..." : "Unlock StudyWhisper"}
          </Button>
        </form>

        <p className="mt-5 text-center text-[11px] leading-relaxed text-muted-foreground">
          Stays unlocked on this iPhone for 365 days via encrypted session cookie.
        </p>
      </div>
    </div>
  );
}
