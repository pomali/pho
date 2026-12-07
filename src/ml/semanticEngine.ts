import { createSignal } from "solid-js";
import { thumbUrl, type PhotoRecord } from "../types";
import { idbGet } from "../web/idb";
import { isTauri } from "../web/runtime";
import { loadAllEmbeddings, saveEmbedding } from "./embeddingStore";

export type AiStatus = "off" | "loading" | "indexing" | "ready" | "error";

export const STARTER_AI_TAGS = [
  "beach",
  "mountains",
  "forest",
  "city",
  "architecture",
  "food",
  "portrait",
  "pets",
  "sunset",
  "night",
  "water",
  "flowers",
  "snow",
  "interior",
] as const;

const [aiStatus, setAiStatus] = createSignal<AiStatus>("off");
const [aiBackend, setAiBackend] = createSignal<"webgpu" | "wasm" | null>(null);
const [aiDownloadPct, setAiDownloadPct] = createSignal(0);
const [aiIndexedCount, setAiIndexedCount] = createSignal(0);
const [aiTotalCount, setAiTotalCount] = createSignal(0);
const [aiError, setAiError] = createSignal<string | null>(null);
const [embeddingVersion, setEmbeddingVersion] = createSignal(0);

export {
  aiBackend,
  aiDownloadPct,
  aiError,
  aiIndexedCount,
  aiStatus,
  aiTotalCount,
  embeddingVersion,
};

let worker: Worker | null = null;
let reqId = 1;
const pending = new Map<
  number,
  { resolve: (val: unknown) => void; reject: (err: Error) => void }
>();
const embeddings = new Map<string, Float32Array>();
let embeddingsLoaded = false;
let indexingActive = false;

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./clip.worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (ev: MessageEvent) => {
    const msg = ev.data;
    if (msg.type === "download-progress") {
      setAiDownloadPct(msg.percent ?? 0);
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.type === "error") {
      p.reject(new Error(msg.message || "CLIP worker error"));
    } else {
      p.resolve(msg);
    }
  };
  worker.onerror = (err) => {
    setAiStatus("error");
    setAiError(err.message || "CLIP worker crashed");
  };
  return worker;
}

function callWorker<T>(payload: Record<string, unknown>): Promise<T> {
  const w = ensureWorker();
  const id = reqId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: (v) => resolve(v as T),
      reject,
    });
    w.postMessage({ ...payload, id });
  });
}

async function ensureEmbeddingsLoaded(): Promise<void> {
  if (embeddingsLoaded) return;
  embeddingsLoaded = true;
  const saved = await loadAllEmbeddings();
  for (const [k, v] of saved.entries()) {
    embeddings.set(k, v);
  }
  setAiIndexedCount(embeddings.size);
  setEmbeddingVersion((v) => v + 1);
}

async function fetchThumbBlob(photo: PhotoRecord): Promise<Blob | null> {
  if (!isTauri()) {
    const blob = await idbGet<Blob>("thumbs", photo.thumb_key);
    if (blob) return blob;
  }
  const url = thumbUrl(photo.thumb_key);
  try {
    const res = await fetch(url);
    if (res.ok) return await res.blob();
  } catch {
    // WKWebView may reject fetch() on custom URI schemes; fall back to Image -> Canvas
  }
  return await new Promise<Blob | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 256;
      c.height = img.naturalHeight || 256;
      const ctx = c.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0);
      c.toBlob((b) => resolve(b), "image/jpeg", 0.85);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export async function initClipEngine(): Promise<void> {
  await ensureEmbeddingsLoaded();
  if (aiStatus() === "ready" || aiStatus() === "indexing") return;
  setAiStatus("loading");
  setAiError(null);
  setAiDownloadPct(0);
  try {
    const res = await callWorker<{ backend: "webgpu" | "wasm" }>({
      type: "init",
    });
    setAiBackend(res.backend);
    setAiStatus("ready");
  } catch (err) {
    setAiStatus("error");
    setAiError(err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export async function indexPhotosWithClip(photos: PhotoRecord[]): Promise<void> {
  await initClipEngine();
  if (indexingActive) return;

  const missing = photos.filter((p) => !embeddings.has(p.thumb_key));
  setAiTotalCount(photos.length);
  setAiIndexedCount(photos.length - missing.length);
  if (missing.length === 0) {
    setAiStatus("ready");
    return;
  }

  indexingActive = true;
  setAiStatus("indexing");

  try {
    for (const photo of missing) {
      const blob = await fetchThumbBlob(photo);
      if (!blob) continue;
      const res = await callWorker<{ thumbKey: string; vector: Float32Array }>({
        type: "embed-image",
        thumbKey: photo.thumb_key,
        blob,
      });
      embeddings.set(photo.thumb_key, res.vector);
      await saveEmbedding(photo.thumb_key, res.vector);
      setAiIndexedCount((c) => c + 1);
    }
    setEmbeddingVersion((v) => v + 1);
    setAiStatus("ready");
  } catch (err) {
    setAiStatus("error");
    setAiError(err instanceof Error ? err.message : String(err));
  } finally {
    indexingActive = false;
  }
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += a[i] * b[i];
  return s;
}

export function hasEmbedding(thumbKey: string): boolean {
  return embeddings.has(thumbKey);
}

export interface ClipClusterResult {
  groups: Array<{
    key: string;
    indices: number[];
    centroid: Float32Array;
  }>;
  unembeddedIndices: number[];
  singleIndices: number[];
}

/**
 * Fast centroid-based semantic clustering over cached 512-dim CLIP embeddings.
 * Runs in <15ms for thousands of photos.
 */
export function clusterPhotosByClip(
  photos: PhotoRecord[],
  minSim = 0.78
): ClipClusterResult {
  const clusters: Array<{
    key: string;
    indices: number[];
    sum: Float32Array;
    centroid: Float32Array;
  }> = [];
  const unembeddedIndices: number[] = [];

  for (let i = 0; i < photos.length; i++) {
    const emb = embeddings.get(photos[i].thumb_key);
    if (!emb) {
      unembeddedIndices.push(i);
      continue;
    }

    let bestIdx = -1;
    let bestSim = minSim;
    for (let c = 0; c < clusters.length; c++) {
      const sim = dot(emb, clusters[c].centroid);
      if (sim >= bestSim) {
        bestSim = sim;
        bestIdx = c;
      }
    }

    if (bestIdx >= 0) {
      const cl = clusters[bestIdx];
      cl.indices.push(i);
      // Update running centroid (re-normalized)
      let norm = 0;
      for (let d = 0; d < emb.length; d++) {
        cl.sum[d] += emb[d];
        norm += cl.sum[d] * cl.sum[d];
      }
      norm = Math.sqrt(norm) || 1;
      for (let d = 0; d < emb.length; d++) {
        cl.centroid[d] = cl.sum[d] / norm;
      }
    } else {
      clusters.push({
        key: `clip-${photos[i].id}`,
        indices: [i],
        sum: new Float32Array(emb),
        centroid: new Float32Array(emb),
      });
    }
  }

  const groups: ClipClusterResult["groups"] = [];
  const singleIndices: number[] = [];
  for (const cl of clusters) {
    if (cl.indices.length >= 2) {
      groups.push({
        key: cl.key,
        indices: cl.indices,
        centroid: cl.centroid,
      });
    } else {
      singleIndices.push(cl.indices[0]);
    }
  }
  groups.sort((a, b) => b.indices.length - a.indices.length);

  return { groups, unembeddedIndices, singleIndices };
}

export async function semanticSearchPhotos(
  query: string,
  photos: PhotoRecord[],
  minScore = 0.21
): Promise<Array<{ photoId: number; score: number }>> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  await initClipEngine();

  const res = await callWorker<{ vectors: Float32Array[] }>({
    type: "embed-texts",
    texts: [`a photo of ${trimmed}`, trimmed],
  });
  // Average both prompt forms for cleaner CLIP recall
  const v1 = res.vectors[0];
  const v2 = res.vectors[1];
  const qVec = new Float32Array(v1.length);
  let norm = 0;
  for (let i = 0; i < v1.length; i++) {
    const val = (v1[i] + v2[i]) * 0.5;
    qVec[i] = val;
    norm += val * val;
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < qVec.length; i++) qVec[i] /= norm;

  const scored: Array<{ photoId: number; score: number }> = [];
  for (const p of photos) {
    const emb = embeddings.get(p.thumb_key);
    if (!emb) continue;
    const score = dot(qVec, emb);
    if (score >= minScore) {
      scored.push({ photoId: p.id, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

export function findSimilarPhotoIds(
  source: PhotoRecord,
  photos: PhotoRecord[],
  limit = 40,
  minScore = 0.68
): number[] {
  const srcEmb = embeddings.get(source.thumb_key);
  if (!srcEmb) return [];
  const scored: Array<{ id: number; score: number }> = [];
  for (const p of photos) {
    if (p.id === source.id) continue;
    const emb = embeddings.get(p.thumb_key);
    if (!emb) continue;
    const score = dot(srcEmb, emb);
    if (score >= minScore) {
      scored.push({ id: p.id, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return [source.id, ...scored.slice(0, limit).map((s) => s.id)];
}

export async function zeroShotTagPhotos(
  photos: PhotoRecord[],
  tagNames: string[],
  threshold = 0.255
): Promise<Map<string, number[]>> {
  await initClipEngine();
  const cleanTags = tagNames.map((t) => t.trim()).filter(Boolean);
  if (cleanTags.length === 0) return new Map();

  const prompts = cleanTags.map((t) => `a photo of ${t}`);
  const res = await callWorker<{ vectors: Float32Array[] }>({
    type: "embed-texts",
    texts: prompts,
  });

  const assignments = new Map<string, number[]>();
  for (const p of photos) {
    const emb = embeddings.get(p.thumb_key);
    if (!emb) continue;
    // Assign top matching tag(s) above threshold (max 2 per photo to stay clean)
    const scores = cleanTags
      .map((name, idx) => ({ name, score: dot(emb, res.vectors[idx]) }))
      .filter((s) => s.score >= threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    for (const hit of scores) {
      let list = assignments.get(hit.name);
      if (!list) {
        list = [];
        assignments.set(hit.name, list);
      }
      list.push(p.id);
    }
  }
  return assignments;
}
