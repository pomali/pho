import type {
  AlbumRecord,
  BatchExportOptions,
  BatchExportResult,
  CreateAlbumInput,
  DatabaseExportResult,
  EventRecord,
  ExportOptions,
  ExportResult,
  FacetCount,
  LibraryFolder,
  LibraryList,
  LibrarySummary,
  PhotoAlbumSpreadContext,
  PhotoFilter,
  PhotoRecord,
  ScanProgress,
  SpreadRecord,
  TagRecord,
  UpdateSpreadItemInput,
} from "../types";
import { analyzeRgba } from "./analysis";
import { matchesPrintQualityFilter } from "../utils/printQuality";
import { parseJpegExif } from "./exif";
import { runWebExport, runWebExportAllAlbums } from "./export";
import { idbDelete, idbGet, idbHasThumb, idbPut } from "./idb";
import {
  balancedPageCounts,
  chooseBestTemplate,
  computePrintDimsMm,
  fitPhotoInSlot,
  layoutUniformPrintsPage,
  makeSpreadItem,
  pageTemplateSlots,
  reflowPageItems,
  round1,
  sortPhotosForAutoLayout,
} from "./layout";
import {
  cacheWebThumbBlob,
  clearWebPreviewCache,
  registerWebMediaResolvers,
} from "./media";
import { emitWebEvent, hasFileSystemAccess } from "./runtime";

interface WebLibraryData {
  nextId: number;
  folders: LibraryFolder[];
  photos: PhotoRecord[];
  events: EventRecord[];
  tags: TagRecord[];
  albums: AlbumRecord[];
  spreads: SpreadRecord[];
  eventGapHours: number;
}

function emptyLibraryData(): WebLibraryData {
  return {
    nextId: 1,
    folders: [],
    photos: [],
    events: [],
    tags: [],
    albums: [],
    spreads: [],
    eventGapHours: 6,
  };
}

const SUPPORTED_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);

// Session-scoped handles & fallback File maps
let pendingPickedDir: FileSystemDirectoryHandle | null = null;
let pendingPickedFallbackFiles: { name: string; files: File[] } | null = null;
let pendingExportDir: FileSystemDirectoryHandle | null = null;

// In-memory map of `${libraryId}:${folderId}` -> FileSystemDirectoryHandle
const folderHandles = new Map<string, FileSystemDirectoryHandle>();
// In-memory fallback map of `${libraryId}:${folderId}:${relPath}` -> File (for Safari/Firefox)
const fallbackFiles = new Map<string, File>();

let activeLibraryId = "default";
let libraryList: LibraryList = {
  active: "default",
  libraries: [{ id: "default", name: "Default Library" }],
};
let state: WebLibraryData = emptyLibraryData();
let initPromise: Promise<void> | null = null;

function nextId(): number {
  return state.nextId++;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function ensureInit(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const savedMeta = await idbGet<LibraryList>("meta", "libraries");
    if (savedMeta && savedMeta.libraries.length > 0) {
      libraryList = savedMeta;
      activeLibraryId = savedMeta.active || savedMeta.libraries[0].id;
    } else {
      await idbPut("meta", "libraries", libraryList);
    }

    const savedLib = await idbGet<WebLibraryData>("libraries", activeLibraryId);
    state = savedLib ? { ...emptyLibraryData(), ...savedLib } : emptyLibraryData();

    // Rehydrate saved directory handles for this library
    for (const folder of state.folders) {
      const key = `${activeLibraryId}:${folder.id}`;
      const handle = await idbGet<FileSystemDirectoryHandle>("handles", key);
      if (handle) folderHandles.set(key, handle);
    }

    registerWebMediaResolvers(
      (photoId) => resolvePhotoFile(photoId),
      (photoId) => state.photos.find((p) => p.id === photoId)?.thumb_key ?? null
    );
  })().catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

async function persist(): Promise<void> {
  await idbPut("libraries", activeLibraryId, state);
}

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

const IGNORED_FOLDER_TAGS = new Set([
  "dcim",
  "100apple",
  "100fuji",
  "100canon",
  "100ncdsc",
  "jpg",
  "jpeg",
  "raw",
  "photos",
  "images",
  "exports",
  "export",
]);

function extractSubfolderTags(relPath: string): string[] {
  const parts = relPath.split("/").filter(Boolean);
  if (parts.length <= 1) return [];
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const cleaned = parts[i]
      .trim()
      .replace(/^[\d_\-\s]+/, "")
      .trim()
      .toLowerCase()
      .replace(/_/g, " ");
    if (cleaned.length < 2 || cleaned.length > 36) continue;
    if (IGNORED_FOLDER_TAGS.has(cleaned)) continue;
    if (/^[\d\-_\s]+$/.test(cleaned)) continue;
    if (!out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function simpleHash(str: string): string {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (
    (h2 >>> 0).toString(16).padStart(8, "0") +
    (h1 >>> 0).toString(16).padStart(8, "0")
  );
}

async function ensureReadPermission(
  handle: FileSystemDirectoryHandle,
  interactive: boolean
): Promise<boolean> {
  const h = handle as FileSystemDirectoryHandle & {
    queryPermission?: (desc: { mode: string }) => Promise<string>;
    requestPermission?: (desc: { mode: string }) => Promise<string>;
  };
  if (typeof h.queryPermission === "function") {
    const perm = await h.queryPermission({ mode: "read" });
    if (perm === "granted") return true;
    if (interactive && typeof h.requestPermission === "function") {
      const req = await h.requestPermission({ mode: "read" });
      return req === "granted";
    }
    return false;
  }
  return true;
}

async function resolvePhotoFile(photoId: number): Promise<File | null> {
  const photo = state.photos.find((p) => p.id === photoId);
  if (!photo) return null;

  const fallbackKey = `${activeLibraryId}:${photo.folder_id}:${photo.path}`;
  const fallback = fallbackFiles.get(fallbackKey);
  if (fallback) return fallback;

  const handleKey = `${activeLibraryId}:${photo.folder_id}`;
  let dir = folderHandles.get(handleKey);
  if (!dir) {
    dir = await idbGet<FileSystemDirectoryHandle>("handles", handleKey);
    if (dir) folderHandles.set(handleKey, dir);
  }
  if (!dir) return null;

  const ok = await ensureReadPermission(dir, false);
  if (!ok) return null;

  try {
    // photo.path is `${folderName}/${relPath}`
    const slashIdx = photo.path.indexOf("/");
    const rel = slashIdx >= 0 ? photo.path.slice(slashIdx + 1) : photo.path;
    const parts = rel.split("/").filter(Boolean);
    let cur: FileSystemDirectoryHandle = dir;
    for (let i = 0; i < parts.length - 1; i++) {
      cur = await cur.getDirectoryHandle(parts[i]);
    }
    const fh = await cur.getFileHandle(parts[parts.length - 1]);
    return await fh.getFile();
  } catch {
    return null;
  }
}

async function pickFallbackFolderViaInput(): Promise<{
  name: string;
  files: File[];
} | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");
    input.style.display = "none";

    let settled = false;
    const finish = (val: { name: string; files: File[] } | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(val);
    };

    input.onchange = () => {
      const list = Array.from(input.files ?? []);
      if (list.length === 0) {
        finish(null);
        return;
      }
      const firstRel =
        (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath ||
        list[0].name;
      const rootName = firstRel.split("/")[0] || "Selected Folder";
      finish({ name: rootName, files: list });
    };

    input.oncancel = () => finish(null);
    document.body.appendChild(input);
    input.click();
  });
}

export async function pickFolderDialog(mode: "read" | "export" = "read"): Promise<string | null> {
  await ensureInit();
  if (hasFileSystemAccess()) {
    try {
      const picker = (
        window as unknown as {
          showDirectoryPicker: (opts?: {
            mode?: "read" | "readwrite";
          }) => Promise<FileSystemDirectoryHandle>;
        }
      ).showDirectoryPicker;
      const handle = await picker({
        mode: mode === "export" ? "readwrite" : "read",
      });
      if (mode === "export") {
        pendingExportDir = handle;
      } else {
        pendingPickedDir = handle;
        pendingPickedFallbackFiles = null;
      }
      return handle.name;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return null;
      }
      throw err;
    }
  }

  if (mode === "export") {
    pendingExportDir = null;
    return "Browser Downloads";
  }

  const fallback = await pickFallbackFolderViaInput();
  if (!fallback) return null;
  pendingPickedDir = null;
  pendingPickedFallbackFiles = fallback;
  return fallback.name;
}

async function collectFilesFromHandle(
  dir: FileSystemDirectoryHandle,
  prefix: string,
  out: Array<{ relPath: string; file: File }>
): Promise<void> {
  const iter = (
    dir as FileSystemDirectoryHandle & {
      entries: () => AsyncIterableIterator<
        [string, FileSystemFileHandle | FileSystemDirectoryHandle]
      >;
    }
  ).entries();

  for await (const [name, entry] of iter) {
    if (name.startsWith(".") || name.startsWith("._")) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === "directory") {
      await collectFilesFromHandle(
        entry as FileSystemDirectoryHandle,
        rel,
        out
      );
    } else if (entry.kind === "file") {
      const ext = getExt(name);
      if (SUPPORTED_EXTS.has(ext)) {
        try {
          const file = await (entry as FileSystemFileHandle).getFile();
          out.push({ relPath: rel, file });
        } catch {
          // skip unreadable file
        }
      }
    }
  }
}

function createWorkCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el;
}

async function canvasToJpegBlob(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  quality: number
): Promise<Blob> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type: "image/jpeg", quality });
  }
  return new Promise<Blob>((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
      "image/jpeg",
      quality
    );
  });
}

async function indexSingleFile(
  folderId: number,
  folderName: string,
  relPath: string,
  file: File,
  existingByPath: Map<string, PhotoRecord>
): Promise<{ status: "indexed" | "skipped" | "error"; record?: PhotoRecord }> {
  const fullPath = `${folderName}/${relPath}`;
  const mtimeSec = Math.floor(file.lastModified / 1000);
  const existing = existingByPath.get(fullPath);

  if (
    existing &&
    existing.file_size === file.size &&
    existing.mtime_sec === mtimeSec &&
    (await idbHasThumb(existing.thumb_key))
  ) {
    return { status: "skipped", record: existing };
  }

  try {
    const ext = getExt(file.name);
    const exif =
      ext === "jpg" || ext === "jpeg"
        ? await parseJpegExif(file)
        : {
            taken_at: null,
            camera_make: null,
            camera_model: null,
            lens_model: null,
            iso: null,
            focal_length: null,
            f_number: null,
            exposure_time: null,
          };

    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });

    const origW = bitmap.width;
    const origH = bitmap.height;
    const ar = origW / Math.max(1, origH);
    const orientation =
      Math.abs(ar - 1) < 0.08
        ? "square"
        : ar > 1
          ? "landscape"
          : "portrait";

    // 1. Render 560px JPEG thumbnail
    const thumbScale = Math.min(1, 560 / Math.max(origW, origH));
    const tw = Math.max(1, Math.round(origW * thumbScale));
    const th = Math.max(1, Math.round(origH * thumbScale));
    const thumbCanvas = createWorkCanvas(tw, th);
    const tCtx = thumbCanvas.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D;
    tCtx.drawImage(bitmap, 0, 0, tw, th);
    const thumbBlob = await canvasToJpegBlob(thumbCanvas, 0.82);

    // 2. Render 160px analysis grid
    const anScale = Math.min(1, 160 / Math.max(origW, origH));
    const aw = Math.max(4, Math.round(origW * anScale));
    const ah = Math.max(4, Math.round(origH * anScale));
    const anCanvas = createWorkCanvas(aw, ah);
    const aCtx = anCanvas.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D;
    aCtx.drawImage(bitmap, 0, 0, aw, ah);
    const imgData = aCtx.getImageData(0, 0, aw, ah);
    bitmap.close();

    const analysis = analyzeRgba(imgData.data, aw, ah);
    const thumbKey = simpleHash(
      `${activeLibraryId}:${folderId}:${fullPath}:${file.size}:${mtimeSec}`
    );

    await idbPut("thumbs", thumbKey, thumbBlob);
    cacheWebThumbBlob(thumbKey, thumbBlob);

    const takenAt = exif.taken_at ?? mtimeSec;
    const autoTagIds = [...(existing?.tag_ids ?? [])];
    const folderTagNames = extractSubfolderTags(relPath);
    for (const tagName of folderTagNames) {
      let tag = state.tags.find(
        (t) => t.name.toLowerCase() === tagName.toLowerCase()
      );
      if (!tag) {
        tag = { id: nextId(), name: tagName, color: "#6b7280", photo_count: 0 };
        state.tags.push(tag);
      }
      if (!autoTagIds.includes(tag.id)) autoTagIds.push(tag.id);
    }

    const record: PhotoRecord = {
      id: existing ? existing.id : nextId(),
      folder_id: folderId,
      path: fullPath,
      file_name: file.name,
      file_ext: ext,
      file_size: file.size,
      mtime_sec: mtimeSec,
      thumb_key: thumbKey,
      width: origW,
      height: origH,
      orientation,
      aspect_ratio: ar,
      taken_at: takenAt,
      taken_at_source: exif.taken_at ? "exif" : "mtime",
      camera_make: exif.camera_make,
      camera_model: exif.camera_model,
      lens_model: exif.lens_model,
      iso: exif.iso,
      focal_length: exif.focal_length,
      f_number: exif.f_number,
      exposure_time: exif.exposure_time,
      dominant_hex: analysis.dominant_hex,
      palette: analysis.palette,
      dominant_hue: analysis.dominant_hue,
      color_family: analysis.color_family,
      warmth: analysis.warmth,
      brightness: analysis.brightness,
      saturation: analysis.saturation,
      sharpness: analysis.sharpness,
      busyness: analysis.busyness,
      focal_x: analysis.focal_x,
      focal_y: analysis.focal_y,
      phash: analysis.phash,
      event_id: existing?.event_id ?? null,
      is_hidden: existing?.is_hidden ?? false,
      rating: existing?.rating ?? 0,
      album_ids: existing?.album_ids ?? [],
      tag_ids: autoTagIds,
    };

    return { status: "indexed", record };
  } catch {
    return { status: "error" };
  }
}

function runEventClustering(gapHours: number): void {
  state.eventGapHours = gapHours;
  const customTitles = new Map<string, string>();
  for (const ev of state.events) {
    if (ev.custom_title) {
      customTitles.set(`${ev.start_ts}:${ev.end_ts}`, ev.title);
    }
  }

  const sorted = [...state.photos].sort(
    (a, b) => a.taken_at - b.taken_at || a.id - b.id
  );
  const gapSec = Math.max(1, gapHours) * 3600;

  const newEvents: EventRecord[] = [];
  let cluster: PhotoRecord[] = [];

  const flushCluster = () => {
    if (cluster.length === 0) return;
    const startTs = cluster[0].taken_at;
    const endTs = cluster[cluster.length - 1].taken_at;
    const custom = customTitles.get(`${startTs}:${endTs}`);
    const d1 = new Date(startTs * 1000);
    const d2 = new Date(endTs * 1000);
    const fmt = (d: Date) =>
      d.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    const defaultTitle =
      d1.toDateString() === d2.toDateString()
        ? fmt(d1)
        : `${fmt(d1)} – ${fmt(d2)}`;

    const ev: EventRecord = {
      id: nextId(),
      title: custom ?? defaultTitle,
      custom_title: Boolean(custom),
      start_ts: startTs,
      end_ts: endTs,
      photo_count: cluster.length,
    };
    for (const p of cluster) {
      p.event_id = ev.id;
    }
    newEvents.push(ev);
    cluster = [];
  };

  for (const p of sorted) {
    if (
      cluster.length > 0 &&
      p.taken_at - cluster[cluster.length - 1].taken_at > gapSec
    ) {
      flushCluster();
    }
    cluster.push(p);
  }
  flushCluster();

  state.events = newEvents.sort((a, b) => b.start_ts - a.start_ts);
}

async function scanFolderInternal(
  folder: LibraryFolder,
  handle: FileSystemDirectoryHandle | null,
  fallbackList: File[] | null
): Promise<ScanProgress> {
  const emit = (p: ScanProgress) => emitWebEvent("scan-progress", p);

  emit({
    folder_id: folder.id,
    phase: "discovering",
    scanned: 0,
    total: 0,
    skipped: 0,
    indexed: 0,
    errors: 0,
  });

  const discovered: Array<{ relPath: string; file: File }> = [];
  if (handle) {
    const ok = await ensureReadPermission(handle, true);
    if (!ok) {
      throw new Error("Folder read permission was denied.");
    }
    await collectFilesFromHandle(handle, "", discovered);
  } else if (fallbackList) {
    for (const file of fallbackList) {
      const ext = getExt(file.name);
      if (!SUPPORTED_EXTS.has(ext)) continue;
      if (file.name.startsWith(".") || file.name.startsWith("._")) continue;
      const rawRel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      const slash = rawRel.indexOf("/");
      const rel = slash >= 0 ? rawRel.slice(slash + 1) : rawRel;
      discovered.push({ relPath: rel, file });
      fallbackFiles.set(
        `${activeLibraryId}:${folder.id}:${folder.path}/${rel}`,
        file
      );
    }
  } else {
    throw new Error(
      "Folder handle unavailable. Click '+ Add Folder' to reconnect it."
    );
  }

  const existingByPath = new Map<string, PhotoRecord>();
  for (const p of state.photos) {
    if (p.folder_id === folder.id) {
      existingByPath.set(p.path, p);
    }
  }

  const total = discovered.length;
  let scanned = 0;
  let indexed = 0;
  let skipped = 0;
  let errors = 0;

  const updatedPhotos = new Map<string, PhotoRecord>();
  const CONCURRENCY = 4;

  for (let i = 0; i < discovered.length; i += CONCURRENCY) {
    const batch = discovered.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map((item) =>
        indexSingleFile(
          folder.id,
          folder.path,
          item.relPath,
          item.file,
          existingByPath
        )
      )
    );
    for (const r of results) {
      scanned++;
      if (r.status === "indexed" && r.record) {
        indexed++;
        updatedPhotos.set(r.record.path, r.record);
      } else if (r.status === "skipped" && r.record) {
        skipped++;
        updatedPhotos.set(r.record.path, r.record);
      } else {
        errors++;
      }
    }
    emit({
      folder_id: folder.id,
      phase: "indexing",
      scanned,
      total,
      skipped,
      indexed,
      errors,
    });
  }

  // Merge updated photos for this folder (removing deleted files)
  const otherPhotos = state.photos.filter((p) => p.folder_id !== folder.id);
  const folderPhotos = Array.from(updatedPhotos.values());
  state.photos = [...otherPhotos, ...folderPhotos];
  folder.photo_count = folderPhotos.length;
  folder.last_scanned_at = nowSec();

  emit({
    folder_id: folder.id,
    phase: "clustering",
    scanned,
    total,
    skipped,
    indexed,
    errors,
  });

  runEventClustering(state.eventGapHours);
  await persist();

  const doneProgress: ScanProgress = {
    folder_id: folder.id,
    phase: "done",
    scanned,
    total,
    skipped,
    indexed,
    errors,
  };
  emit(doneProgress);
  return doneProgress;
}

export async function addAndScanFolder(path: string): Promise<ScanProgress> {
  await ensureInit();
  const handle = pendingPickedDir;
  const fallback = pendingPickedFallbackFiles;
  pendingPickedDir = null;
  pendingPickedFallbackFiles = null;

  const folderName = handle?.name || fallback?.name || path;
  let folder = state.folders.find((f) => f.path === folderName);
  if (!folder) {
    folder = {
      id: nextId(),
      path: folderName,
      added_at: nowSec(),
      last_scanned_at: null,
      photo_count: 0,
    };
    state.folders.push(folder);
  }

  if (handle) {
    const key = `${activeLibraryId}:${folder.id}`;
    folderHandles.set(key, handle);
    await idbPut("handles", key, handle);
  }

  return scanFolderInternal(folder, handle, fallback?.files ?? null);
}

export async function rescanFolder(folderId: number): Promise<ScanProgress> {
  await ensureInit();
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) throw new Error("Folder not found");

  const key = `${activeLibraryId}:${folder.id}`;
  let handle = folderHandles.get(key) ?? null;
  if (!handle) {
    handle = (await idbGet<FileSystemDirectoryHandle>("handles", key)) ?? null;
    if (handle) folderHandles.set(key, handle);
  }

  if (!handle) {
    // Re-pick if browser doesn't persist handles (Safari/Firefox)
    const picked = await pickFolderDialog("read");
    if (!picked) {
      throw new Error("Folder selection cancelled");
    }
    const newHandle = pendingPickedDir;
    const newFallback = pendingPickedFallbackFiles;
    pendingPickedDir = null;
    pendingPickedFallbackFiles = null;
    if (newHandle) {
      folderHandles.set(key, newHandle);
      await idbPut("handles", key, newHandle);
    }
    return scanFolderInternal(folder, newHandle, newFallback?.files ?? null);
  }

  return scanFolderInternal(folder, handle, null);
}

export async function removeFolder(folderId: number): Promise<void> {
  await ensureInit();
  const removedIds = new Set(
    state.photos.filter((p) => p.folder_id === folderId).map((p) => p.id)
  );
  state.folders = state.folders.filter((f) => f.id !== folderId);
  state.photos = state.photos.filter((p) => p.folder_id !== folderId);

  for (const sp of state.spreads) {
    sp.items = sp.items.filter((it) => !removedIds.has(it.photo_id));
  }
  const key = `${activeLibraryId}:${folderId}`;
  folderHandles.delete(key);
  await idbDelete("handles", key);

  runEventClustering(state.eventGapHours);
  await persist();
}

export async function getLibrarySummary(): Promise<LibrarySummary> {
  await ensureInit();
  const visible = state.photos.filter((p) => !p.is_hidden);
  const hiddenCount = state.photos.length - visible.length;
  const unassignedCount = visible.filter((p) => p.album_ids.length === 0).length;

  const orientMap = new Map<string, number>();
  const colorMap = new Map<string, number>();
  for (const p of visible) {
    orientMap.set(p.orientation, (orientMap.get(p.orientation) ?? 0) + 1);
    colorMap.set(p.color_family, (colorMap.get(p.color_family) ?? 0) + 1);
  }

  const orientations: FacetCount[] = Array.from(orientMap.entries()).map(
    ([key, count]) => ({ key, count })
  );
  const color_families: FacetCount[] = Array.from(colorMap.entries()).map(
    ([key, count]) => ({ key, count })
  );

  // Recalculate live counts
  const folders = state.folders.map((f) => ({
    ...f,
    photo_count: state.photos.filter((p) => p.folder_id === f.id).length,
  }));

  const visibleIds = new Set(visible.map((p) => p.id));
  const albums = [...state.albums]
    .sort((a, b) => a.created_at - b.created_at || a.id - b.id)
    .map((a) => {
      const placedSet = new Set<number>();
      for (const sp of state.spreads) {
        if (sp.album_id !== a.id) continue;
        for (const it of sp.items) {
          if (visibleIds.has(it.photo_id)) placedSet.add(it.photo_id);
        }
      }
      return {
        ...a,
        target_photo_count: a.target_photo_count ?? 0,
        photo_count: visible.filter((p) => p.album_ids.includes(a.id)).length,
        placed_count: placedSet.size,
      };
    });

  const tags = state.tags.map((t) => ({
    ...t,
    photo_count: visible.filter((p) => p.tag_ids.includes(t.id)).length,
  }));

  const events = state.events.map((e) => ({
    ...e,
    photo_count: visible.filter((p) => p.event_id === e.id).length,
  }));

  return {
    total_photos: visible.length,
    hidden_photos: hiddenCount,
    unassigned_photos: unassignedCount,
    orientations,
    color_families,
    folders,
    albums,
    events,
    tags,
  };
}

export async function queryPhotos(filter: PhotoFilter): Promise<PhotoRecord[]> {
  await ensureInit();
  let list = state.photos.filter((p) => {
    if (!filter.include_hidden && p.is_hidden) return false;
    if (filter.folder_id !== undefined && p.folder_id !== filter.folder_id) {
      return false;
    }
    if (
      filter.album_id !== undefined &&
      !p.album_ids.includes(filter.album_id)
    ) {
      return false;
    }
    if (
      filter.exclude_album_id !== undefined &&
      p.album_ids.includes(filter.exclude_album_id)
    ) {
      return false;
    }
    if (filter.unassigned_only && p.album_ids.length > 0) return false;
    if (filter.event_id !== undefined && p.event_id !== filter.event_id) {
      return false;
    }
    if (filter.tag_ids && filter.tag_ids.length > 0) {
      for (const tid of filter.tag_ids) {
        if (!p.tag_ids.includes(tid)) return false;
      }
    }
    if (filter.orientation && p.orientation !== filter.orientation) {
      return false;
    }
    if (filter.color_family && p.color_family !== filter.color_family) {
      return false;
    }
    if (
      filter.print_quality &&
      !matchesPrintQualityFilter(p.width, p.height, filter.print_quality)
    ) {
      return false;
    }
    if (filter.warmth_min !== undefined && p.warmth < filter.warmth_min) {
      return false;
    }
    if (filter.warmth_max !== undefined && p.warmth > filter.warmth_max) {
      return false;
    }
    if (
      filter.sharpness_min !== undefined &&
      p.sharpness < filter.sharpness_min
    ) {
      return false;
    }
    if (
      filter.busyness_min !== undefined &&
      p.busyness < filter.busyness_min
    ) {
      return false;
    }
    if (
      filter.busyness_max !== undefined &&
      p.busyness > filter.busyness_max
    ) {
      return false;
    }
    if (filter.focal_zone) {
      if (filter.focal_zone === "left" && p.focal_x >= 0.38) return false;
      if (filter.focal_zone === "right" && p.focal_x <= 0.62) return false;
      if (filter.focal_zone === "top" && p.focal_y >= 0.38) return false;
      if (filter.focal_zone === "bottom" && p.focal_y <= 0.62) return false;
      if (
        filter.focal_zone === "center" &&
        (p.focal_x < 0.33 || p.focal_x > 0.67 || p.focal_y < 0.33 || p.focal_y > 0.67)
      ) {
        return false;
      }
    }
    if (filter.date_from !== undefined && p.taken_at < filter.date_from) {
      return false;
    }
    if (filter.date_to !== undefined && p.taken_at > filter.date_to) {
      return false;
    }
    if (filter.search && filter.search.trim()) {
      const q = filter.search.trim().toLowerCase();
      const hay = `${p.file_name} ${p.camera_model ?? ""} ${p.lens_model ?? ""} ${p.path}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sortBy = filter.sort_by || "date_desc";
  list = [...list];
  switch (sortBy) {
    case "date_asc":
      list.sort((a, b) => a.taken_at - b.taken_at || a.id - b.id);
      break;
    case "sharpness_desc":
      list.sort((a, b) => b.sharpness - a.sharpness || b.taken_at - a.taken_at);
      break;
    case "resolution_desc":
      list.sort((a, b) => b.width * b.height - a.width * a.height || b.taken_at - a.taken_at);
      break;
    case "resolution_asc":
      list.sort((a, b) => a.width * a.height - b.width * b.height || b.taken_at - a.taken_at);
      break;
    case "warmth_desc":
      list.sort((a, b) => b.warmth - a.warmth || b.taken_at - a.taken_at);
      break;
    case "warmth_asc":
      list.sort((a, b) => a.warmth - b.warmth || b.taken_at - a.taken_at);
      break;
    case "busyness_asc":
      list.sort((a, b) => a.busyness - b.busyness || b.taken_at - a.taken_at);
      break;
    case "busyness_desc":
      list.sort((a, b) => b.busyness - a.busyness || b.taken_at - a.taken_at);
      break;
    case "color_hue":
      list.sort((a, b) => {
        const ha = a.dominant_hue < 0 ? 400 : a.dominant_hue;
        const hb = b.dominant_hue < 0 ? 400 : b.dominant_hue;
        return ha - hb || b.saturation - a.saturation;
      });
      break;
    case "name_asc":
      list.sort((a, b) => a.file_name.localeCompare(b.file_name));
      break;
    default:
      list.sort((a, b) => b.taken_at - a.taken_at || b.id - a.id);
      break;
  }

  return list.map((p) => ({
    ...p,
    album_ids: [...p.album_ids],
    tag_ids: [...p.tag_ids],
    palette: [...p.palette],
  }));
}

export async function reclusterEvents(gapHours: number): Promise<void> {
  await ensureInit();
  runEventClustering(gapHours);
  await persist();
}

export async function renameEvent(
  eventId: number,
  title: string
): Promise<void> {
  await ensureInit();
  const ev = state.events.find((e) => e.id === eventId);
  if (ev) {
    ev.title = title.trim() || ev.title;
    ev.custom_title = true;
    await persist();
  }
}

export async function createTag(
  name: string,
  color = "#7c8596"
): Promise<TagRecord> {
  await ensureInit();
  const trimmed = name.trim();
  const existing = state.tags.find(
    (t) => t.name.toLowerCase() === trimmed.toLowerCase()
  );
  if (existing) return existing;
  const tag: TagRecord = {
    id: nextId(),
    name: trimmed,
    color,
    photo_count: 0,
  };
  state.tags.push(tag);
  await persist();
  return tag;
}

export async function deleteTag(tagId: number): Promise<void> {
  await ensureInit();
  state.tags = state.tags.filter((t) => t.id !== tagId);
  for (const p of state.photos) {
    p.tag_ids = p.tag_ids.filter((id) => id !== tagId);
  }
  await persist();
}

export async function addTagsToPhotos(
  photoIds: number[],
  tagIds: number[]
): Promise<void> {
  await ensureInit();
  const pset = new Set(photoIds);
  for (const p of state.photos) {
    if (!pset.has(p.id)) continue;
    for (const tid of tagIds) {
      if (!p.tag_ids.includes(tid)) p.tag_ids.push(tid);
    }
  }
  await persist();
}

export async function removeTagFromPhotos(
  photoIds: number[],
  tagId: number
): Promise<void> {
  await ensureInit();
  const pset = new Set(photoIds);
  for (const p of state.photos) {
    if (!pset.has(p.id)) continue;
    p.tag_ids = p.tag_ids.filter((id) => id !== tagId);
  }
  await persist();
}

export async function createAlbum(
  input: CreateAlbumInput
): Promise<AlbumRecord> {
  await ensureInit();
  const ts = nowSec();
  const album: AlbumRecord = {
    id: nextId(),
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    accent_color: input.accent_color || "#e59352",
    page_width_mm: input.page_width_mm ?? 210,
    page_height_mm: input.page_height_mm ?? 297,
    margin_mm: input.margin_mm ?? 15,
    gutter_mm: input.gutter_mm ?? 10,
    default_sizing_mode: input.default_sizing_mode ?? "exact",
    default_print_short_mm: input.default_print_short_mm ?? 100,
    default_print_long_mm: input.default_print_long_mm ?? 150,
    target_photo_count: Math.max(0, Math.round(input.target_photo_count ?? 0)),
    created_at: ts,
    updated_at: ts,
    photo_count: 0,
    placed_count: 0,
  };
  state.albums.push(album);
  await persist();
  return album;
}

export async function updateAlbum(
  albumId: number,
  input: CreateAlbumInput
): Promise<AlbumRecord> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) throw new Error("Album not found");
  album.name = input.name.trim() || album.name;
  album.description = input.description ?? album.description;
  album.accent_color = input.accent_color ?? album.accent_color;
  album.page_width_mm = input.page_width_mm ?? album.page_width_mm;
  album.page_height_mm = input.page_height_mm ?? album.page_height_mm;
  album.margin_mm = input.margin_mm ?? album.margin_mm;
  album.gutter_mm = input.gutter_mm ?? album.gutter_mm;
  album.default_sizing_mode =
    input.default_sizing_mode ?? album.default_sizing_mode;
  album.default_print_short_mm =
    input.default_print_short_mm ?? album.default_print_short_mm;
  album.default_print_long_mm =
    input.default_print_long_mm ?? album.default_print_long_mm;
  if (input.target_photo_count !== undefined) {
    album.target_photo_count = Math.max(0, Math.round(input.target_photo_count));
  }
  album.updated_at = nowSec();
  await persist();
  return { ...album };
}

export async function deleteAlbum(albumId: number): Promise<void> {
  await ensureInit();
  state.albums = state.albums.filter((a) => a.id !== albumId);
  state.spreads = state.spreads.filter((s) => s.album_id !== albumId);
  for (const p of state.photos) {
    p.album_ids = p.album_ids.filter((id) => id !== albumId);
  }
  await persist();
}

function getAlbumSpreadsSync(albumId: number): SpreadRecord[] {
  return state.spreads
    .filter((s) => s.album_id === albumId)
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

function normalizeSpreadPositions(albumId: number): void {
  const list = getAlbumSpreadsSync(albumId);
  list.forEach((sp, i) => {
    sp.position = i;
  });
}

function autoInsertPhotosIntoAlbum(
  album: AlbumRecord,
  photoIds: number[],
  sortBy?: string
): void {
  const albumSpreads = getAlbumSpreadsSync(album.id);
  const alreadyPlaced = new Set<number>();
  for (const sp of albumSpreads) {
    for (const it of sp.items) alreadyPlaced.add(it.photo_id);
  }

  const toPlace = photoIds
    .filter((id) => !alreadyPlaced.has(id))
    .map((id) => state.photos.find((p) => p.id === id))
    .filter((p): p is PhotoRecord => Boolean(p));

  if (toPlace.length === 0) return;

  const desc = sortBy === "date_desc";
  toPlace.sort((a, b) =>
    desc ? b.taken_at - a.taken_at : a.taken_at - b.taken_at
  );

  for (const photo of toPlace) {
    const spreadsNow = getAlbumSpreadsSync(album.id);
    // Find best spread/side with < 2 photos in chronological order
    let placed = false;
    for (const sp of spreadsNow) {
      for (const side of ["left", "right"] as const) {
        const sideItems = sp.items.filter((it) => it.side === side);
        if (sideItems.length < 2) {
          const sidePhotos = [
            ...sideItems
              .map((it) => state.photos.find((p) => p.id === it.photo_id))
              .filter((p): p is PhotoRecord => Boolean(p)),
            photo,
          ];
          const tmpl = chooseBestTemplate(sidePhotos);
          const slots = pageTemplateSlots(album, side, tmpl);
          const rect = fitPhotoInSlot(
            slots[sideItems.length % slots.length],
            album.default_sizing_mode,
            album.default_print_short_mm,
            photo.aspect_ratio
          );
          sp.items.push(
            makeSpreadItem(
              nextId(),
              sp.id,
              photo,
              side,
              rect,
              album,
              sideItems.length
            )
          );
          reflowPageItems(album, sp, side, tmpl);
          placed = true;
          break;
        }
      }
      if (placed) break;
    }

    if (!placed) {
      const sp: SpreadRecord = {
        id: nextId(),
        album_id: album.id,
        position: spreadsNow.length,
        title: `Spread ${spreadsNow.length + 1}`,
        left_template: "single",
        right_template: "single",
        background_color: "#f6f4ef",
        items: [],
      };
      const slots = pageTemplateSlots(album, "left", "single");
      const rect = fitPhotoInSlot(
        slots[0],
        album.default_sizing_mode,
        album.default_print_short_mm,
        photo.aspect_ratio
      );
      sp.items.push(makeSpreadItem(nextId(), sp.id, photo, "left", rect, album, 0));
      state.spreads.push(sp);
    }
  }
  normalizeSpreadPositions(album.id);
}

export async function addPhotosToAlbum(
  albumId: number,
  photoIds: number[],
  sortBy?: string
): Promise<void> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) return;
  const pset = new Set(photoIds);
  for (const p of state.photos) {
    if (pset.has(p.id) && !p.album_ids.includes(albumId)) {
      p.album_ids.push(albumId);
    }
  }
  autoInsertPhotosIntoAlbum(album, photoIds, sortBy);
  await persist();
}

export async function removePhotosFromAlbum(
  albumId: number,
  photoIds: number[]
): Promise<void> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  const pset = new Set(photoIds);
  for (const p of state.photos) {
    if (pset.has(p.id)) {
      p.album_ids = p.album_ids.filter((id) => id !== albumId);
    }
  }

  for (const sp of state.spreads) {
    if (sp.album_id !== albumId) continue;
    const before = sp.items.length;
    sp.items = sp.items.filter((it) => !pset.has(it.photo_id));
    if (album && sp.items.length !== before) {
      for (const side of ["left", "right"] as const) {
        const sidePhotos = sp.items
          .filter((it) => it.side === side)
          .map((it) => state.photos.find((p) => p.id === it.photo_id))
          .filter((p): p is PhotoRecord => Boolean(p));
        if (sidePhotos.length > 0) {
          reflowPageItems(album, sp, side, chooseBestTemplate(sidePhotos));
        }
      }
    }
  }
  state.spreads = state.spreads.filter(
    (sp) => sp.album_id !== albumId || sp.items.length > 0
  );
  normalizeSpreadPositions(albumId);
  await persist();
}

export async function setPhotosHidden(
  photoIds: number[],
  hidden: boolean
): Promise<void> {
  await ensureInit();
  const pset = new Set(photoIds);
  for (const p of state.photos) {
    if (pset.has(p.id)) p.is_hidden = hidden;
  }
  await persist();
}

export async function setPhotoRating(
  photoId: number,
  rating: number
): Promise<void> {
  await ensureInit();
  const p = state.photos.find((x) => x.id === photoId);
  if (p) {
    p.rating = Math.max(0, Math.min(5, rating));
    await persist();
  }
}

export async function getAlbumSpreads(albumId: number): Promise<SpreadRecord[]> {
  await ensureInit();
  return getAlbumSpreadsSync(albumId).map((s) => ({
    ...s,
    items: s.items.map((it) => ({ ...it })),
  }));
}

export async function createSpread(
  albumId: number,
  title?: string
): Promise<SpreadRecord[]> {
  await ensureInit();
  const current = getAlbumSpreadsSync(albumId);
  state.spreads.push({
    id: nextId(),
    album_id: albumId,
    position: current.length,
    title: title?.trim() || `Spread ${current.length + 1}`,
    left_template: "single",
    right_template: "single",
    background_color: "#f6f4ef",
    items: [],
  });
  await persist();
  return getAlbumSpreads(albumId);
}

export async function updateSpread(
  spreadId: number,
  title?: string,
  backgroundColor?: string
): Promise<void> {
  await ensureInit();
  const sp = state.spreads.find((s) => s.id === spreadId);
  if (!sp) return;
  if (title !== undefined) sp.title = title;
  if (backgroundColor !== undefined) sp.background_color = backgroundColor;
  await persist();
}

export async function deleteSpread(
  albumId: number,
  spreadId: number
): Promise<SpreadRecord[]> {
  await ensureInit();
  state.spreads = state.spreads.filter((s) => s.id !== spreadId);
  normalizeSpreadPositions(albumId);
  await persist();
  return getAlbumSpreads(albumId);
}

export async function reorderSpreads(
  albumId: number,
  spreadIds: number[]
): Promise<SpreadRecord[]> {
  await ensureInit();
  const order = new Map(spreadIds.map((id, idx) => [id, idx]));
  for (const sp of state.spreads) {
    if (sp.album_id === albumId && order.has(sp.id)) {
      sp.position = order.get(sp.id)!;
    }
  }
  normalizeSpreadPositions(albumId);
  await persist();
  return getAlbumSpreads(albumId);
}

export async function applyPageTemplate(
  albumId: number,
  spreadId: number,
  side: "left" | "right",
  template: string
): Promise<SpreadRecord[]> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  const sp = state.spreads.find((s) => s.id === spreadId);
  if (album && sp) {
    reflowPageItems(album, sp, side, template);
    await persist();
  }
  return getAlbumSpreads(albumId);
}

export async function placePhotoOnSpread(
  albumId: number,
  spreadId: number,
  photoId: number,
  side: "left" | "right",
  xMm?: number,
  yMm?: number
): Promise<SpreadRecord[]> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  const sp = state.spreads.find((s) => s.id === spreadId);
  const photo = state.photos.find((p) => p.id === photoId);
  if (!album || !sp || !photo) return getAlbumSpreads(albumId);

  // Enforce single placement per photo per album (move rather than duplicate)
  for (const other of state.spreads) {
    if (other.album_id === albumId) {
      other.items = other.items.filter((it) => it.photo_id !== photoId);
    }
  }

  const sideItems = sp.items.filter((it) => it.side === side);
  const tmpl = side === "left" ? sp.left_template : sp.right_template;
  const slots = pageTemplateSlots(album, side, tmpl);
  const slot = slots[sideItems.length % Math.max(1, slots.length)];
  const rect = fitPhotoInSlot(
    slot,
    album.default_sizing_mode,
    album.default_print_short_mm,
    photo.aspect_ratio
  );

  if (xMm !== undefined && yMm !== undefined) {
    rect.x = round1(Math.max(0, xMm - rect.w / 2));
    rect.y = round1(Math.max(0, yMm - rect.h / 2));
  }

  sp.items.push(
    makeSpreadItem(nextId(), sp.id, photo, side, rect, album, sideItems.length)
  );
  await persist();
  return getAlbumSpreads(albumId);
}

export async function updateSpreadItem(
  albumId: number,
  itemId: number,
  input: UpdateSpreadItemInput
): Promise<SpreadRecord[]> {
  await ensureInit();
  for (const sp of state.spreads) {
    if (sp.album_id !== albumId) continue;
    const it = sp.items.find((x) => x.id === itemId);
    if (!it) continue;

    if (input.side !== undefined) it.side = input.side;
    if (input.x_mm !== undefined) it.x_mm = round1(input.x_mm);
    if (input.y_mm !== undefined) it.y_mm = round1(input.y_mm);
    if (input.sizing_mode !== undefined) it.sizing_mode = input.sizing_mode;
    if (input.short_edge_mm !== undefined) {
      it.short_edge_mm = round1(input.short_edge_mm);
    }

    if (
      input.sizing_mode === "fit_short_edge" ||
      (input.short_edge_mm !== undefined && it.sizing_mode === "fit_short_edge")
    ) {
      const [w, h] = computePrintDimsMm(
        "fit_short_edge",
        it.short_edge_mm,
        it.aspect_ratio,
        0,
        0
      );
      it.width_mm = w;
      it.height_mm = h;
    } else {
      if (input.width_mm !== undefined) it.width_mm = round1(input.width_mm);
      if (input.height_mm !== undefined) it.height_mm = round1(input.height_mm);
    }

    if (input.crop_x !== undefined) it.crop_x = input.crop_x;
    if (input.crop_y !== undefined) it.crop_y = input.crop_y;
    if (input.crop_zoom !== undefined) it.crop_zoom = input.crop_zoom;
    if (input.caption !== undefined) it.caption = input.caption;
    if (input.z_index !== undefined) it.z_index = input.z_index;
    break;
  }
  await persist();
  return getAlbumSpreads(albumId);
}

export async function swapSpreadItems(
  albumId: number,
  itemAId: number,
  itemBId: number
): Promise<SpreadRecord[]> {
  await ensureInit();
  const albumSpreads = getAlbumSpreadsSync(albumId);
  let itemA = null;
  let itemB = null;
  for (const sp of albumSpreads) {
    for (const it of sp.items) {
      if (it.id === itemAId) itemA = it;
      if (it.id === itemBId) itemB = it;
    }
  }
  if (itemA && itemB) {
    const tmp = {
      photo_id: itemA.photo_id,
      thumb_key: itemA.thumb_key,
      file_name: itemA.file_name,
      photo_width: itemA.photo_width,
      photo_height: itemA.photo_height,
      aspect_ratio: itemA.aspect_ratio,
      dominant_hex: itemA.dominant_hex,
      focal_x: itemA.focal_x,
      focal_y: itemA.focal_y,
      crop_x: itemA.crop_x,
      crop_y: itemA.crop_y,
    };
    itemA.photo_id = itemB.photo_id;
    itemA.thumb_key = itemB.thumb_key;
    itemA.file_name = itemB.file_name;
    itemA.photo_width = itemB.photo_width;
    itemA.photo_height = itemB.photo_height;
    itemA.aspect_ratio = itemB.aspect_ratio;
    itemA.dominant_hex = itemB.dominant_hex;
    itemA.focal_x = itemB.focal_x;
    itemA.focal_y = itemB.focal_y;
    itemA.crop_x = itemB.crop_x;
    itemA.crop_y = itemB.crop_y;

    itemB.photo_id = tmp.photo_id;
    itemB.thumb_key = tmp.thumb_key;
    itemB.file_name = tmp.file_name;
    itemB.photo_width = tmp.photo_width;
    itemB.photo_height = tmp.photo_height;
    itemB.aspect_ratio = tmp.aspect_ratio;
    itemB.dominant_hex = tmp.dominant_hex;
    itemB.focal_x = tmp.focal_x;
    itemB.focal_y = tmp.focal_y;
    itemB.crop_x = tmp.crop_x;
    itemB.crop_y = tmp.crop_y;

    await persist();
  }
  return getAlbumSpreads(albumId);
}

export async function removeSpreadItem(
  albumId: number,
  itemId: number
): Promise<SpreadRecord[]> {
  await ensureInit();
  for (const sp of state.spreads) {
    if (sp.album_id === albumId) {
      sp.items = sp.items.filter((it) => it.id !== itemId);
    }
  }
  await persist();
  return getAlbumSpreads(albumId);
}

export async function autoLayoutAlbum(
  albumId: number,
  strategy: "time" | "harmony" | "theme",
  maxPerPage: number,
  layoutMode: "uniform_prints" | "templates" = "uniform_prints"
): Promise<SpreadRecord[]> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) return [];

  const albumPhotos = state.photos.filter(
    (p) => !p.is_hidden && p.album_ids.includes(albumId)
  );
  const sorted = sortPhotosForAutoLayout(albumPhotos, strategy);
  const perPage = Math.max(1, Math.min(4, maxPerPage || 2));
  const useUniform = layoutMode === "uniform_prints";

  // Replace existing spreads for this album
  state.spreads = state.spreads.filter((s) => s.album_id !== albumId);

  let idx = 0;
  let pos = 0;
  while (idx < sorted.length) {
    const leftPhotos = sorted.slice(idx, idx + perPage);
    idx += leftPhotos.length;
    const rightPhotos = sorted.slice(idx, idx + perPage);
    idx += rightPhotos.length;

    const leftTmpl = useUniform ? "uniform_prints" : chooseBestTemplate(leftPhotos);
    const rightTmpl = useUniform ? "uniform_prints" : chooseBestTemplate(rightPhotos);
    const sp: SpreadRecord = {
      id: nextId(),
      album_id: albumId,
      position: pos++,
      title: `Spread ${pos}`,
      left_template: leftTmpl,
      right_template: rightTmpl,
      background_color: "#f6f4ef",
      items: [],
    };

    const leftRects = useUniform
      ? layoutUniformPrintsPage(
          album,
          "left",
          leftPhotos.map((p) => p.aspect_ratio)
        )
      : (() => {
          const slots = pageTemplateSlots(album, "left", leftTmpl);
          return leftPhotos.map((p, i) =>
            fitPhotoInSlot(
              slots[i % slots.length],
              album.default_sizing_mode,
              album.default_print_short_mm,
              p.aspect_ratio
            )
          );
        })();
    leftPhotos.forEach((p, i) => {
      sp.items.push(makeSpreadItem(nextId(), sp.id, p, "left", leftRects[i], album, i));
    });

    const rightRects = useUniform
      ? layoutUniformPrintsPage(
          album,
          "right",
          rightPhotos.map((p) => p.aspect_ratio)
        )
      : (() => {
          const slots = pageTemplateSlots(album, "right", rightTmpl);
          return rightPhotos.map((p, i) =>
            fitPhotoInSlot(
              slots[i % slots.length],
              album.default_sizing_mode,
              album.default_print_short_mm,
              p.aspect_ratio
            )
          );
        })();
    rightPhotos.forEach((p, i) => {
      sp.items.push(makeSpreadItem(nextId(), sp.id, p, "right", rightRects[i], album, i));
    });

    state.spreads.push(sp);
  }

  await persist();
  return getAlbumSpreads(albumId);
}

export async function rebalanceAlbumSpreads(
  albumId: number,
  maxPerPage: number,
  layoutMode: "uniform_prints" | "templates",
  includeUnplaced: boolean
): Promise<SpreadRecord[]> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) return [];

  const existing = getAlbumSpreadsSync(albumId);
  const useUniform = layoutMode === "uniform_prints";

  type OrderedEntry = {
    photo: PhotoRecord;
    crop_x: number;
    crop_y: number;
    crop_zoom: number;
    caption: string;
  };
  const ordered: OrderedEntry[] = [];
  const seen = new Set<number>();

  for (const sp of existing) {
    for (const side of ["left", "right"] as const) {
      const sideItems = sp.items
        .filter((it) => it.side === side)
        .sort((a, b) => a.z_index - b.z_index || a.id - b.id);
      for (const it of sideItems) {
        if (seen.has(it.photo_id)) continue;
        const photo = state.photos.find((p) => p.id === it.photo_id && !p.is_hidden);
        if (!photo) continue;
        seen.add(photo.id);
        ordered.push({
          photo,
          crop_x: it.crop_x,
          crop_y: it.crop_y,
          crop_zoom: it.crop_zoom,
          caption: it.caption,
        });
      }
    }
    for (const it of sp.items) {
      if (it.side === "left" || it.side === "right" || seen.has(it.photo_id)) continue;
      const photo = state.photos.find((p) => p.id === it.photo_id && !p.is_hidden);
      if (!photo) continue;
      seen.add(photo.id);
      ordered.push({
        photo,
        crop_x: it.crop_x,
        crop_y: it.crop_y,
        crop_zoom: it.crop_zoom,
        caption: it.caption,
      });
    }
  }

  if (includeUnplaced) {
    const unplaced = state.photos
      .filter((p) => !p.is_hidden && p.album_ids.includes(albumId) && !seen.has(p.id))
      .sort((a, b) => a.taken_at - b.taken_at || a.id - b.id);
    for (const photo of unplaced) {
      seen.add(photo.id);
      ordered.push({
        photo,
        crop_x: photo.focal_x,
        crop_y: photo.focal_y,
        crop_zoom: 1.0,
        caption: "",
      });
    }
  }

  if (ordered.length === 0) return getAlbumSpreads(albumId);

  const counts = balancedPageCounts(ordered.length, maxPerPage);
  const pages: OrderedEntry[][] = [];
  let cursor = 0;
  for (const cnt of counts) {
    pages.push(ordered.slice(cursor, cursor + cnt));
    cursor += cnt;
  }

  state.spreads = state.spreads.filter((s) => s.album_id !== albumId);
  const numSpreads = Math.ceil(pages.length / 2);

  for (let spIdx = 0; spIdx < numSpreads; spIdx++) {
    const leftEntries = pages[spIdx * 2] ?? [];
    const rightEntries = pages[spIdx * 2 + 1] ?? [];
    const leftTmpl = useUniform
      ? "uniform_prints"
      : chooseBestTemplate(leftEntries.map((e) => e.photo));
    const rightTmpl = useUniform
      ? "uniform_prints"
      : chooseBestTemplate(rightEntries.map((e) => e.photo));
    const prev = existing[spIdx];
    const sp: SpreadRecord = {
      id: nextId(),
      album_id: albumId,
      position: spIdx,
      title: prev?.title ?? "",
      left_template: leftTmpl,
      right_template: rightTmpl,
      background_color: prev?.background_color ?? "#f6f4ef",
      items: [],
    };

    for (const [side, entries, tpl] of [
      ["left", leftEntries, leftTmpl] as const,
      ["right", rightEntries, rightTmpl] as const,
    ]) {
      if (entries.length === 0) continue;
      const rects = useUniform
        ? layoutUniformPrintsPage(
            album,
            side,
            entries.map((e) => e.photo.aspect_ratio)
          )
        : (() => {
            const slots = pageTemplateSlots(album, side, tpl);
            return entries.map((e, i) =>
              fitPhotoInSlot(
                slots[i % slots.length],
                album.default_sizing_mode,
                album.default_print_short_mm,
                e.photo.aspect_ratio
              )
            );
          })();
      entries.forEach((e, i) => {
        const item = makeSpreadItem(nextId(), sp.id, e.photo, side, rects[i], album, i);
        item.crop_x = e.crop_x;
        item.crop_y = e.crop_y;
        item.crop_zoom = album.default_sizing_mode === "fit_short_edge" ? 1.0 : e.crop_zoom;
        item.caption = e.caption;
        sp.items.push(item);
      });
    }

    state.spreads.push(sp);
  }

  await persist();
  return getAlbumSpreads(albumId);
}

export async function moveSpreadItem(
  albumId: number,
  itemId: number,
  targetSpreadId: number,
  targetSide: "left" | "right",
  mode: "keep" | "shift"
): Promise<SpreadRecord[]> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === albumId);
  if (!album) return [];
  const spreads = getAlbumSpreadsSync(albumId);
  const srcSpread = spreads.find((s) => s.items.some((i) => i.id === itemId));
  const tgtSpread = spreads.find((s) => s.id === targetSpreadId);
  if (!srcSpread || !tgtSpread) return getAlbumSpreads(albumId);
  const srcItem = srcSpread.items.find((i) => i.id === itemId);
  if (!srcItem) return getAlbumSpreads(albumId);
  if (srcSpread.id === tgtSpread.id && srcItem.side === targetSide) {
    return getAlbumSpreads(albumId);
  }

  const reflowSideAuto = (sp: SpreadRecord, side: "left" | "right") => {
    const curTpl = side === "right" ? sp.right_template : sp.left_template;
    const sideItems = sp.items.filter((it) => it.side === side);
    if (sideItems.length === 0) return;
    if (curTpl === "uniform_prints") {
      reflowPageItems(album, sp, side, "uniform_prints");
    } else {
      const photos = sideItems
        .map((it) => state.photos.find((p) => p.id === it.photo_id))
        .filter((p): p is PhotoRecord => Boolean(p));
      reflowPageItems(album, sp, side, chooseBestTemplate(photos));
    }
  };

  if (mode !== "shift") {
    const srcSide = (srcItem.side === "right" ? "right" : "left") as "left" | "right";
    srcSpread.items = srcSpread.items.filter((i) => i.id !== itemId);
    const tgtCount = tgtSpread.items.filter((i) => i.side === targetSide).length;
    srcItem.spread_id = tgtSpread.id;
    srcItem.side = targetSide;
    srcItem.z_index = tgtCount;
    tgtSpread.items.push(srcItem);
    reflowSideAuto(srcSpread, srcSide);
    reflowSideAuto(tgtSpread, targetSide);
  } else {
    type PageSlot = {
      spread: SpreadRecord;
      side: "left" | "right";
      items: typeof srcSpread.items;
    };
    const pages: PageSlot[] = [];
    for (const sp of spreads) {
      for (const side of ["left", "right"] as const) {
        const items = sp.items
          .filter((it) => it.side === side)
          .sort((a, b) => a.z_index - b.z_index || a.id - b.id);
        pages.push({ spread: sp, side, items });
      }
    }
    const srcPageIdx = pages.findIndex(
      (p) => p.spread.id === srcSpread.id && p.side === srcItem.side
    );
    const tgtPageIdx = pages.findIndex(
      (p) => p.spread.id === tgtSpread.id && p.side === targetSide
    );
    if (srcPageIdx < 0 || tgtPageIdx < 0) return getAlbumSpreads(albumId);

    const counts = pages.map((p) => p.items.length);
    const flat: typeof srcSpread.items = [];
    const pageStarts: number[] = [];
    for (const p of pages) {
      pageStarts.push(flat.length);
      flat.push(...p.items);
    }

    const flatSrcPos = flat.findIndex((i) => i.id === itemId);
    if (flatSrcPos >= 0) {
      const [moved] = flat.splice(flatSrcPos, 1);
      if (counts[tgtPageIdx] === 0) {
        counts[srcPageIdx] = Math.max(0, counts[srcPageIdx] - 1);
        counts[tgtPageIdx] = 1;
        const insertAt = counts.slice(0, tgtPageIdx).reduce((a, b) => a + b, 0);
        flat.splice(Math.min(insertAt, flat.length), 0, moved);
      } else if (tgtPageIdx < srcPageIdx) {
        flat.splice(Math.min(pageStarts[tgtPageIdx], flat.length), 0, moved);
      } else {
        const tgtEnd = pageStarts[tgtPageIdx] + counts[tgtPageIdx] - 1;
        flat.splice(Math.min(Math.max(0, tgtEnd), flat.length), 0, moved);
      }
    }

    // Clear left/right items on all spreads (preserve any "full" items)
    for (const sp of spreads) {
      sp.items = sp.items.filter((it) => it.side !== "left" && it.side !== "right");
    }

    let cursor = 0;
    pages.forEach((page, pIdx) => {
      const cnt = counts[pIdx];
      const slice = flat.slice(cursor, cursor + cnt);
      cursor += cnt;
      const oldIds = page.items.map((i) => i.id).join(",");
      const newIds = slice.map((i) => i.id).join(",");
      slice.forEach((it, z) => {
        it.spread_id = page.spread.id;
        it.side = page.side;
        it.z_index = z;
        page.spread.items.push(it);
      });
      if (oldIds !== newIds && slice.length > 0) {
        reflowSideAuto(page.spread, page.side);
      }
    });
  }

  await persist();
  return getAlbumSpreads(albumId);
}

export async function restoreAlbumSpreads(
  albumId: number,
  spreads: SpreadRecord[]
): Promise<SpreadRecord[]> {
  await ensureInit();
  state.spreads = state.spreads.filter((s) => s.album_id !== albumId);
  spreads.forEach((sp, pos) => {
    state.spreads.push({
      ...sp,
      album_id: albumId,
      position: pos,
      items: sp.items.map((it) => ({ ...it })),
    });
  });
  await persist();
  return getAlbumSpreads(albumId);
}

export async function getPhotoAlbumContext(
  photoId: number
): Promise<PhotoAlbumSpreadContext[]> {
  await ensureInit();
  const out: PhotoAlbumSpreadContext[] = [];
  const orderedAlbums = [...state.albums].sort(
    (a, b) => a.created_at - b.created_at || a.id - b.id
  );
  for (const album of orderedAlbums) {
    const spreads = getAlbumSpreadsSync(album.id);
    const idx = spreads.findIndex((sp) =>
      sp.items.some((it) => it.photo_id === photoId)
    );
    if (idx >= 0) {
      out.push({
        album_id: album.id,
        album_name: album.name,
        accent_color: album.accent_color,
        page_width_mm: album.page_width_mm,
        page_height_mm: album.page_height_mm,
        current_spread: spreads[idx],
        prev_spread: idx > 0 ? spreads[idx - 1] : null,
        next_spread: idx + 1 < spreads.length ? spreads[idx + 1] : null,
      });
    }
  }
  return out;
}

export async function exportAlbum(
  options: ExportOptions
): Promise<ExportResult> {
  await ensureInit();
  const album = state.albums.find((a) => a.id === options.album_id);
  if (!album) throw new Error("Album not found");
  const spreads = getAlbumSpreadsSync(album.id);

  // Ensure read permissions on all source folders before export starts
  for (const folder of state.folders) {
    const handle = folderHandles.get(`${activeLibraryId}:${folder.id}`);
    if (handle) {
      await ensureReadPermission(handle, true);
    }
  }

  const targetDir = pendingExportDir;
  return runWebExport(
    album,
    spreads,
    (pid) => resolvePhotoFile(pid),
    options,
    targetDir
  );
}

export async function exportAllAlbums(
  options: BatchExportOptions
): Promise<BatchExportResult> {
  await ensureInit();
  if (state.albums.length === 0) {
    throw new Error("No albums in library to export.");
  }

  for (const folder of state.folders) {
    const handle = folderHandles.get(`${activeLibraryId}:${folder.id}`);
    if (handle) {
      await ensureReadPermission(handle, true);
    }
  }

  const orderedAlbums = [...state.albums].sort(
    (a, b) => a.created_at - b.created_at || a.id - b.id
  );
  const entries = orderedAlbums.map((album) => ({
    album,
    spreads: getAlbumSpreadsSync(album.id),
  }));

  const targetDir = pendingExportDir;
  return runWebExportAllAlbums(
    entries,
    (pid) => resolvePhotoFile(pid),
    options,
    targetDir
  );
}

export async function exportDatabase(): Promise<DatabaseExportResult> {
  await ensureInit();
  const payload = JSON.stringify(
    {
      version: 1,
      library_id: activeLibraryId,
      exported_at: new Date().toISOString(),
      data: state,
    },
    null,
    2
  );
  const dateStr = new Date().toISOString().slice(0, 10);
  const filename = `${activeLibraryId}-backup-${dateStr}.json`;
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  return {
    path: filename,
    size_bytes: blob.size,
    library_id: activeLibraryId,
  };
}

export async function getDisconnectedFolders(): Promise<LibraryFolder[]> {
  await ensureInit();
  if (!hasFileSystemAccess()) return [];
  const disconnected: LibraryFolder[] = [];
  for (const folder of state.folders) {
    const key = `${activeLibraryId}:${folder.id}`;
    let handle = folderHandles.get(key);
    if (!handle) {
      handle = await idbGet<FileSystemDirectoryHandle>("handles", key);
      if (handle) folderHandles.set(key, handle);
    }
    if (!handle) {
      disconnected.push(folder);
      continue;
    }
    const ok = await ensureReadPermission(handle, false);
    if (!ok) {
      disconnected.push(folder);
    }
  }
  return disconnected;
}

export async function reconnectAllFolders(): Promise<number> {
  await ensureInit();
  if (!hasFileSystemAccess()) return 0;
  let reconnected = 0;
  for (const folder of state.folders) {
    const key = `${activeLibraryId}:${folder.id}`;
    let handle = folderHandles.get(key);
    if (!handle) {
      handle = await idbGet<FileSystemDirectoryHandle>("handles", key);
      if (handle) folderHandles.set(key, handle);
    }
    if (handle) {
      const alreadyOk = await ensureReadPermission(handle, false);
      if (!alreadyOk) {
        const granted = await ensureReadPermission(handle, true);
        if (granted) reconnected++;
      }
    }
  }
  if (reconnected > 0) {
    clearWebPreviewCache();
  }
  return reconnected;
}

export async function listLibraries(): Promise<LibraryList> {
  await ensureInit();
  return {
    active: activeLibraryId,
    libraries: [...libraryList.libraries],
  };
}

export async function createLibrary(name: string): Promise<LibraryList> {
  await ensureInit();
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Library name cannot be empty");
  const baseSlug =
    trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "library";
  let id = baseSlug;
  let suffix = 2;
  while (libraryList.libraries.some((l) => l.id === id)) {
    id = `${baseSlug}-${suffix++}`;
  }

  libraryList.libraries.push({ id, name: trimmed });
  libraryList.active = id;
  activeLibraryId = id;
  state = emptyLibraryData();
  clearWebPreviewCache();

  await idbPut("meta", "libraries", libraryList);
  await persist();
  return listLibraries();
}

export async function switchLibrary(id: string): Promise<LibraryList> {
  await ensureInit();
  if (!libraryList.libraries.some((l) => l.id === id)) {
    throw new Error("Library not found");
  }
  libraryList.active = id;
  activeLibraryId = id;
  clearWebPreviewCache();

  const savedLib = await idbGet<WebLibraryData>("libraries", activeLibraryId);
  state = savedLib ? { ...emptyLibraryData(), ...savedLib } : emptyLibraryData();

  for (const folder of state.folders) {
    const key = `${activeLibraryId}:${folder.id}`;
    const handle = await idbGet<FileSystemDirectoryHandle>("handles", key);
    if (handle) folderHandles.set(key, handle);
  }

  await idbPut("meta", "libraries", libraryList);
  return listLibraries();
}
