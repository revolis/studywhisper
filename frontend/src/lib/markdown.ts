import { marked } from "marked";
import TurndownService from "turndown";

/* ── Safe HTML Sanitizer & TipTap TaskList Normalizer ──────────────────── */

const FORBIDDEN_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "FORM",
  "META",
  "LINK",
  "BASE",
  "NOSCRIPT",
  "TEMPLATE",
]);

function stripAsciiControlsAndSpaces(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 32) out += str[i];
  }
  return out;
}

function stripFilenameControls(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 32) out += str[i];
  }
  return out;
}

function sanitizeElementTree(root: ParentNode): void {
  const nodes = Array.from(root.querySelectorAll("*"));
  for (const el of nodes) {
    if (FORBIDDEN_TAGS.has(el.tagName)) {
      el.remove();
      continue;
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();

      if (name.startsWith("on") || name === "srcdoc") {
        el.removeAttribute(attr.name);
        continue;
      }

      if (name === "href" || name === "src" || name === "xlink:href") {
        const compact = stripAsciiControlsAndSpaces(val).toLowerCase();
        if (
          compact.startsWith("javascript:") ||
          compact.startsWith("vbscript:") ||
          compact.startsWith("data:text/html") ||
          (val && !/^(https?:|mailto:|tel:|#|\/)/i.test(val) && !compact.startsWith("data:image/"))
        ) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }
}

/**
 * Converts `marked` GFM task-list `<ul><li><input type="checkbox">...</li></ul>`
 * into TipTap's `<ul data-type="taskList"><li data-type="taskItem" data-checked="..."><p>...</p></li></ul>`
 * so `- [ ]` and `- [x]` round-trip 100% cleanly in both TipTap Rich Editor and Read Mode.
 */
function upgradeTaskListsForTipTap(root: ParentNode): void {
  const lists = Array.from(root.querySelectorAll("ul"));
  for (const ul of lists) {
    const items = Array.from(ul.children).filter((c) => c.tagName === "LI");
    if (!items.length) continue;

    const hasCheckbox = items.some((li) => {
      const cb = li.querySelector(
        ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]',
      );
      return Boolean(cb);
    });
    if (!hasCheckbox) continue;

    ul.setAttribute("data-type", "taskList");
    for (const li of items) {
      const cb = li.querySelector(
        ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]',
      ) as HTMLInputElement | null;
      if (!cb) continue;

      const checked = cb.hasAttribute("checked") || cb.checked;
      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", checked ? "true" : "false");
      cb.remove();

      const firstChild = li.firstChild;
      if (firstChild && firstChild.nodeType === Node.TEXT_NODE && firstChild.textContent) {
        firstChild.textContent = firstChild.textContent.replace(/^\s+/, "");
      } else if (firstChild && firstChild.nodeType === Node.ELEMENT_NODE) {
        const nestedFirst = firstChild.firstChild;
        if (nestedFirst && nestedFirst.nodeType === Node.TEXT_NODE && nestedFirst.textContent) {
          nestedFirst.textContent = nestedFirst.textContent.replace(/^\s+/, "");
        }
      }

      const hasBlockChild = Array.from(li.children).some((c) =>
        /^(P|UL|OL|BLOCKQUOTE|PRE|DIV|H[1-6])$/.test(c.tagName),
      );
      if (!hasBlockChild && li.ownerDocument) {
        const p = li.ownerDocument.createElement("p");
        while (li.firstChild) {
          p.appendChild(li.firstChild);
        }
        li.appendChild(p);
      }
    }
  }
}

/* ── Preserve Single-Newline Breaks in Study Notes Before marked.parse ─── */

const LIST_LINE_RE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/;
const TABLE_LINE_RE = /^\s*\|.+\|\s*$/;
const BLOCKQUOTE_LINE_RE = /^\s*>/;
const FENCE_LINE_RE = /^\s*```/;
const HR_LINE_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const HEADING_LINE_RE = /^\s*#{1,6}\s+/;

/**
 * Prevents `marked` from collapsing single `\n` breaks inside pasted notes into spaces
 * (which previously glued `GROUP A ...`, `Q.No. 1. ...`, and `Answer...` onto one line).
 * Keeps contiguous list items, table rows, blockquotes, and fenced code blocks intact,
 * while promoting single-newline-separated prose/Q&A lines into distinct Markdown paragraphs.
 */
function preserveStudyLineBreaks(source: string): string {
  const lines = source.split("\n");
  const out: string[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (FENCE_LINE_RE.test(line)) {
      if (!inFence && out.length > 0 && out[out.length - 1].trim() !== "") {
        out.push("");
      }
      inFence = !inFence;
      out.push(line);
      if (!inFence && i + 1 < lines.length && lines[i + 1].trim() !== "") {
        out.push("");
      }
      continue;
    }

    if (inFence) {
      out.push(line);
      continue;
    }

    if (trimmed === "") {
      out.push("");
      continue;
    }

    if (out.length > 0) {
      const prev = out[out.length - 1];
      const prevTrim = prev.trim();

      if (prevTrim !== "") {
        const bothTables = TABLE_LINE_RE.test(prev) && TABLE_LINE_RE.test(line);
        const bothQuotes = BLOCKQUOTE_LINE_RE.test(prev) && BLOCKQUOTE_LINE_RE.test(line);
        const bothLists =
          LIST_LINE_RE.test(prev) && (LIST_LINE_RE.test(line) || /^\s{2,}\S/.test(line));
        const listContinuation = /^\s{2,}\S/.test(prev) && (LIST_LINE_RE.test(line) || /^\s{2,}\S/.test(line));
        const headingOrHrBoundary =
          HEADING_LINE_RE.test(prev) ||
          HEADING_LINE_RE.test(line) ||
          HR_LINE_RE.test(prev) ||
          HR_LINE_RE.test(line);

        if (headingOrHrBoundary || (!bothTables && !bothQuotes && !bothLists && !listContinuation)) {
          out.push("");
        }
      }
    }

    out.push(line);
  }

  return out.join("\n");
}

/**
 * Converts Markdown (including GFM tables, task lists, headings, bold, italic,
 * `<u>` underline, `<mark>` highlight, blockquotes, horizontal rules, and code)
 * into safe sanitized HTML ready for TipTap or Read Mode.
 * Preserves single-newline Q&A / paragraph boundaries and Nepali Devanagari + ZWJ/ZWNJ 100%.
 */
export function markdownToHtml(md: string): string {
  const source = (md || "").replace(/\r\n?/g, "\n");
  if (!source.trim()) return "";

  const structured = preserveStudyLineBreaks(source);
  const rendered = marked.parse(structured, {
    gfm: true,
    breaks: false,
    async: false,
  }) as string;

  if (typeof DOMParser === "undefined") {
    return rendered
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  }

  const doc = new DOMParser().parseFromString(rendered, "text/html");
  sanitizeElementTree(doc.body);
  upgradeTaskListsForTipTap(doc.body);
  return doc.body.innerHTML;
}

/* ── AI Chatbot HTML / TipTap HTML -> Clean Normalized Markdown ────────── */

let cachedTurndown: TurndownService | null = null;

function cleanTableCellText(text: string): string {
  return text
    .replace(/\r?\n+/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ")
    .trim();
}

function getTurndown(): TurndownService {
  if (cachedTurndown) return cachedTurndown;

  const td = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    fence: "```",
    emDelimiter: "*",
    strongDelimiter: "**",
    linkStyle: "inlined",
  });

  // Never escape standalone marks brackets like `[10 × 2 = 20 Marks]`, `[4 Marks]`, `[४ अङ्क]`!
  // Only escape syntax characters that would genuinely trigger unintended Markdown formatting.
  td.escape = (str: string): string => {
    return str
      .replace(/\\/g, "\\\\")
      .replace(/`/g, "\\`")
      .replace(/^(\s{0,3})(#{1,6}\s)/gm, "$1\\$2")
      .replace(/^(\s{0,3})>/gm, "$1\\>")
      .replace(/^(\s{0,3})([*-+])\s/gm, "$1\\$2 ")
      .replace(/\[([^\]]+)\]\(/g, "\\[$1\\](");
  };

  // Preserve <u> underline cleanly
  td.addRule("underline", {
    filter: ["u"],
    replacement: (content) => {
      const inner = content.trim();
      return inner ? `<u>${inner}</u>` : "";
    },
  });

  // Preserve <mark> highlight cleanly
  td.addRule("highlight", {
    filter: ["mark"],
    replacement: (content) => {
      const inner = content.trim();
      return inner ? `<mark>${inner}</mark>` : "";
    },
  });

  // GFM Strikethrough
  td.addRule("strikethrough", {
    filter: (node) =>
      node.nodeName === "DEL" || node.nodeName === "S" || node.nodeName === "STRIKE",
    replacement: (content) => {
      const inner = content.trim();
      return inner ? `~~${inner}~~` : "";
    },
  });

  // TipTap & GFM Task List Items
  td.addRule("taskListItem", {
    filter: (node) => {
      if (node.nodeName !== "LI") return false;
      const el = node as HTMLElement;
      return (
        el.getAttribute("data-type") === "taskItem" ||
        Boolean(
          el.querySelector(
            ':scope > input[type="checkbox"], :scope > label > input[type="checkbox"]',
          ),
        )
      );
    },
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const dataChecked = el.getAttribute("data-checked");
      const cb = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
      const checked = dataChecked === "true" || Boolean(cb?.checked || cb?.hasAttribute("checked"));
      const cleaned = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "")
        .replace(/\n/gm, "\n    ");
      return `- [${checked ? "x" : " "}] ${cleaned}\n`;
    },
  });

  // Clean list items (prevent excessive blank lines when TipTap wraps <li><p>...</p></li>)
  td.addRule("compactListItem", {
    filter: (node) => {
      if (node.nodeName !== "LI") return false;
      const el = node as HTMLElement;
      return el.getAttribute("data-type") !== "taskItem";
    },
    replacement: (content, node, options) => {
      const cleaned = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "\n")
        .replace(/\n/gm, "\n    ");
      let prefix = `${options.bulletListMarker} `;
      const parent = node.parentNode as HTMLElement | null;
      if (parent && parent.nodeName === "OL") {
        const start = parent.getAttribute("start");
        const index = Array.prototype.indexOf.call(parent.children, node);
        prefix = `${start ? Number(start) + index : index + 1}. `;
      }
      return prefix + cleaned + (node.nextSibling && !/\n$/.test(cleaned) ? "\n" : "");
    },
  });

  // Clean GFM Tables (works for TipTap tables AND pasted ChatGPT/Gemini/Claude tables!)
  td.addRule("gfmTable", {
    filter: "table",
    replacement: (_content, node) => {
      const table = node as HTMLTableElement;
      const rows = Array.from(table.querySelectorAll("tr"));
      if (!rows.length) return "";

      const matrix: string[][] = [];
      for (const tr of rows) {
        const cells = Array.from(tr.children).filter(
          (c) => c.tagName === "TH" || c.tagName === "TD",
        );
        if (!cells.length) continue;
        matrix.push(
          cells.map((cell) => {
            const innerMd = td.turndown((cell as HTMLElement).innerHTML || "");
            return cleanTableCellText(innerMd);
          }),
        );
      }

      if (!matrix.length) return "";
      const colCount = Math.max(...matrix.map((r) => r.length));
      if (colCount === 0) return "";

      const padRow = (row: string[]) => {
        const padded = [...row];
        while (padded.length < colCount) padded.push("");
        return `| ${padded.join(" | ")} |`;
      };

      const header = padRow(matrix[0]);
      const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
      const body = matrix.slice(1).map(padRow);
      return `\n\n${[header, sep, ...body].join("\n")}\n\n`;
    },
  });

  // Fenced code blocks (strip ChatGPT/Claude "Copy code" labels if any leaked)
  td.addRule("cleanFencedCode", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const pre = node as HTMLElement;
      const codeEl = pre.querySelector("code");
      const langClass = codeEl?.className || pre.className || "";
      const langMatch = langClass.match(/language-([a-z0-9_+-]+)/i);
      const lang = langMatch ? langMatch[1] : "";
      const raw = (codeEl ? codeEl.textContent : pre.textContent) || "";
      const trimmed = raw.replace(/^\n+|\n+$/g, "");
      if (!trimmed) return "";
      return `\n\n\`\`\`${lang}\n${trimmed}\n\`\`\`\n\n`;
    },
  });

  cachedTurndown = td;
  return td;
}

function preprocessPastedHtml(rawHtml: string): string {
  if (typeof DOMParser === "undefined") return rawHtml;

  const doc = new DOMParser().parseFromString(rawHtml, "text/html");
  const body = doc.body;

  // Strip non-content boilerplate (AI UI buttons like "Copy code", SVGs, styles, scripts)
  const junkSelectors = [
    "script",
    "style",
    "noscript",
    "svg",
    "button",
    "nav",
    "footer",
    "iframe",
    "object",
    "embed",
    "[aria-hidden='true']",
    "[data-testid*='copy']",
  ];
  for (const el of Array.from(body.querySelectorAll(junkSelectors.join(",")))) {
    el.remove();
  }

  // Strip AI citation chips/superscripts (e.g. ChatGPT/Perplexity/Gemini [1], 1, source pills)
  for (const sup of Array.from(body.querySelectorAll("sup"))) {
    const txt = (sup.textContent || "").trim();
    if (
      /^[[(]?\s*(?:\d+|[०-९]+)(?:\s*[-–,]\s*(?:\d+|[०-९]+))*\s*[\])]$/.test(txt) ||
      /^(?:\d+|[०-९]+)$/.test(txt)
    ) {
      sup.remove();
    }
  }
  for (const a of Array.from(body.querySelectorAll("a"))) {
    const txt = (a.textContent || "").trim();
    if (/^[[(]\s*(?:\d+|[०-९]+)\s*[\])]$/.test(txt)) {
      a.remove();
    }
  }

  // Convert ChatGPT/Google Docs inline font-weight/style spans into semantic tags BEFORE stripping styles
  for (const span of Array.from(body.querySelectorAll("span"))) {
    const st = span.getAttribute("style") || "";
    if (!st) continue;
    const isBold = /font-weight\s*:\s*(bold|[6-9]00)/i.test(st);
    const isItalic = /font-style\s*:\s*italic/i.test(st);
    const isUnderline = /text-decoration[^;]*underline/i.test(st);

    if (isBold || isItalic || isUnderline) {
      let inner: HTMLElement = span;
      if (isUnderline) {
        const u = doc.createElement("u");
        while (inner.firstChild) u.appendChild(inner.firstChild);
        inner.appendChild(u);
        inner = u;
      }
      if (isItalic) {
        const em = doc.createElement("em");
        while (inner.firstChild) em.appendChild(inner.firstChild);
        inner.appendChild(em);
        inner = em;
      }
      if (isBold) {
        const strong = doc.createElement("strong");
        while (inner.firstChild) strong.appendChild(inner.firstChild);
        inner.appendChild(strong);
      }
    }
  }

  // Strip inline styles, classes (except language-* on <code>), and AI data-* noise
  for (const el of Array.from(body.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name === "style" || name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if (name === "class") {
        if (el.tagName === "CODE" && /language-[a-z0-9_+-]+/i.test(attr.value)) {
          const m = attr.value.match(/language-[a-z0-9_+-]+/i);
          if (m) el.setAttribute("class", m[0]);
        } else {
          el.removeAttribute("class");
        }
      } else if (
        name.startsWith("data-") &&
        name !== "data-type" &&
        name !== "data-checked"
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  return body.innerHTML;
}

/**
 * Converts TipTap HTML OR copied AI chatbot HTML (ChatGPT, Gemini, Claude, Perplexity)
 * into clean, normalized Markdown (`.md`), stripping inline styles & UI clutter while
 * preserving headings, bold/italic/underline/highlight, lists, task lists, quotes, tables,
 * code blocks, and Nepali Devanagari + ZWJ/ZWNJ 100%.
 */
export function htmlToCleanMarkdown(html: string): string {
  const raw = (html || "").trim();
  if (!raw) return "";

  const preprocessed = preprocessPastedHtml(raw);
  const td = getTurndown();
  const md = td.turndown(preprocessed);

  return md
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ── Smart 1-Click Q&A Formatter for Pasted AI / PDF / Word Notes ──────── */

const PROSE_REF_PREFIX_RE =
  /\b(?:see|refer(?:\s+to)?|from|in|of|as\s+in|for|to|per|under|above|below|like|than|between|and|or)\s*$/i;

const EXAM_PROMPT_VERB_RE =
  /^(?:Explain|Describe|Discuss|Differentiate|Distinguish|List|State|Give|Write|Point\s+out|Enumerate|Highlight|Compare|Contrast|Evaluate|Analyze|Analyse|Define|Illustrate|Outline|Mention|Identify|Clarify|Examine|Critically|Briefly|How|Why|What|Which|When|Where|Who|Show|Calculate|Compute|Find|Solve|Prepare|Suggest|Justify|Comment|Interpret|Summarize|Narrate|Trace|Review|Assess|Prove|Draw|Draft|Short\s+notes?\b|Notes?\s+on\b|व्याख्या|चर्चा|लेख्नुहोस्|स्पष्ट|वर्णन|उल्लेख|छलफल|तुलना|भिन्नता|अर्थ|परिभाषा|अन्तर|के\s+हो|किन|कसरी|कस्तो|कुन)\b/i;

const NEPALI_PROMPT_END_RE =
  /(?:गर्नुहोस्|लेख्नुहोस्|बताउनुहोस्|पार्नुहोस्|दिनुहोस्|गर्नुहोला|भन्नुहोस्|देखाउनुहोस्|छुट्याउनुहोस्|जनाउनुहोस्|बुझिन्छ)/;

const ANSWER_DECLARATIVE_EN_RE =
  /\b(?:refers\s+to|is\s+(?:a|an|the|defined\s+as|one\s+of|known\s+as|concerned\s+with|used\s+to|composed\s+of|any|all)|are\s+(?:the|those|activities|factors|forces|elements|tools|methods|individuals|groups)|consists?\s+of|means\s+(?:the|a|an|that)|involves\s+|includes\s+|represents\s+|focuses\s+on|deals\s+with|plays\s+a|helps\s+|can\s+be\s+defined|comprises|encompasses|denotes|signifies|implies|provides\s+|creates\s+|delivers\s+|enables\s+)\b/i;

const ANSWER_DECLARATIVE_NE_RE =
  /(?:भन्नाले|बुझाउँछ|गर्दछ|गर्छ|गर्छन्|हुन्छ|हुन्|रहेको\s+छ|मानिन्छ|भनिन्छ|पाइन्छ|पर्दछ|सकिन्छ|हो।|छन्।)/;

const ANS_PREFIX_START_RE = /^(?:Ans(?:wer)?\s*[:.-]|उत्तर\s*(?:[:.\-।]|\u0903))/i;

// Matches mid-line glued Question markers EVEN WITH ZERO SPACE BEFORE (`PublicsQ.No. 3.`, `control.Q.No. 4.`, `Costs## Q.No. 2.`)
// AND ZERO SPACE AFTER (`Q.No. 1.Customer`, `Q.No. 3.A Marketing`, `प्रश्न १:व्यक्तिगत`), while preventing splits inside acronyms like `FAQ1.`
const INLINE_Q_MARKER_RE =
  /([^\n])([ \t]*)(?:#{1,6}[ \t]*)?((?:(?:Q\s*\.\s*No\s*\.?|Question(?:\s+No\.?)?)\s*(?:\d+|[०-९]+)(?:\s*[a-zA-Z])?\s*(?:[:)-]|\u0903|\.(?!\d))|(?:प्रश्न|प्र\.?)\s*(?:नम्बर|नं\.?|न\.?)?\s*(?:[०-९]+|\d+)(?:\s*[a-zA-Z])?\s*(?:[:)\-।]|\u0903|\.(?!\d)))|(?<=[\s.?!।;:,)\]#])Q\.?\s*(?:\d+|[०-९]+)(?:\s*[a-zA-Z])?\s*(?:[:)-]|\u0903|\.(?!\d)))([ \t]*)/gi;

const INLINE_GROUP_RE =
  /(\S)[ \t]+(GROUP\s+[A-E]\s*[–—:-]?\s*[^\n]*?)(?=\s+(?:Q\s*\.\s*No|Question|Q\.?\s*\d|प्रश्न|प्र\s*\.\s*नं)|$)/gi;

// Captures the leading question marker (`Q.No. 1.`, `Q1:`, `प्रश्न १:`) + optional body (even with zero space after `.` or `:`)
const QUESTION_PREFIX_SPLIT_RE =
  /^((?:Q\s*\.\s*No\s*\.?\s*|Question\s*(?:No\.?\s*)?|Q\.?\s*(?=\d)|प्रश्न\s*(?:नम्बर\s*|नं\.?\s*)?|प्र\s*\.\s*नं\s*\.?\s*)(?:\d+|[०-९]+)(?:\s*[a-zA-Z])?\s*(?:[:)\-।]|\u0903|\.(?!\d))?)(?:[ \t]*)(.*)$/i;

const LEADING_MARKS_BODY_RE =
  /^(\(\s*(?:[^()]{1,28}?(?:Marks?|अङ्क|अंक)[^()]{0,12}|(?:\d+|[०-९]+)(?:\s*\+\s*(?:\d+|[०-९]+))*\s*(?:=\s*(?:\d+|[०-९]+))?)\s*\)|\[\s*[^[\]]{1,32}?(?:Marks?|अङ्क|अंक)[^[\]]{0,12}\s*\])\s+(.{8,})$/i;

const INLINE_MARKS_SPLIT_RE =
  /^(.*?(?:\((?:[^()]{1,28}?(?:Marks?|अङ्क|अंक)[^()]{0,12}|\s*(?:\d+|[०-९]+)\s*(?:\+\s*(?:\d+|[०-९]+))*\s*(?:=\s*(?:\d+|[०-९]+))?\s*)\)|\[[^[\]]{1,32}?(?:Marks?|अङ्क|अंक)[^[\]]{0,12}\]))\s+(.{12,})$/i;

const SUBPART_MARKS_SPLIT_RE =
  /^((?:[A-Z]\.|(?:\d+|[०-९]+)\.)\s+[^(\n]{3,90}?\(\s*(?:\d+|[०-९]+)(?:\s*\+\s*(?:\d+|[०-९]+))*\s*(?:Marks?|अङ्क|अंक)\s*\))\s+(.{12,})$/i;

function isAnswerOnlyBody(body: string): boolean {
  const clean = (body || "").trim();
  if (!clean) return false;
  if (ANS_PREFIX_START_RE.test(clean)) return true;
  if (clean.includes("?")) return false;
  if (EXAM_PROMPT_VERB_RE.test(clean)) return false;
  if (NEPALI_PROMPT_END_RE.test(clean)) return false;

  const hasDecl = ANSWER_DECLARATIVE_EN_RE.test(clean) || ANSWER_DECLARATIVE_NE_RE.test(clean);
  const words = clean.split(/\s+/).filter(Boolean);
  const hasTrailingMarks = /\((?:[^()]{1,28}?(?:Marks?|अङ्क|अंक))\)\s*$|\[[^[\]]{1,32}?(?:Marks?|अङ्क|अंक)\]\s*$/i.test(clean);
  if (hasTrailingMarks && words.length <= 14 && !hasDecl) return false;

  if (hasDecl) return true;

  // Multi-sentence declarative prose or long single declarative sentence ending in period/danda
  const sentenceBreaks = clean.match(/[.।॥]\s+[A-Z\u0904-\u0939]/g);
  if (sentenceBreaks && sentenceBreaks.length >= 1 && clean.length >= 55) return true;
  if (words.length >= 12 && /[.।॥]$/.test(clean)) return true;
  return false;
}

const LATEX_CMD_HINT_RE =
  /\\{1,2}(?:frac|text|mathrm|mathbf|mathit|operatorname|times|div|sum|sqrt|cdot|pm|approx|le|ge)\b/;

function convertSimpleLatexToReadable(formula: string): string {
  // Collapse double-escaped backslashes from Turndown (`\\text` -> `\text`)
  let s = formula.trim().replace(/\\\\([a-zA-Z]+)/g, "\\$1");
  // Convert nested \text{...}, \mathrm{...}, \mathbf{...}
  for (let pass = 0; pass < 4; pass++) {
    const next = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]+)\}/g, "$1");
    if (next === s) break;
    s = next;
  }
  // Convert \frac{A}{B} -> (A) / (B)
  for (let pass = 0; pass < 4; pass++) {
    const next = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1) / ($2)");
    if (next === s) break;
    s = next;
  }
  return s
    .replace(/\\times/g, "×")
    .replace(/\\div/g, "÷")
    .replace(/\\pm/g, "±")
    .replace(/\\approx/g, "≈")
    .replace(/\\le(?:q)?/g, "≤")
    .replace(/\\ge(?:q)?/g, "≥")
    .replace(/\\cdot/g, "·")
    .replace(/\\left|\\right/g, "")
    .replace(/\\[,;:!]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitGluedQuestionLine(rawLine: string): string[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];

  const noHash = trimmed.replace(/^#{1,6}\s+/, "");
  const qMatch = noHash.match(QUESTION_PREFIX_SPLIT_RE);
  if (!qMatch) {
    // Check glued sub-part header like `A. Meaning of marketing (5 Marks) Marketing is...`
    const subMatch = noHash.match(SUBPART_MARKS_SPLIT_RE);
    if (subMatch) {
      return [`### ${subMatch[1].trim()}`, ...splitGluedQuestionLine(subMatch[2].trim())];
    }
    return [trimmed];
  }

  const headerToken = qMatch[1].trim();
  const body = (qMatch[2] || "").trim();
  if (!body) {
    return [`## ${headerToken}`];
  }

  // Normalized full line with guaranteed single space after marker (`Q.No. 1. Customer...`)
  const normalizedLine = `${headerToken} ${body}`;

  // 0. Answer-only with leading marks right after Q.No. 1.: `Q.No. 1. (2 Marks) Customer value refers to...`
  const leadMarks = body.match(LEADING_MARKS_BODY_RE);
  if (leadMarks) {
    return [`## ${headerToken} ${leadMarks[1].trim()}`, ...splitGluedQuestionLine(leadMarks[2].trim())];
  }

  // 1. Split right after inline marks tag `(2 Marks)` / `(5+10 Marks)` / `[4 Marks]`
  const marksMatch = normalizedLine.match(INLINE_MARKS_SPLIT_RE);
  if (marksMatch) {
    const qHead = marksMatch[1].trim();
    const rest = marksMatch[2].trim();
    return [`## ${qHead}`, ...splitGluedQuestionLine(rest)];
  }

  // 2. Split before mid-line `Ans:` / `Answer:` / `उत्तर:`
  const ansMatch = normalizedLine.match(/^(.{4,}?)\s+((?:Ans(?:wer)?|उत्तर)\s*[:.-]\s*.+)$/i);
  if (ansMatch) {
    return [`## ${ansMatch[1].trim()}`, ansMatch[2].trim()];
  }

  // 3. Split right after `?` when followed by substantial declarative answer prose
  const qMarkIdx = normalizedLine.indexOf("?");
  if (qMarkIdx > 5 && qMarkIdx < normalizedLine.length - 25) {
    const afterQ = normalizedLine.slice(qMarkIdx + 1).trim();
    if (afterQ.length >= 25 && !EXAM_PROMPT_VERB_RE.test(afterQ)) {
      return [`## ${normalizedLine.slice(0, qMarkIdx + 1).trim()}`, ...splitGluedQuestionLine(afterQ)];
    }
  }

  // 4. Answer-only entry (no question prompt — only declarative answer text after `Q.No. N.`)
  // Put `## Q.No. N.` cleanly on its own heading line and the answer paragraph below it!
  if (isAnswerOnlyBody(body)) {
    return [`## ${headerToken}`, body];
  }

  return [`## ${normalizedLine}`];
}

/**
 * 1-click formatter for messy/glued pasted AI, PDF, or Word study notes.
 * Unescapes Turndown marks brackets, cleans LaTeX formulas, splits mid-line
 * `GROUP A/B/C` & `Q.No. N.` / `प्रश्न १:` markers, separates glued Question + Marks + Answer,
 * and promotes clean Markdown headings while preserving 100% of EN & नेपाली words + ZWJ/ZWNJ.
 */
export function formatPastedStudyNote(raw: string): string {
  if (!raw || !raw.trim()) return "";

  let work = raw.replace(/\r\n?/g, "\n");

  // 1. Clean LaTeX display math (`\[ ... \]`, TipTap-unescaped `[ ... ]`, `$$ ... $$`, `\( ... \)`)
  work = work.replace(/\\\[([\s\S]*?)\\\]/g, (_full, inner: string) => {
    if (LATEX_CMD_HINT_RE.test(inner)) {
      return `\n\n${convertSimpleLatexToReadable(inner)}\n\n`;
    }
    // Otherwise it's a Turndown-escaped bracket like `\[10 × 2 = 20 Marks\]` -> `[10 × 2 = 20 Marks]`
    return `[${inner}]`;
  });
  work = work.replace(/\$\$([\s\S]*?)\$\$/g, (_full, inner: string) => {
    return `\n\n${convertSimpleLatexToReadable(inner)}\n\n`;
  });
  work = work.replace(/\\\(([^)\n]+?)\\\)/g, (_full, inner: string) => {
    if (LATEX_CMD_HINT_RE.test(inner) || /\\[a-zA-Z]+/.test(inner)) {
      return convertSimpleLatexToReadable(inner);
    }
    return `(${inner})`;
  });

  // Unescape any remaining Turndown-escaped marks brackets `\[4 Marks\]` -> `[4 Marks]`
  work = work.replace(/\\\[([^\]]{1,60})\\\]/g, "[$1]");

  // Also convert unescaped `[ ... ]` containing LaTeX commands (e.g. after CommonMark/TipTap load!)
  work = work.replace(/\[([^\]]+)\]/g, (full, inner: string) => {
    if (LATEX_CMD_HINT_RE.test(inner)) {
      return `\n\n${convertSimpleLatexToReadable(inner)}\n\n`;
    }
    return full;
  });

  // Also clean any bare inline LaTeX commands outside brackets (e.g. `\text{Price}=\frac{A}{B}`)
  if (LATEX_CMD_HINT_RE.test(work)) {
    work = work
      .split("\n")
      .map((line) => (LATEX_CMD_HINT_RE.test(line) ? convertSimpleLatexToReadable(line) : line))
      .join("\n");
  }

  // 2. Split mid-line GROUP headers cleanly
  work = work.replace(INLINE_GROUP_RE, (_m, prevChar: string, grp: string) => {
    return `${prevChar}\n\n## ${grp.trim()}\n\n`;
  });

  // Promote standalone `GROUP A ...` lines if followed by a question on the same line
  work = work.replace(
    /^(?:#{1,6}\s+)?(GROUP\s+[A-E]\b[^\n]*?(?:\[[^\]]+\]|\([^)]+\)))\s+((?:Q\s*\.\s*No|Question|Q\.?\s*\d|प्रश्न|प्र\s*\.\s*नं).+)$/gim,
    "## $1\n\n$2",
  );

  // 3. Split mid-line glued Question markers (`PublicsQ.No. 3.A...`, `control.Q.No. 4.Retailing...`, `Costs## Q.No. 2.Customer...`)
  work = work.replace(
    INLINE_Q_MARKER_RE,
    (
      full,
      prevChar: string,
      spacesBefore: string,
      marker: string,
      _spacesAfter: string,
      offset: number,
      whole: string,
    ) => {
      // Do not split an already-valid line-leading heading (`## Q.No. 1.` at start of line)
      const lineStart = whole.lastIndexOf("\n", offset) + 1;
      const beforeOnLine = whole.slice(lineStart, offset + 1).trim();
      if (/^(?:#{1,6}|\*\*|__|\*|[-•])$/.test(beforeOnLine)) {
        return full;
      }
      const hadSpaceBefore = spacesBefore.length > 0;
      if (hadSpaceBefore && !/[.?!।;:,)\]#]/.test(prevChar)) {
        const lookbehind = whole.slice(Math.max(0, offset - 24), offset + 1);
        if (PROSE_REF_PREFIX_RE.test(lookbehind)) {
          return full;
        }
      }
      return `${prevChar}\n\n${marker.trim()} `;
    },
  );

  // 4. Process line-by-line to separate glued Question + Marks + Answer & sub-parts
  const lines = work.split("\n");
  const blocks: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (FENCE_LINE_RE.test(line)) {
      inFence = !inFence;
      blocks.push(line);
      continue;
    }
    if (inFence || TABLE_LINE_RE.test(line) || LIST_LINE_RE.test(line) || BLOCKQUOTE_LINE_RE.test(line)) {
      blocks.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      blocks.push("");
      continue;
    }

    // Standalone GROUP header line -> `## GROUP ...`
    if (/^GROUP\s+[A-E]\b/i.test(trimmed) && !HEADING_LINE_RE.test(trimmed)) {
      blocks.push("");
      blocks.push(`## ${trimmed}`);
      blocks.push("");
      continue;
    }

    const splitParts = splitGluedQuestionLine(trimmed);
    if (splitParts.length > 1) {
      if (blocks.length > 0 && blocks[blocks.length - 1] !== "") blocks.push("");
      for (let k = 0; k < splitParts.length; k++) {
        blocks.push(splitParts[k]);
        if (k < splitParts.length - 1) blocks.push("");
      }
      blocks.push("");
    } else {
      const single = splitParts[0];
      if (HEADING_LINE_RE.test(single) && blocks.length > 0 && blocks[blocks.length - 1] !== "") {
        blocks.push("");
      }
      blocks.push(single);
      if (HEADING_LINE_RE.test(single)) {
        blocks.push("");
      }
    }
  }

  return blocks
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Checks if HTML copied from clipboard carries meaningful semantic formatting
 * (headings, lists, bold, tables, quotes, code) worth converting via `htmlToCleanMarkdown`.
 */
export function hasRichSemanticHtml(html: string): boolean {
  if (!html || !html.trim()) return false;
  return /<(?:h[1-6]|strong|b|em|i|u|mark|ul|ol|li|blockquote|table|pre|code|hr|del|s)\b/i.test(
    html,
  );
}

/**
 * Detects raw Markdown syntax in pasted plain text so TipTap can render it as formatted blocks.
 */
export function isLikelyMarkdown(text: string): boolean {
  const s = (text || "").trim();
  if (!s) return false;
  const patterns: RegExp[] = [
    /^#{1,6}\s+\S/m,
    /\*\*[^*\n]{1,120}\*\*/,
    /~~[^~\n]{1,120}~~/,
    /^>\s+\S/m,
    /^[-*+]\s+\[[ xX]\]\s+\S/m,
    /^[-*+]\s+\S/m,
    /^\d+\.\s+\S/m,
    /^\|.+\|\s*$/m,
    /^(?:---|\*\*\*|___)\s*$/m,
    /^```/m,
    /\[[^\]]+\]\(https?:\/\/[^)]+\)/,
    /<u>[^<]+<\/u>/i,
    /<mark>[^<]+<\/mark>/i,
  ];
  return patterns.some((re) => re.test(s));
}

/**
 * Strips Markdown & inline HTML formatting to produce a clean single-line plain-text snippet
 * for Notes Homepage `NoteCard` previews.
 */
export function stripMarkdownForSnippet(md: string): string {
  if (!md) return "";
  return md
    .replace(/\r\n?/g, "\n")
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, " "),
    )
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\|?[\s:|-]+\|?$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*(?:---|\*\*\*|___)\s*$/gm, " ")
    .replace(/<\/?(?:u|mark|strong|b|em|i|del|s|code|span|br)\b[^>]*>/gi, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Triggers a clean browser download of a note as `<safe-title>.md`.
 */
export function downloadNoteAsMarkdown(title: string, md: string): void {
  const cleanTitle = stripFilenameControls((title || "StudyWhisper_Note").trim())
    .replace(/[<>:"/\\|?*]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 80);
  const filename = `${cleanTitle || "StudyWhisper_Note"}.md`;
  const blob = new Blob([md || ""], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
