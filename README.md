<div align="center">
  <img src="public/icon.png" alt="Pho — Local Photo Album Studio" width="112" height="112" />
  <h1>Pho</h1>
  <p><strong>Local-first Photo Album Studio</strong></p>
  <p>
    Curate thousands of photos into multiple distinct photo albums, design millimeter-accurate facing spreads, and export print-ready JPEGs &amp; PDFs — completely offline and strictly non-destructive.
  </p>
  <p>
    <a href="https://pho.arcicode.com">Web Studio</a> ·
    <a href="#features">Features</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#getting-started">Getting Started</a> ·
    <a href="#architecture">Architecture</a>
  </p>
</div>

<br />

<p align="center">
  <img src="docs/screenshot-studio.png" alt="Pho Spread Studio — millimeter-accurate facing spread layout" width="100%" />
</p>
<p align="center"><em>Spread Studio — physical millimeter-accurate facing spreads, archival paper tones, print-size presets, and live album pacing.</em></p>

<br />

<p align="center">
  <img src="docs/screenshot-library.png" alt="Pho Library & Curation — virtualized photo grid with color, composition, and event filters" width="100%" />
</p>
<p align="center"><em>Library &amp; Curation — fast virtualized browsing with color-family, sharpness, composition, event, and optional local AI search filters.</em></p>

---

## Why Pho?

Turning a full year's photo archive into real printed books usually means fighting cloud uploads, sluggish catalogs, or inflexible web print-shop editors. **Pho** is built around four simple ideas:

- **Strictly non-destructive:** Your original photos stay untouched and read-only on disk. Pho only maintains a lightweight local index and cached thumbnails.
- **One archive, many albums:** Decouple your photo pool from your books — feed a single yearly archive into a family yearbook, a minimalist print set, and a travel zine simultaneously, each with its own dimensions and layout.
- **Real-world physical units:** Page sizes, margins, gutters, and print frames are modeled in millimeters (`mm`) so what you compose on screen matches the physical book and exports cleanly at 300 DPI.
- **Desktop native + zero-install web:** Run as a fast native desktop app (**Tauri 2 + Rust + SQLite**) or directly in your browser (**IndexedDB + File System Access API**) at [pho.arcicode.com](https://pho.arcicode.com).

---

## Features

### Fast Local Indexing & Multi-Library Support
- **Native multi-core scanning:** Rust (`rayon` + `kamadak-exif` + `rusqlite`) indexes thousands of local photos with incremental rescans and macOS HEIF/HEIC decoding.
- **Multiple libraries & backups:** Switch between separate SQLite libraries (e.g., per year or client) and export `.db` backups in one click.
- **Browser mode:** Works offline in modern browsers using the File System Access API and IndexedDB.

### Multi-Faceted Curation & Filtering
- **Auto-detected events:** Clusters photos into trips and moments by configurable time gaps (`4h` / `6h` / `12h` / `24h`) with inline renaming.
- **Classical image analysis:** Filter by orientation, dominant color family, warmth, sharpness (**Crisp Only**), visual busyness, and focal zone — no heavy cloud models required.
- **Burst & similarity tools:** Compare burst sequences via perceptual hashing (`pHash`), find visually similar shots, and use **Smart Fill** to hit album target counts.
- **Optional local CLIP search:** On-demand, 100% local semantic search and zero-shot tagging in a Web Worker via `@huggingface/transformers`.

### Millimeter-Accurate Spread Studio & Storyboard
- **True-scale facing spreads:** Configure custom page dimensions, margins, gutters, archival paper tones, and optional guides.
- **Uniform prints & page templates:** Snap pages to standard print sizes (`9×13`, `10×15`, `13×18`, `10×10`, `15×20 cm`) in *Same Ratio* or *Original Ratio* modes, or pick multi-frame page templates (`1-Up`, `2-Stack`, `2-Side`, `3-Left`, `3-Top`, `4-Grid`).
- **Tactile manipulation:** Drag with margin/center snapping, resize in millimeters, `Alt`+drag crop-pan, swap frames, auto-layout, rebalance, and full Undo/Redo (`⌘Z` / `⇧⌘Z`).
- **Storyboard overview:** Zoom out to review color flow and reorder spreads across the entire book.

### Print-Ready Export & LAN Sharing
- **Direct from originals:** Exports cropped, full-resolution print JPEGs (configurable DPI & quality, optionally grouped into subfolders by physical print size) plus **Layout Guide** or **Print** PDFs — for a single album or all albums at once.
- **LAN Host-Client Sharing:** Serve your active desktop library over local Wi-Fi with PIN protection so another laptop or tablet can browse, tag, and edit spreads in real time.

---

## Keyboard Shortcuts

| Scope | Shortcut | Action |
| :--- | :--- | :--- |
| **Global** | `⌘K` | Open Command Palette |
| | `⌘B` / `[` | Toggle left sidebar |
| | `?` | Show all keyboard shortcuts |
| **Library & Lightbox** | `1` – `9` | Assign / toggle selected photo(s) in Album #1–#9 |
| | `T` | Open Quick Tag picker |
| | `H` / `X` | Hide / restore selected photo(s) |
| | `Space` | Open Lightbox inspector |
| | `J` / `K` | Jump to next / previous cluster in Clustered View |
| **Spread Studio** | `⌘Z` / `⇧⌘Z` | Undo / Redo layout change |
| | `Alt` + Drag | Pan crop inside a photo frame |

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **pnpm** 10+
- **Rust** (stable toolchain) and platform build tools for [Tauri 2](https://v2.tauri.app/start/prerequisites/) (only needed for desktop builds)

### Install Dependencies

```bash
pnpm install
```

### Run in Development

```bash
# Desktop app (Tauri + Vite HMR)
pnpm tauri dev

# Web-only studio (runs in browser via IndexedDB)
pnpm dev
```

### Build & Deploy

```bash
# Build native desktop installers (.dmg / .app on macOS, .exe / .msi on Windows)
pnpm tauri build

# Build static web bundle (dist/)
pnpm build

# Deploy web studio to Cloudflare Workers / Assets
pnpm deploy
```

Desktop releases for macOS (Apple Silicon & Intel) and Windows are also automated via GitHub Actions in [`.github/workflows/release.yml`](.github/workflows/release.yml) when pushing a `v*` tag.

---

## Architecture

```text
pho/
├── src/                    # SolidJS + TypeScript frontend
│   ├── components/         # VirtualGallery, SpreadStudio, StoryboardView, Lightbox, Modals
│   ├── web/                # Pure-browser engine (IndexedDB store, EXIF, layout, export, LAN client)
│   ├── ml/                 # Optional local CLIP Web Worker (@huggingface/transformers)
│   └── api.ts              # Unified bridge switching between Tauri IPC, Web IDB, and LAN Remote
├── src-tauri/src/          # Native Rust backend (Tauri 2)
│   ├── indexer.rs          # Multi-core folder walker, thumbnail cache, EXIF & HEIF decoding
│   ├── analysis.rs         # Dominant palette, warmth, sharpness, busyness & focal analysis
│   ├── layout.rs           # Millimeter-accurate spread & uniform print layout engine
│   ├── export.rs           # High-res original-backed JPEG & PDF print exporter
│   ├── db.rs               # Multi-library SQLite schema & queries (rusqlite)
│   └── lan_server.rs       # Local Wi-Fi HTTP/SSE sync server with PIN auth
└── docs/                   # Screenshots & documentation assets
```

---

## License

MIT
