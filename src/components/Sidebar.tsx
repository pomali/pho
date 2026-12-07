import { For, Show, createSignal } from "solid-js";
import {
  BookOpen,
  Calendar,
  Database,
  Download,
  EyeOff,
  FolderPlus,
  Folder,
  Images,
  Inbox,
  Pencil,
  Plus,
  RefreshCw,
  Tag,
  Trash2,
} from "lucide-solid";
import {
  folderBasename,
  type AlbumRecord,
  type LibraryList,
  type LibrarySummary,
  type PhotoFilter,
  type ScanProgress,
} from "../types";

interface SidebarProps {
  libraries: LibraryList | undefined;
  summary: LibrarySummary | undefined;
  filter: PhotoFilter;
  scanProgress: ScanProgress | null;
  isRemote?: boolean;
  onSwitchLibrary: (id: string) => void;
  onOpenNewLibrary: () => void;
  onExportDatabase: () => void;
  onExportAllAlbums: () => void;
  onAddFolder: () => void;
  onRescanFolder: (folderId: number) => void;
  onRemoveFolder: (folderId: number) => void;
  onSelectAll: () => void;
  onSelectUnassigned: () => void;
  onToggleHiddenView: () => void;
  onSelectFolder: (folderId: number) => void;
  onSelectAlbum: (albumId: number) => void;
  onOpenNewAlbum: () => void;
  onEditAlbum: (album: AlbumRecord) => void;
  onDeleteAlbum: (albumId: number) => void;
  onSelectEvent: (eventId: number) => void;
  onRenameEvent: (eventId: number, title: string) => void;
  onReclusterEvents: (gapHours: number) => void;
  onToggleTag: (tagId: number) => void;
  onCreateTag: (name: string) => void;
  onDeleteTag: (tagId: number) => void;
}

export function Sidebar(props: SidebarProps) {
  const [newTagName, setNewTagName] = createSignal("");
  const [editingEventId, setEditingEventId] = createSignal<number | null>(null);
  const [editingEventTitle, setEditingEventTitle] = createSignal("");
  const [gapHours, setGapHours] = createSignal(6);

  const isAllView = () =>
    !props.filter.folder_id &&
    !props.filter.album_id &&
    !props.filter.event_id &&
    !props.filter.unassigned_only &&
    !props.filter.include_hidden;

  const submitNewTag = (e: Event) => {
    e.preventDefault();
    const val = newTagName().trim();
    if (!val) return;
    props.onCreateTag(val);
    setNewTagName("");
  };

  const commitEventRename = (eventId: number) => {
    const val = editingEventTitle().trim();
    setEditingEventId(null);
    if (val) {
      props.onRenameEvent(eventId, val);
    }
  };

  const scanPercent = () => {
    const p = props.scanProgress;
    if (!p || p.total === 0) return 0;
    return Math.min(100, Math.round((p.scanned / p.total) * 100));
  };

  return (
    <aside class="sidebar">
      {/* Multi-Library Switcher */}
      <div class="library-switcher-bar">
        <Database size={13} style={{ color: "var(--text-muted)", "flex-shrink": 0 }} />
        <select
          class="library-select"
          value={props.libraries?.active ?? "default"}
          disabled={props.isRemote}
          onChange={(e) => props.onSwitchLibrary(e.currentTarget.value)}
          title={
            props.isRemote
              ? "Active host library (library switching is host-only)"
              : "Switch SQLite photo library"
          }
        >
          <For each={props.libraries?.libraries ?? []}>
            {(lib) => <option value={lib.id}>{lib.name}</option>}
          </For>
        </select>
        <Show when={!props.isRemote}>
          <button
            class="icon-btn"
            onClick={props.onExportDatabase}
            title="Export active library database backup (.db)"
          >
            <Download size={14} />
          </button>
          <button
            class="icon-btn"
            onClick={props.onOpenNewLibrary}
            title="Create new empty library (separate SQLite file)"
          >
            <Plus size={14} />
          </button>
        </Show>
      </div>

      <Show
        when={
          props.scanProgress && props.scanProgress.phase !== "done"
            ? props.scanProgress
            : null
        }
      >
        {(prog) => (
          <div class="scan-card">
            <div class="scan-card-top">
              <span>
                {prog().phase === "discovering"
                  ? "Scanning folder..."
                  : prog().phase === "clustering"
                  ? "Detecting events..."
                  : `Indexing ${prog().scanned} / ${prog().total}`}
              </span>
              <span>{scanPercent()}%</span>
            </div>
            <div class="progress-track">
              <div
                class="progress-fill"
                style={{ width: `${scanPercent()}%` }}
              />
            </div>
            <div style={{ "font-size": "10px", color: "var(--text-muted)" }}>
              {prog().indexed} new · {prog().skipped} cached
              {prog().errors > 0 ? ` · ${prog().errors} failed` : ""}
            </div>
          </div>
        )}
      </Show>

      <div class="sidebar-scroll">
        {/* Library Views */}
        <div class="sidebar-section">
          <div class="section-header">
            <span>Library</span>
          </div>
          <button
            class={`nav-item ${isAllView() ? "active" : ""}`}
            onClick={props.onSelectAll}
          >
            <span class="nav-item-left">
              <Images size={14} />
              <span class="nav-label">All Photos</span>
            </span>
            <span class="nav-count">{props.summary?.total_photos ?? 0}</span>
          </button>

          <button
            class={`nav-item ${props.filter.unassigned_only ? "active" : ""}`}
            onClick={props.onSelectUnassigned}
          >
            <span class="nav-item-left">
              <Inbox size={14} />
              <span class="nav-label">Not in Any Album</span>
            </span>
            <span class="nav-count">
              {props.summary?.unassigned_photos ?? 0}
            </span>
          </button>

          <Show when={(props.summary?.hidden_photos ?? 0) > 0}>
            <button
              class={`nav-item ${props.filter.include_hidden ? "active" : ""}`}
              onClick={props.onToggleHiddenView}
            >
              <span class="nav-item-left">
                <EyeOff size={14} />
                <span class="nav-label">Include Hidden</span>
              </span>
              <span class="nav-count">{props.summary?.hidden_photos ?? 0}</span>
            </button>
          </Show>
        </div>

        {/* Albums */}
        <div class="sidebar-section">
          <div class="section-header">
            <span>Albums</span>
            <div style={{ display: "flex", "align-items": "center", gap: "2px" }}>
              <Show
                when={!props.isRemote && (props.summary?.albums.length ?? 0) > 0}
              >
                <button
                  class="icon-btn"
                  onClick={props.onExportAllAlbums}
                  title="Export all albums for print (each in its own subfolder)"
                >
                  <Download size={13} />
                </button>
              </Show>
              <button
                class="icon-btn"
                onClick={props.onOpenNewAlbum}
                title="Create new album"
              >
                <Plus size={14} />
              </button>
            </div>
          </div>
          <Show
            when={(props.summary?.albums.length ?? 0) > 0}
            fallback={
              <button
                class="nav-item"
                onClick={props.onOpenNewAlbum}
                style={{ color: "var(--text-muted)" }}
              >
                <span class="nav-item-left">
                  <BookOpen size={14} />
                  <span class="nav-label">Create first album...</span>
                </span>
              </button>
            }
          >
            <For each={props.summary?.albums}>
              {(album, idx) => (
                <div class="nav-row-hover">
                  <button
                    class={`nav-item ${
                      props.filter.album_id === album.id ? "active" : ""
                    }`}
                    onClick={() => props.onSelectAlbum(album.id)}
                    title={`${album.page_width_mm}×${album.page_height_mm}mm · ${
                      album.default_sizing_mode === "fit_short_edge"
                        ? `${album.default_print_short_mm}mm short edge`
                        : `${album.default_print_short_mm}×${album.default_print_long_mm}mm exact`
                    } · ${album.placed_count}/${album.photo_count} placed${
                      album.target_photo_count > 0
                        ? ` · Target ${album.target_photo_count} (${Math.max(0, album.target_photo_count - album.photo_count)} missing)`
                        : ""
                    }${idx() < 9 ? ` · Press ${idx() + 1} to assign selected photos` : ""}`}
                  >
                    <span class="nav-item-left">
                      <Show when={idx() < 9}>
                        <kbd class="kbd-badge">{idx() + 1}</kbd>
                      </Show>
                      <span
                        class="album-dot"
                        style={{ background: album.accent_color }}
                      />
                      <span class="nav-label">{album.name}</span>
                    </span>
                    <span class="nav-count">
                      {album.target_photo_count > 0
                        ? `${album.photo_count}/${album.target_photo_count}`
                        : album.photo_count}
                    </span>
                    <span class="nav-hover-actions">
                      <span
                        class="icon-btn"
                        title="Edit album properties"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onEditAlbum(album);
                        }}
                      >
                        <Pencil size={11} />
                      </span>
                      <span
                        class="icon-btn danger"
                        title="Delete album (keeps all photos)"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onDeleteAlbum(album.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </For>
          </Show>
        </div>

        {/* Folders */}
        <div class="sidebar-section">
          <div class="section-header">
            <span>Folders</span>
            <Show when={!props.isRemote}>
              <button
                class="icon-btn"
                onClick={props.onAddFolder}
                title="Add a local photo folder (strictly read-only)"
              >
                <FolderPlus size={14} />
              </button>
            </Show>
          </div>
          <Show
            when={(props.summary?.folders.length ?? 0) > 0}
            fallback={
              <div
                style={{
                  padding: "4px 8px",
                  "font-size": "12px",
                  color: "var(--text-muted)",
                }}
              >
                No folders indexed yet
              </div>
            }
          >
            <For each={props.summary?.folders}>
              {(folder) => (
                <div class="nav-row-hover">
                  <button
                    class={`nav-item ${
                      props.filter.folder_id === folder.id ? "active" : ""
                    }`}
                    onClick={() => props.onSelectFolder(folder.id)}
                    title={folder.path}
                  >
                    <span class="nav-item-left">
                      <Folder size={14} />
                      <span class="nav-label">
                        {folderBasename(folder.path)}
                      </span>
                    </span>
                    <span class="nav-count">{folder.photo_count}</span>
                    <Show when={!props.isRemote}>
                      <span class="nav-hover-actions">
                        <span
                          class="icon-btn"
                          title="Incremental rescan"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRescanFolder(folder.id);
                          }}
                        >
                          <RefreshCw size={12} />
                        </span>
                        <span
                          class="icon-btn danger"
                          title="Remove from index (originals untouched)"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRemoveFolder(folder.id);
                          }}
                        >
                          <Trash2 size={12} />
                        </span>
                      </span>
                    </Show>
                  </button>
                </div>
              )}
            </For>
          </Show>
        </div>

        {/* Auto-detected Events */}
        <div class="sidebar-section">
          <div class="section-header">
            <span>Events</span>
            <select
              class="gap-select"
              value={gapHours()}
              title="Time gap to split events"
              onChange={(e) => {
                const v = Number(e.currentTarget.value);
                setGapHours(v);
                props.onReclusterEvents(v);
              }}
            >
              <option value={4}>4h gap</option>
              <option value={6}>6h gap</option>
              <option value={12}>12h gap</option>
              <option value={24}>24h gap</option>
            </select>
          </div>
          <For each={props.summary?.events}>
            {(ev) => (
              <Show
                when={editingEventId() !== ev.id}
                fallback={
                  <input
                    class="inline-input"
                    value={editingEventTitle()}
                    autofocus
                    onInput={(e) => setEditingEventTitle(e.currentTarget.value)}
                    onBlur={() => commitEventRename(ev.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitEventRename(ev.id);
                      if (e.key === "Escape") setEditingEventId(null);
                    }}
                  />
                }
              >
                <div class="nav-row-hover">
                  <button
                    class={`nav-item ${
                      props.filter.event_id === ev.id ? "active" : ""
                    }`}
                    onClick={() => props.onSelectEvent(ev.id)}
                  >
                    <span class="nav-item-left">
                      <Calendar size={13} />
                      <span class="nav-label">{ev.title}</span>
                    </span>
                    <span class="nav-count">{ev.photo_count}</span>
                    <span class="nav-hover-actions">
                      <span
                        class="icon-btn"
                        title="Rename event"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingEventId(ev.id);
                          setEditingEventTitle(ev.title);
                        }}
                      >
                        <Pencil size={11} />
                      </span>
                    </span>
                  </button>
                </div>
              </Show>
            )}
          </For>
        </div>

        {/* Theme Tags */}
        <div class="sidebar-section">
          <div class="section-header">
            <span>Theme Tags</span>
          </div>
          <div class="tag-cloud">
            <For each={props.summary?.tags}>
              {(tag) => {
                const isActive = () =>
                  (props.filter.tag_ids ?? []).includes(tag.id);
                return (
                  <button
                    class={`tag-pill ${isActive() ? "active" : ""}`}
                    onClick={() => props.onToggleTag(tag.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.onDeleteTag(tag.id);
                    }}
                    title="Click to filter · Right-click to delete tag"
                  >
                    <Tag size={10} />
                    <span>{tag.name}</span>
                    <span style={{ color: "var(--text-muted)", "font-size": "10px" }}>
                      {tag.photo_count}
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
          <form onSubmit={submitNewTag} style={{ "margin-top": "4px" }}>
            <input
              class="inline-input"
              placeholder="+ Add theme tag (e.g. beach, family)..."
              value={newTagName()}
              onInput={(e) => setNewTagName(e.currentTarget.value)}
            />
          </form>
        </div>
      </div>
    </aside>
  );
}
