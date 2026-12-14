import { useMemo, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  HardDriveDownload,
  Loader2,
  Play,
  Search,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { formatBytes, getNoteSignature } from "@/lib/questions";

export function LibrarySheet() {
  const {
    libraryOpen,
    setLibraryOpen,
    isOnline,
    switchTab,
    offlinePacks,
    isPackingOffline,
    loadOfflinePack,
    packSpecificNote,
    libraryNotes,
    libraryLoading,
    openLibraryNote,
    requestConfirmDelete,
    unlockMobileAudio,
  } = useStudyWhisper();

  const [query, setQuery] = useState("");
  const normQuery = query.trim().toLowerCase();

  const filteredPacks = useMemo(() => {
    if (!normQuery) return offlinePacks;
    return offlinePacks.filter(
      (p) =>
        (p.title || "").toLowerCase().includes(normQuery) ||
        (p.language || "").toLowerCase().includes(normQuery) ||
        (p.raw_text || "").toLowerCase().includes(normQuery),
    );
  }, [offlinePacks, normQuery]);

  const filteredNotes = useMemo(() => {
    if (!normQuery) return libraryNotes;
    return libraryNotes.filter(
      (n) =>
        (n.title || "").toLowerCase().includes(normQuery) ||
        (n.language || "").toLowerCase().includes(normQuery) ||
        (n.raw_text || "").toLowerCase().includes(normQuery),
    );
  }, [libraryNotes, normQuery]);

  const packedIds = useMemo(
    () => new Set(offlinePacks.map((p) => p.id).filter(Boolean)),
    [offlinePacks],
  );
  const packedSignatures = useMemo(
    () => new Set(offlinePacks.map((p) => p.text_signature).filter(Boolean)),
    [offlinePacks],
  );

  const totalPackBytes = useMemo(
    () => offlinePacks.reduce((acc, p) => acc + (p.total_bytes || 0), 0),
    [offlinePacks],
  );

  return (
    <Sheet open={libraryOpen} onOpenChange={setLibraryOpen}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 sm:max-w-md"
      >
        <SheetHeader className="shrink-0 border-b border-border px-5 pt-5 pb-4 text-left">
          <SheetTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <BookOpen className="h-4 w-4 text-primary" />
            Saved Library &amp; School Packs
          </SheetTitle>
          <SheetDescription className="text-xs leading-relaxed">
            Study offline School Packs with zero signal or resume saved server notes.
          </SheetDescription>

          {/* Instant Filter Input */}
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter notes or offline packs..."
              aria-label="Filter saved library and offline packs"
              className="h-9 rounded-xl pr-8 pl-9 text-xs"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          <div className="space-y-5">
            {/* Section 1: Offline School Packs */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDriveDownload className="h-3.5 w-3.5 text-status-success" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Offline School Packs (0-Signal)
                  </h3>
                </div>
                <Badge
                  variant="outline"
                  className="rounded-full border-status-success/30 bg-status-success/10 text-[11px] font-medium text-status-success tabular-nums"
                >
                  {offlinePacks.length} packed
                  {totalPackBytes > 0 ? ` · ${formatBytes(totalPackBytes)}` : ""}
                </Badge>
              </div>

              {filteredPacks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
                  {offlinePacks.length === 0
                    ? "No notes packed for offline school study yet. Click Pack for School on any note."
                    : "No offline packs match your search."}
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredPacks.map((pack) => {
                    const qCount = pack.timeline?.all_questions?.length || 0;
                    const kbps = pack.settings?.audio_quality === "low_data" ? "48 kbps" : "96 kbps";
                    return (
                      <div
                        key={pack.id}
                        className="rounded-xl border border-border bg-card p-3 transition-colors hover:bg-muted/30"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-foreground">
                              {pack.title}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span className="inline-flex items-center gap-1 font-medium text-status-success">
                                <CheckCircle2 className="h-3 w-3" />
                                Offline Ready
                              </span>
                              <span>·</span>
                              <span className="tabular-nums">{pack.clip_count} clips</span>
                              {qCount > 0 && (
                                <>
                                  <span>·</span>
                                  <span className="tabular-nums">{qCount} Qs</span>
                                </>
                              )}
                              <span>·</span>
                              <span className="tabular-nums">
                                {formatBytes(pack.total_bytes)} ({kbps})
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="mt-2.5 flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 flex-1 gap-1.5 rounded-lg text-xs font-medium"
                            onClick={() => {
                              unlockMobileAudio();
                              loadOfflinePack(pack, true);
                              setLibraryOpen(false);
                            }}
                          >
                            <Play className="h-3.5 w-3.5" />
                            Study Offline
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`Remove offline pack ${pack.title}`}
                            onClick={() =>
                              requestConfirmDelete({
                                kind: "pack",
                                id: pack.id,
                                title: pack.title,
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <Separator />

            {/* Section 2: Server Study Library */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-3.5 w-3.5 text-primary" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Server Study Library
                  </h3>
                </div>
                {isOnline ? (
                  <Badge variant="secondary" className="rounded-full text-[11px] tabular-nums">
                    {libraryNotes.length} saved
                  </Badge>
                ) : (
                  <Badge
                    variant="outline"
                    className="gap-1 rounded-full text-[11px] text-muted-foreground"
                  >
                    <WifiOff className="h-3 w-3" />
                    Offline
                  </Badge>
                )}
              </div>

              {!isOnline ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
                  Server library is unavailable offline. Open any Offline School Pack above to
                  study with zero signal.
                </div>
              ) : libraryLoading && libraryNotes.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading saved notes...
                </div>
              ) : filteredNotes.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
                  {libraryNotes.length === 0
                    ? "No saved notes yet. Save a note in Prepare Notes to resume anytime."
                    : "No saved notes match your search."}
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredNotes.map((note) => {
                    const isPacked =
                      packedIds.has(`note:${note.id}`) ||
                      packedIds.has(note.id) ||
                      packedSignatures.has(getNoteSignature(note.raw_text));
                    const resumeStep =
                      note.last_event_index && note.last_event_index > 0
                        ? `Resume #${note.last_event_index + 1}`
                        : "Start";

                    return (
                      <div
                        key={note.id}
                        className="rounded-xl border border-border bg-card p-3 transition-colors hover:bg-muted/30"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-foreground">
                              {note.title}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span className="uppercase">{note.language || "en"}</span>
                              <span>·</span>
                              <span className="tabular-nums">{resumeStep}</span>
                              {isPacked && (
                                <>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-0.5 font-medium text-status-success">
                                    <CheckCircle2 className="h-3 w-3" />
                                    Packed
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2.5 flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="h-8 flex-1 gap-1.5 rounded-lg text-xs font-medium"
                            onClick={() => void openLibraryNote(note)}
                          >
                            <BookOpen className="h-3.5 w-3.5" />
                            Open
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
                            disabled={isPackingOffline}
                            onClick={() => {
                              setLibraryOpen(false);
                              switchTab("prepare");
                              void packSpecificNote({
                                id: note.id,
                                title: note.title,
                                raw_text: note.raw_text,
                              });
                            }}
                            title="Download all audio clips for zero-signal school study"
                          >
                            <HardDriveDownload className="h-3.5 w-3.5" />
                            Pack
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`Delete note ${note.title}`}
                            onClick={() =>
                              requestConfirmDelete({
                                kind: "note",
                                id: note.id,
                                title: note.title,
                              })
                            }
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
