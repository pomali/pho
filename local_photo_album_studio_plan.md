# Product & Architecture Brief: Local Photo Album Studio

## Goal
Build a fast, local desktop app (**Tauri + SolidJS**) that turns a full year's worth of photos on a hard drive into multiple distinct, print-ready photo albums.

The app solves a specific workflow problem: sifting through thousands of yearly photos to build **different albums for different purposes** (e.g., a family yearbook, a travel book, a minimalist print set), organizing them into cohesive pages by time, color, or theme, and previewing exact layouts before printing.

---

## Core Design Principles (The "Why")

* **Strictly non-destructive:** A user's photo archive is irreplaceable. Original files must remain read-only where they live; the app only maintains a local index and cached thumbnails.
* **Tauri + SolidJS for responsiveness:** Scanning thousands of high-resolution photos needs native multi-core speed (Rust backend), while scrolling huge photo grids and dragging/cropping photos on a live spread preview benefits from fine-grained DOM reactivity without virtual-DOM overhead (SolidJS frontend). Keep thumbnail delivery fast and direct rather than pushing raw image data over IPC.
* **Classical analysis over heavy AI:** Relying on large vision models makes local apps slow, heavy, and hardware-dependent. Most album curation needs—grouping trips by time gaps, matching portrait/landscape shots to slots, balancing color palettes, hiding blurry duds, and separating minimal vs. busy compositions—are faster and more predictable with EXIF metadata and lightweight classical image analysis. If semantic themes ("beach", "food") are added later, keep them behind a tiny, optional local model.
* **Decouple the photo pool from albums:** Because one year of photos feeds several different albums, photos should live in a shared yearly index while each album maintains its own curated selection, page size, and layout independently.
* **Think in real-world dimensions:** An album preview is only useful if it reflects the physical book. Page sizes, margins, gutters, and photo frames should be grounded in physical print units (like millimeters) so changing album dimensions or photo sizes scales honestly on screen and exports cleanly for print.

---

## Phased Delivery (By User Value)

1. **Effortless Local Browsing**
   * *Why first:* If browsing 5,000+ local photos feels laggy or clunky, nothing else matters.
   * *Outcome:* User picks a local year folder, sees background indexing progress, and scrolls a smooth virtualized gallery of properly oriented thumbnails. Re-scanning unchanged folders should be near-instant.

2. **Multi-Faceted Curation & Filtering**
   * *Why:* Curating a whole year requires narrowing down chaos by mood and structure, not just scrolling chronologically.
   * *Outcome:* User can slice the library by date/auto-detected events, orientation, dominant color/warmth, basic composition traits (sharpness, visual busyness, focal center), and theme tags—and easily assign batches of photos to specific albums.

3. **Configurable Spread Preview & Layout Studio**
   * *Why:* Different albums need different physical formats and pacing.
   * *Outcome:* User creates multiple albums with custom page dimensions, margins, and photo sizes. They can preview facing spreads, place/swap photos, adjust crops and sizing interactively, and auto-group pages by time, theme, or visual harmony.

4. **Album Pacing & Print Output**
   * *Why:* Individual spreads can look great while still clashing side-by-side; and the end goal is a real artifact.
   * *Outcome:* A zoomed-out storyboard view to reorder spreads and check visual flow across the whole book, plus high-resolution export pulled directly from the original files on disk.

---

## Autonomy for the Implementing Agent
Choose the cleanest Rust crates, SQLite schema, SolidJS libraries, and internal folder structure that uphold the principles above. Prioritize tactile layout feel, fast filtering, and clean separation between local media indexing and album state over premature complexity.

---

## Future Roadmap & Ideas

* **Adobe Lightroom Compatibility:**
  * Read/import metadata from Lightroom Classic catalogs (`.lrcat` SQLite) and `.xmp` sidecar files — pick/reject flags, star ratings, color labels, keywords/tags, collections, and crop metadata (strictly read-only).
  * Optionally export Pho album selections / tags back out as `.xmp` sidecars or Lightroom collection lists.

* **Basic Non-Destructive Photo Editing:**
  * Per-photo non-destructive adjustments stored in the library index (never modifying originals): exposure, contrast, highlights/shadows, white balance/warmth, saturation, clarity, straighten/rotate, and crop.
  * Print-oriented **Smart B&W** pipeline (inspired by `layin`): channel mix / contrast-preserving decolorization, histogram black/white points, batch-matched midtones across a spread/album, S-curve, output sharpening, and paper ink-gain compensation — previewed live on screen and applied to full-resolution originals during print export.

* **`layin`-Inspired Print Layout & Web Capabilities** (ref: `/Users/pom/work/mine/sites/apps/layin`):
  * **Algorithmic auto-paginating layouts:** pure millimeter-based layout modes (grid, fixed-size print sheets with auto-rotation & orientation grouping, justified rows, columns, hero) with support for detaching individual frames out of the flow for freeform placement on top.
  * **Sandboxed Custom Layouts:** user- or AI-written `layout(input)` JS functions executed in a locked-down Web Worker (no network/storage/pixel access, timeout-guarded) with a "Copy instructions for an AI agent" contract helper.
  * **Direct true-scale browser printing (`⌘P`):** `--mm` CSS scaling that swaps screen previews for full-resolution images when printing directly.
  * **On-demand Web HEIC / Fujifilm `.HIF` decoding:** lazy-loaded `libheif-js` WebAssembly decoder in a Web Worker (only fetched when the first HEIF/HIF file is opened, caching decoded JPEGs in IndexedDB).

