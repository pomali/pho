import { For, Show, createSignal } from "solid-js";
import {
  Brain,
  Grid2x2,
  Layers,
  LayoutGrid,
  Printer,
  RectangleHorizontal,
  RectangleVertical,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Tag,
  X,
} from "lucide-solid";
import { COLOR_FAMILIES, type LibrarySummary, type PhotoFilter } from "../types";
import {
  PRINT_QUALITY_FILTER_OPTIONS,
  printQualityFilterLabel,
} from "../utils/printQuality";
import {
  aiBackend,
  aiDownloadPct,
  aiIndexedCount,
  aiStatus,
  aiTotalCount,
} from "../ml/semanticEngine";

interface FilterBarProps {
  filter: PhotoFilter;
  summary: LibrarySummary | undefined;
  resultCount: number;
  thumbSize: number;
  aiSearchActive: boolean;
  aiQuery: string;
  similarLabel: string | null;
  libraryViewMode: "grid" | "clusters";
  onChangeLibraryViewMode: (mode: "grid" | "clusters") => void;
  onChangeThumbSize: (size: number) => void;
  onUpdateFilter: (patch: Partial<PhotoFilter>) => void;
  onResetFilters: () => void;
  onToggleAiSearch: () => void;
  onChangeAiQuery: (q: string) => void;
  onTriggerAiIndex: () => void;
  onAutoTagAi: () => void;
  onClearSimilar: () => void;
}

export function FilterBar(props: FilterBarProps) {
  const [showComp, setShowComp] = createSignal(false);
  const [showAiMenu, setShowAiMenu] = createSignal(false);

  const colorCount = (key: string) =>
    props.summary?.color_families.find((c) => c.key === key)?.count ?? 0;

  const hasCompositionFilter = () =>
    props.filter.warmth_min !== undefined ||
    props.filter.warmth_max !== undefined ||
    props.filter.sharpness_min !== undefined ||
    props.filter.busyness_min !== undefined ||
    props.filter.busyness_max !== undefined ||
    props.filter.date_from !== undefined ||
    props.filter.date_to !== undefined ||
    props.filter.exclude_album_id !== undefined ||
    Boolean(props.filter.focal_zone);

  const tsToDateInput = (ts?: number) => {
    if (!ts) return "";
    const d = new Date(ts * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const dateInputToTs = (val: string, endOfDay: boolean): number | undefined => {
    if (!val) return undefined;
    const parts = val.split("-").map(Number);
    if (parts.length !== 3) return undefined;
    const d = endOfDay
      ? new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59)
      : new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };

  const hasAnyFacet = () =>
    Boolean(props.filter.orientation) ||
    Boolean(props.filter.color_family) ||
    Boolean(props.filter.print_quality) ||
    Boolean(props.filter.search?.trim()) ||
    Boolean(props.filter.tag_ids?.length) ||
    Boolean(props.similarLabel) ||
    (props.aiSearchActive && Boolean(props.aiQuery.trim())) ||
    hasCompositionFilter();

  const isBlurryHidden = () => (props.filter.sharpness_min ?? 0) >= 0.35;

  return (
    <header class="filter-bar">
      <div class="filter-row">
        {/* Search (Keyword or CLIP Semantic) */}
        <div class="search-box">
          <Search size={13} class="search-icon" />
          <input
            class="search-input"
            placeholder={
              props.aiSearchActive
                ? "AI Search: sunset, beach, dog, coffee..."
                : "Search filename, camera, lens, tag..."
            }
            value={props.aiSearchActive ? props.aiQuery : (props.filter.search ?? "")}
            onInput={(e) => {
              if (props.aiSearchActive) {
                props.onChangeAiQuery(e.currentTarget.value);
              } else {
                props.onUpdateFilter({ search: e.currentTarget.value });
              }
            }}
          />
        </div>

        {/* Opt-in Local CLIP AI Controls */}
        <div class="popover-anchor">
          <button
            class={`btn-secondary ${
              props.aiSearchActive || aiStatus() === "ready" ? "active" : ""
            }`}
            onClick={() => {
              if (aiStatus() === "off" || aiStatus() === "error") {
                props.onTriggerAiIndex();
              } else {
                setShowAiMenu((v) => !v);
              }
            }}
            title="Local CLIP Semantic Search & Auto-Tagging (runs 100% locally in browser)"
          >
            <Brain size={13} />
            <span>
              {aiStatus() === "loading"
                ? `AI ${aiDownloadPct()}%`
                : aiStatus() === "indexing"
                  ? `AI ${aiIndexedCount()}/${aiTotalCount()}`
                  : props.aiSearchActive
                    ? "AI Search"
                    : aiStatus() === "ready"
                      ? "AI Ready"
                      : "AI"}
            </span>
          </button>

          <Show when={showAiMenu()}>
            <div
              class="popover-menu"
              style={{
                bottom: "auto",
                top: "calc(100% + 6px)",
                left: 0,
                width: "235px",
                padding: "8px",
                gap: "4px",
              }}
            >
              <div
                style={{
                  "font-size": "11px",
                  color: "var(--text-muted)",
                  padding: "2px 6px 6px",
                  "border-bottom": "1px solid var(--border)",
                }}
              >
                CLIP ViT-B/32 · {aiBackend()?.toUpperCase() ?? "Local"} ·{" "}
                {aiIndexedCount()} embedded
              </div>
              <button
                class="popover-item"
                onClick={() => {
                  props.onToggleAiSearch();
                  setShowAiMenu(false);
                }}
              >
                <Search size={12} />
                <span>
                  {props.aiSearchActive
                    ? "Switch to Filename/EXIF Search"
                    : "Use AI Semantic Search"}
                </span>
              </button>
              <button
                class="popover-item"
                onClick={() => {
                  setShowAiMenu(false);
                  props.onTriggerAiIndex();
                }}
              >
                <Sparkles size={12} />
                <span>Index Any New Photos</span>
              </button>
              <button
                class="popover-item"
                onClick={() => {
                  setShowAiMenu(false);
                  props.onAutoTagAi();
                }}
              >
                <Tag size={12} />
                <span>Auto-Tag Photos with CLIP</span>
              </button>
            </div>
          </Show>
        </div>

        {/* Orientation */}
        <div class="segmented" role="group" aria-label="Orientation">
          {[
            { key: "", label: "All orientations", icon: () => <LayoutGrid size={13} /> },
            { key: "landscape", label: "Landscape", icon: () => <RectangleHorizontal size={13} /> },
            { key: "portrait", label: "Portrait", icon: () => <RectangleVertical size={13} /> },
            { key: "square", label: "Square", icon: () => <Square size={12} /> },
          ].map((opt) => (
            <button
              class={`segmented-btn ${
                (props.filter.orientation ?? "") === opt.key ? "active" : ""
              }`}
              title={opt.label}
              aria-label={opt.label}
              onClick={() =>
                props.onUpdateFilter({
                  orientation: opt.key || undefined,
                })
              }
            >
              {opt.icon()}
            </button>
          ))}
        </div>

        {/* Dominant Color Family */}
        <div class="color-swatches" title="Filter by dominant color">
          <For each={COLOR_FAMILIES}>
            {(c) => {
              const active = () => props.filter.color_family === c.key;
              return (
                <button
                  class={`color-dot ${active() ? "active" : ""}`}
                  style={{ background: c.hex }}
                  title={`${c.label} (${colorCount(c.key)})`}
                  onClick={() =>
                    props.onUpdateFilter({
                      color_family: active() ? undefined : c.key,
                    })
                  }
                />
              );
            }}
          </For>
        </div>

        {/* Quick Hide Blurry Duds */}
        <button
          class={`btn-secondary ${isBlurryHidden() ? "active" : ""}`}
          onClick={() =>
            props.onUpdateFilter({
              sharpness_min: isBlurryHidden() ? undefined : 0.35,
            })
          }
          title="Filter out low-sharpness / blurry shots"
        >
          <Sparkles size={13} />
          <span>Crisp Only</span>
        </button>

        {/* Print Resolution Filter */}
        <div
          class={`print-filter-wrap ${props.filter.print_quality ? "active" : ""}`}
          title="Filter by source photo print resolution"
        >
          <Printer size={13} class="print-filter-icon" />
          <select
            class="print-filter-select"
            aria-label="Filter by print resolution"
            value={props.filter.print_quality ?? ""}
            onChange={(e) =>
              props.onUpdateFilter({
                print_quality: e.currentTarget.value || undefined,
              })
            }
          >
            <For each={PRINT_QUALITY_FILTER_OPTIONS}>
              {(opt) => <option value={opt.value}>{opt.label}</option>}
            </For>
          </select>
        </div>

        {/* Composition & Tone Drawer Toggle */}
        <button
          class={`btn-secondary ${
            showComp() || hasCompositionFilter() ? "active" : ""
          }`}
          onClick={() => setShowComp((v) => !v)}
        >
          <SlidersHorizontal size={13} />
          <span>Composition</span>
        </button>

        {/* Right Controls: View Mode + Sort + Size */}
        <div class="filter-right">
          <div class="segmented" role="group" aria-label="Library view mode">
            <button
              class={`segmented-btn ${props.libraryViewMode === "grid" ? "active" : ""}`}
              onClick={() => props.onChangeLibraryViewMode("grid")}
              title="Flat virtualized grid"
            >
              <Grid2x2 size={12} />
            </button>
            <button
              class={`segmented-btn ${props.libraryViewMode === "clusters" ? "active" : ""}`}
              onClick={() => props.onChangeLibraryViewMode("clusters")}
              title="Clustered view (by Event, Month, Color, or Visual dHash)"
            >
              <Layers size={12} />
            </button>
          </div>

          <span class="gallery-status">
            {props.resultCount.toLocaleString()} photo
            {props.resultCount === 1 ? "" : "s"}
          </span>

          <select
            class="select-input"
            value={props.filter.sort_by ?? "date_desc"}
            onChange={(e) =>
              props.onUpdateFilter({ sort_by: e.currentTarget.value })
            }
            title="Sort order"
          >
            <option value="date_desc">Newest first</option>
            <option value="date_asc">Oldest first</option>
            <option value="resolution_desc">Highest resolution</option>
            <option value="resolution_asc">Lowest resolution</option>
            <option value="sharpness_desc">Sharpest first</option>
            <option value="warmth_desc">Warmest first</option>
            <option value="warmth_asc">Coolest first</option>
            <option value="busyness_asc">Most minimal first</option>
            <option value="busyness_desc">Most detailed first</option>
            <option value="color_hue">Color spectrum</option>
          </select>

          <input
            type="range"
            class="zoom-slider"
            min={130}
            max={320}
            step={10}
            value={props.thumbSize}
            onInput={(e) =>
              props.onChangeThumbSize(Number(e.currentTarget.value))
            }
            title="Thumbnail size"
          />
        </div>
      </div>

      {/* Expandable Classical Composition Drawer */}
      <Show when={showComp()}>
        <div class="composition-drawer">
          {/* Warmth */}
          <div class="comp-group">
            <div class="comp-label">
              <span>Color Warmth</span>
              <span>
                {props.filter.warmth_max !== undefined &&
                props.filter.warmth_max <= -0.05
                  ? "Cool"
                  : props.filter.warmth_min !== undefined &&
                    props.filter.warmth_min >= 0.08
                  ? "Warm"
                  : "Any"}
              </span>
            </div>
            <div class="comp-presets">
              <button
                class={`mini-chip ${
                  props.filter.warmth_min === undefined &&
                  props.filter.warmth_max === undefined
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    warmth_min: undefined,
                    warmth_max: undefined,
                  })
                }
              >
                Any
              </button>
              <button
                class={`mini-chip ${
                  props.filter.warmth_max === -0.05 ? "active" : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    warmth_min: undefined,
                    warmth_max: -0.05,
                  })
                }
              >
                Cool
              </button>
              <button
                class={`mini-chip ${
                  props.filter.warmth_min === -0.08 &&
                  props.filter.warmth_max === 0.12
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    warmth_min: -0.08,
                    warmth_max: 0.12,
                  })
                }
              >
                Balanced
              </button>
              <button
                class={`mini-chip ${
                  props.filter.warmth_min === 0.12 ? "active" : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    warmth_min: 0.12,
                    warmth_max: undefined,
                  })
                }
              >
                Warm
              </button>
            </div>
          </div>

          {/* Sharpness */}
          <div class="comp-group">
            <div class="comp-label">
              <span>Min Sharpness</span>
              <span>{Math.round((props.filter.sharpness_min ?? 0) * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.05}
              value={props.filter.sharpness_min ?? 0}
              style={{ "accent-color": "var(--accent)" }}
              onInput={(e) => {
                const v = Number(e.currentTarget.value);
                props.onUpdateFilter({
                  sharpness_min: v > 0 ? v : undefined,
                });
              }}
            />
          </div>

          {/* Visual Busyness */}
          <div class="comp-group">
            <div class="comp-label">
              <span>Visual Busyness</span>
              <span>
                {props.filter.busyness_max === 0.35
                  ? "Minimal"
                  : props.filter.busyness_min === 0.5
                  ? "Busy"
                  : "Any"}
              </span>
            </div>
            <div class="comp-presets">
              <button
                class={`mini-chip ${
                  props.filter.busyness_min === undefined &&
                  props.filter.busyness_max === undefined
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    busyness_min: undefined,
                    busyness_max: undefined,
                  })
                }
              >
                Any
              </button>
              <button
                class={`mini-chip ${
                  props.filter.busyness_max === 0.35 ? "active" : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    busyness_min: undefined,
                    busyness_max: 0.35,
                  })
                }
              >
                Minimal / Calm
              </button>
              <button
                class={`mini-chip ${
                  props.filter.busyness_min === 0.3 &&
                  props.filter.busyness_max === 0.6
                    ? "active"
                    : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    busyness_min: 0.3,
                    busyness_max: 0.6,
                  })
                }
              >
                Balanced
              </button>
              <button
                class={`mini-chip ${
                  props.filter.busyness_min === 0.5 ? "active" : ""
                }`}
                onClick={() =>
                  props.onUpdateFilter({
                    busyness_min: 0.5,
                    busyness_max: undefined,
                  })
                }
              >
                Rich / Busy
              </button>
            </div>
          </div>

          {/* Focal Center Zone */}
          <div class="comp-group">
            <div class="comp-label">
              <span>Focal Center</span>
              <span>{props.filter.focal_zone ?? "Any"}</span>
            </div>
            <div class="comp-presets">
              {[
                { k: "", l: "Any" },
                { k: "center", l: "Center" },
                { k: "left", l: "Left" },
                { k: "right", l: "Right" },
                { k: "top", l: "Top" },
                { k: "bottom", l: "Bottom" },
              ].map((z) => (
                <button
                  class={`mini-chip ${
                    (props.filter.focal_zone ?? "") === z.k ? "active" : ""
                  }`}
                  onClick={() =>
                    props.onUpdateFilter({ focal_zone: z.k || undefined })
                  }
                >
                  {z.l}
                </button>
              ))}
            </div>
          </div>

          {/* Date Range */}
          <div class="comp-group">
            <div class="comp-label">
              <span>Date Range</span>
              <Show
                when={
                  props.filter.date_from !== undefined ||
                  props.filter.date_to !== undefined
                }
              >
                <button
                  class="mini-chip"
                  onClick={() =>
                    props.onUpdateFilter({
                      date_from: undefined,
                      date_to: undefined,
                    })
                  }
                >
                  Clear
                </button>
              </Show>
            </div>
            <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
              <input
                type="date"
                class="select-input"
                style={{ flex: 1, "font-size": "11px" }}
                value={tsToDateInput(props.filter.date_from)}
                onChange={(e) =>
                  props.onUpdateFilter({
                    date_from: dateInputToTs(e.currentTarget.value, false),
                  })
                }
                title="From date"
              />
              <span style={{ color: "var(--text-muted)", "font-size": "11px" }}>–</span>
              <input
                type="date"
                class="select-input"
                style={{ flex: 1, "font-size": "11px" }}
                value={tsToDateInput(props.filter.date_to)}
                onChange={(e) =>
                  props.onUpdateFilter({
                    date_to: dateInputToTs(e.currentTarget.value, true),
                  })
                }
                title="To date"
              />
            </div>
          </div>

          {/* Exclude Album ("Not in Album X") */}
          <Show when={(props.summary?.albums.length ?? 0) > 0}>
            <div class="comp-group">
              <div class="comp-label">
                <span>Hide Photos Already In</span>
              </div>
              <select
                class="select-input"
                value={props.filter.exclude_album_id ?? ""}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  props.onUpdateFilter({
                    exclude_album_id: v ? Number(v) : undefined,
                  });
                }}
              >
                <option value="">None (show all)</option>
                <For each={props.summary?.albums}>
                  {(a) => <option value={a.id}>Not in “{a.name}”</option>}
                </For>
              </select>
            </div>
          </Show>
        </div>
      </Show>

      {/* Active Filter Chips */}
      <Show when={hasAnyFacet()}>
        <div class="active-chips-row">
          <span style={{ color: "var(--text-muted)" }}>Active:</span>
          <Show when={props.similarLabel}>
            <span class="active-chip">
              Similar to {props.similarLabel}
              <button onClick={props.onClearSimilar}>
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.aiSearchActive && props.aiQuery.trim()}>
            <span class="active-chip">
              AI: “{props.aiQuery.trim()}”
              <button onClick={() => props.onChangeAiQuery("")}>
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.orientation}>
            <span class="active-chip">
              {props.filter.orientation}
              <button
                onClick={() => props.onUpdateFilter({ orientation: undefined })}
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.color_family}>
            <span class="active-chip">
              Color:{" "}
              {
                COLOR_FAMILIES.find((c) => c.key === props.filter.color_family)
                  ?.label
              }
              <button
                onClick={() => props.onUpdateFilter({ color_family: undefined })}
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.print_quality}>
            <span class="active-chip">
              Print: {printQualityFilterLabel(props.filter.print_quality)}
              <button
                onClick={() =>
                  props.onUpdateFilter({ print_quality: undefined })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.sharpness_min !== undefined}>
            <span class="active-chip">
              Sharpness ≥ {Math.round((props.filter.sharpness_min ?? 0) * 100)}%
              <button
                onClick={() =>
                  props.onUpdateFilter({ sharpness_min: undefined })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show
            when={
              props.filter.busyness_min !== undefined ||
              props.filter.busyness_max !== undefined
            }
          >
            <span class="active-chip">
              Busyness filtered
              <button
                onClick={() =>
                  props.onUpdateFilter({
                    busyness_min: undefined,
                    busyness_max: undefined,
                  })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show
            when={
              props.filter.warmth_min !== undefined ||
              props.filter.warmth_max !== undefined
            }
          >
            <span class="active-chip">
              Warmth filtered
              <button
                onClick={() =>
                  props.onUpdateFilter({
                    warmth_min: undefined,
                    warmth_max: undefined,
                  })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.focal_zone}>
            <span class="active-chip">
              Focal: {props.filter.focal_zone}
              <button
                onClick={() => props.onUpdateFilter({ focal_zone: undefined })}
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show
            when={
              props.filter.date_from !== undefined ||
              props.filter.date_to !== undefined
            }
          >
            <span class="active-chip">
              Date: {tsToDateInput(props.filter.date_from) || "…"} →{" "}
              {tsToDateInput(props.filter.date_to) || "…"}
              <button
                onClick={() =>
                  props.onUpdateFilter({
                    date_from: undefined,
                    date_to: undefined,
                  })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <Show when={props.filter.exclude_album_id !== undefined}>
            <span class="active-chip">
              Not in{" "}
              {props.summary?.albums.find(
                (a) => a.id === props.filter.exclude_album_id
              )?.name ?? "album"}
              <button
                onClick={() =>
                  props.onUpdateFilter({ exclude_album_id: undefined })
                }
              >
                <X size={11} />
              </button>
            </span>
          </Show>
          <button
            class="mini-chip"
            onClick={props.onResetFilters}
            style={{ "margin-left": "4px" }}
          >
            Clear filters
          </button>
        </div>
      </Show>
    </header>
  );
}
