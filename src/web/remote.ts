import { emitWebEvent } from "./runtime";

export interface RemoteAuthStatus {
  authenticated: boolean;
  active_library: string;
}

export async function checkRemoteAuth(): Promise<RemoteAuthStatus> {
  const res = await fetch("/api/auth/status", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Host auth check failed (${res.status})`);
  }
  return (await res.json()) as RemoteAuthStatus;
}

export async function submitRemotePin(pin: string): Promise<boolean> {
  const res = await fetch("/api/auth", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: pin.trim() }),
  });
  if (res.ok) {
    return true;
  }
  return false;
}

export async function remoteInvoke<T>(
  cmd: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch(`/api/${encodeURIComponent(cmd)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });

  if (res.status === 401) {
    emitWebEvent("pho-auth-required", {});
    throw new Error("Authentication required");
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof (parsed as { error: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  return parsed as T;
}

let eventSource: EventSource | null = null;

export function connectRemoteEvents(): () => void {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  const es = new EventSource("/api/events", { withCredentials: true });
  es.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data);
      emitWebEvent("pho-sync", data);
    } catch {
      // Ignore malformed/keepalive payloads
    }
  };
  eventSource = es;
  return () => {
    if (eventSource === es) {
      es.close();
      eventSource = null;
    }
  };
}
