import { For, Show, createEffect, createSignal } from "solid-js";
import { X } from "lucide-solid";
import { ALBUM_COLORS, type AlbumRecord, type CreateAlbumInput } from "../types";

interface NewAlbumModalProps {
  open: boolean;
  editingAlbum?: AlbumRecord | null;
  onClose: () => void;
  onSave: (input: CreateAlbumInput, albumId?: number) => void;
}

const PAGE_PRESETS = [
  { label: "Square 210×210 mm", w: 210, h: 210 },
  { label: "Square 250×250 mm", w: 250, h: 250 },
  { label: "Large Square 300×300 mm", w: 300, h: 300 },
  { label: "A4 Portrait 210×297 mm", w: 210, h: 297 },
  { label: "A4 Landscape 297×210 mm", w: 297, h: 210 },
];

export function NewAlbumModal(props: NewAlbumModalProps) {
  const [name, setName] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [accentColor, setAccentColor] = createSignal(ALBUM_COLORS[0]);
  const [pageW, setPageW] = createSignal(210);
  const [pageH, setPageH] = createSignal(210);
  const [marginMm, setMarginMm] = createSignal(15);
  const [gutterMm, setGutterMm] = createSignal(10);
  const [sizingMode, setSizingMode] = createSignal<"exact" | "fit_short_edge">(
    "exact"
  );
  const [shortMm, setShortMm] = createSignal(100);
  const [longMm, setLongMm] = createSignal(150);
  const [targetCount, setTargetCount] = createSignal(0);

  createEffect(() => {
    if (!props.open) return;
    const a = props.editingAlbum;
    if (a) {
      setName(a.name);
      setDescription(a.description);
      setAccentColor(a.accent_color || ALBUM_COLORS[0]);
      setPageW(a.page_width_mm);
      setPageH(a.page_height_mm);
      setMarginMm(a.margin_mm);
      setGutterMm(a.gutter_mm);
      setSizingMode(
        a.default_sizing_mode === "fit_short_edge" ? "fit_short_edge" : "exact"
      );
      setShortMm(a.default_print_short_mm);
      setLongMm(a.default_print_long_mm);
      setTargetCount(a.target_photo_count ?? 0);
    } else {
      setName("");
      setDescription("");
      setAccentColor(ALBUM_COLORS[0]);
      setPageW(210);
      setPageH(210);
      setMarginMm(15);
      setGutterMm(10);
      setSizingMode("exact");
      setShortMm(100);
      setLongMm(150);
      setTargetCount(0);
    }
  });

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) return;
    props.onSave(
      {
        name: trimmed,
        description: description().trim(),
        accent_color: accentColor(),
        page_width_mm: pageW(),
        page_height_mm: pageH(),
        margin_mm: marginMm(),
        gutter_mm: gutterMm(),
        default_sizing_mode: sizingMode(),
        default_print_short_mm: shortMm(),
        default_print_long_mm: longMm(),
        target_photo_count: Math.max(0, Math.round(targetCount() || 0)),
      },
      props.editingAlbum?.id
    );
    props.onClose();
  };

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <form
          class="modal-card"
          onClick={(e) => e.stopPropagation()}
          onSubmit={handleSubmit}
        >
          <div class="modal-header">
            <span>
              {props.editingAlbum ? "Edit Album Properties" : "Create New Album"}
            </span>
            <button type="button" class="icon-btn" onClick={props.onClose}>
              <X size={16} />
            </button>
          </div>

          <div class="modal-body">
            <div class="field">
              <label class="field-label">Album Name</label>
              <input
                class="inline-input"
                placeholder="e.g. 2025 Family Yearbook, Japan Trip, Minimalist Prints"
                value={name()}
                autofocus
                required
                onInput={(e) => setName(e.currentTarget.value)}
              />
            </div>

            <div class="field">
              <label class="field-label">Description (optional)</label>
              <input
                class="inline-input"
                placeholder="Notes, paper stock, recipient..."
                value={description()}
                onInput={(e) => setDescription(e.currentTarget.value)}
              />
            </div>

            <div class="field">
              <label class="field-label">Accent Color</label>
              <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                <For each={ALBUM_COLORS}>
                  {(c) => (
                    <button
                      type="button"
                      class={`color-dot ${accentColor() === c ? "active" : ""}`}
                      style={{
                        background: c,
                        width: "20px",
                        height: "20px",
                      }}
                      onClick={() => setAccentColor(c)}
                    />
                  )}
                </For>
                <input
                  type="color"
                  value={accentColor()}
                  onInput={(e) => setAccentColor(e.currentTarget.value)}
                  title="Custom color"
                  style={{
                    width: "24px",
                    height: "24px",
                    padding: 0,
                    border: "1px solid var(--border)",
                    "border-radius": "50%",
                    background: "transparent",
                    cursor: "pointer",
                  }}
                />
              </div>
            </div>

            <div class="field">
              <label class="field-label">Physical Page Format (mm)</label>
              <div class="comp-presets">
                <For each={PAGE_PRESETS}>
                  {(p) => (
                    <button
                      type="button"
                      class={`mini-chip ${
                        pageW() === p.w && pageH() === p.h ? "active" : ""
                      }`}
                      onClick={() => {
                        setPageW(p.w);
                        setPageH(p.h);
                      }}
                    >
                      {p.label}
                    </button>
                  )}
                </For>
              </div>
              <div class="field-row" style={{ "margin-top": "4px" }}>
                <div class="field">
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Width (mm)
                  </span>
                  <input
                    type="number"
                    class="inline-input"
                    min={80}
                    max={600}
                    value={pageW()}
                    onInput={(e) => setPageW(Number(e.currentTarget.value))}
                  />
                </div>
                <div class="field">
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Height (mm)
                  </span>
                  <input
                    type="number"
                    class="inline-input"
                    min={80}
                    max={600}
                    value={pageH()}
                    onInput={(e) => setPageH(Number(e.currentTarget.value))}
                  />
                </div>
              </div>
              <div class="field-row">
                <div class="field">
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Margin (mm)
                  </span>
                  <input
                    type="number"
                    class="inline-input"
                    min={0}
                    max={80}
                    value={marginMm()}
                    onInput={(e) => setMarginMm(Number(e.currentTarget.value))}
                  />
                </div>
                <div class="field">
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Gutter (mm)
                  </span>
                  <input
                    type="number"
                    class="inline-input"
                    min={0}
                    max={60}
                    value={gutterMm()}
                    onInput={(e) => setGutterMm(Number(e.currentTarget.value))}
                  />
                </div>
              </div>
            </div>

            <div class="field">
              <label class="field-label">Default Print Sizing Mode</label>
              <div class="segmented" style={{ width: "100%" }}>
                <button
                  type="button"
                  class={`segmented-btn ${
                    sizingMode() === "exact" ? "active" : ""
                  }`}
                  style={{ flex: 1, "justify-content": "center" }}
                  onClick={() => setSizingMode("exact")}
                >
                  Exact Size (Cropped)
                </button>
                <button
                  type="button"
                  class={`segmented-btn ${
                    sizingMode() === "fit_short_edge" ? "active" : ""
                  }`}
                  style={{ flex: 1, "justify-content": "center" }}
                  onClick={() => setSizingMode("fit_short_edge")}
                >
                  Fixed Short Edge (No Crop)
                </button>
              </div>
              <div class="field-row" style={{ "margin-top": "4px" }}>
                <div class="field">
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Short Edge (mm)
                  </span>
                  <input
                    type="number"
                    class="inline-input"
                    min={30}
                    max={400}
                    value={shortMm()}
                    onInput={(e) => setShortMm(Number(e.currentTarget.value))}
                  />
                </div>
                <Show when={sizingMode() === "exact"}>
                  <div class="field">
                    <span class="meta-k" style={{ "font-size": "11px" }}>
                      Long Edge (mm)
                    </span>
                    <input
                      type="number"
                      class="inline-input"
                      min={30}
                      max={600}
                      value={longMm()}
                      onInput={(e) => setLongMm(Number(e.currentTarget.value))}
                    />
                  </div>
                </Show>
              </div>
            </div>

            <div class="field">
              <label class="field-label">
                Expected Photo Count (optional, 0 = no target)
              </label>
              <input
                type="number"
                class="inline-input"
                min={0}
                max={2000}
                placeholder="e.g. 40"
                value={targetCount()}
                onInput={(e) =>
                  setTargetCount(Math.max(0, Number(e.currentTarget.value) || 0))
                }
              />
            </div>
          </div>

          <div class="modal-footer">
            <button
              type="button"
              class="btn-secondary"
              onClick={props.onClose}
            >
              Cancel
            </button>
            <button type="submit" class="btn-primary">
              {props.editingAlbum ? "Save Changes" : "Create Album"}
            </button>
          </div>
        </form>
      </div>
    </Show>
  );
}
