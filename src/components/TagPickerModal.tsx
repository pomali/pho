import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Check, Plus, Tag, X } from "lucide-solid";
import type { PhotoRecord, TagRecord } from "../types";

interface TagPickerModalProps {
  open: boolean;
  targetPhotos: PhotoRecord[];
  tags: TagRecord[];
  onToggleTag: (tagId: number, currentlyAllTagged: boolean) => Promise<void>;
  onCreateAndApplyTag: (name: string) => Promise<void>;
  onClose: () => void;
}

export function TagPickerModal(props: TagPickerModalProps) {
  const [query, setQuery] = createSignal("");
  const [activeIdx, setActiveIdx] = createSignal(0);
  let inputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (props.open) {
      setQuery("");
      setActiveIdx(0);
      queueMicrotask(() => inputRef?.focus());
    }
  });

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.tags;
    return props.tags.filter((t) => t.name.toLowerCase().includes(q));
  });

  const exactMatch = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return true;
    return props.tags.some((t) => t.name.toLowerCase() === q);
  });

  const tagState = (tagId: number): "all" | "some" | "none" => {
    const list = props.targetPhotos;
    if (list.length === 0) return "none";
    let count = 0;
    for (const p of list) {
      if (p.tag_ids.includes(tagId)) count++;
    }
    if (count === 0) return "none";
    if (count === list.length) return "all";
    return "some";
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const list = filtered();
    const hasCreate = query().trim().length > 0 && !exactMatch();
    const total = list.length + (hasCreate ? 1 : 0);

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (total > 0) setActiveIdx((i) => (i + 1) % total);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (total > 0) setActiveIdx((i) => (i - 1 + total) % total);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const idx = activeIdx();
      if (idx < list.length) {
        const t = list[idx];
        void props.onToggleTag(t.id, tagState(t.id) === "all");
      } else if (hasCreate) {
        const name = query().trim();
        setQuery("");
        setActiveIdx(0);
        void props.onCreateAndApplyTag(name);
      }
    }
  };

  return (
    <Show when={props.open}>
      <div
        class="modal-backdrop"
        style={{ "z-index": 120 }}
        onClick={props.onClose}
      >
        <div
          class="palette-card"
          style={{ "max-width": "420px" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="palette-input-row">
            <Tag size={15} style={{ color: "var(--accent)", "flex-shrink": 0 }} />
            <input
              ref={inputRef}
              class="palette-input"
              placeholder={`Tag ${props.targetPhotos.length} photo${props.targetPhotos.length === 1 ? "" : "s"} (search or type new)...`}
              value={query()}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActiveIdx(0);
              }}
              onKeyDown={handleKeyDown}
            />
            <button class="icon-btn" onClick={props.onClose} title="Close (Esc)">
              <X size={14} />
            </button>
          </div>

          <div class="palette-list">
            <For each={filtered()}>
              {(tag, idx) => {
                const state = () => tagState(tag.id);
                return (
                  <button
                    class={`palette-item ${idx() === activeIdx() ? "active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx())}
                    onClick={() =>
                      void props.onToggleTag(tag.id, state() === "all")
                    }
                  >
                    <span
                      style={{
                        display: "flex",
                        "align-items": "center",
                        gap: "8px",
                      }}
                    >
                      <span
                        style={{
                          width: "16px",
                          height: "16px",
                          "border-radius": "4px",
                          border: "1px solid var(--border-strong)",
                          background:
                            state() === "all"
                              ? "var(--accent)"
                              : state() === "some"
                                ? "var(--accent-soft)"
                                : "transparent",
                          color: state() === "all" ? "#15120f" : "var(--accent)",
                          display: "inline-flex",
                          "align-items": "center",
                          "justify-content": "center",
                        }}
                      >
                        <Show when={state() === "all"}>
                          <Check size={11} strokeWidth={3} />
                        </Show>
                        <Show when={state() === "some"}>
                          <span style={{ "font-size": "11px", "font-weight": 700 }}>
                            –
                          </span>
                        </Show>
                      </span>
                      <span>#{tag.name}</span>
                    </span>
                    <span class="palette-group">{tag.photo_count}</span>
                  </button>
                );
              }}
            </For>

            <Show when={query().trim().length > 0 && !exactMatch()}>
              <button
                class={`palette-item ${filtered().length === activeIdx() ? "active" : ""}`}
                onMouseEnter={() => setActiveIdx(filtered().length)}
                onClick={() => {
                  const name = query().trim();
                  setQuery("");
                  setActiveIdx(0);
                  void props.onCreateAndApplyTag(name);
                }}
              >
                <span
                  style={{
                    display: "flex",
                    "align-items": "center",
                    gap: "8px",
                    color: "var(--accent)",
                  }}
                >
                  <Plus size={14} />
                  <span>Create & apply “#{query().trim()}”</span>
                </span>
                <span class="palette-group">Enter</span>
              </button>
            </Show>

            <Show when={filtered().length === 0 && query().trim().length === 0}>
              <div class="palette-empty">
                Type a tag name and press Enter to create it.
              </div>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
