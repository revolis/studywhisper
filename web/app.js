/* StudyWhisper Frontend Controller — Studio, Lookahead Audio Engine, Question Navigator & Eyes-Free Player */

const state = {
  timeline: null,
  lastBuiltText: "",
  currentNoteId: null,
  currentIndex: 0,
  isPlaying: false,
  waitingForTap: false,
  eyesFreeHidden: false,
  advanceMode: "auto", // 'auto' | 'manual'
  voiceCatalog: {},
  providerStatus: {},
  samples: [],
  audioCache: new Map(), // event.id -> objectURL
  prefetchInFlight: new Set(),
  // Single persistent Audio element keeps mobile Safari/Chrome playback unlocked across async pauses
  audioEl: new Audio(),
  // Silent looped keep-alive audio bed keeps iPhone 17 Lock Screen, AirPods & Dynamic Island active during writing pauses
  keepAliveEl: new Audio(),
  keepAliveUrl: "",
  audioUnlocked: false,
  wakeLock: null,
  playToken: 0, // async generation guard against stale audio/timer callbacks during live jumps
  pauseTimerId: null,
  pauseCountdownInterval: null,
  pauseRemainingMs: 0,
  pauseTotalMs: 0,
  exportPollTimer: null,

  // Phase 5: Multi-Question Navigator, Custom Study Queue & Live Question Jump
  allQuestions: [], // QuestionEntry[] across entire pasted note
  activeQuestions: [], // QuestionEntry[] currently included in timeline in playback order
  questionSelection: {
    mode: "all", // 'all' | 'from' | 'custom'
    start_question: null,
    selected_questions: [], // question_id[] in exact chosen order
    expression: "",
    include_preamble: true,
  },
  completedQuestionIds: new Set(),
  currentQuestionId: "",
  lastScrolledPillQId: "",
  skipLaunchPromptForKey: null,
  launchModalCustomIds: [],
  lastAppliedCustomInput: "",
  detectDebounceTimer: null,
  customExprPreviewTimer: null,
  launchCustomPreviewTimer: null,

  // Phase 6: iPhone 17 PWA, SSE Remote Control & Apple Shortcuts Hub
  remoteEventSource: null,
  remoteConnected: false,
  remoteReconnectTimer: null,
  remoteReconnectDelayMs: 1500,
  remoteStateTimer: null,
  lastRemoteCmdId: "",
  networkConfig: {
    lan_url: "",
    public_base_url: "",
    effective_phone_url: "",
  },
  iosRecipes: [],
  iosLibraryItems: [],

  // Phase 7: Personal PIN Auth, Zero-Signal School Offline Packs & Adaptive Low-Data Mode
  authEnabled: false,
  authenticated: true,
  shortcutToken: "",
  appBooted: false,
  offlinePacks: [], // Pack metadata+timeline records from IndexedDB
  activeOfflinePack: null, // Matched pack for currently loaded rawText
  isPackingOffline: false,
  failoverNotified: false,
};

const PREFS_STORAGE_KEY = "studywhisper_prefs_v2";
const OFFLINE_DB_NAME = "studywhisper_offline_v1";
const OFFLINE_STORE_NAME = "packs";
const OFFLINE_AUDIO_CACHE = "studywhisper-offline-audio-v1";

const $ = (id) => document.getElementById(id);

const NEPALI_TO_ASCII_DIGITS = {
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

const CIRCLED_NUMS = [
  "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩",
  "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳",
];

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2800);
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${r}s` : `${r}s`;
}

function formatBytes(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function normalizeDigits(str) {
  return String(str ?? "").replace(/[०-९]/g, (d) => NEPALI_TO_ASCII_DIGITS[d] || d);
}

function orderBadge(indexZeroBased) {
  return CIRCLED_NUMS[indexZeroBased] || `#${indexZeroBased + 1}`;
}

function formatQTag(q) {
  if (!q) return "";
  const num = q.canonical_number || normalizeDigits(q.number_label || "");
  return num ? `Q${num}` : q.question_id || "Q";
}

function formatQOptionLabel(q) {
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

function formatQTooltip(q, extra = "") {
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

function getNoteSignature(text) {
  const t = (text || "").trim();
  return `${t.length}:${t.slice(0, 120)}:${t.slice(-120)}`;
}

function findQuestionByQuery(query, list = state.allQuestions) {
  if (!query || !list || !list.length) return null;
  if (typeof query === "object" && query.question_id) {
    return list.find((q) => q.question_id === query.question_id) || query;
  }

  const raw = String(query).trim();
  if (!raw) return null;

  // 1. Direct question_id match
  const byId = list.find((q) => q.question_id.toLowerCase() === raw.toLowerCase());
  if (byId) return byId;

  // 2. Strip English/Nepali prefixes and normalize Devanagari digits
  const norm = normalizeDigits(raw).trim();
  const stripped = norm
    .replace(/^(?:question|q\.?\s*no\.?|q|प्रश्न|प्र\.?\s*नं\.?|प्र\.?|#)\s*[:.\-#]?\s*/i, "")
    .replace(/[:.)]+$/, "")
    .trim();

  const numericTarget = /^\d+$/.test(stripped) ? String(parseInt(stripped, 10)) : stripped.toLowerCase();

  for (const q of list) {
    const canon = normalizeDigits(q.canonical_number || "").trim();
    const numLbl = normalizeDigits(q.number_label || "").trim();
    const canonNorm = /^\d+$/.test(canon) ? String(parseInt(canon, 10)) : canon.toLowerCase();
    const lblNorm = /^\d+$/.test(numLbl) ? String(parseInt(numLbl, 10)) : numLbl.toLowerCase();
    if (
      (numericTarget && (canonNorm === numericTarget || lblNorm === numericTarget)) ||
      q.number_label === raw
    ) {
      return q;
    }
  }

  // 3. Title substring fallback for non-numeric searches
  if (stripped.length >= 2 && !/^\d+$/.test(stripped)) {
    const low = stripped.toLowerCase();
    const byTitle = list.find((q) => (q.title_preview || "").toLowerCase().includes(low));
    if (byTitle) return byTitle;
  }

  return null;
}

function resetQuestionSelection(clearCompleted = true) {
  state.questionSelection = {
    mode: "all",
    start_question: null,
    selected_questions: [],
    expression: "",
    include_preamble: true,
  };
  if (clearCompleted) {
    state.completedQuestionIds.clear();
    state.currentQuestionId = "";
    state.lastScrolledPillQId = "";
  }
  if ($("qCustomExprInput")) $("qCustomExprInput").value = "";
  if ($("qCustomFeedback")) $("qCustomFeedback").innerHTML = "";
  if ($("qFromSearch")) $("qFromSearch").value = "";
  state.lastAppliedCustomInput = "";
}

function getNormalizedQuestionSelection() {
  const sel = state.questionSelection;
  let mode = sel.mode || "all";
  const hasCustom =
    (Array.isArray(sel.selected_questions) && sel.selected_questions.length > 0) ||
    Boolean((sel.expression || "").trim());
  if (mode === "custom" && !hasCustom) {
    mode = "all";
  }
  return {
    mode,
    start_question: mode === "from" ? (sel.start_question || null) : null,
    selected_questions: mode === "custom" ? [...sel.selected_questions] : [],
    expression: mode === "custom" ? (sel.expression || "") : "",
    include_preamble: sel.include_preamble !== false,
  };
}

// ── Settings Serialization ───────────────────────────────────────────────────

function resolveEffectiveAudioQuality(overrideMode = null) {
  const mode = overrideMode || $("audioQualityMode")?.value || "auto";
  if (mode === "low_data") return "low_data";
  if (mode === "standard") return "standard";
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn) {
    if (conn.saveData) return "low_data";
    const eff = String(conn.effectiveType || "").toLowerCase();
    if (eff === "slow-2g" || eff === "2g" || eff === "3g") return "low_data";
    if (typeof conn.downlink === "number" && conn.downlink > 0 && conn.downlink < 2.0) return "low_data";
  }
  return "standard";
}

function updateEffectiveQualityBadge() {
  const badge = $("effectiveQualityBadge");
  if (!badge) return;
  const eff = resolveEffectiveAudioQuality();
  badge.textContent = eff === "low_data" ? "48 kbps · Low-Data" : "96 kbps · Standard";
  badge.style.color = eff === "low_data" ? "var(--amber)" : "var(--teal)";
}

function getChunkRepeatCount() {
  const el = $("chunkRepeatCount");
  const val = parseInt(el ? el.value : "3", 10);
  if (Number.isNaN(val)) return 3;
  return Math.max(1, Math.min(10, val));
}

function syncRepeatCountUI(count) {
  const clamped = Math.max(1, Math.min(10, parseInt(count, 10) || 3));
  if ($("chunkRepeatCount")) $("chunkRepeatCount").value = String(clamped);
  if ($("liveChunkRepeatCount")) $("liveChunkRepeatCount").value = String(clamped);
  if ($("repeatCountBadge")) {
    $("repeatCountBadge").textContent =
      clamped === 1 ? "1× (No repeat)" : clamped === 3 ? "3× Default" : `${clamped}× per chunk`;
  }
}

function getSettingsFromUI() {
  const repeatCount = getChunkRepeatCount();
  return {
    study_mode: $("studyMode").value,
    chunk_repeat_count: repeatCount,
    soft_auto_repeat: repeatCount > 1,
    punctuation_mode: $("punctuationMode").value,
    writing_speed_multiplier: parseFloat($("writingSpeed").value),
    chunk_size_en: parseInt($("chunkSizeEn").value, 10),
    chunk_size_ne: parseInt($("chunkSizeNe").value, 10),
    chimes_enabled: $("chimesEnabled").checked,
    gentle_eq_enabled: $("gentleEqEnabled").checked,
    cue_style: $("cueStyle").value,
    provider: $("providerSelect").value,
    nepali_fallback_provider: $("nepaliFallbackSelect").value,
    voice_en: $("voiceEnSelect").value,
    voice_ne: $("voiceNeSelect").value,
    dictation_rate: 0.90,
    understand_rate: 0.96,
    cue_rate: 1.14,
    audio_quality: resolveEffectiveAudioQuality(),
    auto_failover: $("autoFailover") ? $("autoFailover").checked : true,
    parse: {
      strip_citations: $("stripCitations").checked,
      marks_mode: $("marksMode").value,
      inline_english_in_nepali: "dictate",
      language_override: "auto",
    },
    question_selection: getNormalizedQuestionSelection(),
  };
}

function speedLabel(val) {
  if (val <= 0.7) return `${val.toFixed(1)}x (Extra Time)`;
  if (val <= 0.9) return `${val.toFixed(1)}x (Unhurried)`;
  if (val <= 1.1) return `${val.toFixed(1)}x (Comfortable)`;
  if (val <= 1.4) return `${val.toFixed(1)}x (Brisk)`;
  return `${val.toFixed(1)}x (Fast)`;
}

function refreshVoiceDropdowns() {
  const provider = $("providerSelect").value;
  const fallback = $("nepaliFallbackSelect").value;
  const isAws = provider === "aws";
  $("awsFallbackField").style.display = isAws ? "flex" : "none";

  const enVoices = state.voiceCatalog[provider]?.en || [];
  const neProvider = isAws ? fallback : provider;
  const neVoices = state.voiceCatalog[neProvider]?.ne || [];

  const prevEn = $("voiceEnSelect").value;
  const prevNe = $("voiceNeSelect").value;

  $("voiceEnSelect").innerHTML = enVoices
    .map((v) => `<option value="${v.id}">${v.label}</option>`)
    .join("");
  $("voiceNeSelect").innerHTML = neVoices
    .map((v) => `<option value="${v.id}">${v.label}</option>`)
    .join("");

  if (enVoices.some((v) => v.id === prevEn)) $("voiceEnSelect").value = prevEn;
  if (neVoices.some((v) => v.id === prevNe)) $("voiceNeSelect").value = prevNe;

  const pInfo = state.providerStatus[provider];
  if (pInfo) {
    $("activeProviderBadge").textContent = pInfo.configured
      ? pInfo.name
      : `${pInfo.name} · Add Key`;
  }
}

function invalidateAudioCache() {
  for (const url of state.audioCache.values()) {
    URL.revokeObjectURL(url);
  }
  state.audioCache.clear();
  state.prefetchInFlight.clear();
}

// ── Navigation ───────────────────────────────────────────────────────────────

function switchTab(tabName) {
  const validTabs = ["prepare", "study", "export", "ios"];
  const target = validTabs.includes(tabName) ? tabName : "prepare";
  document.querySelectorAll(".nav-tab, .mobile-nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === target);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${target}`);
  });
  if (target === "export") {
    loadExportsList();
    renderExportScopeBanner();
    refreshActiveOfflinePackUI();
    refreshQrImages();
    if (!$("exportTitle").value && $("noteTitle").value) {
      $("exportTitle").value = $("noteTitle").value;
    }
  } else if (target === "study") {
    renderPlayerQuestionBar();
  } else if (target === "ios") {
    loadIosHubData();
  }
}

// ── Question Detection API & Queue Selection UI (Tab 1) ──────────────────────

async function detectQuestionsFromServer(expression = "") {
  const text = $("rawText").value.trim();
  if (!text) {
    return {
      total_questions: 0,
      questions: [],
      matched_question_ids: [],
      matched_labels: [],
      invalid_tokens: [],
    };
  }
  // When offline, evaluate custom queue expressions locally against loaded questions with 0 network calls
  if (!navigator.onLine && state.allQuestions.length) {
    return evaluateExpressionLocally(expression, state.allQuestions);
  }
  try {
    const res = await fetch("/api/questions/detect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        parse: getSettingsFromUI().parse,
        expression,
      }),
    });
    if (res.status === 401) {
      handleUnauthorizedResponse();
      throw new Error("Authentication required");
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to detect questions");
    }
    return await res.json();
  } catch (err) {
    if (state.allQuestions.length) {
      return evaluateExpressionLocally(expression, state.allQuestions);
    }
    throw err;
  }
}

function getPreviewSelectedQuestions() {
  const all = state.allQuestions;
  if (!all.length) return [];
  const sel = state.questionSelection;

  if (sel.mode === "from") {
    const anchor = findQuestionByQuery(sel.start_question, all) || all[0];
    const startIdx = Math.max(0, all.findIndex((q) => q.question_id === anchor.question_id));
    return all.slice(startIdx);
  }

  if (sel.mode === "custom") {
    const byId = new Map(all.map((q) => [q.question_id, q]));
    const picked = [];
    for (const qid of sel.selected_questions) {
      const entry = byId.get(qid) || findQuestionByQuery(qid, all);
      if (entry && !picked.some((p) => p.question_id === entry.question_id)) {
        picked.push(entry);
      }
    }
    return picked;
  }

  return all;
}

function formatQueueChain(questions, maxVisible = 8, sep = " → ") {
  if (!questions.length) return "";
  if (questions.length <= maxVisible) {
    return questions.map(formatQTag).join(sep);
  }
  const head = questions.slice(0, maxVisible - 2).map(formatQTag).join(sep);
  const tail = formatQTag(questions[questions.length - 1]);
  return `${head}${sep}…${sep}${tail}`;
}

function renderQuestionNavigator() {
  const card = $("questionNavCard");
  const all = state.allQuestions;

  if (all.length < 2) {
    card.style.display = "none";
    renderExportScopeBanner();
    renderPlayerQuestionBar();
    return;
  }

  card.style.display = "block";
  $("qNavCountBadge").textContent = `${all.length} questions detected`;

  const sel = state.questionSelection;
  if (sel.mode === "from" && !findQuestionByQuery(sel.start_question, all)) {
    sel.start_question = all[0].canonical_number;
  }

  // Toggle active mode tab & panel
  document.querySelectorAll(".q-mode-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.qmode === sel.mode);
  });
  $("qPanelAll").classList.toggle("active", sel.mode === "all");
  $("qPanelFrom").classList.toggle("active", sel.mode === "from");
  $("qPanelCustom").classList.toggle("active", sel.mode === "custom");

  // 1. All Questions Panel chips (clicking any chip switches to Start From Q#)
  const firstTag = formatQTag(all[0]);
  const lastTag = formatQTag(all[all.length - 1]);
  $("qAllHint").textContent = `All ${all.length} questions (${firstTag} → ${lastTag}) will play in order. Click any question chip to start from that Q# instead.`;
  $("qAllChips").innerHTML = all
    .map((q) => {
      const neBadge = q.language === "ne" ? `<span class="q-chip-lang">ने</span>` : "";
      return `<button type="button" class="q-chip in-range" data-all-qid="${escapeHtml(q.question_id)}" title="${escapeHtml(formatQTooltip(q, "(Click to start from here)"))}">${escapeHtml(formatQTag(q))}${neBadge}</button>`;
    })
    .join("");
  $("qAllChips").querySelectorAll("[data-all-qid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = all.find((x) => x.question_id === btn.dataset.allQid);
      if (!q) return;
      state.questionSelection.mode = "from";
      state.questionSelection.start_question = q.canonical_number;
      state.questionSelection.expression = "";
      renderQuestionNavigator();
      buildTimeline(true);
      showToast(`Starting from ${formatQTag(q)} → ${lastTag}`);
    });
  });

  // 2. Start From Q# Panel
  renderFromQuestionControls();

  // 3. Custom Queue Panel chips
  const orderIndexMap = new Map();
  sel.selected_questions.forEach((qid, idx) => orderIndexMap.set(qid, idx));

  $("qCustomChips").innerHTML = all
    .map((q) => {
      const orderPos = orderIndexMap.has(q.question_id) ? orderIndexMap.get(q.question_id) : -1;
      const isSelected = orderPos >= 0;
      const badgeHtml = isSelected ? `<span class="q-chip-order">${orderBadge(orderPos)}</span>` : "";
      const neBadge = q.language === "ne" ? `<span class="q-chip-lang">ने</span>` : "";
      return `<button type="button" class="q-chip ${isSelected ? "selected" : ""}" data-custom-qid="${escapeHtml(q.question_id)}" title="${escapeHtml(formatQTooltip(q))}">${badgeHtml}${escapeHtml(formatQTag(q))}${neBadge}</button>`;
    })
    .join("");

  $("qCustomChips").querySelectorAll("[data-custom-qid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = btn.dataset.customQid;
      toggleCustomQuestionChip(qid);
    });
  });

  // 4. Active Queue Summary Strip
  renderQueueSummaryStrip();
  renderExportScopeBanner();
  renderPlayerQuestionBar();
}

function renderFromQuestionControls() {
  const all = state.allQuestions;
  if (!all.length) return;

  const filterRaw = ($("qFromSearch").value || "").trim();
  const filterNorm = normalizeDigits(filterRaw).toLowerCase();
  const anchor = findQuestionByQuery(state.questionSelection.start_question, all) || all[0];
  const anchorIdx = Math.max(0, all.findIndex((q) => q.question_id === anchor.question_id));

  const filtered = filterRaw
    ? all.filter((q) => {
        const tag = formatQTag(q).toLowerCase();
        const canon = normalizeDigits(q.canonical_number || "").toLowerCase();
        const title = (q.title_preview || "").toLowerCase();
        const numLbl = (q.number_label || "").toLowerCase();
        return (
          tag.includes(filterNorm) ||
          canon === filterNorm ||
          canon.includes(filterNorm) ||
          numLbl.includes(filterRaw.toLowerCase()) ||
          title.includes(filterNorm)
        );
      })
    : all;

  const selectOptions = filtered.length ? filtered : all;
  $("qFromSelect").innerHTML = selectOptions
    .map((q) => {
      const isSelected = q.question_id === anchor.question_id ? "selected" : "";
      return `<option value="${escapeHtml(q.canonical_number)}" ${isSelected}>${escapeHtml(formatQOptionLabel(q))}</option>`;
    })
    .join("");

  if (selectOptions.some((q) => q.question_id === anchor.question_id)) {
    $("qFromSelect").value = anchor.canonical_number;
  }

  $("qFromChips").innerHTML = selectOptions
    .map((q) => {
      const idx = all.findIndex((x) => x.question_id === q.question_id);
      let cls = "dimmed";
      if (idx === anchorIdx) cls = "start-anchor";
      else if (idx > anchorIdx) cls = "in-range";
      const neBadge = q.language === "ne" ? `<span class="q-chip-lang">ने</span>` : "";
      return `<button type="button" class="q-chip ${cls}" data-from-canon="${escapeHtml(q.canonical_number)}" title="${escapeHtml(formatQTooltip(q, `(Start from ${formatQTag(q)} → end)`))}">${escapeHtml(formatQTag(q))}${neBadge}</button>`;
    })
    .join("");

  $("qFromChips").querySelectorAll("[data-from-canon]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const canon = btn.dataset.fromCanon;
      state.questionSelection.mode = "from";
      state.questionSelection.start_question = canon;
      state.questionSelection.expression = "";
      renderQuestionNavigator();
      buildTimeline(true);
    });
  });
}

function toggleCustomQuestionChip(qid) {
  state.questionSelection.mode = "custom";
  const list = [...state.questionSelection.selected_questions];
  const idx = list.indexOf(qid);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(qid);
  }
  state.questionSelection.selected_questions = list;
  // Clear raw expression so backend honors exact chip-click question_id order
  state.questionSelection.expression = "";

  const picked = getPreviewSelectedQuestions();
  const formatted = picked.map((q) => q.canonical_number).join(", ");
  $("qCustomExprInput").value = formatted;
  state.lastAppliedCustomInput = formatted;

  if (picked.length) {
    $("qCustomFeedback").innerHTML = `<span class="q-feedback-ok">✓ Order: ${escapeHtml(formatQueueChain(picked, 10))} (${picked.length} ${picked.length === 1 ? "question" : "questions"})</span>`;
    renderQuestionNavigator();
    buildTimeline(true);
  } else {
    $("qCustomFeedback").innerHTML = `<span style="color:var(--text-dim);">Cleared — click chips or type e.g. 5, 7, 13 and click Apply.</span>`;
    renderQuestionNavigator();
  }
}

async function previewCustomExpression(expr, feedbackEl) {
  const trimmed = (expr || "").trim();
  if (!trimmed) {
    feedbackEl.innerHTML = "";
    return null;
  }
  try {
    const data = await detectQuestionsFromServer(trimmed);
    const parts = [];
    if (data.matched_labels && data.matched_labels.length) {
      parts.push(
        `<span class="q-feedback-ok">✓ Matched: ${escapeHtml(data.matched_labels.join(" → "))} (${data.matched_labels.length})</span>`
      );
    } else {
      parts.push(`<span class="q-feedback-warn">No matching questions found for "${escapeHtml(trimmed)}"</span>`);
    }
    if (data.invalid_tokens && data.invalid_tokens.length) {
      parts.push(
        `<span class="q-feedback-warn">⚠ Unmatched: ${escapeHtml(data.invalid_tokens.join(", "))}</span>`
      );
    }
    feedbackEl.innerHTML = parts.join("");
    return data;
  } catch (err) {
    feedbackEl.innerHTML = `<span class="q-feedback-warn">${escapeHtml(err.message)}</span>`;
    return null;
  }
}

async function applyCustomExpressionFromInput(silentToast = false) {
  const expr = ($("qCustomExprInput").value || "").trim();
  if (!expr) {
    state.questionSelection.mode = "custom";
    state.questionSelection.selected_questions = [];
    state.questionSelection.expression = "";
    $("qCustomFeedback").innerHTML = `<span class="q-feedback-warn">Type numbers like 5, 7, 13 or 3-6, 13, or click chips below.</span>`;
    renderQuestionNavigator();
    return false;
  }

  const data = await previewCustomExpression(expr, $("qCustomFeedback"));
  if (!data || !data.matched_question_ids || !data.matched_question_ids.length) {
    if (!silentToast) showToast(`No matching questions found for "${expr}"`);
    return false;
  }

  if (data.questions && data.questions.length) {
    state.allQuestions = data.questions;
  }
  state.questionSelection.mode = "custom";
  state.questionSelection.selected_questions = [...data.matched_question_ids];
  state.questionSelection.expression = expr;
  state.lastAppliedCustomInput = expr;

  renderQuestionNavigator();
  await buildTimeline(true);
  if (!silentToast) {
    showToast(`Queue applied: ${data.matched_labels.join(" → ")}`);
  }
  return true;
}

function renderQueueSummaryStrip() {
  const all = state.allQuestions;
  if (!all.length) return;

  const sel = state.questionSelection;
  const active =
    state.timeline && state.activeQuestions.length
      ? state.activeQuestions
      : getPreviewSelectedQuestions();
  const estSec =
    state.timeline && state.timeline.estimated_total_sec
      ? state.timeline.estimated_total_sec
      : active.reduce((acc, q) => acc + (q.estimated_sec || 0), 0);
  const durPart = estSec > 0 ? ` · ~${formatDuration(estSec)}` : "";

  if (sel.mode === "all") {
    const first = formatQTag(all[0]);
    const last = formatQTag(all[all.length - 1]);
    $("qSummaryBadge").textContent = "All Questions";
    $("qSummaryBadge").className = "badge badge-teal";
    $("qSummaryText").textContent = `Queue: ${first} → ${last} (All ${all.length} questions${durPart})`;
  } else if (sel.mode === "from") {
    const list = active.length ? active : getPreviewSelectedQuestions();
    const first = list.length ? formatQTag(list[0]) : formatQTag(all[0]);
    const last = list.length ? formatQTag(list[list.length - 1]) : formatQTag(all[all.length - 1]);
    $("qSummaryBadge").textContent = `From ${first}`;
    $("qSummaryBadge").className = "badge badge-amber";
    $("qSummaryText").textContent = `Queue: Start from ${first} → ${last} (${list.length} of ${all.length} questions${durPart})`;
  } else {
    const list = getPreviewSelectedQuestions();
    $("qSummaryBadge").textContent = "Custom Queue";
    if (!list.length) {
      $("qSummaryBadge").className = "badge";
      $("qSummaryText").textContent = "No questions selected yet — click chips above or type e.g. 5, 7, 13 and Apply.";
    } else {
      $("qSummaryBadge").className = "badge badge-indigo";
      const chain = formatQueueChain(list, 10);
      $("qSummaryText").textContent = `Queue: ${chain} (${list.length} ${list.length === 1 ? "question" : "questions"}${durPart})`;
    }
  }
}

function renderExportScopeBanner() {
  const banner = $("exportScopeBanner");
  if (!banner) return;

  const all = state.allQuestions;
  const btnEdit = $("btnEditExportScope");
  const modeBadge = $("exportScopeModeBadge");
  const textEl = $("exportScopeText");

  const estSec = state.timeline ? state.timeline.estimated_total_sec : 0;
  const durStr = estSec > 0 ? ` · ~${formatDuration(estSec)}` : "";

  if (all.length < 2) {
    btnEdit.style.display = "none";
    modeBadge.textContent = "Full Note";
    modeBadge.className = "badge badge-teal";
    textEl.textContent = `Exporting: Full Note${durStr ? ` (${durStr.slice(3)})` : ""}`;
    return;
  }

  btnEdit.style.display = "inline-flex";
  const sel = state.questionSelection;
  const active =
    state.timeline && state.activeQuestions.length
      ? state.activeQuestions
      : getPreviewSelectedQuestions();

  if (sel.mode === "all") {
    const first = formatQTag(all[0]);
    const last = formatQTag(all[all.length - 1]);
    modeBadge.textContent = "All Questions";
    modeBadge.className = "badge badge-teal";
    textEl.textContent = `Exporting: All ${all.length} Questions (${first} → ${last}${durStr})`;
  } else if (sel.mode === "from") {
    const first = active.length ? formatQTag(active[0]) : formatQTag(all[0]);
    const last = active.length ? formatQTag(active[active.length - 1]) : formatQTag(all[all.length - 1]);
    modeBadge.textContent = `From ${first}`;
    modeBadge.className = "badge badge-amber";
    textEl.textContent = `Exporting: Start from ${first} → ${last} (${active.length} of ${all.length} questions${durStr})`;
  } else {
    const list = getPreviewSelectedQuestions();
    if (!list.length) {
      modeBadge.textContent = "All Questions";
      modeBadge.className = "badge badge-teal";
      textEl.textContent = `Exporting: All ${all.length} Questions (no custom subset chosen yet)`;
    } else {
      modeBadge.textContent = "Custom Queue";
      modeBadge.className = "badge badge-indigo";
      const activeIds = state.activeQuestions.map((q) => q.question_id).join(",");
      const previewIds = list.map((q) => q.question_id).join(",");
      const customSec =
        activeIds === previewIds && estSec > 0
          ? estSec
          : list.reduce((acc, q) => acc + (q.estimated_sec || 0), 0);
      const customDurStr = customSec > 0 ? ` · ~${formatDuration(customSec)}` : "";
      const labelList = formatQueueChain(list, 8, ", ");
      textEl.textContent = `Exporting: Custom Queue ${labelList} (${list.length} of ${all.length} questions${customDurStr})`;
    }
  }
}

// ── Timeline Building & Script Preview ───────────────────────────────────────

function applyBuiltTimelineToState(tl, text, textChanged, opts = {}, silent = false, offlineLocal = false) {
  state.timeline = tl;
  state.lastBuiltText = text;
  state.currentIndex = 0;
  state.allQuestions = tl.all_questions || [];
  state.activeQuestions = tl.active_questions || [];

  if (textChanged && !opts.keepCompleted) {
    state.completedQuestionIds.clear();
    state.currentQuestionId = "";
    state.lastScrolledPillQId = "";
  }

  if (state.activeQuestions.length) {
    state.currentQuestionId = state.activeQuestions[0].question_id;
  }

  refreshActiveOfflinePackUI();
  renderParseStats(tl);
  renderQuestionNavigator();
  renderTimelineList(tl);
  updatePlayerVisuals();
  renderPlayerQuestionBar();
  renderExportScopeBanner();

  if (!silent) {
    const qMsg =
      state.allQuestions.length >= 2
        ? ` · ${state.activeQuestions.length}/${state.allQuestions.length} Qs`
        : "";
    const offlineTag = offlineLocal ? " · 🎒 Offline Pack" : "";
    showToast(`Script ready: ${tl.chunk_count} chunks (~${formatDuration(tl.estimated_total_sec)})${qMsg}${offlineTag}`);
  }
  return tl;
}

async function buildTimeline(silent = false, opts = {}) {
  const text = $("rawText").value.trim();
  if (!text) {
    if (!silent) showToast("Paste your Q&A notes first.");
    return null;
  }

  const textChanged = text !== state.lastBuiltText;
  stopPlayback();
  invalidateAudioCache();

  const matchingPack = findMatchingOfflinePackForText(text);

  // Zero-signal offline mode: slice full packed timeline locally with ZERO network calls
  if (!navigator.onLine) {
    if (matchingPack?.timeline) {
      const localTl = buildTimelineLocallyFromPack(matchingPack, getNormalizedQuestionSelection());
      return applyBuiltTimelineToState(localTl, text, textChanged, opts, silent, true);
    }
    if (!silent) showToast("You are offline. Open a 🎒 School Pack from Library to study without signal.");
    return null;
  }

  try {
    const res = await fetch("/api/timeline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, settings: getSettingsFromUI() }),
    });
    if (res.status === 401) {
      handleUnauthorizedResponse();
      return null;
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to parse notes");
    }
    const tl = await res.json();
    return applyBuiltTimelineToState(tl, text, textChanged, opts, silent, false);
  } catch (err) {
    // Graceful network-drop fallback to local School Pack if available
    if (matchingPack?.timeline) {
      const localTl = buildTimelineLocallyFromPack(matchingPack, getNormalizedQuestionSelection());
      return applyBuiltTimelineToState(localTl, text, textChanged, opts, silent, true);
    }
    showToast(err.message);
    return null;
  }
}

function renderParseStats(tl) {
  const langName = tl.document.primary_language === "ne" ? "नेपाली (Nepali)" : "English";
  const badges = [
    `<span class="badge badge-teal">${langName}</span>`,
    `<span class="badge badge-amber">${tl.chunk_count} chunks</span>`,
    `<span class="badge">${tl.sentence_count} sentences</span>`,
    `<span class="badge badge-indigo">~${formatDuration(tl.estimated_total_sec)}</span>`,
  ];
  const allQs = tl.all_questions || [];
  const activeQs = tl.active_questions || [];
  if (allQs.length >= 2) {
    const qText =
      activeQs.length === allQs.length
        ? `🧭 ${allQs.length} Questions`
        : `🧭 ${activeQs.length} of ${allQs.length} Qs`;
    badges.push(`<span class="badge badge-amber">${qText}</span>`);
  }
  if (tl.document.citations_removed > 0) {
    badges.push(`<span class="badge">🧹 ${tl.document.citations_removed} citations cleaned</span>`);
  }
  $("parseStats").innerHTML = badges.join("");
  $("timelineSummaryBadge").textContent = `${tl.events.length} steps`;
  $("exportEstBadge").textContent = `~${formatDuration(tl.estimated_total_sec)} audio`;
}

function renderTimelineList(tl) {
  const mult = parseFloat($("writingSpeed").value);
  const qById = new Map();
  (tl.all_questions || []).forEach((q) => qById.set(q.question_id, q));
  (tl.active_questions || []).forEach((q) => qById.set(q.question_id, q));

  const showDividers = (tl.all_questions || []).length >= 2;
  let lastQId = "";
  const parts = [];

  tl.events.forEach((ev, i) => {
    if (showDividers && ev.question_id && ev.question_id !== lastQId) {
      lastQId = ev.question_id;
      const qEntry = qById.get(ev.question_id);
      const qBadge = ev.question_label || formatQTag(qEntry);
      const qTitle = qEntry?.title_preview || "";
      const qDur = qEntry?.estimated_sec ? `~${formatDuration(qEntry.estimated_sec)}` : "";
      parts.push(`
        <div class="tl-q-divider" data-qstart-idx="${i}" title="Click to start dictating from ${escapeHtml(qBadge)}">
          <span>${escapeHtml(qBadge)}</span>
          <span class="tl-q-divider-title">${escapeHtml(qTitle)}</span>
          <span style="font-size:0.7rem;color:var(--text-muted);flex-shrink:0;">${escapeHtml(qDur)}</span>
        </div>`);
    }

    let label = ev.kind.replace("_", " ");
    let body = ev.display_text || ev.text || "";
    let meta = ev.language.toUpperCase();
    if (ev.kind === "pause") {
      const eff = ev.scalable_pause ? ev.base_pause_sec / mult : ev.base_pause_sec;
      label = "pause";
      body = `Write pause · ${eff.toFixed(1)}s`;
      meta = ev.scalable_pause ? "dynamic" : "fixed";
    } else if (ev.kind === "chunk_repeat") {
      const mRep = /Repeat\s+(\d+\/\d+)/i.exec(ev.context_label || "");
      label = mRep ? `rep ${mRep[1]}` : "repeat";
    } else if (ev.kind === "punctuation") {
      label = "punct";
    }

    parts.push(`
      <div class="tl-item ${i === state.currentIndex ? "active" : ""}" data-idx="${i}">
        <span class="tl-tag kind-${ev.kind}">${label}</span>
        <span class="tl-text">${escapeHtml(body)}</span>
        <span class="tl-meta">${meta}</span>
      </div>`);
  });

  $("timelineList").innerHTML = parts.join("");

  $("timelineList").querySelectorAll(".tl-item").forEach((el) => {
    el.addEventListener("click", () => {
      unlockMobileAudio();
      const idx = parseInt(el.dataset.idx, 10);
      jumpToIndex(idx, true);
      switchTab("study");
    });
  });

  $("timelineList").querySelectorAll(".tl-q-divider").forEach((el) => {
    el.addEventListener("click", () => {
      unlockMobileAudio();
      const idx = parseInt(el.dataset.qstartIdx, 10);
      jumpToIndex(idx, true);
      switchTab("study");
    });
  });
}

// ── "Where Would You Like to Start?" Launch Prompt Modal ─────────────────────

function openLaunchPromptModal() {
  const all = state.allQuestions;
  if (all.length < 2) return;

  const firstTag = formatQTag(all[0]);
  const lastTag = formatQTag(all[all.length - 1]);
  $("launchPromptSubtitle").textContent = `Detected ${all.length} questions (${firstTag}–${lastTag}). Choose where to begin your dictation session:`;

  // Option A summary
  const sel = state.questionSelection;
  const activePreview = getPreviewSelectedQuestions();
  if (sel.mode === "all") {
    $("launchOptADesc").textContent = `All Questions (${firstTag} → ${lastTag} · ${all.length} questions)`;
    $("btnLaunchOptionA").textContent = `▶ Start All (${firstTag}→${lastTag})`;
    $("btnLaunchStartAllOverride").style.display = "none";
  } else if (sel.mode === "from") {
    const startQ = activePreview[0] || all[0];
    $("launchOptADesc").textContent = `Current Selection: Start from ${formatQTag(startQ)} → ${lastTag} (${activePreview.length} questions)`;
    $("btnLaunchOptionA").textContent = `▶ Start from ${formatQTag(startQ)}`;
    $("btnLaunchStartAllOverride").textContent = `All ${firstTag}→${lastTag}`;
    $("btnLaunchStartAllOverride").style.display = "inline-flex";
  } else {
    const chain = activePreview.length ? formatQueueChain(activePreview, 8) : `${firstTag} → ${lastTag}`;
    $("launchOptADesc").textContent = activePreview.length
      ? `Current Custom Queue: ${chain} (${activePreview.length} ${activePreview.length === 1 ? "question" : "questions"})`
      : `All Questions (${firstTag} → ${lastTag} · ${all.length} questions)`;
    $("btnLaunchOptionA").textContent = activePreview.length ? "▶ Start Custom Queue" : "▶ Start All";
    $("btnLaunchStartAllOverride").textContent = `All ${firstTag}→${lastTag}`;
    $("btnLaunchStartAllOverride").style.display = activePreview.length ? "inline-flex" : "none";
  }

  // Option B: Start from specific Q#
  const defaultFrom =
    sel.mode === "from" && findQuestionByQuery(sel.start_question, all)
      ? findQuestionByQuery(sel.start_question, all)
      : all[0];
  $("launchFromSelect").innerHTML = all
    .map(
      (q) =>
        `<option value="${escapeHtml(q.canonical_number)}" ${q.question_id === defaultFrom.question_id ? "selected" : ""}>${escapeHtml(formatQOptionLabel(q))}</option>`
    )
    .join("");
  $("launchFromInput").value = "";

  // Option C: Custom Questions in order
  state.launchModalCustomIds =
    sel.mode === "custom" && sel.selected_questions.length
      ? [...sel.selected_questions]
      : [];
  $("launchCustomInput").value =
    sel.mode === "custom"
      ? sel.expression ||
        state.launchModalCustomIds
          .map((id) => all.find((q) => q.question_id === id)?.canonical_number || "")
          .filter(Boolean)
          .join(", ")
      : "";
  $("launchCustomFeedback").innerHTML = "";
  renderLaunchCustomChips();

  $("launchDontAskAgain").checked = false;
  $("launchPromptModal").classList.add("open");
}

function renderLaunchCustomChips() {
  const all = state.allQuestions;
  const orderMap = new Map();
  state.launchModalCustomIds.forEach((qid, idx) => orderMap.set(qid, idx));

  $("launchCustomChips").innerHTML = all
    .map((q) => {
      const pos = orderMap.has(q.question_id) ? orderMap.get(q.question_id) : -1;
      const isSelected = pos >= 0;
      const badgeHtml = isSelected ? `<span class="q-chip-order">${orderBadge(pos)}</span>` : "";
      return `<button type="button" class="q-chip ${isSelected ? "selected" : ""}" data-lcustom-qid="${escapeHtml(q.question_id)}" title="${escapeHtml(formatQTooltip(q))}">${badgeHtml}${escapeHtml(formatQTag(q))}</button>`;
    })
    .join("");

  $("launchCustomChips").querySelectorAll("[data-lcustom-qid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = btn.dataset.lcustomQid;
      const idx = state.launchModalCustomIds.indexOf(qid);
      if (idx >= 0) state.launchModalCustomIds.splice(idx, 1);
      else state.launchModalCustomIds.push(qid);

      const picked = state.launchModalCustomIds
        .map((id) => all.find((q) => q.question_id === id))
        .filter(Boolean);
      $("launchCustomInput").value = picked.map((q) => q.canonical_number).join(", ");
      $("launchCustomFeedback").innerHTML = picked.length
        ? `<span class="q-feedback-ok">✓ Order: ${escapeHtml(formatQueueChain(picked, 10))} (${picked.length})</span>`
        : "";
      renderLaunchCustomChips();
    });
  });
}

function maybeRememberLaunchChoice() {
  if ($("launchDontAskAgain").checked) {
    state.skipLaunchPromptForKey = getNoteSignature($("rawText").value.trim());
  }
}

// ── Live Question Bar & Instant Jump Modal (Tab 2 + Blind Overlay) ───────────

function getCurrentQuestionInfo() {
  const events = state.timeline?.events || [];
  const ev = events[Math.min(state.currentIndex, Math.max(0, events.length - 1))];
  const qId = ev?.question_id || state.currentQuestionId || state.activeQuestions[0]?.question_id || "";
  const entry = state.allQuestions.find((q) => q.question_id === qId) || null;
  const activeIdx = state.activeQuestions.findIndex((q) => q.question_id === qId);
  const label = ev?.question_label || (entry ? formatQTag(entry) : "");
  return { qId, entry, activeIdx, label };
}

function renderPlayerQuestionBar() {
  const bar = $("playerQuestionBar");
  const blindQBadge = $("blindQuestionBadge");
  const blindJumpBtn = $("btnBlindJumpQ");
  const all = state.allQuestions;

  if (!bar) return;

  if (all.length < 2) {
    bar.style.display = "none";
    if (blindQBadge) blindQBadge.style.display = "none";
    if (blindJumpBtn) blindJumpBtn.style.display = "none";
    return;
  }

  bar.style.display = "block";
  if (blindQBadge) blindQBadge.style.display = "inline-flex";
  if (blindJumpBtn) blindJumpBtn.style.display = "inline-flex";

  const { qId, entry, activeIdx } = getCurrentQuestionInfo();
  const totalAll = all.length;
  const totalActive = state.activeQuestions.length;
  const qTag = entry ? formatQTag(entry) : formatQTag(state.activeQuestions[0] || all[0]);

  if (totalActive > 0 && totalActive < totalAll) {
    const posStr = activeIdx >= 0 ? `${activeIdx + 1}/${totalActive}` : `1/${totalActive}`;
    $("playerQuestionBadge").textContent = `${qTag} (${posStr} in queue · ${totalAll} total) · Active: ${qTag}`;
  } else {
    $("playerQuestionBadge").textContent = `${qTag} of ${totalAll} · Active: ${qTag}`;
  }
  if (blindQBadge) {
    blindQBadge.textContent = `${qTag} / ${totalAll}`;
  }

  const firstStartIdx = state.activeQuestions[0]?.start_event_index ?? 0;
  $("btnPrevQuestion").disabled = activeIdx <= 0 && state.currentIndex <= firstStartIdx;
  $("btnNextQuestion").disabled = activeIdx < 0 || activeIdx >= totalActive - 1;

  const activeIdSet = new Set(state.activeQuestions.map((q) => q.question_id));
  $("playerQuickQPills").innerHTML = all
    .map((q) => {
      const isCurrent = q.question_id === qId;
      const isDone = state.completedQuestionIds.has(q.question_id);
      const isActive = activeIdSet.has(q.question_id);
      const cls = [
        "q-pill",
        isCurrent ? "current" : "",
        isDone ? "completed" : "",
        !isActive ? "out-of-queue" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const check = isDone ? " ✓" : "";
      const tip = formatQTooltip(q, !isActive ? "(Click to jump & start from here)" : "");
      return `<button type="button" class="${cls}" data-pill-qid="${escapeHtml(q.question_id)}" title="${escapeHtml(tip)}">${escapeHtml(formatQTag(q))}${check}</button>`;
    })
    .join("");

  $("playerQuickQPills").querySelectorAll("[data-pill-qid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = all.find((x) => x.question_id === btn.dataset.pillQid);
      if (q) jumpToQuestion(q, true);
    });
  });

  if (qId && qId !== state.lastScrolledPillQId) {
    state.lastScrolledPillQId = qId;
    const currentPill = $("playerQuickQPills").querySelector(".q-pill.current");
    if (currentPill && currentPill.scrollIntoView) {
      currentPill.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }
}

function openJumpQuestionModal() {
  if (!state.allQuestions.length) {
    showToast("Load a multi-question set first to jump between questions.");
    return;
  }
  const { entry, label } = getCurrentQuestionInfo();
  const curDisplay = entry ? formatQTag(entry) : label || "Start";
  $("jumpModalSubtitle").textContent = `Currently on ${curDisplay} · ${state.allQuestions.length} questions in pasted set`;
  $("jumpQInput").value = "";
  renderJumpQuestionList("");
  $("jumpQuestionModal").classList.add("open");
  setTimeout(() => {
    try {
      $("jumpQInput").focus();
    } catch (_) {}
  }, 40);
}

function renderJumpQuestionList(filterText = "") {
  const all = state.allQuestions;
  const { qId } = getCurrentQuestionInfo();
  const activeIdSet = new Set(state.activeQuestions.map((q) => q.question_id));
  const raw = (filterText || "").trim();
  const norm = normalizeDigits(raw).toLowerCase();

  let list = all;
  if (raw) {
    const exact = findQuestionByQuery(raw, all);
    list = all.filter((q) => {
      const tag = formatQTag(q).toLowerCase();
      const canon = normalizeDigits(q.canonical_number || "").toLowerCase();
      const title = (q.title_preview || "").toLowerCase();
      const lbl = (q.number_label || "").toLowerCase();
      return (
        (exact && q.question_id === exact.question_id) ||
        tag.includes(norm) ||
        canon.includes(norm) ||
        lbl.includes(raw.toLowerCase()) ||
        title.includes(norm)
      );
    });
    if (exact && list.length > 1) {
      list = [exact, ...list.filter((q) => q.question_id !== exact.question_id)];
    }
  }

  if (!list.length) {
    $("jumpQuestionList").innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-dim);font-size:0.84rem;">No question matches "${escapeHtml(raw)}". Try typing a number like 6 or 13.</div>`;
    return;
  }

  $("jumpQuestionList").innerHTML = list
    .map((q) => {
      const isCurrent = q.question_id === qId;
      const isDone = state.completedQuestionIds.has(q.question_id);
      const isActive = activeIdSet.has(q.question_id);
      const cls = [
        "jump-q-item",
        isCurrent ? "current" : "",
        isDone ? "completed" : "",
        !isActive ? "out-of-queue" : "",
      ]
        .filter(Boolean)
        .join(" ");

      let statusBadge = `<span class="badge">In Queue</span>`;
      if (isCurrent) statusBadge = `<span class="badge badge-amber">▶ Active</span>`;
      else if (isDone) statusBadge = `<span class="badge badge-teal">✓ Done</span>`;
      else if (!isActive) statusBadge = `<span class="badge badge-indigo">Auto-switch</span>`;

      const marksBadge = q.marks ? `<span class="badge">${escapeHtml(q.marks)}</span>` : "";
      const neBadge = q.language === "ne" ? `<span class="badge badge-indigo">नेपाली</span>` : "";

      return `
        <button type="button" class="${cls}" data-jump-qid="${escapeHtml(q.question_id)}">
          <div class="jump-q-left">
            <span class="jump-q-num">${escapeHtml(formatQTag(q))}${isDone && !isCurrent ? " ✓" : ""}</span>
            <span class="jump-q-title">${escapeHtml(q.title_preview || formatQTag(q))}</span>
          </div>
          <div class="jump-q-right">
            ${neBadge}
            ${marksBadge}
            ${statusBadge}
          </div>
        </button>`;
    })
    .join("");

  $("jumpQuestionList").querySelectorAll("[data-jump-qid]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = all.find((x) => x.question_id === btn.dataset.jumpQid);
      if (q) jumpToQuestion(q, true);
    });
  });
}

async function jumpToQuestion(targetOrQuery, autoPlay = true) {
  const targetQ = findQuestionByQuery(targetOrQuery, state.allQuestions);
  if (!targetQ) {
    showToast(`Question "${targetOrQuery}" not found in this set.`);
    return false;
  }

  // Immediately stop active audio & pause timers before switching
  unlockMobileAudio();
  stopPlayback();
  $("jumpQuestionModal").classList.remove("open");

  const activeList = state.timeline?.active_questions || [];
  const activeMatch = activeList.find(
    (q) => q.question_id === targetQ.question_id && typeof q.start_event_index === "number" && q.start_event_index >= 0
  );

  if (activeMatch) {
    state.currentQuestionId = targetQ.question_id;
    jumpToIndex(activeMatch.start_event_index, autoPlay);
    renderPlayerQuestionBar();
    showToast(`Jumped to ${formatQTag(targetQ)}: ${(targetQ.title_preview || "").slice(0, 44)}`);
    return true;
  }

  // Target question is NOT in current filtered timeline (e.g. started "from Q11", now jumping back to Q6).
  // Automatically rebuild timeline starting from targetQ -> end and play immediately!
  state.questionSelection = {
    mode: "from",
    start_question: targetQ.canonical_number || targetQ.question_id,
    selected_questions: [],
    expression: "",
    include_preamble: true,
  };
  setRingProgress(1, "var(--amber)", "...", `Loading ${formatQTag(targetQ)}`);

  const tl = await buildTimeline(true, { keepCompleted: true });
  if (!tl) return false;

  const rebuiltMatch = (tl.active_questions || []).find(
    (q) => q.question_id === targetQ.question_id && typeof q.start_event_index === "number" && q.start_event_index >= 0
  );
  const startIdx = rebuiltMatch ? rebuiltMatch.start_event_index : 0;
  state.currentQuestionId = targetQ.question_id;
  jumpToIndex(startIdx, autoPlay);
  renderPlayerQuestionBar();
  showToast(`Switched to ${formatQTag(targetQ)} → end`);
  return true;
}

function jumpToAdjacentQuestion(delta) {
  if (!state.activeQuestions.length) return;
  const { activeIdx } = getCurrentQuestionInfo();
  const baseIdx = activeIdx >= 0 ? activeIdx : 0;
  const nextIdx = baseIdx + delta;

  if (nextIdx < 0) {
    // Restart first active question
    jumpToQuestion(state.activeQuestions[0], true);
    return;
  }
  if (nextIdx >= state.activeQuestions.length) {
    showToast("Already on the last question in queue.");
    return;
  }
  jumpToQuestion(state.activeQuestions[nextIdx], true);
}

// ── Audio Fetch, Client audio_key Dedup, Cache Storage Offline & Lookahead Prefetcher ──

function getEventCacheKey(ev) {
  return (ev && ev.audio_key) || (ev && ev.id) || "";
}

function offlineAudioCacheUrl(audioKey) {
  return `https://studywhisper.offline/audio/${encodeURIComponent(audioKey)}`;
}

function shouldPreferOfflineAudioCache() {
  if (!navigator.onLine) return true;
  const pack = state.activeOfflinePack;
  if (!pack || !pack.settings) return false;
  const cur = getSettingsFromUI();
  return (
    pack.settings.provider === cur.provider &&
    pack.settings.voice_en === cur.voice_en &&
    pack.settings.voice_ne === cur.voice_ne
  );
}

async function readAudioFromOfflineCache(cacheKey) {
  if (!cacheKey || typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(OFFLINE_AUDIO_CACHE);
    const resp = await cache.match(offlineAudioCacheUrl(cacheKey));
    if (!resp) return null;
    const blob = await resp.blob();
    if (!blob || blob.size === 0) return null;
    const url = URL.createObjectURL(blob);
    state.audioCache.set(cacheKey, url);
    return url;
  } catch (_) {
    return null;
  }
}

async function fetchEventAudioUrl(ev) {
  if (ev.kind === "pause") return null;
  const cacheKey = getEventCacheKey(ev);

  // Tier 1: In-memory audio_key deduplication (repeated commas, full stops, chimes hit 0ms)
  if (state.audioCache.has(cacheKey)) return state.audioCache.get(cacheKey);

  // Tier 2: Zero-signal Cache Storage lookup (School Offline Pack — 0 network requests)
  if (shouldPreferOfflineAudioCache()) {
    const offlineUrl = await readAudioFromOfflineCache(cacheKey);
    if (offlineUrl) return offlineUrl;
    if (!navigator.onLine) {
      throw new Error("Audio clip not in offline pack. Pack this note before going offline.");
    }
  }

  // Tier 3: Network synthesis with 1 gentle retry for flaky school cellular drops
  const requestBody = JSON.stringify({ event: ev, settings: getSettingsFromUI() });
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("/api/audio/event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      if (res.status === 401) {
        handleUnauthorizedResponse();
        throw new Error("Authentication required");
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "TTS audio failed");
      }

      if (res.headers.get("X-StudyWhisper-Failover") === "1" && !state.failoverNotified) {
        state.failoverNotified = true;
        const actualProv = res.headers.get("X-StudyWhisper-Provider") || "cloud backup";
        showToast(`⚡ Switched to cloud backup voice (${actualProv}) for uninterrupted study`);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      state.audioCache.set(cacheKey, url);
      return url;
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && navigator.onLine && !/Authentication required/i.test(err?.message || "")) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      // Final fallback: check Cache Storage even if voice settings differed, in case network dropped mid-session
      const fallbackUrl = await readAudioFromOfflineCache(cacheKey);
      if (fallbackUrl) return fallbackUrl;
      throw lastErr;
    }
  }
  throw lastErr || new Error("TTS audio failed");
}

function prefetchAhead(fromIdx) {
  if (!state.timeline || !navigator.onLine) return;
  const events = state.timeline.events;
  let queued = 0;
  for (let i = fromIdx; i < events.length && queued < 6; i++) {
    const ev = events[i];
    if (ev.kind === "pause") continue;
    const cacheKey = getEventCacheKey(ev);
    if (state.audioCache.has(cacheKey) || state.prefetchInFlight.has(cacheKey)) continue;
    queued++;
    state.prefetchInFlight.add(cacheKey);
    fetchEventAudioUrl(ev)
      .catch(() => {})
      .finally(() => state.prefetchInFlight.delete(cacheKey));
  }
}

// ── Eyes-Free Playback Engine ────────────────────────────────────────────────

function clearTimersAndAudio() {
  state.playToken++;
  if (state.audioEl) {
    state.audioEl.onended = null;
    state.audioEl.onerror = null;
    try {
      state.audioEl.pause();
    } catch (_) {}
  }
  clearTimeout(state.pauseTimerId);
  clearInterval(state.pauseCountdownInterval);
  state.pauseTimerId = null;
  state.pauseCountdownInterval = null;
}

function createSilentWavUrl() {
  if (state.keepAliveUrl) return state.keepAliveUrl;
  // 1-second 8kHz mono 8-bit unsigned PCM silence (sample value 0x80 = exact zero amplitude)
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const buf = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buf);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);
  new Uint8Array(buf, 44).fill(128);
  const blob = new Blob([buf], { type: "audio/wav" });
  state.keepAliveUrl = URL.createObjectURL(blob);
  return state.keepAliveUrl;
}

function startKeepAliveAudio() {
  try {
    const ka = state.keepAliveEl;
    if (!ka.src) ka.src = createSilentWavUrl();
    ka.loop = true;
    ka.volume = 0.01;
    const p = ka.play();
    if (p && p.catch) p.catch(() => {});
  } catch (_) {}
}

function stopKeepAliveAudio() {
  try {
    state.keepAliveEl.pause();
  } catch (_) {}
}

async function acquireWakeLock() {
  if (!("wakeLock" in navigator) || !navigator.wakeLock?.request) return;
  if (state.wakeLock && !state.wakeLock.released) return;
  try {
    state.wakeLock = await navigator.wakeLock.request("screen");
    state.wakeLock.addEventListener("release", () => {
      state.wakeLock = null;
    });
  } catch (_) {}
}

async function releaseWakeLock() {
  if (!state.wakeLock) return;
  try {
    await state.wakeLock.release();
  } catch (_) {}
  state.wakeLock = null;
}

function showAutoplayTapBanner() {
  const banner = $("autoplayTapBanner");
  if (!banner) return;
  const { entry, label } = getCurrentQuestionInfo();
  const qLabel = entry ? formatQTag(entry) : label;
  $("autoplayTapTitle").textContent = qLabel
    ? `▶ Tap Anywhere to Start ${qLabel}`
    : "▶ Tap Anywhere to Start Dictation";
  banner.style.display = "flex";
}

function hideAutoplayTapBanner() {
  const banner = $("autoplayTapBanner");
  if (banner) banner.style.display = "none";
}

function unlockMobileAudio() {
  if (state.audioUnlocked) return;
  try {
    // Prime persistent Audio element & silent keep-alive bed synchronously within user gesture for iOS/Android
    const tinyWav =
      "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    state.audioEl.src = tinyWav;
    const p = state.audioEl.play();
    if (p && p.then) p.then(() => state.audioEl.pause()).catch(() => {});

    state.keepAliveEl.src = createSilentWavUrl();
    state.keepAliveEl.loop = true;
    state.keepAliveEl.volume = 0.01;
    const kp = state.keepAliveEl.play();
    if (kp && kp.then) {
      kp.then(() => {
        if (!state.isPlaying) state.keepAliveEl.pause();
      }).catch(() => {});
    }
    state.audioUnlocked = true;
  } catch (_) {}
}

function stopPlayback() {
  state.isPlaying = false;
  state.waitingForTap = false;
  clearTimersAndAudio();
  stopKeepAliveAudio();
  if (!$("blindOverlay")?.classList.contains("open")) {
    releaseWakeLock();
  }
  updatePlayButtonUI();
  pushRemoteState(true);
}

function updatePlayButtonUI() {
  const btn = $("btnPlayPause");
  const manualNext = $("btnManualNext");
  if (state.waitingForTap) {
    btn.textContent = "⏸ Pause";
    manualNext.style.display = "inline-flex";
    $("blindStatusText").textContent = "Finished writing? Tap for next chunk";
  } else if (state.isPlaying) {
    btn.textContent = "⏸ Pause";
    manualNext.style.display = state.advanceMode === "manual" ? "inline-flex" : "none";
  } else {
    btn.textContent = state.currentIndex > 0 ? "▶ Resume" : "▶ Start";
    manualNext.style.display = "none";
    $("blindStatusText").textContent = "Paused · Tap anywhere to resume";
  }

  $("btnQuickToggleAdvance").textContent =
    state.advanceMode === "auto" ? "Mode: Auto-Timed" : "Mode: Tap-to-Next";
  const spd = parseFloat($("writingSpeed").value);
  $("liveSpeedReadout").textContent = `${spd.toFixed(1)}x`;
}

function setRingProgress(fraction, colorVar, timerText, statusText) {
  const circ = 326.72;
  const clamped = Math.max(0, Math.min(1, fraction));
  $("phaseRing").style.strokeDashoffset = String(circ * (1 - clamped));
  $("phaseRing").style.stroke = colorVar;
  $("ringTimer").textContent = timerText;
  $("ringStatus").textContent = statusText;
  $("blindTimerText").textContent = timerText;
}

function markCompletedIfQuestionFinished(finishedEventIdx) {
  const events = state.timeline?.events || [];
  const ev = events[finishedEventIdx];
  if (!ev || !ev.question_id) return;
  const nextEv = events[finishedEventIdx + 1];
  if (!nextEv || nextEv.question_id !== ev.question_id) {
    state.completedQuestionIds.add(ev.question_id);
  }
}

function updatePlayerVisuals() {
  if (!state.timeline || !state.timeline.events.length) return;
  const events = state.timeline.events;
  const idx = Math.min(state.currentIndex, events.length - 1);
  const ev = events[idx];

  const prevQId = state.currentQuestionId;
  if (ev.question_id) {
    state.currentQuestionId = ev.question_id;
  }

  const pct = ((idx + 1) / events.length) * 100;
  $("progressBarFill").style.width = `${pct.toFixed(1)}%`;
  $("playerCounterBadge").textContent = `${idx + 1} / ${events.length}`;
  $("blindCounter").textContent = `${idx + 1} / ${events.length}`;
  $("playerContextBadge").textContent = ev.context_label || ev.kind;

  // Show the actual phrase being written/spoken (on chime events, peek ahead inside same question so phrase never goes stale on jumps)
  if (ev.display_text && ev.kind !== "chime") {
    $("currentPhrase").textContent = ev.display_text;
  } else if (ev.kind === "chime" || ev.question_id !== prevQId) {
    let previewText = "";
    for (let j = idx + 1; j < Math.min(events.length, idx + 5); j++) {
      if (ev.question_id && events[j].question_id && events[j].question_id !== ev.question_id) break;
      if (events[j].display_text && events[j].kind !== "chime" && events[j].kind !== "pause") {
        previewText = events[j].display_text;
        break;
      }
    }
    if (!previewText && ev.question_id) {
      const qEntry = state.allQuestions.find((q) => q.question_id === ev.question_id);
      if (qEntry?.title_preview) previewText = qEntry.title_preview;
    }
    if (previewText) $("currentPhrase").textContent = previewText;
  }

  // Show upcoming meaningful chunk
  let nextChunk = "";
  for (let j = idx + 1; j < events.length; j++) {
    if (events[j].kind === "chunk" || events[j].kind === "understand") {
      nextChunk = events[j].display_text;
      break;
    }
  }
  $("upcomingPreview").textContent = nextChunk ? `Up next: ${nextChunk}` : "End of answer";

  // Highlight active row in script list
  document.querySelectorAll(".tl-item.active").forEach((n) => n.classList.remove("active"));
  const activeRow = document.querySelector(`.tl-item[data-idx="${idx}"]`);
  if (activeRow) activeRow.classList.add("active");

  if (state.allQuestions.length >= 2 && (ev.question_id !== prevQId || idx === 0)) {
    renderPlayerQuestionBar();
  } else if (state.allQuestions.length >= 2) {
    // Keep Prev/Next button enabled state accurate when moving inside Q1
    const firstStartIdx = state.activeQuestions[0]?.start_event_index ?? 0;
    const { activeIdx } = getCurrentQuestionInfo();
    $("btnPrevQuestion").disabled = activeIdx <= 0 && idx <= firstStartIdx;
  }

  updateMediaSession(ev);
  pushRemoteState();
}

function updateMediaSession(ev) {
  if (!("mediaSession" in navigator)) return;
  try {
    const qPrefix = ev.question_label ? `${ev.question_label} · ` : "";
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ev.display_text || "StudyWhisper Dictation",
      artist: $("noteTitle").value || "StudyWhisper",
      album: `${qPrefix}${ev.context_label || "Study Notes"}`,
    });
    navigator.mediaSession.setActionHandler("play", () => startOrResume());
    navigator.mediaSession.setActionHandler("pause", () => stopPlayback());
    navigator.mediaSession.setActionHandler("previoustrack", () => repeatCurrentChunk());
    navigator.mediaSession.setActionHandler("nexttrack", () => skipToNextChunk());
  } catch (_) {}
}

async function runCurrentEvent() {
  if (!state.isPlaying || !state.timeline) return;
  const events = state.timeline.events;
  if (state.currentIndex >= events.length) {
    if (events.length > 0 && events[events.length - 1].question_id) {
      state.completedQuestionIds.add(events[events.length - 1].question_id);
      renderPlayerQuestionBar();
    }
    stopPlayback();
    setRingProgress(1, "var(--teal)", "Done", "Completed");
    showToast("Dictation finished! Great study session.");
    return;
  }

  clearTimersAndAudio();
  const token = state.playToken;
  const curIdx = state.currentIndex;
  const ev = events[curIdx];
  updatePlayerVisuals();
  prefetchAhead(curIdx + 1);
  persistProgressDebounced();

  // Handle PAUSE event
  if (ev.kind === "pause") {
    // Manual Tap/Spacebar-to-Advance mode for writing pauses
    if (state.advanceMode === "manual" && ev.scalable_pause) {
      state.waitingForTap = true;
      updatePlayButtonUI();
      setRingProgress(1, "var(--indigo)", "Tap", "Waiting for you");
      return;
    }

    const mult = parseFloat($("writingSpeed").value);
    const durSec = ev.scalable_pause ? ev.base_pause_sec / mult : ev.base_pause_sec;
    const totalMs = Math.max(120, Math.round(durSec * 1000));
    const started = performance.now();
    state.pauseTotalMs = totalMs;

    $("blindStatusText").textContent = ev.scalable_pause ? "Write now..." : "Pause...";
    setRingProgress(1, "var(--teal)", `${durSec.toFixed(1)}s`, ev.scalable_pause ? "Write now" : "Breath");

    state.pauseCountdownInterval = setInterval(() => {
      if (!state.isPlaying || token !== state.playToken) return;
      const elapsed = performance.now() - started;
      const leftMs = Math.max(0, totalMs - elapsed);
      const frac = leftMs / totalMs;
      setRingProgress(
        frac,
        "var(--teal)",
        `${(leftMs / 1000).toFixed(1)}s`,
        ev.scalable_pause ? "Write now" : "Pause"
      );
    }, 80);

    state.pauseTimerId = setTimeout(() => {
      clearInterval(state.pauseCountdownInterval);
      if (!state.isPlaying || token !== state.playToken) return;
      markCompletedIfQuestionFinished(curIdx);
      state.currentIndex++;
      runCurrentEvent();
    }, totalMs);
    return;
  }

  // Handle SPOKEN / CHIME event
  const phaseLabel =
    ev.kind === "understand"
      ? "Understand"
      : ev.kind === "chunk_repeat"
      ? "Soft repeat"
      : ev.kind === "cue" || ev.kind === "punctuation"
      ? "Guide cue"
      : ev.kind === "chime"
      ? "Cue"
      : "Dictating";
  const ringColor = ev.kind === "understand" ? "var(--indigo)" : "var(--amber)";
  $("blindStatusText").textContent = phaseLabel;
  setRingProgress(1, ringColor, "♪", phaseLabel);

  try {
    const audioUrl = await fetchEventAudioUrl(ev);
    if (!state.isPlaying || token !== state.playToken) return;
    if (!audioUrl) {
      markCompletedIfQuestionFinished(curIdx);
      state.currentIndex++;
      runCurrentEvent();
      return;
    }

    const audio = state.audioEl;
    audio.onended = () => {
      if (!state.isPlaying || token !== state.playToken) return;
      const tailGap = ev.kind === "cue" || ev.kind === "punctuation" ? 130 : ev.kind === "chime" ? 70 : 40;
      state.pauseTimerId = setTimeout(() => {
        if (!state.isPlaying || token !== state.playToken) return;
        markCompletedIfQuestionFinished(curIdx);
        state.currentIndex++;
        runCurrentEvent();
      }, tailGap);
    };
    audio.onerror = () => {
      if (!state.isPlaying || token !== state.playToken) return;
      showToast("Audio playback error — skipping clip");
      markCompletedIfQuestionFinished(curIdx);
      state.currentIndex++;
      runCurrentEvent();
    };
    audio.src = audioUrl;
    audio.currentTime = 0;
    await audio.play();
    hideAutoplayTapBanner();
  } catch (err) {
    if (token !== state.playToken) return;
    const isAutoplayBlocked =
      err?.name === "NotAllowedError" ||
      /user didn't interact|autoplay|not allowed|gesture/i.test(err?.message || "");
    if (isAutoplayBlocked) {
      state.isPlaying = false;
      state.waitingForTap = false;
      clearTimersAndAudio();
      stopKeepAliveAudio();
      updatePlayButtonUI();
      setRingProgress(1, "var(--amber)", "Tap", "Ready to play");
      showAutoplayTapBanner();
      pushRemoteState(true);
      return;
    }
    stopPlayback();
    showToast(err.message);
    setRingProgress(0, "var(--rose)", "Error", "Check provider");
  }
}

async function startOrResume() {
  unlockMobileAudio();
  hideAutoplayTapBanner();
  const currentRaw = $("rawText").value.trim();
  if (!state.timeline || currentRaw !== state.lastBuiltText) {
    const tl = await buildTimeline(true);
    if (!tl) return;
  }
  if (state.currentIndex >= state.timeline.events.length) {
    state.currentIndex = 0;
  }
  state.isPlaying = true;
  state.waitingForTap = false;
  startKeepAliveAudio();
  acquireWakeLock();
  updatePlayButtonUI();
  pushRemoteState(true);
  runCurrentEvent();
}

function advanceManualTap() {
  if (!state.waitingForTap || !state.timeline) return;
  markCompletedIfQuestionFinished(state.currentIndex);
  state.waitingForTap = false;
  state.currentIndex++;
  updatePlayButtonUI();
  runCurrentEvent();
}

function jumpToIndex(idx, autoPlay = true) {
  if (!state.timeline || !state.timeline.events.length) return;
  clearTimersAndAudio();
  state.waitingForTap = false;
  state.currentIndex = Math.max(0, Math.min(idx, state.timeline.events.length - 1));
  updatePlayerVisuals();
  if (autoPlay) {
    state.isPlaying = true;
    startKeepAliveAudio();
    acquireWakeLock();
    updatePlayButtonUI();
    pushRemoteState(true);
    runCurrentEvent();
  } else {
    state.isPlaying = false;
    stopKeepAliveAudio();
    updatePlayButtonUI();
    pushRemoteState(true);
  }
}

function repeatCurrentChunk() {
  if (!state.timeline) return;
  const events = state.timeline.events;
  let i = Math.min(state.currentIndex, events.length - 1);
  // Walk backward to the start of the active chunk / understand / cue
  while (i > 0 && !["chunk", "understand", "cue"].includes(events[i].kind)) {
    i--;
  }
  jumpToIndex(i, true);
  showToast("Repeating chunk");
}

function skipToNextChunk() {
  if (!state.timeline) return;
  const events = state.timeline.events;
  for (let i = state.currentIndex + 1; i < events.length; i++) {
    if (["chunk", "understand", "cue"].includes(events[i].kind)) {
      jumpToIndex(i, true);
      return;
    }
  }
}

function prevSentence() {
  if (!state.timeline) return;
  const events = state.timeline.events;
  const cur = events[Math.min(state.currentIndex, events.length - 1)];
  let i = state.currentIndex - 1;
  while (i > 0) {
    const e = events[i];
    if (
      (e.block_id !== cur.block_id || e.sentence_index !== cur.sentence_index) &&
      ["understand", "chunk", "cue"].includes(e.kind)
    ) {
      // Go to beginning of that sentence/block
      const targetBlock = e.block_id;
      const targetSent = e.sentence_index;
      while (i > 0 && events[i - 1].block_id === targetBlock && events[i - 1].sentence_index === targetSent) {
        i--;
      }
      jumpToIndex(i, true);
      return;
    }
    i--;
  }
  jumpToIndex(0, true);
}

// ── Offline MP3 Export ───────────────────────────────────────────────────────

async function startMp3Export() {
  const text = $("rawText").value.trim();
  if (!text) {
    showToast("Paste your Q&A notes in Prepare Notes first.");
    switchTab("prepare");
    return;
  }

  if (state.questionSelection.mode === "custom") {
    const typed = $("qCustomExprInput").value.trim();
    if (typed && typed !== state.lastAppliedCustomInput) {
      await applyCustomExpressionFromInput(true);
    }
  }

  const title = $("exportTitle").value.trim() || $("noteTitle").value.trim() || "StudyWhisper_Notes";
  const bitrate = $("exportBitrate").value;
  $("btnStartExport").disabled = true;
  $("exportProgressBox").classList.add("visible");
  $("exportDoneActions").style.display = "none";
  $("exportProgressMsg").textContent = "Starting export...";
  $("exportProgressPct").textContent = "0%";
  $("exportProgressFill").style.width = "2%";

  try {
    const res = await fetch("/api/export/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, title, bitrate, settings: getSettingsFromUI() }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Export failed to start");
    }
    const job = await res.json();
    pollExportJob(job.job_id);
  } catch (err) {
    $("btnStartExport").disabled = false;
    $("exportProgressMsg").textContent = err.message;
    showToast(err.message);
  }
}

function pollExportJob(jobId) {
  clearInterval(state.exportPollTimer);
  state.exportPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/export/status/${jobId}`);
      if (!res.ok) return;
      const job = await res.json();
      const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
      $("exportProgressMsg").textContent = job.message;
      $("exportProgressPct").textContent = `${pct}%`;
      $("exportProgressFill").style.width = `${Math.max(4, pct)}%`;

      if (job.status === "completed") {
        clearInterval(state.exportPollTimer);
        $("btnStartExport").disabled = false;
        $("exportProgressFill").style.width = "100%";
        $("exportProgressPct").textContent = "100%";
        $("exportDownloadLink").href = job.download_url;
        $("exportDownloadLink").download = job.filename;
        $("exportFileSize").textContent = formatBytes(job.size_bytes);
        $("exportDoneActions").style.display = "flex";
        showToast("Offline MP3 ready!");
        loadExportsList();
      } else if (job.status === "failed") {
        clearInterval(state.exportPollTimer);
        $("btnStartExport").disabled = false;
        showToast(job.error || "Export failed");
      }
    } catch (_) {}
  }, 700);
}

async function loadExportsList() {
  if (!navigator.onLine || (state.authEnabled && !state.authenticated)) return;
  try {
    const res = await fetch("/api/exports");
    if (res.status === 401) {
      handleUnauthorizedResponse();
      return;
    }
    const data = await res.json();
    const list = data.exports || [];
    if (!list.length) {
      $("exportsList").innerHTML = `<div style="font-size:0.82rem;color:var(--text-dim);">No exported MP3 files yet.</div>`;
      return;
    }
    $("exportsList").innerHTML = list
      .map(
        (f) => `
      <div class="list-row">
        <div class="list-row-info">
          <div class="list-row-title">${escapeHtml(f.filename)}</div>
          <div class="list-row-sub">${formatBytes(f.size_bytes)}</div>
        </div>
        <a class="btn btn-sm btn-teal" href="${f.download_url}" download>⬇️ MP3</a>
      </div>`
      )
      .join("");
  } catch (_) {}
}

// ── Saved Library & Credentials ──────────────────────────────────────────────

async function saveCurrentNote() {
  const raw_text = $("rawText").value.trim();
  if (!raw_text) return showToast("Nothing to save yet.");
  const title = $("noteTitle").value.trim() || raw_text.split("\n")[0].slice(0, 60);
  const lang = state.timeline?.document?.primary_language || "en";

  const res = await fetch("/api/library", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: state.currentNoteId,
      title,
      raw_text,
      language: lang,
      settings: getSettingsFromUI(),
      last_event_index: state.currentIndex,
    }),
  });
  if (res.ok) {
    const saved = await res.json();
    state.currentNoteId = saved.id;
    $("noteTitle").value = saved.title;
    showToast("Saved to Study Library!");
  }
}

let _progTimer = null;
function persistProgressDebounced() {
  if (!state.currentNoteId || !navigator.onLine || (state.authEnabled && !state.authenticated)) return;
  clearTimeout(_progTimer);
  _progTimer = setTimeout(() => {
    fetch(`/api/library/${state.currentNoteId}/progress`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ last_event_index: state.currentIndex }),
    }).catch(() => {});
  }, 1500);
}

async function openLibraryModal() {
  $("libraryModal").classList.add("open");
  await loadOfflinePacksFromDB();
  renderOfflinePacksListInModal();

  if (!navigator.onLine) {
    $("libraryList").innerHTML = `<div style="color:var(--text-dim);font-size:0.82rem;">✈️ You are offline — open any 🎒 School Offline Pack above to study with zero signal.</div>`;
    return;
  }

  try {
    const res = await fetch("/api/library");
    if (res.status === 401) {
      $("libraryModal").classList.remove("open");
      handleUnauthorizedResponse();
      return;
    }
    const data = await res.json();
    const notes = data.notes || [];
    if (!notes.length) {
      $("libraryList").innerHTML = `<div style="color:var(--text-dim);font-size:0.85rem;">No saved server notes yet.</div>`;
      return;
    }
    $("libraryList").innerHTML = notes
      .map((n) => {
        const packed = findMatchingOfflinePackForText(n.raw_text || "", n.id);
        const packedBadge = packed ? `<span class="badge badge-teal">🎒 Offline Ready</span>` : "";
        return `
      <div class="list-row">
        <div class="list-row-info">
          <div class="list-row-title">${escapeHtml(n.title)} ${packedBadge}</div>
          <div class="list-row-sub">${n.language === "ne" ? "नेपाली" : "English"} · Resume step: ${n.last_event_index || 0}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-primary" data-load="${escapeHtml(n.id)}">Open</button>
          <button class="btn btn-sm btn-pack-school" data-pack="${escapeHtml(n.id)}" title="Pack all audio locally for offline school study">🎒 Pack</button>
          <button class="btn btn-sm btn-danger" data-del="${escapeHtml(n.id)}">🗑</button>
        </div>
      </div>`;
      })
      .join("");

    $("libraryList").querySelectorAll("[data-load]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const note = notes.find((x) => x.id === btn.dataset.load);
        if (!note) return;
        state.currentNoteId = note.id;
        $("noteTitle").value = note.title;
        $("exportTitle").value = note.title;
        $("rawText").value = note.raw_text;
        resetQuestionSelection(true);
        if (note.settings?.question_selection) {
          const qs = note.settings.question_selection;
          state.questionSelection = {
            mode: qs.mode || "all",
            start_question: qs.start_question || null,
            selected_questions: Array.isArray(qs.selected_questions) ? [...qs.selected_questions] : [],
            expression: qs.expression || "",
            include_preamble: qs.include_preamble !== false,
          };
          if (qs.expression) {
            $("qCustomExprInput").value = qs.expression;
            state.lastAppliedCustomInput = qs.expression;
          }
        }
        $("libraryModal").classList.remove("open");
        const tl = await buildTimeline(true);
        if (tl && note.last_event_index > 0 && note.last_event_index < tl.events.length) {
          state.currentIndex = note.last_event_index;
          updatePlayerVisuals();
          renderPlayerQuestionBar();
          showToast(`Loaded "${note.title}" (resume at step ${note.last_event_index + 1})`);
        } else {
          showToast(`Loaded "${note.title}"`);
        }
      });
    });

    $("libraryList").querySelectorAll("[data-pack]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const note = notes.find((x) => x.id === btn.dataset.pack);
        if (!note) return;
        $("libraryModal").classList.remove("open");
        switchTab("prepare");
        await packNoteForSchool({ id: note.id, title: note.title, raw_text: note.raw_text });
      });
    });

    $("libraryList").querySelectorAll("[data-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch(`/api/library/${btn.dataset.del}`, { method: "DELETE" });
        if (state.currentNoteId === btn.dataset.del) state.currentNoteId = null;
        openLibraryModal();
        showToast("Deleted note");
      });
    });
  } catch (_) {
    $("libraryList").innerHTML = `<div style="color:var(--text-dim);font-size:0.82rem;">Server library unavailable right now — use your 🎒 School Offline Packs above.</div>`;
  }
}

async function testVoiceSample(lang) {
  const provider = $("providerSelect").value;
  const effProvider = lang === "ne" && provider === "aws" ? $("nepaliFallbackSelect").value : provider;
  const voice = lang === "ne" ? $("voiceNeSelect").value : $("voiceEnSelect").value;
  showToast(`Testing ${lang === "ne" ? "Nepali" : "English"} voice (${effProvider})...`);
  try {
    const res = await fetch("/api/settings/test-voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: effProvider,
        language: lang,
        voice,
        gentle_eq_enabled: $("gentleEqEnabled").checked,
        rate: 0.90,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Voice test failed");
    }
    const blob = await res.blob();
    const audio = new Audio(URL.createObjectURL(blob));
    await audio.play();
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshVoicesAndHealth() {
  const [vRes, hRes, sRes] = await Promise.all([
    fetch("/api/voices"),
    fetch("/api/health"),
    fetch("/api/samples"),
  ]);
  const vData = await vRes.json();
  const hData = await hRes.json();
  const sData = await sRes.json();

  state.voiceCatalog = vData.voices || {};
  state.providerStatus = vData.providers || {};
  state.samples = sData.samples || [];

  refreshVoiceDropdowns();
  updateCredentialBadges();

  $("phoneUrlText").textContent = hData.phone_url || window.location.origin;
}

function updateCredentialBadges() {
  const p = state.providerStatus;
  if (p.gemini) {
    $("statusGemini").textContent = p.gemini.configured ? `Configured (${p.gemini.masked_key})` : "Not set";
    $("statusGemini").className = `badge ${p.gemini.configured ? "badge-teal" : ""}`;
    if (p.gemini.model) $("modelGemini").value = p.gemini.model;
  }
  if (p.azure) {
    $("statusAzure").textContent = p.azure.configured ? `Configured (${p.azure.region})` : "Not set";
    $("statusAzure").className = `badge ${p.azure.configured ? "badge-teal" : ""}`;
    if (p.azure.region) $("regionAzure").value = p.azure.region;
  }
  if (p.aws) {
    $("statusAws").textContent = p.aws.configured ? `Configured (${p.aws.region})` : "Not set";
    $("statusAws").className = `badge ${p.aws.configured ? "badge-teal" : ""}`;
    if (p.aws.region) $("regionAws").value = p.aws.region;
  }
}

async function saveCredentialsFromModal() {
  const payload = {
    gemini_api_key: $("keyGemini").value || undefined,
    gemini_model: $("modelGemini").value || undefined,
    azure_speech_key: $("keyAzure").value || undefined,
    azure_speech_region: $("regionAzure").value || undefined,
    aws_access_key_id: $("keyAwsId").value || undefined,
    aws_secret_access_key: $("keyAwsSecret").value || undefined,
    aws_region: $("regionAws").value || undefined,
  };
  const res = await fetch("/api/settings/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    const data = await res.json();
    state.providerStatus = data.providers || {};
    updateCredentialBadges();
    refreshVoiceDropdowns();
    $("settingsModal").classList.remove("open");
    showToast("API settings saved locally!");
  }
}

// ── Blind Touch Gestures & Keyboard Shortcuts ────────────────────────────────

function setupBlindTouchPad() {
  let lastTap = 0;
  let touchStartX = 0;

  $("blindTouchZone").addEventListener("touchstart", (e) => {
    touchStartX = e.changedTouches[0].clientX;
  });

  $("blindTouchZone").addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - touchStartX;
    if (Math.abs(dx) > 65) {
      if (dx < 0) skipToNextChunk();
      else repeatCurrentChunk();
      return;
    }
  });

  $("blindTouchZone").addEventListener("click", () => {
    const now = Date.now();
    if (now - lastTap < 310) {
      lastTap = 0;
      repeatCurrentChunk();
      return;
    }
    lastTap = now;
    setTimeout(() => {
      if (lastTap === 0) return;
      if (state.waitingForTap) advanceManualTap();
      else if (state.isPlaying) stopPlayback();
      else startOrResume();
    }, 320);
  });

  $("blindRepeatBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    repeatCurrentChunk();
  });
  $("blindNextBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    if (state.waitingForTap) advanceManualTap();
    else skipToNextChunk();
  });
  $("btnBlindJumpQ").addEventListener("click", (e) => {
    e.stopPropagation();
    openJumpQuestionModal();
  });
}

function isAnyModalOpen() {
  return Boolean(document.querySelector(".modal-backdrop.open"));
}

function setupKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isAnyModalOpen()) {
      document.querySelectorAll(".modal-backdrop.open").forEach((m) => m.classList.remove("open"));
      return;
    }

    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (isAnyModalOpen()) return;
    if (!$("view-study").classList.contains("active") && !$("blindOverlay").classList.contains("open")) return;

    if (e.code === "Space") {
      e.preventDefault();
      if (state.waitingForTap) advanceManualTap();
      else if (state.isPlaying) stopPlayback();
      else startOrResume();
    } else if (e.key === "r" || e.key === "R") {
      repeatCurrentChunk();
    } else if (e.key === "g" || e.key === "G" || e.key === "j" || e.key === "J") {
      if (state.allQuestions.length >= 2) {
        e.preventDefault();
        openJumpQuestionModal();
      }
    } else if (e.code === "ArrowRight") {
      skipToNextChunk();
    } else if (e.code === "ArrowLeft") {
      prevSentence();
    } else if (e.code === "ArrowUp") {
      e.preventDefault();
      adjustPauseSpeed(0.1);
    } else if (e.code === "ArrowDown") {
      e.preventDefault();
      adjustPauseSpeed(-0.1);
    }
  });
}

function adjustPauseSpeed(delta) {
  const cur = parseFloat($("writingSpeed").value);
  const next = Math.max(0.5, Math.min(2.0, Math.round((cur + delta) * 10) / 10));
  $("writingSpeed").value = String(next);
  $("speedValLabel").textContent = speedLabel(next);
  updatePlayButtonUI();
  savePreferencesToStorage();
  pushRemoteState(true);
  if (state.timeline) renderTimelineList(state.timeline);
}

// ── Phase 6: Preferences Persistence, Clipboard, SSE Remote, Deep Links & iPhone Hub ──

function savePreferencesToStorage() {
  try {
    const repeatCount = getChunkRepeatCount();
    const prefs = {
      studyMode: $("studyMode").value,
      advanceMode: $("advanceMode").value,
      writingSpeed: $("writingSpeed").value,
      punctuationMode: $("punctuationMode").value,
      marksMode: $("marksMode").value,
      cueStyle: $("cueStyle").value,
      chunkSizeEn: $("chunkSizeEn").value,
      chunkSizeNe: $("chunkSizeNe").value,
      chunkRepeatCount: repeatCount,
      softAutoRepeat: repeatCount > 1,
      chimesEnabled: $("chimesEnabled").checked,
      gentleEqEnabled: $("gentleEqEnabled").checked,
      stripCitations: $("stripCitations").checked,
      audioQualityMode: $("audioQualityMode")?.value || "auto",
      autoFailover: $("autoFailover") ? $("autoFailover").checked : true,
      provider: $("providerSelect").value,
      nepaliFallback: $("nepaliFallbackSelect").value,
      voiceEn: $("voiceEnSelect").value,
      voiceNe: $("voiceNeSelect").value,
    };
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch (_) {}
}

function readStoredPreferences() {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function loadPreferencesFromStorage() {
  const prefs = readStoredPreferences();
  if (!prefs) return;
  const setSelect = (id, val) => {
    const el = $(id);
    if (!el || val == null) return;
    if ([...el.options].some((o) => o.value === String(val))) {
      el.value = String(val);
    }
  };
  setSelect("studyMode", prefs.studyMode);
  setSelect("advanceMode", prefs.advanceMode);
  setSelect("punctuationMode", prefs.punctuationMode);
  setSelect("marksMode", prefs.marksMode);
  setSelect("cueStyle", prefs.cueStyle);

  if (prefs.writingSpeed != null) {
    const spd = Math.max(0.5, Math.min(2.0, parseFloat(prefs.writingSpeed) || 1.0));
    $("writingSpeed").value = String(spd);
    $("speedValLabel").textContent = speedLabel(spd);
  }
  if (prefs.chunkSizeEn != null) {
    $("chunkSizeEn").value = String(prefs.chunkSizeEn);
    $("chunkEnVal").textContent = `${$("chunkSizeEn").value} words`;
  }
  if (prefs.chunkSizeNe != null) {
    $("chunkSizeNe").value = String(prefs.chunkSizeNe);
    $("chunkNeVal").textContent = `${$("chunkSizeNe").value} words`;
  }
  if (prefs.chunkRepeatCount != null) {
    syncRepeatCountUI(prefs.chunkRepeatCount);
  } else if (typeof prefs.softAutoRepeat === "boolean") {
    syncRepeatCountUI(prefs.softAutoRepeat ? 3 : 1);
  } else {
    syncRepeatCountUI(3);
  }
  if (typeof prefs.chimesEnabled === "boolean") $("chimesEnabled").checked = prefs.chimesEnabled;
  if (typeof prefs.gentleEqEnabled === "boolean") $("gentleEqEnabled").checked = prefs.gentleEqEnabled;
  if (typeof prefs.stripCitations === "boolean") $("stripCitations").checked = prefs.stripCitations;
  setSelect("audioQualityMode", prefs.audioQualityMode);
  if (typeof prefs.autoFailover === "boolean" && $("autoFailover")) $("autoFailover").checked = prefs.autoFailover;

  state.advanceMode = $("advanceMode").value || "auto";
  updateMoodPresetHighlights();
  updateEffectiveQualityBadge();
  updatePlayButtonUI();
}

const MOOD_PRESETS = {
  calm: {
    label: "🧘 Calm Study (3× Repeat · 1.0x)",
    studyMode: "understand_and_dictate",
    chunkRepeatCount: 3,
    writingSpeed: 1.0,
    punctuationMode: "gentle_all",
  },
  memorize: {
    label: "🧠 Deep Memorize (5× Repeat · 0.9x)",
    studyMode: "understand_and_dictate",
    chunkRepeatCount: 5,
    writingSpeed: 0.9,
    punctuationMode: "important",
  },
  fast: {
    label: "⚡ Fast Copy (1× · Direct · 1.3x)",
    studyMode: "direct_chunk",
    chunkRepeatCount: 1,
    writingSpeed: 1.3,
    punctuationMode: "minimal",
  },
  listen: {
    label: "🎧 Listen-Only Revision",
    studyMode: "listen_only",
    chunkRepeatCount: 1,
    writingSpeed: 1.0,
    punctuationMode: "none",
  },
};

function updateMoodPresetHighlights() {
  const mode = $("studyMode")?.value;
  const rep = getChunkRepeatCount();
  document.querySelectorAll(".mood-btn").forEach((btn) => {
    const p = MOOD_PRESETS[btn.dataset.mood];
    if (!p) return;
    const isMatch =
      mode === p.studyMode &&
      (mode === "listen_only" || rep === p.chunkRepeatCount);
    btn.classList.toggle("active", isMatch);
  });
}

function applyMoodPreset(moodKey) {
  const p = MOOD_PRESETS[moodKey];
  if (!p) return;
  $("studyMode").value = p.studyMode;
  syncRepeatCountUI(p.chunkRepeatCount);
  $("writingSpeed").value = String(p.writingSpeed);
  $("speedValLabel").textContent = speedLabel(p.writingSpeed);
  $("punctuationMode").value = p.punctuationMode;
  updateMoodPresetHighlights();
  updatePlayButtonUI();
  savePreferencesToStorage();
  if ($("rawText").value.trim()) buildTimeline(true);
  showToast(`Mood applied: ${p.label}`);
}

function applyVoicePreferencesFromStorage() {
  const prefs = readStoredPreferences();
  if (!prefs) return;
  if (prefs.provider && [...$("providerSelect").options].some((o) => o.value === prefs.provider)) {
    $("providerSelect").value = prefs.provider;
  }
  if (
    prefs.nepaliFallback &&
    [...$("nepaliFallbackSelect").options].some((o) => o.value === prefs.nepaliFallback)
  ) {
    $("nepaliFallbackSelect").value = prefs.nepaliFallback;
  }
  refreshVoiceDropdowns();
  if (prefs.voiceEn && [...$("voiceEnSelect").options].some((o) => o.value === prefs.voiceEn)) {
    $("voiceEnSelect").value = prefs.voiceEn;
  }
  if (prefs.voiceNe && [...$("voiceNeSelect").options].some((o) => o.value === prefs.voiceNe)) {
    $("voiceNeSelect").value = prefs.voiceNe;
  }
}

async function copyToClipboard(text, label = "Copied to clipboard!") {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      showToast(label);
      return true;
    }
  } catch (_) {}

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
    if (ok) {
      showToast(label);
      return true;
    }
  } catch (_) {}
  showToast("Copy failed — tap the URL box to copy manually.");
  return false;
}

// ── Live SSE Remote Control Client (Apple Shortcuts <-> PWA) ─────────────────

function setRemoteStatusUI(connected) {
  state.remoteConnected = connected;
  const playerPill = $("playerRemotePill");
  const iosBadge = $("iosRemoteStatusBadge");

  if (playerPill) {
    playerPill.textContent = connected ? "🟢 Shortcut Ready" : "🟡 Reconnecting…";
    playerPill.className = `badge remote-pill ${connected ? "remote-connected" : "remote-reconnecting"}`;
  }
  if (iosBadge) {
    iosBadge.textContent = connected ? "🟢 Shortcut Remote Ready" : "🟡 Reconnecting…";
    iosBadge.className = `badge remote-pill ${connected ? "remote-connected" : "remote-reconnecting"}`;
  }
}

function connectRemoteStream() {
  if (typeof EventSource === "undefined") return;
  if (!navigator.onLine || (state.authEnabled && !state.authenticated)) {
    setRemoteStatusUI(false);
    return;
  }
  clearTimeout(state.remoteReconnectTimer);
  if (state.remoteEventSource) {
    try {
      state.remoteEventSource.close();
    } catch (_) {}
    state.remoteEventSource = null;
  }

  try {
    const es = new EventSource("/api/remote/stream");
    state.remoteEventSource = es;

    es.onopen = () => {
      state.remoteReconnectDelayMs = 1500;
      setRemoteStatusUI(true);
      pushRemoteState(true);
    };

    es.onmessage = (event) => {
      if (!event.data || !event.data.trim()) return;
      try {
        const cmd = JSON.parse(event.data);
        if (cmd && cmd.action) {
          handleRemoteCommand(cmd);
        }
      } catch (_) {}
    };

    es.onerror = () => {
      setRemoteStatusUI(false);
      try {
        es.close();
      } catch (_) {}
      state.remoteEventSource = null;
      if (!navigator.onLine || (state.authEnabled && !state.authenticated)) return;
      const delay = state.remoteReconnectDelayMs;
      state.remoteReconnectDelayMs = Math.min(8000, Math.round(delay * 1.5));
      clearTimeout(state.remoteReconnectTimer);
      state.remoteReconnectTimer = setTimeout(connectRemoteStream, delay);
    };
  } catch (_) {
    setRemoteStatusUI(false);
  }
}

function pushRemoteState(immediate = false) {
  if (!navigator.onLine || (state.authEnabled && !state.authenticated)) return;
  const sendNow = () => {
    if (!navigator.onLine || (state.authEnabled && !state.authenticated)) return;
    const { entry, label } = getCurrentQuestionInfo();
    const payload = {
      playing: Boolean(state.isPlaying),
      waiting_for_tap: Boolean(state.waitingForTap),
      note_id: state.currentNoteId || "",
      note_title: $("noteTitle")?.value || "",
      current_question_label: label || "",
      current_question_num: entry?.canonical_number || "",
      total_questions: state.allQuestions.length,
      event_index: state.currentIndex,
      total_events: state.timeline?.events?.length || 0,
      writing_speed: parseFloat($("writingSpeed")?.value || "1.0"),
      advance_mode: state.advanceMode || "auto",
    };
    fetch("/api/remote/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  };

  if (immediate) {
    clearTimeout(state.remoteStateTimer);
    sendNow();
    return;
  }
  clearTimeout(state.remoteStateTimer);
  state.remoteStateTimer = setTimeout(sendNow, 300);
}

async function loadNoteById(noteId, opts = {}) {
  if (!noteId) return null;
  try {
    const res = await fetch(`/api/library/${encodeURIComponent(noteId)}`);
    if (!res.ok) throw new Error("Note not found");
    const note = await res.json();
    state.currentNoteId = note.id;
    $("noteTitle").value = note.title || "";
    $("exportTitle").value = note.title || "";
    $("rawText").value = note.raw_text || "";
    resetQuestionSelection(true);
    if (!opts.ignoreSavedSelection && note.settings?.question_selection) {
      const qs = note.settings.question_selection;
      state.questionSelection = {
        mode: qs.mode || "all",
        start_question: qs.start_question || null,
        selected_questions: Array.isArray(qs.selected_questions) ? [...qs.selected_questions] : [],
        expression: qs.expression || "",
        include_preamble: qs.include_preamble !== false,
      };
      if (qs.expression) {
        $("qCustomExprInput").value = qs.expression;
        state.lastAppliedCustomInput = qs.expression;
      }
    }
    if (!opts.skipBuild) {
      const tl = await buildTimeline(true);
      if (tl && !opts.ignoreResume && note.last_event_index > 0 && note.last_event_index < tl.events.length) {
        state.currentIndex = note.last_event_index;
        updatePlayerVisuals();
        renderPlayerQuestionBar();
      }
    }
    return note;
  } catch (err) {
    showToast(err.message || "Could not load note.");
    return null;
  }
}

async function handleRemoteCommand(cmd) {
  if (!cmd || !cmd.action) return;
  if (cmd.id && cmd.id === state.lastRemoteCmdId) return;
  if (cmd.id) state.lastRemoteCmdId = cmd.id;

  const action = String(cmd.action).toLowerCase();
  const p = cmd.payload || {};

  if (action === "play") {
    switchTab("study");
    startOrResume();
  } else if (action === "pause" || action === "stop") {
    stopPlayback();
    showToast("Paused via Apple Shortcut");
  } else if (action === "toggle") {
    if (state.waitingForTap) advanceManualTap();
    else if (state.isPlaying) {
      stopPlayback();
      showToast("Paused via Apple Shortcut");
    } else {
      startOrResume();
    }
  } else if (action === "repeat") {
    repeatCurrentChunk();
  } else if (action === "next") {
    if (state.waitingForTap) advanceManualTap();
    else skipToNextChunk();
  } else if (action === "prev") {
    prevSentence();
  } else if (action === "next_q") {
    jumpToAdjacentQuestion(1);
  } else if (action === "prev_q") {
    jumpToAdjacentQuestion(-1);
  } else if (action === "jump") {
    const targetQ = p.q ?? p.question ?? p.start_question;
    if (!targetQ) return;
    if (state.allQuestions.length < 2) {
      showToast(`Remote Jump Q${targetQ}: load a multi-question note first.`);
      return;
    }
    switchTab("study");
    await jumpToQuestion(String(targetQ), true);
  } else if (action === "load_note") {
    if (p.note_id) {
      const loaded = await loadNoteById(p.note_id);
      if (loaded) showToast(`Loaded "${loaded.title}" via Shortcut`);
    }
  } else if (action === "start") {
    await applyDeepLinkConfig({
      note: p.note_id || "",
      sample: p.sample || "",
      mode: p.mode || "",
      start: p.start_question || p.start || "",
      queue: p.expression || p.queue || "",
      jump: p.q || "",
      tab: "study",
      blind: Boolean(p.blind),
      autoplay: true,
    });
  } else if (action === "speed") {
    if (p.value != null && !Number.isNaN(Number(p.value))) {
      const next = Math.max(0.5, Math.min(2.0, Math.round(Number(p.value) * 10) / 10));
      $("writingSpeed").value = String(next);
      $("speedValLabel").textContent = speedLabel(next);
      updatePlayButtonUI();
      savePreferencesToStorage();
      pushRemoteState(true);
      if (state.timeline) renderTimelineList(state.timeline);
      showToast(`Writing speed set to ${next.toFixed(1)}x`);
    } else if (p.delta != null && !Number.isNaN(Number(p.delta))) {
      adjustPauseSpeed(Number(p.delta));
      showToast(`Writing speed: ${parseFloat($("writingSpeed").value).toFixed(1)}x`);
    }
  } else if (action === "advance_mode") {
    const requested = String(p.mode || "").toLowerCase();
    const nextMode =
      requested === "auto" || requested === "manual"
        ? requested
        : state.advanceMode === "auto"
        ? "manual"
        : "auto";
    state.advanceMode = nextMode;
    $("advanceMode").value = nextMode;
    updatePlayButtonUI();
    savePreferencesToStorage();
    pushRemoteState(true);
    showToast(nextMode === "auto" ? "Mode: Auto-Timed Pauses" : "Mode: Tap-to-Next");
  } else if (action === "blind_mode") {
    const overlay = $("blindOverlay");
    const shouldOpen = typeof p.open === "boolean" ? p.open : !overlay.classList.contains("open");
    if (shouldOpen) {
      switchTab("study");
      renderPlayerQuestionBar();
      overlay.classList.add("open");
      acquireWakeLock();
    } else {
      overlay.classList.remove("open");
      if (!state.isPlaying) releaseWakeLock();
    }
  }
}

// ── Deep-Link Auto-Router for Apple Shortcuts ────────────────────────────────

async function applyDeepLinkConfig(cfg) {
  const {
    note = "",
    sample = "",
    mode = "",
    start = "",
    queue = "",
    jump = "",
    tab = "",
    blind = false,
    autoplay = false,
  } = cfg || {};

  // 1. Load source note or sample if specified
  if (note) {
    await loadNoteById(note, { skipBuild: true, ignoreSavedSelection: true, ignoreResume: true });
  } else if (sample) {
    const found = state.samples.find((s) => s.id === sample);
    if (found) {
      state.currentNoteId = null;
      resetQuestionSelection(true);
      $("noteTitle").value = found.title;
      $("exportTitle").value = found.title;
      $("rawText").value = found.text;
    }
  } else if (!$("rawText").value.trim() && state.samples.length) {
    const fallbackSample = state.samples.find((s) => s.id === "nepali_marketing") || state.samples[0];
    if (fallbackSample) {
      $("noteTitle").value = fallbackSample.title;
      $("exportTitle").value = fallbackSample.title;
      $("rawText").value = fallbackSample.text;
    }
  }

  // 2. Apply question_selection cleanly
  const cleanMode = String(mode || "").toLowerCase();
  const cleanStart = String(start || "").trim();
  const cleanQueue = String(queue || "").trim();

  if (cleanMode === "custom" || (!cleanMode && cleanQueue)) {
    state.questionSelection = {
      mode: "custom",
      start_question: null,
      selected_questions: [],
      expression: cleanQueue,
      include_preamble: true,
    };
    $("qCustomExprInput").value = cleanQueue;
    state.lastAppliedCustomInput = cleanQueue;
  } else if (cleanMode === "from" || (!cleanMode && cleanStart)) {
    state.questionSelection = {
      mode: "from",
      start_question: cleanStart || null,
      selected_questions: [],
      expression: "",
      include_preamble: true,
    };
  } else if (cleanMode === "all") {
    resetQuestionSelection(true);
  }

  // 3. Build timeline once with exact selection
  const rawText = $("rawText").value.trim();
  let tl = null;
  if (rawText) {
    tl = await buildTimeline(true);
    if (tl) {
      // Sync custom chip order badges with backend-resolved active_question_ids
      if (state.questionSelection.mode === "custom" && Array.isArray(tl.active_question_ids) && tl.active_question_ids.length) {
        state.questionSelection.selected_questions = [...tl.active_question_ids];
        renderQuestionNavigator();
        renderExportScopeBanner();
      }
      // Deep links skip the "Where to start?" modal for this note
      state.skipLaunchPromptForKey = getNoteSignature(rawText);

      const firstStart = tl.active_questions?.[0]?.start_event_index;
      if (typeof firstStart === "number" && firstStart >= 0) {
        state.currentIndex = firstStart;
        state.currentQuestionId = tl.active_questions[0].question_id;
        updatePlayerVisuals();
        renderPlayerQuestionBar();
      }
    }
  }

  // 4. Route to requested tab
  const hasPlaybackIntent = Boolean(note || sample || mode || start || queue || jump || blind || autoplay);
  const targetTab = tab || (hasPlaybackIntent ? "study" : "prepare");
  switchTab(targetTab);

  // 5. Optional direct jump target
  if (jump && state.allQuestions.length) {
    await jumpToQuestion(jump, Boolean(autoplay));
  } else if (autoplay && tl) {
    startOrResume();
  }

  // 6. Optional Blind Touch Pad launch
  if (blind) {
    renderPlayerQuestionBar();
    $("blindOverlay").classList.add("open");
    acquireWakeLock();
  }

  pushRemoteState(true);
  return true;
}

async function handleDeepLinkParams() {
  const params = new URLSearchParams(window.location.search);
  const note = params.get("note") || "";
  const sample = params.get("sample") || "";
  const mode = params.get("mode") || "";
  const start = params.get("start") || params.get("start_question") || "";
  const queue = params.get("queue") || params.get("expression") || "";
  const jump = params.get("jump") || "";
  const tab = params.get("tab") || "";
  const blind = params.get("blind") === "1" || params.get("blind") === "true";
  const autoplay = params.get("autoplay") === "1" || params.get("autoplay") === "true";

  const hasAnyParam = Boolean(note || sample || mode || start || queue || jump || tab || blind || autoplay);
  if (!hasAnyParam) return false;

  await applyDeepLinkConfig({ note, sample, mode, start, queue, jump, tab, blind, autoplay });
  return true;
}

// ── Tab 4: iPhone 17 & Apple Shortcuts Hub ───────────────────────────────────

function getEffectiveBaseUrl() {
  return (
    state.networkConfig.effective_phone_url ||
    $("phoneUrlText")?.textContent?.trim() ||
    window.location.origin
  ).replace(/\/+$/, "");
}

function refreshQrImages() {
  if (!navigator.onLine || (state.authEnabled && !state.authenticated)) return;
  const bust = `/api/network/qr?t=${Date.now()}`;
  if ($("phoneQrImg")) $("phoneQrImg").src = bust;
  if ($("iosQrImg")) $("iosQrImg").src = bust;
}

async function refreshNetworkConfig() {
  try {
    const res = await fetch("/api/network/config");
    if (!res.ok) return null;
    const cfg = await res.json();
    state.networkConfig = {
      lan_url: cfg.lan_url || "",
      public_base_url: cfg.public_base_url || "",
      effective_phone_url: cfg.effective_phone_url || cfg.lan_url || window.location.origin,
    };
    const eff = state.networkConfig.effective_phone_url;
    if ($("phoneUrlText")) $("phoneUrlText").textContent = eff;
    if ($("iosEffectiveUrlText")) $("iosEffectiveUrlText").textContent = eff;
    if ($("publicBaseUrlInput")) $("publicBaseUrlInput").value = state.networkConfig.public_base_url;
    if ($("networkConfigHint")) {
      $("networkConfigHint").textContent = state.networkConfig.public_base_url
        ? `Using custom anywhere URL · Local Wi-Fi LAN: ${state.networkConfig.lan_url}`
        : `Home Wi-Fi LAN: ${state.networkConfig.lan_url}. Add a Tailscale or Cloudflare URL below for cellular access anywhere.`;
    }
    return state.networkConfig;
  } catch (_) {
    return null;
  }
}

async function savePublicBaseUrl(urlValue) {
  try {
    const res = await fetch("/api/network/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ public_base_url: (urlValue || "").trim() }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to save custom server URL");
    }
    await refreshNetworkConfig();
    refreshQrImages();
    await loadIosHubData();
    showToast(urlValue.trim() ? "Custom server URL saved — QR & Shortcuts updated!" : "Reverted to local Wi-Fi LAN URL.");
  } catch (err) {
    showToast(err.message);
  }
}

function populateShortcutBuilderSources() {
  const sel = $("iosBuilderSource");
  if (!sel) return;
  const prev = sel.value;

  const opts = [];
  if (state.iosLibraryItems.length) {
    opts.push(
      `<optgroup label="Saved Study Library">${state.iosLibraryItems
        .map((item) => {
          const qInfo = item.total_questions ? ` (${item.total_questions} Qs)` : "";
          return `<option value="note:${escapeHtml(item.id)}">📚 ${escapeHtml(item.title)}${qInfo}</option>`;
        })
        .join("")}</optgroup>`
    );
  }
  if (state.samples.length) {
    opts.push(
      `<optgroup label="Built-in Study Samples">${state.samples
        .map((s) => `<option value="sample:${escapeHtml(s.id)}">✨ ${escapeHtml(s.title)}</option>`)
        .join("")}</optgroup>`
    );
  }

  sel.innerHTML = opts.join("");
  if (prev && [...sel.options].some((o) => o.value === prev)) {
    sel.value = prev;
  } else if ([...sel.options].some((o) => o.value === "sample:multi_question_set")) {
    sel.value = "sample:multi_question_set";
  }
  updateShortcutUrlBuilder();
}

function getShortcutBuilderConfig() {
  const source = $("iosBuilderSource")?.value || "sample:multi_question_set";
  const mode = $("iosBuilderMode")?.value || "all";
  const qVal = ($("iosBuilderQInput")?.value || "").trim();
  const autoplay = Boolean($("iosBuilderAutoplay")?.checked);
  const blind = Boolean($("iosBuilderBlind")?.checked);

  let note = "";
  let sample = "";
  if (source.startsWith("note:")) note = source.slice(5);
  else if (source.startsWith("sample:")) sample = source.slice(7);

  return {
    note,
    sample,
    mode,
    start: mode === "from" ? qVal || "3" : "",
    queue: mode === "custom" ? qVal || "5,7,13" : "",
    tab: "study",
    blind,
    autoplay,
  };
}

function updateShortcutUrlBuilder() {
  const mode = $("iosBuilderMode")?.value || "all";
  const qField = $("iosBuilderQField");
  const qLabel = $("iosBuilderQLabel");
  const qInput = $("iosBuilderQInput");

  if (qField) {
    if (mode === "all") {
      qField.style.opacity = "0.55";
      if (qLabel) qLabel.textContent = "Starting Q# / Queue (optional)";
      if (qInput) qInput.disabled = true;
    } else if (mode === "from") {
      qField.style.opacity = "1";
      if (qLabel) qLabel.textContent = "Start From Q# (e.g. 3 or 13)";
      if (qInput) {
        qInput.disabled = false;
        qInput.placeholder = "e.g. 3 or 13 or १३";
      }
    } else {
      qField.style.opacity = "1";
      if (qLabel) qLabel.textContent = "Custom Queue (e.g. 5, 7, 13)";
      if (qInput) {
        qInput.disabled = false;
        qInput.placeholder = "e.g. 5, 7, 13 or 3-6, 13";
      }
    }
  }

  const cfg = getShortcutBuilderConfig();
  const base = getEffectiveBaseUrl();
  const qp = new URLSearchParams();
  if (cfg.note) qp.set("note", cfg.note);
  else if (cfg.sample) qp.set("sample", cfg.sample);
  qp.set("mode", cfg.mode);
  if (cfg.mode === "from" && cfg.start) qp.set("start", cfg.start);
  if (cfg.mode === "custom" && cfg.queue) qp.set("queue", cfg.queue);
  qp.set("tab", "study");
  if (cfg.blind) qp.set("blind", "1");
  if (cfg.autoplay) qp.set("autoplay", "1");
  if (state.authEnabled && state.shortcutToken) {
    qp.set("token", state.shortcutToken);
  }

  const fullUrl = `${base}/?${qp.toString()}`;
  if ($("iosGeneratedUrl")) $("iosGeneratedUrl").textContent = fullUrl;
  return fullUrl;
}

async function testRemoteRecipe(recipe) {
  if (!recipe || !recipe.test_action) return;
  try {
    const body = { action: recipe.test_action, ...(recipe.test_payload || {}) };
    const res = await fetch("/api/remote/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || "Remote command failed");
    }
    const data = await res.json();
    showToast(`⚡ ${data.spoken_confirmation || "Command sent!"} (${data.delivered_to} connected)`);
  } catch (err) {
    showToast(err.message);
  }
}

function renderIosRecipes(recipes) {
  const grid = $("iosRecipesGrid");
  if (!grid) return;
  state.iosRecipes = recipes || [];
  if ($("iosRecipesCountBadge")) {
    $("iosRecipesCountBadge").textContent = `${state.iosRecipes.length} recipes`;
  }

  if (!state.iosRecipes.length) {
    grid.innerHTML = `<div style="color:var(--text-dim);font-size:0.84rem;">No Shortcut recipes available.</div>`;
    return;
  }

  grid.innerHTML = state.iosRecipes
    .map((r, idx) => {
      const method = String(r.method || "GET").toUpperCase();
      const methodCls = method === "POST" ? "method-post" : "method-get";
      const urlToShow = r.url || "";
      const bodyPreview = r.body
        ? `<div class="recipe-body-preview">${escapeHtml(r.body)}</div>`
        : "";
      const hintLine = r.params_hint
        ? `<div class="ios-sub-hint" style="font-size:0.74rem;">${escapeHtml(r.params_hint)}</div>`
        : "";
      const stepsHtml = Array.isArray(r.steps) && r.steps.length
        ? `<details class="recipe-steps">
             <summary><span>📋 3-Step Apple Shortcuts Setup</span><span style="color:var(--amber);font-size:0.74rem;">Expand ▾</span></summary>
             <ol>${r.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>
           </details>`
        : "";

      return `
        <div class="recipe-card" data-recipe-idx="${idx}">
          <div class="recipe-header">
            <div class="recipe-title">${escapeHtml(r.icon || "⚡")} ${escapeHtml(r.title || "Shortcut")}</div>
            <span class="badge">${escapeHtml(r.category || "ios")}</span>
          </div>
          <div class="recipe-desc">${escapeHtml(r.description || "")}</div>
          <div class="recipe-endpoint-row">
            <span class="recipe-method ${methodCls}">${escapeHtml(method)}</span>
            <span>${escapeHtml(urlToShow)}</span>
          </div>
          ${hintLine}
          ${bodyPreview}
          <div class="recipe-actions">
            <button type="button" class="btn btn-sm btn-primary" data-copy-recipe-url="${idx}">📋 Copy URL</button>
            ${r.body ? `<button type="button" class="btn btn-sm" data-copy-recipe-body="${idx}">📋 Copy Body</button>` : ""}
            ${r.testable ? `<button type="button" class="btn btn-sm btn-teal" data-test-recipe="${idx}">⚡ Test Command Now</button>` : ""}
          </div>
          ${stepsHtml}
        </div>`;
    })
    .join("");

  grid.querySelectorAll("[data-copy-recipe-url]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = state.iosRecipes[parseInt(btn.dataset.copyRecipeUrl, 10)];
      if (r?.url) copyToClipboard(r.url, `Copied ${r.title} URL!`);
    });
  });

  grid.querySelectorAll("[data-copy-recipe-body]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = state.iosRecipes[parseInt(btn.dataset.copyRecipeBody, 10)];
      if (r?.body) copyToClipboard(r.body, "Copied request body!");
    });
  });

  grid.querySelectorAll("[data-test-recipe]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = state.iosRecipes[parseInt(btn.dataset.testRecipe, 10)];
      if (r) testRemoteRecipe(r);
    });
  });
}

async function loadIosHubData() {
  updateAuthAndTokenUI();
  if (!navigator.onLine || (state.authEnabled && !state.authenticated)) {
    populateShortcutBuilderSources();
    return;
  }
  try {
    refreshQrImages();
    const [, recRes, menuRes] = await Promise.all([
      refreshNetworkConfig(),
      fetch("/api/ios/recipes"),
      fetch("/api/ios/library/menu"),
    ]);

    if (recRes.status === 401 || menuRes.status === 401) {
      handleUnauthorizedResponse();
      return;
    }
    if (recRes.ok) {
      const recData = await recRes.json();
      renderIosRecipes(recData.recipes || []);
    }
    if (menuRes.ok) {
      const menuData = await menuRes.json();
      state.iosLibraryItems = menuData.items || [];
    }
    populateShortcutBuilderSources();
  } catch (_) {
    populateShortcutBuilderSources();
  }
}

function bindIosHubUI() {
  $("btnCopyIosUrl")?.addEventListener("click", () => {
    copyToClipboard(getEffectiveBaseUrl(), "Copied iPhone server URL!");
  });
  $("btnRefreshIosHub")?.addEventListener("click", async () => {
    refreshQrImages();
    await loadIosHubData();
    showToast("Refreshed iPhone Shortcuts Hub!");
  });
  $("btnSavePublicUrl")?.addEventListener("click", () => {
    savePublicBaseUrl($("publicBaseUrlInput").value);
  });
  $("publicBaseUrlInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      savePublicBaseUrl($("publicBaseUrlInput").value);
    }
  });
  $("btnResetPublicUrl")?.addEventListener("click", () => {
    $("publicBaseUrlInput").value = "";
    savePublicBaseUrl("");
  });

  ["iosBuilderSource", "iosBuilderMode", "iosBuilderAutoplay", "iosBuilderBlind"].forEach((id) => {
    $(id)?.addEventListener("change", updateShortcutUrlBuilder);
  });
  $("iosBuilderQInput")?.addEventListener("input", updateShortcutUrlBuilder);

  $("btnCopyBuilderUrl")?.addEventListener("click", () => {
    const url = updateShortcutUrlBuilder();
    copyToClipboard(url, "Copied Apple Shortcut deep-link URL!");
  });
  $("btnTestBuilderUrl")?.addEventListener("click", async () => {
    unlockMobileAudio();
    const cfg = getShortcutBuilderConfig();
    await applyDeepLinkConfig(cfg);
    showToast("Launched Shortcut configuration!");
  });

  $("btnReloadRecipes")?.addEventListener("click", async () => {
    await loadIosHubData();
    showToast("Reloaded Apple Shortcuts recipes!");
  });

  $("autoplayTapBanner")?.addEventListener("click", () => {
    unlockMobileAudio();
    hideAutoplayTapBanner();
    startOrResume();
  });

  // Restore Wake Lock & SSE connection when returning to foreground on iPhone 17
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (state.isPlaying || $("blindOverlay")?.classList.contains("open")) {
        acquireWakeLock();
      }
      if (navigator.onLine && !state.remoteConnected && (!state.authEnabled || state.authenticated)) {
        connectRemoteStream();
      }
    }
  });
}

// ── Phase 7: Personal PIN Auth, Zero-Signal School Packs (IndexedDB + Cache Storage) & Offline Q-Jump ──

function simpleTextHash(str) {
  let h = 2166136261;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function openOfflineDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(OFFLINE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
        db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open offline DB"));
  });
}

async function saveOfflinePackToDB(pack) {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
    tx.objectStore(OFFLINE_STORE_NAME).put(pack);
    tx.oncomplete = () => resolve(pack);
    tx.onerror = () => reject(tx.error || new Error("Failed to save offline pack"));
  });
}

async function loadOfflinePacksFromDB() {
  try {
    const db = await openOfflineDB();
    const packs = await new Promise((resolve, reject) => {
      const tx = db.transaction(OFFLINE_STORE_NAME, "readonly");
      const req = tx.objectStore(OFFLINE_STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    packs.sort((a, b) => String(b.packed_at || "").localeCompare(String(a.packed_at || "")));
    state.offlinePacks = packs;
    refreshActiveOfflinePackUI();
    return packs;
  } catch (_) {
    state.offlinePacks = [];
    return [];
  }
}

async function deleteOfflinePackFromDB(packId) {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, "readwrite");
    tx.objectStore(OFFLINE_STORE_NAME).delete(packId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error("Failed to delete offline pack"));
  });
}

function findMatchingOfflinePackForText(rawText, noteId = null) {
  const packs = state.offlinePacks || [];
  if (!packs.length) return null;
  if (noteId) {
    const byId = packs.find((p) => p.id === noteId);
    if (byId) return byId;
  }
  const trimmed = (rawText || "").trim();
  if (!trimmed) return null;
  const sig = getNoteSignature(trimmed);
  return packs.find((p) => p.text_signature === sig || (p.raw_text || "").trim() === trimmed) || null;
}

function refreshActiveOfflinePackUI() {
  const rawText = $("rawText")?.value?.trim() || "";
  const matched = findMatchingOfflinePackForText(rawText, state.currentNoteId);
  state.activeOfflinePack = matched;

  const readyBar = $("offlinePackReadyBar");
  const packMeta = $("offlinePackMeta");
  const tab3Info = $("tab3OfflinePackInfo");

  if (matched) {
    if (readyBar) readyBar.style.display = "flex";
    const qCount = matched.timeline?.all_questions?.length || 0;
    const qPart = qCount >= 2 ? `${qCount} Qs · ` : "";
    const qualPart = matched.settings?.audio_quality === "low_data" ? "48kbps · " : "";
    const summary = `${qPart}${matched.clip_count || 0} clips · ${qualPart}${formatBytes(matched.total_bytes || 0)} stored locally`;
    if (packMeta) packMeta.textContent = summary;
    if (tab3Info) tab3Info.textContent = `🎒 Offline Ready (${summary}) — works with 0 signal & instant Q-jumps!`;
  } else {
    if (readyBar) readyBar.style.display = "none";
    if (tab3Info) {
      tab3Info.textContent =
        "Save all questions locally inside StudyWhisper for offline Q11→Q6 jumping, pause speed & Blind Touch Pad with zero signal.";
    }
  }
}

function evaluateExpressionLocally(expression, available) {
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

  let work = normalizeDigits(raw)
    .replace(/[–—−]/g, "-")
    .replace(/[;।،]/g, ",")
    .replace(/\b(?:from|start(?:ing)?(?:\s+(?:at|from))?)\s+(?:q\.?\s*no\.?\s*|q\.?\s*|question\s+)?(\d+[a-z]?)/gi, "$1+");

  const tokens = work.split(/[,\s]+/).map((t) => t.trim()).filter(Boolean);
  const matched = [];
  const seen = new Set();
  const invalid = [];

  const addQ = (q) => {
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
    const single = findQuestionByQuery(tok, available);
    if (single) addQ(single);
    else invalid.push(tok);
  }

  return {
    total_questions: available.length,
    questions: available,
    matched_question_ids: matched.map((q) => q.question_id),
    matched_labels: matched.map((q) =>
      q.language === "ne" && q.number_label ? `प्रश्न ${q.number_label}` : formatQTag(q)
    ),
    invalid_tokens: invalid,
  };
}

function buildTimelineLocallyFromPack(pack, selection) {
  const fullTl = pack.timeline;
  const fullQuestions = fullTl.all_questions || [];
  const fullEvents = fullTl.events || [];
  const sel = selection || { mode: "all", include_preamble: true };

  if (!fullQuestions.length) {
    return { ...fullTl };
  }

  let chosenQs = [];
  if (sel.mode === "from") {
    const anchor = findQuestionByQuery(sel.start_question, fullQuestions) || fullQuestions[0];
    const startIdx = Math.max(0, fullQuestions.findIndex((q) => q.question_id === anchor.question_id));
    chosenQs = fullQuestions.slice(startIdx);
  } else if (sel.mode === "custom") {
    if ((sel.expression || "").trim()) {
      const parsed = evaluateExpressionLocally(sel.expression, fullQuestions);
      const byId = new Map(fullQuestions.map((q) => [q.question_id, q]));
      chosenQs = parsed.matched_question_ids.map((id) => byId.get(id)).filter(Boolean);
    } else if (Array.isArray(sel.selected_questions) && sel.selected_questions.length) {
      const byId = new Map(fullQuestions.map((q) => [q.question_id, q]));
      for (const qid of sel.selected_questions) {
        const entry = byId.get(qid) || findQuestionByQuery(qid, fullQuestions);
        if (entry && !chosenQs.some((x) => x.question_id === entry.question_id)) {
          chosenQs.push(entry);
        }
      }
    }
    if (!chosenQs.length) chosenQs = [...fullQuestions];
  } else {
    chosenQs = [...fullQuestions];
  }

  const newEvents = [];
  const firstQStart = fullQuestions[0]?.start_event_index ?? 0;
  if (sel.include_preamble !== false && firstQStart > 0) {
    for (let i = 0; i < firstQStart && i < fullEvents.length; i++) {
      if (!fullEvents[i].question_id) {
        newEvents.push({ ...fullEvents[i], index: newEvents.length });
      }
    }
  }

  const activeQuestions = [];
  const activeBoundsById = new Map();

  for (const q of chosenQs) {
    const qEvs = fullEvents.filter((ev) => ev.question_id === q.question_id);
    if (!qEvs.length) continue;
    const startIdx = newEvents.length;
    for (const ev of qEvs) {
      newEvents.push({ ...ev, index: newEvents.length });
    }
    const endIdx = newEvents.length - 1;
    const updatedQ = { ...q, start_event_index: startIdx, end_event_index: endIdx };
    activeQuestions.push(updatedQ);
    activeBoundsById.set(q.question_id, updatedQ);
  }

  const updatedAllQuestions = fullQuestions.map((q) => {
    const active = activeBoundsById.get(q.question_id);
    if (active) return { ...active };
    return { ...q, start_event_index: -1, end_event_index: -1 };
  });

  const chunkCount = newEvents.filter((ev) => ev.kind === "chunk").length;
  const estTotalSec = activeQuestions.reduce((acc, q) => acc + (q.estimated_sec || 0), 0);

  return {
    ...fullTl,
    events: newEvents,
    chunk_count: chunkCount || fullTl.chunk_count,
    estimated_total_sec: estTotalSec > 0 ? estTotalSec : fullTl.estimated_total_sec,
    all_questions: updatedAllQuestions,
    active_questions: activeQuestions,
    active_question_ids: activeQuestions.map((q) => q.question_id),
  };
}

async function packNoteForSchool(overrideNote = null) {
  if (state.isPackingOffline) {
    showToast("Already packing a note for school...");
    return null;
  }
  if (!navigator.onLine) {
    showToast("Connect to Wi-Fi or cellular once to pack a note for offline school study.");
    return null;
  }

  const rawText = (overrideNote ? overrideNote.raw_text : $("rawText").value).trim();
  if (!rawText) {
    showToast("Paste or load a Q&A note first.");
    return null;
  }
  const title =
    (overrideNote ? overrideNote.title : $("noteTitle").value.trim()) ||
    rawText.split("\n")[0].slice(0, 60) ||
    "School Study Pack";
  const packId =
    (overrideNote && overrideNote.id) ||
    state.currentNoteId ||
    `pack_${simpleTextHash(rawText)}`;

  const uiSettings = getSettingsFromUI();
  const chosenQualityMode = $("audioQualityMode")?.value || "auto";
  // Auto uses compact 48kbps for school packing so 15-Q sets stay fast & lightweight; explicit Standard respected
  const packQuality = chosenQualityMode === "standard" ? "standard" : "low_data";
  const packSettings = {
    ...uiSettings,
    audio_quality: packQuality,
    // Always pack the FULL "all" timeline so EVERY Q1..Q15 is available for offline Q11->Q6 jumps!
    question_selection: {
      mode: "all",
      start_question: null,
      selected_questions: [],
      expression: "",
      include_preamble: true,
    },
  };

  state.isPackingOffline = true;
  if ($("btnPackForSchool")) $("btnPackForSchool").disabled = true;
  if ($("btnPackForSchoolTab3")) $("btnPackForSchoolTab3").disabled = true;

  const progressBox = $("packProgressBox");
  const progressMsg = $("packProgressMsg");
  const progressPct = $("packProgressPct");
  const progressFill = $("packProgressFill");
  if (progressBox) progressBox.style.display = "block";
  if (progressMsg) progressMsg.textContent = "Synthesizing unique audio clips on server...";
  if (progressPct) progressPct.textContent = "5%";
  if (progressFill) progressFill.style.width = "5%";

  try {
    const [tlRes, packRes] = await Promise.all([
      fetch("/api/timeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: rawText, settings: packSettings }),
      }),
      fetch("/api/audio/prepare-pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: rawText, settings: packSettings }),
      }),
    ]);

    if (tlRes.status === 401 || packRes.status === 401) {
      handleUnauthorizedResponse();
      throw new Error("Authentication required");
    }
    if (!tlRes.ok) {
      const err = await tlRes.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to build full timeline for offline pack");
    }
    if (!packRes.ok) {
      const err = await packRes.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to prepare school audio pack");
    }

    const fullTimeline = await tlRes.json();
    const manifest = await packRes.json();
    const clips = manifest.clips || [];

    if (typeof caches === "undefined") {
      throw new Error("Browser Cache Storage is unavailable in this context.");
    }
    const cache = await caches.open(OFFLINE_AUDIO_CACHE);

    let done = 0;
    let downloadedBytes = 0;
    const total = clips.length;
    const concurrency = 4;
    let cursor = 0;

    const updateProgress = () => {
      const pct = total > 0 ? Math.min(99, Math.max(10, Math.round((done / total) * 100))) : 100;
      if (progressMsg) {
        progressMsg.textContent = `Packing ${done} / ${total} unique clips... ${formatBytes(downloadedBytes)}`;
      }
      if (progressPct) progressPct.textContent = `${pct}%`;
      if (progressFill) progressFill.style.width = `${pct}%`;
    };
    updateProgress();

    const worker = async () => {
      while (cursor < clips.length) {
        const clip = clips[cursor++];
        const cacheUrl = offlineAudioCacheUrl(clip.audio_key);
        const existing = await cache.match(cacheUrl);
        if (existing) {
          downloadedBytes += clip.size_bytes || 0;
          done++;
          updateProgress();
          continue;
        }
        const clipResp = await fetch(clip.url);
        if (clipResp.status === 401) {
          handleUnauthorizedResponse();
          throw new Error("Authentication required");
        }
        if (!clipResp.ok) {
          throw new Error(`Failed to download clip ${clip.clip_name}`);
        }
        const blob = await clipResp.blob();
        downloadedBytes += blob.size || clip.size_bytes || 0;
        const cleanResp = new Response(blob, {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        });
        await cache.put(cacheUrl, cleanResp);
        done++;
        updateProgress();
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, clips.length)) }, () => worker());
    await Promise.all(workers);

    const savedPack = {
      id: packId,
      title,
      raw_text: rawText,
      text_signature: getNoteSignature(rawText),
      language: fullTimeline.document?.primary_language || "en",
      timeline: fullTimeline,
      settings: packSettings,
      packed_at: new Date().toISOString(),
      clip_count: clips.length,
      total_bytes: downloadedBytes || manifest.total_bytes || 0,
      clip_keys: clips.map((c) => c.audio_key),
    };

    await saveOfflinePackToDB(savedPack);
    await loadOfflinePacksFromDB();

    if (progressMsg) {
      progressMsg.textContent = `🎒 Packed ${clips.length} clips (${formatBytes(savedPack.total_bytes)}) — ready for 0-signal school study!`;
    }
    if (progressPct) progressPct.textContent = "100%";
    if (progressFill) progressFill.style.width = "100%";
    setTimeout(() => {
      if (progressBox) progressBox.style.display = "none";
    }, 2400);

    // If packing the currently open note, refresh active timeline events so they carry latest audio_key values
    if (!overrideNote && rawText === $("rawText").value.trim()) {
      const sliced = buildTimelineLocallyFromPack(savedPack, getNormalizedQuestionSelection());
      applyBuiltTimelineToState(sliced, rawText, false, { keepCompleted: true }, true, false);
    }

    showToast(`🎒 Offline Ready! Packed ${clips.length} clips (${formatBytes(savedPack.total_bytes)})`);
    return savedPack;
  } catch (err) {
    if (progressMsg) progressMsg.textContent = err.message || "Offline pack failed";
    showToast(err.message || "Failed to pack note for offline study");
    return null;
  } finally {
    state.isPackingOffline = false;
    if ($("btnPackForSchool")) $("btnPackForSchool").disabled = false;
    if ($("btnPackForSchoolTab3")) $("btnPackForSchoolTab3").disabled = false;
  }
}

async function removeOfflinePack(packId) {
  const target = state.offlinePacks.find((p) => p.id === packId);
  if (!target) return;
  try {
    await deleteOfflinePackFromDB(packId);
    const remaining = await loadOfflinePacksFromDB();
    // Preserve shared clip keys still referenced by other packed notes
    const stillUsedKeys = new Set();
    for (const p of remaining) {
      for (const k of p.clip_keys || []) stillUsedKeys.add(k);
    }
    if (typeof caches !== "undefined") {
      const cache = await caches.open(OFFLINE_AUDIO_CACHE);
      for (const key of target.clip_keys || []) {
        if (!stillUsedKeys.has(key)) {
          await cache.delete(offlineAudioCacheUrl(key)).catch(() => {});
        }
      }
    }
    refreshActiveOfflinePackUI();
    renderOfflinePacksListInModal();
    showToast(`Removed offline pack "${target.title}"`);
  } catch (err) {
    showToast(err.message || "Could not remove offline pack");
  }
}

function loadOfflinePack(pack, switchToStudy = false) {
  if (!pack || !pack.timeline) return;
  state.currentNoteId = pack.id;
  state.activeOfflinePack = pack;
  resetQuestionSelection(true);
  $("noteTitle").value = pack.title || "";
  $("exportTitle").value = pack.title || "";
  $("rawText").value = pack.raw_text || "";

  const localTl = buildTimelineLocallyFromPack(pack, getNormalizedQuestionSelection());
  applyBuiltTimelineToState(localTl, pack.raw_text || "", true, {}, true, true);
  $("libraryModal")?.classList.remove("open");

  if (switchToStudy) {
    switchTab("study");
  }
  showToast(`🎒 Loaded offline pack "${pack.title}"`);
}

function renderOfflinePacksListInModal() {
  const listEl = $("offlinePacksList");
  const countBadge = $("offlinePacksTotalBadge");
  if (!listEl) return;

  const packs = state.offlinePacks || [];
  const totalBytes = packs.reduce((acc, p) => acc + (p.total_bytes || 0), 0);
  if (countBadge) {
    countBadge.textContent = packs.length
      ? `${packs.length} packed · ${formatBytes(totalBytes)}`
      : "0 packed";
  }

  if (!packs.length) {
    listEl.innerHTML = `<div style="color:var(--text-dim);font-size:0.8rem;">No notes packed for offline school study yet. Click "🎒 Pack for School (Offline)" on any note.</div>`;
    return;
  }

  listEl.innerHTML = packs
    .map((p) => {
      const qCount = p.timeline?.all_questions?.length || 0;
      const qStr = qCount >= 2 ? `${qCount} Qs · ` : "";
      const qual = p.settings?.audio_quality === "low_data" ? "48kbps · " : "";
      return `
        <div class="list-row">
          <div class="list-row-info">
            <div class="list-row-title">🎒 ${escapeHtml(p.title)}</div>
            <div class="list-row-sub">${qStr}${p.clip_count || 0} clips · ${qual}${formatBytes(p.total_bytes || 0)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-teal" data-open-pack="${escapeHtml(p.id)}">▶ Study Offline</button>
            <button type="button" class="btn btn-sm btn-danger" data-remove-pack="${escapeHtml(p.id)}" title="Remove Offline Pack">🗑</button>
          </div>
        </div>`;
    })
    .join("");

  listEl.querySelectorAll("[data-open-pack]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pack = state.offlinePacks.find((x) => x.id === btn.dataset.openPack);
      if (pack) loadOfflinePack(pack, true);
    });
  });

  listEl.querySelectorAll("[data-remove-pack]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removeOfflinePack(btn.dataset.removePack);
    });
  });
}

function updateOnlineOfflineUI() {
  const online = navigator.onLine !== false;
  const banner = $("offlineStatusBanner");
  if (banner) {
    banner.style.display = online ? "none" : "flex";
  }
  if (!online) {
    if (state.remoteEventSource) {
      try {
        state.remoteEventSource.close();
      } catch (_) {}
      state.remoteEventSource = null;
    }
    clearTimeout(state.remoteReconnectTimer);
    setRemoteStatusUI(false);
    if ($("playerRemotePill")) {
      $("playerRemotePill").textContent = "✈️ Offline Pack";
      $("playerRemotePill").className = "badge badge-teal remote-pill";
    }
  } else if (state.appBooted && (!state.authEnabled || state.authenticated)) {
    connectRemoteStream();
  }
}

// ── Personal PIN Lock Screen & Shortcut Token Auth ───────────────────────────

function updateAuthAndTokenUI() {
  const lockBtn = $("btnLockApp");
  if (lockBtn) {
    lockBtn.style.display = state.authEnabled && state.authenticated ? "inline-flex" : "none";
  }

  const tokenRow = $("iosTokenRow");
  const tokenPill = $("iosShortcutTokenPill");
  if (tokenRow && tokenPill) {
    if (state.shortcutToken) {
      tokenRow.style.display = "block";
      tokenPill.textContent = state.shortcutToken;
    } else {
      tokenRow.style.display = "none";
      tokenPill.textContent = "";
    }
  }
  updateShortcutUrlBuilder();
}

function showPinLockOverlay(errorText = "") {
  const overlay = $("pinLockOverlay");
  if (!overlay) return;
  $("pinErrorMsg").textContent = errorText || "";
  overlay.classList.add("open");
  setTimeout(() => {
    try {
      $("pinInput").focus();
    } catch (_) {}
  }, 40);
}

function hidePinLockOverlay() {
  $("pinLockOverlay")?.classList.remove("open");
  if ($("pinInput")) $("pinInput").value = "";
  if ($("pinErrorMsg")) $("pinErrorMsg").textContent = "";
}

function handleUnauthorizedResponse() {
  if (!state.authEnabled) state.authEnabled = true;
  state.authenticated = false;
  state.shortcutToken = "";
  stopPlayback();
  if (state.remoteEventSource) {
    try {
      state.remoteEventSource.close();
    } catch (_) {}
    state.remoteEventSource = null;
  }
  updateAuthAndTokenUI();
  showPinLockOverlay("Session locked — enter your PIN to continue.");
}

async function submitPinLogin(e) {
  if (e) e.preventDefault();
  const pinInput = $("pinInput");
  const errEl = $("pinErrorMsg");
  const btn = $("btnPinUnlock");
  const card = document.querySelector(".pin-lock-card");

  const pin = (pinInput?.value || "").trim();
  if (!pin) {
    errEl.textContent = "Please enter your PIN.";
    pinInput?.focus();
    return;
  }

  if (btn) btn.disabled = true;
  errEl.textContent = "";

  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      errEl.textContent = data.detail || (res.status === 429 ? "Too many attempts. Wait 1 minute." : "Incorrect PIN. Please try again.");
      if (card) {
        card.classList.remove("shake");
        void card.offsetWidth;
        card.classList.add("shake");
      }
      if (pinInput) {
        pinInput.value = "";
        pinInput.focus();
      }
      return;
    }

    state.authenticated = true;
    state.shortcutToken = data.shortcut_token || "";
    hidePinLockOverlay();
    updateAuthAndTokenUI();
    showToast("🔓 Unlocked StudyWhisper!");
    await bootAuthenticatedApp();
  } catch (_) {
    errEl.textContent = "Could not reach server. Check your connection.";
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function lockAndLogout() {
  stopPlayback();
  if (state.remoteEventSource) {
    try {
      state.remoteEventSource.close();
    } catch (_) {}
    state.remoteEventSource = null;
  }
  clearTimeout(state.remoteReconnectTimer);
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch (_) {}
  state.authenticated = false;
  state.shortcutToken = "";
  updateAuthAndTokenUI();
  showPinLockOverlay("");
  showToast("🔒 StudyWhisper locked.");
}

async function bootAuthenticatedApp() {
  if (state.appBooted) {
    refreshQrImages();
    connectRemoteStream();
    await loadIosHubData();
    return;
  }
  state.appBooted = true;

  await refreshVoicesAndHealth();
  applyVoicePreferencesFromStorage();
  await refreshNetworkConfig();
  refreshQrImages();
  updateAuthAndTokenUI();
  connectRemoteStream();

  // Check for Apple Shortcut deep-link URL params first; otherwise auto-load Nepali sample
  const routed = await handleDeepLinkParams();
  if (!routed && state.samples.length && !$("rawText").value.trim()) {
    loadSample("nepali_marketing");
  }
}

async function bootOfflineOnlyApp() {
  state.appBooted = true;
  updateOnlineOfflineUI();
  await loadOfflinePacksFromDB();
  if (state.offlinePacks.length && !$("rawText").value.trim()) {
    loadOfflinePack(state.offlinePacks[0], false);
  }
}

function bindPhase7UI() {
  $("pinLockForm")?.addEventListener("submit", submitPinLogin);
  $("btnLockApp")?.addEventListener("click", lockAndLogout);

  $("btnCopyShortcutToken")?.addEventListener("click", () => {
    if (state.shortcutToken) {
      copyToClipboard(state.shortcutToken, "Copied Apple Shortcut token!");
    }
  });

  $("btnPackForSchool")?.addEventListener("click", () => packNoteForSchool(null));
  $("btnPackForSchoolTab3")?.addEventListener("click", () => packNoteForSchool(null));
  $("btnRemoveCurrentPack")?.addEventListener("click", () => {
    if (state.activeOfflinePack) {
      removeOfflinePack(state.activeOfflinePack.id);
    }
  });
  $("btnOfflineOpenPacks")?.addEventListener("click", openLibraryModal);

  $("audioQualityMode")?.addEventListener("change", () => {
    updateEffectiveQualityBadge();
    invalidateAudioCache();
    savePreferencesToStorage();
  });
  $("autoFailover")?.addEventListener("change", () => {
    savePreferencesToStorage();
  });

  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn && conn.addEventListener) {
    conn.addEventListener("change", updateEffectiveQualityBadge);
  }

  window.addEventListener("online", async () => {
    updateOnlineOfflineUI();
    showToast("🌐 Back online!");
    if (!state.samples.length && (!state.authEnabled || state.authenticated)) {
      try {
        await refreshVoicesAndHealth();
        applyVoicePreferencesFromStorage();
        await refreshNetworkConfig();
        refreshQrImages();
      } catch (_) {}
    }
  });

  window.addEventListener("offline", () => {
    updateOnlineOfflineUI();
    showToast("✈️ Offline Mode — studying seamlessly from School Packs");
  });
}

// ── Event Binding & Initialization ───────────────────────────────────────────

function bindQuestionNavigatorUI() {
  // Mode tabs
  document.querySelectorAll(".q-mode-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.qmode;
      if (state.questionSelection.mode === mode) return;
      state.questionSelection.mode = mode;
      if (mode === "from" && !state.questionSelection.start_question && state.allQuestions.length) {
        state.questionSelection.start_question = state.allQuestions[0].canonical_number;
      }
      renderQuestionNavigator();
      if (mode === "all" || mode === "from") {
        buildTimeline(true);
      } else if (
        mode === "custom" &&
        (state.questionSelection.selected_questions.length || state.questionSelection.expression)
      ) {
        buildTimeline(true);
      }
    });
  });

  // Start From Q# search & dropdown
  $("qFromSearch").addEventListener("input", () => {
    renderFromQuestionControls();
  });
  $("qFromSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const q = findQuestionByQuery($("qFromSearch").value, state.allQuestions);
      if (q) {
        state.questionSelection.mode = "from";
        state.questionSelection.start_question = q.canonical_number;
        state.questionSelection.expression = "";
        renderQuestionNavigator();
        buildTimeline(true);
        showToast(`Starting from ${formatQTag(q)} → end`);
      } else {
        showToast(`Question "${$("qFromSearch").value}" not found.`);
      }
    }
  });
  $("qFromSelect").addEventListener("change", () => {
    state.questionSelection.mode = "from";
    state.questionSelection.start_question = $("qFromSelect").value;
    state.questionSelection.expression = "";
    renderQuestionNavigator();
    buildTimeline(true);
  });

  // Custom Queue smart expression input
  $("qCustomExprInput").addEventListener("input", () => {
    clearTimeout(state.customExprPreviewTimer);
    const expr = $("qCustomExprInput").value;
    state.customExprPreviewTimer = setTimeout(() => {
      previewCustomExpression(expr, $("qCustomFeedback"));
    }, 260);
  });
  $("qCustomExprInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyCustomExpressionFromInput(false);
    }
  });
  $("btnApplyCustomExpr").addEventListener("click", () => applyCustomExpressionFromInput(false));

  // Custom Queue quick actions
  $("btnQSelectAll").addEventListener("click", () => {
    state.questionSelection.mode = "custom";
    state.questionSelection.selected_questions = state.allQuestions.map((q) => q.question_id);
    state.questionSelection.expression = "";
    const formatted = state.allQuestions.map((q) => q.canonical_number).join(", ");
    $("qCustomExprInput").value = formatted;
    state.lastAppliedCustomInput = formatted;
    $("qCustomFeedback").innerHTML = `<span class="q-feedback-ok">✓ Selected all ${state.allQuestions.length} questions</span>`;
    renderQuestionNavigator();
    buildTimeline(true);
  });

  $("btnQClear").addEventListener("click", () => {
    state.questionSelection.mode = "custom";
    state.questionSelection.selected_questions = [];
    state.questionSelection.expression = "";
    $("qCustomExprInput").value = "";
    state.lastAppliedCustomInput = "";
    $("qCustomFeedback").innerHTML = `<span style="color:var(--text-dim);">Queue cleared — click chips or type e.g. 5, 7, 13.</span>`;
    renderQuestionNavigator();
  });

  $("btnQReverse").addEventListener("click", () => {
    state.questionSelection.mode = "custom";
    const base = state.questionSelection.selected_questions.length
      ? [...state.questionSelection.selected_questions]
      : state.allQuestions.map((q) => q.question_id);
    base.reverse();
    state.questionSelection.selected_questions = base;
    state.questionSelection.expression = "";
    const picked = getPreviewSelectedQuestions();
    const formatted = picked.map((q) => q.canonical_number).join(", ");
    $("qCustomExprInput").value = formatted;
    state.lastAppliedCustomInput = formatted;
    $("qCustomFeedback").innerHTML = `<span class="q-feedback-ok">✓ Reversed order: ${escapeHtml(formatQueueChain(picked, 10))}</span>`;
    renderQuestionNavigator();
    buildTimeline(true);
  });

  // Auto-detect questions when user pastes/edits raw notes
  $("rawText").addEventListener("input", () => {
    refreshActiveOfflinePackUI();
    clearTimeout(state.detectDebounceTimer);
    state.detectDebounceTimer = setTimeout(async () => {
      const text = $("rawText").value.trim();
      if (!text) {
        state.allQuestions = [];
        state.activeQuestions = [];
        renderQuestionNavigator();
        return;
      }
      if (!navigator.onLine) return;
      try {
        const data = await detectQuestionsFromServer("");
        state.allQuestions = data.questions || [];
        renderQuestionNavigator();
      } catch (_) {}
    }, 450);
  });

  // Launch Prompt Modal handlers
  $("btnCloseLaunchModal").addEventListener("click", () => $("launchPromptModal").classList.remove("open"));
  $("btnCancelLaunchModal").addEventListener("click", () => $("launchPromptModal").classList.remove("open"));

  $("btnLaunchOptionA").addEventListener("click", async () => {
    unlockMobileAudio();
    maybeRememberLaunchChoice();
    $("launchPromptModal").classList.remove("open");
    if (
      state.questionSelection.mode === "custom" &&
      !state.questionSelection.selected_questions.length &&
      !state.questionSelection.expression
    ) {
      state.questionSelection.mode = "all";
      await buildTimeline(true);
    }
    switchTab("study");
    startOrResume();
  });

  $("btnLaunchStartAllOverride").addEventListener("click", async () => {
    unlockMobileAudio();
    maybeRememberLaunchChoice();
    resetQuestionSelection(false);
    $("launchPromptModal").classList.remove("open");
    const tl = await buildTimeline(true);
    if (!tl) return;
    switchTab("study");
    state.currentIndex = 0;
    startOrResume();
  });

  $("launchFromInput").addEventListener("input", () => {
    const q = findQuestionByQuery($("launchFromInput").value, state.allQuestions);
    if (q) $("launchFromSelect").value = q.canonical_number;
  });

  const launchFromHandler = async () => {
    unlockMobileAudio();
    const typed = $("launchFromInput").value.trim();
    const query = typed || $("launchFromSelect").value;
    const target = findQuestionByQuery(query, state.allQuestions);
    if (!target) {
      showToast(`Question "${query}" not found.`);
      $("launchFromInput").focus();
      return;
    }
    maybeRememberLaunchChoice();
    state.questionSelection = {
      mode: "from",
      start_question: target.canonical_number,
      selected_questions: [],
      expression: "",
      include_preamble: true,
    };
    $("launchPromptModal").classList.remove("open");
    const tl = await buildTimeline(true);
    if (!tl) return;
    switchTab("study");
    const firstActiveStart = tl.active_questions?.[0]?.start_event_index;
    state.currentIndex = typeof firstActiveStart === "number" && firstActiveStart >= 0 ? firstActiveStart : 0;
    startOrResume();
    showToast(`Starting from ${formatQTag(target)} → end`);
  };

  $("btnLaunchFromStart").addEventListener("click", launchFromHandler);
  $("launchFromInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      launchFromHandler();
    }
  });

  $("launchCustomInput").addEventListener("input", () => {
    clearTimeout(state.launchCustomPreviewTimer);
    const expr = $("launchCustomInput").value;
    state.launchCustomPreviewTimer = setTimeout(async () => {
      const data = await previewCustomExpression(expr, $("launchCustomFeedback"));
      if (data && Array.isArray(data.matched_question_ids)) {
        state.launchModalCustomIds = [...data.matched_question_ids];
        renderLaunchCustomChips();
      }
    }, 240);
  });

  const launchCustomHandler = async () => {
    unlockMobileAudio();
    const expr = $("launchCustomInput").value.trim();
    if (expr) {
      const data = await previewCustomExpression(expr, $("launchCustomFeedback"));
      if (!data || !data.matched_question_ids || !data.matched_question_ids.length) {
        showToast(`No valid questions matched "${expr}". Try e.g. 5, 7, 13`);
        $("launchCustomInput").focus();
        return;
      }
      state.questionSelection = {
        mode: "custom",
        start_question: null,
        selected_questions: [...data.matched_question_ids],
        expression: expr,
        include_preamble: true,
      };
      $("qCustomExprInput").value = expr;
      state.lastAppliedCustomInput = expr;
    } else if (state.launchModalCustomIds.length) {
      state.questionSelection = {
        mode: "custom",
        start_question: null,
        selected_questions: [...state.launchModalCustomIds],
        expression: "",
        include_preamble: true,
      };
      const picked = getPreviewSelectedQuestions();
      const formatted = picked.map((q) => q.canonical_number).join(", ");
      $("qCustomExprInput").value = formatted;
      state.lastAppliedCustomInput = formatted;
    } else {
      showToast("Type questions like 5, 7, 13 or click chips first.");
      $("launchCustomInput").focus();
      return;
    }

    maybeRememberLaunchChoice();
    $("launchPromptModal").classList.remove("open");
    const tl = await buildTimeline(true);
    if (!tl) return;
    switchTab("study");
    const firstActiveStart = tl.active_questions?.[0]?.start_event_index;
    state.currentIndex = typeof firstActiveStart === "number" && firstActiveStart >= 0 ? firstActiveStart : 0;
    startOrResume();
  };

  $("btnLaunchCustomStart").addEventListener("click", launchCustomHandler);
  $("launchCustomInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      launchCustomHandler();
    }
  });

  // Tab 2 Live Question Bar & Instant Jump Modal handlers
  $("btnPrevQuestion").addEventListener("click", () => jumpToAdjacentQuestion(-1));
  $("btnNextQuestion").addEventListener("click", () => jumpToAdjacentQuestion(1));
  $("btnOpenJumpModal").addEventListener("click", openJumpQuestionModal);
  $("btnCloseJumpModal").addEventListener("click", () => $("jumpQuestionModal").classList.remove("open"));

  $("jumpQInput").addEventListener("input", () => {
    renderJumpQuestionList($("jumpQInput").value);
  });

  const executeJumpInput = () => {
    const q = $("jumpQInput").value.trim();
    if (!q) {
      showToast("Enter a question number like 6 or 13.");
      $("jumpQInput").focus();
      return;
    }
    jumpToQuestion(q, true);
  };

  $("btnJumpQGo").addEventListener("click", executeJumpInput);
  $("jumpQInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      executeJumpInput();
    }
  });

  // Tab 3 Export Scope quick edit button
  $("btnEditExportScope").addEventListener("click", () => {
    switchTab("prepare");
    setTimeout(() => {
      $("questionNavCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  });

  // Click backdrop to dismiss modals cleanly
  ["launchPromptModal", "jumpQuestionModal", "settingsModal", "libraryModal"].forEach((id) => {
    $(id).addEventListener("click", (e) => {
      if (e.target === $(id)) $(id).classList.remove("open");
    });
  });
}

function bindUI() {
  document.querySelectorAll(".nav-tab, .mobile-nav-item").forEach((b) => {
    b.addEventListener("click", () => switchTab(b.dataset.tab));
  });

  $("btnSampleMulti15").addEventListener("click", () => loadSample("multi_question_set"));
  $("btnSampleNe").addEventListener("click", () => loadSample("nepali_marketing"));
  $("btnSampleEn").addEventListener("click", () => loadSample("english_mis"));
  $("btnSampleShort").addEventListener("click", () => loadSample("short_bilingual"));

  $("btnBuildScript").addEventListener("click", async () => {
    if (state.questionSelection.mode === "custom") {
      const typed = $("qCustomExprInput").value.trim();
      if (typed && typed !== state.lastAppliedCustomInput) {
        const applied = await applyCustomExpressionFromInput(true);
        if (applied) return;
      }
    }
    buildTimeline(false);
  });

  $("btnStartStudy").addEventListener("click", async () => {
    unlockMobileAudio();
    const currentRaw = $("rawText").value.trim();
    if (!currentRaw) {
      showToast("Paste your Q&A notes first.");
      return;
    }
    if (state.questionSelection.mode === "custom") {
      const typed = $("qCustomExprInput").value.trim();
      if (typed && typed !== state.lastAppliedCustomInput) {
        await applyCustomExpressionFromInput(true);
      }
    }
    if (!state.timeline || currentRaw !== state.lastBuiltText) {
      const tl = await buildTimeline(true);
      if (!tl) return;
    }

    // Pop "Where Would You Like to Start?" Launch Prompt on multi-question sets
    if (
      state.allQuestions.length >= 2 &&
      state.skipLaunchPromptForKey !== getNoteSignature(currentRaw)
    ) {
      openLaunchPromptModal();
      return;
    }

    switchTab("study");
    startOrResume();
  });

  $("btnSaveNote").addEventListener("click", saveCurrentNote);

  $("writingSpeed").addEventListener("input", () => {
    const val = parseFloat($("writingSpeed").value);
    $("speedValLabel").textContent = speedLabel(val);
    updatePlayButtonUI();
    savePreferencesToStorage();
    pushRemoteState();
    if (state.timeline) renderTimelineList(state.timeline);
  });

  $("chunkSizeEn").addEventListener("input", () => {
    $("chunkEnVal").textContent = `${$("chunkSizeEn").value} words`;
    savePreferencesToStorage();
  });
  $("chunkSizeNe").addEventListener("input", () => {
    $("chunkNeVal").textContent = `${$("chunkSizeNe").value} words`;
    savePreferencesToStorage();
  });

  $("advanceMode").addEventListener("change", () => {
    state.advanceMode = $("advanceMode").value;
    updatePlayButtonUI();
    savePreferencesToStorage();
    pushRemoteState(true);
  });

  $("providerSelect").addEventListener("change", () => {
    refreshVoiceDropdowns();
    invalidateAudioCache();
    savePreferencesToStorage();
  });
  $("nepaliFallbackSelect").addEventListener("change", () => {
    refreshVoiceDropdowns();
    invalidateAudioCache();
    savePreferencesToStorage();
  });
  ["voiceEnSelect", "voiceNeSelect", "gentleEqEnabled"].forEach((id) => {
    $(id).addEventListener("change", () => {
      invalidateAudioCache();
      savePreferencesToStorage();
    });
  });

  // Quick Mood Presets
  document.querySelectorAll(".mood-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyMoodPreset(btn.dataset.mood));
  });

  // Live Repeat Count selector in Study Player (stays synced with Prepare Settings)
  if ($("liveChunkRepeatCount")) {
    $("liveChunkRepeatCount").addEventListener("change", async () => {
      const nextCount = parseInt($("liveChunkRepeatCount").value, 10) || 3;
      const wasPlaying = state.isPlaying;
      const prevQId = state.currentQuestionId;
      syncRepeatCountUI(nextCount);
      updateMoodPresetHighlights();
      savePreferencesToStorage();
      if ($("rawText").value.trim()) {
        await buildTimeline(true);
        if (prevQId && state.activeQuestions.some((q) => q.question_id === prevQId)) {
          const targetQ = state.activeQuestions.find((q) => q.question_id === prevQId);
          if (targetQ && targetQ.start_event_index >= 0) {
            jumpToIndex(targetQ.start_event_index, wasPlaying);
          }
        }
      }
      showToast(nextCount === 1 ? "Chunk repeat off (1×)" : `Repeating each chunk ${nextCount}×`);
    });
  }

  // Rebuild script automatically when structural settings change
  ["studyMode", "chunkRepeatCount", "punctuationMode", "marksMode", "cueStyle", "chunkSizeEn", "chunkSizeNe", "chimesEnabled", "stripCitations"].forEach((id) => {
    $(id).addEventListener("change", () => {
      if (id === "chunkRepeatCount") syncRepeatCountUI($("chunkRepeatCount").value);
      updateMoodPresetHighlights();
      savePreferencesToStorage();
      if ($("rawText").value.trim()) buildTimeline(true);
    });
  });

  $("btnTestEn").addEventListener("click", () => testVoiceSample("en"));
  $("btnTestNe").addEventListener("click", () => testVoiceSample("ne"));

  // Player controls
  $("btnPlayPause").addEventListener("click", () => {
    if (state.isPlaying) stopPlayback();
    else startOrResume();
  });
  $("btnManualNext").addEventListener("click", advanceManualTap);
  $("btnRepeatChunk").addEventListener("click", repeatCurrentChunk);
  $("btnNextChunk").addEventListener("click", skipToNextChunk);
  $("btnPrevSentence").addEventListener("click", prevSentence);

  $("btnSlowerPause").addEventListener("click", () => adjustPauseSpeed(-0.1));
  $("btnFasterPause").addEventListener("click", () => adjustPauseSpeed(0.1));
  $("btnQuickToggleAdvance").addEventListener("click", () => {
    state.advanceMode = state.advanceMode === "auto" ? "manual" : "auto";
    $("advanceMode").value = state.advanceMode;
    updatePlayButtonUI();
    savePreferencesToStorage();
    pushRemoteState(true);
    showToast(state.advanceMode === "auto" ? "Switched to Hands-Free Auto Pauses" : "Switched to Tap / Spacebar Advance");
  });

  $("btnToggleHideText").addEventListener("click", () => {
    state.eyesFreeHidden = !state.eyesFreeHidden;
    $("currentPhrase").classList.toggle("eyes-free-hidden", state.eyesFreeHidden);
    $("btnToggleHideText").textContent = state.eyesFreeHidden ? "👁️ Show Text" : "👁️ Hide Text";
  });

  $("btnBlindMode").addEventListener("click", () => {
    renderPlayerQuestionBar();
    $("blindOverlay").classList.add("open");
    acquireWakeLock();
  });
  $("btnExitBlind").addEventListener("click", () => {
    $("blindOverlay").classList.remove("open");
    if (!state.isPlaying) releaseWakeLock();
  });

  $("progressBarWrap").addEventListener("click", (e) => {
    if (!state.timeline) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.floor(ratio * state.timeline.events.length);
    jumpToIndex(idx, state.isPlaying);
  });

  // Export
  $("btnStartExport").addEventListener("click", startMp3Export);

  // Modals
  $("btnOpenSettings").addEventListener("click", () => $("settingsModal").classList.add("open"));
  $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.remove("open"));
  $("btnCancelSettings").addEventListener("click", () => $("settingsModal").classList.remove("open"));
  $("btnSaveSettings").addEventListener("click", saveCredentialsFromModal);

  $("btnOpenLibrary").addEventListener("click", openLibraryModal);
  $("btnCloseLibrary").addEventListener("click", () => $("libraryModal").classList.remove("open"));

  bindQuestionNavigatorUI();
  bindIosHubUI();
  bindPhase7UI();
  setupBlindTouchPad();
  setupKeyboardShortcuts();
}

function loadSample(sampleId) {
  const found = state.samples.find((s) => s.id === sampleId);
  if (!found) {
    showToast("Sample not available yet — refresh to reload samples.");
    return;
  }
  state.currentNoteId = null;
  resetQuestionSelection(true);
  $("noteTitle").value = found.title;
  $("exportTitle").value = found.title;
  $("rawText").value = found.text;
  buildTimeline(false);
}

async function init() {
  bindUI();
  loadPreferencesFromStorage();
  updateEffectiveQualityBadge();
  updateOnlineOfflineUI();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // Always load local School Offline Packs from IndexedDB first (0ms, works with 0 signal)
  await loadOfflinePacksFromDB();

  if (!navigator.onLine) {
    await bootOfflineOnlyApp();
    return;
  }

  // Check Personal PIN authentication BEFORE calling any protected /api/* endpoints
  try {
    const authRes = await fetch("/api/auth/status");
    if (authRes.ok) {
      const authData = await authRes.json();
      state.authEnabled = Boolean(authData.auth_enabled);
      state.authenticated = Boolean(authData.authenticated);
      state.shortcutToken = authData.shortcut_token || "";
      updateAuthAndTokenUI();

      if (state.authEnabled && !state.authenticated) {
        showPinLockOverlay("");
        return;
      }
    }
  } catch (_) {
    // Server unreachable — drop cleanly into Offline School Pack mode
    await bootOfflineOnlyApp();
    return;
  }

  await bootAuthenticatedApp();
}

init();
