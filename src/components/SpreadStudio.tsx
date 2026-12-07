import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Crop,
  Crosshair,
  Grid,
  LayoutGrid,
  Plus,
  Redo2,
  Settings2,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-solid";
import * as api from "../api";
import {
  PAGE_TEMPLATES,
  PAPER_TONES,
  PRINT_SIZE_PRESETS,
  thumbUrl,
  type AlbumRecord,
  type CreateAlbumInput,
  type PhotoRecord,
  type SpreadItemRecord,
  type SpreadRecord,
} from "../types";

interface SpreadStudioProps {
  album: AlbumRecord;
  albumPhotos: PhotoRecord[];
  initialSpreadId?: number | null;
  onEditAlbum: (album: AlbumRecord) => void;
  onUpdateAlbumDefaults?: (patch: Partial<CreateAlbumInput>) => Promise<void>;
  onToast: (msg: string) => void;
}

interface DragState {
  itemId: number;
  kind: "move" | "resize" | "crop";
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  origCropX: number;
  origCropY: number;
  origCropZoom: number;
  sizingMode: string;
  aspectRatio: number;
}

interface LiveGeom {
  itemId: number;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  height_mm: number;
  crop_x: number;
  crop_y: number;
  crop_zoom: number;
}

export function SpreadStudio(props: SpreadStudioProps) {
  const [spreads, setSpreads] = createSignal<SpreadRecord[]>([]);
  const [activeSpreadId, setActiveSpreadId] = createSignal<number | null>(null);
  const [selectedItemId, setSelectedItemId] = createSignal<number | null>(null);
  const [swapSourceId, setSwapSourceId] = createSignal<number | null>(null);
  const [cropMode, setCropMode] = createSignal(false);
  const [showGuides, setShowGuides] = createSignal(true);
  const [unusedOnly, setUnusedOnly] = createSignal(false);
  const [autoMenuOpen, setAutoMenuOpen] = createSignal(false);
  const [autoStrategy, setAutoStrategy] = createSignal<
    "time" | "harmony" | "theme"
  >("time");
  const [autoMaxPerPage, setAutoMaxPerPage] = createSignal(2);
  const [autoLayoutMode, setAutoLayoutMode] = createSignal<
    "uniform_prints" | "templates"
  >("uniform_prints");
  const [rebalanceOpen, setRebalanceOpen] = createSignal(false);
  const [rebalanceMaxPerPage, setRebalanceMaxPerPage] = createSignal(2);
  const [rebalanceLayoutMode, setRebalanceLayoutMode] = createSignal<
    "uniform_prints" | "templates"
  >("uniform_prints");
  const [rebalanceIncludeUnplaced, setRebalanceIncludeUnplaced] =
    createSignal(true);
  const [moveTargetSpreadId, setMoveTargetSpreadId] = createSignal<
    number | "new"
  >("new");
  const [moveTargetSide, setMoveTargetSide] = createSignal<"left" | "right">(
    "left"
  );
  const [filmstripDropTarget, setFilmstripDropTarget] = createSignal<{
    spreadId: number;
    side: "left" | "right";
  } | null>(null);
  const [liveGeom, setLiveGeom] = createSignal<LiveGeom | null>(null);
  const [undoStack, setUndoStack] = createSignal<SpreadRecord[][]>([]);
  const [redoStack, setRedoStack] = createSignal<SpreadRecord[][]>([]);
  const [undoBusy, setUndoBusy] = createSignal(false);
  let wheelCommitTimer: number | undefined;

  const cloneSpreads = (list: SpreadRecord[]): SpreadRecord[] =>
    list.map((sp) => ({
      ...sp,
      items: sp.items.map((it) => ({ ...it })),
    }));

  const pushUndo = () => {
    const snap = cloneSpreads(spreads());
    setUndoStack((prev) => [...prev.slice(-29), snap]);
    setRedoStack([]);
  };

  const handleUndo = async () => {
    if (undoBusy()) return;
    const stack = undoStack();
    if (stack.length === 0) return;
    setUndoBusy(true);
    try {
      const prev = stack[stack.length - 1];
      const currentSnap = cloneSpreads(spreads());
      setUndoStack(stack.slice(0, -1));
      setRedoStack((r) => [...r.slice(-29), currentSnap]);
      const restored = await api.restoreAlbumSpreads(props.album.id, prev);
      setSpreads(restored);
      setSelectedItemId(null);
      if (restored.length > 0 && !restored.some((s) => s.id === activeSpreadId())) {
        setActiveSpreadId(restored[0].id);
      }
      props.onToast("Undid layout change");
    } catch (e) {
      props.onToast(`Undo failed: ${String(e)}`);
    } finally {
      setUndoBusy(false);
    }
  };

  const handleRedo = async () => {
    if (undoBusy()) return;
    const stack = redoStack();
    if (stack.length === 0) return;
    setUndoBusy(true);
    try {
      const next = stack[stack.length - 1];
      const currentSnap = cloneSpreads(spreads());
      setRedoStack(stack.slice(0, -1));
      setUndoStack((u) => [...u.slice(-29), currentSnap]);
      const restored = await api.restoreAlbumSpreads(props.album.id, next);
      setSpreads(restored);
      setSelectedItemId(null);
      if (restored.length > 0 && !restored.some((s) => s.id === activeSpreadId())) {
        setActiveSpreadId(restored[0].id);
      }
      props.onToast("Redid layout change");
    } catch (e) {
      props.onToast(`Redo failed: ${String(e)}`);
    } finally {
      setUndoBusy(false);
    }
  };

  let stageRef: HTMLDivElement | undefined;
  let dragState: DragState | null = null;
  const [stageSize, setStageSize] = createSignal({ w: 800, h: 520 });

  const loadSpreads = async (albumId: number, focusSpreadId?: number | null) => {
    try {
      const list = await api.getAlbumSpreads(albumId);
      setSpreads(list);
      if (list.length > 0) {
        if (focusSpreadId && list.some((s) => s.id === focusSpreadId)) {
          setActiveSpreadId(focusSpreadId);
        } else if (!list.some((s) => s.id === activeSpreadId())) {
          setActiveSpreadId(list[0].id);
        }
      } else {
        setActiveSpreadId(null);
      }
    } catch (e) {
      props.onToast(`Failed to load spreads: ${String(e)}`);
    }
  };

  createEffect(() => {
    const id = props.album.id;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void api
      .subscribeEvent<{ kind: string; album_id: number | null }>(
        "pho-sync",
        (evt) => {
          if (!alive || dragState) return;
          if (
            evt.kind === "spreads" ||
            evt.kind === "album" ||
            evt.kind === "library"
          ) {
            if (evt.album_id === null || evt.album_id === id) {
              void loadSpreads(id, activeSpreadId());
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

  createEffect(() => {
    const id = props.album.id;
    const targetSpread = props.initialSpreadId ?? null;
    setSelectedItemId(null);
    setSwapSourceId(null);
    setUndoStack([]);
    setRedoStack([]);
    void loadSpreads(id, targetSpread);
  });

  const stepSpread = (delta: -1 | 1) => {
    const list = spreads();
    if (list.length <= 1) return;
    const curId = activeSpread()?.id;
    const curIdx = list.findIndex((s) => s.id === curId);
    const nextIdx = Math.max(
      0,
      Math.min(list.length - 1, (curIdx < 0 ? 0 : curIdx) + delta)
    );
    const next = list[nextIdx];
    if (next && next.id !== curId) {
      setActiveSpreadId(next.id);
      setSelectedItemId(null);
      setSwapSourceId(null);
      queueMicrotask(() => {
        document
          .querySelector(`.filmstrip-card[data-spread-id="${next.id}"]`)
          ?.scrollIntoView({
            behavior: "smooth",
            block: "nearest",
            inline: "nearest",
          });
      });
    }
  };

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (document.querySelector(".modal-backdrop")) return;
      if (e.key === "Escape") {
        if (cropMode()) {
          setCropMode(false);
          return;
        }
        if (swapSourceId() !== null) {
          setSwapSourceId(null);
          return;
        }
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === "ArrowLeft" || e.key === "PageUp") {
          e.preventDefault();
          stepSpread(-1);
          return;
        }
        if (e.key === "ArrowRight" || e.key === "PageDown") {
          e.preventDefault();
          stepSpread(1);
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          void handleRedo();
        } else {
          void handleUndo();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void handleRedo();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  onMount(() => {
    if (!stageRef) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setStageSize({
          w: Math.max(320, entry.contentRect.width - 48),
          h: Math.max(240, entry.contentRect.height - 48),
        });
      }
    });
    ro.observe(stageRef);
    setStageSize({
      w: Math.max(320, stageRef.clientWidth - 48),
      h: Math.max(240, stageRef.clientHeight - 48),
    });
    onCleanup(() => ro.disconnect());
  });

  const activeSpread = createMemo(
    () => spreads().find((s) => s.id === activeSpreadId()) ?? spreads()[0] ?? null
  );

  const selectedItem = createMemo(() => {
    const sp = activeSpread();
    const id = selectedItemId();
    if (!sp || id === null) return null;
    return sp.items.find((i) => i.id === id) ?? null;
  });

  // Map photo_id -> { spreadId, spreadPos, itemId } for single-placement navigation
  const placementMap = createMemo(() => {
    const map = new Map<
      number,
      { spreadId: number; spreadPos: number; itemId: number }
    >();
    for (const sp of spreads()) {
      for (const item of sp.items) {
        if (!map.has(item.photo_id)) {
          map.set(item.photo_id, {
            spreadId: sp.id,
            spreadPos: sp.position,
            itemId: item.id,
          });
        }
      }
    }
    return map;
  });

  const trayPhotos = createMemo(() => {
    if (!unusedOnly()) return props.albumPhotos;
    const placed = placementMap();
    return props.albumPhotos.filter((p) => !placed.has(p.id));
  });

  // Exact physical scale (pixels per millimeter)
  const spreadWidthMm = () => props.album.page_width_mm * 2;
  const spreadHeightMm = () => props.album.page_height_mm;

  const pxPerMm = createMemo(() => {
    const { w, h } = stageSize();
    return Math.min(w / spreadWidthMm(), h / spreadHeightMm());
  });

  const canvasPxW = () => Math.round(spreadWidthMm() * pxPerMm());
  const canvasPxH = () => Math.round(spreadHeightMm() * pxPerMm());

  // Helpers to get displayed geometry (with live drag override)
  const displayGeom = (item: SpreadItemRecord) => {
    const live = liveGeom();
    if (live && live.itemId === item.id) return live;
    return item;
  };

  // Actions
  const handleCreateSpread = async () => {
    pushUndo();
    const list = await api.createSpread(props.album.id);
    setSpreads(list);
    if (list.length > 0) {
      setActiveSpreadId(list[list.length - 1].id);
    }
    setSelectedItemId(null);
  };

  const handleDeleteSpread = async (spreadId: number) => {
    pushUndo();
    const list = await api.deleteSpread(props.album.id, spreadId);
    setSpreads(list);
    if (activeSpreadId() === spreadId) {
      setActiveSpreadId(list[0]?.id ?? null);
    }
    setSelectedItemId(null);
  };

  const handleAutoLayout = async () => {
    if (props.albumPhotos.length === 0) {
      props.onToast("Add photos to this album in the Library first");
      return;
    }
    pushUndo();
    const list = await api.autoLayoutAlbum(
      props.album.id,
      autoStrategy(),
      autoMaxPerPage(),
      autoLayoutMode()
    );
    setSpreads(list);
    setActiveSpreadId(list[0]?.id ?? null);
    setSelectedItemId(null);
    setAutoMenuOpen(false);
    props.onToast(
      `Generated ${list.length} spread${list.length === 1 ? "" : "s"} by ${autoStrategy()}`
    );
  };

  const handleRebalance = async () => {
    if (props.albumPhotos.length === 0 && spreads().every((s) => s.items.length === 0)) {
      props.onToast("No photos to rebalance");
      return;
    }
    pushUndo();
    const list = await api.rebalanceAlbumSpreads(
      props.album.id,
      rebalanceMaxPerPage(),
      rebalanceLayoutMode(),
      rebalanceIncludeUnplaced()
    );
    setSpreads(list);
    if (list.length > 0 && !list.some((s) => s.id === activeSpreadId())) {
      setActiveSpreadId(list[0].id);
    }
    setSelectedItemId(null);
    setRebalanceOpen(false);
    props.onToast(
      `Rebalanced across ${list.length} spread${list.length === 1 ? "" : "s"} (up to ${rebalanceMaxPerPage()}/page)`
    );
  };

  const handleApplyUniformAllSpreads = async () => {
    const all = spreads();
    if (all.length === 0) return;
    pushUndo();
    let latest = all;
    for (const sp of all) {
      if (sp.items.some((i) => i.side === "left")) {
        latest = await api.applyPageTemplate(
          props.album.id,
          sp.id,
          "left",
          "uniform_prints"
        );
      }
      if (sp.items.some((i) => i.side === "right")) {
        latest = await api.applyPageTemplate(
          props.album.id,
          sp.id,
          "right",
          "uniform_prints"
        );
      }
    }
    setSpreads(latest);
    props.onToast("Applied uniform prints layout to all spreads");
  };

  const handleUpdateAlbumPrintDefaults = async (
    patch: Partial<CreateAlbumInput>,
    reflowCurrent = false
  ) => {
    if (!props.onUpdateAlbumDefaults) return;
    await props.onUpdateAlbumDefaults(patch);
    if (reflowCurrent) {
      const sp = activeSpread();
      if (sp) {
        let latest = spreads();
        if (sp.left_template === "uniform_prints") {
          latest = await api.applyPageTemplate(
            props.album.id,
            sp.id,
            "left",
            "uniform_prints"
          );
        }
        if (sp.right_template === "uniform_prints") {
          latest = await api.applyPageTemplate(
            props.album.id,
            sp.id,
            "right",
            "uniform_prints"
          );
        }
        setSpreads(latest);
      }
    }
  };

  const handleMoveItem = async (
    itemId: number,
    targetSpreadId: number | "new",
    targetSide: "left" | "right",
    mode: "keep" | "shift"
  ) => {
    pushUndo();
    let resolvedSpreadId: number;
    if (targetSpreadId === "new") {
      const created = await api.createSpread(props.album.id);
      setSpreads(created);
      const newest = created[created.length - 1];
      if (!newest) return;
      resolvedSpreadId = newest.id;
    } else {
      resolvedSpreadId = targetSpreadId;
    }
    const list = await api.moveSpreadItem(
      props.album.id,
      itemId,
      resolvedSpreadId,
      targetSide,
      mode
    );
    setSpreads(list);
    setActiveSpreadId(resolvedSpreadId);
    setSelectedItemId(itemId);
    const spIdx = list.findIndex((s) => s.id === resolvedSpreadId);
    const label = spIdx >= 0 ? `Spread ${spIdx + 1} (${targetSide})` : targetSide;
    props.onToast(
      mode === "shift"
        ? `Moved to ${label} & shifted other photos`
        : `Moved to ${label}`
    );
  };

  const handleNudgeItemPage = async (
    item: SpreadItemRecord,
    delta: -1 | 1,
    mode: "keep" | "shift"
  ) => {
    const all = spreads();
    const slots: Array<{ spreadId: number; side: "left" | "right" }> = [];
    for (const sp of all) {
      slots.push({ spreadId: sp.id, side: "left" });
      slots.push({ spreadId: sp.id, side: "right" });
    }
    const curIdx = slots.findIndex(
      (s) => s.spreadId === item.spread_id && s.side === item.side
    );
    if (curIdx < 0) return;
    const nextIdx = curIdx + delta;
    if (nextIdx < 0) return;
    if (nextIdx >= slots.length) {
      await handleMoveItem(item.id, "new", "left", mode);
      return;
    }
    const target = slots[nextIdx];
    await handleMoveItem(item.id, target.spreadId, target.side, mode);
  };

  // Keep Move-to-Spread target synced when selecting an item
  createEffect(() => {
    const it = selectedItem();
    if (!it) return;
    setMoveTargetSpreadId(it.spread_id);
    setMoveTargetSide(it.side === "left" ? "right" : "left");
  });

  const ensureSpreadAndPlace = async (
    photoId: number,
    side: "left" | "right",
    xMm?: number,
    yMm?: number
  ) => {
    pushUndo();
    let sp = activeSpread();
    if (!sp) {
      const created = await api.createSpread(props.album.id);
      setSpreads(created);
      sp = created[0] ?? null;
      if (sp) setActiveSpreadId(sp.id);
    }
    if (!sp) return;
    const list = await api.placePhotoOnSpread(
      props.album.id,
      sp.id,
      photoId,
      side,
      xMm,
      yMm
    );
    setSpreads(list);
    const updatedSp = list.find((s) => s.id === sp!.id);
    const newest = updatedSp?.items[updatedSp.items.length - 1];
    if (newest) setSelectedItemId(newest.id);
  };

  const handleApplyTemplate = async (side: "left" | "right", template: string) => {
    const sp = activeSpread();
    if (!sp) return;
    pushUndo();
    const list = await api.applyPageTemplate(
      props.album.id,
      sp.id,
      side,
      template
    );
    setSpreads(list);
  };

  const handleUpdateItem = async (
    itemId: number,
    patch: Parameters<typeof api.updateSpreadItem>[2]
  ) => {
    pushUndo();
    const list = await api.updateSpreadItem(props.album.id, itemId, patch);
    setSpreads(list);
  };

  const handleRemoveItem = async (itemId: number) => {
    pushUndo();
    const list = await api.removeSpreadItem(props.album.id, itemId);
    setSpreads(list);
    if (selectedItemId() === itemId) setSelectedItemId(null);
  };

  // Pointer drag / resize / crop handlers
  const snapMm = (val: number, targets: number[], thresh = 2.5): number => {
    for (const t of targets) {
      if (Math.abs(val - t) <= thresh) return t;
    }
    return Math.round(val * 10) / 10;
  };

  const startDrag = (
    item: SpreadItemRecord,
    kind: "move" | "resize" | "crop",
    e: PointerEvent
  ) => {
    e.stopPropagation();
    if (swapSourceId() !== null && kind === "move") {
      const src = swapSourceId()!;
      setSwapSourceId(null);
      if (src !== item.id) {
        pushUndo();
        void api.swapSpreadItems(props.album.id, src, item.id).then((list) => {
          setSpreads(list);
          props.onToast("Swapped photos");
        });
      }
      return;
    }

    setSelectedItemId(item.id);
    if (kind === "move" && cropMode() && item.sizing_mode !== "exact") {
      props.onToast(
        "This print is in Fit Short Edge (no crop) mode — switch to Exact (Crop) in the inspector to pan or zoom"
      );
      return;
    }

    const effectiveKind =
      kind === "move" && (cropMode() || e.altKey) && item.sizing_mode === "exact"
        ? "crop"
        : kind;

    dragState = {
      itemId: item.id,
      kind: effectiveKind,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: item.x_mm,
      origY: item.y_mm,
      origW: item.width_mm,
      origH: item.height_mm,
      origCropX: item.crop_x,
      origCropY: item.crop_y,
      origCropZoom: item.crop_zoom,
      sizingMode: item.sizing_mode,
      aspectRatio: item.aspect_ratio,
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragState) return;
      const scale = pxPerMm();
      const dxMm = (ev.clientX - dragState.startClientX) / scale;
      const dyMm = (ev.clientY - dragState.startClientY) / scale;

      const pw = props.album.page_width_mm;
      const ph = props.album.page_height_mm;
      const m = props.album.margin_mm;

      if (dragState.kind === "move") {
        let nx = (dragState.origX + dxMm);
        let ny = (dragState.origY + dyMm);
        nx = Math.max(0, Math.min(pw * 2 - dragState.origW, nx));
        ny = Math.max(0, Math.min(ph - dragState.origH, ny));

        // Magnetic snapping to margins & page centers
        nx = snapMm(nx, [
          m,
          pw - m - dragState.origW,
          pw + m,
          pw * 2 - m - dragState.origW,
          (pw - dragState.origW) / 2,
          pw + (pw - dragState.origW) / 2,
        ]);
        ny = snapMm(ny, [m, ph - m - dragState.origH, (ph - dragState.origH) / 2]);

        setLiveGeom({
          itemId: dragState.itemId,
          x_mm: nx,
          y_mm: ny,
          width_mm: dragState.origW,
          height_mm: dragState.origH,
          crop_x: dragState.origCropX,
          crop_y: dragState.origCropY,
          crop_zoom: dragState.origCropZoom,
        });
      } else if (dragState.kind === "resize") {
        let nw = Math.max(25, Math.min(pw * 2 - dragState.origX, dragState.origW + dxMm));
        let nh = Math.max(25, Math.min(ph - dragState.origY, dragState.origH + dyMm));

        if (dragState.sizingMode === "fit_short_edge") {
          const ar = Math.max(0.25, Math.min(4, dragState.aspectRatio));
          nh = nw / ar;
          if (dragState.origY + nh > ph) {
            nh = ph - dragState.origY;
            nw = nh * ar;
          }
        }

        setLiveGeom({
          itemId: dragState.itemId,
          x_mm: dragState.origX,
          y_mm: dragState.origY,
          width_mm: Math.round(nw * 10) / 10,
          height_mm: Math.round(nh * 10) / 10,
          crop_x: dragState.origCropX,
          crop_y: dragState.origCropY,
          crop_zoom: dragState.origCropZoom,
        });
      } else if (dragState.kind === "crop") {
        const sensX = 1 / Math.max(40, dragState.origW * scale);
        const sensY = 1 / Math.max(40, dragState.origH * scale);
        const ncx = Math.max(
          0,
          Math.min(1, dragState.origCropX - (ev.clientX - dragState.startClientX) * sensX)
        );
        const ncy = Math.max(
          0,
          Math.min(1, dragState.origCropY - (ev.clientY - dragState.startClientY) * sensY)
        );
        setLiveGeom({
          itemId: dragState.itemId,
          x_mm: dragState.origX,
          y_mm: dragState.origY,
          width_mm: dragState.origW,
          height_mm: dragState.origH,
          crop_x: Math.round(ncx * 1000) / 1000,
          crop_y: Math.round(ncy * 1000) / 1000,
          crop_zoom: dragState.origCropZoom,
        });
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const finalGeom = liveGeom();
      const finished = dragState;
      dragState = null;
      setLiveGeom(null);

      if (finalGeom && finished) {
        const shortEdge = Math.min(finalGeom.width_mm, finalGeom.height_mm);
        void handleUpdateItem(finished.itemId, {
          x_mm: finalGeom.x_mm,
          y_mm: finalGeom.y_mm,
          width_mm: finalGeom.width_mm,
          height_mm: finalGeom.height_mm,
          short_edge_mm:
            finished.sizingMode === "fit_short_edge"
              ? Math.round(shortEdge * 10) / 10
              : undefined,
          crop_x: finalGeom.crop_x,
          crop_y: finalGeom.crop_y,
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleFrameWheel = (item: SpreadItemRecord, e: WheelEvent) => {
    if (!cropMode() || item.sizing_mode !== "exact") return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedItemId(item.id);
    const cur =
      liveGeom()?.itemId === item.id ? liveGeom()!.crop_zoom : item.crop_zoom;
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    const nextZoom = Math.round(Math.max(1.0, Math.min(3.0, cur + step)) * 100) / 100;
    setLiveGeom({
      itemId: item.id,
      x_mm: item.x_mm,
      y_mm: item.y_mm,
      width_mm: item.width_mm,
      height_mm: item.height_mm,
      crop_x: liveGeom()?.itemId === item.id ? liveGeom()!.crop_x : item.crop_x,
      crop_y: liveGeom()?.itemId === item.id ? liveGeom()!.crop_y : item.crop_y,
      crop_zoom: nextZoom,
    });
    if (wheelCommitTimer) window.clearTimeout(wheelCommitTimer);
    wheelCommitTimer = window.setTimeout(() => {
      const g = liveGeom();
      if (g && g.itemId === item.id) {
        setLiveGeom(null);
        void handleUpdateItem(item.id, { crop_zoom: g.crop_zoom });
      }
    }, 220);
  };

  // Drag & drop from album photo tray directly onto the spread canvas
  const handleCanvasDrop = (e: DragEvent) => {
    e.preventDefault();
    const raw = e.dataTransfer?.getData("text/pho-photo-id");
    if (!raw) return;
    const photoId = Number(raw);
    if (!Number.isFinite(photoId)) return;

    const target = e.currentTarget as HTMLDivElement;
    const rect = target.getBoundingClientRect();
    const scale = pxPerMm();
    const xMm = (e.clientX - rect.left) / scale;
    const yMm = (e.clientY - rect.top) / scale;
    const side: "left" | "right" =
      xMm >= props.album.page_width_mm ? "right" : "left";

    void ensureSpreadAndPlace(photoId, side, xMm, yMm);
  };

  const applyPrintPreset = (item: SpreadItemRecord, shortMm: number, longMm: number) => {
    if (item.sizing_mode === "fit_short_edge") {
      void handleUpdateItem(item.id, { short_edge_mm: shortMm });
    } else {
      const isLandscape = item.aspect_ratio >= 1;
      void handleUpdateItem(item.id, {
        width_mm: isLandscape ? longMm : shortMm,
        height_mm: isLandscape ? shortMm : longMm,
      });
    }
  };

  const isDarkPaper = (hex: string) =>
    hex.toLowerCase() === "#1b1d21" || hex.toLowerCase() === "#111215";

  return (
    <div class="studio-shell">
      {/* Left Rail: Album Photo Tray */}
      <aside class="studio-tray">
        <div class="studio-tray-header">
          <div>
            <div style={{ "font-weight": 600, "font-size": "13px" }}>
              Album Photos
            </div>
            <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
              {placementMap().size} / {props.albumPhotos.length} placed
              <Show when={props.albumPhotos.length - placementMap().size > 0}>
                <span style={{ color: "var(--accent)", "margin-left": "4px" }}>
                  · {props.albumPhotos.length - placementMap().size} unplaced
                </span>
              </Show>
            </div>
            <Show when={props.album.target_photo_count > 0}>
              <div style={{ "font-size": "11px", color: "var(--text-muted)", "margin-top": "2px" }}>
                Target: {props.albumPhotos.length} / {props.album.target_photo_count}
                {props.album.target_photo_count - props.albumPhotos.length > 0
                  ? ` (${props.album.target_photo_count - props.albumPhotos.length} missing)`
                  : " ✓"}
              </div>
            </Show>
          </div>
          <button
            class={`mini-chip ${unusedOnly() ? "active" : ""}`}
            onClick={() => setUnusedOnly((v) => !v)}
          >
            Unused
          </button>
        </div>

        <div class="studio-tray-grid">
          <Show
            when={trayPhotos().length > 0}
            fallback={
              <div
                style={{
                  "grid-column": "1 / -1",
                  padding: "20px 8px",
                  "text-align": "center",
                  color: "var(--text-muted)",
                  "font-size": "12px",
                }}
              >
                {props.albumPhotos.length === 0
                  ? "No photos in this album yet. Switch to Library to add photos."
                  : "All album photos are placed!"}
              </div>
            }
          >
            <For each={trayPhotos()}>
              {(photo) => {
                const placement = () => placementMap().get(photo.id);
                const isOnActiveSpread = () =>
                  placement()?.spreadId === activeSpread()?.id;
                return (
                  <div
                    class={`tray-thumb ${placement() ? "placed" : ""} ${
                      isOnActiveSpread() ? "on-active" : ""
                    }`}
                    draggable={true}
                    onDragStart={(e) => {
                      e.dataTransfer?.setData(
                        "text/pho-photo-id",
                        String(photo.id)
                      );
                    }}
                    onClick={() => {
                      const pl = placement();
                      if (pl) {
                        // Already placed once: jump straight to its spread and select it
                        setActiveSpreadId(pl.spreadId);
                        setSelectedItemId(pl.itemId);
                      } else {
                        // Not yet placed: place once on the less crowded side of the active spread
                        const sp = activeSpread();
                        const leftCount =
                          sp?.items.filter((i) => i.side === "left").length ?? 0;
                        const rightCount =
                          sp?.items.filter((i) => i.side === "right").length ?? 0;
                        const side = leftCount <= rightCount ? "left" : "right";
                        void ensureSpreadAndPlace(photo.id, side);
                      }
                    }}
                    title={
                      placement()
                        ? `${photo.file_name} — on Spread ${
                            placement()!.spreadPos + 1
                          } (click to jump, drag onto canvas to move)`
                        : `${photo.file_name} — click to place or drag onto spread`
                    }
                  >
                    <img
                      src={thumbUrl(photo.thumb_key)}
                      alt={photo.file_name}
                      loading="lazy"
                    />
                    <Show when={placement()}>
                      {(pl) => (
                        <span
                          class="tray-spread-badge"
                          title={`Spread ${pl().spreadPos + 1}`}
                        >
                          S{pl().spreadPos + 1}
                        </span>
                      )}
                    </Show>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>
      </aside>

      {/* Center Stage + Top Toolbar + Bottom Filmstrip */}
      <div class="studio-center">
        {/* Studio Toolbar */}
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
              {props.album.page_width_mm}×{props.album.page_height_mm} mm ·{" "}
              {props.album.margin_mm} mm margin
            </span>
            <button
              class="icon-btn"
              title="Edit album dimensions & print defaults"
              onClick={() => props.onEditAlbum(props.album)}
            >
              <Settings2 size={14} />
            </button>
          </div>

          <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
            <button
              class="icon-btn"
              disabled={undoStack().length === 0 || undoBusy()}
              onClick={() => void handleUndo()}
              title="Undo (⌘Z)"
            >
              <Undo2 size={14} />
            </button>
            <button
              class="icon-btn"
              disabled={redoStack().length === 0 || undoBusy()}
              onClick={() => void handleRedo()}
              title="Redo (⇧⌘Z)"
            >
              <Redo2 size={14} />
            </button>
            <button
              class={`btn-secondary ${showGuides() ? "active" : ""}`}
              onClick={() => setShowGuides((v) => !v)}
              title="Toggle printable margin guides"
            >
              <Grid size={13} />
              <span>Guides</span>
            </button>

            <button
              class={`btn-secondary ${cropMode() ? "active" : ""}`}
              onClick={() => setCropMode((v) => !v)}
              title="Toggle crop-pan & zoom mode (drag inside Exact frames to pan, scroll to zoom)"
            >
              <Crop size={13} />
              <span>{cropMode() ? "Cropping ✓" : "Crop Pan"}</span>
            </button>

            <div class="popover-anchor">
              <button
                class="btn-secondary"
                onClick={() => {
                  setRebalanceOpen((v) => !v);
                  setAutoMenuOpen(false);
                }}
                title="Redistribute all photos evenly across spreads while preserving their current order"
              >
                <LayoutGrid size={13} />
                <span>Rebalance</span>
              </button>

              <Show when={rebalanceOpen()}>
                <div
                  class="popover-menu"
                  style={{
                    bottom: "auto",
                    top: "calc(100% + 8px)",
                    left: "auto",
                    right: 0,
                    width: "268px",
                    padding: "12px",
                    gap: "10px",
                  }}
                >
                  <div style={{ "font-weight": 600, "font-size": "12px" }}>
                    Rebalance All Spreads
                  </div>
                  <div style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    Keeps your current photo order, captions, and crops while evenly redistributing photos across pages.
                  </div>

                  <div class="field">
                    <span class="field-label">
                      Max Photos per Page ({rebalanceMaxPerPage()})
                    </span>
                    <div class="comp-presets">
                      {[1, 2, 3, 4].map((n) => (
                        <button
                          class={`mini-chip ${
                            rebalanceMaxPerPage() === n ? "active" : ""
                          }`}
                          onClick={() => setRebalanceMaxPerPage(n)}
                        >
                          {n} / page
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="field">
                    <span class="field-label">Page Layout Style</span>
                    <div class="comp-presets">
                      <button
                        class={`mini-chip ${
                          rebalanceLayoutMode() === "uniform_prints" ? "active" : ""
                        }`}
                        onClick={() => setRebalanceLayoutMode("uniform_prints")}
                      >
                        Uniform Prints ({Math.round(props.album.default_print_short_mm / 10)}×{Math.round(props.album.default_print_long_mm / 10)} cm)
                      </button>
                      <button
                        class={`mini-chip ${
                          rebalanceLayoutMode() === "templates" ? "active" : ""
                        }`}
                        onClick={() => setRebalanceLayoutMode("templates")}
                      >
                        Fill Templates
                      </button>
                    </div>
                  </div>

                  <label
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "6px",
                      "font-size": "11px",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={rebalanceIncludeUnplaced()}
                      onChange={(e) =>
                        setRebalanceIncludeUnplaced(e.currentTarget.checked)
                      }
                    />
                    <span>Include unplaced album photos at end</span>
                  </label>

                  <button
                    class="btn-primary"
                    style={{ width: "100%" }}
                    onClick={() => void handleRebalance()}
                  >
                    <LayoutGrid size={13} />
                    <span>Rebalance Now</span>
                  </button>
                </div>
              </Show>
            </div>

            <div class="popover-anchor">
              <button
                class="btn-primary"
                onClick={() => {
                  setAutoMenuOpen((v) => !v);
                  setRebalanceOpen(false);
                }}
              >
                <Wand2 size={13} />
                <span>Auto-Layout</span>
              </button>

              <Show when={autoMenuOpen()}>
                <div
                  class="popover-menu"
                  style={{
                    bottom: "auto",
                    top: "calc(100% + 8px)",
                    left: "auto",
                    right: 0,
                    width: "268px",
                    padding: "12px",
                    gap: "10px",
                  }}
                >
                  <div style={{ "font-weight": 600, "font-size": "12px" }}>
                    Auto-Group Album into Spreads
                  </div>

                  <div class="field">
                    <span class="field-label">Grouping Strategy</span>
                    <div class="comp-presets">
                      {(
                        [
                          { k: "time", l: "Time / Events" },
                          { k: "harmony", l: "Color Harmony" },
                          { k: "theme", l: "Theme Tags" },
                        ] as const
                      ).map((opt) => (
                        <button
                          class={`mini-chip ${
                            autoStrategy() === opt.k ? "active" : ""
                          }`}
                          onClick={() => setAutoStrategy(opt.k)}
                        >
                          {opt.l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="field">
                    <span class="field-label">
                      Max Photos per Page ({autoMaxPerPage()})
                    </span>
                    <div class="comp-presets">
                      {[1, 2, 3, 4].map((n) => (
                        <button
                          class={`mini-chip ${
                            autoMaxPerPage() === n ? "active" : ""
                          }`}
                          onClick={() => setAutoMaxPerPage(n)}
                        >
                          {n} / page
                        </button>
                      ))}
                    </div>
                  </div>

                  <div class="field">
                    <span class="field-label">Page Layout Style</span>
                    <div class="comp-presets">
                      <button
                        class={`mini-chip ${
                          autoLayoutMode() === "uniform_prints" ? "active" : ""
                        }`}
                        onClick={() => setAutoLayoutMode("uniform_prints")}
                      >
                        Uniform Prints
                      </button>
                      <button
                        class={`mini-chip ${
                          autoLayoutMode() === "templates" ? "active" : ""
                        }`}
                        onClick={() => setAutoLayoutMode("templates")}
                      >
                        Fill Templates
                      </button>
                    </div>
                  </div>

                  <button
                    class="btn-primary"
                    style={{ width: "100%" }}
                    onClick={() => void handleAutoLayout()}
                  >
                    <Sparkles size={13} />
                    <span>Build Spreads</span>
                  </button>
                </div>
              </Show>
            </div>
          </div>
        </div>

        {/* Physical-Scale Spread Stage */}
        <div
          ref={stageRef}
          class="studio-stage"
          style={{ position: "relative" }}
          onClick={() => {
            setSelectedItemId(null);
            setSwapSourceId(null);
          }}
        >
          <Show when={cropMode()}>
            <div class="crop-mode-banner">
              <Crop size={12} />
              <span>
                <strong>Crop Pan Mode</strong> — Drag inside any Exact frame to pan · Scroll wheel to zoom · Press Esc to exit
              </span>
              <button
                class="mini-chip"
                onClick={(e) => {
                  e.stopPropagation();
                  setCropMode(false);
                }}
              >
                Done
              </button>
            </div>
          </Show>
          <Show
            when={activeSpread()}
            fallback={
              <div class="empty-state">
                <div class="empty-icon">
                  <BookOpen size={24} />
                </div>
                <div class="empty-title">No spreads in this album yet</div>
                <div class="empty-desc">
                  Click <strong>Auto-Layout</strong> to automatically group your{" "}
                  {props.albumPhotos.length} curated photos into facing spreads,
                  or create a blank spread and drag photos onto the page.
                </div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button
                    class="btn-primary"
                    onClick={() => void handleAutoLayout()}
                  >
                    <Wand2 size={14} />
                    <span>Auto-Layout Album</span>
                  </button>
                  <button
                    class="btn-secondary"
                    onClick={() => void handleCreateSpread()}
                  >
                    <Plus size={14} />
                    <span>Blank Spread</span>
                  </button>
                </div>
              </div>
            }
          >
            {(sp) => (
              <div
                class="spread-book"
                style={{
                  width: `${canvasPxW()}px`,
                  height: `${canvasPxH()}px`,
                  background: sp().background_color,
                  color: isDarkPaper(sp().background_color)
                    ? "#d8dee9"
                    : "#3a3d45",
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleCanvasDrop}
              >
                {/* Center Book Spine Shadow */}
                <div class="spread-spine" />

                {/* Margin Guides (exact mm) */}
                <Show when={showGuides()}>
                  <div
                    class="page-margin-guide"
                    style={{
                      left: `${props.album.margin_mm * pxPerMm()}px`,
                      top: `${props.album.margin_mm * pxPerMm()}px`,
                      width: `${
                        (props.album.page_width_mm - 2 * props.album.margin_mm) *
                        pxPerMm()
                      }px`,
                      height: `${
                        (props.album.page_height_mm - 2 * props.album.margin_mm) *
                        pxPerMm()
                      }px`,
                    }}
                  />
                  <div
                    class="page-margin-guide"
                    style={{
                      left: `${
                        (props.album.page_width_mm + props.album.margin_mm) *
                        pxPerMm()
                      }px`,
                      top: `${props.album.margin_mm * pxPerMm()}px`,
                      width: `${
                        (props.album.page_width_mm - 2 * props.album.margin_mm) *
                        pxPerMm()
                      }px`,
                      height: `${
                        (props.album.page_height_mm - 2 * props.album.margin_mm) *
                        pxPerMm()
                      }px`,
                    }}
                  />
                </Show>

                {/* Spread Title subtle margin header */}
                <Show when={sp().title}>
                  <div class="spread-page-title">{sp().title}</div>
                </Show>

                {/* Placed Photo Frames */}
                <For each={sp().items}>
                  {(item) => {
                    const g = () => displayGeom(item);
                    const isSelected = () => selectedItemId() === item.id;
                    const isSwapSrc = () => swapSourceId() === item.id;
                    const scale = () => pxPerMm();

                    return (
                      <div
                        class={`spread-frame ${isSelected() ? "selected" : ""} ${
                          isSwapSrc() ? "swap-source" : ""
                        } ${
                          cropMode() && item.sizing_mode === "exact"
                            ? "crop-active"
                            : ""
                        }`}
                        style={{
                          left: `${g().x_mm * scale()}px`,
                          top: `${g().y_mm * scale()}px`,
                          width: `${g().width_mm * scale()}px`,
                          height: `${g().height_mm * scale()}px`,
                          "z-index": isSelected() ? 30 : item.z_index + 1,
                          cursor:
                            swapSourceId() !== null
                              ? "crosshair"
                              : cropMode() && item.sizing_mode === "exact"
                              ? "grab"
                              : cropMode()
                              ? "not-allowed"
                              : "move",
                        }}
                        onPointerDown={(e) => startDrag(item, "move", e)}
                        onWheel={(e) => handleFrameWheel(item, e)}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div class="spread-frame-clip">
                          <img
                            src={thumbUrl(item.thumb_key)}
                            alt={item.file_name}
                            draggable={false}
                            style={{
                              "object-fit":
                                item.sizing_mode === "fit_short_edge"
                                  ? "contain"
                                  : "cover",
                              "object-position": `${g().crop_x * 100}% ${
                                g().crop_y * 100
                              }%`,
                              transform:
                                item.sizing_mode === "exact" &&
                                g().crop_zoom > 1.001
                                  ? `scale(${g().crop_zoom})`
                                  : undefined,
                              "transform-origin": `${g().crop_x * 100}% ${
                                g().crop_y * 100
                              }%`,
                            }}
                          />
                          <Show when={cropMode() && item.sizing_mode === "exact"}>
                            <div class="crop-grid-overlay" />
                          </Show>
                        </div>

                        {/* Physical Print Dimension / Crop Badge */}
                        <div class="frame-mm-badge">
                          <Show
                            when={cropMode()}
                            fallback={
                              <>
                                {Math.round(g().width_mm)}×{Math.round(g().height_mm)}{" "}
                                mm
                                {item.sizing_mode === "fit_short_edge"
                                  ? " · Fit"
                                  : ""}
                              </>
                            }
                          >
                            {item.sizing_mode === "exact"
                              ? `Crop ${g().crop_zoom.toFixed(2)}× · ${Math.round(
                                  g().crop_x * 100
                                )}%, ${Math.round(g().crop_y * 100)}%`
                              : "Fit (no crop)"}
                          </Show>
                        </div>

                        {/* Optional Caption */}
                        <Show when={item.caption}>
                          <div class="frame-caption">{item.caption}</div>
                        </Show>

                        {/* Resize Handle */}
                        <Show when={isSelected()}>
                          <div
                            class="frame-resize-handle"
                            title="Drag to resize in mm"
                            onPointerDown={(e) => startDrag(item, "resize", e)}
                          />
                        </Show>
                      </div>
                    );
                  }}
                </For>

                {/* Page Numbers */}
                <div class="spread-page-num left">
                  {sp().position * 2 + 1}
                </div>
                <div class="spread-page-num right">
                  {sp().position * 2 + 2}
                </div>
              </div>
            )}
          </Show>
        </div>

        {/* Bottom Spread Filmstrip */}
        <div class="studio-filmstrip">
          <For each={spreads()}>
            {(sp, idx) => {
              const dropSide = () => {
                const dt = filmstripDropTarget();
                return dt && dt.spreadId === sp.id ? dt.side : null;
              };
              return (
                <div
                  data-spread-id={sp.id}
                  class={`filmstrip-card ${
                    activeSpread()?.id === sp.id ? "active" : ""
                  } ${dropSide() ? `drop-${dropSide()}` : ""}`}
                  onClick={() => {
                    setActiveSpreadId(sp.id);
                    setSelectedItemId(null);
                    setSwapSourceId(null);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const side: "left" | "right" =
                      e.clientX - rect.left >= rect.width / 2 ? "right" : "left";
                    setFilmstripDropTarget({ spreadId: sp.id, side });
                  }}
                  onDragLeave={() => {
                    if (filmstripDropTarget()?.spreadId === sp.id) {
                      setFilmstripDropTarget(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const side: "left" | "right" =
                      e.clientX - rect.left >= rect.width / 2 ? "right" : "left";
                    setFilmstripDropTarget(null);
                    const rawItem = e.dataTransfer?.getData("text/pho-item-id");
                    if (rawItem) {
                      const iid = Number(rawItem);
                      if (Number.isFinite(iid)) {
                        const mode = e.shiftKey ? "shift" : "keep";
                        void handleMoveItem(iid, sp.id, side, mode);
                      }
                      return;
                    }
                    const rawPhoto = e.dataTransfer?.getData("text/pho-photo-id");
                    if (rawPhoto) {
                      const pid = Number(rawPhoto);
                      if (Number.isFinite(pid)) {
                        const existing = placementMap().get(pid);
                        if (existing) {
                          const mode = e.shiftKey ? "shift" : "keep";
                          void handleMoveItem(existing.itemId, sp.id, side, mode);
                        } else {
                          pushUndo();
                          void api
                            .placePhotoOnSpread(props.album.id, sp.id, pid, side)
                            .then((list) => {
                              setSpreads(list);
                              setActiveSpreadId(sp.id);
                            });
                        }
                      }
                    }
                  }}
                  title="Click to open · Drop a photo on Left/Right half to move (hold Shift to shift other photos)"
                >
                  <div
                    class="filmstrip-mini-book"
                    style={{ background: sp.background_color }}
                  >
                    <div class="filmstrip-mini-spine" />
                    <For each={sp.items}>
                      {(it) => (
                        <div
                          class="filmstrip-mini-photo"
                          style={{
                            left: `${(it.x_mm / spreadWidthMm()) * 100}%`,
                            top: `${(it.y_mm / spreadHeightMm()) * 100}%`,
                            width: `${(it.width_mm / spreadWidthMm()) * 100}%`,
                            height: `${(it.height_mm / spreadHeightMm()) * 100}%`,
                            background: it.dominant_hex,
                          }}
                        />
                      )}
                    </For>
                  </div>
                  <div class="filmstrip-meta">
                    <span>Spread {idx() + 1}</span>
                    <button
                      class="icon-btn danger"
                      style={{ width: "18px", height: "18px" }}
                      title="Delete spread"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteSpread(sp.id);
                      }}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                </div>
              );
            }}
          </For>

          <button
            class="filmstrip-add"
            onClick={() => void handleCreateSpread()}
          >
            <Plus size={16} />
            <span>Add Spread</span>
          </button>
        </div>
      </div>

      {/* Right Inspector: Page Templates & Selected Frame Controls */}
      <aside class="studio-inspector">
        <Show when={activeSpread()}>
          {(sp) => (
            <>
              {/* Spread Properties */}
              <div class="inspector-section">
                <div class="inspector-title">Spread {sp().position + 1}</div>
                <input
                  class="inline-input"
                  placeholder="Optional spread title / date..."
                  value={sp().title}
                  onBlur={(e) => {
                    const val = e.currentTarget.value;
                    void api.updateSpread(sp().id, val, undefined).then(() => {
                      void loadSpreads(props.album.id);
                    });
                  }}
                />
                <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                  <span class="meta-k" style={{ "font-size": "11px" }}>
                    Paper:
                  </span>
                  <For each={PAPER_TONES}>
                    {(tone) => (
                      <button
                        class={`color-dot ${
                          sp().background_color === tone.hex ? "active" : ""
                        }`}
                        style={{
                          background: tone.hex,
                          width: "16px",
                          height: "16px",
                          border: "1px solid rgba(255,255,255,0.25)",
                        }}
                        title={tone.label}
                        onClick={() => {
                          void api
                            .updateSpread(sp().id, undefined, tone.hex)
                            .then(() => void loadSpreads(props.album.id));
                        }}
                      />
                    )}
                  </For>
                </div>
              </div>

              {/* Uniform Print Size Defaults */}
              <div class="inspector-section">
                <div class="inspector-title">Print Size (Uniform Prints)</div>
                <div class="comp-presets">
                  <For each={PRINT_SIZE_PRESETS}>
                    {(p) => (
                      <button
                        class={`mini-chip ${
                          Math.round(props.album.default_print_short_mm) === p.short &&
                          (props.album.default_sizing_mode === "fit_short_edge" ||
                            Math.round(props.album.default_print_long_mm) === p.long)
                            ? "active"
                            : ""
                        }`}
                        onClick={() =>
                          void handleUpdateAlbumPrintDefaults(
                            {
                              default_print_short_mm: p.short,
                              default_print_long_mm: p.long,
                            },
                            true
                          )
                        }
                      >
                        {p.label}
                      </button>
                    )}
                  </For>
                </div>

                <div class="segmented" style={{ width: "100%" }}>
                  <button
                    class={`segmented-btn ${
                      props.album.default_sizing_mode !== "fit_short_edge"
                        ? "active"
                        : ""
                    }`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() =>
                      void handleUpdateAlbumPrintDefaults(
                        { default_sizing_mode: "exact" },
                        true
                      )
                    }
                    title="Every print uses the exact same aspect ratio (Short × Long mm)"
                  >
                    Same Ratio
                  </button>
                  <button
                    class={`segmented-btn ${
                      props.album.default_sizing_mode === "fit_short_edge"
                        ? "active"
                        : ""
                    }`}
                    style={{ flex: 1, "justify-content": "center" }}
                    onClick={() =>
                      void handleUpdateAlbumPrintDefaults(
                        { default_sizing_mode: "fit_short_edge" },
                        true
                      )
                    }
                    title="Keep each photo's original aspect ratio with a fixed short side"
                  >
                    Original Ratio
                  </button>
                </div>

                <div class="field-row">
                  <div class="field">
                    <span class="meta-k" style={{ "font-size": "10px" }}>
                      Short Side (mm)
                    </span>
                    <input
                      type="number"
                      class="inline-input"
                      min={20}
                      max={400}
                      step={5}
                      value={Math.round(props.album.default_print_short_mm)}
                      onChange={(e) => {
                        const v = Math.max(20, Number(e.currentTarget.value) || 90);
                        void handleUpdateAlbumPrintDefaults(
                          { default_print_short_mm: v },
                          true
                        );
                      }}
                    />
                  </div>
                  <Show when={props.album.default_sizing_mode !== "fit_short_edge"}>
                    <div class="field">
                      <span class="meta-k" style={{ "font-size": "10px" }}>
                        Long Side (mm)
                      </span>
                      <input
                        type="number"
                        class="inline-input"
                        min={20}
                        max={600}
                        step={5}
                        value={Math.round(props.album.default_print_long_mm)}
                        onChange={(e) => {
                          const v = Math.max(20, Number(e.currentTarget.value) || 130);
                          void handleUpdateAlbumPrintDefaults(
                            { default_print_long_mm: v },
                            true
                          );
                        }}
                      />
                    </div>
                  </Show>
                </div>

                <button
                  class="btn-secondary"
                  style={{ width: "100%" }}
                  onClick={() => void handleApplyUniformAllSpreads()}
                  title="Apply uniform print size & layout to every page in the album"
                >
                  Apply Prints to All Spreads
                </button>
              </div>

              {/* Left & Right Page Layout Presets */}
              <div class="inspector-section">
                <div class="inspector-title">Left Page Layout</div>
                <div class="comp-presets">
                  <For each={PAGE_TEMPLATES}>
                    {(t) => (
                      <button
                        class={`mini-chip ${
                          sp().left_template === t.key ? "active" : ""
                        }`}
                        onClick={() => void handleApplyTemplate("left", t.key)}
                      >
                        {t.label}
                      </button>
                    )}
                  </For>
                </div>

                <div
                  class="inspector-title"
                  style={{ "margin-top": "6px" }}
                >
                  Right Page Layout
                </div>
                <div class="comp-presets">
                  <For each={PAGE_TEMPLATES}>
                    {(t) => (
                      <button
                        class={`mini-chip ${
                          sp().right_template === t.key ? "active" : ""
                        }`}
                        onClick={() => void handleApplyTemplate("right", t.key)}
                      >
                        {t.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>

              {/* Selected Photo Frame Inspector */}
              <Show
                when={selectedItem()}
                fallback={
                  <div
                    class="inspector-section"
                    style={{ color: "var(--text-muted)", "font-size": "12px" }}
                  >
                    Click any photo on the spread to adjust its print size,
                    crop, caption, or swap it with another photo.
                  </div>
                }
              >
                {(item) => (
                  <div class="inspector-section">
                    <div
                      style={{
                        display: "flex",
                        "justify-content": "space-between",
                        "align-items": "center",
                      }}
                    >
                      <span class="inspector-title">Selected Print</span>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <button
                          class={`mini-chip ${
                            swapSourceId() === item().id ? "active" : ""
                          }`}
                          onClick={() =>
                            setSwapSourceId((cur) =>
                              cur === item().id ? null : item().id
                            )
                          }
                          title="Click Swap, then click another photo on the spread"
                        >
                          <ArrowLeftRight size={11} />
                        </button>
                        <button
                          class="icon-btn danger"
                          title="Remove photo from spread"
                          onClick={() => void handleRemoveItem(item().id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        "font-size": "11px",
                        color: "var(--text-secondary)",
                        overflow: "hidden",
                        "text-overflow": "ellipsis",
                        "white-space": "nowrap",
                      }}
                      title={item().file_name}
                    >
                      {item().file_name}
                    </div>

                    {/* Sizing Mode Toggle */}
                    <div class="segmented" style={{ width: "100%" }}>
                      <button
                        class={`segmented-btn ${
                          item().sizing_mode === "exact" ? "active" : ""
                        }`}
                        style={{ flex: 1, "justify-content": "center" }}
                        onClick={() =>
                          void handleUpdateItem(item().id, {
                            sizing_mode: "exact",
                          })
                        }
                      >
                        Exact (Crop)
                      </button>
                      <button
                        class={`segmented-btn ${
                          item().sizing_mode === "fit_short_edge"
                            ? "active"
                            : ""
                        }`}
                        style={{ flex: 1, "justify-content": "center" }}
                        onClick={() =>
                          void handleUpdateItem(item().id, {
                            sizing_mode: "fit_short_edge",
                            short_edge_mm: item().short_edge_mm,
                          })
                        }
                      >
                        Fit Short Edge
                      </button>
                    </div>

                    {/* Standard Photo Lab Print Sizes */}
                    <div class="comp-presets">
                      <For each={PRINT_SIZE_PRESETS}>
                        {(p) => (
                          <button
                            class="mini-chip"
                            onClick={() =>
                              applyPrintPreset(item(), p.short, p.long)
                            }
                          >
                            {p.label}
                          </button>
                        )}
                      </For>
                    </div>

                    {/* Numeric mm controls */}
                    <Show
                      when={item().sizing_mode === "fit_short_edge"}
                      fallback={
                        <div class="field-row">
                          <div class="field">
                            <span class="meta-k" style={{ "font-size": "10px" }}>
                              Width (mm)
                            </span>
                            <input
                              type="number"
                              class="inline-input"
                              step={1}
                              value={Math.round(item().width_mm)}
                              onChange={(e) =>
                                void handleUpdateItem(item().id, {
                                  width_mm: Number(e.currentTarget.value),
                                })
                              }
                            />
                          </div>
                          <div class="field">
                            <span class="meta-k" style={{ "font-size": "10px" }}>
                              Height (mm)
                            </span>
                            <input
                              type="number"
                              class="inline-input"
                              step={1}
                              value={Math.round(item().height_mm)}
                              onChange={(e) =>
                                void handleUpdateItem(item().id, {
                                  height_mm: Number(e.currentTarget.value),
                                })
                              }
                            />
                          </div>
                        </div>
                      }
                    >
                      <div class="field">
                        <span class="meta-k" style={{ "font-size": "10px" }}>
                          Fixed Short Edge (mm) → Output{" "}
                          {Math.round(item().width_mm)}×
                          {Math.round(item().height_mm)} mm
                        </span>
                        <input
                          type="number"
                          class="inline-input"
                          min={20}
                          max={400}
                          step={5}
                          value={Math.round(item().short_edge_mm)}
                          onChange={(e) =>
                            void handleUpdateItem(item().id, {
                              short_edge_mm: Number(e.currentTarget.value),
                            })
                          }
                        />
                      </div>
                    </Show>

                    {/* Crop Controls (only in exact mode) */}
                    <Show when={item().sizing_mode === "exact"}>
                      <div class="comp-group">
                        <div class="comp-label">
                          <span>Crop Zoom</span>
                          <span>{item().crop_zoom.toFixed(2)}×</span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={2.5}
                          step={0.05}
                          value={item().crop_zoom}
                          style={{ "accent-color": "var(--accent)" }}
                          onInput={(e) =>
                            void handleUpdateItem(item().id, {
                              crop_zoom: Number(e.currentTarget.value),
                            })
                          }
                        />
                        <button
                          class="btn-secondary"
                          style={{ width: "100%" }}
                          onClick={() =>
                            void handleUpdateItem(item().id, {
                              crop_x: item().focal_x,
                              crop_y: item().focal_y,
                              crop_zoom: 1.0,
                            })
                          }
                        >
                          <Crosshair size={12} />
                          <span>Reset to Focal Center</span>
                        </button>
                      </div>
                    </Show>

                    {/* Move to Another Spread / Page */}
                    <div class="comp-group">
                      <div class="comp-label">
                        <span>Move to Spread / Page</span>
                        <span style={{ "font-size": "10px", color: "var(--text-muted)" }}>
                          on {item().side}
                        </span>
                      </div>

                      <div class="field-row">
                        <select
                          class="inline-input"
                          style={{ flex: 1 }}
                          value={String(moveTargetSpreadId())}
                          onChange={(e) => {
                            const val = e.currentTarget.value;
                            setMoveTargetSpreadId(val === "new" ? "new" : Number(val));
                          }}
                        >
                          <For each={spreads()}>
                            {(s, i) => (
                              <option value={String(s.id)}>
                                Spread {i() + 1}
                                {s.id === item().spread_id ? " (current)" : ""}
                              </option>
                            )}
                          </For>
                          <option value="new">+ New Spread</option>
                        </select>
                        <div class="segmented">
                          <button
                            class={`segmented-btn ${
                              moveTargetSide() === "left" ? "active" : ""
                            }`}
                            onClick={() => setMoveTargetSide("left")}
                          >
                            L
                          </button>
                          <button
                            class={`segmented-btn ${
                              moveTargetSide() === "right" ? "active" : ""
                            }`}
                            onClick={() => setMoveTargetSide("right")}
                          >
                            R
                          </button>
                        </div>
                      </div>

                      <div class="field-row">
                        <button
                          class="btn-secondary"
                          style={{ flex: 1, "font-size": "11px" }}
                          onClick={() =>
                            void handleMoveItem(
                              item().id,
                              moveTargetSpreadId(),
                              moveTargetSide(),
                              "keep"
                            )
                          }
                          title="Move photo to target page and keep all other photos where they are"
                        >
                          Keep Others
                        </button>
                        <button
                          class="btn-secondary"
                          style={{ flex: 1, "font-size": "11px" }}
                          onClick={() =>
                            void handleMoveItem(
                              item().id,
                              moveTargetSpreadId(),
                              moveTargetSide(),
                              "shift"
                            )
                          }
                          title="Insert photo on target page and shift/ripple other photos across pages"
                        >
                          Shift Others
                        </button>
                      </div>

                      <div class="field-row">
                        <button
                          class="mini-chip"
                          style={{ flex: 1, "justify-content": "center" }}
                          onClick={() => void handleNudgeItemPage(item(), -1, "keep")}
                          title="Move to previous page (keep others)"
                        >
                          <ArrowLeft size={11} />
                          <span>Prev Page</span>
                        </button>
                        <button
                          class="mini-chip"
                          style={{ flex: 1, "justify-content": "center" }}
                          onClick={() => void handleNudgeItemPage(item(), 1, "keep")}
                          title="Move to next page (keep others)"
                        >
                          <span>Next Page</span>
                          <ArrowRight size={11} />
                        </button>
                      </div>
                    </div>

                    {/* Optional Caption */}
                    <div class="field">
                      <span class="meta-k" style={{ "font-size": "10px" }}>
                        Caption / Gluing Note
                      </span>
                      <input
                        class="inline-input"
                        placeholder="Optional caption..."
                        value={item().caption}
                        onBlur={(e) =>
                          void handleUpdateItem(item().id, {
                            caption: e.currentTarget.value,
                          })
                        }
                      />
                    </div>
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>
      </aside>
    </div>
  );
}
