import type {
  DetectQuestionsResponse,
  DictationEvent,
  DictationTimeline,
  Language,
  QuestionEntry,
  QuestionSelection,
} from "@/types/studywhisper";

const NEPALI_TO_ASCII_DIGITS: Record<string, string> = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

export function formatDuration(sec: number | undefined | null): string {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (m > 0) {
    return r > 0 ? `${m}m ${r}s` : `${m}m`;
  }
  return `${r}s`;
}

/** Always includes seconds so live Player countdowns visibly tick down every second (even for 1h+ sets). */
export function formatDurationExact(sec: number | undefined | null): string {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}h ${String(m).padStart(2, "0")}m ${String(r).padStart(2, "0")}s`;
  }
  if (m > 0) {
    return `${m}m ${String(r).padStart(2, "0")}s`;
  }
  return `${r}s`;
}

/** Exact TypeScript mirror of backend `studywhisper/timing.py:compute_script_writing_weight`. */
export function computeScriptWritingWeight(text: string, lang: Language): number {
  let weight = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const cp = ch.charCodeAt(0);
    if (/\s/.test(ch)) {
      weight += lang === "ne" ? 0.55 : 0.42;
    } else if (cp >= 0x0904 && cp <= 0x0939) {
      weight += 1.25;
    } else if ((cp >= 0x093e && cp <= 0x094c) || (cp >= 0x0901 && cp <= 0x0903)) {
      weight += 0.65;
    } else if (cp === 0x094d) {
      weight += 0.85;
    } else if (cp >= 0x0966 && cp <= 0x096f) {
      weight += 1.3;
    } else if (ch >= "A" && ch <= "Z") {
      weight += 1.3;
    } else if (ch >= "0" && ch <= "9") {
      weight += 1.3;
    } else if (ch >= "a" && ch <= "z") {
      weight += 1.0;
    } else if (".,।?!:;()-/\"'".includes(ch)) {
      weight += 0.55;
    } else {
      weight += 1.0;
    }
  }
  return weight;
}

/** Exact TypeScript mirror of backend `studywhisper/timing.py:estimate_writing_pause_sec`. */
export function estimateWritingPauseSec(
  text: string,
  lang: Language,
  isHeading = false,
  isParenthetical = false,
): number {
  const stripped = (text || "").trim();
  if (!stripped) return 0.6;
  const weight = computeScriptWritingWeight(stripped, lang);
  let base = lang === "ne" ? 0.75 + weight * 0.205 : 0.65 + weight * 0.185;
  if (isParenthetical && base < 1.8) base = Math.max(base, 1.8);
  if (isHeading) base += 0.9;
  return Math.round(Math.max(1.35, Math.min(base, 9.5)) * 100) / 100;
}

/** Exact TypeScript mirror of backend `studywhisper/timing.py:split_pause_for_repeats`. */
export function splitPauseForRepeats(
  totalPauseSec: number,
  repeatCount: number,
): [number[], number] {
  const count = Math.max(1, Math.min(10, Math.round(repeatCount)));
  if (count <= 1) {
    return [[], Math.round(totalPauseSec * 100) / 100];
  }
  if (count === 2) {
    const before = Math.round(Math.max(0.85, Math.min(totalPauseSec * 0.32, 2.0)) * 100) / 100;
    const after = Math.round(Math.max(1.0, totalPauseSec * 0.58) * 100) / 100;
    return [[before], after];
  }
  const inter = Math.round(Math.max(1.0, Math.min(1.85, totalPauseSec * 0.28)) * 100) / 100;
  const finalSec = Math.round(Math.max(1.15, totalPauseSec * 0.48) * 100) / 100;
  return [Array.from({ length: count - 1 }, () => inter), finalSec];
}

/**
 * Re-expand or trim chunk soft-repeat events locally without any network call or extra audio clips.
 * Every `chunk_repeat` reuses the exact parent `chunk.audio_key` at `volume_db = -1.8`.
 */
export function transformEventsRepeatCount(
  events: DictationEvent[],
  sourceRepeatCount: number,
  targetRepeatCount: number,
): DictationEvent[] {
  const target = Math.max(1, Math.min(10, Math.round(targetRepeatCount) || 3));
  const srcCount = Math.max(1, Math.min(10, Math.round(sourceRepeatCount) || 3));
  if (target === srcCount || !events.length) {
    return events.map((ev, idx) => ({ ...ev, index: idx }));
  }

  const out: DictationEvent[] = [];
  let i = 0;
  let synthCounter = 0;

  while (i < events.length) {
    const ev = events[i];
    if (ev.kind !== "chunk") {
      out.push({ ...ev, index: out.length });
      i++;
      continue;
    }

    // Consume all immediately following inter-repeat (pause + chunk_repeat) pairs, trailing punctuation, and closing writing pause
    let j = i + 1;
    let existingRepeatCount = 0;
    while (
      j + 1 < events.length &&
      events[j].kind === "pause" &&
      events[j + 1].kind === "chunk_repeat" &&
      events[j + 1].block_id === ev.block_id &&
      events[j + 1].sentence_index === ev.sentence_index &&
      events[j + 1].text === ev.text
    ) {
      existingRepeatCount++;
      j += 2;
    }

    const trailingPuncts: DictationEvent[] = [];
    while (
      j < events.length &&
      events[j].kind === "punctuation" &&
      events[j].block_id === ev.block_id &&
      events[j].sentence_index === ev.sentence_index
    ) {
      trailingPuncts.push(events[j]);
      j++;
    }

    let closingPause: DictationEvent | null = null;
    if (
      j < events.length &&
      events[j].kind === "pause" &&
      events[j].scalable_pause &&
      events[j].block_id === ev.block_id &&
      events[j].sentence_index === ev.sentence_index &&
      events[j].display_text === ev.display_text
    ) {
      closingPause = events[j];
      j++;
    }

    // Emit parent chunk verbatim
    out.push({ ...ev, index: out.length });

    // Determine whether this chunk qualifies for repeats (preserve headings / tiny chunks unchanged)
    const isHeadingContext = /heading/i.test(ev.context_label || "");
    const wasEligible =
      existingRepeatCount > 0 ||
      (srcCount === 1 && !isHeadingContext && ((ev.word_count || 0) >= 2 || (ev.text || "").length >= 6));
    const shouldRepeat = target > 1 && wasEligible;

    // Recover exact base writing pause matching backend timing.py
    const isParen = Boolean(ev.spans?.length && ev.spans.every((s) => s.is_parenthetical));
    const computedWritePause =
      Math.round(
        (estimateWritingPauseSec(ev.text, ev.language, isHeadingContext, isParen) +
          0.3 * trailingPuncts.length) *
          100,
      ) / 100;
    const writePause =
      srcCount === 1 && existingRepeatCount === 0 && closingPause
        ? closingPause.base_pause_sec
        : computedWritePause;

    const baseContext = (ev.context_label || "").replace(/\s*·\s*(?:Writing|Finish writing|Repeat\s+\d+\/\d+)$/i, "");

    if (shouldRepeat) {
      const [interPauses, finalPauseSec] = splitPauseForRepeats(writePause, target);
      for (let r = 0; r < interPauses.length; r++) {
        const repNum = r + 2;
        out.push({
          id: `${ev.id}_p${repNum}_${synthCounter++}`,
          index: out.length,
          kind: "pause",
          language: ev.language,
          text: "",
          display_text: ev.display_text,
          context_label: baseContext ? `${baseContext} · Writing` : "Writing",
          spans: [],
          chime_name: null,
          base_pause_sec: interPauses[r],
          scalable_pause: true,
          volume_db: 0,
          rate_scale: 1,
          block_id: ev.block_id,
          sentence_index: ev.sentence_index,
          word_count: 0,
          question_id: ev.question_id,
          question_label: ev.question_label,
          audio_key: "",
        });
        out.push({
          ...ev,
          id: `${ev.id}_r${repNum}_${synthCounter++}`,
          index: out.length,
          kind: "chunk_repeat",
          context_label: baseContext
            ? `${baseContext} · Repeat ${repNum}/${target}`
            : `Repeat ${repNum}/${target}`,
          volume_db: -1.8,
          // Reuse parent chunk's exact audio_key so ZERO extra clips are needed offline!
          audio_key: ev.audio_key,
        });
      }
      for (const tp of trailingPuncts) {
        out.push({ ...tp, index: out.length });
      }
      if (closingPause || writePause > 0) {
        out.push({
          ...(closingPause || {
            id: `${ev.id}_pf_${synthCounter++}`,
            kind: "pause" as const,
            language: ev.language,
            text: "",
            display_text: ev.display_text,
            spans: [],
            chime_name: null,
            scalable_pause: true,
            volume_db: 0,
            rate_scale: 1,
            block_id: ev.block_id,
            sentence_index: ev.sentence_index,
            word_count: 0,
            question_id: ev.question_id,
            question_label: ev.question_label,
            audio_key: "",
          }),
          index: out.length,
          base_pause_sec: finalPauseSec,
          scalable_pause: true,
          context_label: baseContext ? `${baseContext} · Finish writing` : "Finish writing",
        });
      }
    } else {
      for (const tp of trailingPuncts) {
        out.push({ ...tp, index: out.length });
      }
      if (closingPause || writePause > 0) {
        out.push({
          ...(closingPause || {
            id: `${ev.id}_pf_${synthCounter++}`,
            kind: "pause" as const,
            language: ev.language,
            text: "",
            display_text: ev.display_text,
            spans: [],
            chime_name: null,
            scalable_pause: true,
            volume_db: 0,
            rate_scale: 1,
            block_id: ev.block_id,
            sentence_index: ev.sentence_index,
            word_count: 0,
            question_id: ev.question_id,
            question_label: ev.question_label,
            audio_key: "",
          }),
          index: out.length,
          base_pause_sec: writePause,
          scalable_pause: true,
          context_label: baseContext ? `${baseContext} · Writing` : "Writing",
        });
      }
    }

    i = j;
  }

  return out;
}

/** Exact TypeScript mirror of backend `studywhisper/timing.py:estimate_spoken_duration_sec`. */
export function estimateSpokenDurationSec(
  text: string,
  lang: Language,
  rateScale = 1.0,
): number {
  const trimmed = (text || "").trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 1;
  const wps = (lang === "ne" ? 1.9 : 2.35) * Math.max(0.5, rateScale || 1.0);
  return Math.round(Math.max(0.35, words / wps) * 100) / 100;
}

/** Exact TypeScript mirror of backend `studywhisper/timeline.py:_estimate_events_duration` per event. */
export function estimateEventDurationSec(
  ev: DictationEvent,
  writingSpeed = 1.0,
): number {
  const mult = Math.max(0.4, writingSpeed || 1.0);
  if (ev.kind === "pause") {
    return ev.scalable_pause ? ev.base_pause_sec / mult : ev.base_pause_sec;
  }
  if (ev.kind === "chime") {
    return 0.35;
  }
  if (ev.text) {
    return estimateSpokenDurationSec(ev.text, ev.language, ev.rate_scale);
  }
  return 0;
}

export function estimateEventsDurationSec(
  events: DictationEvent[],
  writingSpeed = 1.0,
): number {
  let total = 0;
  for (let i = 0; i < events.length; i++) {
    total += estimateEventDurationSec(events[i], writingSpeed);
  }
  return Math.round(total * 10) / 10;
}

export interface TimelineTimingTable {
  totalSec: number;
  eventDurations: number[];
  suffixRemainingSec: number[];
  getRemainingAt: (index: number, elapsedInStepSec?: number) => number;
}

/** Precomputes O(1) total & remaining time queries strictly over the active timeline's events. */
export function computeTimelineTiming(
  events: DictationEvent[] | null | undefined,
  writingSpeed = 1.0,
): TimelineTimingTable {
  if (!events || events.length === 0) {
    return {
      totalSec: 0,
      eventDurations: [],
      suffixRemainingSec: [0],
      getRemainingAt: () => 0,
    };
  }
  const n = events.length;
  const durations = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    durations[i] = estimateEventDurationSec(events[i], writingSpeed);
  }
  const suffix = new Array<number>(n + 1);
  suffix[n] = 0;
  for (let i = n - 1; i >= 0; i--) {
    suffix[i] = suffix[i + 1] + durations[i];
  }
  const totalSec = suffix[0];

  const getRemainingAt = (index: number, elapsedInStepSec = 0): number => {
    if (n === 0 || index >= n) return 0;
    const safeIdx = Math.max(0, Math.min(index, n - 1));
    const stepDur = durations[safeIdx] || 0;
    const clampedElapsed = Math.max(0, Math.min(stepDur, elapsedInStepSec || 0));
    return Math.max(0, suffix[safeIdx] - clampedElapsed);
  };

  return {
    totalSec,
    eventDurations: durations,
    suffixRemainingSec: suffix,
    getRemainingAt,
  };
}

/** Estimate total duration of a chosen list of questions, scaling pauses cleanly to current writingSpeed. */
export function estimateQuestionsDurationSec(
  questions: QuestionEntry[],
  timeline: DictationTimeline | null | undefined,
  writingSpeed = 1.0,
): number {
  if (!questions.length) return 0;
  const safeSpeed = Math.max(0.4, writingSpeed || 1.0);
  const builtSpeed = Math.max(0.4, timeline?.settings?.writing_speed_multiplier || 1.0);
  const speedChanged = Math.abs(safeSpeed - builtSpeed) > 0.005;

  // Build exact per-question durations from timeline.events whenever available
  const perQFromEvents = new Map<string, number>();
  if (timeline?.events?.length) {
    for (const ev of timeline.events) {
      if (!ev.question_id) continue;
      perQFromEvents.set(
        ev.question_id,
        (perQFromEvents.get(ev.question_id) || 0) + estimateEventDurationSec(ev, safeSpeed),
      );
    }
  }

  // Fallback pause/speech ratio (~52% scalable writing pauses) for excluded questions if speed changed live
  const pauseShare =
    timeline && timeline.estimated_total_sec > 0
      ? Math.max(0, Math.min(0.85, (timeline.estimated_writing_pause_sec || 0) / timeline.estimated_total_sec))
      : 0.52;

  let sum = 0;
  for (const q of questions) {
    const exact = perQFromEvents.get(q.question_id);
    if (exact !== undefined) {
      sum += exact;
    } else if (q.estimated_sec > 0) {
      if (speedChanged) {
        const speechPart = q.estimated_sec * (1 - pauseShare);
        const pausePart = (q.estimated_sec * pauseShare * builtSpeed) / safeSpeed;
        sum += speechPart + pausePart;
      } else {
        sum += q.estimated_sec;
      }
    }
  }
  return Math.round(sum * 10) / 10;
}

export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function normalizeDigits(str: string | undefined | null): string {
  return String(str ?? "").replace(/[०-९]/g, (d) => NEPALI_TO_ASCII_DIGITS[d] || d);
}

export function formatQTag(q: QuestionEntry | null | undefined): string {
  if (!q) return "";
  if (q.display_label && q.display_label.trim()) {
    return q.display_label.trim();
  }
  const num = q.canonical_number || normalizeDigits(q.number_label || "");
  return num ? `Q${num}` : q.question_id || "Q";
}

export function formatQOptionLabel(q: QuestionEntry | null | undefined): string {
  if (!q) return "";
  const tag = formatQTag(q);
  const neExtra =
    q.language === "ne" && q.number_label && q.number_label !== q.canonical_number
      ? ` (प्रश्न ${q.number_label})`
      : "";
  const marks = q.marks ? ` [${q.marks}]` : "";
  const preview = q.title_preview ? ` — ${q.title_preview}` : "";
  return `${tag}${neExtra}${preview}${marks}`;
}

export function formatQTooltip(q: QuestionEntry | null | undefined, extra = ""): string {
  if (!q) return "";
  const tag = formatQTag(q);
  const neExtra =
    q.language === "ne" && q.number_label && q.number_label !== q.canonical_number
      ? ` (प्रश्न ${q.number_label})`
      : "";
  const marks = q.marks ? ` [${q.marks}]` : "";
  const preview = q.title_preview ? `: ${q.title_preview}` : "";
  return `${tag}${neExtra}${preview}${marks}${extra ? ` ${extra}` : ""}`;
}

export function getNoteSignature(text: string): string {
  const t = (text || "").trim();
  return `${t.length}:${t.slice(0, 120)}:${t.slice(-120)}`;
}

export function simpleTextHash(str: string): string {
  let h = 2166136261;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function normalizeDisplayLabelKey(str: string | undefined | null): string {
  return normalizeDigits(str || "")
    .toLowerCase()
    .replace(/[·•\-_:\s]+/g, "");
}

function normalizeQuestionNumberKey(str: string | undefined | null): {
  exact: string;
  compact: string;
} {
  let s = normalizeDigits(str || "").trim().toLowerCase();
  // Strip leading zeros on numeric stem while preserving sub-question suffix (e.g. "03(a)" -> "3(a)")
  s = s.replace(/^0+(\d)/, "$1");
  const exact = s.replace(/\s+/g, "");
  const compact = exact.replace(/[().]+/g, "");
  return { exact, compact };
}

export function findQuestionByQuery(
  query: string | QuestionEntry | null | undefined,
  list: QuestionEntry[],
): QuestionEntry | null {
  if (!query || !list || !list.length) return null;
  if (typeof query === "object" && query.question_id) {
    return list.find((q) => q.question_id === query.question_id) || query;
  }

  const raw = String(query).trim();
  if (!raw) return null;

  // 1. Direct question_id match
  const byId = list.find((q) => q.question_id.toLowerCase() === raw.toLowerCase());
  if (byId) return byId;

  // 2. Direct & normalized display_label match (e.g. "GA·Q1", "ga q1", "GA-Q1", "Q1 (#2)")
  const rawDisplayKey = normalizeDisplayLabelKey(raw);
  if (rawDisplayKey) {
    const byExactDisplay = list.find(
      (q) => q.display_label && q.display_label.trim().toLowerCase() === raw.toLowerCase(),
    );
    if (byExactDisplay) return byExactDisplay;

    const byNormDisplay = list.find(
      (q) => q.display_label && normalizeDisplayLabelKey(q.display_label) === rawDisplayKey,
    );
    if (byNormDisplay) return byNormDisplay;
  }

  // 3. Strip English/Nepali prefixes and normalize Devanagari digits (preserving balanced sub-question parens like "3(a)" / "3(क)")
  const norm = normalizeDigits(raw).trim();
  let stripped = norm
    .replace(/^(?:question|q\.?\s*no\.?|q|प्रश्न|प्र\.?\s*नं\.?|प्र\.?|#)\s*[:.\-#]?\s*/i, "")
    .replace(/[:.]+$/, "")
    .trim();
  if (stripped.endsWith(")") && !stripped.includes("(")) {
    stripped = stripped.replace(/\)+$/, "").trim();
  }

  // 3a. Disambiguated occurrence selector like "1#2" or "Q1 (#2)" -> 2nd occurrence of Q1
  const occMatch = stripped.match(/^([^\s#()]+(?:\([^)#]+\))?)\s*\(?#(\d+)\)?$/i);
  if (occMatch) {
    const baseKey = normalizeQuestionNumberKey(occMatch[1]);
    const occNum = Math.max(1, parseInt(occMatch[2], 10));
    const matches = list.filter((q) => {
      const cKey = normalizeQuestionNumberKey(q.canonical_number);
      const lKey = normalizeQuestionNumberKey(q.number_label);
      return (
        cKey.exact === baseKey.exact ||
        lKey.exact === baseKey.exact ||
        cKey.compact === baseKey.compact ||
        lKey.compact === baseKey.compact
      );
    });
    if (matches[occNum - 1]) return matches[occNum - 1];
  }

  const targetKey = normalizeQuestionNumberKey(stripped);

  // 3b. Exact canonical_number / number_label match (including sub-questions like "3(a)" & "३(क)")
  for (const q of list) {
    const cKey = normalizeQuestionNumberKey(q.canonical_number);
    const lKey = normalizeQuestionNumberKey(q.number_label);
    if (
      (targetKey.exact && (cKey.exact === targetKey.exact || lKey.exact === targetKey.exact)) ||
      q.number_label === raw
    ) {
      return q;
    }
  }

  // 3c. Paren-relaxed sub-question match (e.g. "3a" -> "3(a)", "3क" -> "3(क)")
  if (targetKey.compact) {
    for (const q of list) {
      const cKey = normalizeQuestionNumberKey(q.canonical_number);
      const lKey = normalizeQuestionNumberKey(q.number_label);
      if (cKey.compact === targetKey.compact || lKey.compact === targetKey.compact) {
        return q;
      }
    }
  }

  // 4. Title substring fallback for non-numeric searches
  if (stripped.length >= 2 && !/^\d+$/.test(stripped)) {
    const low = stripped.toLowerCase();
    const byTitle = list.find((q) => (q.title_preview || "").toLowerCase().includes(low));
    if (byTitle) return byTitle;
  }

  return null;
}

export function appendRemainingQuestionsCircular(
  all: QuestionEntry[],
  picked: QuestionEntry[],
  continueFrom?: string | null,
): QuestionEntry[] {
  if (!all.length || !picked.length) return picked;
  const result = [...picked];
  const seen = new Set(picked.map((q) => q.question_id));
  const contAnchor = continueFrom ? findQuestionByQuery(continueFrom, all) : null;
  let contIdx = contAnchor ? all.findIndex((q) => q.question_id === contAnchor.question_id) : 0;
  if (contIdx < 0) contIdx = 0;

  const total = all.length;
  for (let offset = 0; offset < total; offset++) {
    const cand = all[(contIdx + offset) % total];
    if (!seen.has(cand.question_id)) {
      seen.add(cand.question_id);
      result.push(cand);
    }
  }
  return result;
}

export function getCustomBaseSelectedQuestions(
  all: QuestionEntry[],
  sel: QuestionSelection,
): QuestionEntry[] {
  if (!all.length) return [];
  const byId = new Map(all.map((q) => [q.question_id, q]));
  const picked: QuestionEntry[] = [];

  if ((sel.expression || "").trim()) {
    const parsed = evaluateExpressionLocally(sel.expression, all);
    for (const qid of parsed.matched_question_ids) {
      const entry = byId.get(qid);
      if (entry && !picked.some((p) => p.question_id === entry.question_id)) {
        picked.push(entry);
      }
    }
  }

  if (!picked.length && Array.isArray(sel.selected_questions) && sel.selected_questions.length) {
    for (const qid of sel.selected_questions) {
      const entry = byId.get(qid) || findQuestionByQuery(qid, all);
      if (entry && !picked.some((p) => p.question_id === entry.question_id)) {
        picked.push(entry);
      }
    }
  }

  return picked;
}

export function getPreviewSelectedQuestions(
  all: QuestionEntry[],
  sel: QuestionSelection,
): QuestionEntry[] {
  if (!all.length) return [];

  if (sel.mode === "from") {
    const anchor = findQuestionByQuery(sel.start_question, all) || all[0];
    const startIdx = Math.max(
      0,
      all.findIndex((q) => q.question_id === anchor.question_id),
    );
    if (sel.wrap_around && startIdx > 0) {
      return [...all.slice(startIdx), ...all.slice(0, startIdx)];
    }
    return all.slice(startIdx);
  }

  if (sel.mode === "custom") {
    const picked = getCustomBaseSelectedQuestions(all, sel);
    if (picked.length && sel.continue_after_custom) {
      return appendRemainingQuestionsCircular(all, picked, sel.continue_from);
    }
    return picked;
  }

  return all;
}

export function formatQueueChain(
  questions: QuestionEntry[],
  maxVisible = 8,
  sep = " → ",
): string {
  if (!questions.length) return "";
  if (questions.length <= maxVisible) {
    return questions.map(formatQTag).join(sep);
  }
  const head = questions.slice(0, maxVisible - 2).map(formatQTag).join(sep);
  const tail = formatQTag(questions[questions.length - 1]);
  return `${head}${sep}…${sep}${tail}`;
}

export function normalizeQuestionSelection(sel: QuestionSelection): QuestionSelection {
  let mode = sel.mode || "all";
  const hasCustom =
    (Array.isArray(sel.selected_questions) && sel.selected_questions.length > 0) ||
    Boolean((sel.expression || "").trim());
  if (mode === "custom" && !hasCustom) {
    mode = "all";
  }
  const continueAfter = mode === "custom" && Boolean(sel.continue_after_custom);
  return {
    mode,
    start_question: mode === "from" ? sel.start_question || null : null,
    wrap_around: mode === "from" ? Boolean(sel.wrap_around) : false,
    selected_questions: mode === "custom" ? [...sel.selected_questions] : [],
    expression: mode === "custom" ? sel.expression || "" : "",
    continue_after_custom: continueAfter,
    continue_from: continueAfter ? sel.continue_from || null : null,
    include_preamble: sel.include_preamble !== false,
  };
}

export function evaluateExpressionLocally(
  expression: string,
  available: QuestionEntry[],
): DetectQuestionsResponse {
  const raw = (expression || "").trim();
  if (!raw || !available || !available.length) {
    return {
      total_questions: available ? available.length : 0,
      questions: available || [],
      matched_question_ids: (available || []).map((q) => q.question_id),
      matched_labels: (available || []).map((q) => formatQTag(q)),
      invalid_tokens: [],
    };
  }

  const work = normalizeDigits(raw)
    .replace(/[–—−]/g, "-")
    .replace(/[;।،]/g, ",")
    // Keep disambiguated labels like "Q1 (#2)" intact as a single token when splitting on whitespace
    .replace(/\s+\((#\d+)\)/g, "($1)")
    .replace(
      /\b(?:from|start(?:ing)?(?:\s+(?:at|from))?)\s+(?:q\.?\s*no\.?\s*|q\.?\s*|question\s+)?([^\s,+]+)\+?/gi,
      "$1+",
    );

  // Preserve multi-word disambiguated labels (e.g. "GA Q1, GB Q1") when comma-separated
  const tokens: string[] = [];
  if (work.includes(",")) {
    for (const seg of work.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (
        seg.toLowerCase() === "all" ||
        seg === "*" ||
        (seg.endsWith("+") && Boolean(findQuestionByQuery(seg.slice(0, -1), available))) ||
        Boolean(findQuestionByQuery(seg, available))
      ) {
        tokens.push(seg);
      } else {
        const rangeSeg = seg.match(/^(.+?)\s*-\s*(.+)$/);
        if (
          rangeSeg &&
          findQuestionByQuery(rangeSeg[1], available) &&
          findQuestionByQuery(rangeSeg[2], available)
        ) {
          tokens.push(`${rangeSeg[1].trim()}-${rangeSeg[2].trim()}`);
        } else {
          for (const part of seg.split(/\s+/).filter(Boolean)) {
            tokens.push(part);
          }
        }
      }
    }
  } else {
    for (const part of work.split(/\s+/).map((t) => t.trim()).filter(Boolean)) {
      tokens.push(part);
    }
  }
  const matched: QuestionEntry[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];

  const addQ = (q: QuestionEntry | null) => {
    if (q && !seen.has(q.question_id)) {
      seen.add(q.question_id);
      matched.push(q);
    }
  };

  for (const tok of tokens) {
    if (tok.toLowerCase() === "all" || tok === "*") {
      available.forEach(addQ);
      continue;
    }
    if (tok.endsWith("+") && tok.length > 1) {
      const base = findQuestionByQuery(tok.slice(0, -1), available);
      if (base) {
        const idx = available.findIndex((q) => q.question_id === base.question_id);
        for (let i = Math.max(0, idx); i < available.length; i++) addQ(available[i]);
      } else {
        invalid.push(tok);
      }
      continue;
    }
    // Check direct single match BEFORE range split so labels like "GA-Q1" resolve cleanly
    const directSingle = findQuestionByQuery(tok, available);
    if (directSingle) {
      addQ(directSingle);
      continue;
    }
    const rangeMatch = tok.match(/^(.+?)-(.+)$/);
    if (rangeMatch) {
      const qA = findQuestionByQuery(rangeMatch[1], available);
      const qB = findQuestionByQuery(rangeMatch[2], available);
      if (qA && qB) {
        const iA = available.findIndex((q) => q.question_id === qA.question_id);
        const iB = available.findIndex((q) => q.question_id === qB.question_id);
        const step = iA <= iB ? 1 : -1;
        for (let i = iA; step > 0 ? i <= iB : i >= iB; i += step) addQ(available[i]);
      } else {
        invalid.push(tok);
      }
      continue;
    }
    invalid.push(tok);
  }

  return {
    total_questions: available.length,
    questions: available,
    matched_question_ids: matched.map((q) => q.question_id),
    matched_labels: matched.map((q) =>
      q.display_label
        ? q.display_label
        : q.language === "ne" && q.number_label
          ? `प्रश्न ${q.number_label}`
          : formatQTag(q),
    ),
    invalid_tokens: invalid,
  };
}

export function buildTimelineLocallyFromPack(
  fullTl: DictationTimeline,
  selection: QuestionSelection,
  targetRepeatCount?: number,
): DictationTimeline {
  const fullQuestions = fullTl.all_questions || [];
  const sourceRepeatCount =
    fullTl.settings?.chunk_repeat_count ?? (fullTl.settings?.soft_auto_repeat === false ? 1 : 3);
  const effectiveRepeatCount =
    targetRepeatCount != null
      ? Math.max(1, Math.min(10, Math.round(targetRepeatCount) || sourceRepeatCount))
      : sourceRepeatCount;
  const fullEvents =
    effectiveRepeatCount !== sourceRepeatCount
      ? transformEventsRepeatCount(fullTl.events || [], sourceRepeatCount, effectiveRepeatCount)
      : fullTl.events || [];
  const nextSettings = fullTl.settings
    ? {
        ...fullTl.settings,
        chunk_repeat_count: effectiveRepeatCount,
        soft_auto_repeat: effectiveRepeatCount > 1,
      }
    : fullTl.settings;
  const builtSpeed = nextSettings?.writing_speed_multiplier ?? 1.0;

  const sel = selection || {
    mode: "all",
    start_question: null,
    selected_questions: [],
    expression: "",
    include_preamble: true,
  };

  if (!fullQuestions.length) {
    const plainChunkCount = fullEvents.filter((ev) => ev.kind === "chunk").length;
    const plainTotalSec = estimateEventsDurationSec(fullEvents, builtSpeed);
    const plainPauseSec =
      Math.round(
        fullEvents.reduce(
          (acc, ev) =>
            ev.kind === "pause"
              ? acc + (ev.scalable_pause ? ev.base_pause_sec / Math.max(0.4, builtSpeed) : ev.base_pause_sec)
              : acc,
          0,
        ) * 10,
      ) / 10;
    return {
      ...fullTl,
      settings: nextSettings,
      events: fullEvents,
      chunk_count: plainChunkCount || fullTl.chunk_count,
      estimated_writing_pause_sec: plainPauseSec,
      estimated_total_sec: plainTotalSec > 0 ? plainTotalSec : fullTl.estimated_total_sec,
    };
  }

  let chosenQs: QuestionEntry[] = [];
  let usedFallback = false;
  if (sel.mode === "from") {
    const anchor = findQuestionByQuery(sel.start_question, fullQuestions) || fullQuestions[0];
    const startIdx = Math.max(
      0,
      fullQuestions.findIndex((q) => q.question_id === anchor.question_id),
    );
    chosenQs =
      sel.wrap_around && startIdx > 0
        ? [...fullQuestions.slice(startIdx), ...fullQuestions.slice(0, startIdx)]
        : fullQuestions.slice(startIdx);
  } else if (sel.mode === "custom") {
    chosenQs = getCustomBaseSelectedQuestions(fullQuestions, sel);
    if (!chosenQs.length) {
      usedFallback = true;
      chosenQs = [...fullQuestions];
    } else if (sel.continue_after_custom) {
      chosenQs = appendRemainingQuestionsCircular(fullQuestions, chosenQs, sel.continue_from);
    }
  } else {
    chosenQs = [...fullQuestions];
  }

  const newEvents: DictationEvent[] = [];
  const firstQId = fullQuestions[0]?.question_id;
  const firstQStart = firstQId
    ? fullEvents.findIndex((ev) => ev.question_id === firstQId)
    : (fullQuestions[0]?.start_event_index ?? 0);
  const startsAtBeginning =
    chosenQs.length > 0 && chosenQs[0].question_id === fullQuestions[0]?.question_id;
  const shouldIncludePreamble =
    sel.include_preamble !== false &&
    (sel.mode === "all" || usedFallback || (sel.mode === "from" && startsAtBeginning));

  if (shouldIncludePreamble && firstQStart > 0) {
    for (let i = 0; i < firstQStart && i < fullEvents.length; i++) {
      if (!fullEvents[i].question_id) {
        newEvents.push({ ...fullEvents[i], index: newEvents.length });
      }
    }
  }

  // Group events by question_id in O(N) once
  const eventsByQId = new Map<string, DictationEvent[]>();
  for (const ev of fullEvents) {
    if (!ev.question_id) continue;
    const bucket = eventsByQId.get(ev.question_id);
    if (bucket) bucket.push(ev);
    else eventsByQId.set(ev.question_id, [ev]);
  }

  const activeQuestions: QuestionEntry[] = [];
  const activeBoundsById = new Map<string, QuestionEntry>();

  for (const q of chosenQs) {
    const qEvs = eventsByQId.get(q.question_id) || [];
    if (!qEvs.length) continue;
    const startIdx = newEvents.length;
    for (const ev of qEvs) {
      newEvents.push({ ...ev, index: newEvents.length });
    }
    const endIdx = newEvents.length - 1;
    const qEstSec = estimateEventsDurationSec(qEvs, builtSpeed);
    const updatedQ: QuestionEntry = {
      ...q,
      start_event_index: startIdx,
      end_event_index: endIdx,
      estimated_sec: qEstSec > 0 ? qEstSec : q.estimated_sec,
    };
    activeQuestions.push(updatedQ);
    activeBoundsById.set(q.question_id, updatedQ);
  }

  // Preserve gentle closing completion chime/cue events from the base timeline
  let lastQEnd = -1;
  for (let i = fullEvents.length - 1; i >= 0; i--) {
    if (fullEvents[i].question_id) {
      lastQEnd = i;
      break;
    }
  }
  if (lastQEnd >= 0) {
    for (let i = lastQEnd + 1; i < fullEvents.length; i++) {
      if (!fullEvents[i].question_id) {
        newEvents.push({ ...fullEvents[i], index: newEvents.length });
      }
    }
  }

  const updatedAllQuestions: QuestionEntry[] = fullQuestions.map((q) => {
    const active = activeBoundsById.get(q.question_id);
    if (active) return { ...active };
    const qEvs = eventsByQId.get(q.question_id) || [];
    const qEstSec = qEvs.length ? estimateEventsDurationSec(qEvs, builtSpeed) : q.estimated_sec;
    return { ...q, start_event_index: -1, end_event_index: -1, estimated_sec: qEstSec };
  });

  const chunkCount = newEvents.filter((ev) => ev.kind === "chunk").length;
  const estTotalSec = estimateEventsDurationSec(newEvents, builtSpeed);
  const estPauseSec =
    Math.round(
      newEvents.reduce(
        (acc, ev) =>
          ev.kind === "pause"
            ? acc + (ev.scalable_pause ? ev.base_pause_sec / Math.max(0.4, builtSpeed) : ev.base_pause_sec)
            : acc,
        0,
      ) * 10,
    ) / 10;

  return {
    ...fullTl,
    settings: nextSettings,
    events: newEvents,
    chunk_count: chunkCount || fullTl.chunk_count,
    estimated_writing_pause_sec: estPauseSec,
    estimated_total_sec: estTotalSec > 0 ? estTotalSec : fullTl.estimated_total_sec,
    all_questions: updatedAllQuestions,
    active_questions: activeQuestions,
    active_question_ids: activeQuestions.map((q) => q.question_id),
  };
}
