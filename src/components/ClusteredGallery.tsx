import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  EyeOff,
  FolderPlus,
  ImageOff,
} from "lucide-solid";
import {
  COLOR_FAMILIES,
  thumbUrl,
  type AlbumRecord,
  type EventRecord,
  type PhotoRecord,
} from "../types";
import {
  aiDownloadPct,
  aiIndexedCount,
  aiStatus,
  aiTotalCount,
  clusterPhotosByClip,
  embeddingVersion,
  indexPhotosWithClip,
} from "../ml/semanticEngine";
import { ensurePhashes, hammingDistance } from "../utils/phash";
import { evaluatePrintQuality } from "../utils/printQuality";

export type ClusterGroupBy = "event" | "month" | "color" | "visual" | "clip";

interface ClusteredGalleryProps {
  photos: PhotoRecord[];
  albums: AlbumRecord[];
  events: EventRecord[];
  selectedIds: Set<number>;
  thumbSize: number;
  hasFolders: boolean;
  onTileClick: (photo: PhotoRecord, index: number, e: MouseEvent) => void;
  onTileDoubleClick: (photo: PhotoRecord) => void;
  onSelectCluster: (photoIds: number[]) => void;
  onSelectSingle?: (photoId: number, index: number) => void;
  keyboardDisabled?: boolean;
  onAddFolder: () => void;
  onResetFilters: () => void;
}

interface PhotoCluster {
  key: string;
  title: string;
  subtitle: string;
  accent?: string;
  photos: Array<{ photo: PhotoRecord; flatIndex: number }>;
  palette: string[];
}

export function ClusteredGallery(props: ClusteredGalleryProps) {
  const [groupBy, setGroupBy] = createSignal<ClusterGroupBy>("event");
  const [clipSim, setClipSim] = createSignal(0.78);
  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set());
  const [activeClusterKey, setActiveClusterKey] = createSignal<string | null>(null);
  const [hashMap, setHashMap] = createSignal<Map<number, string>>(new Map());
  const [hashing, setHashing] = createSignal(false);
  const sectionRefs = new Map<string, HTMLElement>();

  createEffect(() => {
    if (groupBy() !== "visual") return;
    const list = props.photos;
    if (list.length === 0) return;
    setHashing(true);
    void ensurePhashes(list)
      .then(setHashMap)
      .finally(() => setHashing(false));
  });

  const albumColorMap = createMemo(() => {
    const map = new Map<number, string>();
    for (const a of props.albums) map.set(a.id, a.accent_color);
    return map;
  });

  const eventMap = createMemo(() => {
    const map = new Map<number, EventRecord>();
    for (const e of props.events) map.set(e.id, e);
    return map;
  });

  const colorLabelMap = new Map<string, { label: string; hex: string }>(
    COLOR_FAMILIES.map((c) => [c.key, { label: c.label, hex: c.hex }])
  );

  const clusters = createMemo<PhotoCluster[]>(() => {
    const list = props.photos;
    if (list.length === 0) return [];
    const mode = groupBy();

    const makePalette = (items: Array<{ photo: PhotoRecord }>) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const it of items) {
        if (!seen.has(it.photo.dominant_hex)) {
          seen.add(it.photo.dominant_hex);
          out.push(it.photo.dominant_hex);
          if (out.length >= 5) break;
        }
      }
      return out;
    };

    if (mode === "clip") {
      // Subscribe to embedding updates as CLIP finishes indexing
      void embeddingVersion();
      const res = clusterPhotosByClip(list, clipSim());
      const groups: PhotoCluster[] = res.groups.map((g, idx) => {
        const items = g.indices.map((flatIndex) => ({
          photo: list[flatIndex],
          flatIndex,
        }));
        return {
          key: g.key,
          title: `Semantic Theme ${idx + 1}`,
          subtitle: `${items.length} related photos`,
          accent: items[0]?.photo.dominant_hex,
          photos: items,
          palette: makePalette(items),
        };
      });

      if (res.singleIndices.length > 0) {
        const items = res.singleIndices.map((flatIndex) => ({
          photo: list[flatIndex],
          flatIndex,
        }));
        groups.push({
          key: "clip-singles",
          title: "Unique Scenes",
          subtitle: `${items.length} distinct photo${items.length === 1 ? "" : "s"}`,
          photos: items,
          palette: makePalette(items),
        });
      }

      if (res.unembeddedIndices.length > 0) {
        const items = res.unembeddedIndices.map((flatIndex) => ({
          photo: list[flatIndex],
          flatIndex,
        }));
        groups.push({
          key: "clip-unindexed",
          title: "Not Yet Indexed by CLIP",
          subtitle: `${items.length} photo${items.length === 1 ? "" : "s"} — click “Index with CLIP” above`,
          photos: items,
          palette: makePalette(items),
        });
      }
      return groups;
    }

    if (mode === "visual") {
      const hashes = hashMap();
      const used = new Set<number>();
      const groups: PhotoCluster[] = [];
      const singles: Array<{ photo: PhotoRecord; flatIndex: number }> = [];

      const scan = list.slice(0, 1200);
      for (let i = 0; i < scan.length; i++) {
        const p = scan[i];
        if (used.has(p.id)) continue;
        const ha = hashes.get(p.id);
        if (!ha) {
          singles.push({ photo: p, flatIndex: i });
          used.add(p.id);
          continue;
        }
        const items: Array<{ photo: PhotoRecord; flatIndex: number }> = [
          { photo: p, flatIndex: i },
        ];
        used.add(p.id);

        for (let j = i + 1; j < scan.length; j++) {
          const other = scan[j];
          if (used.has(other.id)) continue;
          if (Math.abs(p.aspect_ratio - other.aspect_ratio) > 0.35) continue;
          const hb = hashes.get(other.id);
          if (hb && hammingDistance(ha, hb) <= 14) {
            items.push({ photo: other, flatIndex: j });
            used.add(other.id);
          }
        }

        if (items.length >= 2) {
          groups.push({
            key: `vis-${p.id}`,
            title: `Visual Cluster ${groups.length + 1}`,
            subtitle: `${items.length} similar shots`,
            accent: p.dominant_hex,
            photos: items,
            palette: makePalette(items),
          });
        } else {
          singles.push(items[0]);
        }
      }

      if (list.length > 1200) {
        for (let i = 1200; i < list.length; i++) {
          singles.push({ photo: list[i], flatIndex: i });
        }
      }

      groups.sort((a, b) => b.photos.length - a.photos.length);
      if (singles.length > 0) {
        groups.push({
          key: "vis-unique",
          title: "Unique Shots",
          subtitle: `${singles.length} distinct photo${singles.length === 1 ? "" : "s"}`,
          photos: singles,
          palette: makePalette(singles),
        });
      }
      return groups;
    }

    const bucketMap = new Map<
      string,
      {
        title: string;
        subtitle: string;
        accent?: string;
        sortKey: number;
        items: Array<{ photo: PhotoRecord; flatIndex: number }>;
      }
    >();

    list.forEach((photo, flatIndex) => {
      let key: string;
      let title: string;
      let subtitle = "";
      let accent: string | undefined;
      let sortKey = photo.taken_at;

      if (mode === "event") {
        const ev = photo.event_id ? eventMap().get(photo.event_id) : undefined;
        if (ev) {
          key = `ev-${ev.id}`;
          title = ev.title;
          sortKey = ev.start_ts;
        } else {
          const d = new Date(photo.taken_at * 1000);
          key = `day-${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
          title = d.toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
          });
          sortKey = photo.taken_at;
        }
      } else if (mode === "month") {
        const d = new Date(photo.taken_at * 1000);
        const y = d.getFullYear();
        const m = d.getMonth();
        key = `m-${y}-${String(m).padStart(2, "0")}`;
        title = d.toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        });
        sortKey = y * 100 + m;
      } else {
        const cf = colorLabelMap.get(photo.color_family);
        key = `c-${photo.color_family}`;
        title = cf ? `${cf.label} Tones` : photo.color_family;
        accent = cf?.hex;
        sortKey = COLOR_FAMILIES.findIndex((c) => c.key === photo.color_family);
      }

      let b = bucketMap.get(key);
      if (!b) {
        b = { title, subtitle, accent, sortKey, items: [] };
        bucketMap.set(key, b);
      }
      b.items.push({ photo, flatIndex });
    });

    const entries = Array.from(bucketMap.entries());
    if (mode === "color") {
      entries.sort((a, b) => b[1].items.length - a[1].items.length);
    } else {
      entries.sort((a, b) => b[1].sortKey - a[1].sortKey);
    }

    return entries.map(([key, b]) => ({
      key,
      title: b.title,
      subtitle: `${b.items.length} photo${b.items.length === 1 ? "" : "s"}`,
      accent: b.accent,
      photos: b.items,
      palette: makePalette(b.items),
    }));
  });

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const cellHeight = () => Math.round(props.thumbSize * 0.82);

  const jumpToCluster = (delta: number) => {
    const list = clusters();
    if (list.length === 0) return;

    // Determine current cluster from activeClusterKey or currently selected photo
    let curIdx = activeClusterKey()
      ? list.findIndex((c) => c.key === activeClusterKey())
      : -1;
    if (curIdx < 0 && props.selectedIds.size > 0) {
      const firstSel = Array.from(props.selectedIds)[0];
      curIdx = list.findIndex((c) =>
        c.photos.some((entry) => entry.photo.id === firstSel)
      );
    }

    const nextIdx =
      curIdx < 0
        ? delta > 0
          ? 0
          : list.length - 1
        : Math.max(0, Math.min(list.length - 1, curIdx + delta));

    const target = list[nextIdx];
    if (!target) return;

    setActiveClusterKey(target.key);
    // Ensure expanded so photos are visible
    if (collapsed().has(target.key)) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(target.key);
        return next;
      });
    }

    const firstEntry = target.photos[0];
    if (firstEntry && props.onSelectSingle) {
      props.onSelectSingle(firstEntry.photo.id, firstEntry.flatIndex);
    }

    const el = sectionRefs.get(target.key);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (props.keyboardDisabled) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT"
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "j" || e.key === "]") {
        e.preventDefault();
        jumpToCluster(1);
      } else if (key === "k") {
        e.preventDefault();
        jumpToCluster(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
  });

  return (
    <div class="gallery-scroll" style={{ padding: "12px 16px 80px" }}>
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
              <button class="btn-secondary" onClick={props.onResetFilters}>
                Reset Filters
              </button>
            </div>
          </Show>
        }
      >
        {/* Cluster Mode Bar */}
        <div
          style={{
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            "margin-bottom": "14px",
            gap: "10px",
            "flex-wrap": "wrap",
          }}
        >
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <span style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
              Cluster by:
            </span>
            <div class="segmented">
              {(
                [
                  { k: "event", l: "Events" },
                  { k: "month", l: "Month" },
                  { k: "color", l: "Color" },
                  { k: "visual", l: "Visual (dHash)" },
                  { k: "clip", l: "Semantic (CLIP)" },
                ] as const
              ).map((opt) => (
                <button
                  class={`segmented-btn ${groupBy() === opt.k ? "active" : ""}`}
                  onClick={() => setGroupBy(opt.k)}
                >
                  {opt.l}
                </button>
              ))}
            </div>
            <Show when={groupBy() === "clip"}>
              <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                {[
                  { label: "Tight", val: 0.84 },
                  { label: "Normal", val: 0.78 },
                  { label: "Broad", val: 0.72 },
                ].map((opt) => (
                  <button
                    class={`mini-chip ${clipSim() === opt.val ? "active" : ""}`}
                    onClick={() => setClipSim(opt.val)}
                  >
                    {opt.label}
                  </button>
                ))}
                <button
                  class="btn-secondary"
                  style={{ padding: "3px 8px", "font-size": "11px" }}
                  disabled={aiStatus() === "loading" || aiStatus() === "indexing"}
                  onClick={() => void indexPhotosWithClip(props.photos)}
                >
                  <Brain size={12} />
                  <span>
                    {aiStatus() === "loading"
                      ? `Loading ${aiDownloadPct()}%`
                      : aiStatus() === "indexing"
                        ? `Indexing ${aiIndexedCount()}/${aiTotalCount()}`
                        : "Index with CLIP"}
                  </span>
                </button>
              </div>
            </Show>
            <Show when={hashing()}>
              <span style={{ "font-size": "11px", color: "var(--accent)" }}>
                Computing visual clusters...
              </span>
            </Show>
          </div>
          <span style={{ "font-size": "11px", color: "var(--text-muted)" }}>
            {clusters().length} cluster{clusters().length === 1 ? "" : "s"}
          </span>
        </div>

        {/* Cluster Sections */}
        <div style={{ display: "flex", "flex-direction": "column", gap: "18px" }}>
          <For each={clusters()}>
            {(cluster) => {
              const isCollapsed = () => collapsed().has(cluster.key);
              const allSelected = () =>
                cluster.photos.length > 0 &&
                cluster.photos.every((it) => props.selectedIds.has(it.photo.id));

              return (
                <section
                  ref={(el) => sectionRefs.set(cluster.key, el)}
                  style={{
                    background: "rgba(255,255,255,0.015)",
                    border:
                      activeClusterKey() === cluster.key
                        ? "1px solid rgba(229, 147, 82, 0.55)"
                        : "1px solid var(--border)",
                    "border-radius": "10px",
                    padding: "10px 12px",
                    "scroll-margin-top": "12px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      "align-items": "center",
                      "justify-content": "space-between",
                      gap: "10px",
                      cursor: "pointer",
                      "margin-bottom": isCollapsed() ? "0" : "10px",
                    }}
                    onClick={() => toggleCollapse(cluster.key)}
                  >
                    <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                      <Show
                        when={isCollapsed()}
                        fallback={<ChevronDown size={14} style={{ color: "var(--text-muted)" }} />}
                      >
                        <ChevronRight size={14} style={{ color: "var(--text-muted)" }} />
                      </Show>
                      <Show when={cluster.accent}>
                        {(hex) => (
                          <span
                            class="album-dot"
                            style={{ background: hex(), width: "9px", height: "9px" }}
                          />
                        )}
                      </Show>
                      <span style={{ "font-weight": 600, "font-size": "13px" }}>
                        {cluster.title}
                      </span>
                      <span style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                        {cluster.subtitle}
                      </span>
                      <div style={{ display: "flex", gap: "3px", "margin-left": "4px" }}>
                        <For each={cluster.palette}>
                          {(hex) => (
                            <span
                              style={{
                                width: "8px",
                                height: "8px",
                                "border-radius": "50%",
                                background: hex,
                                border: "1px solid rgba(255,255,255,0.2)",
                              }}
                            />
                          )}
                        </For>
                      </div>
                    </div>

                    <button
                      class={`mini-chip ${allSelected() ? "active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onSelectCluster(
                          cluster.photos.map((it) => it.photo.id)
                        );
                      }}
                    >
                      {allSelected() ? "Selected" : "Select cluster"}
                    </button>
                  </div>

                  <Show when={!isCollapsed()}>
                    <div
                      style={{
                        display: "grid",
                        "grid-template-columns": `repeat(auto-fill, minmax(${props.thumbSize}px, 1fr))`,
                        gap: "10px",
                      }}
                    >
                      <For each={cluster.photos}>
                        {(entry) => {
                          const photo = entry.photo;
                          const isSelected = () => props.selectedIds.has(photo.id);
                          const pq = evaluatePrintQuality(photo.width, photo.height);
                          return (
                            <div
                              class={`photo-tile ${isSelected() ? "selected" : ""} ${photo.is_hidden ? "is-hidden" : ""}`}
                              style={{ height: `${cellHeight()}px` }}
                              onClick={(e) =>
                                props.onTileClick(photo, entry.flatIndex, e)
                              }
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
                                    <span class="tile-hidden-badge">
                                      <EyeOff size={10} />
                                      <span>Hidden</span>
                                    </span>
                                  </Show>
                                  <Show when={photo.sharpness < 0.28}>
                                    <span class="tile-blur-badge">Soft</span>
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
                  </Show>
                </section>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
