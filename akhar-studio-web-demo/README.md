# Akhar Studio — Interactive Web Demo & Reusable Components

> **Frontend-only, reusable React + TypeScript + Tailwind CSS v4 web demo** prepared directly from the actual [Akhar Studio](https://akhar.studio) desktop application source code.

**Live Web Page & Distribution**:
- **Live Interactive Web Demo (Embeddable)**: [https://arshdsj.github.io/AkharStudio/](https://arshdsj.github.io/AkharStudio/)
- **Official GitHub Release ZIP Asset**: [https://github.com/arshdsj/AkharStudio/releases/download/v1.8/akhar-studio-web-demo.zip](https://github.com/arshdsj/AkharStudio/releases/download/v1.8/akhar-studio-web-demo.zip)
- **High-Speed CDN Mirror**: [https://tmpfiles.org/dl/wBAjaRjIdyEh/akhar-studio-web-demo.zip](https://tmpfiles.org/dl/wBAjaRjIdyEh/akhar-studio-web-demo.zip)

This package contains the complete, production-accurate Akhar Studio editor interface, design system tokens, redistributable typography, sample bilingual screenplay, and browser adapters ready to embed into marketing websites, interactive landing pages, or product documentation.

---

## Table of Contents

1. [Features & Capabilities](#features--capabilities)
2. [Project Structure](#project-structure)
3. [Quick Start](#quick-start)
4. [Embedding in a Marketing Website (React + Tailwind v4)](#embedding-in-a-marketing-website-react--tailwind-v4)
5. [Supported vs. Adapted Interactions](#supported-vs-adapted-interactions)
6. [Transliteration Engine & Adapters](#transliteration-engine--adapters)
7. [Desktop Dependency Replacement Adapters](#desktop-dependency-replacement-adapters)
8. [Typography & Design Tokens](#typography--design-tokens)
9. [Sample Screenplay Fixture](#sample-screenplay-fixture)
10. [Packaging & License](#packaging--license)

---

## Features & Capabilities

- **Actual App UI & Components**: Extracted directly from Akhar Studio source files—not a screenshot reconstruction or synthetic mockup.
- **Tailwind CSS v4 Native**: Utilizes modern Tailwind CSS v4 `@import "tailwindcss";`, `@theme` directives, and `@tailwindcss/vite` plugin.
- **Interactive ProseMirror Screenplay Editor**: Working cursor positioning, element typing, backspace unwrapping, Tab navigation, and hotkeys.
- **Element Formatting Rail & Shortcuts**: Mod+1 through Mod+7 keyboard shortcuts and right-side interactive toolrail (Scene Heading, Action, Character, Parenthetical, Dialogue, Shot, Transition).
- **Scene Navigation & Management**: Scene slug extraction, search, drag-and-drop reordering, move up/down, scene renaming, and jump-to-scene.
- **Collapsible Toolbars & Panels**: Smoothly animated left navigation sidebar, right element rail, and bottom virtual Gurmukhi keyboard.
- **Bilingual Gurmukhi / English Writing**: Live language mode toggle (`pa` vs `en`), on-screen virtual keyboard with shift states, and transliteration candidate popovers.
- **Dual-Profile Paper Layout**: Dynamic switching between **A4** and **US Letter** with realistic screenplay margins, page breaks, and line pitches.
- **Themes**: Support for **Dark** (default), **Darker** (deep OLED black), and **Light** modes with persistence.
- **Draft & Version Management**: Version tabs, create new draft version, switch between drafts, and delete drafts.
- **Zero Native Dependencies**: Completely browser-safe—no Electron binaries, no Node `fs`, no native SQLite bindings.

---

## Project Structure

```
akhar-studio-web-demo/
├── package.json               # Frontend dependencies & build scripts
├── vite.config.ts            # Vite config with React & Tailwind CSS v4
├── tsconfig.json             # TypeScript 5.6+ configuration (ES2022)
├── postcss.config.js         # Isolated PostCSS configuration
├── index.html                # App shell, fonts, SVG sprite, theme script
├── README.md                 # Setup & architecture documentation
├── public/
│   ├── favicon.ico
│   ├── icon.png, icon.svg, icon-mark.svg
│   ├── fonts/                # SIL Open Font License fonts
│   │   ├── CourierPrime.ttf
│   │   └── NotoSansGurmukhi.ttf
│   └── data/
│       └── punjabi_lexicon.json
├── assets/
│   ├── icon.png, icon.svg, icon-mark.svg
│   └── data/
│       ├── akhar_runtime_dictionary.json
│       └── punjabi_lexicon.json
└── src/
    ├── index.ts              # Primary library export entry point
    ├── adapters/             # Browser-safe desktop & transliteration adapters
    │   ├── browserDesktopAdapter.ts
    │   └── transliterationAdapter.ts
    ├── fixtures/             # Fictional bilingual screenplay fixture
    │   └── sampleScreenplay.ts
    ├── types/                # TypeScript interface definitions
    │   ├── screenplay.ts
    │   ├── electron.ts
    │   ├── electron.d.ts
    │   └── transliteration.ts
    ├── core/                 # Shared domain logic & layout engine
    │   ├── editor/           # ProseMirror plugins, keymap, schema, autocomplete
    │   ├── layout/           # Screenplay geometry, font metrics, text layout
    │   ├── export/           # PDF, Fountain, and Plain Text exporters
    │   ├── model/            # ProjectModel, sceneManager
    │   ├── storage/          # Native .scriptproject bundle parser
    │   ├── transliteration/  # Gurmukhi phonetic engine & lexicon trie
    │   └── diagnostics/      # Offline diagnostic recorder
    └── renderer/             # React UI components & styling
        ├── App.tsx           # Full application shell & AkharStudioWebDemo
        ├── main.tsx          # Standalone entry point mounting App
        ├── index.css         # Tailwind v4 imports, design tokens, ProseMirror CSS
        ├── components/       # HeaderRow1, HeaderRow2, LeftSidebar, ScreenplayCanvas,
        │                     # LeftFormattingToolbar, RightFormattingToolbar, etc.
        ├── hooks/            # useModalTransition
        ├── utils/            # theme.ts, paginationSetting.ts
        └── styles/           # tokens.css, components.css, themes.css, motion.css, toolrail.css
```

---

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Run Local Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) to interact with the demo.

### 3. Build for Production
```bash
npm run build
```
Generates a minified, standalone static bundle in `./dist` ready for static hosting or CDN deployment.

### 4. Preview Production Build
```bash
npm run preview
```

---

## Embedding in a Marketing Website (React + Tailwind v4)

You can import `AkharStudioWebDemo` directly into any React page, hero section, or marketing showcase:

```tsx
import React from 'react';
import { AkharStudioWebDemo } from './akhar-studio-web-demo/src';
import './akhar-studio-web-demo/src/renderer/index.css';

export function InteractiveProductHero() {
  return (
    <section className="py-16 px-4 bg-neutral-950 text-white">
      <div className="max-w-6xl mx-auto text-center mb-8">
        <h1 className="text-4xl sm:text-6xl font-bold tracking-tight">
          Write Screenplays in Punjabi & English with Precision.
        </h1>
        <p className="mt-4 text-lg text-neutral-400">
          Try the live studio editor below—format dialogue, navigate scenes, and type in Gurmukhi.
        </p>
      </div>

      {/* Embedded Akhar Studio Demo Window */}
      <div className="max-w-6xl mx-auto h-[780px] rounded-2xl overflow-hidden border border-white/10 shadow-2xl bg-[#161616]">
        <AkharStudioWebDemo
          showWelcomeModal={false}
          className="w-full h-full"
          onProjectChange={(updatedProject) => {
            console.log('Project updated:', updatedProject.title);
          }}
        />
      </div>
    </section>
  );
}
```

### Available Props on `AkharStudioWebDemo`

| Prop | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `initialProject` | `ScriptProject` | *Sample Fictional Script* | Custom project data to load on mount. Defaults to *The Amritsar Files*. |
| `showWelcomeModal` | `boolean` | `false` | When `true`, presents the initial welcome/launcher overlay modal. |
| `theme` | `'dark' \| 'darker' \| 'light'` | `getStoredTheme()` | Controlled application theme mode. |
| `readOnly` | `boolean` | `false` | Disables keyboard editing while preserving navigation and scrolling. |
| `className` | `string` | `""` | Custom Tailwind or CSS classes applied to the root container. |
| `style` | `React.CSSProperties` | `undefined` | Custom inline styles for the root container. |
| `onProjectChange` | `(project: ScriptProject) => void` | `undefined` | Callback invoked when document blocks, drafts, or metadata change. |
| `onExport` | `(type, content) => void` | `undefined` | Intercept export operations from the host website. |

---

## Supported vs. Adapted Interactions

| Feature | App Status in Web Demo | Implementation / Adapter Notes |
| :--- | :---: | :--- |
| **Text Editing & Cursor** | **Supported** | Full ProseMirror document model with block types, undo/redo history, split block, and backspace merging. |
| **Element Retyping** | **Supported** | `Mod+1`..`Mod+7` hotkeys and Right Element Rail change block semantics immediately. |
| **Scene Navigation** | **Supported** | Left sidebar extracts all scenes, displays scene count, allows search, reordering, rename, duplicate, and click-to-scroll. |
| **Language Toggle** | **Supported** | Toggle between Punjabi (`pa`) and English (`en`) in Header Row 1 or Left Sidebar. |
| **Virtual Keyboard** | **Supported** | Collapsible Gurmukhi on-screen keyboard with Normal/Shift layers and direct character insertion into ProseMirror. |
| **Inline Formatting** | **Supported** | Bold, Italic, Underline, Strikethrough, Text Highlighting with color palette, and Uppercase conversion. |
| **Paper Size Switching** | **Supported** | Switch between **A4** and **US Letter**; layout recalculates margins and slot capacity dynamically. |
| **Theme Switching** | **Supported** | Switch between **Dark**, **Darker**, and **Light** themes with full semantic CSS token updating. |
| **Zoom Controls** | **Supported** | Zoom levels (75%, 90%, 100%, 110%, 125%, 150%) scale the canvas seamlessly. |
| **Find & Replace** | **Supported** | `Cmd/Ctrl + F` opens the floating Find Bar with match highlighting, Next/Prev, and Replace/Replace All. |
| **Draft Versioning** | **Supported** | Create new version drafts, switch active drafts in Header Row 2, and inspect multiple revisions. |
| **PDF Export** | **Adapted (Browser)** | Generates clean screenplay print HTML with exact dual-profile page geometry and triggers browser print dialog (`window.print()`). |
| **Fountain Export/Import** | **Adapted (Browser)** | Exports `.fountain` files via browser Blob downloads; imports `.fountain` via standard HTML5 file picker. |
| **Text Export** | **Adapted (Browser)** | Exports plain text scripts via browser Blob download. |
| **Project Bundles** | **Adapted (Browser)** | Exports and imports native `.scriptproject` JSON project bundles. |
| **Local Database Storage** | **Adapted (Browser)** | Uses `localStorage` (with automatic in-memory fallback for SSR/sandboxes) to persist projects and recent files. |
| **Autosave & Recovery** | **Adapted (Browser)** | Saves background checkpoints to `localStorage` / `sessionStorage`. |
| **Native Application Menus** | **Adapted (Browser)** | Listens to keyboard shortcuts (`Cmd/Ctrl + S, O, N, E`) and dispatches editor commands. |
| **Window Title** | **Adapted (Browser)** | Updates `document.title` to reflect active screenplay title. |

---

## Transliteration Engine & Adapters

Akhar Studio uses an offline phonetic Roman-to-Gurmukhi transliteration engine that converts Latin text (e.g., `punjab`, `kiddan`, `sat`) into native Gurmukhi script.

### 1. Production Engine (`RealTransliterationAdapter`)
- Included directly in `src/adapters/transliterationAdapter.ts`.
- Backed by `GurmukhiTransliterator` and an in-memory prefix trie loaded with the curated 100k Gurmukhi lexicon (`assets/data/punjabi_lexicon.json`).
- 100% offline, executes in the browser without network requests, and uses `localStorage` for dynamic user dictionary learning.

```typescript
import { RealTransliterationAdapter } from './adapters/transliterationAdapter';

const adapter = new RealTransliterationAdapter();
const candidates = adapter.suggest('punjab', 5);
// Returns: ['ਪੰਜਾਬ', ...]
```

### 2. Documented Custom Engine Adapter (`DocumentedCustomEngineAdapter`)
If you prefer to connect an external API (such as AI4Bharat's IndicXlit REST service, a WebAssembly C++ engine, or a remote ML endpoint) instead of distributing the lexicon:

```typescript
import { ITransliterationAdapter, TransliterationResultDetails } from './types/transliteration';

export class MyCustomBackendAdapter implements ITransliterationAdapter {
  readonly name = 'My Custom ML Transliteration Service';
  private endpoint: string;

  constructor(endpoint: string) {
    this.endpoint = endpoint;
  }

  isReady(): boolean {
    return Boolean(this.endpoint);
  }

  suggest(romanInput: string, maxCandidates = 5): string[] {
    // Call your external service or Web Worker here:
    // const res = await fetch(`${this.endpoint}/transliterate?q=${romanInput}`);
    return [];
  }
}
```

*Note: Per design instructions, no fake or synthetic heuristics are substituted when an engine is disconnected.*

---

## Desktop Dependency Replacement Adapters

The desktop application originally used Electron's `ipcRenderer` and Node.js file system APIs. In this web demo, all desktop calls are mediated by `BrowserDesktopAdapter` (`src/adapters/browserDesktopAdapter.ts`), which automatically installs itself onto `window.electronAPI`:

| Desktop / Electron API | Browser Replacement |
| :--- | :--- |
| `ipcRenderer.invoke('storage:save-project')` | Serializes project to `localStorage` under `akhar_web_projects`. |
| `ipcRenderer.invoke('storage:get-recent-projects')` | Reads recent project entries from `localStorage`. |
| `ipcRenderer.invoke('export:text-file')` | Creates an in-memory `Blob` and triggers an anchor tag download (`<a download="script.txt">`). |
| `ipcRenderer.invoke('export:fountain-file')` | Triggers a download of formatted `.fountain` text. |
| `ipcRenderer.invoke('storage:export-bundle-dialog')` | Downloads the serialized JSON `.scriptproject` bundle. |
| `ipcRenderer.invoke('import:fountain-dialog')` | Dynamically creates an `<input type="file" accept=".fountain,.txt">` element and reads the selected file with `FileReader`. |
| `ipcRenderer.invoke('export:pdf')` | Generates self-contained HTML with print styles and opens `window.open()` with `printWindow.print()`. |
| `ipcRenderer.invoke('window:set-title')` | Updates `document.title = title ? "${title} — AkharStudio" : ...`. |
| `ipcRenderer.on('menu:save-project')` | Registers a `keydown` listener for `Cmd/Ctrl + S`, `Cmd/Ctrl + O`, etc. |

---

## Typography & Design Tokens

### Fonts (SIL Open Font License)
Both redistributable font families are bundled in `public/fonts/` and pre-declared in `index.html`:
1. **Noto Sans Gurmukhi** (`NotoSansGurmukhi.ttf`): Modern Gurmukhi sans-serif font supporting complex stacked conjuncts, addak, tippi, and bindi.
2. **Courier Prime** (`CourierPrime.ttf`): Industry-standard monospace typeface designed for screenplays.

### Design Tokens (Adobe Spectrum 3-Layer Structure)
1. **Primitives** (`src/styles/tokens.css`): Raw color scales (`--gray-50` through `--gray-1000`, accent blues, semantic reds/greens).
2. **Semantics**: Theme surfaces (`--surface-canvas`, `--surface-panel`, `--surface-control`, `--surface-overlay`, `--surface-hover`).
3. **Dimensions**: 4px strict spatial grid (`--space-1` through `--space-8`), control heights (`--h-sm`, `--h-md`, `--h-lg`), radii (`--radius-sm`, `--radius-md`, `--radius-lg`).

---

## Sample Screenplay Fixture

The demo loads with an authentic, fictional bilingual screenplay:
- **Title**: *ਅੰਮ੍ਰਿਤਸਰ ਫਾਈਲਜ਼ (The Amritsar Files)*
- **Author**: *ਹਰਮਨਦੀਪ ਸਿੰਘ (Harmandeep Singh)*
- **Content**: 40 screenplay blocks across 4 scenes:
  1. `EXT. GOLDEN TEMPLE COMPLEX - NIGHT` (Surveillance & crime scene arrival)
  2. `INT. KOTWALI POLICE STATION - CONTINUOUS` (Investigation & case briefing with extended monologue)
  3. `EXT. HERITAGE STREET - DAWN` (Vehicle pursuit & tactical encounter)
  4. `INT. ABANDONED TEXTILE MILL - CONTINUOUS` (Climactic confrontation)

---

## Packaging & License

- **Frontend-Only**: Contains no `node_modules`, no credentials, no private customer scripts, and no compiled desktop binaries.
- **Redistribution**: Source code and components may be integrated into marketing websites and public demonstrations.
- **Fonts**: `Courier Prime` and `Noto Sans Gurmukhi` are distributed under the SIL Open Font License 1.1.
