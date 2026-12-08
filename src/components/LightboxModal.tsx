import {
  For,
  Show,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  Printer,
  Sparkles,
  X,
} from "lucide-solid";
import * as api from "../api";
import { embeddingVersion, hasEmbedding } from "../ml/semanticEngine";
import { evaluatePrintQuality } from "../utils/printQuality";
import {
  formatBytes,
  formatDateTime,
  previewUrl,
  thumbUrl,
  type AlbumRecord,
  type PhotoAlbumSpreadContext,
  type PhotoRecord,
  type SpreadRecord,
  type TagRecord,
} from "../types";

interface LightboxModalProps {
  photo: PhotoRecord | null;
  albums: AlbumRecord[];
  tags: TagRecord[];
  hasPrev: boolean;
  hasNext: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleAlbum: (
    photoId: number,
    albumId: number,
    member: boolean
  ) => Promise<void> | void;
  onToggleTag: (photoId: number, tagId: number, active: boolean) => void;
  onToggleHidden: (photoId: number, hidden: boolean) => void;
  onOpenSpreadInStudio: (albumId: number, spreadId: number) => void;
  onFindSimilar?: (photo: PhotoRecord) => void;
}

function MiniSpreadPreview(props: {
  spread: SpreadRecord;
  pageW: number;
  pageH: number;
  highlightPhotoId?: number;
  size: "small" | "current";
  label: string;
  onClick: () => void;
}) {
  const spreadW = () => props.pageW * 2;
  const spreadH = () => props.pageH;

  return (
    <button
      class={`ctx-spread-card ${props.size}`}
      onClick={props.onClick}
      title={`${props.label} — click to open in Spread Studio`}
    >
      <div
        class="ctx-spread-canvas"
        style={{
          "aspect-ratio": `${spreadW()} / ${spreadH()}`,
          background: props.spread.background_color,
        }}
      >
        <div class="ctx-spread-spine" />
        <For each={props.spread.items}>
          {(it) => {
            const isTarget = () => props.highlightPhotoId === it.photo_id;
            return (
              <div
                class={`ctx-spread-item ${isTarget() ? "highlight" : ""}`}
                style={{
                  left: `${(it.x_mm / spreadW()) * 100}%`,
                  top: `${(it.y_mm / spreadH()) * 100}%`,
                  width: `${(it.width_mm / spreadW()) * 100}%`,
                  height: `${(it.height_mm / spreadH()) * 100}%`,
                }}
              >
                <img
                  src={thumbUrl(it.thumb_key)}
                  alt=""
                  style={{
                    "object-fit":
                      it.sizing_mode === "fit_short_edge" ? "contain" : "cover",
                    "object-position": `${it.crop_x * 100}% ${it.crop_y * 100}%`,
                  }}
                />
              </div>
            );
          }}
        </For>
      </div>
      <span class="ctx-spread-label">{props.label}</span>
    </button>
  );
}

export function LightboxModal(props: LightboxModalProps) {
  const [showFocal, setShowFocal] = createSignal(false);
  const [contexts, setContexts] = createSignal<PhotoAlbumSpreadContext[]>([]);

  const loadContexts = async (photoId: number) => {
    try {
      const list = await api.getPhotoAlbumContext(photoId);
      setContexts(list);
    } catch {
      setContexts([]);
    }
  };

  createEffect(() => {
    const p = props.photo;
    // Track album_ids length so adding/removing an album refreshes previews immediately
    const _deps = p?.album_ids.join(",");
    void _deps;
    if (p) {
      void loadContexts(p.id);
    } else {
      setContexts([]);
    }
  });

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = props.photo;
      if (!p) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT"
      ) {
        return;
      }

      if (e.key === "Escape") {
        props.onClose();
      } else if (e.key === "ArrowLeft" && props.hasPrev) {
        props.onPrev();
      } else if (e.key === "ArrowRight" && props.hasNext) {
        props.onNext();
      } else if (
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        /^[1-9]$/.test(e.key)
      ) {
        const idx = Number(e.key) - 1;
        const album = props.albums[idx];
        if (album) {
          e.preventDefault();
          const member = p.album_ids.includes(album.id);
          void Promise.resolve(props.onToggleAlbum(p.id, album.id, member)).then(
            () => void loadContexts(p.id)
          );
        }
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  return (
    <Show when={props.photo}>
      {(p) => (
        <div class="modal-backdrop" onClick={props.onClose}>
          <div class="lightbox-shell" onClick={(e) => e.stopPropagation()}>
            {/* Image Stage */}
            <div class="lightbox-stage">
              <Show when={props.hasPrev}>
                <button
                  class="lightbox-nav prev"
                  onClick={props.onPrev}
                  title="Previous (←)"
                >
                  <ChevronLeft size={20} />
                </button>
              </Show>

              <div class="lightbox-image-wrap">
                <img src={previewUrl(p().id)} alt={p().file_name} />
                <Show when={showFocal()}>
                  <div
                    class="focal-marker"
                    style={{
                      left: `${p().focal_x * 100}%`,
                      top: `${p().focal_y * 100}%`,
                    }}
                    title="Detected classical focal center"
                  />
                </Show>
              </div>

              <Show when={props.hasNext}>
                <button
                  class="lightbox-nav next"
                  onClick={props.onNext}
                  title="Next (→)"
                >
                  <ChevronRight size={20} />
                </button>
              </Show>

              {/* Album Spread Context Strip at Bottom of Stage */}
              <Show when={contexts().length > 0}>
                <div class="lightbox-spread-strip">
                  <For each={contexts()}>
                    {(ctx) => (
                      <div class="ctx-album-group">
                        <div class="ctx-album-header">
                          <span
                            class="album-dot"
                            style={{ background: ctx.accent_color }}
                          />
                          <span>{ctx.album_name}</span>
                        </div>
                        <div class="ctx-spread-row">
                          <Show
                            when={ctx.prev_spread}
                            fallback={
                              <div class="ctx-spread-placeholder">Start</div>
                            }
                          >
                            {(prev) => (
                              <MiniSpreadPreview
                                spread={prev()}
                                pageW={ctx.page_width_mm}
                                pageH={ctx.page_height_mm}
                                size="small"
                                label={`S${prev().position + 1}`}
                                onClick={() =>
                                  props.onOpenSpreadInStudio(
                                    ctx.album_id,
                                    prev().id
                                  )
                                }
                              />
                            )}
                          </Show>

                          <MiniSpreadPreview
                            spread={ctx.current_spread}
                            pageW={ctx.page_width_mm}
                            pageH={ctx.page_height_mm}
                            highlightPhotoId={p().id}
                            size="current"
                            label={`Spread ${ctx.current_spread.position + 1}`}
                            onClick={() =>
                              props.onOpenSpreadInStudio(
                                ctx.album_id,
                                ctx.current_spread.id
                              )
                            }
                          />

                          <Show
                            when={ctx.next_spread}
                            fallback={
                              <div class="ctx-spread-placeholder">End</div>
                            }
                          >
                            {(next) => (
                              <MiniSpreadPreview
                                spread={next()}
                                pageW={ctx.page_width_mm}
                                pageH={ctx.page_height_mm}
                                size="small"
                                label={`S${next().position + 1}`}
                                onClick={() =>
                                  props.onOpenSpreadInStudio(
                                    ctx.album_id,
                                    next().id
                                  )
                                }
                              />
                            )}
                          </Show>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>

            {/* Right Inspector */}
            <aside class="lightbox-inspector">
              <div class="modal-header">
                <span
                  style={{
                    overflow: "hidden",
                    "text-overflow": "ellipsis",
                    "white-space": "nowrap",
                  }}
                  title={p().file_name}
                >
                  {p().file_name}
                </span>
                <button class="icon-btn" onClick={props.onClose}>
                  <X size={16} />
                </button>
              </div>

              {/* Quick Actions */}
              <div class="inspector-section">
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    class={`btn-secondary ${showFocal() ? "active" : ""}`}
                    style={{ flex: 1 }}
                    onClick={() => setShowFocal((v) => !v)}
                  >
                    <Crosshair size={13} />
                    <span>Focal Point</span>
                  </button>
                  <button
                    class="btn-secondary"
                    style={{ flex: 1 }}
                    onClick={() => props.onToggleHidden(p().id, !p().is_hidden)}
                  >
                    {p().is_hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                    <span>{p().is_hidden ? "Unhide" : "Hide"}</span>
                  </button>
                </div>
                <Show when={props.onFindSimilar}>
                  <button
                    class="btn-secondary"
                    style={{ width: "100%", "margin-top": "6px", "justify-content": "center" }}
                    onClick={() => props.onFindSimilar?.(p())}
                    title="Find visually similar photos using CLIP or perceptual hashing (dHash)"
                  >
                    <Sparkles size={13} />
                    <span>
                      {embeddingVersion() >= 0 && hasEmbedding(p().thumb_key)
                        ? "Find Similar Photos (CLIP)"
                        : "Find Visually Similar (dHash)"}
                    </span>
                  </button>
                </Show>
              </div>

              {/* Albums (with 1–9 shortcut keys) */}
              <div class="inspector-section">
                <div class="inspector-title">Albums (Keys 1–9)</div>
                <Show
                  when={props.albums.length > 0}
                  fallback={
                    <span style={{ color: "var(--text-muted)", "font-size": "12px" }}>
                      No albums created yet.
                    </span>
                  }
                >
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                    <For each={props.albums}>
                      {(album, idx) => {
                        const member = () => p().album_ids.includes(album.id);
                        return (
                          <button
                            class={`nav-item ${member() ? "active" : ""}`}
                            onClick={() => {
                              void Promise.resolve(
                                props.onToggleAlbum(p().id, album.id, member())
                              ).then(() => void loadContexts(p().id));
                            }}
                          >
                            <span class="nav-item-left">
                              <Show when={idx() < 9}>
                                <kbd class="kbd-badge">{idx() + 1}</kbd>
                              </Show>
                              <span
                                class="album-dot"
                                style={{ background: album.accent_color }}
                              />
                              <span class="nav-label">{album.name}</span>
                            </span>
                            <span style={{ "font-size": "11px" }}>
                              {member() ? "In album" : "+ Add"}
                            </span>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </Show>
              </div>

              {/* Tags */}
              <div class="inspector-section">
                <div class="inspector-title">Theme Tags</div>
                <div class="tag-cloud" style={{ padding: 0 }}>
                  <For each={props.tags}>
                    {(tag) => {
                      const active = () => p().tag_ids.includes(tag.id);
                      return (
                        <button
                          class={`tag-pill ${active() ? "active" : ""}`}
                          onClick={() =>
                            props.onToggleTag(p().id, tag.id, active())
                          }
                        >
                          {tag.name}
                        </button>
                      );
                    }}
                  </For>
                </div>
              </div>

              {/* Classical Analysis */}
              <div class="inspector-section">
                <div class="inspector-title">Color & Composition</div>
                <div class="palette-strip">
                  <For each={p().palette}>
                    {(hex) => (
                      <div class="palette-swatch" style={{ background: hex }}>
                        {hex}
                      </div>
                    )}
                  </For>
                </div>

                <div class="metric-bar-row">
                  <div class="metric-bar-head">
                    <span>Sharpness</span>
                    <span>{Math.round(p().sharpness * 100)}%</span>
                  </div>
                  <div class="metric-track">
                    <div
                      class="metric-fill"
                      style={{ width: `${Math.round(p().sharpness * 100)}%` }}
                    />
                  </div>
                </div>

                <div class="metric-bar-row">
                  <div class="metric-bar-head">
                    <span>Visual Busyness</span>
                    <span>{Math.round(p().busyness * 100)}%</span>
                  </div>
                  <div class="metric-track">
                    <div
                      class="metric-fill"
                      style={{ width: `${Math.round(p().busyness * 100)}%` }}
                    />
                  </div>
                </div>

                <div class="metric-bar-row">
                  <div class="metric-bar-head">
                    <span>Warmth (Cool ↔ Warm)</span>
                    <span>
                      {p().warmth >= 0
                        ? `+${p().warmth.toFixed(2)}`
                        : p().warmth.toFixed(2)}
                    </span>
                  </div>
                  <div class="metric-track">
                    <div
                      class="metric-fill"
                      style={{
                        width: `${Math.round(((p().warmth + 1) / 2) * 100)}%`,
                      }}
                    />
                  </div>
                </div>

                <div class="meta-grid" style={{ "margin-top": "2px" }}>
                  <span class="meta-k">Color Family</span>
                  <span class="meta-v">
                    {p().color_family.replace("_", " ")}
                  </span>
                  <span class="meta-k">Focal Center</span>
                  <span class="meta-v">
                    {Math.round(p().focal_x * 100)}%,{" "}
                    {Math.round(p().focal_y * 100)}%
                  </span>
                </div>
              </div>

              {/* EXIF & File Metadata */}
              <div class="inspector-section">
                <div class="inspector-title">Capture &amp; File</div>
                {(() => {
                  const pq = evaluatePrintQuality(p().width, p().height);
                  return (
                    <div
                      class="print-quality-card"
                      style={{
                        background: pq.bgColor,
                        "border-color": pq.borderColor,
                      }}
                    >
                      <div class="print-quality-head">
                        <span
                          class="print-quality-label"
                          style={{ color: pq.color }}
                        >
                          <Printer size={12} />
                          <span>{pq.label}</span>
                        </span>
                        <span class="print-quality-mp">{pq.megapixelsLabel}</span>
                      </div>
                      <div class="print-quality-summary">{pq.summary}</div>
                      <div class="print-size-strip">
                        <For each={pq.sizeVerdicts}>
                          {(sv) => (
                            <span
                              class={`print-size-chip ${sv.status}`}
                              title={`${sv.label} cm print: ~${sv.dpi} DPI (${
                                sv.status === "great"
                                  ? "Crisp"
                                  : sv.status === "ok"
                                    ? "Acceptable"
                                    : "Soft / pixelated"
                              })`}
                            >
                              {sv.label}
                            </span>
                          )}
                        </For>
                      </div>
                    </div>
                  );
                })()}
                <div class="meta-grid">
                  <span class="meta-k">Captured</span>
                  <span class="meta-v">{formatDateTime(p().taken_at)}</span>
                  <span class="meta-k">Dimensions</span>
                  <span class="meta-v">
                    {p().width} × {p().height} ·{" "}
                    {evaluatePrintQuality(p().width, p().height).megapixelsLabel}{" "}
                    ({p().orientation})
                  </span>
                  <span class="meta-k">Max Print (300 DPI)</span>
                  <span class="meta-v">
                    {evaluatePrintQuality(p().width, p().height).maxPrint300Label}
                  </span>
                  <span class="meta-k">Format / Size</span>
                  <span class="meta-v">
                    {p().file_ext.toUpperCase()} · {formatBytes(p().file_size)}
                  </span>
                  <Show when={p().camera_model}>
                    <span class="meta-k">Camera</span>
                    <span class="meta-v">{p().camera_model}</span>
                  </Show>
                  <Show when={p().lens_model}>
                    <span class="meta-k">Lens</span>
                    <span class="meta-v">{p().lens_model}</span>
                  </Show>
                  <Show when={p().focal_length || p().f_number || p().iso}>
                    <span class="meta-k">Exposure</span>
                    <span class="meta-v">
                      {[
                        p().focal_length ? `${p().focal_length}mm` : null,
                        p().f_number ? `f/${p().f_number}` : null,
                        p().exposure_time ? `${p().exposure_time}s` : null,
                        p().iso ? `ISO ${p().iso}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </Show>
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </Show>
  );
}
