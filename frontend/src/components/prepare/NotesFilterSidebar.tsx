import { useState } from "react";
import {
  Archive,
  Check,
  CheckCircle2,
  HardDrive,
  NotebookText,
  Palette,
  Plus,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { SIDEBAR_FILTER_COLORS } from "@/lib/noteColors";
import { cn } from "@/lib/utils";
import type { NoteColor } from "@/types/studywhisper";

export const OFFLINE_FILTER_KEY = "__offline__";
export const ARCHIVED_FILTER_KEY = "__archived__";

export interface NotesFilterSidebarProps {
  selectedCategory: string | null;
  onSelectCategory: (cat: string | null) => void;
  selectedColor: NoteColor | null;
  onSelectColor: (color: NoteColor | null) => void;
  totalCount: number;
  offlineCount: number;
  archivedCount?: number;
  categoryCounts: Map<string, number>;
  className?: string;
  onAfterAction?: () => void;
}

export function NotesFilterSidebar({
  selectedCategory,
  onSelectCategory,
  selectedColor,
  onSelectColor,
  totalCount,
  offlineCount,
  archivedCount = 0,
  categoryCounts,
  className,
  onAfterAction,
}: NotesFilterSidebarProps) {
  const {
    isOnline,
    categories,
    addCategory,
    deleteCategory,
    setNewNoteDialogOpen,
    openSettingsSection,
  } = useStudyWhisper();

  const [addingSubject, setAddingSubject] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState("");
  const [submittingSubject, setSubmittingSubject] = useState(false);
  const [editingSubjects, setEditingSubjects] = useState(false);

  const hasCustomSubjects = categories.some((c) => c !== "General");

  const handleCreateSubject = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = subjectDraft.trim();
    if (!cleaned || submittingSubject) return;
    setSubmittingSubject(true);
    try {
      const ok = await addCategory(cleaned);
      if (ok) {
        setSubjectDraft("");
        setAddingSubject(false);
      }
    } finally {
      setSubmittingSubject(false);
    }
  };

  const handleDeleteSubject = async (cat: string) => {
    const ok = await deleteCategory(cat);
    if (ok && selectedCategory === cat) {
      onSelectCategory(null);
    }
  };

  return (
    <aside
      className={cn("flex h-full flex-col overflow-hidden", className)}
      aria-label="Note filters and colors"
    >
      {/* Sidebar Header */}
      <div className="flex shrink-0 items-center gap-2 px-2 pb-4 pt-0.5">
        <NotebookText className="h-4 w-4 shrink-0 text-foreground" />
        <span className="text-[15px] font-semibold tracking-tight text-foreground">Notes</span>
      </div>

      {/* Scrollable Middle: FILTERS + COLORS */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* FILTERS Section */}
        <div className="space-y-0.5">
          <div className="flex items-center justify-between gap-2 px-2 pb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              FILTERS
            </span>
            {hasCustomSubjects && isOnline && (
              <button
                type="button"
                data-edit-subjects-toggle
                onClick={() => setEditingSubjects((prev) => !prev)}
                className="text-[11px] font-medium text-primary hover:underline"
              >
                {editingSubjects ? "Done" : "Edit"}
              </button>
            )}
          </div>

          {/* All Notes */}
          <button
            type="button"
            onClick={() => {
              onSelectCategory(null);
              onAfterAction?.();
            }}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
              selectedCategory === null
                ? "bg-secondary font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
            )}
          >
            <span className="truncate">All Notes</span>
            <span
              className={cn(
                "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums",
                selectedCategory === null
                  ? "bg-background/85 text-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {totalCount}
            </span>
          </button>

          {/* Category Filter Rows (All count pills razor-aligned in one vertical column) */}
          {categories.map((cat) => {
            const isActive = selectedCategory === cat;
            const count = categoryCounts.get(cat) ?? 0;
            const canDelete = cat !== "General" && isOnline;

            return (
              <div
                key={cat}
                className={cn(
                  "group relative flex items-center rounded-lg transition-colors",
                  isActive ? "bg-secondary" : "hover:bg-muted/70",
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectCategory(cat);
                    onAfterAction?.();
                  }}
                  className={cn(
                    "flex w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                    isActive
                      ? "font-medium text-foreground"
                      : "text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  <span className="truncate">{cat}</span>
                  <span
                    className={cn(
                      "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums transition-opacity",
                      isActive
                        ? "bg-background/85 text-foreground"
                        : "bg-muted text-muted-foreground",
                      canDelete &&
                        (editingSubjects
                          ? "pointer-events-none opacity-0"
                          : "group-hover:opacity-0 group-focus-within:opacity-0"),
                    )}
                  >
                    {count}
                  </span>
                </button>

                {canDelete && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteSubject(cat)}
                    aria-label={`Delete subject ${cat}`}
                    title={`Delete "${cat}" (notes move to General)`}
                    className={cn(
                      "absolute right-1.5 top-1/2 inline-flex min-h-[28px] min-w-[28px] -translate-y-1/2 items-center justify-center rounded-full transition-opacity focus-visible:opacity-100",
                      editingSubjects
                        ? "bg-destructive/12 text-destructive opacity-100 hover:bg-destructive/20"
                        : "text-muted-foreground opacity-0 hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100",
                    )}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {/* Inline + Add Subject */}
          {addingSubject ? (
            <form
              onSubmit={(e) => void handleCreateSubject(e)}
              className="flex items-center gap-1 px-1 pt-1.5"
            >
              <Input
                autoFocus
                value={subjectDraft}
                onChange={(e) => setSubjectDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAddingSubject(false);
                    setSubjectDraft("");
                  }
                }}
                placeholder="Subject name..."
                aria-label="New subject name"
                maxLength={32}
                className="h-7 flex-1 rounded-lg border-border/80 bg-card px-2 text-xs"
              />
              <Button
                type="submit"
                size="icon-xs"
                variant="secondary"
                disabled={!subjectDraft.trim() || submittingSubject}
                aria-label="Save subject"
                className="h-7 w-7 shrink-0 rounded-lg"
              >
                <Check className="h-3.5 w-3.5 text-primary" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                onClick={() => {
                  setAddingSubject(false);
                  setSubjectDraft("");
                }}
                aria-label="Cancel adding subject"
                className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </form>
          ) : (
            <button
              type="button"
              disabled={!isOnline}
              onClick={() => setAddingSubject(true)}
              className="mt-0.5 flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Subject</span>
            </button>
          )}

          {/* Offline Ready Filter Row */}
          {offlineCount > 0 && (
            <div className="pt-1.5">
              <button
                type="button"
                onClick={() => {
                  onSelectCategory(OFFLINE_FILTER_KEY);
                  onAfterAction?.();
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                  selectedCategory === OFFLINE_FILTER_KEY
                    ? "bg-status-success/12 font-medium text-status-success"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-success" />
                  <span className="truncate">Offline Ready</span>
                </span>
                <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-status-success/12 px-1.5 text-[11px] font-medium tabular-nums text-status-success">
                  {offlineCount}
                </span>
              </button>
            </div>
          )}

          {/* Archived Notes Filter Row */}
          <div className="pt-1">
            <button
              type="button"
              data-archived-filter
              onClick={() => {
                onSelectCategory(ARCHIVED_FILTER_KEY);
                onAfterAction?.();
              }}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                selectedCategory === ARCHIVED_FILTER_KEY
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                <Archive className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Archived</span>
              </span>
              <span
                className={cn(
                  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums",
                  selectedCategory === ARCHIVED_FILTER_KEY
                    ? "bg-background/85 text-foreground"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {archivedCount}
              </span>
            </button>
          </div>
        </div>

        {/* COLORS Section (Exact 2-row 5+3 Swatch Grid matching Image 1) */}
        <div className="pt-5 pb-2">
          <div className="flex items-center justify-between gap-2 px-2 pb-2.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <Palette className="h-3 w-3" />
              COLORS
            </span>
            {selectedColor !== null && (
              <button
                type="button"
                onClick={() => onSelectColor(null)}
                className="text-[11px] font-medium text-primary hover:underline"
              >
                Clear
              </button>
            )}
          </div>

          <div
            className="grid w-fit grid-cols-5 gap-2 px-2"
            role="group"
            aria-label="Filter by color"
          >
            {SIDEBAR_FILTER_COLORS.map((spec) => {
              const active = selectedColor === spec.id;
              return (
                <button
                  key={spec.id}
                  type="button"
                  aria-label={`Filter by ${spec.label}`}
                  aria-pressed={active}
                  title={active ? `Clear ${spec.label} filter` : `Filter by ${spec.label}`}
                  onClick={() => {
                    onSelectColor(active ? null : spec.id);
                    onAfterAction?.();
                  }}
                  style={{ backgroundColor: spec.dotHex }}
                  className={cn(
                    "h-6 w-6 rounded-full transition-transform duration-150 hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    active && "scale-105 ring-2 ring-foreground ring-offset-2 ring-offset-card",
                  )}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom-Pinned Backup & Storage + New Note Controls */}
      <div className="shrink-0 space-y-2 pt-3">
        <button
          type="button"
          onClick={() => {
            onAfterAction?.();
            openSettingsSection("storage");
          }}
          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HardDrive className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Backup &amp; Storage</span>
        </button>

        <Button
          type="button"
          disabled={!isOnline}
          onClick={() => {
            onAfterAction?.();
            setNewNoteDialogOpen(true);
          }}
          title={!isOnline ? "Reconnect online to create a new note" : "Create a new study note"}
          className="h-10 w-full gap-1.5 rounded-xl bg-foreground text-xs font-medium text-background shadow-xs hover:bg-foreground/90"
        >
          <Plus className="h-4 w-4" />
          <span>New Note</span>
        </Button>
      </div>
    </aside>
  );
}
