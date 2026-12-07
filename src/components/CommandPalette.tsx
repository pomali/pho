import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Search } from "lucide-solid";

export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  accent?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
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
    if (!q) return props.commands;
    return props.commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q)
    );
  });

  createEffect(() => {
    const len = filtered().length;
    if (activeIdx() >= len) setActiveIdx(Math.max(0, len - 1));
  });

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    props.onClose();
    cmd.run();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const len = filtered().length;
      if (len > 0) setActiveIdx((i) => (i + 1) % len);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const len = filtered().length;
      if (len > 0) setActiveIdx((i) => (i - 1 + len) % len);
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(filtered()[activeIdx()]);
    }
  };

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <div
          class="palette-card"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={onKeyDown}
        >
          <div class="palette-input-row">
            <Search size={15} style={{ color: "var(--text-muted)" }} />
            <input
              ref={inputRef}
              class="palette-input"
              placeholder="Type a command, album, library, or view..."
              value={query()}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActiveIdx(0);
              }}
            />
            <kbd class="kbd-badge">Esc</kbd>
          </div>

          <div class="palette-list">
            <Show
              when={filtered().length > 0}
              fallback={
                <div class="palette-empty">No matching commands</div>
              }
            >
              <For each={filtered()}>
                {(cmd, idx) => (
                  <button
                    class={`palette-item ${
                      activeIdx() === idx() ? "active" : ""
                    }`}
                    onMouseEnter={() => setActiveIdx(idx())}
                    onClick={() => execute(cmd)}
                  >
                    <span class="palette-item-left">
                      <Show when={cmd.accent}>
                        <span
                          class="album-dot"
                          style={{ background: cmd.accent }}
                        />
                      </Show>
                      <span>{cmd.label}</span>
                    </span>
                    <span class="palette-item-right">
                      <span class="palette-group">{cmd.group}</span>
                      <Show when={cmd.shortcut}>
                        <kbd class="kbd-badge">{cmd.shortcut}</kbd>
                      </Show>
                    </span>
                  </button>
                )}
              </For>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
