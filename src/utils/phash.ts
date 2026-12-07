import { thumbUrl, type PhotoRecord } from "../types";
import { computeDhashFromRgba } from "../web/analysis";
import { idbGet } from "../web/idb";
import { isTauri } from "../web/runtime";

// In-memory cache of computed dHashes by thumb_key (for already-indexed photos lacking stored phash)
const hashCache = new Map<string, string>();

const POPCOUNT_4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Computes Hamming distance (0..64) between two 16-char hex 64-bit perceptual hashes.
 */
export function hammingDistance(a: string, b: string): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    const na = parseInt(a[i], 16);
    const nb = parseInt(b[i], 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 64;
    dist += POPCOUNT_4[na ^ nb];
  }
  return dist;
}

export function phashSimilarityPct(a: string, b: string): number {
  const dist = hammingDistance(a, b);
  return Math.max(0, Math.round(((64 - dist) / 64) * 100));
}

export function getPhotoPhashSync(photo: PhotoRecord): string {
  if (photo.phash && photo.phash.length === 16) return photo.phash;
  return hashCache.get(photo.thumb_key) ?? "";
}

async function loadThumbImageSource(
  photo: PhotoRecord
): Promise<CanvasImageSource & { width: number; height: number; close?: () => void } | null> {
  if (!isTauri()) {
    const blob = (await idbGet<Blob>("thumbs", photo.thumb_key)) ?? null;
    if (blob) {
      return await createImageBitmap(blob);
    }
  }

  const url = thumbUrl(photo.thumb_key);
  try {
    const res = await fetch(url);
    if (res.ok) {
      const blob = await res.blob();
      return await createImageBitmap(blob);
    }
  } catch {
    // WKWebView can reject fetch() on custom URI schemes; fall back to HTMLImageElement
  }

  return await new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function computeDhashFromThumb(photo: PhotoRecord): Promise<string> {
  const existing = getPhotoPhashSync(photo);
  if (existing) return existing;

  try {
    const src = await loadThumbImageSource(photo);
    if (!src) return "";
    try {
      const w = 9;
      const h = 8;
      const canvas =
        typeof OffscreenCanvas !== "undefined" && !("tagName" in src)
          ? new OffscreenCanvas(w, h)
          : Object.assign(document.createElement("canvas"), {
              width: w,
              height: h,
            });
      const ctx = canvas.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
      if (!ctx) return "";
      ctx.drawImage(src, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const hash = computeDhashFromRgba(data, w, h);
      hashCache.set(photo.thumb_key, hash);
      return hash;
    } finally {
      src.close?.();
    }
  } catch {
    return "";
  }
}

/**
 * Ensures all provided photos have a 64-bit dHash (instant for newly indexed photos;
 * fast batched computation from cached thumbnails for older libraries).
 */
export async function ensurePhashes(
  photos: PhotoRecord[],
  onProgress?: (done: number, total: number) => void
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  const missing: PhotoRecord[] = [];
  for (const p of photos) {
    const h = getPhotoPhashSync(p);
    if (h) result.set(p.id, h);
    else missing.push(p);
  }

  const total = missing.length;
  if (total === 0) return result;

  const CONCURRENCY = 8;
  let done = 0;
  for (let i = 0; i < missing.length; i += CONCURRENCY) {
    const batch = missing.slice(i, i + CONCURRENCY);
    const hashes = await Promise.all(batch.map((p) => computeDhashFromThumb(p)));
    batch.forEach((p, idx) => {
      if (hashes[idx]) result.set(p.id, hashes[idx]);
    });
    done += batch.length;
    onProgress?.(done, total);
  }
  return result;
}

/**
 * Finds visually similar photos using 64-bit dHash + color/orientation tie-breaking.
 * Works completely offline with zero ML model download.
 */
export async function findVisuallySimilarPhotoIds(
  source: PhotoRecord,
  photos: PhotoRecord[],
  maxDist = 16,
  limit = 40
): Promise<number[]> {
  const hashes = await ensurePhashes(photos);
  const srcHash = hashes.get(source.id);
  if (!srcHash) return [source.id];

  const scored: Array<{ id: number; score: number }> = [];
  for (const p of photos) {
    if (p.id === source.id) continue;
    const h = hashes.get(p.id);
    if (!h) continue;
    const dist = hammingDistance(srcHash, h);
    if (dist <= maxDist) {
      // Lower distance = better; break ties by color family & warmth proximity
      const colorBonus = p.color_family === source.color_family ? -1.5 : 0;
      const warmthDiff = Math.abs(p.warmth - source.warmth) * 2;
      scored.push({ id: p.id, score: dist + colorBonus + warmthDiff });
    }
  }
  scored.sort((a, b) => a.score - b.score);
  return [source.id, ...scored.slice(0, limit).map((s) => s.id)];
}
