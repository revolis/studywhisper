import type { LibraryNote } from "@/types/studywhisper";

const STUDY_PROGRESS_STORAGE_KEY = "studywhisper_study_progress_v1";

export interface LocalStudyProgress {
  lastEventIndex: number;
  lastQuestionId: string;
  completedQuestionIds: string[];
  flaggedQuestionIds: string[];
  updatedAt: string;
}

type StudyProgressStore = Record<string, LocalStudyProgress>;

function normalizeIdList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const s = String(item ?? "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function readStore(): StudyProgressStore {
  try {
    const raw = localStorage.getItem(STUDY_PROGRESS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as StudyProgressStore;
  } catch {
    return {};
  }
}

function writeStore(store: StudyProgressStore): void {
  try {
    localStorage.setItem(STUDY_PROGRESS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore private mode / quota errors
  }
}

export function loadLocalStudyProgress(noteId: string | null | undefined): LocalStudyProgress | null {
  const id = (noteId || "").trim();
  if (!id) return null;
  const store = readStore();
  const entry = store[id];
  if (!entry || typeof entry !== "object") return null;
  return {
    lastEventIndex: Math.max(0, Math.round(Number(entry.lastEventIndex) || 0)),
    lastQuestionId: String(entry.lastQuestionId || ""),
    completedQuestionIds: normalizeIdList(entry.completedQuestionIds),
    flaggedQuestionIds: normalizeIdList(entry.flaggedQuestionIds),
    updatedAt: String(entry.updatedAt || ""),
  };
}

export function saveLocalStudyProgress(
  noteId: string | null | undefined,
  patch: Partial<Omit<LocalStudyProgress, "updatedAt">> & { updatedAt?: string },
): LocalStudyProgress | null {
  const id = (noteId || "").trim();
  if (!id) return null;
  const store = readStore();
  const prev = loadLocalStudyProgress(id);
  const next: LocalStudyProgress = {
    lastEventIndex:
      patch.lastEventIndex !== undefined
        ? Math.max(0, Math.round(Number(patch.lastEventIndex) || 0))
        : (prev?.lastEventIndex ?? 0),
    lastQuestionId:
      patch.lastQuestionId !== undefined
        ? String(patch.lastQuestionId || "")
        : (prev?.lastQuestionId ?? ""),
    completedQuestionIds:
      patch.completedQuestionIds !== undefined
        ? normalizeIdList(patch.completedQuestionIds)
        : (prev?.completedQuestionIds ?? []),
    flaggedQuestionIds:
      patch.flaggedQuestionIds !== undefined
        ? normalizeIdList(patch.flaggedQuestionIds)
        : (prev?.flaggedQuestionIds ?? []),
    updatedAt: patch.updatedAt || new Date().toISOString(),
  };
  store[id] = next;
  writeStore(store);
  return next;
}

export function clearLocalStudyProgress(noteId: string | null | undefined): void {
  const id = (noteId || "").trim();
  if (!id) return;
  const store = readStore();
  if (id in store) {
    delete store[id];
    writeStore(store);
  }
}

export function loadAllLocalStudyProgress(): StudyProgressStore {
  return readStore();
}

type ServerProgressFields = Pick<
  LibraryNote,
  | "last_event_index"
  | "last_question_id"
  | "completed_question_ids"
  | "flagged_question_ids"
  | "updated_at"
>;

/**
 * Safely reconcile offline-first local study progress with server note fields.
 * - Offline or when only local progress exists -> uses local progress verbatim.
 * - Fresh device with no local entry -> adopts server progress.
 * - Both present -> prefers whichever was updated more recently (with a small clock tolerance),
 *   so explicit un-check / un-flag actions stay respected while cross-device sync still works.
 */
export function mergeStudyProgress(
  local: LocalStudyProgress | null,
  serverNote?: ServerProgressFields | null,
): LocalStudyProgress {
  const server: LocalStudyProgress = {
    lastEventIndex: Math.max(0, Math.round(Number(serverNote?.last_event_index) || 0)),
    lastQuestionId: String(serverNote?.last_question_id || ""),
    completedQuestionIds: normalizeIdList(serverNote?.completed_question_ids),
    flaggedQuestionIds: normalizeIdList(serverNote?.flagged_question_ids),
    updatedAt: String(serverNote?.updated_at || ""),
  };

  if (!local) return server;
  if (!serverNote) return local;

  const localHasAny =
    local.lastEventIndex > 0 ||
    Boolean(local.lastQuestionId) ||
    local.completedQuestionIds.length > 0 ||
    local.flaggedQuestionIds.length > 0;
  const serverHasAny =
    server.lastEventIndex > 0 ||
    Boolean(server.lastQuestionId) ||
    server.completedQuestionIds.length > 0 ||
    server.flaggedQuestionIds.length > 0;

  if (!localHasAny && serverHasAny) {
    return server;
  }

  const localTs = Date.parse(local.updatedAt || "");
  const serverTs = Date.parse(server.updatedAt || "");
  if (Number.isFinite(serverTs) && (!Number.isFinite(localTs) || serverTs > localTs + 5000)) {
    return server;
  }

  return local;
}
