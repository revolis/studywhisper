import type {
  AuthLoginResponse,
  AuthStatusResponse,
  CredentialsPayload,
  DetectQuestionsResponse,
  DictationEvent,
  DictationSettings,
  DictationTimeline,
  EdgeCircuitStatus,
  EstimateTimelineResponse,
  ExportJob,
  ExportedFileItem,
  GenerateJobStatus,
  GenerateNoteResponse,
  GlossaryResponse,
  HealthResponse,
  IosLibraryMenuResponse,
  Language,
  LibraryBackupPayload,
  LibraryNote,
  NetworkConfig,
  NoteColor,
  NoteMetaPatch,
  ParseOptions,
  PreparePackResponse,
  ProviderName,
  ProviderStatusMap,
  ProviderUsageResponse,
  RemoteCommandResult,
  RemoteStatePayload,
  ReorderNoteItem,
  SampleItem,
  ShortcutRecipe,
  StorageStats,
  StudyProgressResponse,
  StudyProgressUpdatePayload,
  VoicesResponse,
} from "@/types/studywhisper";

export class UnauthorizedError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type UnauthorizedHandler = () => void;
let onUnauthorizedGlobal: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorizedGlobal = handler;
}

function notifyUnauthorized(): void {
  if (onUnauthorizedGlobal) {
    onUnauthorizedGlobal();
  }
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: string };
    if (data?.detail) return String(data.detail);
  } catch {
    // ignore non-json error bodies
  }
  return fallback;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  opts?: { allowUnauthorizedCallback?: boolean; fallbackError?: string },
): Promise<T> {
  const res = await fetch(url, init);
  if (res.status === 401) {
    if (opts?.allowUnauthorizedCallback !== false) {
      notifyUnauthorized();
    }
    const detail = await parseErrorDetail(res, "Authentication required");
    throw new UnauthorizedError(detail);
  }
  if (!res.ok) {
    const detail = await parseErrorDetail(res, opts?.fallbackError || `Request failed (${res.status})`);
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

/* ── Auth Endpoints (Always Public) ────────────────────────────────────── */

export function apiGetAuthStatus(): Promise<AuthStatusResponse> {
  return requestJson<AuthStatusResponse>("/api/auth/status", undefined, {
    allowUnauthorizedCallback: false,
    fallbackError: "Failed to check authentication status",
  });
}

export function apiLoginPin(pin: string): Promise<AuthLoginResponse> {
  return requestJson<AuthLoginResponse>(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    },
    {
      allowUnauthorizedCallback: false,
      fallbackError: "Incorrect PIN.",
    },
  );
}

export async function apiLogout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
}

/* ── Health, Voices, Samples & Network Config ──────────────────────────── */

export function apiGetHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health", undefined, {
    allowUnauthorizedCallback: false,
  });
}

export function apiGetVoices(): Promise<VoicesResponse> {
  return requestJson<VoicesResponse>("/api/voices");
}

export async function apiGetSamples(): Promise<SampleItem[]> {
  const data = await requestJson<{ samples: SampleItem[] }>("/api/samples");
  return data.samples || [];
}

export function apiGetNetworkConfig(): Promise<NetworkConfig> {
  return requestJson<NetworkConfig>("/api/network/config");
}

export function apiUpdateNetworkConfig(publicBaseUrl: string): Promise<NetworkConfig> {
  return requestJson<NetworkConfig>("/api/network/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ public_base_url: publicBaseUrl.trim() }),
  });
}

export async function apiSaveCredentials(
  payload: CredentialsPayload,
): Promise<{ ok: boolean; providers: ProviderStatusMap }> {
  return requestJson<{ ok: boolean; providers: ProviderStatusMap }>("/api/settings/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function apiTestVoiceSample(params: {
  provider: ProviderName;
  language: Language;
  voice: string;
  gentle_eq_enabled: boolean;
  rate?: number;
}): Promise<Blob> {
  const res = await fetch("/api/settings/test-voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, rate: params.rate ?? 0.9 }),
  });
  if (res.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorDetail(res, "Voice test failed"));
  }
  return await res.blob();
}

export function apiGetGlossary(): Promise<GlossaryResponse> {
  return requestJson<GlossaryResponse>("/api/settings/glossary");
}

export function apiSaveGlossary(payload: {
  use_defaults: boolean;
  custom: Record<string, string>;
}): Promise<GlossaryResponse> {
  return requestJson<GlossaryResponse>("/api/settings/glossary", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function apiGetProviderUsage(): Promise<ProviderUsageResponse> {
  return requestJson<ProviderUsageResponse>("/api/providers/usage");
}

export function apiResetFailoverCircuit(): Promise<{
  ok: boolean;
  edge_circuit: EdgeCircuitStatus;
}> {
  return requestJson<{ ok: boolean; edge_circuit: EdgeCircuitStatus }>(
    "/api/providers/reset-failover",
    { method: "POST" },
  );
}

/* ── Timeline, Questions & Audio Synthesis ─────────────────────────────── */

export function apiDetectQuestions(
  text: string,
  parse: ParseOptions,
  expression = "",
  settings?: DictationSettings,
): Promise<DetectQuestionsResponse> {
  return requestJson<DetectQuestionsResponse>("/api/questions/detect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      settings ? { text, parse, expression, settings } : { text, parse, expression },
    ),
  });
}

export function apiEstimateTimeline(
  text: string,
  settings: DictationSettings,
): Promise<EstimateTimelineResponse> {
  return requestJson<EstimateTimelineResponse>("/api/estimate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, settings }),
  });
}

export function apiBuildTimeline(
  text: string,
  settings: DictationSettings,
): Promise<DictationTimeline> {
  return requestJson<DictationTimeline>("/api/timeline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, settings }),
  });
}

export interface EventAudioFetchResult {
  blob: Blob;
  provider: string;
  didFailover: boolean;
  audioKey: string;
}

export async function apiFetchEventAudio(
  event: DictationEvent,
  settings: DictationSettings,
): Promise<EventAudioFetchResult> {
  const res = await fetch("/api/audio/event", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, settings }),
  });
  if (res.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorDetail(res, "TTS audio failed"));
  }
  const provider = res.headers.get("X-StudyWhisper-Provider") || settings.provider;
  const didFailover = res.headers.get("X-StudyWhisper-Failover") === "1";
  const audioKey = res.headers.get("X-StudyWhisper-Audio-Key") || event.audio_key || event.id;
  const blob = await res.blob();
  return { blob, provider, didFailover, audioKey };
}

export async function apiFetchSpellAudio(
  text: string,
  language: Language,
  settings: DictationSettings,
): Promise<Blob> {
  const res = await fetch("/api/audio/spell", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language, settings }),
  });
  if (res.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorDetail(res, "Could not generate spelling audio"));
  }
  return await res.blob();
}

export function apiPrepareOfflinePack(
  text: string,
  settings: DictationSettings,
): Promise<PreparePackResponse> {
  return requestJson<PreparePackResponse>("/api/audio/prepare-pack", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, settings }),
  });
}

export async function apiDownloadClip(clipUrl: string, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(clipUrl, signal ? { signal } : undefined);
  if (res.status === 401) {
    notifyUnauthorized();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    throw new ApiError(res.status, `Failed to download audio clip (${res.status})`);
  }
  return await res.blob();
}

/* ── Offline MP3 Export Endpoints ──────────────────────────────────────── */

export function apiStartMp3Export(params: {
  text: string;
  title: string;
  bitrate: string;
  settings: DictationSettings;
}): Promise<ExportJob> {
  return requestJson<ExportJob>("/api/export/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
}

export function apiGetExportStatus(jobId: string): Promise<ExportJob> {
  return requestJson<ExportJob>(`/api/export/status/${encodeURIComponent(jobId)}`);
}

export function apiCancelMp3Export(jobId: string): Promise<{ ok: boolean; status: string }> {
  return requestJson<{ ok: boolean; status: string }>(
    `/api/export/cancel/${encodeURIComponent(jobId)}`,
    { method: "POST" },
  );
}

export async function apiListExports(): Promise<ExportedFileItem[]> {
  const data = await requestJson<{ exports: ExportedFileItem[] }>("/api/exports");
  return data.exports || [];
}

export function apiDeleteExport(filename: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/exports/${encodeURIComponent(filename)}`, {
    method: "DELETE",
  });
}

/* ── Study Library Endpoints ───────────────────────────────────────────── */

export async function apiListLibrary(slim = false): Promise<LibraryNote[]> {
  const url = slim ? "/api/library?slim=1" : "/api/library";
  const data = await requestJson<{ notes: LibraryNote[] }>(url);
  return data.notes || [];
}

export function apiGetLibraryBackup(): Promise<LibraryBackupPayload> {
  return requestJson<LibraryBackupPayload>("/api/library/backup");
}

export function apiRestoreLibraryBackup(
  payload: LibraryBackupPayload,
): Promise<{ ok: boolean; restored_notes: number; restored_categories: number }> {
  return requestJson<{ ok: boolean; restored_notes: number; restored_categories: number }>(
    "/api/library/restore",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

export function apiGetStorageStats(): Promise<StorageStats> {
  return requestJson<StorageStats>("/api/storage/stats");
}

export function apiPruneClipCache(
  maxMb?: number,
): Promise<{ ok: boolean; pruned_clips: number; freed_bytes: number; stats: StorageStats }> {
  return requestJson<{
    ok: boolean;
    pruned_clips: number;
    freed_bytes: number;
    stats: StorageStats;
  }>("/api/storage/prune-cache", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(maxMb !== undefined ? { max_mb: maxMb } : {}),
  });
}

export function apiGetNote(noteId: string): Promise<LibraryNote> {
  return requestJson<LibraryNote>(`/api/library/${encodeURIComponent(noteId)}`);
}

export function apiSaveNote(payload: {
  id: string | null;
  title: string;
  raw_text: string;
  language: string;
  category?: string;
  color?: NoteColor;
  pinned?: boolean;
  settings: DictationSettings;
  last_event_index: number;
}): Promise<LibraryNote> {
  return requestJson<LibraryNote>("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function apiUpdateNoteProgress(noteId: string, lastEventIndex: number): Promise<void> {
  await fetch(`/api/library/${encodeURIComponent(noteId)}/progress`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ last_event_index: lastEventIndex }),
  }).catch(() => {});
}

export async function apiUpdateNoteStudyProgress(
  noteId: string,
  payload: StudyProgressUpdatePayload,
): Promise<StudyProgressResponse | null> {
  try {
    const res = await fetch(`/api/library/${encodeURIComponent(noteId)}/study-progress`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      notifyUnauthorized();
      return null;
    }
    if (!res.ok) return null;
    return (await res.json()) as StudyProgressResponse;
  } catch {
    return null;
  }
}

export async function apiDeleteNote(noteId: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/library/${encodeURIComponent(noteId)}`, {
    method: "DELETE",
  });
}

export function apiDuplicateNote(noteId: string): Promise<LibraryNote> {
  return requestJson<LibraryNote>(`/api/library/${encodeURIComponent(noteId)}/duplicate`, {
    method: "POST",
  });
}

export function apiUpdateNoteSettings(
  noteId: string,
  settings: DictationSettings,
): Promise<LibraryNote> {
  return requestJson<LibraryNote>(`/api/library/${encodeURIComponent(noteId)}/settings`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings }),
  });
}

export function apiGenerateNoteScript(
  noteId: string,
  opts?: { settings?: DictationSettings; prewarm_audio?: boolean },
): Promise<GenerateNoteResponse> {
  return requestJson<GenerateNoteResponse>(`/api/library/${encodeURIComponent(noteId)}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      settings: opts?.settings ?? null,
      prewarm_audio: opts?.prewarm_audio ?? true,
    }),
  });
}

export function apiStartNoteGeneration(
  noteId: string,
  body?: { settings?: DictationSettings; prewarm_audio?: boolean; only_if_cached?: boolean },
): Promise<GenerateJobStatus> {
  return requestJson<GenerateJobStatus>(
    `/api/library/${encodeURIComponent(noteId)}/generate/start`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        settings: body?.settings ?? null,
        prewarm_audio: body?.prewarm_audio ?? true,
        only_if_cached: body?.only_if_cached ?? false,
      }),
    },
  );
}

export function apiGetGenerateStatus(jobId: string): Promise<GenerateJobStatus> {
  return requestJson<GenerateJobStatus>(`/api/generate/status/${encodeURIComponent(jobId)}`);
}

export function apiCancelNoteGeneration(jobId: string): Promise<{ ok: boolean; status: string }> {
  return requestJson<{ ok: boolean; status: string }>(
    `/api/generate/cancel/${encodeURIComponent(jobId)}`,
    { method: "POST" },
  );
}

export function apiImportSampleAsNote(
  sampleId: string,
  title?: string,
): Promise<LibraryNote> {
  return requestJson<LibraryNote>(
    `/api/library/from-sample/${encodeURIComponent(sampleId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(title ? { title } : {}),
    },
  );
}

/* ── Phase 10: Note Categories, Pastel Color, Pinning & Reorder ────────── */

export function patchNoteMeta(noteId: string, meta: NoteMetaPatch): Promise<LibraryNote> {
  return requestJson<LibraryNote>(`/api/library/${encodeURIComponent(noteId)}/meta`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(meta),
  });
}

export async function reorderLibraryNotes(items: ReorderNoteItem[]): Promise<LibraryNote[]> {
  const data = await requestJson<{ ok: boolean; notes: LibraryNote[] }>("/api/library/reorder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  return data.notes || [];
}

export async function fetchCategories(): Promise<string[]> {
  const data = await requestJson<{ categories: string[] }>("/api/categories");
  return data.categories || [];
}

export async function createCategory(name: string): Promise<string[]> {
  const data = await requestJson<{ ok: boolean; categories: string[] }>("/api/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return data.categories || [];
}

export async function removeCategory(name: string): Promise<string[]> {
  const data = await requestJson<{ ok: boolean; categories: string[] }>(
    `/api/categories/${encodeURIComponent(name)}`,
    { method: "DELETE" },
  );
  return data.categories || [];
}

/* ── iPhone Shortcuts & Remote Control Endpoints ───────────────────────── */

export async function apiGetIosRecipes(): Promise<{ base_url: string; recipes: ShortcutRecipe[] }> {
  return requestJson<{ base_url: string; recipes: ShortcutRecipe[] }>("/api/ios/recipes");
}

export function apiGetIosLibraryMenu(): Promise<IosLibraryMenuResponse> {
  return requestJson<IosLibraryMenuResponse>("/api/ios/library/menu");
}

export async function apiPushRemoteState(payload: RemoteStatePayload): Promise<void> {
  await fetch("/api/remote/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

export function apiSendRemoteCommand(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<RemoteCommandResult> {
  return requestJson<RemoteCommandResult>("/api/remote/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...payload }),
  });
}

/* ── Clipboard Utility (Works over non-HTTPS home Wi-Fi LAN on iPhone) ─── */

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
