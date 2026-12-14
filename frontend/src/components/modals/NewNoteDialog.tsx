import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useStudyWhisper } from "@/context/StudyWhisperContext";
import { hasRichSemanticHtml, htmlToCleanMarkdown } from "@/lib/markdown";
import {
  detectLanguageCategory,
  NOTE_COLOR_LIST,
  suggestTitleFromText,
} from "@/lib/noteColors";
import { cn } from "@/lib/utils";
import type { NoteColor } from "@/types/studywhisper";

function NewNoteForm() {
  const { setNewNoteDialogOpen, createNewNote, categories } = useStudyWhisper();

  const defaultCategory = categories.includes("General") ? "General" : categories[0] || "General";

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState(defaultCategory);
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [color, setColor] = useState<NoteColor>("default");
  const [creating, setCreating] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(t);
  }, []);

  const applySmartMetadataFromText = (text: string, fallbackTitle?: string) => {
    if (!title.trim()) {
      const suggested = fallbackTitle || suggestTitleFromText(text);
      if (suggested) setTitle(suggested);
    }
    if (!categoryTouched && category === defaultCategory) {
      const detectedCat = detectLanguageCategory(text);
      if (categories.includes(detectedCat)) {
        setCategory(detectedCat);
      }
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      let pastedText = "";
      let convertedFromRich = false;

      // Prefer rich HTML from ChatGPT / Gemini / Claude / Perplexity when ClipboardItem API is available
      if (navigator.clipboard && typeof navigator.clipboard.read === "function") {
        try {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (item.types.includes("text/html")) {
              const blob = await item.getType("text/html");
              const html = await blob.text();
              if (hasRichSemanticHtml(html)) {
                const md = htmlToCleanMarkdown(html);
                if (md) {
                  pastedText = md;
                  convertedFromRich = true;
                  break;
                }
              }
            }
          }
        } catch {
          // Fall back seamlessly to readText() below
        }
      }

      if (!pastedText) {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
          contentRef.current?.focus();
          toast("Tap inside Content and press Paste");
          return;
        }
        pastedText = await navigator.clipboard.readText();
      }

      if (!pastedText.trim()) {
        contentRef.current?.focus();
        toast("Clipboard is empty — tap inside Content to type or paste");
        return;
      }

      setContent(pastedText);
      applySmartMetadataFromText(pastedText);
      toast.success(convertedFromRich ? "Pasted & formatted as Markdown" : "Pasted from clipboard");
    } catch {
      contentRef.current?.focus();
      toast("Tap inside Content and press Paste");
    }
  };

  const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData?.getData("text/html") || "";
    const plain = e.clipboardData?.getData("text/plain") || "";

    if (hasRichSemanticHtml(html)) {
      const cleanMd = htmlToCleanMarkdown(html);
      if (cleanMd) {
        e.preventDefault();
        const ta = e.currentTarget;
        const start = ta.selectionStart ?? content.length;
        const end = ta.selectionEnd ?? content.length;
        const next = content.slice(0, start) + cleanMd + content.slice(end);
        setContent(next);
        applySmartMetadataFromText(cleanMd);
        window.requestAnimationFrame(() => {
          const pos = start + cleanMd.length;
          ta.setSelectionRange(pos, pos);
        });
        return;
      }
    }

    if (plain.trim()) {
      applySmartMetadataFromText(plain);
    }
  };

  const handleImportMarkdownFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const baseName = file.name.replace(/\.(?:md|markdown|txt)$/i, "").replace(/[_-]+/g, " ").trim();
      setContent(text);
      applySmartMetadataFromText(text, baseName);
      toast.success(`Imported ${file.name}`);
    } catch {
      toast.error("Could not read Markdown file");
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (creating || (!title.trim() && !content.trim())) return;
    setCreating(true);
    try {
      const resolvedTitle = title.trim() || suggestTitleFromText(content) || "Untitled Study Note";
      await createNewNote(resolvedTitle, content, {
        category,
        color,
        openAfterCreate: true,
      });
    } finally {
      setCreating(false);
    }
  };

  const canSubmit = !creating && Boolean(title.trim() || content.trim());

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Pinned Header */}
      <DialogHeader className="shrink-0 border-b border-border px-6 py-4 text-left">
        <DialogTitle className="text-lg font-semibold tracking-tight text-foreground">
          New Note
        </DialogTitle>
        <DialogDescription className="sr-only">
          Create a new study note with title, Markdown content, category, and pastel color.
        </DialogDescription>
      </DialogHeader>

      {/* Scrollable Middle Body — guarantees Header & Footer never clip even on 50-page paste */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-6 py-4">
        {/* Title */}
        <div className="space-y-1.5">
          <Label htmlFor="newNoteTitleInput" className="text-sm font-medium text-foreground">
            Title
          </Label>
          <Input
            ref={titleInputRef}
            id="newNoteTitleInput"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Note title..."
            autoComplete="off"
            className="h-10 rounded-xl text-sm"
          />
        </div>

        {/* Content + Paste from Clipboard + Import .md */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="newNoteTextInput" className="text-sm font-medium text-foreground">
              Content
            </Label>
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                onChange={(e) => void handleImportMarkdownFile(e)}
                className="hidden"
                aria-hidden="true"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                className="h-7 gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import .md</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handlePasteFromClipboard()}
                className="h-7 gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>Paste from Clipboard</span>
              </Button>
            </div>
          </div>
          <Textarea
            ref={contentRef}
            id="newNoteTextInput"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onPaste={handleTextareaPaste}
            placeholder="Write your note or paste directly from ChatGPT, Gemini, or Claude..."
            rows={6}
            className="min-h-[150px] max-h-[36dvh] resize-y overflow-y-auto rounded-xl text-sm leading-relaxed"
          />
        </div>

        {/* Bottom 2-column grid matching Image 2: Category + 9-dot Color picker */}
        <div className="grid grid-cols-1 items-start gap-4 pt-0.5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="newNoteCategorySelect" className="text-sm font-medium text-foreground">
              Category
            </Label>
            <Select
              value={category}
              onValueChange={(v) => {
                setCategory(v);
                setCategoryTouched(true);
              }}
            >
              <SelectTrigger
                id="newNoteCategorySelect"
                className="h-10 w-full rounded-xl text-sm sm:max-w-[200px]"
              >
                <SelectValue placeholder="Choose category" />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                {categories.map((cat) => (
                  <SelectItem key={cat} value={cat} className="rounded-lg text-sm">
                    {cat}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-medium text-foreground">Color</Label>
            <div
              role="radiogroup"
              aria-label="Note pastel color"
              className="grid w-fit grid-cols-6 gap-2.5 pt-0.5"
            >
              {NOTE_COLOR_LIST.map((spec) => {
                const selected = color === spec.id;
                return (
                  <button
                    key={spec.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={spec.label}
                    title={spec.label}
                    onClick={() => setColor(spec.id)}
                    style={{ backgroundColor: spec.dotHex }}
                    className={cn(
                      "h-7 w-7 rounded-full transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                      spec.id === "default" && "border border-border/80",
                      selected && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
                    )}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Pinned Footer — always visible on screen regardless of pasted content length */}
      <DialogFooter className="shrink-0 border-t border-border bg-background px-6 py-3.5">
        <Button
          type="button"
          variant="outline"
          disabled={creating}
          onClick={() => setNewNoteDialogOpen(false)}
          className="h-9 rounded-xl px-4 text-sm font-medium"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={!canSubmit}
          className="h-9 gap-1.5 rounded-xl bg-foreground px-4 text-sm font-medium text-background hover:bg-foreground/90 disabled:opacity-45"
        >
          {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {creating ? "Adding..." : "Add note"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NewNoteDialog() {
  const { newNoteDialogOpen, setNewNoteDialogOpen } = useStudyWhisper();

  return (
    <Dialog open={newNoteDialogOpen} onOpenChange={setNewNoteDialogOpen}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[540px]">
        {newNoteDialogOpen && <NewNoteForm />}
      </DialogContent>
    </Dialog>
  );
}
