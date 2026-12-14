import type { OfflinePackMatchState, OfflinePackRecord } from "@/types/studywhisper";
import { getNoteSignature } from "@/lib/questions";

export const OFFLINE_DB_NAME = "studywhisper_offline_v1";
export const OFFLINE_STORE_NAME = "packs";
export const OFFLINE_AUDIO_CACHE = "studywhisper-offline-audio-v1";

export function offlineAudioCacheUrl(audioKey: string): string {
  return `https://studywhisper.offline/audio/${encodeURIComponent(audioKey)}`;
}

function openOfflineDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(OFFLINE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
        db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open offline DB"));
  });
}

export async function saveOfflinePackToDB(pack: OfflinePackRecord): Promise<OfflinePackRecord> {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
    tx.objectStore(OFFLINE_STORE_NAME).put(pack);
    tx.oncomplete = () => resolve(pack);
    tx.onerror = () => reject(tx.error || new Error("Failed to save offline pack"));
  });
}

export async function loadOfflinePacksFromDB(): Promise<OfflinePackRecord[]> {
  try {
    const db = await openOfflineDB();
    const packs = await new Promise<OfflinePackRecord[]>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readonly");
      const req = tx.objectStore(OFFLINE_STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as OfflinePackRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    packs.sort((a, b) => String(b.packed_at || "").localeCompare(String(a.packed_at || "")));
    return packs;
  } catch {
    return [];
  }
}

export async function deleteOfflinePackFromDB(packId: string): Promise<boolean> {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
    tx.objectStore(OFFLINE_STORE_NAME).delete(packId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error("Failed to delete offline pack"));
  });
}

export function matchOfflinePackForNote(
  packs: OfflinePackRecord[],
  note: { id?: string | null; raw_text?: string; text_signature?: string },
): { pack: OfflinePackRecord | null; state: OfflinePackMatchState } {
  if (!packs || !packs.length) return { pack: null, state: "none" };

  const trimmedRaw = (note.raw_text || "").trim();
  const targetSig = trimmedRaw ? getNoteSignature(trimmedRaw) : (note.text_signature || "").trim();
  const noteId = (note.id || "").trim();

  if (noteId) {
    const byId = packs.find((p) => p.id === noteId || p.id === `note:${noteId}`);
    if (byId) {
      const packSig = (byId.text_signature || "").trim();
      const isFresh = !targetSig || !packSig || packSig === targetSig;
      return { pack: byId, state: isFresh ? "fresh" : "stale" };
    }
  }

  if (targetSig) {
    const bySig = packs.find(
      (p) =>
        (p.text_signature || "").trim() === targetSig ||
        (trimmedRaw && (p.raw_text || "").trim() === trimmedRaw),
    );
    if (bySig) return { pack: bySig, state: "fresh" };
  }

  return { pack: null, state: "none" };
}

export function findMatchingOfflinePackForText(
  packs: OfflinePackRecord[],
  rawText: string,
  noteId: string | null = null,
  textSignature?: string,
): OfflinePackRecord | null {
  const match = matchOfflinePackForNote(packs, {
    id: noteId,
    raw_text: rawText,
    text_signature: textSignature,
  });
  return match.state === "fresh" ? match.pack : null;
}

/** Delete pack from IndexedDB and evict ONLY clip keys not referenced by any other pack. */
export async function deleteOfflinePackSafely(
  packId: string,
  currentPacks: OfflinePackRecord[],
): Promise<OfflinePackRecord[]> {
  const target = currentPacks.find((p) => p.id === packId);
  await deleteOfflinePackFromDB(packId);
  const remaining = await loadOfflinePacksFromDB();

  if (target && typeof caches !== "undefined") {
    const stillUsedKeys = new Set<string>();
    for (const p of remaining) {
      for (const k of p.clip_keys || []) stillUsedKeys.add(k);
    }
    try {
      const cache = await caches.open(OFFLINE_AUDIO_CACHE);
      for (const key of target.clip_keys || []) {
        if (!stillUsedKeys.has(key)) {
          await cache.delete(offlineAudioCacheUrl(key)).catch(() => {});
        }
      }
    } catch {
      // ignore Cache Storage cleanup error
    }
  }
  return remaining;
}

export async function readOfflineClipBlob(audioKey: string): Promise<Blob | null> {
  if (!audioKey || typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(OFFLINE_AUDIO_CACHE);
    const resp = await cache.match(offlineAudioCacheUrl(audioKey));
    if (!resp) return null;
    const blob = await resp.blob();
    return blob && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

export async function writeOfflineClipBlob(audioKey: string, blob: Blob): Promise<void> {
  if (!audioKey || typeof caches === "undefined") return;
  const cache = await caches.open(OFFLINE_AUDIO_CACHE);
  const cleanResp = new Response(blob, {
    status: 200,
    headers: { "Content-Type": "audio/mpeg" },
  });
  await cache.put(offlineAudioCacheUrl(audioKey), cleanResp);
}

export async function hasOfflineClip(audioKey: string): Promise<boolean> {
  if (!audioKey || typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(OFFLINE_AUDIO_CACHE);
    const existing = await cache.match(offlineAudioCacheUrl(audioKey));
    return Boolean(existing);
  } catch {
    return false;
  }
}
