import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import Highlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";
import { Table } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Underline from "@tiptap/extension-underline";
import {
  Bold,
  BookOpen,
  ClipboardPaste,
  Code,
  Download,
  FileCode2,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  PenLine,
  Quote,
  Redo2,
  Sparkles,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  formatPastedStudyNote,
  hasRichSemanticHtml,
  htmlToCleanMarkdown,
  isLikelyMarkdown,
  markdownToHtml,
} from "@/lib/markdown";
import { cn } from "@/lib/utils";

export interface RichMarkdownEditorProps {
  value: string;
  onChange: (nextMarkdown: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  minHeightClass?: string;
  className?: string;
  onImportMarkdownFile?: (filename: string, content: string) => void;
  onDownloadMarkdown?: () => void;
  onFormatQA?: () => void;
  onRequestSave?: () => void;
}

type EditorViewMode = "rich" | "read" | "markdown";

function ToolbarToggle({
  label,
  pressed,
  disabled,
  onPressedChange,
  children,
}: {
  label: string;
  pressed: boolean;
  disabled?: boolean;
  onPressedChange: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          size="sm"
          pressed={pressed}
          disabled={disabled}
          onPressedChange={onPressedChange}
          onMouseDown={(e) => e.preventDefault()}
          aria-label={label}
          className="h-7 w-7 shrink-0 rounded-lg p-0 text-muted-foreground hover:bg-accent hover:text-foreground data-[state=on]:bg-primary/14 data-[state=on]:text-primary"
        >
          {children}
        </Toggle>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function ToolbarButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          onClick={onClick}
          onMouseDown={(e) => e.preventDefault()}
          aria-label={label}
          className="h-7 w-7 shrink-0 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

export function RichMarkdownEditor({
  value,
  onChange,
  placeholder = "Paste English or नेपाली Q&As, or start writing with Markdown...",
  readOnly = false,
  minHeightClass = "min-h-[320px]",
  className,
  onImportMarkdownFile,
  onDownloadMarkdown,
  onFormatQA,
  onRequestSave,
}: RichMarkdownEditorProps) {
  const [viewMode, setViewMode] = useState<EditorViewMode>("rich");
  const [, setSelectionTick] = useState(0);
  const lastEmittedMdRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const onRequestSaveRef = useRef(onRequestSave);
  const editorRef = useRef<Editor | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onRequestSaveRef.current = onRequestSave;
  }, [onRequestSave]);

  const editor = useEditor({
    immediatelyRender: true,
    editable: !readOnly,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        underline: false,
      }),
      Underline,
      Highlight,
      Placeholder.configure({ placeholder }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
    ],
    content: markdownToHtml(value),
    editorProps: {
      attributes: {
        class: cn("studywhisper-prose w-full focus:outline-none", minHeightClass),
        spellcheck: "true",
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          if (onRequestSaveRef.current) {
            event.preventDefault();
            onRequestSaveRef.current();
            return true;
          }
        }
        return false;
      },
      handlePaste: (_view, event) => {
        if (readOnly) return false;
        const clip = event.clipboardData;
        if (!clip) return false;

        const html = clip.getData("text/html") || "";
        const plain = clip.getData("text/plain") || "";

        // 1. Rich semantic HTML from ChatGPT, Gemini, Claude, Perplexity, Notion, Docs
        if (hasRichSemanticHtml(html)) {
          const cleanMd = htmlToCleanMarkdown(html);
          if (cleanMd) {
            event.preventDefault();
            const cleanHtml = markdownToHtml(cleanMd);
            editorRef.current?.commands.insertContent(cleanHtml);
            return true;
          }
        }

        // 2. Plain text containing raw Markdown syntax (`## Heading`, `**bold**`, tables, lists)
        if (plain && isLikelyMarkdown(plain)) {
          event.preventDefault();
          const cleanHtml = markdownToHtml(plain);
          editorRef.current?.commands.insertContent(cleanHtml);
          return true;
        }

        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const nextMd = htmlToCleanMarkdown(ed.getHTML());
      if (nextMd !== lastEmittedMdRef.current) {
        lastEmittedMdRef.current = nextMd;
        onChangeRef.current(nextMd);
      }
    },
    onSelectionUpdate: () => {
      setSelectionTick((t) => t + 1);
    },
    onTransaction: () => {
      setSelectionTick((t) => t + 1);
    },
  });

  // Keep editorRef & editable state synced
  useEffect(() => {
    editorRef.current = editor;
    if (!editor) return;
    editor.setEditable(!readOnly);
  }, [editor, readOnly]);

  // Cursor-safe sync when parent `value` changes externally (note switch, .md import, Markdown tab edit)
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedMdRef.current) return;
    lastEmittedMdRef.current = value;
    editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
  }, [editor, value]);

  const readModeHtml = useMemo(
    () => (viewMode === "read" ? markdownToHtml(value) : ""),
    [viewMode, value],
  );

  const handleClipboardPaste = async () => {
    if (readOnly) return;
    try {
      let pastedMd = "";
      let fromRichHtml = false;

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
                  pastedMd = md;
                  fromRichHtml = true;
                  break;
                }
              }
            }
          }
        } catch {
          // Fall back seamlessly to readText() below
        }
      }

      if (!pastedMd) {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
          toast("Clipboard access unavailable — tap inside the editor and use Paste.");
          return;
        }
        pastedMd = await navigator.clipboard.readText();
      }

      if (!pastedMd.trim()) {
        toast("Clipboard is empty.");
        return;
      }

      if (viewMode === "rich" && editor) {
        const cleanHtml = markdownToHtml(pastedMd);
        if (!value.trim()) {
          editor.chain().focus().setContent(cleanHtml).run();
        } else if (editor.isFocused) {
          editor.chain().focus().insertContent(cleanHtml).run();
        } else {
          editor.chain().focus("end").insertContent(cleanHtml).run();
        }
      } else {
        const next = value.trim() ? `${value.trimEnd()}\n\n${pastedMd}` : pastedMd;
        lastEmittedMdRef.current = next;
        onChange(next);
      }

      toast.success(
        fromRichHtml ? "Pasted & converted to clean Markdown" : "Pasted from clipboard",
      );
    } catch {
      toast("Clipboard permission blocked — tap inside the note and use Paste.");
    }
  };

  const handleFormatQA = () => {
    if (onFormatQA) {
      onFormatQA();
      return;
    }
    if (!value.trim()) {
      toast("Paste your study notes first to format Q&As.");
      return;
    }
    const prevMarkdown = value;
    const formatted = formatPastedStudyNote(prevMarkdown);
    if (formatted === prevMarkdown.trim()) {
      toast("Q&A formatting is already clean!");
      return;
    }
    lastEmittedMdRef.current = formatted;
    onChange(formatted);
    if (editor) {
      editor.commands.setContent(markdownToHtml(formatted), { emitUpdate: false });
    }
    const qMatches = formatted.match(/^##\s+(?:Q\s*\.\s*No|Question|Q\.?\s*\d|प्रश्न|प्र\s*\.\s*नं)/gim);
    const qCount = qMatches ? qMatches.length : 0;
    toast.success(
      qCount > 0
        ? `Formatted cleanly — organized ${qCount} question${qCount === 1 ? "" : "s"}`
        : "Formatted study notes & line breaks cleanly",
      {
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () => {
            lastEmittedMdRef.current = prevMarkdown;
            onChangeRef.current(prevMarkdown);
            if (editorRef.current) {
              editorRef.current.commands.setContent(markdownToHtml(prevMarkdown), {
                emitUpdate: false,
              });
            }
            toast("Restored original formatting");
          },
        },
      },
    );
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      if (onImportMarkdownFile) {
        onImportMarkdownFile(file.name, text);
      } else {
        onChange(text);
      }
      toast.success(`Imported ${file.name}`);
    } catch {
      toast.error("Could not read Markdown file");
    }
  };

  const handleMarkdownSourcePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData?.getData("text/html") || "";
    if (!hasRichSemanticHtml(html)) return;

    const cleanMd = htmlToCleanMarkdown(html);
    if (!cleanMd) return;

    e.preventDefault();
    const ta = e.currentTarget;
    const start = ta.selectionStart ?? value.length;
    const end = ta.selectionEnd ?? value.length;
    const next = value.slice(0, start) + cleanMd + value.slice(end);
    lastEmittedMdRef.current = next;
    onChange(next);
    window.requestAnimationFrame(() => {
      const pos = start + cleanMd.length;
      ta.setSelectionRange(pos, pos);
    });
  };

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-2xl border border-border bg-card",
        className,
      )}
    >
      {/* Top Bar: 3-Mode Pill Switcher + Formatting Toolbar (in Rich mode) + .md File Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2">
        {/* Left: Compact 3-mode Switcher (Rich / Read / Markdown) */}
        <div
          role="tablist"
          aria-label="Editor view mode"
          className="inline-flex items-center rounded-lg border border-border/70 bg-muted/80 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "rich"}
            onClick={() => setViewMode("rich")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-all",
              viewMode === "rich"
                ? "bg-card text-foreground shadow-xs dark:bg-[#3A3A3C]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <PenLine className="h-3 w-3" />
            <span>Rich</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "read"}
            onClick={() => setViewMode("read")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-all",
              viewMode === "read"
                ? "bg-card text-foreground shadow-xs dark:bg-[#3A3A3C]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <BookOpen className="h-3 w-3" />
            <span>Read</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "markdown"}
            onClick={() => setViewMode("markdown")}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-all",
              viewMode === "markdown"
                ? "bg-card text-foreground shadow-xs dark:bg-[#3A3A3C]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <FileCode2 className="h-3 w-3" />
            <span>Markdown</span>
          </button>
        </div>

        {/* Right: Paste + Format Q&A + Optional Import .md / Export .md Actions */}
        <div className="flex items-center gap-1">
          {!readOnly && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-editor-paste-btn
                  onClick={() => void handleClipboardPaste()}
                  className="h-7 gap-1 rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  <span>Paste</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Paste from clipboard (preserves ChatGPT/Gemini formatting)
              </TooltipContent>
            </Tooltip>
          )}

          {!readOnly && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!value.trim()}
                  onClick={handleFormatQA}
                  className="h-7 gap-1 rounded-lg px-2 text-[11px] font-medium text-primary hover:bg-primary/10 hover:text-primary"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span className="sm:hidden">Format</span>
                  <span className="hidden sm:inline">Format Q&amp;A</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Auto-split glued questions, marks &amp; answers into clean Markdown
              </TooltipContent>
            </Tooltip>
          )}

          {onImportMarkdownFile && !readOnly && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                onChange={(e) => void handleFileImport(e)}
                className="hidden"
                aria-hidden="true"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-7 gap-1 rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Import .md</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Import Markdown (.md) file</TooltipContent>
              </Tooltip>
            </>
          )}

          {onDownloadMarkdown && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!value.trim()}
                  onClick={onDownloadMarkdown}
                  className="h-7 gap-1 rounded-lg px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Export .md</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Download as .md file</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Rich Formatting Toolbar (visible only in Rich edit mode) */}
      {viewMode === "rich" && !readOnly && editor && (
        <div
          role="toolbar"
          aria-label="Markdown formatting toolbar"
          className="no-scrollbar flex items-center gap-0.5 overflow-x-auto border-b border-border/70 bg-background/60 px-2.5 py-1.5"
        >
          {/* Headings */}
          <ToolbarToggle
            label="Heading 1 (Main Heading)"
            pressed={editor.isActive("heading", { level: 1 })}
            onPressedChange={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            <Heading1 className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Heading 2 (Section Heading)"
            pressed={editor.isActive("heading", { level: 2 })}
            onPressedChange={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Heading 3 (Subheading)"
            pressed={editor.isActive("heading", { level: 3 })}
            onPressedChange={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 className="h-3.5 w-3.5" />
          </ToolbarToggle>

          <Separator orientation="vertical" className="mx-1 h-4" />

          {/* Inline Marks */}
          <ToolbarToggle
            label="Bold"
            pressed={editor.isActive("bold")}
            onPressedChange={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Italic"
            pressed={editor.isActive("italic")}
            onPressedChange={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Underline"
            pressed={editor.isActive("underline")}
            onPressedChange={() => editor.chain().focus().toggleUnderline().run()}
          >
            <UnderlineIcon className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Highlight"
            pressed={editor.isActive("highlight")}
            onPressedChange={() => editor.chain().focus().toggleHighlight().run()}
          >
            <Highlighter className="h-3.5 w-3.5" />
          </ToolbarToggle>

          <Separator orientation="vertical" className="mx-1 h-4" />

          {/* Lists */}
          <ToolbarToggle
            label="Bullet List"
            pressed={editor.isActive("bulletList")}
            onPressedChange={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Numbered List"
            pressed={editor.isActive("orderedList")}
            onPressedChange={() => editor.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Task Checklist"
            pressed={editor.isActive("taskList")}
            onPressedChange={() => editor.chain().focus().toggleTaskList().run()}
          >
            <ListTodo className="h-3.5 w-3.5" />
          </ToolbarToggle>

          <Separator orientation="vertical" className="mx-1 h-4" />

          {/* Structural Blocks */}
          <ToolbarToggle
            label="Important Note (Blockquote)"
            pressed={editor.isActive("blockquote")}
            onPressedChange={() => editor.chain().focus().toggleBlockquote().run()}
          >
            <Quote className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarToggle
            label="Code / Formula Block"
            pressed={editor.isActive("codeBlock")}
            onPressedChange={() => editor.chain().focus().toggleCodeBlock().run()}
          >
            <Code className="h-3.5 w-3.5" />
          </ToolbarToggle>
          <ToolbarButton
            label="Insert Table (3×3)"
            onClick={() =>
              editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
          >
            <Table2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton
            label="Horizontal Divider"
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
          >
            <Minus className="h-3.5 w-3.5" />
          </ToolbarButton>

          <Separator orientation="vertical" className="mx-1 h-4" />

          {/* History */}
          <ToolbarButton
            label="Undo"
            disabled={!editor.can().undo()}
            onClick={() => editor.chain().focus().undo().run()}
          >
            <Undo2 className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton
            label="Redo"
            disabled={!editor.can().redo()}
            onClick={() => editor.chain().focus().redo().run()}
          >
            <Redo2 className="h-3.5 w-3.5" />
          </ToolbarButton>
        </div>
      )}

      {/* Contextual Table Editing Strip (visible whenever cursor is inside a table) */}
      {viewMode === "rich" && !readOnly && editor && editor.isActive("table") && (
        <div
          role="toolbar"
          aria-label="Table editing controls"
          data-table-toolbar
          className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-primary/20 bg-primary/5 px-3 py-1.5 text-[11px]"
        >
          <span className="inline-flex shrink-0 items-center gap-1 pr-1 font-semibold text-primary">
            <Table2 className="h-3.5 w-3.5" />
            <span>Table</span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().addRowAfter().run()}
            className="h-7 shrink-0 rounded-lg bg-card px-2 text-[11px] font-medium"
          >
            + Row
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().deleteRow().run()}
            className="h-7 shrink-0 rounded-lg bg-card px-2 text-[11px] font-medium"
          >
            − Row
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().addColumnAfter().run()}
            className="h-7 shrink-0 rounded-lg bg-card px-2 text-[11px] font-medium"
          >
            + Col
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().deleteColumn().run()}
            className="h-7 shrink-0 rounded-lg bg-card px-2 text-[11px] font-medium"
          >
            − Col
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().deleteTable().run()}
            className="ml-auto h-7 shrink-0 gap-1 rounded-lg px-2 text-[11px] font-medium text-destructive hover:bg-destructive/12 hover:text-destructive"
          >
            <Trash2 className="h-3 w-3" />
            <span>Delete Table</span>
          </Button>
        </div>
      )}

      {/* Editor Body */}
      {viewMode === "rich" && (
        <div
          className={cn(
            "cursor-text px-5 py-4 sm:px-6 sm:py-5",
            minHeightClass,
          )}
          onClick={() => {
            if (editor && !editor.isFocused && !readOnly) {
              editor.commands.focus();
            }
          }}
        >
          <EditorContent editor={editor} />
        </div>
      )}

      {viewMode === "read" && (
        <div className={cn("px-5 py-4 sm:px-6 sm:py-5", minHeightClass)}>
          {value.trim() ? (
            <div
              className="studywhisper-prose"
              dangerouslySetInnerHTML={{ __html: readModeHtml }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Nothing written yet. Switch to Rich or Markdown mode to add your study notes.
            </p>
          )}
        </div>
      )}

      {viewMode === "markdown" && (
        <div className="p-3 sm:p-4">
          <Textarea
            value={value}
            readOnly={readOnly}
            onChange={(e) => {
              const next = e.target.value;
              lastEmittedMdRef.current = next;
              onChange(next);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                if (onRequestSaveRef.current) {
                  e.preventDefault();
                  onRequestSaveRef.current();
                }
              }
            }}
            onPaste={handleMarkdownSourcePaste}
            placeholder={placeholder}
            aria-label="Markdown source editor"
            className={cn(
              "max-h-[65dvh] resize-y rounded-xl border-border/70 bg-muted/20 font-mono text-xs leading-relaxed sm:text-[13px]",
              minHeightClass,
            )}
          />
        </div>
      )}
    </div>
  );
}
