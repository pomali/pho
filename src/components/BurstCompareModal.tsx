import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Check, Copy, EyeOff, Sparkles, X } from "lucide-solid";
import {
  formatBytes,
  formatDateTime,
  thumbUrl,
  type PhotoRecord,
} from "../types";
import {
  ensurePhashes,
  hammingDistance,
  phashSimilarityPct,
} from "../utils/phash";

interface BurstCompareModalProps {
  open: boolean;
  photos: PhotoRecord[];
  onHidePhotos: (photoIds: number[]) => Promise<void>;
  onOpenLightbox: (photoId: number) => void;
  onClose: () => void;
}

interface BurstGroup {
  id: string;
  reason: "burst" | "duplicate" | "visual";
  photos: PhotoRecord[];
  bestId: number;
  matchPct?: number;
}

export function BurstCompareModal(props: BurstCompareModalProps) {
  const [windowSec, setWindowSec] = createSignal(5);
  const [dhashThresh, setDhashThresh] = createSignal(10);
  const [hashMap, setHashMap] = createSignal<Map<number, string>>(new Map());
  const [hashingProgress, setHashingProgress] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  createEffect(() => {
    if (!props.open) return;
    const list = props.photos.filter((p) => !p.is_hidden);
    if (list.length === 0) return;
    void ensurePhashes(list, (done, total) => {
      if (done < total) setHashingProgress(`Hashing ${done}/${total}...`);
      else setHashingProgress(null);
    }).then((map) => {
      setHashMap(map);
      setHashingProgress(null);
    });
  });

  const groups = createMemo<BurstGroup[]>(() => {
    const visible = props.photos.filter((p) => !p.is_hidden);
    if (visible.length < 2) return [];

    const out: BurstGroup[] = [];
    const groupedIds = new Set<number>();
    const hashes = hashMap();

    // 1. True Exact Duplicates: same file_size + dimensions AND visually identical dHash (<= 2 bits)
    // (Fujifilm .HIF and some cameras produce identical file sizes for totally different photos,
    //  so we MUST verify visual hash before calling them duplicates.)
    if (hashes.size >= 2) {
      const bySig = new Map<string, PhotoRecord[]>();
      for (const p of visible) {
        if (!hashes.has(p.id)) continue;
        const sig = `${p.file_size}:${p.width}x${p.height}`;
        let list = bySig.get(sig);
        if (!list) {
          list = [];
          bySig.set(sig, list);
        }
        list.push(p);
      }
      for (const [sig, list] of bySig.entries()) {
        if (list.length < 2) continue;
        const used = new Set<number>();
        for (let i = 0; i < list.length; i++) {
          if (used.has(list[i].id)) continue;
          const anchor = list[i];
          const ha = hashes.get(anchor.id)!;
          const cluster = [anchor];
          for (let j = i + 1; j < list.length; j++) {
            if (used.has(list[j].id)) continue;
            const hb = hashes.get(list[j].id)!;
            if (
              hammingDistance(ha, hb) <= 2 &&
              Math.abs(anchor.brightness - list[j].brightness) < 0.08 &&
              Math.abs(anchor.warmth - list[j].warmth) < 0.15
            ) {
              cluster.push(list[j]);
            }
          }
          if (cluster.length >= 2) {
            const sorted = [...cluster].sort(
              (a, b) => b.sharpness - a.sharpness || a.id - b.id
            );
            sorted.forEach((p) => {
              used.add(p.id);
              groupedIds.add(p.id);
            });
            out.push({
              id: `dup-${sig}-${anchor.id}`,
              reason: "duplicate",
              photos: sorted,
              bestId: sorted[0].id,
              matchPct: 100,
            });
          }
        }
      }
    }

    // 2. Perceptual Hash (dHash) visual near-duplicates using anchor clustering (prevents chaining)
    const thresh = dhashThresh();
    if (thresh > 0 && hashes.size >= 2) {
      const candidates = visible
        .filter((p) => !groupedIds.has(p.id) && hashes.has(p.id))
        .slice(0, 1500);
      const used = new Set<number>();

      for (let i = 0; i < candidates.length; i++) {
        const anchor = candidates[i];
        if (used.has(anchor.id)) continue;
        const ha = hashes.get(anchor.id)!;
        const cluster: PhotoRecord[] = [anchor];
        let worstDist = 0;

        for (let j = i + 1; j < candidates.length; j++) {
          const other = candidates[j];
          if (used.has(other.id)) continue;
          if (Math.abs(anchor.aspect_ratio - other.aspect_ratio) > 0.25) continue;
          if (Math.abs(anchor.brightness - other.brightness) > 0.22) continue;
          const hb = hashes.get(other.id)!;
          const dist = hammingDistance(ha, hb);
          if (dist <= thresh) {
            cluster.push(other);
            if (dist > worstDist) worstDist = dist;
          }
        }

        if (cluster.length >= 2) {
          const sorted = [...cluster].sort(
            (a, b) => b.sharpness - a.sharpness || a.id - b.id
          );
          sorted.forEach((p) => {
            used.add(p.id);
            groupedIds.add(p.id);
          });
          out.push({
            id: `vis-${anchor.id}`,
            reason: "visual",
            photos: sorted,
            bestId: sorted[0].id,
            matchPct: phashSimilarityPct(
              hashes.get(sorted[0].id)!,
              hashes.get(sorted[1].id)!
            ),
          });
        }
      }
    }

    // 3. Time-window bursts among remaining photos (when Burst window > 0)
    const maxGap = windowSec();
    if (maxGap > 0) {
      const remaining = visible
        .filter((p) => !groupedIds.has(p.id))
        .sort((a, b) => a.taken_at - b.taken_at || a.id - b.id);

      let cur: PhotoRecord[] = [];

      const flush = () => {
        if (cur.length >= 2) {
          const best = [...cur].sort((a, b) => b.sharpness - a.sharpness)[0];
          out.push({
            id: `burst-${cur[0].id}`,
            reason: "burst",
            photos: cur,
            bestId: best.id,
          });
        }
        cur = [];
      };

      for (const p of remaining) {
        if (cur.length === 0) {
          cur.push(p);
          continue;
        }
        const prev = cur[cur.length - 1];
        const dt = Math.abs(p.taken_at - prev.taken_at);
        const arDiff = Math.abs(p.aspect_ratio - prev.aspect_ratio);
        if (dt <= maxGap && arDiff < 0.25) {
          cur.push(p);
        } else {
          flush();
          cur.push(p);
        }
      }
      flush();
    }

    return out;
  });

  const totalExtra = createMemo(() =>
    groups().reduce((sum, g) => sum + (g.photos.length - 1), 0)
  );

  const keepOneInGroup = async (group: BurstGroup, keepId: number) => {
    const toHide = group.photos.filter((p) => p.id !== keepId).map((p) => p.id);
    if (toHide.length === 0) return;
    setBusy(true);
    try {
      await props.onHidePhotos(toHide);
    } finally {
      setBusy(false);
    }
  };

  const keepSharpestAll = async () => {
    const toHide: number[] = [];
    for (const g of groups()) {
      for (const p of g.photos) {
        if (p.id !== g.bestId) toHide.push(p.id);
      }
    }
    if (toHide.length === 0) return;
    setBusy(true);
    try {
      await props.onHidePhotos(toHide);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <div
          class="modal-card"
          style={{ "max-width": "860px", width: "92vw" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="modal-header">
            <span style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <Copy size={15} style={{ color: "var(--accent)" }} />
              <span>Bursts & Duplicates</span>
              <span class="album-meta-pill">
                {groups().length} group{groups().length === 1 ? "" : "s"} ·{" "}
                {totalExtra()} extra shot{totalExtra() === 1 ? "" : "s"}
              </span>
            </span>
            <button class="icon-btn" onClick={props.onClose}>
              <X size={16} />
            </button>
          </div>

          <div
            style={{
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              padding: "10px 18px",
              "border-bottom": "1px solid var(--border)",
              gap: "10px",
              "flex-wrap": "wrap",
            }}
          >
            <div style={{ display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
              <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                <span style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                  Visual dHash:
                </span>
                {[
                  { label: "Off", val: 0 },
                  { label: "Strict", val: 6 },
                  { label: "Normal", val: 10 },
                  { label: "Loose", val: 14 },
                ].map((opt) => (
                  <button
                    class={`mini-chip ${dhashThresh() === opt.val ? "active" : ""}`}
                    onClick={() => setDhashThresh(opt.val)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                <span style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                  Time Burst:
                </span>
                {[
                  { label: "Off", val: 0 },
                  { label: "2s", val: 2 },
                  { label: "5s", val: 5 },
                  { label: "15s", val: 15 },
                  { label: "60s", val: 60 },
                ].map((opt) => (
                  <button
                    class={`mini-chip ${windowSec() === opt.val ? "active" : ""}`}
                    onClick={() => setWindowSec(opt.val)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <Show when={hashingProgress()}>
                {(msg) => (
                  <span style={{ "font-size": "11px", color: "var(--accent)" }}>
                    {msg()}
                  </span>
                )}
              </Show>
            </div>

            <Show when={groups().length > 0}>
              <button
                class="btn-primary"
                disabled={busy()}
                onClick={() => void keepSharpestAll()}
              >
                <Sparkles size={13} />
                <span>Keep Sharpest in All ({totalExtra()} hidden)</span>
              </button>
            </Show>
          </div>

          <div
            class="modal-body"
            style={{ "max-height": "68vh", "overflow-y": "auto", gap: "14px" }}
          >
            <Show
              when={groups().length > 0}
              fallback={
                <div
                  style={{
                    padding: "36px 16px",
                    "text-align": "center",
                    color: "var(--text-muted)",
                    "font-size": "13px",
                  }}
                >
                  No bursts or duplicate photos detected within {windowSec()}s in the
                  current view.
                </div>
              }
            >
              <For each={groups()}>
                {(group) => (
                  <div
                    style={{
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border)",
                      "border-radius": "10px",
                      padding: "10px 12px",
                      display: "flex",
                      "flex-direction": "column",
                      gap: "10px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        "align-items": "center",
                        "justify-content": "space-between",
                        gap: "8px",
                      }}
                    >
                      <div style={{ display: "flex", "align-items": "center", gap: "8px" }}>
                        <span class="album-meta-pill">
                          {group.reason === "duplicate"
                            ? "Exact Duplicate"
                            : group.reason === "visual"
                              ? `Visual Match${group.matchPct ? ` ${group.matchPct}%` : ""}`
                              : "Burst"}{" "}
                          · {group.photos.length} photos
                        </span>
                        <span style={{ "font-size": "11px", color: "var(--text-muted)" }}>
                          {formatDateTime(group.photos[0].taken_at)}
                        </span>
                      </div>
                      <button
                        class="btn-secondary"
                        disabled={busy()}
                        onClick={() => void keepOneInGroup(group, group.bestId)}
                      >
                        <EyeOff size={12} />
                        <span>Keep Sharpest</span>
                      </button>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        "grid-template-columns": "repeat(auto-fill, minmax(150px, 1fr))",
                        gap: "8px",
                      }}
                    >
                      <For each={group.photos}>
                        {(p) => {
                          const isBest = () => p.id === group.bestId;
                          return (
                            <div
                              style={{
                                background: "var(--bg-canvas)",
                                border: isBest()
                                  ? "1.5px solid #5aa469"
                                  : "1px solid var(--border)",
                                "border-radius": "8px",
                                overflow: "hidden",
                                display: "flex",
                                "flex-direction": "column",
                              }}
                            >
                              <div
                                style={{
                                  position: "relative",
                                  "aspect-ratio": "4 / 3",
                                  background: "#0d0e11",
                                  cursor: "pointer",
                                }}
                                onDblClick={() => props.onOpenLightbox(p.id)}
                                title="Double-click to inspect in Lightbox"
                              >
                                <img
                                  src={thumbUrl(p.thumb_key)}
                                  alt={p.file_name}
                                  style={{
                                    width: "100%",
                                    height: "100%",
                                    "object-fit": "cover",
                                    display: "block",
                                  }}
                                />
                                <Show when={isBest()}>
                                  <span
                                    style={{
                                      position: "absolute",
                                      top: "6px",
                                      left: "6px",
                                      background: "#5aa469",
                                      color: "#0b140d",
                                      "font-size": "10px",
                                      "font-weight": 700,
                                      padding: "2px 6px",
                                      "border-radius": "4px",
                                    }}
                                  >
                                    Sharpest
                                  </span>
                                </Show>
                                <span
                                  style={{
                                    position: "absolute",
                                    bottom: "5px",
                                    right: "5px",
                                    background: "rgba(15,16,20,0.8)",
                                    color: "var(--text-primary)",
                                    "font-size": "10px",
                                    padding: "1px 5px",
                                    "border-radius": "4px",
                                  }}
                                >
                                  {Math.round(p.sharpness * 100)}% sharp
                                </span>
                              </div>
                              <div
                                style={{
                                  padding: "6px 8px",
                                  display: "flex",
                                  "flex-direction": "column",
                                  gap: "4px",
                                }}
                              >
                                <div
                                  style={{
                                    "font-size": "11px",
                                    "white-space": "nowrap",
                                    overflow: "hidden",
                                    "text-overflow": "ellipsis",
                                  }}
                                  title={p.file_name}
                                >
                                  {p.file_name}
                                </div>
                                <div
                                  style={{
                                    "font-size": "10px",
                                    color: "var(--text-muted)",
                                    display: "flex",
                                    "justify-content": "space-between",
                                  }}
                                >
                                  <span>{p.width}×{p.height}</span>
                                  <span>{formatBytes(p.file_size)}</span>
                                </div>
                                <button
                                  class="btn-secondary"
                                  style={{
                                    "margin-top": "2px",
                                    padding: "3px 6px",
                                    "font-size": "11px",
                                    "justify-content": "center",
                                  }}
                                  disabled={busy()}
                                  onClick={() => void keepOneInGroup(group, p.id)}
                                >
                                  <Check size={11} />
                                  <span>Keep Only This</span>
                                </button>
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div class="modal-footer">
            <span style={{ "font-size": "11px", color: "var(--text-muted)", "margin-right": "auto" }}>
              Hiding is non-destructive — original files are never touched and can be
              restored anytime.
            </span>
            <button class="btn-secondary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
