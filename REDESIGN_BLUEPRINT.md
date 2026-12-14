# StudyWhisper — Apple / SwiftUI `shadcn/ui` Redesign Blueprint

> **Purpose:** Master architectural & design blueprint for rebuilding StudyWhisper's frontend from vanilla HTML/CSS/JS (`web/`) into a clean, minimalist **Apple / SwiftUI Human Interface** application built strictly with **Vite + React + TypeScript + Tailwind CSS v4 + official `shadcn/ui`**.
>
> **Golden Rule:** 100% of existing backend routes (FastAPI), TTS providers, SQLite library, offline MP3 exports, IndexedDB/Cache Storage School Packs, SSE Apple Shortcuts remote control, query-param deep links, PIN authentication, iOS PWA capabilities, and all 8 `pytest` test phases MUST remain intact.

---

## 1. Locked Design Decisions & Mandatory Performance Constraints

### Locked Aesthetic & UX Choices
| Section | Decision | Summary |
|---|---|---|
| **Foundation** | `Vite + React + TS + Tailwind v4` | Workspace in `frontend/` compiling into `web/` with `base: "/static/"` and deterministic `app.js` + `style.css` |
| **Sec 1 — Theme & Shell** | `P1 + H1 + M1` | Apple HIG Neutral (`#F5F5F7`/`#FFFFFF` Light, True OLED `#000000`/`#1C1C1E` Dark) + Apple System Blue (`#007AFF`/`#0A84FF`), Frosted macOS Unified Toolbar, Native iOS Translucent Bottom Tab Bar |
| **Sec 2 — Nav & Feedback** | `T1 + N1` | `DropdownMenu` Light/Dark/System theme toggle synced with `<meta name="theme-color">`; `sonner` toasts at Top-Center (mobile) / Bottom-Right (desktop) |
| **Sec 3 — Prepare Notes** | `E1 + S1` | 2-column desktop workspace (`58% / 42%`) with sticky right-hand Script Preview; single `"Samples"` `DropdownMenu` in Editor header |
| **Sec 4 — Study Player** | `A1 + C1` | Centered vertical Apple Podcasts/Music media stage; circular media controls + micro-labels; always-black OLED Blind Touch Pad |
| **Sec 5 — Export & iPhone** | `I1 + G1` | 7/5 Offline MP3 + white-framed QR Sync view; unified scrollable iPhone & Shortcuts Hub with collapsible `Accordion` Setup Guides |
| **Sec 6 — Modals & Auth** | `L1 + J1` | Slide-over `Sheet` for Library + centered `Dialog` for API Keys; zero-extra-dep Spotlight `Dialog` for Instant Q-Jump (`z-[120]` above Blind Mode); `AlertDialog` delete confirmations; variable-length PIN Lock Gate |

### Mandatory Slow-Internet & VPS Performance Constraints
1. **Zero Heavy Runtime Dependencies:**
   - **DO NOT** install `framer-motion`, `motion`, `cmdk`, `@tanstack/*`, charting libraries, or external Google Fonts (`fonts.googleapis.com`).
   - Use **native Apple/system + Devanagari fonts** (0 KB font download) and lightweight CSS / `tw-animate-css` transitions only.
2. **Strict Component Purity & Bundle Budget:**
   - Install all **23 `shadcn/ui` primitives** strictly via the official CLI (`npx shadcn@latest add ...`). Do **not** hand-roll Radix primitives or copy third-party `framer-motion`-based snippets.
   - Use tree-shaken `lucide-react` icons only (replacing all 30+ raw UI emojis).
   - Target production payload: **`app.js` + `style.css` ≤ 140 KB gzipped** (`zstd`/`gzip` via Caddy).
3. **Slow-Network & Low-RAM VPS Deployment Discipline:**
   - Verify `encode zstd gzip` and SSE `flush_interval -1` remain intact in `Caddyfile`.
   - Bump `CACHE_NAME` in `web/sw.js` (e.g., `studywhisper-shell-v8` → `studywhisper-shell-v9`) on every deterministic build while preserving `OFFLINE_AUDIO_CACHE = "studywhisper-offline-audio-v1"`.
   - Use `NODE_OPTIONS="--max-old-space-size=512"` in multi-stage Docker builds (or build `web/` locally / in CI before deploying) so small AWS Lightsail instances (512 MB–1 GB RAM) never OOM.

---

## 2. Exact CLI Install Commands & Vite / Tailwind v4 Setup

> Local runtime verified: Node `v24.18.1`, npm/npx `11.16.0`.

### Step 2.1 — Scaffold `frontend/` Workspace
Run from the repository root (`c:\Users\r8n\Antigravity-U\TTS`):

```bash
npm create vite@latest frontend -- --template react-ts
cd frontend
npm install
```

### Step 2.2 — Install Tailwind CSS v4, Icons & Toasts
```bash
cd frontend
npm install tailwindcss @tailwindcss/vite tw-animate-css lucide-react sonner clsx tailwind-merge class-variance-authority
npm install -D @types/node
```

### Step 2.3 — Configure Path Aliases (`tsconfig.json`, `tsconfig.app.json`)
Add `@/*` aliases in **both** `frontend/tsconfig.json` and `frontend/tsconfig.app.json` (`compilerOptions`):

```json
{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "@/*": ["./src/*"]
    }
  }
}
```

### Step 2.4 — Configure `frontend/vite.config.ts` (Deterministic Output into `../web`)
This configuration guarantees:
- FastAPI serves `web/index.html` at `/` and mounts `web/` at `/static/`.
- Vite emits deterministic `web/app.js` and `web/style.css` so `tests/test_phase4_api.py` (`GET /static/app.js`, `/static/style.css`, `/static/manifest.json`, `/static/icon.svg`) and `web/sw.js` precaching work with **zero test changes** and **zero broken offline lazy-chunks**.
- Static PWA assets (`manifest.json`, `icon.svg`, `sw.js`) live in `frontend/public/` and copy cleanly to `web/` on every build.

```ts
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/static/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8765",
        changeOrigin: true,
      },
      "/apple-touch-icon.png": "http://127.0.0.1:8765",
      "/icons": "http://127.0.0.1:8765",
      "/sw.js": "http://127.0.0.1:8765",
    },
  },
  build: {
    outDir: "../web",
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    target: "es2020",
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "app.js",
        chunkFileNames: "chunks/[name].js",
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? assetInfo.name ?? "";
          if (name.endsWith(".css")) return "style.css";
          return "assets/[name][extname]";
        },
      },
    },
  },
});
```

### Step 2.5 — Initialize `shadcn/ui` & Install All 23 Official Primitives
First create `frontend/src/styles/globals.css` (Section 3 below), then run:

```bash
cd frontend
npx shadcn@latest init
```
When prompted by `shadcn init`:
- Style: **New York** (cleanest compact spacing & crisp borders for Apple HIG)
- Base color: **Neutral**
- CSS file path: `src/styles/globals.css`
- CSS variables: **Yes**

Then install **all 23 official primitives** in one CLI command:

```bash
npx shadcn@latest add \
  accordion \
  alert-dialog \
  badge \
  button \
  card \
  checkbox \
  collapsible \
  dialog \
  dropdown-menu \
  input \
  label \
  progress \
  scroll-area \
  select \
  separator \
  sheet \
  slider \
  sonner \
  switch \
  tabs \
  textarea \
  toggle \
  tooltip
```

*(Note: Verify `package.json` contains **zero** `framer-motion` or `cmdk` entries after setup.)*

### Step 2.6 — Update `frontend/index.html` (Accessible iOS PWA Head)
Move `web/manifest.json`, `web/icon.svg`, and `web/sw.js` into `frontend/public/` before the first build, and author `frontend/index.html` (removing the WCAG-violating `maximum-scale=1.0, user-scalable=no` lock while preserving full iOS PWA meta tags):

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#F5F5F7" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="StudyWhisper" />
    <title>StudyWhisper — English & Nepali Study Dictation</title>
    <link rel="manifest" href="/static/manifest.json" />
    <link rel="icon" href="/static/icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <!-- Prevent FOUC before React hydrates -->
    <script>
      (function () {
        try {
          var t = localStorage.getItem("studywhisper_theme_v1") || "system";
          var dark = t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
          document.documentElement.classList.toggle("dark", dark);
        } catch (e) {}
      })();
    </script>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

---

## 3. Apple / SwiftUI Visual Styling Spec & Complete `globals.css`

### 3.1 Exact Apple HIG Design Rules & Tailwind v4 Patterns

#### 1. Light / Dark Neutral Palette, Accent, Hairlines & Radius Scale
| Token Role | Light Mode (`:root`) | Dark Mode (`.dark`) | Tailwind Usage |
|---|---|---|---|
| **App Canvas (`--background`)** | `#F5F5F7` | `#000000` (True OLED) | `bg-background` |
| **Elevated Card / Sheet (`--card`)** | `#FFFFFF` | `#1C1C1E` | `bg-card` |
| **Secondary / Inset Fill (`--secondary` / `--muted`)** | `#EFEFF4` | `#2C2C2E` | `bg-secondary`, `bg-muted` |
| **Primary Ink (`--foreground`)** | `#1D1D1F` | `#F5F5F7` | `text-foreground` |
| **Secondary Ink (`--muted-foreground`)** | `#6E6E73` | `#98989D` | `text-muted-foreground` |
| **Primary Accent (`--primary`)** | `#007AFF` | `#0A84FF` | `bg-primary`, `text-primary` |
| **Hairline Border (`--border`)** | `rgba(0, 0, 0, 0.08)` | `rgba(255, 255, 255, 0.11)` | `border-border` |
| **Semantic Status — Success** | `#34C759` | `#30D158` | `text-status-success`, `bg-status-success/12` |
| **Semantic Status — Warning** | `#FF9500` | `#FF9F0A` | `text-status-warning`, `bg-status-warning/12` |
| **Semantic Status — Understand/Info** | `#5856D6` | `#5E5CE6` | `text-status-info`, `bg-status-info/12` |
| **Semantic Status — Destructive** | `#FF3B30` | `#FF453A` | `text-destructive`, `bg-destructive/12` |

- **Strict Radius Hierarchy (3 calibrated stops):**
  - Primary Cards, Modals & QR Frames: `rounded-2xl` (`16px`)
  - Inputs, Selects, Nested Group Panels, Buttons & Segmented Tracks: `rounded-xl` (`12px`) or `rounded-lg` (`10px`)
  - Status Pills, Quick-Jump Question Pills, Media Transport Buttons & Play CTA: `rounded-full` (`9999px`)
- **Elevation Discipline:**
  - Light mode cards: `border border-border shadow-[0_1px_2px_rgba(0,0,0,0.04)]`
  - Dark mode cards: `dark:shadow-none` (rely strictly on `#000000` → `#1C1C1E` → `#2C2C2E` surface steps + hairline `border-border`; **no** glowing radial washes or dark drop shadows).

#### 2. Frosted macOS Unified Toolbar (`H1`) & Native iOS Bottom Bar (`M1`)
- **Desktop Sticky Header (`H1`):**
  ```html
  <header class="glass-bar sticky top-0 z-40 border-b border-border pt-[env(safe-area-inset-top)]">
    <div class="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
      <!-- Left: Brand · Center: Cupertino Tabs (hidden <= 820px) · Right: Library, API Keys, Theme, Lock -->
    </div>
  </header>
  ```
- **Mobile Translucent Bottom Tab Bar (`M1`, visible `<= 820px`):**
  ```html
  <nav class="glass-bar fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-border pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 md:hidden">
    <!-- Each item: flex-col items-center gap-0.5 text-[11px] font-medium -->
    <!-- Active: text-primary (NO box/border around active tab) · Inactive: text-muted-foreground -->
    <!-- Live study indicator: subtle h-1.5 w-1.5 rounded-full bg-status-success on Study icon when isPlaying -->
  </nav>
  ```

#### 3. Cupertino Pill-Style Segmented `Tabs` Override
Apply `.cupertino-tabs` on `TabsList` (used in Header View Switcher & Question Queue 3-mode Switcher):
- **Track (`TabsList`):** `h-9 rounded-xl bg-muted/90 p-1 text-muted-foreground border border-border/60`
- **Active Segment (`TabsTrigger[data-state=active]`):** `rounded-lg bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-[#3A3A3C] dark:shadow-none font-medium transition-all duration-150`
- **Inactive Segment:** `rounded-lg text-muted-foreground hover:text-foreground transition-colors`

#### 4. iOS Inset Grouped Settings Rows (`divide-y`)
Used in Prepare Notes (Settings, Voices, Advanced Fine-Tune Switches), Shortcut Builder switches, and API Provider cards:
```html
<div class="overflow-hidden rounded-xl border border-border bg-card divide-y divide-border">
  <div class="flex min-h-[48px] items-center justify-between gap-4 px-4 py-2.5">
    <div class="min-w-0">
      <label class="text-sm font-medium text-foreground">Soft Wooden Chimes</label>
      <p class="text-xs text-muted-foreground">Gentle harmonic cue between sections</p>
    </div>
    <Switch />
  </div>
</div>
```

#### 5. Centered Apple Podcasts-Inspired Study Player Layout (`A1 + C1`)
- **Outer Container:** `mx-auto max-w-2xl`
- **Player Stage Card:** `rounded-2xl border border-border bg-card p-5 sm:p-8` with generous vertical breathing room (`space-y-6`).
- **Top Meta Bar:** Quiet single row (`flex items-center justify-between gap-2 text-xs`) — context label + dot status badge on left, `tabular-nums` step counter + `Hide Text` `Toggle` + `Blind Pad` button on right.
- **Centerpiece Hierarchy:**
  1. Compact `128px × 128px` lightweight SVG Phase Ring (`strokeWidth={6}`, `strokeLinecap="round"`, centered `text-2xl font-semibold tabular-nums` timer + `text-[11px] uppercase tracking-wider text-muted-foreground` status).
  2. Generous active phrase display: `min-h-[88px] flex items-center justify-center px-2 text-center text-xl sm:text-2xl font-semibold tracking-tight leading-relaxed text-foreground` (smooth `blur-md opacity-20 select-none` transition when eyes-free hidden).
  3. Quiet 1-line up-next hint (`text-sm text-muted-foreground truncate`).
  4. Slim interactive `Slider` scrubber (`py-1`).
  5. **Circular Media Transport Row (`C1`):**
     - `Prev Sentence` (`h-11 w-11 rounded-full`, `Button variant="ghost"`) + `11px` micro-label
     - `Repeat` (`h-11 w-11 rounded-full`, `Button variant="secondary"`) + `11px` micro-label
     - **Primary Play/Pause Centerpiece:** `h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-sm active:scale-95 transition-transform` (56px circular Apple Media CTA)
     - Conditional `Next Chunk` (`h-11 rounded-full px-4`, `Button variant="secondary"`) in Manual Tap mode
     - `Skip` (`h-11 w-11 rounded-full`, `Button variant="secondary"`) + `11px` micro-label
  6. **Grouped 3-Control Live Adjust Footer:** `rounded-xl bg-muted/50 border border-border/70 p-2.5 flex flex-wrap items-center justify-center gap-2.5` (Pause Speed Stepper `− 1.0x +` \| Live Repeat `Select` \| `Auto-Timed / Tap-to-Next` toggle).

---

### 3.2 Complete `frontend/src/styles/globals.css`

```css
@import "tailwindcss";
@import "tw-animate-css";

@custom-variant dark (&:is(.dark *));

/* ── Apple HIG Light Mode Tokens (:root) ───────────────────────────── */
:root {
  --background: #f5f5f7;
  --foreground: #1d1d1f;

  --card: #ffffff;
  --card-foreground: #1d1d1f;

  --popover: #ffffff;
  --popover-foreground: #1d1d1f;

  --primary: #007aff;
  --primary-foreground: #ffffff;

  --secondary: #efeff4;
  --secondary-foreground: #1d1d1f;

  --muted: #efeff4;
  --muted-foreground: #6e6e73;

  --accent: #e5e5ea;
  --accent-foreground: #1d1d1f;

  --destructive: #ff3b30;
  --destructive-foreground: #ffffff;

  --border: rgba(0, 0, 0, 0.08);
  --input: rgba(0, 0, 0, 0.12);
  --ring: rgba(0, 122, 255, 0.45);

  /* Semantic Apple Status Telemetry */
  --status-success: #34c759;
  --status-warning: #ff9500;
  --status-info: #5856d6;

  /* Frosted Surface */
  --glass-bg: rgba(245, 245, 247, 0.78);

  --radius: 0.75rem;
}

/* ── Apple HIG True OLED Dark Mode Tokens (.dark) ──────────────────── */
.dark {
  --background: #000000;
  --foreground: #f5f5f7;

  --card: #1c1c1e;
  --card-foreground: #f5f5f7;

  --popover: #1c1c1e;
  --popover-foreground: #f5f5f7;

  --primary: #0a84ff;
  --primary-foreground: #ffffff;

  --secondary: #2c2c2e;
  --secondary-foreground: #f5f5f7;

  --muted: #2c2c2e;
  --muted-foreground: #98989d;

  --accent: #3a3a3c;
  --accent-foreground: #f5f5f7;

  --destructive: #ff453a;
  --destructive-foreground: #ffffff;

  --border: rgba(255, 255, 255, 0.11);
  --input: rgba(255, 255, 255, 0.15);
  --ring: rgba(10, 132, 255, 0.55);

  /* Semantic Apple Status Telemetry (Dark Calibrated) */
  --status-success: #30d158;
  --status-warning: #ff9f0a;
  --status-info: #5e5ce6;

  /* Frosted Surface */
  --glass-bg: rgba(18, 18, 20, 0.78);
}

/* ── Tailwind v4 Theme Mapping ─────────────────────────────────────── */
@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-status-success: var(--status-success);
  --color-status-warning: var(--status-warning);
  --color-status-info: var(--status-info);

  /* Zero-Network Apple System + Devanagari Font Stack */
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display",
    "Kohinoor Devanagari", "Devanagari Sangam MN", "Nirmala UI",
    "Noto Sans Devanagari", system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;

  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
  --radius-2xl: calc(var(--radius) + 8px);
}

/* ── Base Layer ────────────────────────────────────────────────────── */
@layer base {
  * {
    @apply border-border outline-ring/50;
  }

  html {
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
    -webkit-tap-highlight-color: transparent;
    text-rendering: optimizeLegibility;
  }

  body {
    @apply bg-background text-foreground min-h-dvh overflow-x-hidden leading-relaxed;
  }

  /* Prevent iOS Safari input focus auto-zoom on mobile while keeping desktop crisp */
  @media (max-width: 767px) {
    input,
    textarea,
    select {
      font-size: 16px;
    }
  }
}

/* ── Apple / SwiftUI Composable Surface Utilities ──────────────────── */
.glass-bar {
  background-color: var(--glass-bg);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
}

.apple-card {
  @apply rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none;
}

.cupertino-tabs-list {
  @apply inline-flex h-9 items-center rounded-xl border border-border/60 bg-muted/90 p-1 text-muted-foreground;
}

.cupertino-tabs-trigger {
  @apply rounded-lg px-3 py-1 text-xs font-medium transition-all duration-150
    data-[state=active]:bg-card data-[state=active]:text-foreground
    data-[state=active]:shadow-[0_1px_2px_rgba(0,0,0,0.08)]
    dark:data-[state=active]:bg-[#3A3A3C] dark:data-[state=active]:shadow-none;
}

.ios-grouped-list {
  @apply overflow-hidden rounded-xl border border-border bg-card divide-y divide-border;
}

.ios-grouped-row {
  @apply flex min-h-12 items-center justify-between gap-4 px-4 py-2.5;
}

/* Lightweight CSS-only PIN shake animation (zero framer-motion) */
@keyframes pin-shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-7px); }
  45% { transform: translateX(7px); }
  70% { transform: translateX(-5px); }
  88% { transform: translateX(4px); }
}

.animate-pin-shake {
  animation: pin-shake 0.34s ease;
}

/* Subtle horizontal scrollbar hiding for iOS quick-jump pill rail */
.no-scrollbar::-webkit-scrollbar {
  display: none;
}
.no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
```

---

## 4. Architecture Plan: Extracting `web/app.js` into Typed Modules & Hooks

The existing 4,671-line `web/app.js` mixes domain engines with `getElementById`/`innerHTML` mutations. Extracting it cleanly into pure TypeScript modules preserves **100% of business logic** while keeping audio timing completely outside React re-render overhead.

### Target Directory Layout (`frontend/src/`)
```text
frontend/
├── public/
│   ├── manifest.json             # Copied verbatim from web/manifest.json
│   ├── icon.svg                  # Copied verbatim from web/icon.svg
│   └── sw.js                     # Copied from web/sw.js (bumped CACHE_NAME -> v9)
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── styles/
│   │   └── globals.css
│   ├── types/
│   │   └── studywhisper.ts       # Exact Pydantic-matching TS interfaces
│   ├── lib/
│   │   ├── utils.ts              # shadcn cn() helper
│   │   ├── api.ts                # All 26 FastAPI endpoints + global 401 gate + failover header check
│   │   ├── questions.ts          # Nepali digit normalizer, findQuestionByQuery, offline expr parser, local pack slicer
│   │   ├── offlineStorage.ts     # IndexedDB (studywhisper_offline_v1/packs) + Cache Storage (studywhisper-offline-audio-v1)
│   │   ├── preferences.ts        # localStorage (studywhisper_prefs_v2), MOOD_PRESETS, adaptive 48/96kbps quality detector
│   │   └── audioEngine.ts        # Imperative playback engine (persistent audioEl, keepAliveEl WAV, playToken, 3-tier fetch, prefetchAhead, Wake Lock, MediaSession)
│   ├── hooks/
│   │   ├── useTheme.ts           # Light / Dark / System + dynamic <meta name="theme-color">
│   │   ├── useRemoteControl.ts   # SSE /api/remote/stream + reconnect backoff + 15 Shortcut action handlers + pushRemoteState
│   │   ├── useDeepLink.ts        # Query param auto-router (?note, sample, mode, start, queue, jump, tab, blind, autoplay, token)
│   │   ├── useOfflinePacker.ts   # 4-worker concurrent pack synthesizer & cache writer with live progress
│   │   └── useKeyboardShortcuts.ts # Study + Blind mode hotkeys (Space, R, G/J, Arrows)
│   ├── context/
│   │   └── StudyWhisperContext.tsx # Central state store bridging audioEngine, API, offline packs, auth, and views
│   └── components/
│       ├── ui/                   # 23 official shadcn/ui primitives (never hand-roll Radix)
│       ├── layout/
│       │   ├── AppHeader.tsx         # H1 Frosted macOS Unified Toolbar + T1 Theme Dropdown
│       │   ├── MobileBottomNav.tsx   # M1 Native iOS Translucent Bottom Bar
│       │   └── OfflineBanner.tsx     # Calm frosted zero-signal status strip
│       ├── prepare/
│       │   ├── PrepareView.tsx       # E1 2-column workspace (58% / 42% sticky preview)
│       │   ├── NoteEditorCard.tsx    # S1 Samples Dropdown + Title/Save + Textarea + Stats + Pack Progress/Ready bar
│       │   ├── QuestionNavigatorCard.tsx # Cupertino Tabs (All / Start From / Custom Queue) + chips + summary
│       │   ├── SettingsCard.tsx      # Mood Presets + Pace/Repeat + Voices + Collapsible Fine-Tune (iOS grouped rows)
│       │   └── ScriptPreviewCard.tsx # Sticky right-hand ScrollArea timeline inspector
│       ├── study/
│       │   ├── StudyPlayerView.tsx   # A1 Centered Vertical Media Stage
│       │   ├── PlayerQuestionBar.tsx # Active Q badge + Prev/Jump/Next + horizontal quick-jump pill rail
│       │   ├── PhaseRing.tsx         # Lightweight native SVG 128px countdown ring (tabular-nums)
│       │   ├── TransportControls.tsx # C1 Circular 56px Play/Pause + icon-first controls + micro-labels
│       │   ├── LiveAdjustBar.tsx     # 3-control grouped footer (Speed stepper, Repeat Select, Advance Mode)
│       │   └── BlindTouchOverlay.tsx # Always-black #000000 OLED full-screen gesture pad (z-[100])
│       ├── export/
│       │   ├── ExportView.tsx        # 7/5 Offline MP3 Generator + Export Scope + History + White-framed QR Sync
│       ├── ios/
│       │   ├── IosHubView.tsx        # I1 Unified Scrollable iPhone & Shortcuts Hub
│       │   ├── ConnectionCard.tsx    # SSE pill, QR, Active URL, conditional Shortcut Token, Custom Base URL
│       │   ├── ShortcutBuilderCard.tsx # SelectGroup sources, Mode, Q input, Switch toggles, live URL preview
│       │   ├── RecipesGridCard.tsx   # Dynamic 2-col recipe cards + Collapsible 3-step instructions + Test Command
│       │   └── SetupGuidesAccordion.tsx # G1 Collapsible Accordion (Home Screen PWA + Action Button / Back Tap)
│       └── modals/
│           ├── LibrarySheet.tsx      # L1 Right slide-over Sheet (Offline School Packs + Server Library + search)
│           ├── ApiKeysDialog.tsx     # L1 Centered Dialog (4 providers + Eye password toggle)
│           ├── LaunchPromptDialog.tsx # 3-option start dialog + Checkbox ("Don't ask again")
│           ├── JumpQuestionDialog.tsx # J1 Zero-dep Spotlight Dialog (z-[120] above Blind Mode)
│           ├── ConfirmDeleteDialog.tsx # Shared AlertDialog for note/pack deletion
│           └── PinLockOverlay.tsx    # z-[150] frosted variable-length PIN gate + CSS shake
```

### Critical Logic Contracts to Preserve Verbatim
1. **iOS Audio Gesture Unlock & Lock Screen Continuity (`audioEngine.ts`):**
   - Keep a **single persistent** `HTMLAudioElement` (`audioEl`) and a looped 8 kHz mono silent PCM WAV `keepAliveEl` (`volume = 0.01`), primed synchronously inside the user's click/tap handler (`unlockMobileAudio()`). Never recreate `new Audio()` per chunk (breaks iOS Safari background playback).
   - Keep `playToken` monotonic increment on every stop/jump/timer clear to prevent stale async callbacks from overlapping audio.
   - Keep 3-tier clip resolution: (1) in-memory `Map<audio_key, objectURL>`, (2) Cache Storage `studywhisper-offline-audio-v1` keyed by `https://studywhisper.offline/audio/${encodeURIComponent(audioKey)}`, (3) `POST /api/audio/event` with 1 automatic 350 ms retry and failover toast when `X-StudyWhisper-Failover === "1"`.
2. **Zero-Signal Offline Persistence (`offlineStorage.ts` & `questions.ts`):**
   - Preserve exact DB/cache identifiers: IndexedDB `studywhisper_offline_v1` (store `packs`), Cache Storage `studywhisper-offline-audio-v1`, `localStorage` `studywhisper_prefs_v2`.
   - Pack deletion MUST preserve shared `audio_key` entries still referenced by other packed notes.
   - `evaluateExpressionLocally` and `buildTimelineLocallyFromPack` MUST remain identical in semantics so offline Q11 → Q6 jumping works with 0 network calls.
3. **SSE Remote Control & Deep Links (`useRemoteControl.ts` & `useDeepLink.ts`):**
   - Handle all 15 actions (`play`, `pause`, `stop`, `toggle`, `repeat`, `next`, `prev`, `next_q`, `prev_q`, `jump`, `load_note`, `start`, `speed`, `advance_mode`, `blind_mode`), `lastRemoteCmdId` deduplication, exponential reconnect (`1.5s → 8s`), and `visibilitychange` foreground recovery.
   - Honor `?token=...` (cookie set server-side on `GET /`), `?note=`, `?sample=`, `?mode=`, `?start=`/`?start_question=`, `?queue=`/`?expression=`, `?jump=`, `?tab=`, `?blind=1`, `?autoplay=1`.
4. **PIN Auth Boot Ordering (`StudyWhisperContext.tsx`):**
   - Load local IndexedDB offline packs first (0 ms).
   - If offline, boot directly into Offline-Only mode (never block on `/api/auth/status`).
   - If online, check `GET /api/auth/status` **before** calling any protected `/api/*` endpoints; if `auth_enabled && !authenticated`, display `PinLockOverlay` and halt boot until unlocked.

---

## 5. Complete Page-by-Page & Component-by-Component Map

| Page / Section | Legacy DOM (`web/index.html`) | New Component & Exact `shadcn/ui` Primitives | Icons (`lucide-react`) |
|---|---|---|---|
| **Top Toolbar (`H1`)** | `.topbar`, `.nav-tabs`, `.topbar-actions` | `AppHeader` → `Tabs` (`.cupertino-tabs-list`), `Button` (`ghost`), `DropdownMenu` (`T1` theme), `Tooltip` | `FileText`, `Headphones`, `Download`, `Smartphone`, `BookOpen`, `KeyRound`, `Sun`/`Moon`/`Monitor`, `Lock` |
| **Mobile Bottom Bar (`M1`)** | `.mobile-bottom-nav` | `MobileBottomNav` → Fixed `.glass-bar` 4-col native iOS tab bar (`text-primary` active, live playing dot) | `FileText`, `Headphones`, `Download`, `Smartphone` |
| **Offline Banner** | `#offlineStatusBanner` | `OfflineBanner` → Slim frosted status strip + `Button` (`outline`, `xs`) | `WifiOff`, `HardDrive` |
| **Global Toasts (`N1`)** | `#toast` | `<Toaster />` (`sonner`) — `position="top-center"` on `<768px`, `bottom-right` on `>=768px` | Built-in `sonner` / Lucide |
| **Tab 1: Note Editor** | `.card`, `.sample-bar`, `#noteTitle`, `#rawText`, `#parseStats`, `#packProgressBox`, `#offlinePackReadyBar` | `NoteEditorCard` → `Card`, `DropdownMenu` (`S1` Samples), `Input`, `Textarea`, `Badge` (`secondary`), `Button`, `Progress`, `AlertDialog` (Remove Pack) | `Sparkles`, `ChevronDown`, `Save`, `Wand2`, `HardDriveDownload`, `Headphones`, `CheckCircle2`, `Trash2` |
| **Tab 1: Question Queue** | `#questionNavCard`, `.q-mode-tabs`, `#qFromSelect`, `#qCustomChips` | `QuestionNavigatorCard` → `Card`, `Badge`, `Tabs` (Cupertino 3-mode), `Input`, `Select`, `Button`, custom tactile Q-chips with numeric `1`/`2`/`3` order badges | `ListFilter`, `Search`, `ArrowLeftRight`, `Check`, `X` |
| **Tab 1: Settings** | `.mood-presets-row`, `.settings-grid`, raw `<select>`/`<input type="range">`/`<input type="checkbox">`/`<details>` | `SettingsCard` → `Card`, `Badge`, 4 Mood Preset buttons, `Label`, `Select`, `Slider`, `Button` (Voice test), `Collapsible`, `.ios-grouped-list` + **`Switch`** (4 toggles) | `SlidersHorizontal`, `Sparkles`, `Brain`, `Zap`, `Headphones`, `Volume2`, `ChevronDown` |
| **Tab 1: Script Preview (`E1`)** | `#timelineList`, `.tl-item`, `.tl-q-divider` | `ScriptPreviewCard` → Sticky `Card` (`lg:sticky lg:top-20`), `Badge`, `ScrollArea`, clickable question headers + clean neutral/semantic step rows | `ListOrdered`, `Play` |
| **Tab 2: Player Stage (`A1`)** | `.player-stage`, `.player-top-meta`, `#autoplayTapBanner`, `#progressBarWrap` | `StudyPlayerView` → `Card`, `Badge`, `Toggle` (`Hide Text`), `Button` (`Blind Pad`), conditional autoplay `Button` banner, `PhaseRing` (SVG), `Slider` scrubber | `EyeOff`/`Eye`, `Smartphone`, `Play`, `Wifi`, `WifiOff` |
| **Tab 2: Live Q-Bar** | `#playerQuestionBar`, `#playerQuickQPills` | `PlayerQuestionBar` → Recessed panel, `Badge`, `Button` (`Prev Q`, `Jump to Q#`, `Next Q`), horizontal pill rail (4 states) | `ChevronLeft`, `ChevronRight`, `Compass`, `Check` |
| **Tab 2: Transport (`C1`)** | `.controls-row`, `.live-adjust-bar` | `TransportControls` → Circular `56px` Play/Pause `Button` + circular icon `Button`s with micro-labels; `LiveAdjustBar` → speed stepper `Button`s, `Select` (`1×–10×`), advance mode `Button`, desktop `<kbd>` hint | `SkipBack`, `RotateCcw`, `Play`/`Pause`, `StepForward`, `SkipForward`, `Minus`, `Plus`, `Repeat` |
| **Tab 2: Blind Touch Pad** | `#blindOverlay` | `BlindTouchOverlay` → Always `#000000` OLED overlay (`z-[100]`), safe-area top/bottom controls, gesture canvas (tap / double-tap / swipe) | `Compass`, `X`, `RotateCcw`, `SkipForward` |
| **Tab 3: Export & QR** | `#view-export`, `#exportScopeBanner`, `#exportProgressBox`, `#exportsList`, `.qr-box` | `ExportView` → 7/5 grid of 2 `Card`s: scope strip, `Input`, `Select`, `Button`, `Progress`, School Pack callout, `Separator`, file list, white-framed QR + click-to-copy URL | `Download`, `SlidersHorizontal`, `HardDriveDownload`, `FileAudio`, `Copy`, `Check`, `QrCode` |
| **Tab 4: iPhone Hub (`I1`/`G1`)** | `#view-ios`, 4 cards, raw `<optgroup>`, raw checkboxes, `<details>` | `IosHubView` → `ConnectionCard`, `ShortcutBuilderCard` (`Select` + `SelectGroup` + `Switch`), `RecipesGridCard` (`Collapsible` steps + `Copy`/`Test`), `SetupGuidesAccordion` (**`Accordion`**) | `Smartphone`, `Copy`, `RefreshCw`, `KeyRound`, `Link`, `Play`, `Zap`, `ChevronDown` |
| **Modal: Library (`L1`)** | `#libraryModal` | `LibrarySheet` → Right slide-over **`Sheet`**, filter `Input`, `Badge`, `ScrollArea`, `Separator`, `Button`, `AlertDialog` delete confirm | `BookOpen`, `HardDriveDownload`, `Search`, `Play`, `Trash2`, `CheckCircle2` |
| **Modal: API Keys (`L1`)** | `#settingsModal` | `ApiKeysDialog` → Centered **`Dialog`**, `ScrollArea`, 4 `.ios-grouped-list` provider cards, `Badge`, `Label`, `Input` + reveal toggle, `Button` | `KeyRound`, `Eye`, `EyeOff`, `Save` |
| **Modal: Launch Prompt** | `#launchPromptModal` | `LaunchPromptDialog` → Centered **`Dialog`**, 3 option cards, `Input`, `Select`, Q-chips, **`Checkbox`** (`Don't ask again`), `Button` | `Compass`, `Play` |
| **Modal: Instant Jump (`J1`)** | `#jumpQuestionModal` (`z-index: 115`) | `JumpQuestionDialog` → Zero-dep Spotlight **`Dialog`** (`z-[120]` above Blind Overlay), auto-focused `Input`, 4-dot legend, `ScrollArea` list | `Search`, `CornerDownLeft`, `Check` |
| **Modal: Delete Confirm** | *(None — previously instant delete)* | `ConfirmDeleteDialog` → **`AlertDialog`** confirming Server Note deletion or Offline Pack removal | `Trash2` |
| **Overlay: PIN Lock** | `#pinLockOverlay` (`z-index: 150`) | `PinLockOverlay` → Full-screen frosted gate (`z-[150]`), `Card`, variable-length masked `Input` (`inputMode="numeric"`), `.animate-pin-shake`, `Button` | `Lock`, `Unlock`, `Loader2` |

---

## 6. Phased Execution Checklist & Verification Gates

Execute strictly one phase at a time. **Do not advance to the next phase until every verification command passes.**

### Phase 0 — Tooling, Scaffolding & Static Asset Migration
1. Copy `web/manifest.json`, `web/icon.svg`, and `web/sw.js` into `frontend/public/` (keep a git checkpoint before replacing `web/`).
2. Scaffold `frontend/` with Vite + React + TypeScript, install Tailwind v4 + `lucide-react` + `sonner` + `tw-animate-css` (Section 2.1–2.4).
3. Author `frontend/src/styles/globals.css` (Section 3.2) and `frontend/index.html` (Section 2.6).
4. Run `npx shadcn@latest init` and install all **23 official primitives** via `npx shadcn@latest add ...` (Section 2.5).
5. **Verification Gate:**
   - Confirm `frontend/package.json` has **zero** `framer-motion`, `cmdk`, or Google Fonts links.
   - Run `cd frontend && npm run build` → confirm `web/index.html`, `web/app.js`, `web/style.css`, `web/manifest.json`, `web/icon.svg`, `web/sw.js` all emit cleanly.
   - Run `.\.venv\Scripts\python.exe -m pytest tests/test_phase4_api.py -v` → must pass `100%`.

### Phase 1 — Core Business Logic & Domain Engines (`lib/` & `hooks/`)
1. Implement `types/studywhisper.ts`, `lib/api.ts`, `lib/questions.ts`, `lib/offlineStorage.ts`, `lib/preferences.ts`, and `lib/audioEngine.ts`.
2. Implement `hooks/useTheme.ts`, `hooks/useRemoteControl.ts`, `hooks/useDeepLink.ts`, `hooks/useOfflinePacker.ts`, `hooks/useKeyboardShortcuts.ts`, and `context/StudyWhisperContext.tsx`.
3. Double-check exact parity for:
   - `localStorage` key `studywhisper_prefs_v2`
   - IndexedDB `studywhisper_offline_v1` / store `packs` & Cache Storage `studywhisper-offline-audio-v1`
   - Persistent `audioEl` + silent WAV `keepAliveEl` + `playToken` cancellation guard
   - All 15 SSE remote actions & all query-param deep-link keys
4. **Verification Gate:**
   - `cd frontend && npx tsc --noEmit` (zero TypeScript errors).
   - `cd frontend && npm run lint`.

### Phase 2 — Global Shell, Theme System & Navigation (`P1 + H1 + M1 + T1 + N1`)
1. Build `AppHeader.tsx`, `MobileBottomNav.tsx`, `OfflineBanner.tsx`, and wire `<Toaster />` (`sonner`, responsive `top-center` mobile / `bottom-right` desktop) + `TooltipProvider`.
2. Verify Light / Dark / System switching updates `html.dark` and `<meta name="theme-color">` (`#F5F5F7` ↔ `#000000`) immediately with zero flash.
3. **Verification Gate:**
   - `cd frontend && npx tsc --noEmit && npm run lint && npm run build`.
   - Visually test at `1440px` desktop and `390×844` iPhone viewport (safe-area insets, frosted blur, active tab styling).

### Phase 3 — View 1: Prepare Notes (`E1 + S1`)
1. Build `NoteEditorCard.tsx` (with `Samples` `DropdownMenu`, stats bar, pack progress & ready bar), `QuestionNavigatorCard.tsx` (3-mode Cupertino `Tabs`, expression preview, Nepali digits, ordered chips), `SettingsCard.tsx` (4 Mood Presets, Pace/Repeat `Select`/`Slider`, Voice pickers + Test buttons, `Collapsible` Fine-Tune with `.ios-grouped-list` `Switch`es), and sticky `ScriptPreviewCard.tsx` (`ScrollArea`).
2. **Verification Gate:**
   - Test loading all 4 samples, editing notes (auto-detect questions), switching All / From / Custom modes, testing EN & NE voices, changing Mood Presets & Repeat Count (`1×–10×`), clicking a timeline row to jump to Study Player, and packing a note for offline school study.
   - `cd frontend && npx tsc --noEmit && npm run lint && npm run build`.

### Phase 4 — View 2: Eyes-Free Study Player & Blind Touch Pad (`A1 + C1`)
1. Build `StudyPlayerView.tsx`, `PlayerQuestionBar.tsx`, `PhaseRing.tsx`, `TransportControls.tsx`, `LiveAdjustBar.tsx`, and always-black `#000000` `BlindTouchOverlay.tsx`.
2. **Verification Gate:**
   - Test Play/Pause/Resume, writing pause countdown ring (green) vs speaking ring (blue) vs understand/tap-wait ring (indigo), `Slider` scrub seek, `Hide Text` blur, live Pause Speed (`0.5x–2.0x`), live Repeat Count sync with Prepare tab, Tap-to-Next mode, keyboard shortcuts (`Space`, `R`, `G`/`J`, Arrows), and Blind Touch Pad single-tap / double-tap / swipe gestures.
   - `cd frontend && npx tsc --noEmit && npm run lint && npm run build`.

### Phase 5 — Views 3 & 4: Offline MP3 Export & iPhone Shortcuts Hub (`I1 + G1`)
1. Build `ExportView.tsx` (Export Scope banner + Edit Queue link, MP3 job polling `Progress`, download action, School Pack strip, export history list, white-framed QR + copy URL).
2. Build `IosHubView.tsx` (`ConnectionCard`, `ShortcutBuilderCard` with `SelectGroup` & `Switch`, `RecipesGridCard` with `Collapsible` steps & live SSE `Test Now`, `SetupGuidesAccordion` using `Accordion`).
3. **Verification Gate:**
   - Test MP3 generation + polling + download, custom Public Base URL save/reset + QR refresh, Deep-Link URL generation + `Test Launch`, and live SSE `Test Command Now`.
   - `cd frontend && npx tsc --noEmit && npm run lint && npm run build`.

### Phase 6 — Modals, Delete Confirmations & PIN Lock Screen (`L1 + J1`)
1. Build `LibrarySheet.tsx`, `ApiKeysDialog.tsx`, `LaunchPromptDialog.tsx`, `JumpQuestionDialog.tsx` (`z-[120]`), `ConfirmDeleteDialog.tsx` (`AlertDialog`), and `PinLockOverlay.tsx` (`z-[150]`).
2. **Verification Gate:**
   - Test opening `JumpQuestionDialog` **from inside** `BlindTouchOverlay` (verify it renders cleanly on top, searches Nepali/English Q#s, jumps & resumes playback).
   - Test `AlertDialog` confirmation before deleting a Server Note or removing an Offline Pack.
   - Test `STUDYWHISPER_PIN` lock/unlock flow (wrong PIN shakes card + displays error; correct PIN unlocks and reveals Shortcut Secret Token + Lock header button).
   - `cd frontend && npx tsc --noEmit && npm run lint && npm run build`.

### Phase 7 — PWA Service Worker, Docker, Caddyfile & Full Regression Suite
1. **Service Worker Cache Bump (`frontend/public/sw.js` → built `web/sw.js`):**
   - Bump `const CACHE_NAME = "studywhisper-shell-v9";` (increment on every release so iPhones drop the old vanilla `app.js`/`style.css` cache).
   - Confirm `const OFFLINE_AUDIO_CACHE = "studywhisper-offline-audio-v1";` and `PRESERVED_CACHES` remain **unchanged** so users never lose downloaded School Packs.
   - Keep `APP_SHELL_URLS` listing `/`, `/static/style.css`, `/static/app.js`, `/static/icon.svg`, `/static/manifest.json`, `/apple-touch-icon.png`, `/icons/icon-192.png`, `/icons/icon-512.png`.
2. **Caddyfile Slow-Network Verification (`Caddyfile`):**
   - Confirm `encode zstd gzip` is active at the top of `Caddyfile`.
   - Confirm `@sse` matches `/api/remote/stream` with `flush_interval -1` (never buffered).
3. **Low-RAM AWS Lightsail Build Safety (`Dockerfile`):**
   - **Option A — Multi-Stage Docker Build (1 GB+ RAM or with `/swapfile`):** Add a Node build stage *above* the existing Python stage, setting `NODE_OPTIONS="--max-old-space-size=512"` so Vite builds safely under tight memory limits. **Preserve all required Python-stage tokens asserted by `test_phase7_cloud_offline.py`** (`python:3.13-slim`, `ffmpeg`, `HEALTHCHECK`, `EXPOSE 8765`, `USER studywhisper`):
     ```dockerfile
     FROM node:22-slim AS frontend-builder
     ENV NODE_OPTIONS="--max-old-space-size=512"
     WORKDIR /frontend
     COPY frontend/package*.json ./
     RUN npm ci --no-audit --no-fund
     COPY frontend/ ./
     RUN npm run build
     # Produces /web/index.html, /web/app.js, /web/style.css, /web/sw.js, /web/manifest.json, /web/icon.svg

     FROM python:3.13-slim
     # ... existing Python stage unchanged, replacing `COPY web /app/web` with:
     COPY --from=frontend-builder /web /app/web
     ```
   - **Option B — Prebuilt `web/` for 512 MB Ultra-Low-RAM VPS:** Build `frontend` locally (`npm run build`) or in GitHub Actions and commit/sync the compiled `web/` artifacts so `Dockerfile` stays pure Python with zero Node RAM usage during `deploy/update.sh` on Lightsail.
4. **Final Mandatory Sign-Off Checks:**
   - **Bundle Size Audit:** Verify gzipped sizes of `web/app.js` + `web/style.css` stay lean (`<= 140 KB` gzipped total) with zero Google Fonts network calls in DevTools Network tab.
   - **Zero-Signal Offline Test:** Pack a multi-question note → enable DevTools **Offline** → reload `/` → open School Pack from `LibrarySheet` → jump `Q11 → Q6` → play audio with 0 network requests.
   - **Full Backend & Deploy Test Suite:**
     ```powershell
     .\.venv\Scripts\python.exe -m pytest -v
     ```
     All 8 test phases (`test_phase1_parser.py` through `test_phase8_voices_repeats.py`) must pass **100%**.
