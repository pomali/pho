import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import type {
  AlbumRecord,
  BatchExportOptions,
  BatchExportResult,
  CreateAlbumInput,
  DatabaseExportResult,
  ExportOptions,
  ExportResult,
  LanServerStatus,
  LibraryList,
  LibrarySummary,
  PhotoAlbumSpreadContext,
  PhotoFilter,
  PhotoRecord,
  ScanProgress,
  SpreadRecord,
  TagRecord,
  UpdateSpreadItemInput,
} from "./types";
import { isRemote, isTauri, listenWebEvent } from "./web/runtime";
import * as webStore from "./web/store";
import {
  checkRemoteAuth,
  connectRemoteEvents,
  remoteInvoke,
  submitRemotePin,
} from "./web/remote";

export { isRemote, isTauri, checkRemoteAuth, submitRemotePin, connectRemoteEvents };

function notifyHostMutation(
  kind: "library" | "photos" | "album" | "spreads" | "library_switched",
  albumId?: number
): void {
  if (!isTauri()) return;
  void invoke("notify_lan_sync", { kind, albumId: albumId ?? null }).catch(
    () => {}
  );
}

async function invokeMut<T>(
  cmd: string,
  args: Record<string, unknown>,
  syncKind: "library" | "photos" | "album" | "spreads" | "library_switched",
  albumId?: number
): Promise<T> {
  if (isRemote()) {
    return remoteInvoke<T>(cmd, args);
  }
  const res = await invoke<T>(cmd, args);
  notifyHostMutation(syncKind, albumId);
  return res;
}

export async function subscribeEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauri()) {
    return listenWebEvent<T>(eventName, handler);
  }
  return listen<T>(eventName, (ev) => handler(ev.payload));
}

export async function pickFolderDialog(): Promise<string | null> {
  if (isRemote()) return null;
  if (!isTauri()) return webStore.pickFolderDialog("read");
  const selected = await open({
    directory: true,
    multiple: false,
    title: "Select Photo Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickExportFolderDialog(): Promise<string | null> {
  if (isRemote()) return null;
  if (!isTauri()) return webStore.pickFolderDialog("export");
  const selected = await open({
    directory: true,
    multiple: false,
    title: "Select Export Destination Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export function getLibrarySummary(): Promise<LibrarySummary> {
  if (isRemote()) return remoteInvoke<LibrarySummary>("get_library_summary");
  if (!isTauri()) return webStore.getLibrarySummary();
  return invoke<LibrarySummary>("get_library_summary");
}

export function queryPhotos(filter: PhotoFilter): Promise<PhotoRecord[]> {
  if (isRemote()) return remoteInvoke<PhotoRecord[]>("query_photos", { filter });
  if (!isTauri()) return webStore.queryPhotos(filter);
  return invoke<PhotoRecord[]>("query_photos", { filter });
}

export async function addAndScanFolder(path: string): Promise<ScanProgress> {
  if (isRemote()) {
    throw new Error("Adding folders is host-only.");
  }
  if (!isTauri()) return webStore.addAndScanFolder(path);
  const res = await invoke<ScanProgress>("add_and_scan_folder", { path });
  notifyHostMutation("library");
  return res;
}

export async function rescanFolder(folderId: number): Promise<ScanProgress> {
  if (isRemote()) {
    throw new Error("Rescanning folders is host-only.");
  }
  if (!isTauri()) return webStore.rescanFolder(folderId);
  const res = await invoke<ScanProgress>("rescan_folder", { folderId });
  notifyHostMutation("library");
  return res;
}

export async function removeFolder(folderId: number): Promise<void> {
  if (isRemote()) {
    throw new Error("Removing folders is host-only.");
  }
  if (!isTauri()) return webStore.removeFolder(folderId);
  await invoke<void>("remove_folder", { folderId });
  notifyHostMutation("library");
}

export function reclusterEvents(gapHours: number): Promise<void> {
  if (!isTauri() && !isRemote()) return webStore.reclusterEvents(gapHours);
  return invokeMut<void>("recluster_library_events", { gapHours }, "library");
}

export function renameEvent(eventId: number, title: string): Promise<void> {
  if (!isTauri() && !isRemote()) return webStore.renameEvent(eventId, title);
  return invokeMut<void>("rename_event", { eventId, title }, "library");
}

export function createTag(name: string, color?: string): Promise<TagRecord> {
  if (!isTauri() && !isRemote()) return webStore.createTag(name, color);
  return invokeMut<TagRecord>("create_tag", { name, color }, "library");
}

export function deleteTag(tagId: number): Promise<void> {
  if (!isTauri() && !isRemote()) return webStore.deleteTag(tagId);
  return invokeMut<void>("delete_tag", { tagId }, "library");
}

export function addTagsToPhotos(
  photoIds: number[],
  tagIds: number[]
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.addTagsToPhotos(photoIds, tagIds);
  }
  return invokeMut<void>(
    "add_tags_to_photos",
    { photoIds, tagIds },
    "photos"
  );
}

export function removeTagFromPhotos(
  photoIds: number[],
  tagId: number
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.removeTagFromPhotos(photoIds, tagId);
  }
  return invokeMut<void>(
    "remove_tag_from_photos",
    { photoIds, tagId },
    "photos"
  );
}

export function createAlbum(input: CreateAlbumInput): Promise<AlbumRecord> {
  if (!isTauri() && !isRemote()) return webStore.createAlbum(input);
  return invokeMut<AlbumRecord>("create_album", { input }, "library");
}

export function updateAlbum(
  albumId: number,
  input: CreateAlbumInput
): Promise<AlbumRecord> {
  if (!isTauri() && !isRemote()) return webStore.updateAlbum(albumId, input);
  return invokeMut<AlbumRecord>(
    "update_album",
    { albumId, input },
    "album",
    albumId
  );
}

export function deleteAlbum(albumId: number): Promise<void> {
  if (!isTauri() && !isRemote()) return webStore.deleteAlbum(albumId);
  return invokeMut<void>("delete_album", { albumId }, "library");
}

export function addPhotosToAlbum(
  albumId: number,
  photoIds: number[],
  sortBy?: string
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.addPhotosToAlbum(albumId, photoIds, sortBy);
  }
  return invokeMut<void>(
    "add_photos_to_album",
    { albumId, photoIds, sortBy },
    "album",
    albumId
  );
}

export function removePhotosFromAlbum(
  albumId: number,
  photoIds: number[]
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.removePhotosFromAlbum(albumId, photoIds);
  }
  return invokeMut<void>(
    "remove_photos_from_album",
    { albumId, photoIds },
    "album",
    albumId
  );
}

export function setPhotosHidden(
  photoIds: number[],
  hidden: boolean
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.setPhotosHidden(photoIds, hidden);
  }
  return invokeMut<void>("set_photos_hidden", { photoIds, hidden }, "photos");
}

export function setPhotoRating(photoId: number, rating: number): Promise<void> {
  if (!isTauri() && !isRemote()) return webStore.setPhotoRating(photoId, rating);
  return invokeMut<void>("set_photo_rating", { photoId, rating }, "photos");
}

// Phase 3: Spread Studio
export function getAlbumSpreads(albumId: number): Promise<SpreadRecord[]> {
  if (isRemote()) {
    return remoteInvoke<SpreadRecord[]>("get_album_spreads", { albumId });
  }
  if (!isTauri()) return webStore.getAlbumSpreads(albumId);
  return invoke<SpreadRecord[]>("get_album_spreads", { albumId });
}

export function createSpread(
  albumId: number,
  title?: string
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) return webStore.createSpread(albumId, title);
  return invokeMut<SpreadRecord[]>(
    "create_spread",
    { albumId, title },
    "spreads",
    albumId
  );
}

export function updateSpread(
  spreadId: number,
  title?: string,
  backgroundColor?: string
): Promise<void> {
  if (!isTauri() && !isRemote()) {
    return webStore.updateSpread(spreadId, title, backgroundColor);
  }
  return invokeMut<void>(
    "update_spread",
    { spreadId, title, backgroundColor },
    "spreads"
  );
}

export function deleteSpread(
  albumId: number,
  spreadId: number
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) return webStore.deleteSpread(albumId, spreadId);
  return invokeMut<SpreadRecord[]>(
    "delete_spread",
    { albumId, spreadId },
    "spreads",
    albumId
  );
}

export function reorderSpreads(
  albumId: number,
  spreadIds: number[]
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.reorderSpreads(albumId, spreadIds);
  }
  return invokeMut<SpreadRecord[]>(
    "reorder_spreads",
    { albumId, spreadIds },
    "spreads",
    albumId
  );
}

export function applyPageTemplate(
  albumId: number,
  spreadId: number,
  side: "left" | "right",
  template: string
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.applyPageTemplate(albumId, spreadId, side, template);
  }
  return invokeMut<SpreadRecord[]>(
    "apply_page_template",
    { albumId, spreadId, side, template },
    "spreads",
    albumId
  );
}

export function placePhotoOnSpread(
  albumId: number,
  spreadId: number,
  photoId: number,
  side: "left" | "right",
  xMm?: number,
  yMm?: number
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.placePhotoOnSpread(
      albumId,
      spreadId,
      photoId,
      side,
      xMm,
      yMm
    );
  }
  return invokeMut<SpreadRecord[]>(
    "place_photo_on_spread",
    { albumId, spreadId, photoId, side, xMm, yMm },
    "spreads",
    albumId
  );
}

export function updateSpreadItem(
  albumId: number,
  itemId: number,
  input: UpdateSpreadItemInput
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.updateSpreadItem(albumId, itemId, input);
  }
  return invokeMut<SpreadRecord[]>(
    "update_spread_item",
    { albumId, itemId, input },
    "spreads",
    albumId
  );
}

export function swapSpreadItems(
  albumId: number,
  itemAId: number,
  itemBId: number
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.swapSpreadItems(albumId, itemAId, itemBId);
  }
  return invokeMut<SpreadRecord[]>(
    "swap_spread_items",
    { albumId, itemAId, itemBId },
    "spreads",
    albumId
  );
}

export function removeSpreadItem(
  albumId: number,
  itemId: number
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.removeSpreadItem(albumId, itemId);
  }
  return invokeMut<SpreadRecord[]>(
    "remove_spread_item",
    { albumId, itemId },
    "spreads",
    albumId
  );
}

export function autoLayoutAlbum(
  albumId: number,
  strategy: "time" | "harmony" | "theme",
  maxPerPage: number,
  layoutMode: "uniform_prints" | "templates" = "uniform_prints"
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.autoLayoutAlbum(albumId, strategy, maxPerPage, layoutMode);
  }
  return invokeMut<SpreadRecord[]>(
    "auto_layout_album",
    { albumId, strategy, maxPerPage, layoutMode },
    "spreads",
    albumId
  );
}

export function rebalanceAlbumSpreads(
  albumId: number,
  maxPerPage: number,
  layoutMode: "uniform_prints" | "templates",
  includeUnplaced: boolean
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.rebalanceAlbumSpreads(
      albumId,
      maxPerPage,
      layoutMode,
      includeUnplaced
    );
  }
  return invokeMut<SpreadRecord[]>(
    "rebalance_album_spreads",
    { albumId, maxPerPage, layoutMode, includeUnplaced },
    "spreads",
    albumId
  );
}

export function moveSpreadItem(
  albumId: number,
  itemId: number,
  targetSpreadId: number,
  targetSide: "left" | "right",
  mode: "keep" | "shift"
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.moveSpreadItem(
      albumId,
      itemId,
      targetSpreadId,
      targetSide,
      mode
    );
  }
  return invokeMut<SpreadRecord[]>(
    "move_spread_item",
    { albumId, itemId, targetSpreadId, targetSide, mode },
    "spreads",
    albumId
  );
}

export function restoreAlbumSpreads(
  albumId: number,
  spreads: SpreadRecord[]
): Promise<SpreadRecord[]> {
  if (!isTauri() && !isRemote()) {
    return webStore.restoreAlbumSpreads(albumId, spreads);
  }
  return invokeMut<SpreadRecord[]>(
    "restore_album_spreads",
    { albumId, spreads },
    "spreads",
    albumId
  );
}

export function getPhotoAlbumContext(
  photoId: number
): Promise<PhotoAlbumSpreadContext[]> {
  if (isRemote()) {
    return remoteInvoke<PhotoAlbumSpreadContext[]>("get_photo_album_context", {
      photoId,
    });
  }
  if (!isTauri()) return webStore.getPhotoAlbumContext(photoId);
  return invoke<PhotoAlbumSpreadContext[]>("get_photo_album_context", {
    photoId,
  });
}

// Phase 4: High-Resolution Print Export (host-only on LAN)
export function exportAlbum(options: ExportOptions): Promise<ExportResult> {
  if (isRemote()) {
    return Promise.reject(
      new Error("Print export writes to disk and is only available on the host.")
    );
  }
  if (!isTauri()) return webStore.exportAlbum(options);
  return invoke<ExportResult>("export_album", { options });
}

export function exportAllAlbums(
  options: BatchExportOptions
): Promise<BatchExportResult> {
  if (isRemote()) {
    return Promise.reject(
      new Error("Print export writes to disk and is only available on the host.")
    );
  }
  if (!isTauri()) return webStore.exportAllAlbums(options);
  return invoke<BatchExportResult>("export_all_albums", { options });
}

export async function exportDatabase(
  activeLibraryId?: string
): Promise<DatabaseExportResult | null> {
  if (isRemote()) {
    throw new Error("Database export is only available on the host.");
  }
  if (!isTauri()) return webStore.exportDatabase();
  const dateStr = new Date().toISOString().slice(0, 10);
  const libId = activeLibraryId || "default";
  const destPath = await save({
    title: "Export Library Database Backup",
    defaultPath: `${libId}-backup-${dateStr}.db`,
    filters: [
      {
        name: "SQLite Database",
        extensions: ["db", "sqlite"],
      },
    ],
  });
  if (!destPath) return null;
  return invoke<DatabaseExportResult>("export_database", { destPath });
}

export async function revealPath(path: string): Promise<void> {
  if (!isTauri()) return;
  return openPath(path);
}

// Web-only folder permission reconnection (no-op in Tauri & Remote)
export async function getDisconnectedFolders(): Promise<
  import("./types").LibraryFolder[]
> {
  if (isTauri() || isRemote()) return [];
  return webStore.getDisconnectedFolders();
}

export async function reconnectAllFolders(): Promise<number> {
  if (isTauri() || isRemote()) return 0;
  return webStore.reconnectAllFolders();
}

// Multi-Library Management (host-only mutations)
export function listLibraries(): Promise<LibraryList> {
  if (isRemote()) return remoteInvoke<LibraryList>("list_libraries");
  if (!isTauri()) return webStore.listLibraries();
  return invoke<LibraryList>("list_libraries");
}

export async function createLibrary(name: string): Promise<LibraryList> {
  if (isRemote()) {
    throw new Error("Creating libraries is host-only.");
  }
  if (!isTauri()) return webStore.createLibrary(name);
  const res = await invoke<LibraryList>("create_library", { name });
  notifyHostMutation("library_switched");
  return res;
}

export async function switchLibrary(id: string): Promise<LibraryList> {
  if (isRemote()) {
    throw new Error("Switching libraries is host-only.");
  }
  if (!isTauri()) return webStore.switchLibrary(id);
  const res = await invoke<LibraryList>("switch_library", { id });
  notifyHostMutation("library_switched");
  return res;
}

// LAN Host Server Controls (Tauri host only)
export function getLanServerStatus(): Promise<LanServerStatus> {
  if (!isTauri()) {
    return Promise.resolve({
      running: false,
      url: null,
      local_url: null,
      port: null,
      pin: null,
      connected_clients: 0,
    });
  }
  return invoke<LanServerStatus>("get_lan_server_status");
}

export function startLanServer(port?: number): Promise<LanServerStatus> {
  if (!isTauri()) {
    return Promise.reject(new Error("LAN hosting is only available in the desktop app."));
  }
  return invoke<LanServerStatus>("start_lan_server", { port: port ?? null });
}

export function stopLanServer(): Promise<LanServerStatus> {
  if (!isTauri()) {
    return Promise.reject(new Error("LAN hosting is only available in the desktop app."));
  }
  return invoke<LanServerStatus>("stop_lan_server");
}
