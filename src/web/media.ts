import { createSignal, type Accessor, type Setter } from "solid-js";
import { idbGet } from "./idb";

const PLACEHOLDER_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E";

// Per-key reactive signals so loading 1 thumbnail only updates that 1 <img>.
const thumbUrls = new Map<string, string>();
const thumbSignals = new Map<string, [Accessor<string>, Setter<string>]>();
const thumbLoading = new Set<string>();

const previewUrls = new Map<number, string>();
const previewOrder: number[] = [];
const previewSignals = new Map<number, [Accessor<string>, Setter<string>]>();
const previewLoading = new Set<number>();

const MAX_PREVIEWS_IN_MEMORY = 16;

type FileResolver = (photoId: number) => Promise<File | null>;
type ThumbKeyResolver = (photoId: number) => string | null;

let registeredFileResolver: FileResolver | null = null;
let registeredThumbKeyResolver: ThumbKeyResolver | null = null;

export function registerWebMediaResolvers(
  fileResolver: FileResolver,
  thumbKeyResolver: ThumbKeyResolver
): void {
  registeredFileResolver = fileResolver;
  registeredThumbKeyResolver = thumbKeyResolver;
}

export function cacheWebThumbBlob(thumbKey: string, blob: Blob): string {
  const existing = thumbUrls.get(thumbKey);
  if (existing) {
    URL.revokeObjectURL(existing);
  }
  const url = URL.createObjectURL(blob);
  thumbUrls.set(thumbKey, url);
  const sig = thumbSignals.get(thumbKey);
  if (sig) sig[1](url);
  return url;
}

export function getWebThumbUrl(thumbKey: string): string {
  const cached = thumbUrls.get(thumbKey);
  if (cached) return cached;

  let sig = thumbSignals.get(thumbKey);
  if (!sig) {
    sig = createSignal(PLACEHOLDER_SVG);
    thumbSignals.set(thumbKey, sig);
  }

  if (!thumbLoading.has(thumbKey)) {
    thumbLoading.add(thumbKey);
    void idbGet<Blob>("thumbs", thumbKey)
      .then((blob) => {
        if (blob) {
          const url = URL.createObjectURL(blob);
          thumbUrls.set(thumbKey, url);
          sig![1](url);
        }
      })
      .finally(() => {
        thumbLoading.delete(thumbKey);
      });
  }

  return sig[0]();
}

export function getWebPreviewUrl(photoId: number): string {
  const cached = previewUrls.get(photoId);
  if (cached) return cached;

  let sig = previewSignals.get(photoId);
  if (!sig) {
    const fallbackThumb = registeredThumbKeyResolver?.(photoId);
    const initial =
      (fallbackThumb && thumbUrls.get(fallbackThumb)) || PLACEHOLDER_SVG;
    sig = createSignal(initial);
    previewSignals.set(photoId, sig);
  }

  if (!previewLoading.has(photoId) && registeredFileResolver) {
    previewLoading.add(photoId);
    void registeredFileResolver(photoId)
      .then((file) => {
        if (file) {
          const url = URL.createObjectURL(file);
          previewUrls.set(photoId, url);
          previewOrder.push(photoId);
          while (previewOrder.length > MAX_PREVIEWS_IN_MEMORY) {
            const oldest = previewOrder.shift();
            if (oldest !== undefined && oldest !== photoId) {
              const oldUrl = previewUrls.get(oldest);
              if (oldUrl) URL.revokeObjectURL(oldUrl);
              previewUrls.delete(oldest);
              previewSignals.delete(oldest);
            }
          }
          sig![1](url);
        } else {
          // Fall back to cached thumbnail if folder handle wasn't reconnected yet
          const tk = registeredThumbKeyResolver?.(photoId);
          if (tk) {
            void idbGet<Blob>("thumbs", tk).then((blob) => {
              if (blob) {
                const url = URL.createObjectURL(blob);
                sig![1](url);
              }
            });
          }
        }
      })
      .finally(() => {
        previewLoading.delete(photoId);
      });
  }

  return sig[0]();
}

export function clearWebPreviewCache(): void {
  for (const url of previewUrls.values()) {
    URL.revokeObjectURL(url);
  }
  previewUrls.clear();
  previewOrder.length = 0;
  previewSignals.clear();
  previewLoading.clear();
}
