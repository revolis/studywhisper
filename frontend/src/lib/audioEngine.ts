import type {
  AdvanceMode,
  DictationEvent,
  DictationSettings,
  DictationTimeline,
  PlayerRingState,
} from "@/types/studywhisper";
import { apiFetchEventAudio, UnauthorizedError } from "@/lib/api";
import { readOfflineClipBlob } from "@/lib/offlineStorage";
import { formatCountdownClock } from "@/lib/preferences";

export interface AudioEngineCallbacks {
  getTimeline: () => DictationTimeline | null;
  getSettings: () => DictationSettings;
  getWritingSpeed: () => number;
  getAdvanceMode: () => AdvanceMode;
  getBetweenQuestionPauseSec?: () => number;
  getNoteTitle: () => string;
  shouldPreferOfflineCache: () => boolean;
  isBlindOverlayOpen: () => boolean;
  onIndexChange: (idx: number) => void;
  onStepElapsedChange?: (elapsedSec: number) => void;
  onPlayingChange: (playing: boolean, waitingForTap: boolean) => void;
  onPrepCountdownChange?: (active: boolean, remainingSec: number, totalSec: number) => void;
  onWritingPauseChange?: (active: boolean) => void;
  onBetweenQuestionChange?: (active: boolean) => void;
  onRingChange: (ring: PlayerRingState) => void;
  onBlindStatusChange: (status: string) => void;
  onQuestionCompleted: (questionId: string) => void;
  onAutoplayBlocked: () => void;
  onAutoplaySucceeded: () => void;
  onFailoverTriggered: (provider: string) => void;
  onToast: (message: string, variant?: "info" | "success" | "error") => void;
  onPersistProgress: (idx: number) => void;
  onComplete: () => void;
  onMediaPlay: () => void;
  onMediaPause: () => void;
  onMediaRepeat: () => void;
  onMediaNext: () => void;
  onMediaPrevSentence?: () => void;
}

export function getEventCacheKey(ev: DictationEvent | null | undefined): string {
  return (ev && ev.audio_key) || (ev && ev.id) || "";
}

let sharedFeedbackCtx: AudioContext | null = null;

/**
 * Subtle 15ms soft Web Audio confirmation tick for eyes-free Blind Touch Pad gestures
 * (especially useful on iPhone Safari where `navigator.vibrate` is unavailable).
 */
export function playSoftFeedbackClick(): void {
  try {
    if (typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedFeedbackCtx) {
      sharedFeedbackCtx = new AudioCtx();
    }
    if (sharedFeedbackCtx.state === "suspended") {
      void sharedFeedbackCtx.resume().catch(() => {});
    }
    const now = sharedFeedbackCtx.currentTime;
    const osc = sharedFeedbackCtx.createOscillator();
    const gain = sharedFeedbackCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.015);
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
    osc.connect(gain);
    gain.connect(sharedFeedbackCtx.destination);
    osc.start(now);
    osc.stop(now + 0.02);
  } catch {
    // Safe no-op if Web Audio is blocked or unsupported
  }
}

/**
 * Imperative eyes-free dictation audio engine.
 * Keeps ALL timing, persistent Audio elements, Wake Lock, and MediaSession outside React render cycles.
 */
export class StudyAudioEngine {
  // Single persistent HTMLAudioElement keeps iOS Safari/Chrome playback unlocked across async pauses
  private audioEl: HTMLAudioElement;
  // Silent 8kHz mono PCM WAV loop keeps iPhone 17 AirPods, Lock Screen & Dynamic Island alive during writing pauses
  private keepAliveEl: HTMLAudioElement;
  private keepAliveUrl = "";
  private audioUnlocked = false;
  private expectingAudioPlayback = false;
  private wakeLock: WakeLockSentinel | null = null;

  private audioCache = new Map<string, string>();
  private prefetchInFlight = new Set<string>();
  private failoverNotified = false;

  private playToken = 0;
  private pauseTimerId: number | null = null;
  private pauseCountdownInterval: number | null = null;
  private prepCountdownInterval: number | null = null;
  private betweenQuestionInterval: number | null = null;
  private lastEmittedStepElapsedSec = 0;

  // Active writing pause tracking for live +5s extension & instant pace rescaling
  private pauseEventToken = -1;
  private pauseEventIdx = -1;
  private pauseStartTimeMs = 0;
  private pauseEndTimeMs = 0;
  private pauseTotalMs = 0;
  private pauseScalable = false;
  private pauseSpeedAtStart = 1.0;

  // One-shot playbackRate override for Slow Repeat (0.75×)
  private nextPlaybackRate = 1.0;

  // Inter-question breather tracking
  private betweenQuestionNextIdx = -1;

  // One-shot audio cleanup callback (e.g. Spell It Out) so interrupts never leave hanging promises
  private oneShotCancel: (() => void) | null = null;

  public currentIndex = 0;
  public isPlaying = false;
  public waitingForTap = false;
  public prepCountdownActive = false;
  public isInWritingPause = false;
  public isBetweenQuestionPause = false;

  private cb: AudioEngineCallbacks;

  constructor(callbacks: AudioEngineCallbacks) {
    this.cb = callbacks;
    this.audioEl = new Audio();
    this.keepAliveEl = new Audio();

    // Detect OS-level pauses (incoming calls, Siri, removing an AirPod) so UI never freezes in fake-playing state
    this.audioEl.addEventListener("pause", () => {
      if (this.expectingAudioPlayback && this.isPlaying && !this.audioEl.ended) {
        this.expectingAudioPlayback = false;
        this.stopPlayback("Paused by system · Tap to resume");
      }
    });
  }

  public updateCallbacks(callbacks: AudioEngineCallbacks): void {
    this.cb = callbacks;
  }

  public playSoftFeedbackClick(): void {
    playSoftFeedbackClick();
  }

  private setWritingPauseActive(active: boolean): void {
    if (this.isInWritingPause === active) return;
    this.isInWritingPause = active;
    this.cb.onWritingPauseChange?.(active);
  }

  private setBetweenQuestionActive(active: boolean): void {
    if (this.isBetweenQuestionPause === active) return;
    this.isBetweenQuestionPause = active;
    this.cb.onBetweenQuestionChange?.(active);
  }

  private setMediaPlaybackState(state: MediaSessionPlaybackState): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // ignore unsupported MediaSession state
    }
  }

  private createSilentWavUrl(): string {
    if (this.keepAliveUrl) return this.keepAliveUrl;
    const sampleRate = 8000;
    const numSamples = sampleRate;
    const buf = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buf);
    const writeStr = (off: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    writeStr(36, "data");
    view.setUint32(40, numSamples, true);
    new Uint8Array(buf, 44).fill(128); // exact 0 amplitude for unsigned 8-bit PCM
    const blob = new Blob([buf], { type: "audio/wav" });
    this.keepAliveUrl = URL.createObjectURL(blob);
    return this.keepAliveUrl;
  }

  public unlockMobileAudio(): void {
    if (this.audioUnlocked) return;
    try {
      const tinyWav =
        "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
      this.expectingAudioPlayback = false;
      this.audioEl.src = tinyWav;
      const p = this.audioEl.play();
      if (p && p.then) {
        p.then(() => {
          this.audioUnlocked = true;
          if (!this.isPlaying) {
            this.expectingAudioPlayback = false;
            try {
              this.audioEl.pause();
            } catch {
              // ignore
            }
          }
        }).catch(() => {
          this.audioUnlocked = false;
        });
      }

      this.keepAliveEl.src = this.createSilentWavUrl();
      this.keepAliveEl.loop = true;
      this.keepAliveEl.volume = 0.01;
      const kp = this.keepAliveEl.play();
      if (kp && kp.then) {
        kp.then(() => {
          if (!this.isPlaying) this.keepAliveEl.pause();
        }).catch(() => {});
      }
    } catch {
      this.audioUnlocked = false;
    }
  }

  public startKeepAliveAudio(): void {
    try {
      const ka = this.keepAliveEl;
      if (!ka.src) ka.src = this.createSilentWavUrl();
      ka.loop = true;
      ka.volume = 0.01;
      const p = ka.play();
      if (p && p.catch) p.catch(() => {});
    } catch {
      // ignore
    }
  }

  public stopKeepAliveAudio(): void {
    try {
      this.keepAliveEl.pause();
    } catch {
      // ignore
    }
  }

  public async acquireWakeLock(): Promise<void> {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator) || !navigator.wakeLock?.request) {
      return;
    }
    if (this.wakeLock && !this.wakeLock.released) return;
    try {
      this.wakeLock = await navigator.wakeLock.request("screen");
      this.wakeLock.addEventListener("release", () => {
        this.wakeLock = null;
      });
    } catch {
      // ignore wake lock restrictions
    }
  }

  public async releaseWakeLock(): Promise<void> {
    if (!this.wakeLock) return;
    try {
      await this.wakeLock.release();
    } catch {
      // ignore
    }
    this.wakeLock = null;
  }

  public invalidateAudioCache(): void {
    for (const url of this.audioCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.audioCache.clear();
    this.prefetchInFlight.clear();
  }

  public clearTimersAndAudio(): void {
    this.playToken++;
    this.expectingAudioPlayback = false;
    this.pauseEventToken = -1;
    this.pauseEventIdx = -1;
    this.betweenQuestionNextIdx = -1;
    this.setWritingPauseActive(false);
    this.setBetweenQuestionActive(false);

    if (this.oneShotCancel) {
      const cancel = this.oneShotCancel;
      this.oneShotCancel = null;
      cancel();
    }

    if (this.audioEl) {
      this.audioEl.onended = null;
      this.audioEl.onerror = null;
      this.audioEl.ontimeupdate = null;
      try {
        this.audioEl.pause();
        this.audioEl.playbackRate = 1.0;
      } catch {
        // ignore
      }
    }
    if (this.pauseTimerId !== null) {
      window.clearTimeout(this.pauseTimerId);
      this.pauseTimerId = null;
    }
    if (this.pauseCountdownInterval !== null) {
      window.clearInterval(this.pauseCountdownInterval);
      this.pauseCountdownInterval = null;
    }
    if (this.prepCountdownInterval !== null) {
      window.clearInterval(this.prepCountdownInterval);
      this.prepCountdownInterval = null;
    }
    if (this.betweenQuestionInterval !== null) {
      window.clearInterval(this.betweenQuestionInterval);
      this.betweenQuestionInterval = null;
    }
  }

  public stopPlayback(customBlindStatus?: string): void {
    const wasInPrep = this.prepCountdownActive;
    const wasBetweenQ = this.isBetweenQuestionPause;
    this.isPlaying = false;
    this.waitingForTap = false;
    this.prepCountdownActive = false;
    this.nextPlaybackRate = 1.0;
    this.clearTimersAndAudio();
    this.stopKeepAliveAudio();
    this.setMediaPlaybackState("paused");
    if (!this.cb.isBlindOverlayOpen()) {
      void this.releaseWakeLock();
    }
    if (wasInPrep || wasBetweenQ) {
      if (wasInPrep) this.cb.onPrepCountdownChange?.(false, 0, 0);
      this.cb.onRingChange({
        fraction: 1,
        tone: "primary",
        timerText: "Ready",
        statusText: "Press Play",
      });
    }
    this.lastEmittedStepElapsedSec = 0;
    this.cb.onStepElapsedChange?.(0);
    this.cb.onBlindStatusChange(customBlindStatus || "Paused · Tap anywhere to resume");
    this.cb.onPlayingChange(false, false);
  }

  public setCurrentIndex(idx: number): void {
    const tl = this.cb.getTimeline();
    const maxIdx = tl && tl.events.length > 0 ? tl.events.length - 1 : 0;
    this.currentIndex = Math.max(0, Math.min(idx, maxIdx));
    this.lastEmittedStepElapsedSec = 0;
    this.cb.onStepElapsedChange?.(0);
    this.cb.onIndexChange(this.currentIndex);
  }

  public jumpToIndex(idx: number, autoPlay = true, playbackRate = 1.0): void {
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    const wasInPrep = this.prepCountdownActive;
    this.prepCountdownActive = false;
    this.clearTimersAndAudio();
    if (wasInPrep) {
      this.cb.onPrepCountdownChange?.(false, 0, 0);
    }
    this.waitingForTap = false;
    this.nextPlaybackRate = playbackRate;
    this.currentIndex = Math.max(0, Math.min(idx, tl.events.length - 1));
    this.lastEmittedStepElapsedSec = 0;
    this.cb.onStepElapsedChange?.(0);
    this.cb.onIndexChange(this.currentIndex);

    if (autoPlay) {
      this.isPlaying = true;
      this.startKeepAliveAudio();
      void this.acquireWakeLock();
      this.setMediaPlaybackState("playing");
      this.cb.onPlayingChange(true, false);
      void this.runCurrentEvent();
    } else {
      this.isPlaying = false;
      this.nextPlaybackRate = 1.0;
      this.stopKeepAliveAudio();
      this.setMediaPlaybackState("paused");
      this.cb.onPlayingChange(false, false);
    }
  }

  public startPlayback(opts?: { prepCooldownSec?: number }): void {
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    this.unlockMobileAudio();
    this.cb.onAutoplaySucceeded();
    if (this.currentIndex >= tl.events.length) {
      this.currentIndex = 0;
      this.cb.onIndexChange(0);
    }

    const prepSec = Math.max(0, Math.round(opts?.prepCooldownSec || 0));
    this.isPlaying = true;
    this.waitingForTap = false;
    this.nextPlaybackRate = 1.0;
    this.startKeepAliveAudio();
    void this.acquireWakeLock();
    this.setMediaPlaybackState("playing");
    this.cb.onPlayingChange(true, false);

    if (prepSec > 0) {
      this.runPrepCountdown(prepSec, tl);
      return;
    }

    this.prepCountdownActive = false;
    this.cb.onPrepCountdownChange?.(false, 0, 0);
    void this.runCurrentEvent();
  }

  private runPrepCountdown(totalSec: number, tl: DictationTimeline): void {
    this.clearTimersAndAudio();
    const token = this.playToken;
    this.prepCountdownActive = true;

    // Pre-warm the opening clips during the prep countdown so Q# starts with 0ms latency!
    this.prefetchAhead(this.currentIndex, tl);

    const totalMs = totalSec * 1000;
    const started = performance.now();
    let lastWholeSec = totalSec;

    this.cb.onPrepCountdownChange?.(true, totalSec, totalSec);
    this.cb.onBlindStatusChange("Set phone aside · Ready pen & paper");
    this.cb.onRingChange({
      fraction: 1,
      tone: "warning",
      timerText: formatCountdownClock(totalSec),
      statusText: "Get Ready",
    });

    const tick = () => {
      if (!this.isPlaying || !this.prepCountdownActive || token !== this.playToken) return;
      const elapsed = performance.now() - started;
      const leftMs = Math.max(0, totalMs - elapsed);
      const leftSec = Math.ceil(leftMs / 1000);

      this.cb.onRingChange({
        fraction: totalMs > 0 ? leftMs / totalMs : 0,
        tone: "warning",
        timerText: formatCountdownClock(leftSec),
        statusText: "Get Ready",
      });

      if (leftSec !== lastWholeSec) {
        lastWholeSec = leftSec;
        this.cb.onPrepCountdownChange?.(true, leftSec, totalSec);
      }

      if (leftMs <= 0) {
        if (this.prepCountdownInterval !== null) {
          window.clearInterval(this.prepCountdownInterval);
          this.prepCountdownInterval = null;
        }
        this.prepCountdownActive = false;
        this.cb.onPrepCountdownChange?.(false, 0, 0);
        void this.runCurrentEvent();
      }
    };

    this.prepCountdownInterval = window.setInterval(tick, 120);
  }

  public skipPrepCountdown(): void {
    if (!this.prepCountdownActive) return;
    this.unlockMobileAudio();
    this.prepCountdownActive = false;
    if (this.prepCountdownInterval !== null) {
      window.clearInterval(this.prepCountdownInterval);
      this.prepCountdownInterval = null;
    }
    this.cb.onPrepCountdownChange?.(false, 0, 0);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.startKeepAliveAudio();
      void this.acquireWakeLock();
      this.setMediaPlaybackState("playing");
      this.cb.onPlayingChange(true, false);
    }
    void this.runCurrentEvent();
  }

  private runBetweenQuestionBreather(
    nextIdx: number,
    breatherSec: number,
    tl: DictationTimeline,
  ): void {
    this.clearTimersAndAudio();
    const token = this.playToken;
    this.betweenQuestionNextIdx = nextIdx;
    this.setBetweenQuestionActive(true);
    this.prefetchAhead(nextIdx, tl);

    const nextLabel = tl.events[nextIdx]?.question_label || "Next Q";

    if (breatherSec < 0) {
      this.waitingForTap = true;
      this.cb.onBlindStatusChange(`${nextLabel} ready · Tap to continue`);
      this.cb.onPlayingChange(true, true);
      this.cb.onRingChange({
        fraction: 1,
        tone: "info",
        timerText: "Tap",
        statusText: "Next Q Ready",
      });
      return;
    }

    const totalMs = Math.max(1000, Math.round(breatherSec * 1000));
    const started = performance.now();
    let lastWholeSec = Math.ceil(totalMs / 1000);

    this.cb.onBlindStatusChange(`Page turn · ${nextLabel} in ${lastWholeSec}s`);
    this.cb.onRingChange({
      fraction: 1,
      tone: "warning",
      timerText: `${lastWholeSec}s`,
      statusText: "Page Turn",
    });

    this.betweenQuestionInterval = window.setInterval(() => {
      if (!this.isPlaying || !this.isBetweenQuestionPause || token !== this.playToken) return;
      const elapsed = performance.now() - started;
      const leftMs = Math.max(0, totalMs - elapsed);
      const leftSec = Math.ceil(leftMs / 1000);

      if (leftSec !== lastWholeSec) {
        lastWholeSec = leftSec;
        this.cb.onBlindStatusChange(`Page turn · ${nextLabel} in ${Math.max(1, leftSec)}s`);
      }

      this.cb.onRingChange({
        fraction: totalMs > 0 ? leftMs / totalMs : 0,
        tone: "warning",
        timerText: `${(leftMs / 1000).toFixed(1)}s`,
        statusText: "Page Turn",
      });

      if (leftMs <= 0) {
        if (this.betweenQuestionInterval !== null) {
          window.clearInterval(this.betweenQuestionInterval);
          this.betweenQuestionInterval = null;
        }
        this.setBetweenQuestionActive(false);
        this.betweenQuestionNextIdx = -1;
        this.currentIndex = nextIdx;
        void this.runCurrentEvent();
      }
    }, 100);
  }

  public skipBetweenQuestionPause(): void {
    if (!this.isBetweenQuestionPause) return;
    this.unlockMobileAudio();
    const targetIdx =
      this.betweenQuestionNextIdx >= 0 ? this.betweenQuestionNextIdx : this.currentIndex + 1;
    this.clearTimersAndAudio();
    this.waitingForTap = false;
    this.currentIndex = targetIdx;
    this.isPlaying = true;
    this.startKeepAliveAudio();
    void this.acquireWakeLock();
    this.setMediaPlaybackState("playing");
    this.cb.onIndexChange(this.currentIndex);
    this.cb.onPlayingChange(true, false);
    void this.runCurrentEvent();
  }

  private finishEventAndAdvance(curIdx: number, tl: DictationTimeline): void {
    this.markCompletedIfQuestionFinished(curIdx, tl);
    const nextIdx = curIdx + 1;
    const curQ = tl.events[curIdx]?.question_id;
    const nextQ = tl.events[nextIdx]?.question_id;
    const breatherSec = this.cb.getBetweenQuestionPauseSec?.() ?? 0;

    if (curQ && nextQ && curQ !== nextQ && breatherSec !== 0) {
      this.runBetweenQuestionBreather(nextIdx, breatherSec, tl);
      return;
    }

    this.currentIndex = nextIdx;
    void this.runCurrentEvent();
  }

  public advanceManualTap(): void {
    if (this.isBetweenQuestionPause) {
      this.skipBetweenQuestionPause();
      return;
    }
    if (!this.waitingForTap) return;
    const tl = this.cb.getTimeline();
    if (!tl) return;
    const curIdx = this.currentIndex;
    this.waitingForTap = false;
    this.cb.onPlayingChange(true, false);
    this.finishEventAndAdvance(curIdx, tl);
  }

  public repeatCurrentChunk(): void {
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    let i = Math.min(this.currentIndex, tl.events.length - 1);
    while (i > 0 && !["chunk", "understand", "cue"].includes(tl.events[i].kind)) {
      i--;
    }
    this.jumpToIndex(i, true, 1.0);
    this.cb.onToast("Repeating chunk");
  }

  /** Replay the current spoken chunk once at 0.75× speed (works 100% offline with 0 extra clips). */
  public repeatCurrentChunkSlow(): void {
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    let i = Math.min(this.currentIndex, tl.events.length - 1);
    while (i > 0 && !["chunk", "understand", "cue"].includes(tl.events[i].kind)) {
      i--;
    }
    this.jumpToIndex(i, true, 0.75);
    this.cb.onToast("Slow repeat (0.75×)");
  }

  /**
   * Play a one-shot MP3 blob (e.g. on-demand "Spell It Out") on the persistent audioEl
   * so iOS AirPods stay unlocked. Pauses active timeline cleanly without losing `currentIndex`,
   * shows `statusText` on PhaseRing, and restores paused-ready state when finished.
   */
  public playOneShotBlob(blob: Blob, statusText = "Spelling"): Promise<void> {
    const wasInPrep = this.prepCountdownActive;
    this.isPlaying = false;
    this.waitingForTap = false;
    this.prepCountdownActive = false;
    this.nextPlaybackRate = 1.0;
    this.clearTimersAndAudio();
    this.stopKeepAliveAudio();
    if (wasInPrep) {
      this.cb.onPrepCountdownChange?.(false, 0, 0);
    }
    this.lastEmittedStepElapsedSec = 0;
    this.cb.onStepElapsedChange?.(0);
    this.cb.onPlayingChange(false, false);

    const token = this.playToken;
    const label = statusText.trim() || "Spelling";
    this.cb.onBlindStatusChange(`${label}...`);
    this.cb.onRingChange({
      fraction: 1,
      tone: "info",
      timerText: "A·B·C",
      statusText: `${label}...`,
    });

    const url = URL.createObjectURL(blob);
    const audio = this.audioEl;

    return new Promise<void>((resolve) => {
      let settled = false;
      const cleanup = (restoreReady: boolean) => {
        if (settled) return;
        settled = true;
        if (this.oneShotCancel === onInterrupt) {
          this.oneShotCancel = null;
        }
        if (token === this.playToken) {
          audio.onended = null;
          audio.onerror = null;
          audio.ontimeupdate = null;
        }
        URL.revokeObjectURL(url);
        if (restoreReady && token === this.playToken) {
          this.setMediaPlaybackState("paused");
          this.cb.onRingChange({
            fraction: 1,
            tone: "primary",
            timerText: "Ready",
            statusText: "Press Play",
          });
          this.cb.onBlindStatusChange("Paused · Tap anywhere to resume");
        }
        resolve();
      };

      const onInterrupt = () => {
        cleanup(false);
      };
      this.oneShotCancel = onInterrupt;

      audio.ontimeupdate = null;
      audio.onended = () => {
        cleanup(true);
      };
      audio.onerror = () => {
        if (token === this.playToken) {
          this.cb.onToast("Could not play spelling audio", "error");
        }
        cleanup(true);
      };

      audio.src = url;
      audio.currentTime = 0;
      try {
        audio.defaultPlaybackRate = 1.0;
        audio.playbackRate = 1.0;
      } catch {
        // ignore playbackRate errors on legacy browsers
      }
      try {
        audio.volume = 1.0;
      } catch {
        // Safe on iOS Safari where HTMLMediaElement.volume is read-only
      }

      this.setMediaPlaybackState("playing");
      void audio
        .play()
        .then(() => {
          this.audioUnlocked = true;
          this.cb.onAutoplaySucceeded();
        })
        .catch((err: { name?: string; message?: string }) => {
          if (token !== this.playToken) {
            cleanup(false);
            return;
          }
          const isAutoplayBlocked =
            err?.name === "NotAllowedError" ||
            /user didn't interact|autoplay|not allowed|gesture/i.test(err?.message || "");
          if (isAutoplayBlocked) {
            this.audioUnlocked = false;
            this.cb.onAutoplayBlocked();
          } else {
            this.cb.onToast(err?.message || "Could not play spelling audio", "error");
          }
          cleanup(true);
        });
    });
  }

  private schedulePauseCompletion(curIdx: number, token: number, remainingMs: number): void {
    if (this.pauseTimerId !== null) {
      window.clearTimeout(this.pauseTimerId);
      this.pauseTimerId = null;
    }
    this.pauseTimerId = window.setTimeout(() => {
      if (this.pauseCountdownInterval !== null) {
        window.clearInterval(this.pauseCountdownInterval);
        this.pauseCountdownInterval = null;
      }
      this.pauseTimerId = null;
      this.pauseEventToken = -1;
      this.pauseEventIdx = -1;
      this.setWritingPauseActive(false);
      if (!this.isPlaying || token !== this.playToken) return;
      const tl = this.cb.getTimeline();
      if (!tl) return;
      this.finishEventAndAdvance(curIdx, tl);
    }, Math.max(80, Math.round(remainingMs)));
  }

  /** Immediately extend the active writing pause countdown by `extraSec` seconds. */
  public extendCurrentPause(extraSec = 5): boolean {
    if (!this.isPlaying || !this.isInWritingPause || this.pauseEventToken !== this.playToken) {
      return false;
    }
    const extraMs = Math.max(1000, Math.round(extraSec * 1000));
    const now = performance.now();
    this.pauseEndTimeMs = Math.max(now, this.pauseEndTimeMs) + extraMs;
    this.pauseTotalMs = Math.max(this.pauseTotalMs + extraMs, this.pauseEndTimeMs - this.pauseStartTimeMs);
    const leftMs = Math.max(120, this.pauseEndTimeMs - now);

    this.schedulePauseCompletion(this.pauseEventIdx, this.playToken, leftMs);
    this.cb.onRingChange({
      fraction: this.pauseTotalMs > 0 ? Math.min(1, leftMs / this.pauseTotalMs) : 1,
      tone: "success",
      timerText: `${(leftMs / 1000).toFixed(1)}s`,
      statusText: "Write now",
    });
    this.cb.onToast(`+${Math.round(extraSec)}s writing time`);
    return true;
  }

  /** Immediately rescale the remaining time of an active writing pause when pace changes live. */
  public rescaleActivePause(newWritingSpeed: number): void {
    if (
      !this.isPlaying ||
      !this.isInWritingPause ||
      !this.pauseScalable ||
      this.pauseEventToken !== this.playToken
    ) {
      return;
    }
    const safeNew = Math.max(0.4, newWritingSpeed || 1.0);
    const now = performance.now();
    const oldLeftMs = Math.max(0, this.pauseEndTimeMs - now);
    if (oldLeftMs <= 80) return;

    const ratio = this.pauseSpeedAtStart / safeNew;
    const newLeftMs = Math.max(120, Math.round(oldLeftMs * ratio));
    const elapsedMs = Math.max(0, now - this.pauseStartTimeMs);

    this.pauseSpeedAtStart = safeNew;
    this.pauseEndTimeMs = now + newLeftMs;
    this.pauseTotalMs = Math.max(newLeftMs, elapsedMs + newLeftMs);

    this.schedulePauseCompletion(this.pauseEventIdx, this.playToken, newLeftMs);
    this.cb.onRingChange({
      fraction: this.pauseTotalMs > 0 ? Math.min(1, newLeftMs / this.pauseTotalMs) : 1,
      tone: "success",
      timerText: `${(newLeftMs / 1000).toFixed(1)}s`,
      statusText: "Write now",
    });
  }

  public skipToNextChunk(): void {
    if (this.isBetweenQuestionPause) {
      this.skipBetweenQuestionPause();
      return;
    }
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    for (let i = this.currentIndex + 1; i < tl.events.length; i++) {
      if (["chunk", "understand", "cue"].includes(tl.events[i].kind)) {
        this.jumpToIndex(i, true);
        return;
      }
    }
  }

  public prevSentence(): void {
    const tl = this.cb.getTimeline();
    if (!tl || !tl.events.length) return;
    const events = tl.events;
    const cur = events[Math.min(this.currentIndex, events.length - 1)];
    let i = this.currentIndex - 1;
    while (i > 0) {
      const e = events[i];
      if (
        (e.block_id !== cur.block_id || e.sentence_index !== cur.sentence_index) &&
        ["understand", "chunk", "cue"].includes(e.kind)
      ) {
        const targetBlock = e.block_id;
        const targetSent = e.sentence_index;
        while (
          i > 0 &&
          events[i - 1].block_id === targetBlock &&
          events[i - 1].sentence_index === targetSent
        ) {
          i--;
        }
        this.jumpToIndex(i, true);
        return;
      }
      i--;
    }
    this.jumpToIndex(0, true);
  }

  private markCompletedIfQuestionFinished(finishedIdx: number, tl: DictationTimeline): void {
    const ev = tl.events[finishedIdx];
    if (!ev || !ev.question_id) return;
    const nextEv = tl.events[finishedIdx + 1];
    if (!nextEv || nextEv.question_id !== ev.question_id) {
      this.cb.onQuestionCompleted(ev.question_id);
    }
  }

  private async readFromOfflineCache(cacheKey: string): Promise<string | null> {
    const blob = await readOfflineClipBlob(cacheKey);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this.audioCache.set(cacheKey, url);
    return url;
  }

  public async fetchEventAudioUrl(ev: DictationEvent): Promise<string | null> {
    if (ev.kind === "pause") return null;
    const cacheKey = getEventCacheKey(ev);

    // Tier 1: In-memory audio_key dedup (repeated commas, full stops, chimes hit 0ms)
    if (this.audioCache.has(cacheKey)) {
      return this.audioCache.get(cacheKey) || null;
    }

    // Tier 2: Zero-signal Cache Storage (School Offline Pack — 0 network requests)
    if (this.cb.shouldPreferOfflineCache()) {
      const offlineUrl = await this.readFromOfflineCache(cacheKey);
      if (offlineUrl) return offlineUrl;
      if (!navigator.onLine) {
        throw new Error("Audio clip not in offline pack. Pack this note before going offline.");
      }
    }

    // Tier 3: Network synthesis with 1 gentle retry on flaky cellular drops
    const settings = this.cb.getSettings();
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await apiFetchEventAudio(ev, settings);
        if (result.didFailover && !this.failoverNotified) {
          this.failoverNotified = true;
          this.cb.onFailoverTriggered(result.provider || "cloud backup");
        }
        const url = URL.createObjectURL(result.blob);
        this.audioCache.set(cacheKey, url);
        return url;
      } catch (err) {
        lastErr = err;
        if (attempt === 0 && navigator.onLine && !(err instanceof UnauthorizedError)) {
          await new Promise((r) => window.setTimeout(r, 350));
          continue;
        }
        const fallbackUrl = await this.readFromOfflineCache(cacheKey);
        if (fallbackUrl) return fallbackUrl;
        throw lastErr;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("TTS audio failed");
  }

  private prefetchAhead(fromIdx: number, tl: DictationTimeline): void {
    if (!navigator.onLine) return;
    const events = tl.events;
    let queued = 0;
    for (let i = fromIdx; i < events.length && queued < 6; i++) {
      const ev = events[i];
      if (ev.kind === "pause") continue;
      const cacheKey = getEventCacheKey(ev);
      if (this.audioCache.has(cacheKey) || this.prefetchInFlight.has(cacheKey)) continue;
      queued++;
      this.prefetchInFlight.add(cacheKey);
      this.fetchEventAudioUrl(ev)
        .catch(() => {})
        .finally(() => this.prefetchInFlight.delete(cacheKey));
    }
  }

  private updateMediaSession(ev: DictationEvent, curIdx: number, totalEvents: number): void {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      const qPrefix = ev.question_label ? `${ev.question_label} · ` : "";
      navigator.mediaSession.metadata = new MediaMetadata({
        title: ev.display_text || "StudyWhisper Dictation",
        artist: this.cb.getNoteTitle() || "StudyWhisper",
        album: `${qPrefix}${ev.context_label || "Study Notes"}`,
      });
      navigator.mediaSession.playbackState = this.isPlaying ? "playing" : "paused";
      navigator.mediaSession.setActionHandler("play", () => this.cb.onMediaPlay());
      navigator.mediaSession.setActionHandler("pause", () => this.cb.onMediaPause());
      navigator.mediaSession.setActionHandler("previoustrack", () => this.cb.onMediaRepeat());
      navigator.mediaSession.setActionHandler("nexttrack", () => this.cb.onMediaNext());
      navigator.mediaSession.setActionHandler("seekbackward", () => {
        if (this.cb.onMediaPrevSentence) this.cb.onMediaPrevSentence();
        else this.cb.onMediaRepeat();
      });
      navigator.mediaSession.setActionHandler("seekforward", () => this.cb.onMediaNext());

      if (typeof navigator.mediaSession.setPositionState === "function" && totalEvents > 0) {
        navigator.mediaSession.setPositionState({
          duration: Math.max(1, totalEvents),
          playbackRate: 1.0,
          position: Math.max(0, Math.min(curIdx, Math.max(0, totalEvents - 1))),
        });
      }
    } catch {
      // ignore unsupported MediaSession actions
    }
  }

  private async runCurrentEvent(): Promise<void> {
    const tl = this.cb.getTimeline();
    if (!this.isPlaying || !tl) return;
    const events = tl.events;

    if (this.currentIndex >= events.length) {
      if (events.length > 0 && events[events.length - 1].question_id) {
        this.cb.onQuestionCompleted(events[events.length - 1].question_id);
      }
      this.stopPlayback();
      this.cb.onRingChange({
        fraction: 1,
        tone: "success",
        timerText: "Done",
        statusText: "Completed",
      });
      this.cb.onComplete();
      return;
    }

    const playbackRate = this.nextPlaybackRate;
    this.nextPlaybackRate = 1.0;

    this.clearTimersAndAudio();
    const token = this.playToken;
    const curIdx = this.currentIndex;
    const ev = events[curIdx];

    this.lastEmittedStepElapsedSec = 0;
    this.cb.onStepElapsedChange?.(0);
    this.cb.onIndexChange(curIdx);
    this.updateMediaSession(ev, curIdx, events.length);
    this.prefetchAhead(curIdx + 1, tl);
    this.cb.onPersistProgress(curIdx);

    // Handle PAUSE event
    if (ev.kind === "pause") {
      if (this.cb.getAdvanceMode() === "manual" && ev.scalable_pause) {
        this.waitingForTap = true;
        this.cb.onBlindStatusChange("Finished writing? Tap for next chunk");
        this.cb.onPlayingChange(true, true);
        this.cb.onRingChange({
          fraction: 1,
          tone: "info",
          timerText: "Tap",
          statusText: "Waiting for you",
        });
        return;
      }

      const mult = Math.max(0.4, this.cb.getWritingSpeed() || 1.0);
      const durSec = ev.scalable_pause ? ev.base_pause_sec / mult : ev.base_pause_sec;
      const totalMs = Math.max(120, Math.round(durSec * 1000));
      const started = performance.now();

      this.pauseEventToken = token;
      this.pauseEventIdx = curIdx;
      this.pauseStartTimeMs = started;
      this.pauseEndTimeMs = started + totalMs;
      this.pauseTotalMs = totalMs;
      this.pauseScalable = Boolean(ev.scalable_pause);
      this.pauseSpeedAtStart = mult;
      this.setWritingPauseActive(Boolean(ev.scalable_pause));

      this.cb.onBlindStatusChange(ev.scalable_pause ? "Write now..." : "Pause...");
      this.cb.onRingChange({
        fraction: 1,
        tone: "success",
        timerText: `${durSec.toFixed(1)}s`,
        statusText: ev.scalable_pause ? "Write now" : "Breath",
      });

      this.pauseCountdownInterval = window.setInterval(() => {
        if (!this.isPlaying || token !== this.playToken) return;
        const now = performance.now();
        const elapsed = Math.max(0, now - this.pauseStartTimeMs);
        const leftMs = Math.max(0, this.pauseEndTimeMs - now);
        const wholeElapsedSec = Math.floor(elapsed / 1000);
        if (wholeElapsedSec !== this.lastEmittedStepElapsedSec) {
          this.lastEmittedStepElapsedSec = wholeElapsedSec;
          this.cb.onStepElapsedChange?.(wholeElapsedSec);
        }
        this.cb.onRingChange({
          fraction: this.pauseTotalMs > 0 ? Math.min(1, leftMs / this.pauseTotalMs) : 0,
          tone: "success",
          timerText: `${(leftMs / 1000).toFixed(1)}s`,
          statusText: ev.scalable_pause ? "Write now" : "Pause",
        });
      }, 80);

      this.schedulePauseCompletion(curIdx, token, totalMs);
      return;
    }

    // Handle SPOKEN / CHIME event
    const phaseLabel =
      playbackRate < 0.99
        ? `Slow (${playbackRate}×)`
        : ev.kind === "understand"
          ? "Understand"
          : ev.kind === "chunk_repeat"
            ? "Soft repeat"
            : ev.kind === "cue" || ev.kind === "punctuation"
              ? "Guide cue"
              : ev.kind === "chime"
                ? "Cue"
                : "Dictating";
    const tone = ev.kind === "understand" ? "info" : "primary";

    this.cb.onBlindStatusChange(phaseLabel);
    this.cb.onRingChange({
      fraction: 1,
      tone,
      timerText: "♪",
      statusText: phaseLabel,
    });

    try {
      const audioUrl = await this.fetchEventAudioUrl(ev);
      if (!this.isPlaying || token !== this.playToken) return;
      if (!audioUrl) {
        this.finishEventAndAdvance(curIdx, tl);
        return;
      }

      const audio = this.audioEl;
      audio.ontimeupdate = () => {
        if (!this.isPlaying || token !== this.playToken) return;
        const wholeSec = Math.max(0, Math.floor(audio.currentTime || 0));
        if (wholeSec !== this.lastEmittedStepElapsedSec) {
          this.lastEmittedStepElapsedSec = wholeSec;
          this.cb.onStepElapsedChange?.(wholeSec);
        }
      };
      audio.onended = () => {
        this.expectingAudioPlayback = false;
        if (!this.isPlaying || token !== this.playToken) return;
        const tailGap =
          ev.kind === "cue" || ev.kind === "punctuation" ? 130 : ev.kind === "chime" ? 70 : 40;
        this.pauseTimerId = window.setTimeout(() => {
          this.pauseTimerId = null;
          if (!this.isPlaying || token !== this.playToken) return;
          this.finishEventAndAdvance(curIdx, tl);
        }, tailGap);
      };
      audio.onerror = () => {
        this.expectingAudioPlayback = false;
        if (!this.isPlaying || token !== this.playToken) return;
        this.cb.onToast("Audio playback error — skipping clip", "error");
        this.finishEventAndAdvance(curIdx, tl);
      };

      audio.src = audioUrl;
      audio.currentTime = 0;
      try {
        audio.defaultPlaybackRate = 1.0;
        audio.playbackRate = playbackRate;
      } catch {
        // ignore playbackRate errors on legacy browsers
      }
      const targetVol =
        typeof ev.volume_db === "number" && ev.volume_db < 0
          ? Math.max(0.35, Math.min(1.0, Math.pow(10, ev.volume_db / 20)))
          : 1.0;
      try {
        audio.volume = targetVol;
      } catch {
        // Safe on iOS Safari where HTMLMediaElement.volume is hardware-controlled read-only
      }
      this.expectingAudioPlayback = true;
      await audio.play();
      this.audioUnlocked = true;
      this.cb.onAutoplaySucceeded();
    } catch (err) {
      this.expectingAudioPlayback = false;
      if (token !== this.playToken) return;
      const errObj = err as { name?: string; message?: string };
      const isAutoplayBlocked =
        errObj?.name === "NotAllowedError" ||
        /user didn't interact|autoplay|not allowed|gesture/i.test(errObj?.message || "");
      if (isAutoplayBlocked) {
        this.audioUnlocked = false;
        this.isPlaying = false;
        this.waitingForTap = false;
        this.clearTimersAndAudio();
        this.stopKeepAliveAudio();
        this.setMediaPlaybackState("paused");
        this.cb.onPlayingChange(false, false);
        this.cb.onRingChange({
          fraction: 1,
          tone: "warning",
          timerText: "Tap",
          statusText: "Ready to play",
        });
        this.cb.onAutoplayBlocked();
        return;
      }
      this.stopPlayback();
      this.cb.onToast(errObj?.message || "Audio playback failed", "error");
      this.cb.onRingChange({
        fraction: 0,
        tone: "destructive",
        timerText: "Error",
        statusText: "Check provider",
      });
    }
  }
}
