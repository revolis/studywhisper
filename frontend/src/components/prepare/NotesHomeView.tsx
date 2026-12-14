import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronDown,
  FileText,
  LayoutGrid,
  List,
  Loader2,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import {
  detectLanguageCategory,
  getNoteColorStyle,
  SIDEBAR_FILTER_COLORS,
} from "@/lib/noteColors";
import { findMatchingOfflinePackForText } from "@/lib/offlineStorage";
import { cn } from "@/lib/utils";
import type {
  LibraryNote,
  NoteColor,
  OfflinePackRecord,
  ReorderNoteItem,
} from "@/types/studywhisper";
import { NoteCard } from "./NoteCard";
import {
  ARCHIVED_FILTER_KEY,
  NotesFilterSidebar,
  OFFLINE_FILTER_KEY,
} from "./NotesFilterSidebar";

type NoteStatusFilter = "all" | "ready" | "in_progress" | "stale" | "draft";
type NoteSortMode = "manual" | "recent" | "shortest" | "longest";

const STATUS_FILTER_PILLS: { id: NoteStatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "in_progress", label: "In Progress" },
  { id: "stale", label: "Needs Update" },
  { id: "draft", label: "Draft" },
];

const SORT_MODE_OPTIONS: { id: NoteSortMode; label: string }[] = [
  { id: "manual", label: "Manual" },
  { id: "recent", label: "Recent" },
  { id: "shortest", label: "Shortest" },
  { id: "longest", label: "Longest" },
];

const SAMPLE_LABELS: Record<string, { label: string; hint: string }> = {
  nepali_marketing: { label: "Nepali Q&A Sample", hint: "नेपाली · 1 Q · 10 Marks" },
  english_mis: { label: "English Q&A Sample", hint: "EN · 1 Q · 15 Marks" },
  multi_question_set: { label: "15-Question Exam Set", hint: "EN + ने · Q1–Q15 Full Set" },
  short_bilingual: { label: "Quick Bilingual Test", hint: "EN + ने · 2 Qs · ~1 min" },
};

interface HomeNoteEntry {
  note: LibraryNote;
  offlinePack: OfflinePackRecord | null;
  isOfflineOnly: boolean;
}

interface DragState {
  noteId: string;
  originSection: "pinned" | "notes";
  startX: number;
  startY: number;
  activated: boolean;
  overNoteId: string | null;
  overPosition: "before" | "after";
  overSection: "pinned" | "notes" | null;
}

export function NotesHomeView() {
  const {
    isOnline,
    libraryNotes,
    libraryLoading,
    offlinePacks,
    categories,
    notesViewMode,
    setNotesViewMode,
    reorderNotes,
    samples,
    setNewNoteDialogOpen,
    createNewNote,
    importSampleAsNote,
  } = useStudyWhisper();

  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedColor, setSelectedColor] = useState<NoteColor | null>(null);
  const [statusFilter, setStatusFilter] = useState<NoteStatusFilter>("all");
  const [sortMode, setSortMode] = useState<NoteSortMode>("manual");
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [importingSampleId, setImportingSampleId] = useState<string | null>(null);
  const [importingMd, setImportingMd] = useState(false);
  const mdFileInputRef = useRef<HTMLInputElement | null>(null);

  // Native Pointer Drag-and-Drop state (Desktop mouse + iPhone 17 touch)
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const libraryNotesRef = useRef(libraryNotes);
  const viewModeRef = useRef(notesViewMode);

  useEffect(() => {
    libraryNotesRef.current = libraryNotes;
    viewModeRef.current = notesViewMode;
  });

  // Merge SQLite notes + any offline-only IndexedDB packs
  const mergedNotes = useMemo<HomeNoteEntry[]>(() => {
    const entries: HomeNoteEntry[] = [];
    const matchedPackIds = new Set<string>();

    for (const note of libraryNotes) {
      const matchedPack = findMatchingOfflinePackForText(offlinePacks, note.raw_text, note.id);
      if (matchedPack) matchedPackIds.add(matchedPack.id);
      entries.push({ note, offlinePack: matchedPack, isOfflineOnly: false });
    }

    for (const pack of offlinePacks) {
      if (matchedPackIds.has(pack.id)) continue;
      const lang = pack.language || pack.timeline?.document?.primary_language || "en";
      const syntheticNote: LibraryNote = {
        id: pack.id,
        title: pack.title || "Offline Study Pack",
        raw_text: pack.raw_text || "",
        language: lang,
        settings: pack.settings,
        script_status: "ready",
        generated_at: pack.packed_at,
        question_count: pack.timeline?.all_questions?.length ?? 0,
        chunk_count: pack.timeline?.chunk_count ?? 0,
        estimated_sec: pack.timeline?.estimated_total_sec ?? 0,
        category: pack.category || (lang === "ne" ? "Nepali" : "General"),
        color: pack.color || "default",
        pinned: Boolean(pack.pinned),
        sort_order: pack.sort_order ?? 0,
        updated_at: pack.packed_at,
      };
      entries.push({ note: syntheticNote, offlinePack: pack, isOfflineOnly: true });
    }

    return entries;
  }, [libraryNotes, offlinePacks]);

  // Live category, offline & archived counts (archived notes stay separate from active counts)
  const { categoryCounts, offlineCount, archivedCount, activeTotalCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let off = 0;
    let arch = 0;
    let active = 0;
    for (const entry of mergedNotes) {
      if (entry.note.archived) {
        arch++;
        continue;
      }
      active++;
      const cat = entry.note.category || (entry.note.language === "ne" ? "Nepali" : "General");
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
      if (entry.offlinePack) off++;
    }
    return {
      categoryCounts: counts,
      offlineCount: off,
      archivedCount: arch,
      activeTotalCount: active,
    };
  }, [mergedNotes]);

  const effectiveSelectedCategory =
    selectedCategory &&
    selectedCategory !== OFFLINE_FILTER_KEY &&
    selectedCategory !== ARCHIVED_FILTER_KEY &&
    !categories.includes(selectedCategory)
      ? null
      : selectedCategory === OFFLINE_FILTER_KEY && offlineCount === 0
        ? null
        : selectedCategory;

  const isArchivedView = effectiveSelectedCategory === ARCHIVED_FILTER_KEY;

  const hasActiveFilter = Boolean(
    effectiveSelectedCategory !== null ||
      selectedColor !== null ||
      statusFilter !== "all" ||
      sortMode !== "manual" ||
      searchQuery.trim().length > 0,
  );

  // Filtered & sorted notes list
  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = mergedNotes.filter(({ note, offlinePack }) => {
      const archived = Boolean(note.archived);
      if (effectiveSelectedCategory === ARCHIVED_FILTER_KEY) {
        if (!archived) return false;
      } else {
        if (archived) return false;
        if (effectiveSelectedCategory === OFFLINE_FILTER_KEY) {
          if (!offlinePack) return false;
        } else if (effectiveSelectedCategory !== null) {
          const cat = note.category || (note.language === "ne" ? "Nepali" : "General");
          if (cat !== effectiveSelectedCategory) return false;
        }
      }

      if (selectedColor !== null) {
        const col = note.color || "default";
        if (col !== selectedColor) return false;
      }

      if (statusFilter !== "all") {
        const st = note.script_status || (offlinePack ? "ready" : "not_generated");
        if (statusFilter === "ready" && st !== "ready") return false;
        if (statusFilter === "stale" && st !== "stale") return false;
        if (statusFilter === "draft" && st !== "not_generated") return false;
        if (statusFilter === "in_progress") {
          const hasProgress =
            (note.completed_question_ids?.length ?? 0) > 0 || (note.last_event_index ?? 0) > 0;
          if (!hasProgress) return false;
        }
      }

      if (q) {
        const cat = (note.category || "").toLowerCase();
        const matches =
          (note.title || "").toLowerCase().includes(q) ||
          (note.snippet || "").toLowerCase().includes(q) ||
          (note.raw_text || "").toLowerCase().includes(q) ||
          cat.includes(q);
        if (!matches) return false;
      }
      return true;
    });

    if (sortMode === "manual") return matched;

    return [...matched].sort((a, b) => {
      if (sortMode === "recent") {
        const ta = String(a.note.updated_at || a.note.created_at || "");
        const tb = String(b.note.updated_at || b.note.created_at || "");
        return tb.localeCompare(ta);
      }
      const sa = a.note.estimated_sec || a.offlinePack?.timeline?.estimated_total_sec || 0;
      const sb = b.note.estimated_sec || b.offlinePack?.timeline?.estimated_total_sec || 0;
      if (sortMode === "shortest") {
        const va = sa > 0 ? sa : Number.MAX_SAFE_INTEGER;
        const vb = sb > 0 ? sb : Number.MAX_SAFE_INTEGER;
        return va - vb;
      }
      return sb - sa;
    });
  }, [mergedNotes, effectiveSelectedCategory, selectedColor, statusFilter, sortMode, searchQuery]);

  const pinnedEntries = useMemo(
    () => filteredNotes.filter((e) => Boolean(e.note.pinned)),
    [filteredNotes],
  );
  const unpinnedEntries = useMemo(
    () => filteredNotes.filter((e) => !e.note.pinned),
    [filteredNotes],
  );

  const canReorder = isOnline && !hasActiveFilter && libraryNotes.length >= 1;

  // Commit atomic reorder to StudyWhisperContext
  const commitReorder = useCallback(
    (
      draggedId: string,
      targetSection: "pinned" | "notes",
      overNoteId: string | null,
      overPosition: "before" | "after",
    ) => {
      const allServerNotes = libraryNotesRef.current;
      if (!allServerNotes.some((n) => n.id === draggedId)) return;

      const prevPinnedIds = allServerNotes.filter((n) => Boolean(n.pinned)).map((n) => n.id);
      const prevUnpinnedIds = allServerNotes.filter((n) => !n.pinned).map((n) => n.id);

      const nextPinnedIds = prevPinnedIds.filter((id) => id !== draggedId);
      const nextUnpinnedIds = prevUnpinnedIds.filter((id) => id !== draggedId);

      const targetList = targetSection === "pinned" ? nextPinnedIds : nextUnpinnedIds;

      if (overNoteId && targetList.includes(overNoteId)) {
        const idx = targetList.indexOf(overNoteId);
        const insertAt = overPosition === "after" ? idx + 1 : idx;
        targetList.splice(insertAt, 0, draggedId);
      } else if (targetSection === "pinned" && !prevPinnedIds.includes(draggedId)) {
        // Dragging into PINNED section zone places nicely at top of PINNED
        targetList.unshift(draggedId);
      } else {
        targetList.push(draggedId);
      }

      // Skip no-op reorder
      const samePinned =
        nextPinnedIds.length === prevPinnedIds.length &&
        nextPinnedIds.every((id, i) => id === prevPinnedIds[i]);
      const sameUnpinned =
        nextUnpinnedIds.length === prevUnpinnedIds.length &&
        nextUnpinnedIds.every((id, i) => id === prevUnpinnedIds[i]);
      if (samePinned && sameUnpinned) return;

      const items: ReorderNoteItem[] = [
        ...nextPinnedIds.map((id, i) => ({ id, pinned: true, sort_order: i })),
        ...nextUnpinnedIds.map((id, i) => ({ id, pinned: false, sort_order: i })),
      ];
      void reorderNotes(items);
    },
    [reorderNotes],
  );

  // Keyboard accessible Move Up / Move Down within section
  const handleMoveWithinSection = useCallback(
    (noteId: string, direction: -1 | 1) => {
      if (!canReorder) return;
      const allServerNotes = libraryNotesRef.current;
      const target = allServerNotes.find((n) => n.id === noteId);
      if (!target) return;

      const pinnedIds = allServerNotes.filter((n) => Boolean(n.pinned)).map((n) => n.id);
      const unpinnedIds = allServerNotes.filter((n) => !n.pinned).map((n) => n.id);

      const list = target.pinned ? pinnedIds : unpinnedIds;
      const idx = list.indexOf(noteId);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return;

      [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];

      const items: ReorderNoteItem[] = [
        ...pinnedIds.map((id, i) => ({ id, pinned: true, sort_order: i })),
        ...unpinnedIds.map((id, i) => ({ id, pinned: false, sort_order: i })),
      ];
      void reorderNotes(items);
    },
    [canReorder, reorderNotes],
  );

  const handleDragHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, noteId: string) => {
      if (!canReorder) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const note = libraryNotesRef.current.find((n) => n.id === noteId);
      if (!note) return;

      e.preventDefault();
      e.stopPropagation();

      const initial: DragState = {
        noteId,
        originSection: note.pinned ? "pinned" : "notes",
        startX: e.clientX,
        startY: e.clientY,
        activated: false,
        overNoteId: null,
        overPosition: "before",
        overSection: null,
      };
      dragStateRef.current = initial;
      setDragState(initial);
    },
    [canReorder],
  );

  // Global pointer tracking while dragging (zero npm DnD dependencies, works on Desktop + iPhone 17!)
  const isDragSessionOpen = dragState !== null;
  useEffect(() => {
    if (!isDragSessionOpen) return;

    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const onPointerMove = (e: PointerEvent) => {
      const cur = dragStateRef.current;
      if (!cur) return;

      const dist = Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY);
      const activated = cur.activated || dist >= 4;
      if (!activated) return;

      let overNoteId: string | null = null;
      let overPosition: "before" | "after" = "before";
      let overSection: "pinned" | "notes" | null = null;

      const hitEls = document.elementsFromPoint(e.clientX, e.clientY);
      for (const el of hitEls) {
        const cardEl = el.closest("[data-note-drop-id]") as HTMLElement | null;
        if (cardEl) {
          const hitId = cardEl.getAttribute("data-note-drop-id");
          const hitSec = cardEl.getAttribute("data-note-section") as "pinned" | "notes" | null;
          if (hitId && hitId !== cur.noteId) {
            overNoteId = hitId;
            overSection = hitSec;
            const rect = cardEl.getBoundingClientRect();
            if (viewModeRef.current === "grid") {
              overPosition = e.clientX > rect.left + rect.width / 2 ? "after" : "before";
            } else {
              overPosition = e.clientY > rect.top + rect.height / 2 ? "after" : "before";
            }
            break;
          }
        }
      }

      if (!overSection) {
        for (const el of hitEls) {
          const secEl = el.closest("[data-drop-section]") as HTMLElement | null;
          if (secEl) {
            const sec = secEl.getAttribute("data-drop-section");
            if (sec === "pinned" || sec === "notes") {
              overSection = sec;
              break;
            }
          }
        }
      }

      // If pointer landed in a gap inside a populated section, snap to the nearest card
      if (!overNoteId && overSection) {
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>(
            `[data-note-drop-id][data-note-section="${overSection}"]`,
          ),
        ).filter((el) => el.getAttribute("data-note-drop-id") !== cur.noteId);
        if (cards.length > 0) {
          let matched: { id: string; pos: "before" | "after" } | null = null;
          for (const cardEl of cards) {
            const rect = cardEl.getBoundingClientRect();
            if (e.clientY < rect.top + rect.height / 2) {
              matched = { id: cardEl.getAttribute("data-note-drop-id")!, pos: "before" };
              break;
            }
          }
          if (!matched) {
            matched = {
              id: cards[cards.length - 1].getAttribute("data-note-drop-id")!,
              pos: "after",
            };
          }
          overNoteId = matched.id;
          overPosition = matched.pos;
        }
      }

      if (
        cur.activated !== activated ||
        cur.overNoteId !== overNoteId ||
        cur.overPosition !== overPosition ||
        cur.overSection !== overSection
      ) {
        const next: DragState = {
          ...cur,
          activated,
          overNoteId,
          overPosition,
          overSection,
        };
        dragStateRef.current = next;
        setDragState(next);
      }
    };

    const finishDrag = (commit: boolean) => {
      const cur = dragStateRef.current;
      dragStateRef.current = null;
      setDragState(null);
      if (commit && cur && cur.activated && (cur.overNoteId || cur.overSection)) {
        const targetSec = cur.overSection || cur.originSection;
        commitReorder(cur.noteId, targetSec, cur.overNoteId, cur.overPosition);
      }
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    return () => {
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [isDragSessionOpen, commitReorder]);

  const handleImportSample = async (sampleId: string) => {
    setImportingSampleId(sampleId);
    try {
      await importSampleAsNote(sampleId);
    } finally {
      setImportingSampleId(null);
    }
  };

  const handleImportMarkdownFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || importingMd) return;
    setImportingMd(true);
    try {
      const content = await file.text();
      const title =
        file.name
          .replace(/\.(?:md|markdown|txt)$/i, "")
          .replace(/[_-]+/g, " ")
          .replace(/\s+/g, " ")
          .trim() || "Imported Study Note";
      const detected = detectLanguageCategory(content);
      const category = categories.includes(detected) ? detected : "General";
      await createNewNote(title, content, { category, openAfterCreate: true });
    } catch {
      toast.error("Could not import Markdown file");
    } finally {
      setImportingMd(false);
    }
  };

  const clearAllFilters = () => {
    setSelectedCategory(null);
    setSelectedColor(null);
    setStatusFilter("all");
    setSortMode("manual");
    setSearchQuery("");
  };

  const totalCount = activeTotalCount;
  const anyNotesInLibrary = mergedNotes.length > 0;
  const isActivelyDragging = Boolean(dragState?.activated);
  const showFloatingPinDropZone =
    pinnedEntries.length === 0 && isActivelyDragging && dragState?.originSection === "notes";
  const showPinnedSection = pinnedEntries.length > 0;
  const showNotesSection =
    unpinnedEntries.length > 0 || (isActivelyDragging && dragState?.originSection === "pinned");
  const activeColorSpec = selectedColor ? getNoteColorStyle(selectedColor) : null;

  return (
    <div className="apple-card flex min-h-[calc(100dvh-8.5rem)] flex-col overflow-hidden md:h-[calc(100dvh-8.25rem)] md:min-h-[540px] md:flex-row">
      <input
        ref={mdFileInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        onChange={(e) => void handleImportMarkdownFile(e)}
        className="hidden"
        aria-hidden="true"
      />
      {/* Desktop Left Filter & Colors Sidebar (Image 1) */}
      <NotesFilterSidebar
        selectedCategory={effectiveSelectedCategory}
        onSelectCategory={setSelectedCategory}
        selectedColor={selectedColor}
        onSelectColor={setSelectedColor}
        totalCount={totalCount}
        offlineCount={offlineCount}
        archivedCount={archivedCount}
        categoryCounts={categoryCounts}
        className="hidden shrink-0 border-r border-border bg-muted/18 p-3.5 md:flex md:w-[224px]"
      />

      {/* Mobile Left Filter Sheet */}
      <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
        <SheetContent side="left" className="w-[272px] p-0 sm:max-w-[280px]">
          <SheetTitle className="sr-only">Filter study notes</SheetTitle>
          <SheetDescription className="sr-only">
            Filter notes by subject category or pastel color.
          </SheetDescription>
          <NotesFilterSidebar
            selectedCategory={effectiveSelectedCategory}
            onSelectCategory={setSelectedCategory}
            selectedColor={selectedColor}
            onSelectColor={setSelectedColor}
            totalCount={totalCount}
            offlineCount={offlineCount}
            archivedCount={archivedCount}
            categoryCounts={categoryCounts}
            className="flex h-full p-4"
            onAfterAction={() => setMobileFiltersOpen(false)}
          />
        </SheetContent>
      </Sheet>

      {/* Right Main Notes Canvas */}
      <div className="relative flex min-w-0 flex-1 flex-col p-4 sm:p-5 md:min-h-0 md:overflow-hidden">
        {/* Zero-Layout-Shift Floating Drop-to-Pin Target when PINNED is empty */}
        {showFloatingPinDropZone && (
          <div
            data-drop-section="pinned"
            className={cn(
              "absolute inset-x-4 top-3.5 z-20 flex h-11 items-center justify-center gap-1.5 rounded-xl border-2 border-dashed text-xs font-medium shadow-sm backdrop-blur-md transition-colors sm:inset-x-5",
              dragState?.overSection === "pinned"
                ? "border-primary bg-primary/15 text-primary"
                : "border-primary/40 bg-card/95 text-muted-foreground",
            )}
          >
            <Pin className="h-3.5 w-3.5" />
            <span>Drop here to pin to top</span>
          </div>
        )}
        {/* Mobile-Only Quick Controls + Horizontal Category & Color Pills */}
        <div className="mb-3.5 space-y-2.5 border-b border-border/60 pb-3.5 md:hidden">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMobileFiltersOpen(true)}
              className="relative h-9 shrink-0 gap-1.5 rounded-xl px-2.5 text-xs font-medium"
              aria-label="Open note filters"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filters</span>
              {(effectiveSelectedCategory !== null || selectedColor !== null) && (
                <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
              )}
            </Button>

            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes..."
                aria-label="Search study notes"
                className="h-9 rounded-xl border-border/80 bg-muted/25 pl-8 pr-7 text-xs focus-visible:bg-card"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              onClick={() => setNotesViewMode(notesViewMode === "list" ? "grid" : "list")}
              aria-label={notesViewMode === "list" ? "Switch to grid view" : "Switch to list view"}
              className="h-9 w-9 shrink-0 rounded-xl text-muted-foreground"
            >
              {notesViewMode === "list" ? (
                <LayoutGrid className="h-4 w-4" />
              ) : (
                <List className="h-4 w-4" />
              )}
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={!isOnline}
              onClick={() => setNewNoteDialogOpen(true)}
              aria-label="New Note"
              className="h-9 shrink-0 gap-1 rounded-xl bg-foreground px-2.5 text-xs font-medium text-background hover:bg-foreground/90"
            >
              <Plus className="h-4 w-4" />
              <span>New</span>
            </Button>
          </div>

          {/* 1-Handed Horizontal Quick Category Pills + Import .md + Color Filter Dots */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              disabled={!isOnline || importingMd}
              onClick={() => mdFileInputRef.current?.click()}
              aria-label="Import Markdown file"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-45"
            >
              {importingMd ? (
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
              ) : (
                <Upload className="h-3 w-3" />
              )}
              <span>Import .md</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className={cn(
                "shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                effectiveSelectedCategory === null
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-muted/40 text-muted-foreground",
              )}
            >
              All ({totalCount})
            </button>
            {categories.map((cat) => {
              const active = effectiveSelectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(active ? null : cat)}
                  className={cn(
                    "shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-muted/40 text-muted-foreground",
                  )}
                >
                  {cat}
                </button>
              );
            })}

            <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

            {SIDEBAR_FILTER_COLORS.map((spec) => {
              const active = selectedColor === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  aria-label={`Filter by ${spec.label}`}
                  onClick={() => setSelectedColor(active ? null : spec.id)}
                  style={{ backgroundColor: spec.dotHex }}
                  className={cn(
                    "h-5 w-5 shrink-0 rounded-full transition-transform",
                    active && "scale-110 ring-2 ring-foreground ring-offset-1 ring-offset-card",
                  )}
                />
              );
            })}
          </div>

          {/* Mobile Status Filter Pills + Compact Sort */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {STATUS_FILTER_PILLS.map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-status-filter={pill.id}
                  onClick={() => setStatusFilter(pill.id)}
                  className={cn(
                    "shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    active
                      ? "border-primary/40 bg-primary/12 text-primary"
                      : "border-border/80 bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {pill.label}
                </button>
              );
            })}

            <Select value={sortMode} onValueChange={(v) => setSortMode(v as NoteSortMode)}>
              <SelectTrigger
                aria-label="Sort notes"
                className="ml-auto h-7 w-auto shrink-0 gap-1 rounded-full border-border/80 bg-card px-2.5 text-[11px] font-medium text-muted-foreground"
              >
                <ArrowUpDown className="h-3 w-3 shrink-0" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                {SORT_MODE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.id} value={opt.id} className="rounded-lg text-xs">
                    Sort: {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Desktop Top Utility Bar + Compact Status Pills */}
        <div className="mb-4 hidden shrink-0 flex-col gap-2.5 border-b border-border/60 pb-3.5 md:flex">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="relative w-full max-w-[290px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search notes..."
                  aria-label="Search study notes"
                  className="h-9 rounded-xl border-border/80 bg-muted/25 pl-8.5 pr-8 text-xs focus-visible:bg-card"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {effectiveSelectedCategory !== null && (
                <Badge
                  variant="secondary"
                  className="gap-1 rounded-full px-2.5 py-1 text-xs font-medium"
                >
                  <span>
                    {effectiveSelectedCategory === OFFLINE_FILTER_KEY
                      ? "Offline Ready"
                      : effectiveSelectedCategory === ARCHIVED_FILTER_KEY
                        ? "Archived"
                        : effectiveSelectedCategory}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedCategory(null)}
                    aria-label="Clear category filter"
                    className="rounded-full hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              )}

              {activeColorSpec && (
                <Badge
                  variant="secondary"
                  className="gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: activeColorSpec.dotHex }}
                  />
                  <span>{activeColorSpec.label}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedColor(null)}
                    aria-label="Clear color filter"
                    className="rounded-full hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              )}
            </div>

            {/* Subtle Sort + Import .md + Segmented Grid / List Toggle */}
            <div className="flex shrink-0 items-center gap-2">
              <Select value={sortMode} onValueChange={(v) => setSortMode(v as NoteSortMode)}>
                <SelectTrigger
                  data-notes-sort-select
                  aria-label="Sort notes"
                  className="h-8 w-auto min-w-[116px] gap-1.5 rounded-lg border-border/80 bg-card px-2.5 text-xs font-medium text-muted-foreground"
                >
                  <ArrowUpDown className="h-3.5 w-3.5 shrink-0" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {SORT_MODE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id} className="rounded-lg text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!isOnline || importingMd}
                onClick={() => mdFileInputRef.current?.click()}
                title="Import a .md or .txt file as a new study note"
                className="h-8 gap-1.5 rounded-lg border-border/80 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {importingMd ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>Import .md</span>
              </Button>

              <div
                role="group"
                aria-label="Notes layout view"
                className="inline-flex shrink-0 items-center rounded-lg border border-border bg-muted/50 p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setNotesViewMode("grid")}
                  aria-label="Grid view"
                  aria-pressed={notesViewMode === "grid"}
                  title="Grid view"
                  className={cn(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md transition-all",
                    notesViewMode === "grid"
                      ? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-[#3A3A3C] dark:shadow-none"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setNotesViewMode("list")}
                  aria-label="List view"
                  aria-pressed={notesViewMode === "list"}
                  title="List view"
                  className={cn(
                    "inline-flex h-7 w-7 items-center justify-center rounded-md transition-all",
                    notesViewMode === "list"
                      ? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-[#3A3A3C] dark:shadow-none"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Desktop Compact Status Filter Strip */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by study status">
            {STATUS_FILTER_PILLS.map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-status-filter={pill.id}
                  aria-pressed={active}
                  onClick={() => setStatusFilter(pill.id)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                    active
                      ? "border-primary/40 bg-primary/12 text-primary"
                      : "border-border/75 bg-muted/30 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Notes Content Area (scrolls cleanly inside right pane on Desktop) */}
        <div className="relative flex flex-1 flex-col md:min-h-0 md:overflow-y-auto md:pr-1">
          {libraryLoading && !anyNotesInLibrary ? (
            <div className="space-y-2.5">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-16 animate-pulse rounded-xl border border-border bg-muted/35"
                  aria-hidden="true"
                />
              ))}
            </div>
          ) : !anyNotesInLibrary ? (
            /* Serene Empty State */
            <div className="mx-auto my-auto max-w-md px-4 py-14 text-center">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <FileText className="h-7 w-7" />
              </div>
              <h2 className="text-lg font-semibold tracking-tight text-foreground">
                No Study Notes Yet
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                Create your first note, choose a subject and pastel color, customize its voice
                settings, and generate a gentle study script.
              </p>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  size="sm"
                  onClick={() => setNewNoteDialogOpen(true)}
                  disabled={!isOnline}
                  className="h-9 gap-1.5 rounded-xl bg-foreground px-4 text-xs font-semibold text-background shadow-xs hover:bg-foreground/90"
                >
                  <Plus className="h-4 w-4" />
                  <span>Create Your First Note</span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  disabled={!isOnline || importingMd}
                  onClick={() => mdFileInputRef.current?.click()}
                  className="h-9 gap-1.5 rounded-xl px-3.5 text-xs font-medium"
                >
                  {importingMd ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>Import .md</span>
                </Button>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!isOnline || importingSampleId !== null}
                      className="h-9 gap-1.5 rounded-xl px-3.5 text-xs font-medium"
                    >
                      {importingSampleId ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-primary" />
                      )}
                      <span>Import a Sample</span>
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="center" className="w-64 rounded-xl p-1.5">
                    <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                      Built-in Exam Samples
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {samples.length === 0 ? (
                      <div className="px-2.5 py-2 text-xs text-muted-foreground">
                        {isOnline ? "Loading samples..." : "Connect online to import samples"}
                      </div>
                    ) : (
                      samples.map((s) => {
                        const meta = SAMPLE_LABELS[s.id];
                        return (
                          <DropdownMenuItem
                            key={s.id}
                            onClick={() => void handleImportSample(s.id)}
                            className="flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-2"
                          >
                            <span className="text-xs font-medium text-foreground">
                              {meta?.label || s.title}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {meta?.hint || (s.language === "ne" ? "नेपाली" : "English")}
                            </span>
                          </DropdownMenuItem>
                        );
                      })
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ) : filteredNotes.length === 0 ? (
            /* Empty Filtered / Search / Archive State */
            <div className="mx-auto my-auto max-w-sm px-4 py-12 text-center">
              <p className="text-sm font-medium text-foreground">
                {isArchivedView ? "No archived notes" : "No matching notes"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {isArchivedView
                  ? "Finished exam notes you archive from the ⋯ menu will appear here."
                  : "Try another search term or clear your active subject, status, and color filters."}
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={clearAllFilters}
                className="mt-4 h-8 rounded-xl px-3.5 text-xs font-medium"
              >
                {isArchivedView ? "Back to All Notes" : "Clear filters"}
              </Button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* PINNED Section */}
              {showPinnedSection && (
                <section data-drop-section="pinned" aria-label="Pinned notes">
                  <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <Pin className="h-3 w-3" />
                    <span>PINNED</span>
                  </div>

                  <div
                    className={cn(
                      notesViewMode === "grid"
                        ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
                        : "space-y-2.5",
                      dragState?.activated &&
                        dragState.overSection === "pinned" &&
                        !dragState.overNoteId &&
                        "rounded-xl ring-2 ring-primary/40 ring-offset-2 ring-offset-card",
                    )}
                  >
                    {pinnedEntries.map(({ note, offlinePack, isOfflineOnly }) => (
                      <NoteCard
                        key={note.id}
                        note={note}
                        offlinePack={offlinePack}
                        viewMode={notesViewMode}
                        isOfflineOnly={isOfflineOnly}
                        canReorder={canReorder && !isOfflineOnly}
                        isDragging={Boolean(
                          dragState?.activated && dragState.noteId === note.id,
                        )}
                        dropIndicator={
                          dragState?.activated && dragState.overNoteId === note.id
                            ? dragState.overPosition
                            : null
                        }
                        onDragHandlePointerDown={handleDragHandlePointerDown}
                        onMoveUp={() => handleMoveWithinSection(note.id, -1)}
                        onMoveDown={() => handleMoveWithinSection(note.id, 1)}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* NOTES / ARCHIVED Section */}
              {showNotesSection && (
                <section data-drop-section="notes" aria-label={isArchivedView ? "Archived notes" : "All notes"}>
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {isArchivedView ? "ARCHIVED" : "NOTES"}
                  </div>

                  {unpinnedEntries.length === 0 ? (
                    <div
                      className={cn(
                        "flex h-14 items-center justify-center rounded-xl border-2 border-dashed text-xs font-medium transition-colors",
                        dragState?.overSection === "notes"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground",
                      )}
                    >
                      Drop here to unpin
                    </div>
                  ) : (
                    <div
                      className={cn(
                        notesViewMode === "grid"
                          ? "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
                          : "space-y-2.5",
                        dragState?.activated &&
                          dragState.overSection === "notes" &&
                          !dragState.overNoteId &&
                          "rounded-xl ring-2 ring-primary/40 ring-offset-2 ring-offset-card",
                      )}
                    >
                      {unpinnedEntries.map(({ note, offlinePack, isOfflineOnly }) => (
                        <NoteCard
                          key={note.id}
                          note={note}
                          offlinePack={offlinePack}
                          viewMode={notesViewMode}
                          isOfflineOnly={isOfflineOnly}
                          canReorder={canReorder && !isOfflineOnly}
                          isDragging={Boolean(
                            dragState?.activated && dragState.noteId === note.id,
                          )}
                          dropIndicator={
                            dragState?.activated && dragState.overNoteId === note.id
                              ? dragState.overPosition
                              : null
                          }
                          onDragHandlePointerDown={handleDragHandlePointerDown}
                          onMoveUp={() => handleMoveWithinSection(note.id, -1)}
                          onMoveDown={() => handleMoveWithinSection(note.id, 1)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* Subtle Footer Hint matching Image 1 */}
          {filteredNotes.length > 0 && (
            <p className="mt-auto pt-6 pb-1 text-center text-xs text-muted-foreground/70">
              {isArchivedView
                ? "Restore any archived note from its ⋯ menu"
                : hasActiveFilter
                  ? "Switch to Manual sort & clear filters to drag and reorder notes"
                  : "Drag notes to reorder"}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
