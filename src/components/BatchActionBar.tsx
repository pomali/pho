import { For, Show, createSignal } from "solid-js";
import {
  BookPlus,
  Eye,
  EyeOff,
  MinusCircle,
  Plus,
  Tag,
  X,
} from "lucide-solid";
import type { AlbumRecord, TagRecord } from "../types";

interface BatchActionBarProps {
  selectedCount: number;
  activeAlbumId?: number;
  albums: AlbumRecord[];
  tags: TagRecord[];
  onAddToAlbum: (albumId: number) => void;
  onRemoveFromActiveAlbum: () => void;
  onOpenNewAlbum: () => void;
  onAddTag: (tagId: number) => void;
  onCreateAndApplyTag: (name: string) => void;
  onSetHidden: (hidden: boolean) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
}

export function BatchActionBar(props: BatchActionBarProps) {
  const [openMenu, setOpenMenu] = createSignal<"album" | "tag" | null>(null);
  const [quickTag, setQuickTag] = createSignal("");

  const submitQuickTag = (e: Event) => {
    e.preventDefault();
    const val = quickTag().trim();
    if (!val) return;
    props.onCreateAndApplyTag(val);
    setQuickTag("");
    setOpenMenu(null);
  };

  return (
    <Show when={props.selectedCount > 0}>
      <div class="batch-bar">
        <span class="batch-count">{props.selectedCount} selected</span>

        {/* Add to Album */}
        <div class="popover-anchor">
          <button
            class="btn-primary"
            onClick={() =>
              setOpenMenu((m) => (m === "album" ? null : "album"))
            }
          >
            <BookPlus size={14} />
            <span>Add to Album</span>
          </button>

          <Show when={openMenu() === "album"}>
            <div class="popover-menu">
              <For each={props.albums}>
                {(album) => (
                  <button
                    class="popover-item"
                    onClick={() => {
                      props.onAddToAlbum(album.id);
                      setOpenMenu(null);
                    }}
                  >
                    <span class="nav-item-left">
                      <span
                        class="album-dot"
                        style={{ background: album.accent_color }}
                      />
                      <span class="nav-label">{album.name}</span>
                    </span>
                    <span class="nav-count">{album.photo_count}</span>
                  </button>
                )}
              </For>
              <button
                class="popover-item"
                style={{ color: "var(--accent)" }}
                onClick={() => {
                  setOpenMenu(null);
                  props.onOpenNewAlbum();
                }}
              >
                <span class="nav-item-left">
                  <Plus size={13} />
                  <span>New Album...</span>
                </span>
              </button>
            </div>
          </Show>
        </div>

        {/* Remove from active album if viewing an album */}
        <Show when={props.activeAlbumId !== undefined}>
          <button
            class="btn-secondary"
            onClick={props.onRemoveFromActiveAlbum}
            title="Remove selected photos from this album"
          >
            <MinusCircle size={13} />
            <span>Remove</span>
          </button>
        </Show>

        {/* Tag Batch */}
        <div class="popover-anchor">
          <button
            class="btn-secondary"
            onClick={() => setOpenMenu((m) => (m === "tag" ? null : "tag"))}
          >
            <Tag size={13} />
            <span>Tag</span>
          </button>

          <Show when={openMenu() === "tag"}>
            <div class="popover-menu">
              <For each={props.tags}>
                {(tag) => (
                  <button
                    class="popover-item"
                    onClick={() => {
                      props.onAddTag(tag.id);
                      setOpenMenu(null);
                    }}
                  >
                    <span>{tag.name}</span>
                    <span class="nav-count">{tag.photo_count}</span>
                  </button>
                )}
              </For>
              <form onSubmit={submitQuickTag} style={{ padding: "4px" }}>
                <input
                  class="inline-input"
                  placeholder="New tag + Enter..."
                  value={quickTag()}
                  onInput={(e) => setQuickTag(e.currentTarget.value)}
                />
              </form>
            </div>
          </Show>
        </div>

        {/* Non-destructive Hide / Unhide */}
        <button
          class="btn-secondary"
          onClick={() => props.onSetHidden(true)}
          title="Hide duds from gallery (originals untouched)"
        >
          <EyeOff size={13} />
          <span>Hide</span>
        </button>

        <button
          class="btn-secondary"
          onClick={() => props.onSetHidden(false)}
          title="Unhide selected"
        >
          <Eye size={13} />
        </button>

        <button class="btn-secondary" onClick={props.onSelectAll}>
          All
        </button>

        <button
          class="icon-btn"
          onClick={() => {
            setOpenMenu(null);
            props.onClearSelection();
          }}
          title="Clear selection (Esc)"
        >
          <X size={15} />
        </button>
      </div>
    </Show>
  );
}
