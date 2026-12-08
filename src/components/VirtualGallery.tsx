import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { createVirtualizer } from "@tanstack/solid-virtual";
import { Check, EyeOff, FolderPlus, ImageOff, ShieldCheck } from "lucide-solid";
import {
  thumbUrl,
  type AlbumRecord,
  type PhotoRecord,
} from "../types";
import { evaluatePrintQuality } from "../utils/printQuality";

interface VirtualGalleryProps {
  photos: PhotoRecord[];
  albums: AlbumRecord[];
  selectedIds: Set<number>;
  thumbSize: number;
  hasFolders: boolean;
  onTileClick: (photo: PhotoRecord, index: number, e: MouseEvent) => void;
  onTileDoubleClick: (photo: PhotoRecord) => void;
  onSelectSingle?: (photoId: number, index: number) => void;
  keyboardDisabled?: boolean;
  onAddFolder: () => void;
  onResetFilters: () => void;
}

const GAP = 10;

export function VirtualGallery(props: VirtualGalleryProps) {
  let scrollRef: HTMLDivElement | undefined;
  const [containerWidth, setContainerWidth] = createSignal(1000);

  onMount(() => {
    if (!scrollRef) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(Math.max(300, entry.contentRect.width));
      }
    });
    ro.observe(scrollRef);
    setContainerWidth(Math.max(300, scrollRef.clientWidth));
    onCleanup(() => ro.disconnect());
  });

  const columns = createMemo(() => {
    const inner = containerWidth() - 32; // horizontal padding
    return Math.max(2, Math.floor((inner + GAP) / (props.thumbSize + GAP)));
  });

  const cellHeight = createMemo(() => {
    const inner = containerWidth() - 32;
    const cols = columns();
    const cellW = (inner - GAP * (cols - 1)) / cols;
    return Math.round(cellW * 0.82);
  });

  const rowCount = createMemo(() =>
    Math.ceil(props.photos.length / columns())
  );

  const albumColorMap = createMemo(() => {
    const map = new Map<number, string>();
    for (const a of props.albums) {
      map.set(a.id, a.accent_color);
    }
    return map;
  });

  const virtualizer = createVirtualizer({
    get count() {
      return rowCount();
    },
    getScrollElement: () => scrollRef ?? null,
    estimateSize: () => cellHeight() + GAP,
    overscan: 5,
  });

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (props.keyboardDisabled || !props.onSelectSingle) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.key !== "ArrowLeft" &&
        e.key !== "ArrowRight" &&
        e.key !== "ArrowUp" &&
        e.key !== "ArrowDown"
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT"
      ) {
        return;
      }

      if (props.selectedIds.size !== 1 || props.photos.length === 0) return;

      const selectedId = Array.from(props.selectedIds)[0];
      const idx = props.photos.findIndex((p) => p.id === selectedId);
      if (idx < 0) return;

      const cols = columns();
      const last = props.photos.length - 1;
      let nextIdx = idx;
      if (e.key === "ArrowRight") nextIdx = Math.min(last, idx + 1);
      else if (e.key === "ArrowLeft") nextIdx = Math.max(0, idx - 1);
      else if (e.key === "ArrowDown") nextIdx = Math.min(last, idx + cols);
      else if (e.key === "ArrowUp") nextIdx = Math.max(0, idx - cols);

      if (nextIdx !== idx) {
        e.preventDefault();
        props.onSelectSingle(props.photos[nextIdx].id, nextIdx);
        virtualizer.scrollToIndex(Math.floor(nextIdx / cols), {
          align: "auto",
        });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <div ref={scrollRef} class="gallery-scroll">
      <Show
        when={props.photos.length > 0}
        fallback={
          <Show
            when={props.hasFolders}
            fallback={
              <div class="empty-state">
                <div class="empty-icon">
                  <FolderPlus size={26} />
                </div>
                <div class="empty-title">Start with your year’s photo folder</div>
                <div class="empty-desc">
                  Pho indexes your photos strictly read-only — your originals stay
                  untouched on disk while you curate multiple print albums.
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    "align-items": "center",
                    gap: "7px",
                    padding: "7px 12px",
                    "border-radius": "8px",
                    background: "rgba(90, 164, 105, 0.12)",
                    border: "1px solid rgba(90, 164, 105, 0.3)",
                    color: "#9fd8aa",
                    "font-size": "12px",
                    "max-width": "440px",
                  }}
                >
                  <ShieldCheck size={15} style={{ "flex-shrink": 0 }} />
                  <span>
                    No photos ever leave your computer — everything, including local
                    AI search &amp; tagging, runs 100% on your device.
                  </span>
                </div>
                <button class="btn-primary" onClick={props.onAddFolder}>
                  <FolderPlus size={14} />
                  <span>Choose Photo Folder</span>
                </button>
              </div>
            }
          >
            <div class="empty-state">
              <div class="empty-icon">
                <ImageOff size={24} />
              </div>
              <div class="empty-title">No photos match these filters</div>
              <div class="empty-desc">
                Try relaxing your color, sharpness, or composition filters.
              </div>
              <button class="btn-secondary" onClick={props.onResetFilters}>
                Reset Filters
              </button>
            </div>
          </Show>
        }
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          <For each={virtualizer.getVirtualItems()}>
            {(vRow) => {
              const startIdx = () => vRow.index * columns();
              const rowPhotos = () =>
                props.photos.slice(startIdx(), startIdx() + columns());

              return (
                <div
                  class="gallery-row"
                  style={{
                    transform: `translateY(${vRow.start}px)`,
                    height: `${cellHeight()}px`,
                    "grid-template-columns": `repeat(${columns()}, minmax(0, 1fr))`,
                  }}
                >
                  <For each={rowPhotos()}>
                    {(photo, localIdx) => {
                      const absIdx = () => startIdx() + localIdx();
                      const isSelected = () => props.selectedIds.has(photo.id);
                      const pq = evaluatePrintQuality(photo.width, photo.height);

                      return (
                        <div
                          class={`photo-tile ${isSelected() ? "selected" : ""} ${photo.is_hidden ? "is-hidden" : ""}`}
                          style={{ height: `${cellHeight()}px` }}
                          onClick={(e) => props.onTileClick(photo, absIdx(), e)}
                          onDblClick={() => props.onTileDoubleClick(photo)}
                        >
                          <img
                            src={thumbUrl(photo.thumb_key)}
                            alt={photo.file_name}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                          />

                          <Show when={photo.is_hidden}>
                            <div
                              class="tile-hidden-overlay"
                              title="Hidden photo (press H to restore)"
                            >
                              <EyeOff size={20} />
                            </div>
                          </Show>

                          <div class="tile-overlay-top">
                            <div class="tile-check">
                              <Show when={isSelected()}>
                                <Check size={12} strokeWidth={3} />
                              </Show>
                            </div>
                            <div class="tile-badges">
                              <Show when={photo.is_hidden}>
                                <span
                                  class="tile-hidden-badge"
                                  title="Hidden (non-destructive)"
                                >
                                  <EyeOff size={10} />
                                  <span>Hidden</span>
                                </span>
                              </Show>
                              <Show when={photo.sharpness < 0.28}>
                                <span
                                  class="tile-blur-badge"
                                  title="Low sharpness detected"
                                >
                                  Soft
                                </span>
                              </Show>
                              <Show when={pq.tier === "low" || pq.tier === "fair"}>
                                <span
                                  class={`tile-res-badge ${pq.tier}`}
                                  title={`${pq.label} · ${pq.megapixelsLabel} (max ${pq.maxPrint300Label} @ 300 DPI) — ${pq.summary}`}
                                >
                                  {pq.shortLabel}
                                </span>
                              </Show>
                            </div>
                          </div>

                          <div class="tile-overlay-bottom">
                            <span class="tile-meta-text">{photo.file_name}</span>
                            <div class="tile-meta-right">
                              <span
                                class="tile-res-pill"
                                title={`${pq.label} · ${photo.width}×${photo.height} (max ${pq.maxPrint300Label} @ 300 DPI)`}
                              >
                                <span
                                  class="tile-res-dot"
                                  style={{ background: pq.color }}
                                />
                                <span>{pq.megapixelsLabel}</span>
                              </span>
                              <span
                                style={{
                                  width: "9px",
                                  height: "9px",
                                  "border-radius": "50%",
                                  background: photo.dominant_hex,
                                  border: "1px solid rgba(255,255,255,0.4)",
                                  "flex-shrink": 0,
                                }}
                                title={`Dominant ${photo.dominant_hex}`}
                              />
                            </div>
                          </div>

                          <Show when={photo.album_ids.length > 0}>
                            <div class="tile-album-dots">
                              <For each={photo.album_ids.slice(0, 4)}>
                                {(aid) => (
                                  <span
                                    class="tile-album-dot"
                                    style={{
                                      background:
                                        albumColorMap().get(aid) ?? "#e59352",
                                    }}
                                  />
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
