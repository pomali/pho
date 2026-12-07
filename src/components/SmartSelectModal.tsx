import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Check, Plus, Sparkles, Trash2, Wand2, X } from "lucide-solid";
import {
  COLOR_FAMILIES,
  thumbUrl,
  type AlbumRecord,
  type PhotoRecord,
  type TagRecord,
} from "../types";
import {
  indexPhotosWithClip,
  semanticSearchPhotos,
} from "../ml/semanticEngine";
import { ensurePhashes, hammingDistance } from "../utils/phash";

interface SmartSelectModalProps {
  open: boolean;
  albums: AlbumRecord[];
  defaultAlbumId: number | null;
  tags: TagRecord[];
  allPhotos: PhotoRecord[];
  onApplySelection: (albumId: number, photoIds: number[]) => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

type BucketKind = "tag" | "concept" | "color" | "best";

interface QuotaBucket {
  uid: number;
  kind: BucketKind;
  tagId: number | null;
  concept: string;
  colorFamily: string;
  count: number;
}

interface ProposedPick {
  photo: PhotoRecord;
  bucketLabel: string;
  reason: string;
  checked: boolean;
}

let bucketUidSeq = 1;

export function SmartSelectModal(props: SmartSelectModalProps) {
  const [albumId, setAlbumId] = createSignal<number | null>(null);
  const [buckets, setBuckets] = createSignal<QuotaBucket[]>([]);
  const [skipInAlbum, setSkipInAlbum] = createSignal(true);
  const [skipOtherAlbums, setSkipOtherAlbums] = createSignal(false);
  const [avoidSimilar, setAvoidSimilar] = createSignal(true);
  const [preferCrisp, setPreferCrisp] = createSignal(true);
  const [computing, setComputing] = createSignal(false);
  const [statusMsg, setStatusMsg] = createSignal<string | null>(null);
  const [picks, setPicks] = createSignal<ProposedPick[]>([]);
  const [applying, setApplying] = createSignal(false);

  createEffect(() => {
    if (!props.open) return;
    const target = props.defaultAlbumId ?? props.albums[0]?.id ?? null;
    setAlbumId(target);
    setPicks([]);
    setStatusMsg(null);

    const album = props.albums.find((a) => a.id === target);
    const needed =
      album && album.target_photo_count > album.photo_count
        ? album.target_photo_count - album.photo_count
        : 12;

    if (buckets().length === 0) {
      const firstTag = props.tags[0]?.id ?? null;
      setBuckets([
        {
          uid: bucketUidSeq++,
          kind: firstTag ? "tag" : "best",
          tagId: firstTag,
          concept: "",
          colorFamily: COLOR_FAMILIES[0].key,
          count: Math.max(1, Math.min(20, needed)),
        },
      ]);
    }
  });

  const selectedAlbum = createMemo(
    () => props.albums.find((a) => a.id === albumId()) ?? null
  );

  const totalRequested = createMemo(() =>
    buckets().reduce((s, b) => s + Math.max(0, b.count), 0)
  );

  const checkedCount = createMemo(
    () => picks().filter((p) => p.checked).length
  );

  const addBucket = () => {
    setBuckets((prev) => [
      ...prev,
      {
        uid: bucketUidSeq++,
        kind: "concept",
        tagId: props.tags[0]?.id ?? null,
        concept: "",
        colorFamily: COLOR_FAMILIES[0].key,
        count: 6,
      },
    ]);
  };

  const updateBucket = (uid: number, patch: Partial<QuotaBucket>) => {
    setBuckets((prev) =>
      prev.map((b) => (b.uid === uid ? { ...b, ...patch } : b))
    );
  };

  const removeBucket = (uid: number) => {
    setBuckets((prev) => prev.filter((b) => b.uid !== uid));
  };

  const bucketLabel = (b: QuotaBucket): string => {
    if (b.kind === "tag") {
      const t = props.tags.find((x) => x.id === b.tagId);
      return t ? `#${t.name}` : "Tag";
    }
    if (b.kind === "concept") return `AI: “${b.concept.trim() || "concept"}”`;
    if (b.kind === "color") {
      const c = COLOR_FAMILIES.find((x) => x.key === b.colorFamily);
      return c ? `Color: ${c.label}` : "Color";
    }
    return "Best Overall";
  };

  const computeSelection = async () => {
    const album = selectedAlbum();
    if (!album) {
      props.onToast("Create or select an album first");
      return;
    }

    const activeBuckets = buckets().filter((b) => b.count > 0);
    if (activeBuckets.length === 0) {
      props.onToast("Add at least one tag, concept, or quota");
      return;
    }

    setComputing(true);
    setPicks([]);

    try {
      // Base candidate pool (non-hidden)
      const basePool = props.allPhotos.filter((p) => {
        if (p.is_hidden) return false;
        if (skipInAlbum() && p.album_ids.includes(album.id)) return false;
        if (
          skipOtherAlbums() &&
          p.album_ids.some((aid) => aid !== album.id)
        ) {
          return false;
        }
        return true;
      });

      if (basePool.length === 0) {
        setStatusMsg("No eligible photos match your exclusion settings.");
        return;
      }

      // Compute dHashes if diversity/dedupe is enabled
      let hashMap = new Map<number, string>();
      if (avoidSimilar()) {
        setStatusMsg("Computing perceptual hashes for visual diversity...");
        hashMap = await ensurePhashes(basePool);
      }

      // If any bucket uses AI Concept, ensure CLIP embeddings exist
      const hasConcept = activeBuckets.some(
        (b) => b.kind === "concept" && b.concept.trim().length > 0
      );
      if (hasConcept) {
        setStatusMsg("Indexing photos with local CLIP model...");
        await indexPhotosWithClip(basePool);
      }

      const pageAr = album.page_width_mm / Math.max(1, album.page_height_mm);
      const chosenIds = new Set<number>();
      const chosenHashes: string[] = [];
      const chosenTimes: number[] = [];
      const finalPicks: ProposedPick[] = [];

      for (const b of activeBuckets) {
        const label = bucketLabel(b);
        let candidates: Array<{ photo: PhotoRecord; topicScore: number; note: string }> =
          [];

        if (b.kind === "tag") {
          if (!b.tagId) continue;
          candidates = basePool
            .filter((p) => !chosenIds.has(p.id) && p.tag_ids.includes(b.tagId!))
            .map((p) => ({ photo: p, topicScore: 1.0, note: label }));
        } else if (b.kind === "color") {
          candidates = basePool
            .filter(
              (p) => !chosenIds.has(p.id) && p.color_family === b.colorFamily
            )
            .map((p) => ({
              photo: p,
              topicScore: 0.8 + p.saturation * 0.2,
              note: label,
            }));
        } else if (b.kind === "concept") {
          const q = b.concept.trim();
          if (!q) continue;
          setStatusMsg(`Searching CLIP concept “${q}”...`);
          const hits = await semanticSearchPhotos(q, basePool, 0.19);
          const byId = new Map(basePool.map((p) => [p.id, p]));
          candidates = hits
            .filter((h) => !chosenIds.has(h.photoId))
            .map((h) => ({
              photo: byId.get(h.photoId)!,
              topicScore: h.score * 3.0,
              note: `${Math.round(h.score * 100)}% AI match`,
            }))
            .filter((c) => Boolean(c.photo));
        } else {
          candidates = basePool
            .filter((p) => !chosenIds.has(p.id))
            .map((p) => ({
              photo: p,
              topicScore: 0.7,
              note: `${Math.round(p.sharpness * 100)}% sharp`,
            }));
        }

        // Greedy diversity-aware selection for this bucket
        const pickedForBucket: ProposedPick[] = [];
        const remaining = [...candidates];

        while (pickedForBucket.length < b.count && remaining.length > 0) {
          let bestIdx = -1;
          let bestScore = -Infinity;

          for (let i = 0; i < remaining.length; i++) {
            const c = remaining[i];
            const p = c.photo;
            const ph = hashMap.get(p.id) ?? "";

            // Visual duplicate check via dHash
            let dupPenalty = 0;
            if (avoidSimilar() && ph) {
              for (const existingH of chosenHashes) {
                const dist = hammingDistance(ph, existingH);
                if (dist <= 6) {
                  dupPenalty = 10.0; // almost identical — strongly reject
                  break;
                } else if (dist <= 11) {
                  dupPenalty = Math.max(dupPenalty, 1.5);
                }
              }
            }

            // Temporal diversity bonus (avoid clumping shots seconds apart)
            let timePenalty = 0;
            for (const ts of chosenTimes) {
              const dt = Math.abs(p.taken_at - ts);
              if (dt < 20) {
                timePenalty = Math.max(timePenalty, 0.9);
              } else if (dt < 180) {
                timePenalty = Math.max(timePenalty, 0.25);
              }
            }

            // Sharpness & album orientation fit
            const sharpBonus = preferCrisp()
              ? p.sharpness * 0.9 - (p.sharpness < 0.28 ? 0.6 : 0)
              : p.sharpness * 0.25;
            const arDiff = Math.abs(Math.log((p.aspect_ratio || 1) / pageAr));
            const fitBonus = Math.max(0, 0.25 - arDiff * 0.25);

            const score =
              c.topicScore + sharpBonus + fitBonus - dupPenalty - timePenalty;
            if (score > bestScore) {
              bestScore = score;
              bestIdx = i;
            }
          }

          if (bestIdx < 0) break;
          // If only near-duplicates remain (score << 0), stop early rather than adding duplicates
          if (avoidSimilar() && bestScore < -4.0) break;

          const winner = remaining.splice(bestIdx, 1)[0];
          chosenIds.add(winner.photo.id);
          const wh = hashMap.get(winner.photo.id);
          if (wh) chosenHashes.push(wh);
          chosenTimes.push(winner.photo.taken_at);

          pickedForBucket.push({
            photo: winner.photo,
            bucketLabel: label,
            reason: winner.note,
            checked: true,
          });
        }

        finalPicks.push(...pickedForBucket);
      }

      setPicks(finalPicks);
      setStatusMsg(
        finalPicks.length > 0
          ? `Found ${finalPicks.length} photo${finalPicks.length === 1 ? "" : "s"} tailored for “${album.name}”. Uncheck any you want to skip.`
          : "No matching photos found for these quotas."
      );
    } catch (e) {
      props.onToast(`Smart selection failed: ${String(e)}`);
      setStatusMsg(String(e));
    } finally {
      setComputing(false);
    }
  };

  const handleApply = async () => {
    const album = selectedAlbum();
    if (!album) return;
    const ids = picks()
      .filter((p) => p.checked)
      .map((p) => p.photo.id);
    if (ids.length === 0) return;

    setApplying(true);
    try {
      await props.onApplySelection(album.id, ids);
      props.onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <Show when={props.open}>
      <div class="modal-backdrop" onClick={props.onClose}>
        <div
          class="modal-card"
          style={{ "max-width": "820px", width: "92vw" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="modal-header">
            <span style={{ display: "flex", "align-items": "center", gap: "8px" }}>
              <Wand2 size={15} style={{ color: "var(--accent)" }} />
              <span>Smart Auto-Select into Album</span>
            </span>
            <button class="icon-btn" onClick={props.onClose}>
              <X size={16} />
            </button>
          </div>

          <div
            class="modal-body"
            style={{ "max-height": "72vh", "overflow-y": "auto", gap: "12px" }}
          >
            {/* Target Album */}
            <div class="field">
              <label class="field-label">Target Album</label>
              <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
                <select
                  class="select-input"
                  style={{ flex: 1 }}
                  value={albumId() ?? ""}
                  onChange={(e) => setAlbumId(Number(e.currentTarget.value) || null)}
                >
                  <For each={props.albums}>
                    {(a) => (
                      <option value={a.id}>
                        {a.name} ({a.photo_count}
                        {a.target_photo_count > 0
                          ? ` / ${a.target_photo_count} expected`
                          : " photos"}
                        )
                      </option>
                    )}
                  </For>
                </select>
                <span class="album-meta-pill">
                  Requesting {totalRequested()} photo
                  {totalRequested() === 1 ? "" : "s"}
                </span>
              </div>
            </div>

            {/* Quota Buckets */}
            <div class="field">
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "space-between",
                }}
              >
                <label class="field-label">
                  Selection Quotas (mix tags, AI concepts, colors, or best overall)
                </label>
                <button
                  type="button"
                  class="mini-chip"
                  onClick={addBucket}
                >
                  <Plus size={11} /> Add Quota
                </button>
              </div>

              <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
                <For each={buckets()}>
                  {(b) => (
                    <div
                      style={{
                        display: "flex",
                        gap: "6px",
                        "align-items": "center",
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border)",
                        "border-radius": "8px",
                        padding: "6px 8px",
                      }}
                    >
                      <select
                        class="select-input"
                        style={{ width: "125px" }}
                        value={b.kind}
                        onChange={(e) =>
                          updateBucket(b.uid, {
                            kind: e.currentTarget.value as BucketKind,
                          })
                        }
                      >
                        <option value="tag">Tag</option>
                        <option value="concept">AI Concept</option>
                        <option value="color">Color</option>
                        <option value="best">Best Overall</option>
                      </select>

                      <Show when={b.kind === "tag"}>
                        <select
                          class="select-input"
                          style={{ flex: 1 }}
                          value={b.tagId ?? ""}
                          onChange={(e) =>
                            updateBucket(b.uid, {
                              tagId: Number(e.currentTarget.value) || null,
                            })
                          }
                        >
                          <option value="">Select tag...</option>
                          <For each={props.tags}>
                            {(t) => (
                              <option value={t.id}>
                                #{t.name} ({t.photo_count})
                              </option>
                            )}
                          </For>
                        </select>
                      </Show>

                      <Show when={b.kind === "concept"}>
                        <input
                          class="inline-input"
                          style={{ flex: 1 }}
                          placeholder="e.g. beach sunset, food, dog, architecture..."
                          value={b.concept}
                          onInput={(e) =>
                            updateBucket(b.uid, {
                              concept: e.currentTarget.value,
                            })
                          }
                        />
                      </Show>

                      <Show when={b.kind === "color"}>
                        <select
                          class="select-input"
                          style={{ flex: 1 }}
                          value={b.colorFamily}
                          onChange={(e) =>
                            updateBucket(b.uid, {
                              colorFamily: e.currentTarget.value,
                            })
                          }
                        >
                          <For each={COLOR_FAMILIES}>
                            {(c) => <option value={c.key}>{c.label}</option>}
                          </For>
                        </select>
                      </Show>

                      <Show when={b.kind === "best"}>
                        <span
                          style={{
                            flex: 1,
                            "font-size": "12px",
                            color: "var(--text-muted)",
                            padding: "0 6px",
                          }}
                        >
                          Highest sharpness &amp; visual diversity across library
                        </span>
                      </Show>

                      <input
                        type="number"
                        class="inline-input"
                        style={{ width: "68px", "text-align": "center" }}
                        min={1}
                        max={200}
                        value={b.count}
                        onInput={(e) =>
                          updateBucket(b.uid, {
                            count: Math.max(1, Number(e.currentTarget.value) || 1),
                          })
                        }
                        title="How many photos to pick"
                      />

                      <button
                        type="button"
                        class="icon-btn danger"
                        disabled={buckets().length <= 1}
                        onClick={() => removeBucket(b.uid)}
                        title="Remove quota"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </div>

            {/* Smart Constraints */}
            <div
              style={{
                display: "flex",
                "flex-wrap": "wrap",
                gap: "12px",
                "font-size": "12px",
                color: "var(--text-secondary)",
              }}
            >
              <label style={{ display: "flex", "align-items": "center", gap: "5px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipInAlbum()}
                  onChange={(e) => setSkipInAlbum(e.currentTarget.checked)}
                />
                Skip photos already in this album
              </label>
              <label style={{ display: "flex", "align-items": "center", gap: "5px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipOtherAlbums()}
                  onChange={(e) => setSkipOtherAlbums(e.currentTarget.checked)}
                />
                Skip photos in other albums
              </label>
              <label style={{ display: "flex", "align-items": "center", gap: "5px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={avoidSimilar()}
                  onChange={(e) => setAvoidSimilar(e.currentTarget.checked)}
                />
                Avoid visual duplicates (dHash)
              </label>
              <label style={{ display: "flex", "align-items": "center", gap: "5px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={preferCrisp()}
                  onChange={(e) => setPreferCrisp(e.currentTarget.checked)}
                />
                Prefer sharp shots
              </label>
            </div>

            <div style={{ display: "flex", "align-items": "center", gap: "10px" }}>
              <button
                type="button"
                class="btn-primary"
                disabled={computing() || !selectedAlbum()}
                onClick={() => void computeSelection()}
              >
                <Sparkles size={13} />
                <span>{computing() ? "Selecting..." : "Find Best Photos"}</span>
              </button>
              <Show when={statusMsg()}>
                {(msg) => (
                  <span style={{ "font-size": "12px", color: "var(--text-secondary)" }}>
                    {msg()}
                  </span>
                )}
              </Show>
            </div>

            {/* Preview Grid */}
            <Show when={picks().length > 0}>
              <div
                style={{
                  display: "grid",
                  "grid-template-columns": "repeat(auto-fill, minmax(128px, 1fr))",
                  gap: "8px",
                  "margin-top": "4px",
                }}
              >
                <For each={picks()}>
                  {(pick, idx) => (
                    <div
                      onClick={() =>
                        setPicks((prev) =>
                          prev.map((item, i) =>
                            i === idx()
                              ? { ...item, checked: !item.checked }
                              : item
                          )
                        )
                      }
                      style={{
                        position: "relative",
                        background: "var(--bg-elevated)",
                        border: pick.checked
                          ? "1.5px solid var(--accent)"
                          : "1px solid var(--border)",
                        opacity: pick.checked ? 1 : 0.42,
                        "border-radius": "8px",
                        overflow: "hidden",
                        cursor: "pointer",
                      }}
                    >
                      <div style={{ "aspect-ratio": "4 / 3", background: "#0d0e11" }}>
                        <img
                          src={thumbUrl(pick.photo.thumb_key)}
                          alt={pick.photo.file_name}
                          style={{
                            width: "100%",
                            height: "100%",
                            "object-fit": "cover",
                            display: "block",
                          }}
                        />
                      </div>
                      <span
                        style={{
                          position: "absolute",
                          top: "5px",
                          left: "5px",
                          width: "18px",
                          height: "18px",
                          "border-radius": "5px",
                          background: pick.checked
                            ? "var(--accent)"
                            : "rgba(15,16,20,0.7)",
                          color: "#141210",
                          display: "inline-flex",
                          "align-items": "center",
                          "justify-content": "center",
                        }}
                      >
                        <Show when={pick.checked}>
                          <Check size={12} strokeWidth={3} />
                        </Show>
                      </span>
                      <div style={{ padding: "5px 6px" }}>
                        <div
                          style={{
                            "font-size": "10px",
                            "font-weight": 600,
                            color: "var(--accent)",
                            "white-space": "nowrap",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                          }}
                        >
                          {pick.bucketLabel}
                        </div>
                        <div
                          style={{
                            "font-size": "10px",
                            color: "var(--text-muted)",
                            "white-space": "nowrap",
                            overflow: "hidden",
                            "text-overflow": "ellipsis",
                          }}
                        >
                          {pick.reason}
                        </div>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>

          <div class="modal-footer">
            <button class="btn-secondary" onClick={props.onClose}>
              Cancel
            </button>
            <button
              class="btn-primary"
              disabled={checkedCount() === 0 || applying()}
              onClick={() => void handleApply()}
            >
              <Wand2 size={13} />
              <span>
                {applying()
                  ? "Adding..."
                  : `Add ${checkedCount()} Photo${checkedCount() === 1 ? "" : "s"} to Album`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
