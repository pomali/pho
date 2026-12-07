import type { AlbumRecord, PhotoRecord, SpreadItemRecord, SpreadRecord } from "../types";

export interface RectMm {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function distribute1D(
  sizes: number[],
  origin: number,
  avail: number,
  gutter: number
): number[] {
  const k = sizes.length;
  if (k === 0) return [];
  if (k === 1) return [origin + (avail - sizes[0]) / 2];
  const sum = sizes.reduce((a, b) => a + b, 0);
  const totalWithGutter = sum + gutter * (k - 1);
  const out: number[] = [];
  if (totalWithGutter <= avail) {
    let cur = origin + (avail - totalWithGutter) / 2;
    for (const s of sizes) {
      out.push(cur);
      cur += s + gutter;
    }
  } else {
    const stepGap = (avail - sum) / (k - 1);
    let cur = origin;
    for (const s of sizes) {
      out.push(cur);
      cur += s + stepGap;
    }
  }
  return out;
}

function layoutGroupsByRows(
  dims: Array<[number, number]>,
  groups: number[][],
  x0: number,
  y0: number,
  cw: number,
  ch: number,
  g: number
): RectMm[] {
  const rects: RectMm[] = dims.map(() => ({ x: x0, y: y0, w: 0, h: 0 }));
  const rowHeights = groups.map((grp) =>
    grp.reduce((m, i) => Math.max(m, dims[i][1]), 0)
  );
  const rowYs = distribute1D(rowHeights, y0, ch, g);
  groups.forEach((grp, rIdx) => {
    const widths = grp.map((i) => dims[i][0]);
    const xs = distribute1D(widths, x0, cw, g);
    grp.forEach((itemIdx, pos) => {
      const [w, h] = dims[itemIdx];
      rects[itemIdx] = {
        x: round1(xs[pos]),
        y: round1(rowYs[rIdx] + (rowHeights[rIdx] - h) / 2),
        w: round1(w),
        h: round1(h),
      };
    });
  });
  return rects;
}

function layoutGroupsByCols(
  dims: Array<[number, number]>,
  groups: number[][],
  x0: number,
  y0: number,
  cw: number,
  ch: number,
  g: number
): RectMm[] {
  const rects: RectMm[] = dims.map(() => ({ x: x0, y: y0, w: 0, h: 0 }));
  const colWidths = groups.map((grp) =>
    grp.reduce((m, i) => Math.max(m, dims[i][0]), 0)
  );
  const colXs = distribute1D(colWidths, x0, cw, g);
  groups.forEach((grp, cIdx) => {
    const heights = grp.map((i) => dims[i][1]);
    const ys = distribute1D(heights, y0, ch, g);
    grp.forEach((itemIdx, pos) => {
      const [w, h] = dims[itemIdx];
      rects[itemIdx] = {
        x: round1(colXs[cIdx] + (colWidths[cIdx] - w) / 2),
        y: round1(ys[pos]),
        w: round1(w),
        h: round1(h),
      };
    });
  });
  return rects;
}

function scorePrintLayout(rects: RectMm[]): [number, number] {
  let overlapArea = 0;
  let minClearance = Infinity;
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 0 && oy > 0) {
        overlapArea += ox * oy;
        minClearance = Math.min(minClearance, -Math.min(ox, oy));
      } else {
        const gap = Math.max(-ox, -oy);
        minClearance = Math.min(minClearance, gap);
      }
    }
  }
  if (!Number.isFinite(minClearance)) minClearance = 0;
  return [overlapArea, -minClearance];
}

export function layoutUniformPrintsPage(
  album: AlbumRecord,
  side: string,
  aspectRatios: number[]
): RectMm[] {
  const n = aspectRatios.length;
  if (n === 0) return [];

  const pw = album.page_width_mm;
  const ph = album.page_height_mm;
  const m = Math.min(album.margin_mm, pw * 0.25, ph * 0.25);
  const g = Math.min(album.gutter_mm, pw * 0.15, ph * 0.15);

  const x0 = side === "right" ? pw + m : m;
  const y0 = m;
  const cw = Math.max(20, pw - 2 * m);
  const ch = Math.max(20, ph - 2 * m);

  const short = Math.max(20, album.default_print_short_mm || 90);
  const long = Math.max(short, album.default_print_long_mm || 130);

  const dims: Array<[number, number]> = aspectRatios.map((rawAr) => {
    const ar = clamp(rawAr || 1.5, 0.25, 4.0);
    if (album.default_sizing_mode === "fit_short_edge") {
      return computePrintDimsMm("fit_short_edge", short, ar, cw, ch);
    }
    let w = ar >= 1 ? long : short;
    let h = ar >= 1 ? short : long;
    const scale = Math.min(cw / w, ch / h, 1.0);
    w *= scale;
    h *= scale;
    return [round1(w), round1(h)];
  });

  if (n === 1) {
    const [w, h] = dims[0];
    return [
      {
        x: round1(x0 + (cw - w) / 2),
        y: round1(y0 + (ch - h) / 2),
        w,
        h,
      },
    ];
  }

  const candidates: RectMm[][] = [];
  if (n === 2) {
    candidates.push(layoutGroupsByRows(dims, [[0], [1]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0], [1]], x0, y0, cw, ch, g));
  } else if (n === 3) {
    candidates.push(layoutGroupsByRows(dims, [[0], [1, 2]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByRows(dims, [[0, 1], [2]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0], [1, 2]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0, 1], [2]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByRows(dims, [[0], [1], [2]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0], [1], [2]], x0, y0, cw, ch, g));
  } else if (n === 4) {
    candidates.push(layoutGroupsByRows(dims, [[0, 1], [2, 3]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0, 2], [1, 3]], x0, y0, cw, ch, g));
    candidates.push(layoutGroupsByCols(dims, [[0, 1], [2, 3]], x0, y0, cw, ch, g));
  } else {
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const rowGroups: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const grp: number[] = [];
      for (let i = r * cols; i < Math.min(n, (r + 1) * cols); i++) grp.push(i);
      if (grp.length) rowGroups.push(grp);
    }
    candidates.push(layoutGroupsByRows(dims, rowGroups, x0, y0, cw, ch, g));
    const colGroups: number[][] = [];
    for (let c = 0; c < cols; c++) {
      const grp: number[] = [];
      for (let i = c * rows; i < Math.min(n, (c + 1) * rows); i++) grp.push(i);
      if (grp.length) colGroups.push(grp);
    }
    candidates.push(layoutGroupsByCols(dims, colGroups, x0, y0, cw, ch, g));
  }

  let best = candidates[0];
  let bestScore = scorePrintLayout(best);
  for (let i = 1; i < candidates.length; i++) {
    const sc = scorePrintLayout(candidates[i]);
    if (sc[0] < bestScore[0] || (sc[0] === bestScore[0] && sc[1] < bestScore[1])) {
      best = candidates[i];
      bestScore = sc;
    }
  }
  return best;
}

export function computePrintDimsMm(
  sizingMode: string,
  shortEdgeMm: number,
  aspectRatio: number,
  slotW: number,
  slotH: number
): [number, number] {
  const ar = clamp(aspectRatio || 1.5, 0.25, 4.0);
  if (sizingMode !== "fit_short_edge") {
    return [Math.max(10, slotW), Math.max(10, slotH)];
  }
  const short = Math.max(20, shortEdgeMm || 100);
  let w = ar >= 1 ? short * ar : short;
  let h = ar >= 1 ? short : short / ar;
  if (slotW > 0 && slotH > 0) {
    const scale = Math.min(slotW / w, slotH / h, 1.0);
    w *= scale;
    h *= scale;
  }
  return [round1(w), round1(h)];
}

export function pageTemplateSlots(
  album: AlbumRecord,
  side: string,
  template: string
): RectMm[] {
  const pw = album.page_width_mm;
  const ph = album.page_height_mm;
  const m = Math.min(album.margin_mm, pw * 0.25, ph * 0.25);
  const g = Math.min(album.gutter_mm, pw * 0.15, ph * 0.15);

  const x0 = side === "right" ? pw + m : m;
  const y0 = m;
  const cw = Math.max(20, pw - 2 * m);
  const ch = Math.max(20, ph - 2 * m);

  switch (template) {
    case "two_stack": {
      const sh = (ch - g) / 2;
      return [
        { x: x0, y: y0, w: cw, h: sh },
        { x: x0, y: y0 + sh + g, w: cw, h: sh },
      ];
    }
    case "two_side": {
      const sw = (cw - g) / 2;
      return [
        { x: x0, y: y0, w: sw, h: ch },
        { x: x0 + sw + g, y: y0, w: sw, h: ch },
      ];
    }
    case "three_hero_left": {
      const leftW = (cw - g) * 0.56;
      const rightW = cw - g - leftW;
      const halfH = (ch - g) / 2;
      return [
        { x: x0, y: y0, w: leftW, h: ch },
        { x: x0 + leftW + g, y: y0, w: rightW, h: halfH },
        { x: x0 + leftW + g, y: y0 + halfH + g, w: rightW, h: halfH },
      ];
    }
    case "three_hero_top": {
      const topH = (ch - g) * 0.56;
      const botH = ch - g - topH;
      const halfW = (cw - g) / 2;
      return [
        { x: x0, y: y0, w: cw, h: topH },
        { x: x0, y: y0 + topH + g, w: halfW, h: botH },
        { x: x0 + halfW + g, y: y0 + topH + g, w: halfW, h: botH },
      ];
    }
    case "four_grid": {
      const sw = (cw - g) / 2;
      const sh = (ch - g) / 2;
      return [
        { x: x0, y: y0, w: sw, h: sh },
        { x: x0 + sw + g, y: y0, w: sw, h: sh },
        { x: x0, y: y0 + sh + g, w: sw, h: sh },
        { x: x0 + sw + g, y: y0 + sh + g, w: sw, h: sh },
      ];
    }
    case "print_pair": {
      const targetW = Math.min(album.default_print_long_mm, cw);
      const targetH = Math.min(album.default_print_short_mm, (ch - g) / 2);
      const cx = x0 + (cw - targetW) / 2;
      const totalH = targetH * 2 + g;
      const cy = y0 + Math.max(0, (ch - totalH) / 2);
      return [
        { x: cx, y: cy, w: targetW, h: targetH },
        { x: cx, y: cy + targetH + g, w: targetW, h: targetH },
      ];
    }
    default:
      return [{ x: x0, y: y0, w: cw, h: ch }];
  }
}

export function fitPhotoInSlot(
  slot: RectMm,
  sizingMode: string,
  shortEdgeMm: number,
  aspectRatio: number
): RectMm {
  const [w, h] = computePrintDimsMm(
    sizingMode,
    shortEdgeMm,
    aspectRatio,
    slot.w,
    slot.h
  );
  const x = round1(slot.x + (slot.w - w) / 2);
  const y = round1(slot.y + (slot.h - h) / 2);
  return { x, y, w, h };
}

export function chooseBestTemplate(photos: PhotoRecord[]): string {
  const count = photos.length;
  if (count <= 1) return "single";
  if (count === 2) {
    const portraits = photos.filter((p) => p.aspect_ratio < 0.95).length;
    return portraits === 2 ? "two_side" : "two_stack";
  }
  if (count === 3) {
    return photos[0].aspect_ratio < 0.95 ? "three_hero_left" : "three_hero_top";
  }
  return "four_grid";
}

export function makeSpreadItem(
  id: number,
  spreadId: number,
  photo: PhotoRecord,
  side: "left" | "right" | "full",
  rect: RectMm,
  album: AlbumRecord,
  zIndex: number
): SpreadItemRecord {
  return {
    id,
    spread_id: spreadId,
    photo_id: photo.id,
    side,
    x_mm: rect.x,
    y_mm: rect.y,
    width_mm: rect.w,
    height_mm: rect.h,
    sizing_mode: album.default_sizing_mode || "exact",
    short_edge_mm: album.default_print_short_mm || 100,
    crop_x: photo.focal_x,
    crop_y: photo.focal_y,
    crop_zoom: 1.0,
    caption: "",
    z_index: zIndex,
    thumb_key: photo.thumb_key,
    file_name: photo.file_name,
    photo_width: photo.width,
    photo_height: photo.height,
    aspect_ratio: photo.aspect_ratio,
    dominant_hex: photo.dominant_hex,
    focal_x: photo.focal_x,
    focal_y: photo.focal_y,
  };
}

export function balancedPageCounts(total: number, maxPerPage: number): number[] {
  if (total <= 0) return [];
  const cap = Math.max(1, Math.min(4, maxPerPage || 2));
  const pages = Math.ceil(total / cap);
  const base = Math.floor(total / pages);
  const rem = total % pages;
  const counts: number[] = [];
  for (let i = 0; i < pages; i++) {
    counts.push(i < rem ? base + 1 : base);
  }
  return counts;
}

export function reflowPageItems(
  album: AlbumRecord,
  spread: SpreadRecord,
  side: "left" | "right",
  template: string
): void {
  if (side === "left") spread.left_template = template;
  else spread.right_template = template;

  const sideItems = spread.items
    .filter((it) => it.side === side)
    .sort((a, b) => a.z_index - b.z_index || a.id - b.id);
  if (sideItems.length === 0) return;

  if (template === "uniform_prints") {
    const rects = layoutUniformPrintsPage(
      album,
      side,
      sideItems.map((it) => it.aspect_ratio)
    );
    const mode =
      album.default_sizing_mode === "fit_short_edge"
        ? "fit_short_edge"
        : "exact";
    const shortMm = Math.max(20, album.default_print_short_mm || 90);
    sideItems.forEach((it, idx) => {
      const rect = rects[idx];
      if (!rect) return;
      it.x_mm = rect.x;
      it.y_mm = rect.y;
      it.width_mm = rect.w;
      it.height_mm = rect.h;
      it.sizing_mode = mode;
      it.short_edge_mm = shortMm;
      if (mode === "fit_short_edge") it.crop_zoom = 1.0;
      it.z_index = idx;
    });
    return;
  }

  const slots = pageTemplateSlots(album, side, template);
  if (slots.length === 0) return;

  sideItems.forEach((it, idx) => {
    const slot = slots[idx % slots.length];
    const rect = fitPhotoInSlot(
      slot,
      it.sizing_mode,
      it.short_edge_mm,
      it.aspect_ratio
    );
    it.x_mm = rect.x;
    it.y_mm = rect.y;
    it.width_mm = rect.w;
    it.height_mm = rect.h;
    it.z_index = idx;
  });
}

export function sortPhotosForAutoLayout(
  photos: PhotoRecord[],
  strategy: "time" | "harmony" | "theme"
): PhotoRecord[] {
  const list = [...photos];
  if (strategy === "harmony") {
    list.sort((a, b) => {
      const ha = a.dominant_hue < 0 ? 400 : a.dominant_hue;
      const hb = b.dominant_hue < 0 ? 400 : b.dominant_hue;
      return ha - hb || a.warmth - b.warmth || a.taken_at - b.taken_at;
    });
  } else if (strategy === "theme") {
    list.sort((a, b) => {
      const ta = a.tag_ids[0] ?? 999999;
      const tb = b.tag_ids[0] ?? 999999;
      return ta - tb || (a.event_id ?? 0) - (b.event_id ?? 0) || a.taken_at - b.taken_at;
    });
  } else {
    list.sort((a, b) => a.taken_at - b.taken_at || a.id - b.id);
  }
  return list;
}
