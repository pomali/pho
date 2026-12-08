import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import {
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  X,
} from "lucide-solid";
import * as api from "../api";
import { hasFileSystemAccess } from "../web/runtime";
import type {
  AlbumRecord,
  BatchExportResult,
  ExportProgress,
  ExportResult,
  SpreadRecord,
} from "../types";

interface ExportModalProps {
  open: boolean;
  album: AlbumRecord | null;
  albums: AlbumRecord[];
  initialScope?: "single" | "all";
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function ExportModal(props: ExportModalProps) {
  const [scope, setScope] = createSignal<"single" | "all">("single");
  const [outputDir, setOutputDir] = createSignal("");
  const [exportJpegs, setExportJpegs] = createSignal(true);
  const [copyOriginals, setCopyOriginals] = createSignal(false);
  const [groupBySize, setGroupBySize] = createSignal(true);
  const [exportPdf, setExportPdf] = createSignal(true);
  const [pdfMode, setPdfMode] = createSignal<"guide" | "print">("guide");
  const [dpi, setDpi] = createSignal(300);
  const [jpegQuality, setJpegQuality] = createSignal(92);

  const [exporting, setExporting] = createSignal(false);
  const [progress, setProgress] = createSignal<ExportProgress | null>(null);
  const [result, setResult] = createSignal<ExportResult | null>(null);
  const [batchResult, setBatchResult] = createSignal<BatchExportResult | null>(null);
  const [spreads, setSpreads] = createSignal<SpreadRecord[]>([]);

  createEffect(() => {
    if (props.open) {
      const requested = props.initialScope ?? (props.album ? "single" : "all");
      setScope(requested === "single" && !props.album ? "all" : requested);
      setResult(null);
      setBatchResult(null);
      setProgress(null);
    }
  });

  createEffect(() => {
    const a = props.album;
    if (props.open && a && scope() === "single") {
      void api.getAlbumSpreads(a.id).then(setSpreads).catch(() => setSpreads([]));
    }
  });

  const printSizeSummary = createMemo(() => {
    const counts = new Map<string, { label: string; count: number; mode: string }>();
    let totalPlaced = 0;
    for (const sp of spreads()) {
      for (const it of sp.items) {
        totalPlaced++;
        const w = Math.round(it.width_mm);
        const h = Math.round(it.height_mm);
        const short = Math.min(w, h);
        const long = Math.max(w, h);
        const mode = it.sizing_mode === "fit_short_edge" ? "fit" : "exact";
        const key = `${short}x${long}:${mode}`;
        const cur = counts.get(key);
        if (cur) cur.count++;
        else counts.set(key, { label: `${short}×${long} mm`, count: 1, mode });
      }
    }
    return {
      totalPlaced,
      spreadCount: spreads().length,
      sizes: Array.from(counts.values()).sort((a, b) => b.count - a.count),
    };
  });

  const batchSummary = createMemo(() => {
    const ready = props.albums.filter((a) => a.placed_count > 0);
    const empty = props.albums.filter((a) => a.placed_count === 0);
    const totalPlaced = ready.reduce((sum, a) => sum + a.placed_count, 0);
    return { ready, empty, totalPlaced };
  });

  onMount(async () => {
    if (!api.isTauri() && !hasFileSystemAccess()) {
      setOutputDir("Browser Downloads");
    }
    const unlisten = await api.subscribeEvent<ExportProgress>(
      "export-progress",
      (payload) => {
        setProgress(payload);
      }
    );
    onCleanup(() => unlisten());
  });

  const handlePickDir = async () => {
    const dir = await api.pickExportFolderDialog();
    if (dir) setOutputDir(dir);
  };

  const handleExport = async () => {
    const isAll = scope() === "all";
    const album = props.album;
    if (!isAll && !album) return;

    let dir = outputDir().trim();
    if (!dir) {
      const picked = await api.pickExportFolderDialog();
      if (!picked) return;
      dir = picked;
      setOutputDir(picked);
    }

    if (!exportJpegs() && !exportPdf()) {
      props.onToast("Select at least Photos or PDF to export");
      return;
    }

    setExporting(true);
    setResult(null);
    setBatchResult(null);
    setProgress({
      current: 0,
      total: 1,
      stage: "preparing",
      message: isAll ? "Starting batch export..." : "Starting export...",
    });

    try {
      const unitLabel = copyOriginals() ? "original file" : "print JPEG";
      if (isAll) {
        const res = await api.exportAllAlbums({
          output_dir: dir,
          export_jpegs: exportJpegs(),
          copy_originals: copyOriginals(),
          group_jpegs_by_size: groupBySize(),
          export_pdf: exportPdf(),
          pdf_mode: pdfMode(),
          dpi: dpi(),
          jpeg_quality: jpegQuality(),
        });
        setBatchResult(res);
        props.onToast(
          `Exported ${res.albums_exported.length} album${
            res.albums_exported.length === 1 ? "" : "s"
          } (${res.total_jpegs_written} ${unitLabel}${
            res.total_jpegs_written === 1 ? "" : "s"
          })`
        );
      } else if (album) {
        const res = await api.exportAlbum({
          album_id: album.id,
          output_dir: dir,
          export_jpegs: exportJpegs(),
          copy_originals: copyOriginals(),
          group_jpegs_by_size: groupBySize(),
          export_pdf: exportPdf(),
          pdf_mode: pdfMode(),
          dpi: dpi(),
          jpeg_quality: jpegQuality(),
        });
        setResult(res);
        props.onToast(
          `Exported ${res.jpegs_written} ${unitLabel}${
            res.jpegs_written === 1 ? "" : "s"
          }`
        );
      }
    } catch (e) {
      props.onToast(`Export failed: ${String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const pct = () => {
    const p = progress();
    if (!p || p.total === 0) return 0;
    return Math.min(100, Math.round((p.current / p.total) * 100));
  };

  const canShowModal = () =>
    props.open && (scope() === "all" ? props.albums.length > 0 : props.album !== null);

  return (
    <Show when={canShowModal()}>
      <div
        class="modal-backdrop"
        onClick={() => {
          if (!exporting()) props.onClose();
        }}
      >
        <div class="modal-card" onClick={(e) => e.stopPropagation()}>
          <div class="modal-header">
            <span>
              {scope() === "all"
                ? "Export All Albums for Print"
                : `Export “${props.album?.name ?? ""}” for Print`}
            </span>
            <button
              class="icon-btn"
              disabled={exporting()}
              onClick={props.onClose}
            >
              <X size={16} />
            </button>
          </div>

          <div class="modal-body">
            {/* Scope Toggle when multiple albums exist and a current album is open */}
            <Show when={props.album && props.albums.length > 1}>
              <div class="segmented" style={{ width: "100%" }}>
                <button
                  type="button"
                  disabled={exporting()}
                  class={`segmented-btn ${scope() === "single" ? "active" : ""}`}
                  style={{ flex: 1, "justify-content": "center" }}
                  onClick={() => {
                    setScope("single");
                    setResult(null);
                    setBatchResult(null);
                  }}
                >
                  This Album ({props.album?.name})
                </button>
                <button
                  type="button"
                  disabled={exporting()}
                  class={`segmented-btn ${scope() === "all" ? "active" : ""}`}
                  style={{ flex: 1, "justify-content": "center" }}
                  onClick={() => {
                    setScope("all");
                    setResult(null);
                    setBatchResult(null);
                  }}
                >
                  All Albums ({props.albums.length})
                </button>
              </div>
            </Show>

            {/* Album Count & Print Size Summary */}
            <Show
              when={scope() === "single" && props.album}
              fallback={
                <div
                  style={{
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border)",
                    "border-radius": "8px",
                    padding: "10px 12px",
                    display: "flex",
                    "flex-direction": "column",
                    gap: "6px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      "justify-content": "space-between",
                      "font-size": "12px",
                      "flex-wrap": "wrap",
                      gap: "6px",
                    }}
                  >
                    <span>
                      <strong>{batchSummary().ready.length}</strong> album
                      {batchSummary().ready.length === 1 ? "" : "s"} ready ·{" "}
                      <strong>{batchSummary().totalPlaced}</strong> placed photo
                      {batchSummary().totalPlaced === 1 ? "" : "s"}
                    </span>
                    <Show when={batchSummary().empty.length > 0}>
                      <span style={{ color: "var(--text-secondary)", "font-size": "11px" }}>
                        {batchSummary().empty.length} empty (will be skipped)
                      </span>
                    </Show>
                  </div>
                  <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    Each album will be exported into its own subfolder named after the album.
                  </div>
                  <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px" }}>
                    <For each={props.albums}>
                      {(alb) => (
                        <span
                          class="album-meta-pill"
                          style={{
                            display: "inline-flex",
                            "align-items": "center",
                            gap: "5px",
                            opacity: alb.placed_count > 0 ? 1 : 0.45,
                          }}
                        >
                          <span
                            class="album-dot"
                            style={{ background: alb.accent_color }}
                          />
                          <span>{alb.name}</span>
                          <span style={{ color: "var(--text-muted)" }}>
                            ({alb.placed_count})
                          </span>
                        </span>
                      )}
                    </For>
                  </div>
                </div>
              }
            >
              {(album) => (
                <div
                  style={{
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border)",
                    "border-radius": "8px",
                    padding: "10px 12px",
                    display: "flex",
                    "flex-direction": "column",
                    gap: "6px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      "justify-content": "space-between",
                      "font-size": "12px",
                      "flex-wrap": "wrap",
                      gap: "6px",
                    }}
                  >
                    <span>
                      <strong>{printSizeSummary().totalPlaced}</strong> placed across{" "}
                      <strong>{printSizeSummary().spreadCount}</strong> spread
                      {printSizeSummary().spreadCount === 1 ? "" : "s"}
                    </span>
                    <span style={{ color: "var(--text-secondary)", "font-size": "11px" }}>
                      Assigned: {album().photo_count}
                      {album().target_photo_count > 0
                        ? ` / ${album().target_photo_count} expected`
                        : ""}
                      {album().photo_count - printSizeSummary().totalPlaced > 0
                        ? ` · ${album().photo_count - printSizeSummary().totalPlaced} unplaced`
                        : ""}
                      {album().target_photo_count > album().photo_count
                        ? ` · ${album().target_photo_count - album().photo_count} missing`
                        : ""}
                    </span>
                  </div>
                  <Show when={printSizeSummary().sizes.length > 0}>
                    <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px" }}>
                      <For each={printSizeSummary().sizes}>
                        {(sz) => (
                          <span class="album-meta-pill">
                            {sz.count} × {sz.label} ({sz.mode})
                          </span>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              )}
            </Show>

            {/* Destination */}
            <div class="field">
              <label class="field-label">Destination Folder</label>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  class="inline-input"
                  placeholder={
                    scope() === "all"
                      ? "Choose parent folder for album subfolders..."
                      : "Choose where to save export folder..."
                  }
                  value={outputDir()}
                  readOnly
                />
                <button
                  type="button"
                  class="btn-secondary"
                  disabled={exporting()}
                  onClick={() => void handlePickDir()}
                >
                  <FolderOpen size={13} />
                  <span>Browse</span>
                </button>
              </div>
            </div>

            {/* Per-Photo Print Files */}
            <div class="export-option-card">
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={exportJpegs()}
                  disabled={exporting()}
                  onChange={(e) => setExportJpegs(e.currentTarget.checked)}
                />
                <div>
                  <div style={{ "font-weight": 600 }}>
                    {copyOriginals()
                      ? "Original Source Files (copy without re-encoding)"
                      : "Individual Print JPEGs (from originals)"}
                  </div>
                  <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    {copyOriginals()
                      ? "Copies each placed photo byte-for-byte with original size, format, quality, EXIF & color profile."
                      : "Exports each placed photo in sRGB — cropped for Exact frames and uncropped for Fixed Short Edge frames."}
                  </div>
                </div>
              </label>

              <Show when={exportJpegs()}>
                <div
                  class="segmented"
                  style={{ width: "100%", "margin-top": "8px" }}
                >
                  <button
                    type="button"
                    disabled={exporting()}
                    class={`segmented-btn ${!copyOriginals() ? "active" : ""}`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() => setCopyOriginals(false)}
                  >
                    Render Print JPEGs
                  </button>
                  <button
                    type="button"
                    disabled={exporting()}
                    class={`segmented-btn ${copyOriginals() ? "active" : ""}`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() => setCopyOriginals(true)}
                  >
                    Copy Originals (No Re-encoding)
                  </button>
                </div>

                <label
                  class="checkbox-row"
                  style={{ "margin-left": "22px", "margin-top": "8px" }}
                >
                  <input
                    type="checkbox"
                    checked={groupBySize()}
                    disabled={exporting()}
                    onChange={(e) => setGroupBySize(e.currentTarget.checked)}
                  />
                  <span style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                    Group into subfolders by print size (e.g.{" "}
                    <code>100x150mm/</code>, <code>fit_100mm/</code>)
                  </span>
                </label>
              </Show>
            </div>

            {/* PDF Output */}
            <div class="export-option-card">
              <label class="checkbox-row">
                <input
                  type="checkbox"
                  checked={exportPdf()}
                  disabled={exporting()}
                  onChange={(e) => setExportPdf(e.currentTarget.checked)}
                />
                <div>
                  <div style={{ "font-weight": 600 }}>
                    {scope() === "all"
                      ? "True-Scale PDF (one per album)"
                      : `True-Scale PDF (${(props.album?.page_width_mm ?? 210) * 2}×${
                          props.album?.page_height_mm ?? 210
                        } mm spreads)`}
                  </div>
                  <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    Generates a print-ready or page-by-page gluing guide PDF.
                  </div>
                </div>
              </label>

              <Show when={exportPdf()}>
                <div
                  class="segmented"
                  style={{ width: "100%", "margin-top": "8px" }}
                >
                  <button
                    type="button"
                    class={`segmented-btn ${
                      pdfMode() === "guide" ? "active" : ""
                    }`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() => setPdfMode("guide")}
                  >
                    Gluing Guide (with labels & guides)
                  </button>
                  <button
                    type="button"
                    class={`segmented-btn ${
                      pdfMode() === "print" ? "active" : ""
                    }`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() => setPdfMode("print")}
                  >
                    Clean Print Spreads
                  </button>
                </div>
              </Show>
            </div>

            {/* Resolution & Quality */}
            <Show when={!copyOriginals() || exportPdf()}>
              <div class="field-row">
                <div class="field">
                  <label class="field-label">
                    {copyOriginals()
                      ? "PDF Embed Resolution"
                      : "Target Resolution"}
                  </label>
                  <select
                    class="select-input"
                    value={dpi()}
                    disabled={exporting()}
                    onChange={(e) => setDpi(Number(e.currentTarget.value))}
                  >
                    <option value={200}>200 DPI (Fast / Draft)</option>
                    <option value={300}>300 DPI (Standard Photo Lab)</option>
                    <option value={400}>400 DPI (Fine Art)</option>
                  </select>
                </div>
                <div class="field">
                  <label class="field-label">
                    {copyOriginals()
                      ? `PDF JPEG Quality (${jpegQuality()}%)`
                      : `JPEG Quality (${jpegQuality()}%)`}
                  </label>
                  <input
                    type="range"
                    min={80}
                    max={98}
                    step={2}
                    value={jpegQuality()}
                    disabled={exporting()}
                    style={{ "accent-color": "var(--accent)", "margin-top": "6px" }}
                    onInput={(e) =>
                      setJpegQuality(Number(e.currentTarget.value))
                    }
                  />
                </div>
              </div>
            </Show>

            {/* Progress */}
            <Show when={exporting() && progress()}>
              {(p) => (
                <div class="scan-card" style={{ margin: 0 }}>
                  <div class="scan-card-top">
                    <span>{p().message}</span>
                    <span>{pct()}%</span>
                  </div>
                  <div class="progress-track">
                    <div
                      class="progress-fill"
                      style={{ width: `${pct()}%` }}
                    />
                  </div>
                </div>
              )}
            </Show>

            {/* Single-Album Result */}
            <Show when={result()}>
              {(res) => (
                <div class="export-result-box">
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "8px",
                      "font-weight": 600,
                      color: "#76c893",
                    }}
                  >
                    <CheckCircle2 size={16} />
                    <span>Export Complete</span>
                  </div>
                  <div style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                    {res().jpegs_written}{" "}
                    {copyOriginals() ? "original file" : "JPEG print"}
                    {res().jpegs_written === 1 ? "" : "s"}
                    {res().pdf_path ? " + PDF" : ""} + print_manifest.txt saved
                    to:
                  </div>
                  <div
                    style={{
                      "font-size": "11px",
                      color: "var(--text-muted)",
                      "word-break": "break-all",
                    }}
                  >
                    {res().output_dir}
                  </div>
                  <Show when={api.isTauri()}>
                    <div style={{ display: "flex", gap: "8px", "margin-top": "4px" }}>
                      <button
                        class="btn-secondary"
                        onClick={() => void api.revealPath(res().output_dir)}
                      >
                        <FolderOpen size={13} />
                        <span>Open Folder</span>
                      </button>
                      <Show when={res().pdf_path}>
                        {(pdf) => (
                          <button
                            class="btn-secondary"
                            onClick={() => void api.revealPath(pdf())}
                          >
                            <FileText size={13} />
                            <span>Open PDF</span>
                          </button>
                        )}
                      </Show>
                    </div>
                  </Show>
                </div>
              )}
            </Show>

            {/* Batch All-Albums Result */}
            <Show when={batchResult()}>
              {(res) => (
                <div class="export-result-box">
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "8px",
                      "font-weight": 600,
                      color: "#76c893",
                    }}
                  >
                    <CheckCircle2 size={16} />
                    <span>Batch Export Complete</span>
                  </div>
                  <div style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                    {res().albums_exported.length} album
                    {res().albums_exported.length === 1 ? "" : "s"} exported (
                    {res().total_jpegs_written}{" "}
                    {copyOriginals() ? "original file" : "JPEG print"}
                    {res().total_jpegs_written === 1 ? "" : "s"}) to:
                  </div>
                  <div
                    style={{
                      "font-size": "11px",
                      color: "var(--text-muted)",
                      "word-break": "break-all",
                    }}
                  >
                    {res().output_dir}
                  </div>
                  <Show when={res().skipped_albums.length > 0}>
                    <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                      Skipped (no placed photos): {res().skipped_albums.join(", ")}
                    </div>
                  </Show>
                  <Show when={api.isTauri()}>
                    <div style={{ display: "flex", gap: "8px", "margin-top": "4px" }}>
                      <button
                        class="btn-secondary"
                        onClick={() => void api.revealPath(res().output_dir)}
                      >
                        <FolderOpen size={13} />
                        <span>Open Folder</span>
                      </button>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          </div>

          <div class="modal-footer">
            <button
              class="btn-secondary"
              disabled={exporting()}
              onClick={props.onClose}
            >
              Close
            </button>
            <button
              class="btn-primary"
              disabled={
                exporting() ||
                (scope() === "all" && batchSummary().ready.length === 0)
              }
              onClick={() => void handleExport()}
            >
              <Download size={13} />
              <span>
                {exporting()
                  ? "Exporting..."
                  : scope() === "all"
                  ? "Export All Albums"
                  : "Export Album"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
