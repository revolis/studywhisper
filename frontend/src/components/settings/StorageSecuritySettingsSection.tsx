import { useCallback, useEffect, useRef, useState } from "react";
import {
  Database,
  Download,
  FileAudio,
  HardDrive,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
} from "lucide-react";
import { toast } from "sonner";
import { LiquidGlassButton } from "@/components/liquid-glass/button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  apiGetLibraryBackup,
  apiGetStorageStats,
  apiPruneClipCache,
  apiRestoreLibraryBackup,
} from "@/lib/api";
import { formatRelativeTime } from "@/lib/noteColors";
import { formatBytes } from "@/lib/questions";
import type { LibraryBackupPayload, StorageStats } from "@/types/studywhisper";

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function StorageSecuritySettingsSection() {
  const {
    isOnline,
    authEnabled,
    authenticated,
    publicUnprotectedWarning,
    lockAndLogout,
    refreshLibraryNotes,
    exportsList,
    refreshExportsList,
    deleteExportedMp3,
  } = useStudyWhisper();

  const [stats, setStats] = useState<StorageStats | null>(null);
  const [statsLoadedOnce, setStatsLoadedOnce] = useState(false);
  const [loadingStats, setLoadingStats] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [refreshingExports, setRefreshingExports] = useState(false);
  const [deletingFilename, setDeletingFilename] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadStats = useCallback(async () => {
    if (!navigator.onLine) return;
    setLoadingStats(true);
    try {
      const data = await apiGetStorageStats();
      setStats(data);
    } catch {
      // ignore transient error
    } finally {
      setStatsLoadedOnce(true);
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void apiGetStorageStats()
      .then((data) => {
        if (!cancelled) {
          setStats(data);
          setStatsLoadedOnce(true);
        }
      })
      .catch(() => {
        if (!cancelled) setStatsLoadedOnce(true);
      });
    void refreshExportsList();
    return () => {
      cancelled = true;
    };
  }, [isOnline, refreshExportsList]);

  const handleDownloadBackup = async () => {
    if (!isOnline) return;
    try {
      const payload = await apiGetLibraryBackup();
      const jsonText = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `StudyWhisper_Backup_${todayIsoDate()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const count = Array.isArray(payload.notes) ? payload.notes.length : 0;
      toast.success(`Downloaded backup (${count} ${count === 1 ? "note" : "notes"})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not export backup");
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setRestoringBackup(true);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Partial<LibraryBackupPayload>;
      if (!parsed || !Array.isArray(parsed.notes)) {
        toast.error("Invalid backup file — expected a StudyWhisper JSON backup.");
        return;
      }
      const payload: LibraryBackupPayload = {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        exported_at: typeof parsed.exported_at === "string" ? parsed.exported_at : "",
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        notes: parsed.notes,
      };
      const res = await apiRestoreLibraryBackup(payload);
      await refreshLibraryNotes();
      void loadStats();
      toast.success(
        `Restored ${res.restored_notes} ${res.restored_notes === 1 ? "note" : "notes"}` +
          (res.restored_categories > 0 ? ` & ${res.restored_categories} subjects` : ""),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not restore backup file");
    } finally {
      setRestoringBackup(false);
    }
  };

  const handlePruneCache = async () => {
    if (!isOnline) return;
    try {
      const res = await apiPruneClipCache();
      if (res.stats) {
        setStats(res.stats);
      } else {
        void loadStats();
      }
      if (res.pruned_clips > 0) {
        toast.success(
          `Cleaned ${res.pruned_clips} old ${res.pruned_clips === 1 ? "clip" : "clips"} (freed ${formatBytes(res.freed_bytes) || "0 KB"})`,
        );
      } else {
        toast("Audio cache is already compact and within its cap.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not clean audio cache");
    }
  };

  const handleRefreshExports = async () => {
    setRefreshingExports(true);
    try {
      await refreshExportsList();
      void loadStats();
    } finally {
      setRefreshingExports(false);
    }
  };

  const handleDeleteExport = async (filename: string) => {
    if (deletingFilename) return;
    setDeletingFilename(filename);
    try {
      await deleteExportedMp3(filename);
      void loadStats();
    } finally {
      setDeletingFilename(null);
    }
  };

  const capBytes = (stats?.max_cache_mb ?? 500) * 1024 * 1024;
  const cachePct =
    stats && capBytes > 0 ? Math.min(100, Math.round((stats.clip_bytes / capBytes) * 100)) : 0;

  return (
    <div className="space-y-5">
      {/* 1. Library Backup & Restore */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <HardDrive className="h-4 w-4 text-primary" />
            Library Backup &amp; Restore
          </CardTitle>
          <CardDescription className="text-xs leading-relaxed">
            Saves all notes, subjects, pastel colors, pins, per-note voice settings, and study
            progress. Restore merges non-destructively without deleting existing notes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleRestoreFileChange(e)}
            className="hidden"
            aria-hidden="true"
          />
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <LiquidGlassButton
              material="tinted"
              size="md"
              icon={<Download className="h-4 w-4" />}
              iconPosition="start"
              disabled={!isOnline}
              onClick={handleDownloadBackup}
              pendingAnnouncement="Downloading library backup"
              className="h-10 w-full rounded-xl bg-primary text-xs text-primary-foreground shadow-xs"
            >
              Download Backup (.json)
            </LiquidGlassButton>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!isOnline || restoringBackup}
              onClick={() => fileInputRef.current?.click()}
              className="h-10 gap-2 rounded-xl text-xs font-medium"
            >
              {restoringBackup ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>Restore Backup (.json)</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* 2. Server Storage & Audio Cache */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <Database className="h-4 w-4 text-primary" />
                Server Storage &amp; Audio Cache
              </CardTitle>
              <CardDescription className="text-xs leading-relaxed">
                Cached neural voice clips, exported MP3s, and local SQLite notes database.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!isOnline || loadingStats}
              onClick={() => void loadStats()}
              aria-label="Refresh storage stats"
              title="Refresh storage stats"
              className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className={loadingStats ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-3.5">
          {!isOnline ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
              Reconnect online to inspect server cache and database usage.
            </p>
          ) : (loadingStats || !statsLoadedOnce) && !stats ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-muted/35 py-6 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <span>Checking server storage...</span>
            </div>
          ) : stats ? (
            <>
              <div className="space-y-2 rounded-xl border border-border bg-muted/35 p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">Voice Clip Cache</span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {formatBytes(stats.clip_bytes) || "0 KB"}{" "}
                    <span className="font-normal text-muted-foreground">
                      / {stats.max_cache_mb} MB cap
                    </span>
                  </span>
                </div>
                <Progress value={cachePct} className="h-1.5" />
                <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-muted-foreground">
                  <span>{stats.clip_count.toLocaleString()} cached audio clips</span>
                  <span>{cachePct}% of cap</span>
                </div>
              </div>

              <div className="ios-grouped-list">
                <div className="ios-grouped-row">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <FileAudio className="h-3.5 w-3.5 text-primary" />
                    <span>Exported MP3s</span>
                  </div>
                  <Badge variant="secondary" className="rounded-full text-[11px] tabular-nums">
                    {stats.export_count} {stats.export_count === 1 ? "file" : "files"}
                    {stats.export_bytes > 0 ? ` · ${formatBytes(stats.export_bytes)}` : ""}
                  </Badge>
                </div>

                <div className="ios-grouped-row">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <Database className="h-3.5 w-3.5 text-primary" />
                    <span>Notes Database (SQLite)</span>
                  </div>
                  <Badge variant="secondary" className="rounded-full text-[11px] tabular-nums">
                    {formatBytes(stats.db_bytes) || "0 KB"}
                  </Badge>
                </div>
              </div>

              <LiquidGlassButton
                material="clear"
                size="sm"
                icon={<Trash2 className="h-3.5 w-3.5" />}
                iconPosition="start"
                disabled={!isOnline}
                onClick={handlePruneCache}
                pendingAnnouncement="Cleaning old audio cache"
                className="h-9 w-full rounded-xl text-xs"
              >
                Clean Old Cache
              </LiquidGlassButton>
            </>
          ) : (
            <p className="rounded-xl border border-dashed border-border px-4 py-4 text-center text-xs text-muted-foreground">
              Unable to load storage statistics right now.
            </p>
          )}
        </CardContent>
      </Card>

      {/* 3. Exported MP3s History Manager */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                <FileAudio className="h-4 w-4 text-primary" />
                Exported MP3s History
              </CardTitle>
              {exportsList.length > 0 && (
                <Badge variant="secondary" className="rounded-full text-[11px] tabular-nums">
                  {exportsList.length}
                </Badge>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!isOnline || refreshingExports}
              onClick={() => void handleRefreshExports()}
              aria-label="Refresh exported MP3s"
              className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
            >
              <RefreshCw
                className={refreshingExports ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
              />
            </Button>
          </div>
          <CardDescription className="text-xs leading-relaxed">
            Download or remove previously mastered offline MP3 dictation files. Export new MP3s
            directly from any note&apos;s Download button.
          </CardDescription>
        </CardHeader>

        <CardContent>
          {exportsList.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
              No exported MP3 files yet. Tap the Download icon on any note to export an MP3.
            </p>
          ) : (
            <div className="ios-grouped-list">
              {exportsList.map((item) => {
                const dateLabel = formatRelativeTime(item.modified_at);
                const isDeletingThis = deletingFilename === item.filename;
                return (
                  <div key={item.filename} className="ios-grouped-row gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <FileAudio className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-foreground">
                          {item.filename}
                        </div>
                        <div className="text-[11px] text-muted-foreground tabular-nums">
                          {formatBytes(item.size_bytes) || "0 KB"}
                          {dateLabel ? ` · ${dateLabel}` : ""}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        asChild
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs"
                      >
                        <a href={item.download_url} download={item.filename}>
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={!isOnline || deletingFilename !== null}
                        onClick={() => void handleDeleteExport(item.filename)}
                        aria-label={`Delete ${item.filename}`}
                        title="Delete exported MP3"
                        className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                      >
                        {isDeletingThis ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. Security & PIN Lock */}
      <Card className="apple-card border-border">
        <CardHeader className="pb-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Lock className="h-4 w-4 text-primary" />
              Security &amp; PIN Lock
            </CardTitle>

            {authEnabled && authenticated ? (
              <Badge
                variant="outline"
                className="gap-1 rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-medium text-status-success"
              >
                <ShieldCheck className="h-3 w-3" />
                Protected with PIN
              </Badge>
            ) : publicUnprotectedWarning ? (
              <Badge
                variant="outline"
                className="gap-1 rounded-full border-status-warning/35 bg-status-warning/12 text-[11px] font-medium text-status-warning"
              >
                <ShieldAlert className="h-3 w-3" />
                PIN Recommended
              </Badge>
            ) : (
              <Badge variant="secondary" className="gap-1 rounded-full text-[11px] font-medium">
                <Wifi className="h-3 w-3" />
                Local Wi-Fi Mode
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs leading-relaxed">
            {authEnabled && authenticated
              ? "StudyWhisper is locked behind your server PIN. Lock this device when stepping away."
              : publicUnprotectedWarning
                ? "A public URL is configured without STUDYWHISPER_PIN. Set STUDYWHISPER_PIN in .env and restart before sharing or using cloud TTS keys."
                : "Running privately on local Wi-Fi. Set STUDYWHISPER_PIN in .env if you expose StudyWhisper over the internet."}
          </CardDescription>
        </CardHeader>

        {authEnabled && authenticated && (
          <CardContent>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void lockAndLogout()}
              className="h-9 gap-1.5 rounded-xl px-4 text-xs font-semibold"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Lock StudyWhisper</span>
            </Button>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
