export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function isRemote(): boolean {
  return (
    typeof window !== "undefined" &&
    !isTauri() &&
    Boolean((window as unknown as { __PHO_REMOTE__?: boolean }).__PHO_REMOTE__)
  );
}

export function hasFileSystemAccess(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

type Listener<T> = (payload: T) => void;

const listeners = new Map<string, Set<Listener<unknown>>>();

export function emitWebEvent<T>(event: string, payload: T): void {
  const set = listeners.get(event);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(payload);
    } catch (err) {
      console.error(`[pho-web] event listener error for ${event}:`, err);
    }
  }
}

export function listenWebEvent<T>(
  event: string,
  handler: (payload: T) => void
): () => void {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  const wrapped = handler as Listener<unknown>;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}
