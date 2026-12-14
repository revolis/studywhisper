import { useCallback, useRef, useState } from "react";
import type {
  DictationSettings,
  NoteColor,
  OfflinePackProgress,
  OfflinePackRecord,
  StoredPreferences,
} from "@/types/studywhisper";
import { apiBuildTimeline, apiDownloadClip, apiPrepareOfflinePack, UnauthorizedError } from "@/lib/api";
import {
  deleteOfflinePackSafely,
  hasOfflineClip,
  loadOfflinePacksFromDB,
  saveOfflinePackToDB,
  writeOfflineClipBlob,
} from "@/lib/offlineStorage";
import { buildDictationSettings } from "@/lib/preferences";
import { formatBytes, getNoteSignature, simpleTextHash } from "@/lib/questions";

const IDLE_PROGRESS: OfflinePackProgress = {
  active: false,
  done: 0,
  total: 0,
  downloadedBytes: 0,
  percent: 0,
  message: "",
};

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === "object" &&
      "name" in err &&
      (err as { name?: string }).name === "AbortError",
  );
}

async function downloadClipWithRetry(url: string, signal: AbortSignal): Promise<Blob> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    try {
      return await apiDownloadClip(url, signal);
    } catch (err) {
      if (isAbortError(err) || err instanceof UnauthorizedError) throw err;
      lastErr = err;
      if (attempt === 0) {
        await new Promise<void>((resolve, reject) => {
          const t = window.setTimeout(resolve, 350);
          signal.addEventListener(
            "abort",
            () => {
              window.clearTimeout(t);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Failed to download audio clip");
}

interface UseOfflinePackerOptions {
  prefs: StoredPreferences;
  currentNoteId: string | null;
  onPacksUpdated: (packs: OfflinePackRecord[], newlyPacked?: OfflinePackRecord) => void;
  onToast: (msg: string, variant?: "info" | "success" | "error") => void;
}

export function useOfflinePacker({
  prefs,
  currentNoteId,
  onPacksUpdated,
  onToast,
}: UseOfflinePackerOptions) {
  const [packProgress, setPackProgress] = useState<OfflinePackProgress>(IDLE_PROGRESS);
  const abortControllerRef = useRef<AbortController | null>(null);

  const cancelPackDownload = useCallback(() => {
    const ctrl = abortControllerRef.current;
    if (!ctrl) return;
    abortControllerRef.current = null;
    ctrl.abort();
    setPackProgress(IDLE_PROGRESS);
    onToast("Offline pack cancelled — downloaded clips stay cached", "info");
  }, [onToast]);

  const packNoteForSchool = useCallback(
    async (noteInput: {
      id?: string | null;
      title: string;
      raw_text: string;
      category?: string;
      color?: NoteColor;
      pinned?: boolean;
      sort_order?: number;
      prefsOverride?: StoredPreferences;
    }): Promise<OfflinePackRecord | null> => {
      if (packProgress.active) {
        onToast("Already packing a note for school...", "info");
        return null;
      }
      if (!navigator.onLine) {
        onToast("Connect to Wi-Fi or cellular once to pack a note for offline school study.", "error");
        return null;
      }

      const rawText = (noteInput.raw_text || "").trim();
      if (!rawText) {
        onToast("Paste or load a Q&A note first.", "error");
        return null;
      }

      const title =
        (noteInput.title || "").trim() ||
        rawText.split("\n")[0].slice(0, 60) ||
        "School Study Pack";
      const packId = noteInput.id || currentNoteId || `pack_${simpleTextHash(rawText)}`;
      const effectivePrefs = noteInput.prefsOverride ?? prefs;

      // Auto uses compact 48kbps for school packing; explicit Standard is respected
      const packQuality = effectivePrefs.audioQualityMode === "standard" ? "standard" : "low_data";
      // Always pack the FULL "all" timeline so EVERY Q1..Q15 is available for offline Q11->Q6 jumps!
      const packSettings: DictationSettings = buildDictationSettings(
        effectivePrefs,
        {
          mode: "all",
          start_question: null,
          selected_questions: [],
          expression: "",
          include_preamble: true,
        },
        packQuality,
      );

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setPackProgress({
        active: true,
        done: 0,
        total: 0,
        downloadedBytes: 0,
        percent: 5,
        message: "Preparing unique audio clips on server...",
      });

      try {
        const [fullTimeline, manifest] = await Promise.all([
          apiBuildTimeline(rawText, packSettings),
          apiPrepareOfflinePack(rawText, packSettings),
        ]);

        if (controller.signal.aborted) {
          return null;
        }

        const clips = manifest.clips || [];
        if (typeof caches === "undefined") {
          throw new Error("Browser Cache Storage is unavailable in this context.");
        }

        let done = 0;
        let downloadedBytes = 0;
        const total = clips.length;
        const concurrency = 4;
        let cursor = 0;

        const reportProgress = () => {
          if (controller.signal.aborted) return;
          const pct = total > 0 ? Math.min(99, Math.max(10, Math.round((done / total) * 100))) : 100;
          setPackProgress({
            active: true,
            done,
            total,
            downloadedBytes,
            percent: pct,
            message: `Downloading ${done} / ${total} unique clips... ${formatBytes(downloadedBytes)}`,
          });
        };
        reportProgress();

        const worker = async () => {
          while (cursor < clips.length) {
            if (controller.signal.aborted) return;
            const clip = clips[cursor++];
            const exists = await hasOfflineClip(clip.audio_key);
            if (exists) {
              downloadedBytes += clip.size_bytes || 0;
              done++;
              reportProgress();
              continue;
            }
            const blob = await downloadClipWithRetry(clip.url, controller.signal);
            if (controller.signal.aborted) return;
            downloadedBytes += blob.size || clip.size_bytes || 0;
            await writeOfflineClipBlob(clip.audio_key, blob);
            done++;
            reportProgress();
          }
        };

        const workers = Array.from(
          { length: Math.min(concurrency, Math.max(1, clips.length)) },
          () => worker(),
        );
        await Promise.all(workers);

        if (controller.signal.aborted) {
          return null;
        }

        const savedPack: OfflinePackRecord = {
          id: packId,
          title,
          raw_text: rawText,
          text_signature: getNoteSignature(rawText),
          language: fullTimeline.document?.primary_language || "en",
          category: noteInput.category,
          color: noteInput.color,
          pinned: noteInput.pinned,
          sort_order: noteInput.sort_order,
          timeline: fullTimeline,
          settings: packSettings,
          packed_at: new Date().toISOString(),
          clip_count: clips.length,
          total_bytes: downloadedBytes || manifest.total_bytes || 0,
          clip_keys: clips.map((c) => c.audio_key),
        };

        await saveOfflinePackToDB(savedPack);

        // Request persistent browser storage so iOS Safari protects School Packs from 7-day eviction
        if (typeof navigator !== "undefined" && navigator.storage?.persist) {
          navigator.storage.persist().catch(() => {});
        }

        const allPacks = await loadOfflinePacksFromDB();
        onPacksUpdated(allPacks, savedPack);

        abortControllerRef.current = null;
        setPackProgress({
          active: false,
          done: clips.length,
          total: clips.length,
          downloadedBytes: savedPack.total_bytes,
          percent: 100,
          message: `Packed ${clips.length} clips (${formatBytes(savedPack.total_bytes)}) — ready for 0-signal school study!`,
        });

        onToast(
          `Offline Ready! Packed ${clips.length} clips (${formatBytes(savedPack.total_bytes)})`,
          "success",
        );

        window.setTimeout(() => {
          setPackProgress((prev) => (prev.active ? prev : IDLE_PROGRESS));
        }, 2400);

        return savedPack;
      } catch (err) {
        abortControllerRef.current = null;
        if (isAbortError(err) || controller.signal.aborted) {
          setPackProgress(IDLE_PROGRESS);
          return null;
        }
        const msg = err instanceof Error ? err.message : "Failed to pack note for offline study";
        setPackProgress(IDLE_PROGRESS);
        onToast(msg, "error");
        return null;
      }
    },
    [packProgress.active, prefs, currentNoteId, onPacksUpdated, onToast],
  );

  const removeOfflinePack = useCallback(
    async (packId: string, currentPacks: OfflinePackRecord[]): Promise<OfflinePackRecord[]> => {
      const target = currentPacks.find((p) => p.id === packId);
      try {
        const remaining = await deleteOfflinePackSafely(packId, currentPacks);
        onPacksUpdated(remaining);
        if (target) {
          onToast(`Removed offline pack "${target.title}"`, "info");
        }
        return remaining;
      } catch (err) {
        onToast(
          err instanceof Error ? err.message : "Could not remove offline pack",
          "error",
        );
        return currentPacks;
      }
    },
    [onPacksUpdated, onToast],
  );

  return {
    packProgress,
    isPackingOffline: packProgress.active,
    packNoteForSchool,
    removeOfflinePack,
    cancelPackDownload,
  };
}
