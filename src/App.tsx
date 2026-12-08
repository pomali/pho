import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import {
  BookOpen,
  Columns3,
  Command,
  Copy,
  Download,
  FolderSync,
  Images,
  Keyboard,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Wand2,
  X,
} from "lucide-solid";
import * as api from "./api";
import {
  formatBytes,
  type AlbumRecord,
  type CreateAlbumInput,
  type LanServerStatus,
  type LibraryFolder,
  type LibraryList,
  type LibrarySummary,
  type PhotoFilter,
  type PhotoRecord,
  type ScanProgress,
  type SyncEvent,
} from "./types";
import { Sidebar } from "./components/Sidebar";
import { FilterBar } from "./components/FilterBar";
import { VirtualGallery } from "./components/VirtualGallery";
import { ClusteredGallery } from "./components/ClusteredGallery";
import { BatchActionBar } from "./components/BatchActionBar";
import { NewAlbumModal } from "./components/NewAlbumModal";
import { LightboxModal } from "./components/LightboxModal";
import { SpreadStudio } from "./components/SpreadStudio";
import { StoryboardView } from "./components/StoryboardView";
import { ExportModal } from "./components/ExportModal";
import {
  CommandPalette,
  type PaletteCommand,
} from "./components/CommandPalette";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { TagPickerModal } from "./components/TagPickerModal";
import { BurstCompareModal } from "./components/BurstCompareModal";
import { SmartSelectModal } from "./components/SmartSelectModal";
import { LanShareModal, RemotePinGate } from "./components/LanShareModal";
import {
  STARTER_AI_TAGS,
  findSimilarPhotoIds,
  hasEmbedding,
  indexPhotosWithClip,
  semanticSearchPhotos,
  zeroShotTagPhotos,
} from "./ml/semanticEngine";
import { findVisuallySimilarPhotoIds } from "./utils/phash";

export default function App() {
  const [libraries, setLibraries] = createSignal<LibraryList | undefined>(
    undefined
  );
  const [summary, setSummary] = createSignal<LibrarySummary | undefined>(
    undefined
  );
  const [photos, setPhotos] = createSignal<PhotoRecord[]>([]);
  const [filter, setFilter] = createSignal<PhotoFilter>({
    sort_by: "date_desc",
  });
  const [thumbSize, setThumbSize] = createSignal(210);
  const [selectedIds, setSelectedIds] = createSignal<Set<number>>(new Set());
  const [lastClickedIdx, setLastClickedIdx] = createSignal<number | null>(null);
  const [scanProgress, setScanProgress] = createSignal<ScanProgress | null>(
    null
  );
  const [newAlbumOpen, setNewAlbumOpen] = createSignal(false);
  const [editingAlbum, setEditingAlbum] = createSignal<AlbumRecord | null>(null);
  const [newLibraryOpen, setNewLibraryOpen] = createSignal(false);
  const [newLibraryName, setNewLibraryName] = createSignal("");
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [shortcutsOpen, setShortcutsOpen] = createSignal(false);
  const [tagPickerOpen, setTagPickerOpen] = createSignal(false);
  const [burstOpen, setBurstOpen] = createSignal(false);
  const [smartSelectOpen, setSmartSelectOpen] = createSignal(false);
  const [smartSelectPool, setSmartSelectPool] = createSignal<PhotoRecord[]>([]);
  const [sidebarOpen, setSidebarOpen] = createSignal(true);
  const [disconnectedFolders, setDisconnectedFolders] = createSignal<
    LibraryFolder[]
  >([]);
  const [aiSearchActive, setAiSearchActive] = createSignal(false);
  const [aiQuery, setAiQuery] = createSignal("");
  const [aiMatchedIds, setAiMatchedIds] = createSignal<number[] | null>(null);
  const [similarLabel, setSimilarLabel] = createSignal<string | null>(null);
  const [lightboxId, setLightboxId] = createSignal<number | null>(null);
  const [workspaceMode, setWorkspaceMode] = createSignal<
    "library" | "studio" | "storyboard"
  >("library");
  const [libraryViewMode, setLibraryViewMode] = createSignal<
    "grid" | "clusters"
  >("grid");
  const [exportOpen, setExportOpen] = createSignal(false);
  const [exportScope, setExportScope] = createSignal<"single" | "all">("single");
  const openExportModal = (scope: "single" | "all") => {
    setExportScope(scope);
    setExportOpen(true);
  };
  const [studioAlbumId, setStudioAlbumId] = createSignal<number | null>(null);
  const [studioTargetSpreadId, setStudioTargetSpreadId] = createSignal<
    number | null
  >(null);
  const [studioAlbumPhotos, setStudioAlbumPhotos] = createSignal<PhotoRecord[]>(
    []
  );
  const [toast, setToast] = createSignal<string | null>(null);
  const [lanModalOpen, setLanModalOpen] = createSignal(false);
  const [lanBusy, setLanBusy] = createSignal(false);
  const [lanStatus, setLanStatus] = createSignal<LanServerStatus>({
    running: false,
    url: null,
    local_url: null,
    port: null,
    pin: null,
    connected_clients: 0,
  });
  const [remoteAuthState, setRemoteAuthState] = createSignal<
    "checking" | "locked" | "ready"
  >(api.isRemote() ? "checking" : "ready");

  let toastTimer: number | undefined;
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(null), 3200);
  };

  const refreshSummary = async () => {
    try {
      const s = await api.getLibrarySummary();
      setSummary(s);
    } catch (e) {
      showToast(`Failed to load library: ${String(e)}`);
    }
  };

  const refreshPhotos = async (f: PhotoFilter = filter()) => {
    try {
      const list = await api.queryPhotos(f);
      setPhotos(list);
    } catch (e) {
      showToast(`Query failed: ${String(e)}`);
    }
  };

  const checkDisconnectedFolders = async () => {
    if (api.isTauri()) return;
    try {
      setDisconnectedFolders(await api.getDisconnectedFolders());
    } catch {
      setDisconnectedFolders([]);
    }
  };

  const handleReconnectFolders = async () => {
    try {
      const count = await api.reconnectAllFolders();
      await checkDisconnectedFolders();
      if (count > 0) {
        showToast(
          `Reconnected ${count} folder${count === 1 ? "" : "s"} for full-res previews & export`
        );
      } else {
        showToast("Folders ready");
      }
    } catch (e) {
      showToast(`Reconnect failed: ${String(e)}`);
    }
  };

  const refreshAll = async () => {
    await Promise.all([refreshSummary(), refreshPhotos()]);
    void checkDisconnectedFolders();
  };

  // Re-query photos whenever filter changes
  createEffect(() => {
    const current = filter();
    if (remoteAuthState() !== "ready") return;
    void refreshPhotos(current);
  });

  // Debounced CLIP semantic search when AI Search mode is active
  let aiSearchTimer: number | undefined;
  createEffect(() => {
    const active = aiSearchActive();
    const q = aiQuery().trim();
    const currentPhotos = photos();
    if (!active) return;
    if (!q) {
      if (!similarLabel()) setAiMatchedIds(null);
      return;
    }
    if (aiSearchTimer) window.clearTimeout(aiSearchTimer);
    aiSearchTimer = window.setTimeout(() => {
      void semanticSearchPhotos(q, currentPhotos)
        .then((hits) => {
          setSimilarLabel(null);
          setAiMatchedIds(hits.map((h) => h.photoId));
        })
        .catch((err) => showToast(`AI search error: ${String(err)}`));
    }, 220);
  });

  const displayedPhotos = createMemo<PhotoRecord[]>(() => {
    const ids = aiMatchedIds();
    const list = photos();
    if (ids === null) return list;
    const byId = new Map(list.map((p) => [p.id, p]));
    const ordered: PhotoRecord[] = [];
    for (const id of ids) {
      const p = byId.get(id);
      if (p) ordered.push(p);
    }
    return ordered;
  });

  const handleTriggerAiIndex = async () => {
    const list = photos();
    if (list.length === 0) {
      showToast("Add a photo folder first before indexing with AI");
      return;
    }
    showToast("Loading local CLIP model (one-time ~90 MB cache)...");
    try {
      await indexPhotosWithClip(list);
      setAiSearchActive(true);
      showToast("CLIP AI ready — try searching 'sunset', 'food', 'portrait'...");
    } catch (e) {
      showToast(`AI init failed: ${String(e)}`);
    }
  };

  const handleAutoTagAi = async () => {
    const list = photos();
    if (list.length === 0) return;
    const existingTagNames = (summary()?.tags ?? []).map((t) => t.name);
    const candidates = Array.from(
      new Set([...existingTagNames, ...STARTER_AI_TAGS])
    );
    showToast(`Auto-tagging ${list.length} photos with CLIP...`);
    try {
      await indexPhotosWithClip(list);
      const assignments = await zeroShotTagPhotos(list, candidates);
      let totalTagged = 0;
      for (const [tagName, photoIds] of assignments.entries()) {
        if (photoIds.length === 0) continue;
        const tag = await api.createTag(tagName);
        await api.addTagsToPhotos(photoIds, [tag.id]);
        totalTagged += photoIds.length;
      }
      await refreshAll();
      showToast(
        `AI tagged ${assignments.size} theme${assignments.size === 1 ? "" : "s"} (${totalTagged} assignments)`
      );
    } catch (e) {
      showToast(`Auto-tag failed: ${String(e)}`);
    }
  };

  const handleOpenSmartSelect = async () => {
    if ((summary()?.albums.length ?? 0) === 0) {
      showToast("Create an album first to use Smart Auto-Select");
      return;
    }
    try {
      const all = await api.queryPhotos({ include_hidden: false, sort_by: "date_desc" });
      setSmartSelectPool(all);
      setSmartSelectOpen(true);
    } catch (e) {
      showToast(`Failed to load library photos: ${String(e)}`);
    }
  };

  const handleFindSimilar = async (photo: PhotoRecord) => {
    let ids: number[];
    let label: string;
    if (hasEmbedding(photo.thumb_key)) {
      ids = findSimilarPhotoIds(photo, photos());
      label = "CLIP";
    } else {
      showToast("Finding visually similar photos (dHash)...");
      ids = await findVisuallySimilarPhotoIds(photo, photos());
      label = "dHash";
    }
    if (ids.length <= 1) {
      showToast("No closely similar photos found");
      return;
    }
    setLightboxId(null);
    setWorkspaceMode("library");
    setAiQuery("");
    setSimilarLabel(`${photo.file_name} (${label})`);
    setAiMatchedIds(ids);
    showToast(`Showing ${ids.length} similar photos (${label})`);
  };

  // Keep studioAlbumPhotos synced with the active studio album
  const activeStudioAlbum = createMemo(() => {
    const albums = summary()?.albums ?? [];
    const targetId = studioAlbumId() ?? filter().album_id ?? albums[0]?.id ?? null;
    if (targetId === null) return null;
    return albums.find((a) => a.id === targetId) ?? albums[0] ?? null;
  });

  createEffect(() => {
    const album = activeStudioAlbum();
    const mode = workspaceMode();
    if (mode === "studio" && album) {
      void api
        .queryPhotos({ album_id: album.id, sort_by: "date_asc" })
        .then(setStudioAlbumPhotos);
    }
  });

  let disconnectRemoteEvents: (() => void) | null = null;

  const bootstrapLoadedApp = async () => {
    try {
      setLibraries(await api.listLibraries());
    } catch {
      // ignore
    }
    await refreshSummary();
    await refreshPhotos(filter());
    void checkDisconnectedFolders();
    if (api.isRemote()) {
      disconnectRemoteEvents = api.connectRemoteEvents();
    }
  };

  onMount(async () => {
    if (api.isRemote()) {
      try {
        const auth = await api.checkRemoteAuth();
        if (auth.authenticated) {
          setRemoteAuthState("ready");
          await bootstrapLoadedApp();
        } else {
          setRemoteAuthState("locked");
        }
      } catch {
        setRemoteAuthState("locked");
      }
    } else {
      await bootstrapLoadedApp();
    }

    if (api.isTauri()) {
      try {
        setLanStatus(await api.getLanServerStatus());
      } catch {
        // ignore
      }
    }

    const unlistenLan = await api.subscribeEvent<LanServerStatus>(
      "lan-status-changed",
      (st) => setLanStatus(st)
    );

    const unlistenAuth = await api.subscribeEvent("pho-auth-required", () => {
      if (api.isRemote()) {
        disconnectRemoteEvents?.();
        disconnectRemoteEvents = null;
        setRemoteAuthState("locked");
      }
    });

    let syncTimer: number | undefined;
    const unlistenSync = await api.subscribeEvent<SyncEvent>(
      "pho-sync",
      (evt) => {
        if (remoteAuthState() !== "ready") return;
        if (syncTimer) window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(() => {
          if (evt.kind === "library_switched") {
            setFilter({ sort_by: "date_desc" });
            setStudioAlbumId(null);
            setSelectedIds(new Set<number>());
            setWorkspaceMode("library");
            void api.listLibraries().then(setLibraries).catch(() => {});
            void refreshAll();
            showToast("Host switched active library");
            return;
          }
          void refreshAll();
          const album = activeStudioAlbum();
          if (workspaceMode() === "studio" && album) {
            void api
              .queryPhotos({ album_id: album.id, sort_by: "date_asc" })
              .then(setStudioAlbumPhotos);
          }
        }, 120);
      }
    );

    const unlisten = await api.subscribeEvent<ScanProgress>(
      "scan-progress",
      (payload) => {
        setScanProgress(payload);
        if (payload.phase === "done") {
          void refreshAll();
          showToast(
            `Indexed ${payload.indexed} new · ${payload.skipped} cached`
          );
        }
      }
    );

    onCleanup(() => {
      unlistenLan();
      unlistenAuth();
      unlistenSync();
      disconnectRemoteEvents?.();
      if (syncTimer) window.clearTimeout(syncTimer);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      // Global Cmd/Ctrl+K Command Palette & Cmd/Ctrl+B Sidebar toggle work even from inputs
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }

      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (typing) return;

      if (e.key === "[" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }

      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (
        paletteOpen() ||
        shortcutsOpen() ||
        tagPickerOpen() ||
        burstOpen() ||
        smartSelectOpen() ||
        newLibraryOpen() ||
        newAlbumOpen() ||
        exportOpen()
      ) {
        if (e.key === "Escape") {
          setPaletteOpen(false);
          setShortcutsOpen(false);
          setTagPickerOpen(false);
          setBurstOpen(false);
          setSmartSelectOpen(false);
          setNewLibraryOpen(false);
        }
        return;
      }

      const keyLower = e.key.toLowerCase();

      // Quick Tag Picker ('t') in Library or Lightbox
      if (keyLower === "t" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const targets = tagTargetPhotos();
        if (targets.length > 0) {
          e.preventDefault();
          setTagPickerOpen(true);
        } else if (workspaceMode() === "library") {
          showToast("Select photo(s) first to tag");
        }
        return;
      }

      // Hide / Restore ('h' or 'x') in Library or Lightbox
      if (
        (keyLower === "h" || keyLower === "x") &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const lb = lightboxPhoto();
        if (lb) {
          e.preventDefault();
          const nextHidden = !lb.is_hidden;
          const idx = lightboxIndex();
          const list = photos();
          const nextPhoto =
            nextHidden && !filter().include_hidden
              ? (list[idx + 1] ?? list[idx - 1] ?? null)
              : lb;
          void api.setPhotosHidden([lb.id], nextHidden).then(async () => {
            await refreshAll();
            setLightboxId(nextPhoto ? nextPhoto.id : null);
            showToast(nextHidden ? "Hid photo (non-destructive)" : "Restored photo");
          });
          return;
        }
        if (workspaceMode() === "library") {
          const sel = Array.from(selectedIds());
          if (sel.length > 0) {
            e.preventDefault();
            const photoMap = new Map(photos().map((p) => [p.id, p]));
            const allHidden = sel.every((id) => photoMap.get(id)?.is_hidden);
            const nextHidden = !allHidden;
            void api.setPhotosHidden(sel, nextHidden).then(async () => {
              if (nextHidden && !filter().include_hidden) {
                setSelectedIds(new Set<number>());
              }
              await refreshAll();
              showToast(
                nextHidden
                  ? `Hid ${sel.length} photo${sel.length === 1 ? "" : "s"} (non-destructive)`
                  : `Restored ${sel.length} photo${sel.length === 1 ? "" : "s"}`
              );
            });
          }
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelectedIds(new Set(photos().map((p) => p.id)));
      } else if (e.key === "Escape" && lightboxId() === null) {
        setSelectedIds(new Set<number>());
      } else if (e.key === " " && lightboxId() === null) {
        const firstSel = Array.from(selectedIds())[0];
        if (firstSel !== undefined) {
          e.preventDefault();
          setLightboxId(firstSel);
        }
      } else if (
        lightboxId() === null &&
        workspaceMode() === "library" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        /^[1-9]$/.test(e.key)
      ) {
        const sel = Array.from(selectedIds());
        const album = summary()?.albums[Number(e.key) - 1];
        if (sel.length > 0 && album) {
          e.preventDefault();
          const photoMap = new Map(photos().map((p) => [p.id, p]));
          const allInAlbum = sel.every((id) =>
            photoMap.get(id)?.album_ids.includes(album.id)
          );
          if (allInAlbum) {
            void api.removePhotosFromAlbum(album.id, sel).then(async () => {
              await refreshAll();
              showToast(
                `Removed ${sel.length} photo${sel.length === 1 ? "" : "s"} from [${e.key}] ${album.name}`
              );
            });
          } else {
            void api
              .addPhotosToAlbum(album.id, sel, filter().sort_by)
              .then(async () => {
                await refreshAll();
                showToast(
                  `Added ${sel.length} photo${sel.length === 1 ? "" : "s"} to [${e.key}] ${album.name}`
                );
              });
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);

    onCleanup(() => {
      unlisten();
      window.removeEventListener("keydown", onKeyDown);
    });
  });

  // Multi-Library switching & creation
  const resetWorkspaceForLibrarySwitch = async (nextList: LibraryList, label: string) => {
    setLibraries(nextList);
    setSelectedIds(new Set<number>());
    setLightboxId(null);
    setStudioAlbumId(null);
    setStudioTargetSpreadId(null);
    setWorkspaceMode("library");
    setFilter({ sort_by: "date_desc" });
    await refreshAll();
    showToast(label);
  };

  const handleSwitchLibrary = async (id: string) => {
    try {
      const next = await api.switchLibrary(id);
      const name = next.libraries.find((l) => l.id === next.active)?.name ?? id;
      await resetWorkspaceForLibrarySwitch(next, `Switched to ${name}`);
    } catch (e) {
      showToast(`Failed to switch library: ${String(e)}`);
    }
  };

  const handleCreateLibrary = async (e: Event) => {
    e.preventDefault();
    const name = newLibraryName().trim();
    if (!name) return;
    try {
      const next = await api.createLibrary(name);
      setNewLibraryName("");
      setNewLibraryOpen(false);
      await resetWorkspaceForLibrarySwitch(next, `Created new library "${name}"`);
    } catch (e) {
      showToast(`Failed to create library: ${String(e)}`);
    }
  };

  const handleExportDatabase = async () => {
    try {
      const res = await api.exportDatabase(libraries()?.active);
      if (!res) return;
      showToast(
        `Exported database backup (${formatBytes(res.size_bytes)}) to ${res.path}`
      );
    } catch (e) {
      showToast(`Database export failed: ${String(e)}`);
    }
  };

  // Command Palette items
  const paletteCommands = createMemo<PaletteCommand[]>(() => {
    const cmds: PaletteCommand[] = [
      {
        id: "add-folder",
        label: "Add Photo Folder...",
        group: "Library",
        run: () => void handleAddFolder(),
      },
      {
        id: "new-album",
        label: "Create New Album...",
        group: "Albums",
        run: () => {
          setEditingAlbum(null);
          setNewAlbumOpen(true);
        },
      },
      {
        id: "new-library",
        label: "Create New Library (New SQLite DB)...",
        group: "Library",
        run: () => setNewLibraryOpen(true),
      },
      {
        id: "toggle-sidebar",
        label: sidebarOpen() ? "Hide Left Sidebar" : "Show Left Sidebar",
        group: "View",
        shortcut: "⌘B",
        run: () => setSidebarOpen((v) => !v),
      },
      {
        id: "tag-selected",
        label: "Tag Selected Photo(s)...",
        group: "Curation",
        shortcut: "T",
        run: () => {
          if (tagTargetPhotos().length > 0) {
            setTagPickerOpen(true);
          } else {
            showToast("Select photo(s) first to tag");
          }
        },
      },
      {
        id: "open-bursts",
        label: "Find Bursts & Visual Duplicates (dHash)...",
        group: "Curation",
        run: () => setBurstOpen(true),
      },
      {
        id: "smart-select",
        label: "Smart Auto-Select Photos into Album...",
        group: "Albums",
        run: () => void handleOpenSmartSelect(),
      },
      {
        id: "ai-index",
        label: "Enable / Index Local CLIP AI Semantic Search",
        group: "AI",
        run: () => void handleTriggerAiIndex(),
      },
      {
        id: "ai-autotag",
        label: "Auto-Tag Library Photos with CLIP AI",
        group: "AI",
        run: () => void handleAutoTagAi(),
      },
      {
        id: "toggle-cluster-view",
        label:
          libraryViewMode() === "grid"
            ? "Switch Library to Clustered View"
            : "Switch Library to Flat Grid View",
        group: "View",
        run: () =>
          setLibraryViewMode((m) => (m === "grid" ? "clusters" : "grid")),
      },
      {
        id: "mode-library",
        label: "Go to Library & Curation",
        group: "View",
        run: () => setWorkspaceMode("library"),
      },
      {
        id: "mode-studio",
        label: "Go to Spread Studio",
        group: "View",
        run: () => {
          const target =
            filter().album_id ??
            studioAlbumId() ??
            summary()?.albums[0]?.id ??
            null;
          if (target !== null) setStudioAlbumId(target);
          setWorkspaceMode("studio");
        },
      },
      {
        id: "mode-storyboard",
        label: "Go to Storyboard Pacing View",
        group: "View",
        run: () => {
          const target =
            filter().album_id ??
            studioAlbumId() ??
            summary()?.albums[0]?.id ??
            null;
          if (target !== null) setStudioAlbumId(target);
          setWorkspaceMode("storyboard");
        },
      },
      {
        id: "toggle-crisp",
        label: "Toggle Crisp Only (Hide Blurry Duds)",
        group: "Filter",
        run: () =>
          updateFilter({
            sharpness_min:
              (filter().sharpness_min ?? 0) >= 0.35 ? undefined : 0.35,
          }),
      },
      {
        id: "reset-filters",
        label: "Reset All Filters",
        group: "Filter",
        run: () => resetFacets(),
      },
      {
        id: "shortcuts",
        label: "Show Keyboard Shortcuts",
        group: "Help",
        shortcut: "?",
        run: () => setShortcutsOpen(true),
      },
    ];

    const activeAlb = activeStudioAlbum();
    if (!api.isRemote() && activeAlb) {
      cmds.push({
        id: "export-album",
        label: `Export "${activeAlb.name}" for Print (JPEGs + PDF)...`,
        group: "Export",
        accent: activeAlb.accent_color,
        run: () => openExportModal("single"),
      });
    }
    if (!api.isRemote() && (summary()?.albums.length ?? 0) > 0) {
      cmds.push({
        id: "export-all-albums",
        label: "Export All Albums for Print (Subfolders by Name)...",
        group: "Export",
        run: () => openExportModal("all"),
      });
    }
    if (!api.isRemote()) {
      cmds.push({
        id: "export-database",
        label: api.isTauri()
          ? "Export Library Database Backup (.db)..."
          : "Export Library Database Backup (.json)...",
        group: "Library",
        run: () => void handleExportDatabase(),
      });
    }

    // Albums quick open
    (summary()?.albums ?? []).forEach((album, idx) => {
      cmds.push({
        id: `album-${album.id}`,
        label: `Open Album: ${album.name}`,
        group: "Albums",
        accent: album.accent_color,
        shortcut: idx < 9 ? String(idx + 1) : undefined,
        run: () => {
          setStudioAlbumId(album.id);
          updateFilter({ ...clearScope(), album_id: album.id });
        },
      });
    });

    // Switch libraries
    (libraries()?.libraries ?? []).forEach((lib) => {
      if (lib.id !== libraries()?.active) {
        cmds.push({
          id: `lib-${lib.id}`,
          label: `Switch Library: ${lib.name}`,
          group: "Library",
          run: () => void handleSwitchLibrary(lib.id),
        });
      }
    });

    return cmds;
  });

  // Folder Actions
  const handleAddFolder = async () => {
    const path = await api.pickFolderDialog();
    if (!path) return;
    try {
      await api.addAndScanFolder(path);
    } catch (e) {
      showToast(`Scan error: ${String(e)}`);
    }
  };

  const handleRescanFolder = async (folderId: number) => {
    try {
      await api.rescanFolder(folderId);
    } catch (e) {
      showToast(`Rescan error: ${String(e)}`);
    }
  };

  const handleRemoveFolder = async (folderId: number) => {
    await api.removeFolder(folderId);
    if (filter().folder_id === folderId) {
      setFilter((f) => ({ ...f, folder_id: undefined }));
    }
    await refreshAll();
    showToast("Folder removed from index (original files untouched)");
  };

  // Filter helpers
  const updateFilter = (patch: Partial<PhotoFilter>) => {
    setFilter((prev) => ({ ...prev, ...patch }));
  };

  const clearScope = (): Partial<PhotoFilter> => ({
    folder_id: undefined,
    album_id: undefined,
    event_id: undefined,
    unassigned_only: undefined,
  });

  const resetFacets = () => {
    setAiQuery("");
    setAiMatchedIds(null);
    setSimilarLabel(null);
    setFilter((prev) => ({
      ...prev,
      orientation: undefined,
      color_family: undefined,
      print_quality: undefined,
      warmth_min: undefined,
      warmth_max: undefined,
      sharpness_min: undefined,
      busyness_min: undefined,
      busyness_max: undefined,
      focal_zone: undefined,
      date_from: undefined,
      date_to: undefined,
      exclude_album_id: undefined,
      search: undefined,
      tag_ids: undefined,
    }));
  };

  // Multi-select gallery click handler
  const handleTileClick = (
    photo: PhotoRecord,
    index: number,
    e: MouseEvent
  ) => {
    const current = new Set(selectedIds());
    if (e.shiftKey && lastClickedIdx() !== null) {
      const start = Math.min(lastClickedIdx()!, index);
      const end = Math.max(lastClickedIdx()!, index);
      const list = photos();
      for (let i = start; i <= end; i++) {
        if (list[i]) current.add(list[i].id);
      }
      setSelectedIds(current);
    } else if (e.metaKey || e.ctrlKey) {
      if (current.has(photo.id)) current.delete(photo.id);
      else current.add(photo.id);
      setSelectedIds(current);
      setLastClickedIdx(index);
    } else {
      if (current.size === 1 && current.has(photo.id)) {
        setSelectedIds(new Set<number>());
      } else {
        setSelectedIds(new Set([photo.id]));
      }
      setLastClickedIdx(index);
    }
  };

  // Album & Tag Actions
  const handleSaveAlbum = async (input: CreateAlbumInput, albumId?: number) => {
    if (albumId !== undefined) {
      const updated = await api.updateAlbum(albumId, input);
      showToast(`Updated "${updated.name}"`);
    } else {
      const album = await api.createAlbum(input);
      const sel = Array.from(selectedIds());
      if (sel.length > 0) {
        await api.addPhotosToAlbum(album.id, sel, filter().sort_by);
        showToast(`Created "${album.name}" with ${sel.length} photos`);
      } else {
        showToast(`Created album "${album.name}"`);
      }
    }
    await refreshAll();
  };

  const handleDeleteAlbum = async (albumId: number) => {
    await api.deleteAlbum(albumId);
    if (filter().album_id === albumId) {
      setFilter((f) => ({ ...f, album_id: undefined }));
    }
    await refreshAll();
  };

  const handleBatchAddToAlbum = async (albumId: number) => {
    const ids = Array.from(selectedIds());
    if (ids.length === 0) return;
    await api.addPhotosToAlbum(albumId, ids, filter().sort_by);
    const albumName =
      summary()?.albums.find((a) => a.id === albumId)?.name ?? "album";
    showToast(`Added ${ids.length} photo${ids.length === 1 ? "" : "s"} to ${albumName}`);
    await refreshAll();
  };

  const handleBatchRemoveFromActiveAlbum = async () => {
    const albumId = filter().album_id;
    const ids = Array.from(selectedIds());
    if (!albumId || ids.length === 0) return;
    await api.removePhotosFromAlbum(albumId, ids);
    setSelectedIds(new Set<number>());
    await refreshAll();
    showToast(`Removed ${ids.length} photo${ids.length === 1 ? "" : "s"} from album`);
  };

  const handleCreateTag = async (name: string) => {
    await api.createTag(name);
    await refreshSummary();
    void checkDisconnectedFolders();
  };

  const handleBatchAddTag = async (tagId: number) => {
    const ids = Array.from(selectedIds());
    if (ids.length === 0) return;
    await api.addTagsToPhotos(ids, [tagId]);
    await refreshAll();
    showToast(`Tagged ${ids.length} photo${ids.length === 1 ? "" : "s"}`);
  };

  const handleCreateAndApplyTag = async (name: string) => {
    const tag = await api.createTag(name);
    await handleBatchAddTag(tag.id);
  };

  const handleBatchSetHidden = async (hidden: boolean) => {
    const ids = Array.from(selectedIds());
    if (ids.length === 0) return;
    await api.setPhotosHidden(ids, hidden);
    setSelectedIds(new Set<number>());
    await refreshAll();
    showToast(
      hidden
        ? `Hid ${ids.length} photo${ids.length === 1 ? "" : "s"} (non-destructive)`
        : `Restored ${ids.length} photo${ids.length === 1 ? "" : "s"}`
    );
  };

  // Lightbox navigation
  const lightboxIndex = createMemo(() => {
    const id = lightboxId();
    if (id === null) return -1;
    return photos().findIndex((p) => p.id === id);
  });

  const lightboxPhoto = createMemo(() => {
    const idx = lightboxIndex();
    return idx >= 0 ? photos()[idx] : null;
  });

  const tagTargetPhotos = createMemo<PhotoRecord[]>(() => {
    const lb = lightboxPhoto();
    if (lb) return [lb];
    const sel = selectedIds();
    if (sel.size === 0) return [];
    return photos().filter((p) => sel.has(p.id));
  });

  return (
    <Show
      when={remoteAuthState() === "ready"}
      fallback={
        <Show
          when={remoteAuthState() === "locked"}
          fallback={
            <div
              style={{
                display: "flex",
                "align-items": "center",
                "justify-content": "center",
                width: "100vw",
                height: "100vh",
                background: "var(--bg-app)",
                color: "var(--text-muted)",
                "font-size": "13px",
              }}
            >
              Connecting to Pho host...
            </div>
          }
        >
          <RemotePinGate
            onSubmit={async (pin) => {
              const ok = await api.submitRemotePin(pin);
              if (ok) {
                setRemoteAuthState("ready");
                await bootstrapLoadedApp();
              }
              return ok;
            }}
          />
        </Show>
      }
    >
    <div class="app-shell">
      <Show when={sidebarOpen()}>
        <Sidebar
        libraries={libraries()}
        summary={summary()}
        filter={filter()}
        scanProgress={scanProgress()}
        isRemote={api.isRemote()}
        onSwitchLibrary={handleSwitchLibrary}
        onOpenNewLibrary={() => setNewLibraryOpen(true)}
        onExportDatabase={() => void handleExportDatabase()}
        onExportAllAlbums={() => openExportModal("all")}
        onAddFolder={handleAddFolder}
        onRescanFolder={handleRescanFolder}
        onRemoveFolder={handleRemoveFolder}
        onSelectAll={() => {
          setWorkspaceMode("library");
          updateFilter({ ...clearScope(), include_hidden: false });
        }}
        onSelectUnassigned={() => {
          setWorkspaceMode("library");
          updateFilter({ ...clearScope(), unassigned_only: true });
        }}
        onToggleHiddenView={() => {
          setWorkspaceMode("library");
          updateFilter({ include_hidden: !filter().include_hidden });
        }}
        onSelectFolder={(folderId) => {
          setWorkspaceMode("library");
          updateFilter({ ...clearScope(), folder_id: folderId });
        }}
        onSelectAlbum={(albumId) => {
          setStudioAlbumId(albumId);
          updateFilter({ ...clearScope(), album_id: albumId });
        }}
        onOpenNewAlbum={() => {
          setEditingAlbum(null);
          setNewAlbumOpen(true);
        }}
        onEditAlbum={(album) => {
          setEditingAlbum(album);
          setNewAlbumOpen(true);
        }}
        onDeleteAlbum={handleDeleteAlbum}
        onSelectEvent={(eventId) => {
          setWorkspaceMode("library");
          updateFilter({ ...clearScope(), event_id: eventId });
        }}
        onRenameEvent={async (eventId, title) => {
          await api.renameEvent(eventId, title);
          await refreshSummary();
    void checkDisconnectedFolders();
        }}
        onReclusterEvents={async (gapHours) => {
          await api.reclusterEvents(gapHours);
          updateFilter({ event_id: undefined });
          await refreshAll();
        }}
        onToggleTag={(tagId) => {
          const current = filter().tag_ids ?? [];
          const next = current.includes(tagId)
            ? current.filter((t) => t !== tagId)
            : [...current, tagId];
          updateFilter({ tag_ids: next.length ? next : undefined });
        }}
        onCreateTag={handleCreateTag}
        onDeleteTag={async (tagId) => {
          await api.deleteTag(tagId);
          updateFilter({
            tag_ids: (filter().tag_ids ?? []).filter((t) => t !== tagId),
          });
          await refreshAll();
        }}
      />
      </Show>

      <main class="main-area">
        {/* Workspace Mode Switcher */}
        <div class="mode-bar">
          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <button
              class="icon-btn"
              title={sidebarOpen() ? "Hide Left Panel (⌘B or [)" : "Show Left Panel (⌘B or [)"}
              onClick={() => setSidebarOpen((v) => !v)}
            >
              <Show when={sidebarOpen()} fallback={<PanelLeftOpen size={15} />}>
                <PanelLeftClose size={15} />
              </Show>
            </button>
            <div class="segmented">
            <button
              class={`segmented-btn ${
                workspaceMode() === "library" ? "active" : ""
              }`}
              onClick={() => setWorkspaceMode("library")}
            >
              <Images size={13} />
              <span>Library & Curation</span>
            </button>
            <button
              class={`segmented-btn ${
                workspaceMode() === "studio" ? "active" : ""
              }`}
              onClick={() => {
                const target =
                  filter().album_id ??
                  studioAlbumId() ??
                  summary()?.albums[0]?.id ??
                  null;
                if (target !== null) setStudioAlbumId(target);
                setWorkspaceMode("studio");
              }}
            >
              <LayoutGrid size={13} />
              <span>Spread Studio</span>
            </button>
            <button
              class={`segmented-btn ${
                workspaceMode() === "storyboard" ? "active" : ""
              }`}
              onClick={() => {
                const target =
                  filter().album_id ??
                  studioAlbumId() ??
                  summary()?.albums[0]?.id ??
                  null;
                if (target !== null) setStudioAlbumId(target);
                setWorkspaceMode("storyboard");
              }}
            >
              <Columns3 size={13} />
              <span>Storyboard</span>
            </button>
          </div>
          </div>

          <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
            <Show
              when={
                workspaceMode() === "library" &&
                (summary()?.albums.length ?? 0) > 0 &&
                (summary()?.total_photos ?? 0) > 0
              }
            >
              <button
                class="btn-secondary"
                onClick={() => void handleOpenSmartSelect()}
                title="Automatically select best-fit photos into an album by tags, AI concepts, or colors"
              >
                <Wand2 size={13} />
                <span>Smart Fill</span>
              </button>
            </Show>
            <Show when={workspaceMode() === "library" && photos().length >= 2}>
              <button
                class="btn-secondary"
                onClick={() => setBurstOpen(true)}
                title="Compare burst shots & duplicates and keep the sharpest"
              >
                <Copy size={13} />
                <span>Bursts</span>
              </button>
            </Show>
            <Show when={workspaceMode() === "library" && filter().album_id}>
              <button
                class="btn-secondary"
                onClick={() => {
                  setStudioAlbumId(filter().album_id ?? null);
                  setWorkspaceMode("studio");
                }}
              >
                <BookOpen size={13} />
                <span>Open in Spread Studio</span>
              </button>
            </Show>
            <Show
              when={
                !api.isRemote() &&
                activeStudioAlbum() &&
                workspaceMode() !== "library"
              }
            >
              <button
                class="btn-primary"
                onClick={() => openExportModal("single")}
              >
                <Download size={13} />
                <span>Export Print Files</span>
              </button>
            </Show>
            <Show when={api.isTauri()}>
              <button
                class="btn-secondary"
                onClick={() => setLanModalOpen(true)}
                title={
                  lanStatus().running
                    ? `Sharing on LAN (${lanStatus().url})`
                    : "Share active library on LAN"
                }
                style={
                  lanStatus().running
                    ? {
                        "border-color": "rgba(74, 222, 128, 0.45)",
                        color: "#4ade80",
                      }
                    : undefined
                }
              >
                <Radio size={13} />
                <span>
                  {lanStatus().running
                    ? `LAN (${lanStatus().connected_clients})`
                    : "LAN"}
                </span>
              </button>
            </Show>
            <Show when={api.isRemote()}>
              <span
                style={{
                  display: "inline-flex",
                  "align-items": "center",
                  gap: "5px",
                  padding: "3px 8px",
                  "border-radius": "6px",
                  "font-size": "11px",
                  background: "rgba(74, 222, 128, 0.1)",
                  border: "1px solid rgba(74, 222, 128, 0.25)",
                  color: "#4ade80",
                }}
                title="Connected to Pho host over LAN (DB-only mode)"
              >
                <Radio size={11} />
                <span>LAN</span>
              </span>
            </Show>
            <button
              class="btn-secondary"
              onClick={() => setPaletteOpen(true)}
              title="Command Palette (⌘K)"
            >
              <Command size={12} />
              <span>K</span>
            </button>
            <button
              class="icon-btn"
              onClick={() => setShortcutsOpen(true)}
              title="Keyboard Shortcuts (?)"
            >
              <Keyboard size={14} />
            </button>
          </div>
        </div>

        <Show when={!api.isTauri() && disconnectedFolders().length > 0}>
          <div
            style={{
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "10px",
              padding: "7px 14px",
              background: "rgba(229, 147, 82, 0.12)",
              "border-bottom": "1px solid rgba(229, 147, 82, 0.3)",
              "font-size": "12px",
            }}
          >
            <span style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <FolderSync size={14} style={{ color: "var(--accent)" }} />
              <span>
                {disconnectedFolders().length} folder
                {disconnectedFolders().length === 1 ? "" : "s"} need permission after
                reload for full-res Lightbox previews &amp; print export.
              </span>
            </span>
            <button
              class="btn-primary"
              style={{ padding: "4px 10px", "font-size": "11px" }}
              onClick={() => void handleReconnectFolders()}
            >
              Reconnect Folder{disconnectedFolders().length === 1 ? "" : "s"}
            </button>
          </div>
        </Show>

        <Show
          when={workspaceMode() !== "library"}
          fallback={
            <>
              <FilterBar
                filter={filter()}
                summary={summary()}
                resultCount={displayedPhotos().length}
                thumbSize={thumbSize()}
                aiSearchActive={aiSearchActive()}
                aiQuery={aiQuery()}
                similarLabel={similarLabel()}
                libraryViewMode={libraryViewMode()}
                onChangeLibraryViewMode={setLibraryViewMode}
                onChangeThumbSize={setThumbSize}
                onUpdateFilter={updateFilter}
                onResetFilters={resetFacets}
                onToggleAiSearch={() => {
                  const next = !aiSearchActive();
                  setAiSearchActive(next);
                  if (!next) {
                    setAiQuery("");
                    if (!similarLabel()) setAiMatchedIds(null);
                  } else {
                    updateFilter({ search: undefined });
                  }
                }}
                onChangeAiQuery={setAiQuery}
                onTriggerAiIndex={() => void handleTriggerAiIndex()}
                onAutoTagAi={() => void handleAutoTagAi()}
                onClearSimilar={() => {
                  setSimilarLabel(null);
                  setAiMatchedIds(null);
                }}
              />

              <Show
                when={libraryViewMode() === "grid"}
                fallback={
                  <ClusteredGallery
                    photos={displayedPhotos()}
                    albums={summary()?.albums ?? []}
                    events={summary()?.events ?? []}
                    selectedIds={selectedIds()}
                    thumbSize={thumbSize()}
                    hasFolders={(summary()?.folders.length ?? 0) > 0}
                    keyboardDisabled={
                      lightboxId() !== null ||
                      paletteOpen() ||
                      shortcutsOpen() ||
                      tagPickerOpen() ||
                      burstOpen() ||
                      smartSelectOpen() ||
                      newAlbumOpen() ||
                      newLibraryOpen() ||
                      exportOpen()
                    }
                    onSelectSingle={(photoId, idx) => {
                      setSelectedIds(new Set([photoId]));
                      setLastClickedIdx(idx);
                    }}
                    onTileClick={handleTileClick}
                    onTileDoubleClick={(photo) => setLightboxId(photo.id)}
                    onSelectCluster={(ids) => {
                      const cur = selectedIds();
                      const allSel =
                        ids.length > 0 && ids.every((id) => cur.has(id));
                      if (allSel) {
                        const next = new Set(cur);
                        ids.forEach((id) => next.delete(id));
                        setSelectedIds(next);
                      } else {
                        setSelectedIds(new Set([...cur, ...ids]));
                      }
                    }}
                    onAddFolder={handleAddFolder}
                    onResetFilters={resetFacets}
                  />
                }
              >
                <VirtualGallery
                  photos={displayedPhotos()}
                  albums={summary()?.albums ?? []}
                  selectedIds={selectedIds()}
                  thumbSize={thumbSize()}
                  hasFolders={(summary()?.folders.length ?? 0) > 0}
                  keyboardDisabled={
                    lightboxId() !== null ||
                    paletteOpen() ||
                    shortcutsOpen() ||
                    tagPickerOpen() ||
                    burstOpen() ||
                    smartSelectOpen() ||
                    newAlbumOpen() ||
                    newLibraryOpen() ||
                    exportOpen()
                  }
                  onSelectSingle={(photoId, idx) => {
                    setSelectedIds(new Set([photoId]));
                    setLastClickedIdx(idx);
                  }}
                  onTileClick={handleTileClick}
                  onTileDoubleClick={(photo) => setLightboxId(photo.id)}
                  onAddFolder={handleAddFolder}
                  onResetFilters={resetFacets}
                />
              </Show>

              <BatchActionBar
                selectedCount={selectedIds().size}
                activeAlbumId={filter().album_id}
                albums={summary()?.albums ?? []}
                tags={summary()?.tags ?? []}
                onAddToAlbum={handleBatchAddToAlbum}
                onRemoveFromActiveAlbum={handleBatchRemoveFromActiveAlbum}
                onOpenNewAlbum={() => {
                  setEditingAlbum(null);
                  setNewAlbumOpen(true);
                }}
                onAddTag={handleBatchAddTag}
                onCreateAndApplyTag={handleCreateAndApplyTag}
                onSetHidden={handleBatchSetHidden}
                onSelectAll={() =>
                  setSelectedIds(new Set(photos().map((p) => p.id)))
                }
                onClearSelection={() => setSelectedIds(new Set<number>())}
              />
            </>
          }
        >
          <Show
            when={activeStudioAlbum()}
            fallback={
              <div class="empty-state">
                <div class="empty-icon">
                  <BookOpen size={26} />
                </div>
                <div class="empty-title">Create an album to design spreads</div>
                <div class="empty-desc">
                  Each album has its own physical page dimensions in millimeters,
                  margins, and print sizing defaults.
                </div>
                <button
                  class="btn-primary"
                  onClick={() => {
                    setEditingAlbum(null);
                    setNewAlbumOpen(true);
                  }}
                >
                  Create First Album
                </button>
              </div>
            }
          >
            {(album) => (
              <Show
                when={workspaceMode() === "storyboard"}
                fallback={
                  <SpreadStudio
                    album={album()}
                    albumPhotos={studioAlbumPhotos()}
                    initialSpreadId={studioTargetSpreadId()}
                    onEditAlbum={(a) => {
                      setEditingAlbum(a);
                      setNewAlbumOpen(true);
                    }}
                    onUpdateAlbumDefaults={async (patch) => {
                      const a = album();
                      await api.updateAlbum(a.id, {
                        name: a.name,
                        description: a.description,
                        accent_color: a.accent_color,
                        page_width_mm: a.page_width_mm,
                        page_height_mm: a.page_height_mm,
                        margin_mm: a.margin_mm,
                        gutter_mm: a.gutter_mm,
                        default_sizing_mode:
                          patch.default_sizing_mode ??
                          (a.default_sizing_mode === "fit_short_edge"
                            ? "fit_short_edge"
                            : "exact"),
                        default_print_short_mm:
                          patch.default_print_short_mm ?? a.default_print_short_mm,
                        default_print_long_mm:
                          patch.default_print_long_mm ?? a.default_print_long_mm,
                        target_photo_count: a.target_photo_count,
                      });
                      await refreshAll();
                    }}
                    onToast={showToast}
                  />
                }
              >
                <StoryboardView
                  album={album()}
                  onOpenSpread={(spreadId) => {
                    setStudioTargetSpreadId(spreadId);
                    setWorkspaceMode("studio");
                  }}
                  onOpenExport={() => openExportModal("single")}
                  onToast={showToast}
                />
              </Show>
            )}
          </Show>
        </Show>
      </main>

      <NewAlbumModal
        open={newAlbumOpen()}
        editingAlbum={editingAlbum()}
        onClose={() => {
          setNewAlbumOpen(false);
          setEditingAlbum(null);
        }}
        onSave={handleSaveAlbum}
      />

      <ExportModal
        open={exportOpen()}
        album={activeStudioAlbum()}
        albums={summary()?.albums ?? []}
        initialScope={exportScope()}
        onClose={() => setExportOpen(false)}
        onToast={showToast}
      />

      <CommandPalette
        open={paletteOpen()}
        commands={paletteCommands()}
        onClose={() => setPaletteOpen(false)}
      />

      <ShortcutsModal
        open={shortcutsOpen()}
        onClose={() => setShortcutsOpen(false)}
      />

      {/* New Library Modal */}
      <Show when={newLibraryOpen()}>
        <div
          class="modal-backdrop"
          onClick={() => setNewLibraryOpen(false)}
        >
          <form
            class="modal-card"
            style={{ "max-width": "400px" }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateLibrary}
          >
            <div class="modal-header">
              <span>Create New Library</span>
              <button
                type="button"
                class="icon-btn"
                onClick={() => setNewLibraryOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div class="modal-body">
              <div style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                Creates a separate SQLite library file and switches to a clean
                empty workspace. Your existing libraries remain saved and can be
                switched back anytime.
              </div>
              <div class="field">
                <label class="field-label">Library Name</label>
                <input
                  class="inline-input"
                  placeholder="e.g. 2026 Photos, Wedding, Travel Archive"
                  value={newLibraryName()}
                  autofocus
                  required
                  onInput={(e) => setNewLibraryName(e.currentTarget.value)}
                />
              </div>
            </div>
            <div class="modal-footer">
              <button
                type="button"
                class="btn-secondary"
                onClick={() => setNewLibraryOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" class="btn-primary">
                Create & Switch
              </button>
            </div>
          </form>
        </div>
      </Show>

      <LightboxModal
        photo={lightboxPhoto()}
        albums={summary()?.albums ?? []}
        tags={summary()?.tags ?? []}
        hasPrev={lightboxIndex() > 0}
        hasNext={
          lightboxIndex() >= 0 && lightboxIndex() < photos().length - 1
        }
        onClose={() => setLightboxId(null)}
        onPrev={() => {
          const prev = photos()[lightboxIndex() - 1];
          if (prev) setLightboxId(prev.id);
        }}
        onNext={() => {
          const next = photos()[lightboxIndex() + 1];
          if (next) setLightboxId(next.id);
        }}
        onToggleAlbum={async (photoId, albumId, member) => {
          if (member) {
            await api.removePhotosFromAlbum(albumId, [photoId]);
          } else {
            await api.addPhotosToAlbum(albumId, [photoId], filter().sort_by);
          }
          await refreshAll();
        }}
        onToggleTag={async (photoId, tagId, active) => {
          if (active) {
            await api.removeTagFromPhotos([photoId], tagId);
          } else {
            await api.addTagsToPhotos([photoId], [tagId]);
          }
          await refreshAll();
        }}
        onToggleHidden={async (photoId, hidden) => {
          await api.setPhotosHidden([photoId], hidden);
          await refreshAll();
        }}
        onOpenSpreadInStudio={(albumId, spreadId) => {
          setLightboxId(null);
          setStudioAlbumId(albumId);
          setStudioTargetSpreadId(spreadId);
          setWorkspaceMode("studio");
        }}
        onFindSimilar={handleFindSimilar}
      />

      <TagPickerModal
        open={tagPickerOpen()}
        targetPhotos={tagTargetPhotos()}
        tags={summary()?.tags ?? []}
        onToggleTag={async (tagId, currentlyAllTagged) => {
          const ids = tagTargetPhotos().map((p) => p.id);
          if (ids.length === 0) return;
          if (currentlyAllTagged) {
            await api.removeTagFromPhotos(ids, tagId);
          } else {
            await api.addTagsToPhotos(ids, [tagId]);
          }
          await refreshAll();
        }}
        onCreateAndApplyTag={async (name) => {
          const ids = tagTargetPhotos().map((p) => p.id);
          const tag = await api.createTag(name);
          if (ids.length > 0) {
            await api.addTagsToPhotos(ids, [tag.id]);
          }
          await refreshAll();
          showToast(`Tagged ${ids.length} photo${ids.length === 1 ? "" : "s"} with #${tag.name}`);
        }}
        onClose={() => setTagPickerOpen(false)}
      />

      <BurstCompareModal
        open={burstOpen()}
        photos={photos()}
        onHidePhotos={async (ids) => {
          await api.setPhotosHidden(ids, true);
          await refreshAll();
          showToast(
            `Hid ${ids.length} extra shot${ids.length === 1 ? "" : "s"} (non-destructive)`
          );
        }}
        onOpenLightbox={(photoId) => {
          setBurstOpen(false);
          setLightboxId(photoId);
        }}
        onClose={() => setBurstOpen(false)}
      />

      <SmartSelectModal
        open={smartSelectOpen()}
        albums={summary()?.albums ?? []}
        defaultAlbumId={filter().album_id ?? studioAlbumId() ?? summary()?.albums[0]?.id ?? null}
        tags={summary()?.tags ?? []}
        allPhotos={smartSelectPool()}
        onApplySelection={async (targetAlbumId, photoIds) => {
          await api.addPhotosToAlbum(targetAlbumId, photoIds, filter().sort_by);
          await refreshAll();
          const name =
            summary()?.albums.find((a) => a.id === targetAlbumId)?.name ?? "album";
          showToast(
            `Added ${photoIds.length} smart-selected photo${photoIds.length === 1 ? "" : "s"} to “${name}”`
          );
        }}
        onClose={() => setSmartSelectOpen(false)}
        onToast={showToast}
      />

      <LanShareModal
        open={lanModalOpen()}
        status={lanStatus()}
        busy={lanBusy()}
        onStart={async () => {
          setLanBusy(true);
          try {
            const st = await api.startLanServer();
            setLanStatus(st);
            showToast(`LAN sharing started at ${st.url}`);
          } catch (e) {
            showToast(`Failed to start LAN server: ${String(e)}`);
          } finally {
            setLanBusy(false);
          }
        }}
        onStop={async () => {
          setLanBusy(true);
          try {
            const st = await api.stopLanServer();
            setLanStatus(st);
            showToast("LAN sharing stopped");
          } catch (e) {
            showToast(`Failed to stop LAN server: ${String(e)}`);
          } finally {
            setLanBusy(false);
          }
        }}
        onClose={() => setLanModalOpen(false)}
        onToast={showToast}
      />

      <Show when={toast()}>
        {(msg) => <div class="toast">{msg()}</div>}
      </Show>
    </div>
    </Show>
  );
}
