import { For, Show } from "solid-js";
import { Keyboard, X } from "lucide-solid";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: "Global",
    items: [
      { keys: ["⌘", "K"], desc: "Open Command Palette" },
      { keys: ["⌘", "B"], desc: "Hide / Show Left Sidebar (also [)" },
      { keys: ["?"], desc: "Show Keyboard Shortcuts" },
      { keys: ["Esc"], desc: "Close modal or clear selection" },
    ],
  },
  {
    title: "Library & Curation",
    items: [
      { keys: ["←", "↑", "↓", "→"], desc: "Move selection across grid (when 1 photo is selected)" },
      { keys: ["J", "K"], desc: "Jump to next / previous cluster in Clustered View (also ])" },
      { keys: ["1", "–", "9"], desc: "Assign / toggle selected photo(s) in Album #1–#9" },
      { keys: ["T"], desc: "Open Quick Tag picker for selected photo(s)" },
      { keys: ["H"], desc: "Hide / restore selected photo(s) (also X)" },
      { keys: ["Space"], desc: "Open selected photo in Lightbox" },
      { keys: ["⌘", "A"], desc: "Select all visible photos" },
      { keys: ["⌘", "Click"], desc: "Toggle photo in multi-selection" },
      { keys: ["⇧", "Click"], desc: "Select range of photos" },
    ],
  },
  {
    title: "Lightbox Inspector",
    items: [
      { keys: ["←", "→"], desc: "Previous / Next photo" },
      { keys: ["1", "–", "9"], desc: "Toggle current photo in Album #1–#9 (updates spread preview)" },
      { keys: ["T"], desc: "Open Quick Tag picker for current photo" },
      { keys: ["H"], desc: "Hide / restore current photo (also X)" },
      { keys: ["Esc"], desc: "Exit Lightbox" },
    ],
  },
  {
    title: "Spread Studio",
    items: [
      { keys: ["←", "→"], desc: "Previous / Next spread (also PageUp / PageDown)" },
      { keys: ["⌘", "Z"], desc: "Undo last layout change" },
      { keys: ["⇧", "⌘", "Z"], desc: "Redo layout change" },
      { keys: ["Drag"], desc: "Move photo frame (snaps to margins & center)" },
      { keys: ["Corner"], desc: "Resize frame in physical millimeters" },
      { keys: ["Alt", "Drag"], desc: "Pan crop inside an Exact-mode photo frame" },
    ],
  },
];

export function ShortcutsModal(props: ShortcutsModalProps) {
  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <div
          class="modal-card"
          style={{ "max-width": "520px" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="modal-header">
            <span style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <Keyboard size={15} style={{ color: "var(--accent)" }} />
              <span>Keyboard Shortcuts</span>
            </span>
            <button class="icon-btn" onClick={props.onClose}>
              <X size={16} />
            </button>
          </div>

          <div class="modal-body" style={{ "max-height": "72vh", "overflow-y": "auto" }}>
            <For each={SHORTCUT_GROUPS}>
              {(group) => (
                <div class="shortcut-group">
                  <div class="inspector-title">{group.title}</div>
                  <div class="shortcut-list">
                    <For each={group.items}>
                      {(item) => (
                        <div class="shortcut-row">
                          <span class="shortcut-desc">{item.desc}</span>
                          <span class="shortcut-keys">
                            <For each={item.keys}>
                              {(k) => <kbd class="kbd-badge">{k}</kbd>}
                            </For>
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </div>

          <div class="modal-footer">
            <button class="btn-secondary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
