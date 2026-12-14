import type { NoteColor } from "@/types/studywhisper";

export const DEFAULT_CATEGORIES = [
  "English",
  "Nepali",
  "Past Papers",
  "Revision",
  "General",
] as const;

export interface NoteColorSpec {
  id: NoteColor;
  label: string;
  dotHex: string;
  cardClass: string;
}

/**
 * Exact 9-color pastel registry matching Reference Image 1 (sidebar swatches & pastel rows)
 * and Reference Image 2 (6 + 3 New Note modal swatches), calibrated for both Light Mode
 * pastel washes and True OLED Dark Mode translucent tints.
 */
export const NOTE_COLOR_LIST: readonly NoteColorSpec[] = [
  {
    id: "default",
    label: "Default",
    dotHex: "#D4D4D8",
    cardClass: "bg-card border-border",
  },
  {
    id: "red",
    label: "Red",
    dotHex: "#E56B6F",
    cardClass:
      "bg-[#FEF2F2] border-[#FECACA]/85 dark:bg-[#E56B6F]/[0.13] dark:border-[#E56B6F]/30",
  },
  {
    id: "orange",
    label: "Orange",
    dotHex: "#DF8635",
    cardClass:
      "bg-[#FFF7ED] border-[#FED7AA]/85 dark:bg-[#DF8635]/[0.13] dark:border-[#DF8635]/30",
  },
  {
    id: "yellow",
    label: "Yellow",
    dotHex: "#E8BD1A",
    cardClass:
      "bg-[#FEFCE8] border-[#FEF08A]/90 dark:bg-[#E8BD1A]/[0.11] dark:border-[#E8BD1A]/28",
  },
  {
    id: "green",
    label: "Green",
    dotHex: "#6BD678",
    cardClass:
      "bg-[#F0FDF4] border-[#BBF7D0]/85 dark:bg-[#6BD678]/[0.12] dark:border-[#6BD678]/28",
  },
  {
    id: "teal",
    label: "Teal",
    dotHex: "#5ECBB3",
    cardClass:
      "bg-[#F0FDFA] border-[#99F6E4]/85 dark:bg-[#5ECBB3]/[0.12] dark:border-[#5ECBB3]/28",
  },
  {
    id: "blue",
    label: "Blue",
    dotHex: "#69A3F8",
    cardClass:
      "bg-[#EFF6FF] border-[#BFDBFE]/85 dark:bg-[#69A3F8]/[0.13] dark:border-[#69A3F8]/30",
  },
  {
    id: "purple",
    label: "Purple",
    dotHex: "#A97CF8",
    cardClass:
      "bg-[#F5F3FF] border-[#DDD6FE]/85 dark:bg-[#A97CF8]/[0.13] dark:border-[#A97CF8]/30",
  },
  {
    id: "pink",
    label: "Pink",
    dotHex: "#DF65AD",
    cardClass:
      "bg-[#FDF2F8] border-[#FBCFE8]/85 dark:bg-[#DF65AD]/[0.13] dark:border-[#DF65AD]/30",
  },
] as const;

/** The 8 vivid/pastel filter swatches displayed in the 2-row Left Sidebar `COLORS` block. */
export const SIDEBAR_FILTER_COLORS: readonly NoteColorSpec[] = NOTE_COLOR_LIST.filter(
  (c) => c.id !== "default",
);

const COLOR_MAP: Record<string, NoteColorSpec> = Object.fromEntries(
  NOTE_COLOR_LIST.map((spec) => [spec.id, spec]),
);

export function getNoteColorStyle(color?: string | null): NoteColorSpec {
  if (color && COLOR_MAP[color]) {
    return COLOR_MAP[color];
  }
  return COLOR_MAP.default;
}

/**
 * Formats an ISO timestamp into calm relative labels matching Image 1:
 * "Just now", "19m ago", "2h ago", "3d ago", "2w ago", or short date.
 */
export function formatRelativeTime(isoString?: string | null): string {
  if (!isoString) return "";
  const raw = isoString.trim();
  if (!raw) return "";
  // SQLite UTC timestamps without trailing Z should parse as UTC
  const normalized =
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)
      ? `${raw.replace(" ", "T")}Z`
      : raw;
  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) return "";

  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  return `${Math.floor(diffMonth / 12)}y ago`;
}

/**
 * Extracts a clean, readable title suggestion from the first meaningful line of pasted Q&A text.
 */
export function suggestTitleFromText(rawText: string): string {
  const lines = (rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return "";

  let first = lines[0]
    .replace(/^#+\s*/, "")
    .replace(/^[-*•]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();

  if (first.length > 56) {
    const cut = first.slice(0, 56);
    const lastSpace = cut.lastIndexOf(" ");
    first = (lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim() + "…";
  }
  return first;
}

/**
 * Counts Devanagari vs Latin letters to smartly auto-select "Nepali" or "English" category on paste.
 */
export function detectLanguageCategory(rawText: string): "English" | "Nepali" {
  const text = rawText || "";
  const devanagariMatches = text.match(/[\u0900-\u097F]/g);
  const latinMatches = text.match(/[A-Za-z]/g);
  const devCount = devanagariMatches ? devanagariMatches.length : 0;
  const latinCount = latinMatches ? latinMatches.length : 0;
  return devCount > 0 && devCount >= latinCount * 0.35 ? "Nepali" : "English";
}
