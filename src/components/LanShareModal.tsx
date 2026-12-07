import { Show, createSignal } from "solid-js";
import { Check, Copy, Lock, Radio, ShieldCheck, Users, X } from "lucide-solid";
import type { LanServerStatus } from "../types";

interface LanShareModalProps {
  open: boolean;
  status: LanServerStatus;
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function LanShareModal(props: LanShareModalProps) {
  const [copied, setCopied] = createSignal<string | null>(null);

  const shareLink = () => {
    const u = props.status.url;
    const p = props.status.pin;
    if (!u) return "";
    return p ? `${u}/?pin=${p}` : u;
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      props.onToast(`Copied ${label}`);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      props.onToast("Failed to copy to clipboard");
    }
  };

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <div
          class="modal-card"
          style={{ width: "440px", "max-width": "92vw" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="modal-header">
            <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <Radio
                size={16}
                style={{
                  color: props.status.running ? "#4ade80" : "var(--text-muted)",
                }}
              />
              <h3 style={{ margin: 0 }}>Share Active Library on LAN</h3>
            </div>
            <button class="icon-btn" onClick={props.onClose}>
              <X size={15} />
            </button>
          </div>

          <div class="modal-body" style={{ display: "flex", "flex-direction": "column", gap: "14px" }}>
            <p
              style={{
                margin: 0,
                "font-size": "12px",
                color: "var(--text-muted)",
                "line-height": "1.5",
              }}
            >
              Serves Pho directly from this computer over your local Wi-Fi. Other devices
              can browse, rate, tag, and edit albums &amp; spreads in the active library
              in real time.
            </p>

            <div
              style={{
                display: "flex",
                "align-items": "flex-start",
                gap: "8px",
                padding: "9px 11px",
                "border-radius": "8px",
                background: "rgba(255,255,255,0.03)",
                border: "1px solid var(--border)",
                "font-size": "11.5px",
                color: "var(--text-muted)",
              }}
            >
              <ShieldCheck size={15} style={{ color: "var(--accent)", "flex-shrink": 0, "margin-top": "1px" }} />
              <span>
                <strong>DB-only access:</strong> LAN clients can never write files to disk,
                add/remove folders, switch libraries, or run exports.
              </span>
            </div>

            <Show
              when={props.status.running}
              fallback={
                <div style={{ display: "flex", "justify-content": "flex-end", gap: "8px", "margin-top": "4px" }}>
                  <button class="btn-secondary" onClick={props.onClose}>
                    Close
                  </button>
                  <button
                    class="btn-primary"
                    disabled={props.busy}
                    onClick={props.onStart}
                  >
                    <Radio size={13} />
                    <span>{props.busy ? "Starting..." : "Start LAN Server"}</span>
                  </button>
                </div>
              }
            >
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "10px",
                  padding: "12px",
                  "border-radius": "8px",
                  background: "rgba(74, 222, 128, 0.06)",
                  border: "1px solid rgba(74, 222, 128, 0.25)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    "font-size": "12px",
                  }}
                >
                  <span style={{ color: "#4ade80", "font-weight": 600 }}>
                    ● Server Running
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      "align-items": "center",
                      gap: "5px",
                      color: "var(--text-muted)",
                    }}
                  >
                    <Users size={13} />
                    <span>
                      {props.status.connected_clients} client
                      {props.status.connected_clients === 1 ? "" : "s"} connected
                    </span>
                  </span>
                </div>

                <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                  <label style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    LAN URL
                  </label>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <input
                      class="input"
                      readOnly
                      value={props.status.url ?? ""}
                      style={{ flex: 1, "font-family": "monospace", "font-size": "12px" }}
                    />
                    <button
                      class="btn-secondary"
                      onClick={() => void copyText("URL", props.status.url ?? "")}
                      title="Copy URL"
                    >
                      {copied() === "URL" ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                </div>

                <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                  <label style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                    6-Digit Access PIN
                  </label>
                  <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                    <input
                      class="input"
                      readOnly
                      value={props.status.pin ?? ""}
                      style={{
                        width: "120px",
                        "font-family": "monospace",
                        "font-size": "15px",
                        "letter-spacing": "0.18em",
                        "text-align": "center",
                        "font-weight": 600,
                      }}
                    />
                    <button
                      class="btn-secondary"
                      onClick={() => void copyText("PIN", props.status.pin ?? "")}
                    >
                      {copied() === "PIN" ? <Check size={13} /> : <Copy size={13} />}
                      <span>Copy PIN</span>
                    </button>
                    <button
                      class="btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => void copyText("Direct Link", shareLink())}
                      title="Copies a one-click link that includes the PIN"
                    >
                      {copied() === "Direct Link" ? <Check size={13} /> : <Copy size={13} />}
                      <span>Copy Link + PIN</span>
                    </button>
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", "justify-content": "space-between", "margin-top": "4px" }}>
                <button
                  class="btn-secondary"
                  style={{ color: "#f87171", "border-color": "rgba(248,113,113,0.35)" }}
                  disabled={props.busy}
                  onClick={props.onStop}
                >
                  Stop Sharing
                </button>
                <button class="btn-secondary" onClick={props.onClose}>
                  Done
                </button>
              </div>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}

interface RemotePinGateProps {
  onSubmit: (pin: string) => Promise<boolean>;
}

export function RemotePinGate(props: RemotePinGateProps) {
  const [pin, setPin] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const cleaned = pin().trim();
    if (!cleaned) return;
    setSubmitting(true);
    setError(null);
    try {
      const ok = await props.onSubmit(cleaned);
      if (!ok) {
        setError("Incorrect PIN. Check the PIN shown on the host computer.");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        display: "flex",
        "align-items": "center",
        "justify-content": "center",
        width: "100vw",
        height: "100vh",
        background: "var(--bg-app)",
        color: "var(--text-primary)",
        padding: "20px",
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        class="modal-card"
        style={{
          width: "360px",
          "max-width": "100%",
          padding: "22px",
          display: "flex",
          "flex-direction": "column",
          gap: "14px",
        }}
      >
        <div style={{ display: "flex", "align-items": "center", gap: "9px" }}>
          <Lock size={18} style={{ color: "var(--accent)" }} />
          <h3 style={{ margin: 0 }}>Connect to Pho Host</h3>
        </div>
        <p style={{ margin: 0, "font-size": "12.5px", color: "var(--text-muted)", "line-height": "1.5" }}>
          Enter the 6-digit PIN shown in the host Pho app&rsquo;s{" "}
          <strong>Share on LAN</strong> panel.
        </p>
        <input
          class="input"
          type="text"
          inputMode="numeric"
          autocomplete="one-time-code"
          placeholder="000000"
          maxLength={6}
          autofocus
          value={pin()}
          onInput={(e) => setPin(e.currentTarget.value)}
          style={{
            "font-family": "monospace",
            "font-size": "20px",
            "letter-spacing": "0.28em",
            "text-align": "center",
            padding: "10px",
          }}
        />
        <Show when={error()}>
          {(err) => (
            <div style={{ color: "#f87171", "font-size": "12px" }}>{err()}</div>
          )}
        </Show>
        <button
          type="submit"
          class="btn-primary"
          disabled={submitting() || pin().trim().length === 0}
          style={{ "justify-content": "center", padding: "9px 14px" }}
        >
          {submitting() ? "Connecting..." : "Unlock Library"}
        </button>
      </form>
    </div>
  );
}
