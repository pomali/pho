import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Download,
  GripVertical,
  Plus,
  Trash2,
} from "lucide-solid";
import * as api from "../api";
import { thumbUrl, type AlbumRecord, type SpreadRecord } from "../types";

interface StoryboardViewProps {
  album: AlbumRecord;
  onOpenSpread: (spreadId: number) => void;
  onOpenExport: () => void;
  onToast: (msg: string) => void;
}

export function StoryboardView(props: StoryboardViewProps) {
  const [spreads, setSpreads] = createSignal<SpreadRecord[]>([]);
  const [cols, setCols] = createSignal(3);
  const [draggedId, setDraggedId] = createSignal<number | null>(null);
  const [dragOverId, setDragOverId] = createSignal<number | null>(null);

  const load = async (albumId: number) => {
    try {
      const list = await api.getAlbumSpreads(albumId);
      setSpreads(list);
    } catch (e) {
      props.onToast(`Failed to load storyboard: ${String(e)}`);
    }
  };

  createEffect(() => {
    const id = props.album.id;
    void load(id);
    let alive = true;
    let unlisten: (() => void) | undefined;
    void api
      .subscribeEvent<{ kind: string; album_id: number | null }>(
        "pho-sync",
        (evt) => {
          if (!alive) return;
          if (
            evt.kind === "spreads" ||
            evt.kind === "album" ||
            evt.kind === "library"
          ) {
            if (evt.album_id === null || evt.album_id === id) {
              void load(id);
            }
          }
        }
      )
      .then((fn) => {
        if (!alive) fn();
        else unlisten = fn;
      });
    onCleanup(() => {
      alive = false;
      unlisten?.();
    });
  });

  const spreadW = () => props.album.page_width_mm * 2;
  const spreadH = () => props.album.page_height_mm;
  const totalPrints = () =>
    spreads().reduce((sum, sp) => sum + sp.items.length, 0);

  const commitReorder = async (nextList: SpreadRecord[]) => {
    setSpreads(nextList);
    const updated = await api.reorderSpreads(
      props.album.id,
      nextList.map((s) => s.id)
    );
    setSpreads(updated);
  };

  const handleDropOn = (targetId: number) => {
    const srcId = draggedId();
    setDraggedId(null);
    setDragOverId(null);
    if (srcId === null || srcId === targetId) return;

    const list = [...spreads()];
    const fromIdx = list.findIndex((s) => s.id === srcId);
    const toIdx = list.findIndex((s) => s.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;

    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    void commitReorder(list);
  };

  const nudgeSpread = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    const list = [...spreads()];
    if (target < 0 || target >= list.length) return;
    const [moved] = list.splice(idx, 1);
    list.splice(target, 0, moved);
    void commitReorder(list);
  };

  const handleAddSpread = async () => {
    const list = await api.createSpread(props.album.id);
    setSpreads(list);
  };

  const handleDeleteSpread = async (spreadId: number) => {
    const list = await api.deleteSpread(props.album.id, spreadId);
    setSpreads(list);
  };

  return (
    <div class="storyboard-shell">
      <div class="studio-toolbar">
        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span
            class="album-dot"
            style={{
              background: props.album.accent_color,
              width: "10px",
              height: "10px",
            }}
          />
          <span style={{ "font-weight": 600 }}>{props.album.name}</span>
          <span class="album-meta-pill">
            {spreads().length} spread{spreads().length === 1 ? "" : "s"} ·{" "}
            {totalPrints()} print{totalPrints() === 1 ? "" : "s"} ·{" "}
            {props.album.page_width_mm}×{props.album.page_height_mm} mm
          </span>
        </div>

        <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
          <span style={{ "font-size": "11px", color: "var(--text-muted)" }}>
            Columns
          </span>
          <div class="segmented">
            {[2, 3, 4].map((n) => (
              <button
                class={`segmented-btn ${cols() === n ? "active" : ""}`}
                onClick={() => setCols(n)}
              >
                {n}
              </button>
            ))}
          </div>

          <button class="btn-secondary" onClick={() => void handleAddSpread()}>
            <Plus size={13} />
            <span>Add Spread</span>
          </button>

          <button
            class="btn-primary"
            disabled={spreads().length === 0}
            onClick={props.onOpenExport}
          >
            <Download size={13} />
            <span>Export Print Files</span>
          </button>
        </div>
      </div>

      <div class="storyboard-scroll">
        <Show
          when={spreads().length > 0}
          fallback={
            <div class="empty-state">
              <div class="empty-icon">
                <BookOpen size={24} />
              </div>
              <div class="empty-title">No spreads to pace yet</div>
              <div class="empty-desc">
                Add photos to this album (or run Auto-Layout in Spread Studio)
                to review visual flow across the whole book here.
              </div>
              <button class="btn-primary" onClick={() => void handleAddSpread()}>
                <Plus size={14} />
                <span>Create First Spread</span>
              </button>
            </div>
          }
        >
          <div
            class="storyboard-grid"
            style={{
              "grid-template-columns": `repeat(${cols()}, minmax(0, 1fr))`,
            }}
          >
            <For each={spreads()}>
              {(sp, idx) => (
                <div
                  class={`storyboard-card ${
                    dragOverId() === sp.id ? "drag-over" : ""
                  } ${draggedId() === sp.id ? "dragging" : ""}`}
                  draggable={true}
                  onDragStart={() => setDraggedId(sp.id)}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setDragOverId(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverId() !== sp.id) setDragOverId(sp.id);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOn(sp.id);
                  }}
                  onDblClick={() => props.onOpenSpread(sp.id)}
                >
                  {/* Spread Visual Preview */}
                  <div
                    class="storyboard-book"
                    style={{
                      "aspect-ratio": `${spreadW()} / ${spreadH()}`,
                      background: sp.background_color,
                    }}
                    onClick={() => props.onOpenSpread(sp.id)}
                    title="Click to edit in Spread Studio · Drag card to reorder"
                  >
                    <div class="ctx-spread-spine" />
                    <For each={sp.items}>
                      {(it) => (
                        <div
                          class="ctx-spread-item"
                          style={{
                            left: `${(it.x_mm / spreadW()) * 100}%`,
                            top: `${(it.y_mm / spreadH()) * 100}%`,
                            width: `${(it.width_mm / spreadW()) * 100}%`,
                            height: `${(it.height_mm / spreadH()) * 100}%`,
                          }}
                        >
                          <img
                            src={thumbUrl(it.thumb_key)}
                            alt={it.file_name}
                            loading="lazy"
                            draggable={false}
                            style={{
                              "object-fit":
                                it.sizing_mode === "fit_short_edge"
                                  ? "contain"
                                  : "cover",
                              "object-position": `${it.crop_x * 100}% ${
                                it.crop_y * 100
                              }%`,
                            }}
                          />
                        </div>
                      )}
                    </For>
                  </div>

                  {/* Color Harmony Ribbon */}
                  <div class="storyboard-palette-ribbon" title="Spread color flow">
                    <For each={sp.items}>
                      {(it) => (
                        <span
                          style={{
                            flex: 1,
                            height: "100%",
                            background: it.dominant_hex,
                          }}
                        />
                      )}
                    </For>
                  </div>

                  {/* Card Footer */}
                  <div class="storyboard-card-footer">
                    <div
                      style={{
                        display: "flex",
                        "align-items": "center",
                        gap: "6px",
                        "min-width": 0,
                      }}
                    >
                      <GripVertical
                        size={13}
                        style={{ color: "var(--text-muted)", cursor: "grab" }}
                      />
                      <span style={{ "font-weight": 600 }}>
                        pp. {idx() * 2 + 1}–{idx() * 2 + 2}
                      </span>
                      <Show when={sp.title}>
                        <span
                          style={{
                            color: "var(--text-muted)",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                          }}
                        >
                          · {sp.title}
                        </span>
                      </Show>
                    </div>

                    <div style={{ display: "flex", "align-items": "center", gap: "2px" }}>
                      <button
                        class="icon-btn"
                        disabled={idx() === 0}
                        title="Move earlier"
                        onClick={() => nudgeSpread(idx(), -1)}
                      >
                        <ArrowLeft size={12} />
                      </button>
                      <button
                        class="icon-btn"
                        disabled={idx() === spreads().length - 1}
                        title="Move later"
                        onClick={() => nudgeSpread(idx(), 1)}
                      >
                        <ArrowRight size={12} />
                      </button>
                      <button
                        class="icon-btn danger"
                        title="Delete spread"
                        onClick={() => void handleDeleteSpread(sp.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}
