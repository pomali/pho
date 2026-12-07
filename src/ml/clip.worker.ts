import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
} from "@huggingface/transformers";

// Always load models from Hugging Face Hub and cache in browser Cache Storage
env.allowLocalModels = false;
env.useBrowserCache = true;
// Load ONNX Runtime WASM from jsDelivr CDN so Cloudflare's 25 MiB static asset limit is never exceeded
if (env.backends.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths =
    "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/";
}

const MODEL_ID = "Xenova/clip-vit-base-patch32";

type BackendKind = "webgpu" | "wasm";

let tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>> | null =
  null;
let processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>> | null =
  null;
let textModel: Awaited<
  ReturnType<typeof CLIPTextModelWithProjection.from_pretrained>
> | null = null;
let visionModel: Awaited<
  ReturnType<typeof CLIPVisionModelWithProjection.from_pretrained>
> | null = null;
let activeBackend: BackendKind = "wasm";

function l2Normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

async function detectWebGpu(): Promise<boolean> {
  try {
    const nav = navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (!nav.gpu) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function initModels(): Promise<BackendKind> {
  if (visionModel && textModel && processor && tokenizer) {
    return activeBackend;
  }

  const hasWebGpu = await detectWebGpu();
  const device: BackendKind = hasWebGpu ? "webgpu" : "wasm";
  activeBackend = device;

  const progressCallback = (info: {
    status?: string;
    file?: string;
    progress?: number;
  }) => {
    if (typeof info.progress === "number") {
      self.postMessage({
        type: "download-progress",
        file: info.file ?? "",
        percent: Math.round(info.progress),
      });
    }
  };

  const loadWithDevice = async (dev: BackendKind) => {
    const opts = {
      device: dev,
      dtype: "q8" as const,
      progress_callback: progressCallback,
    };
    tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
    processor = await AutoProcessor.from_pretrained(MODEL_ID);
    textModel = await CLIPTextModelWithProjection.from_pretrained(MODEL_ID, opts);
    visionModel = await CLIPVisionModelWithProjection.from_pretrained(
      MODEL_ID,
      opts
    );
    activeBackend = dev;
  };

  try {
    await loadWithDevice(device);
  } catch (err) {
    if (device === "webgpu") {
      console.warn("[pho-ml] WebGPU init failed, falling back to WASM:", err);
      await loadWithDevice("wasm");
    } else {
      throw err;
    }
  }

  return activeBackend;
}

async function embedImageBlob(blob: Blob): Promise<Float32Array> {
  if (!processor || !visionModel) {
    throw new Error("CLIP vision model not initialized");
  }
  const image = await RawImage.fromBlob(blob);
  const inputs = await processor(image);
  const output = await visionModel(inputs);
  const embeds = output.image_embeds;
  const raw = new Float32Array(embeds.data as Float32Array);
  return l2Normalize(raw);
}

async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  if (!tokenizer || !textModel) {
    throw new Error("CLIP text model not initialized");
  }
  const inputs = tokenizer(texts, { padding: true, truncation: true });
  const output = await textModel(inputs);
  const embeds = output.text_embeds;
  const data = embeds.data as Float32Array;
  const dim = embeds.dims[embeds.dims.length - 1];
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i++) {
    const slice = data.subarray(i * dim, (i + 1) * dim);
    out.push(l2Normalize(slice));
  }
  return out;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.type === "init") {
      const backend = await initModels();
      self.postMessage({ type: "ready", id: msg.id, backend });
    } else if (msg.type === "embed-image") {
      const vec = await embedImageBlob(msg.blob as Blob);
      self.postMessage(
        { type: "image-embedded", id: msg.id, thumbKey: msg.thumbKey, vector: vec },
        { transfer: [vec.buffer] }
      );
    } else if (msg.type === "embed-texts") {
      const vectors = await embedTexts(msg.texts as string[]);
      self.postMessage(
        { type: "texts-embedded", id: msg.id, vectors },
        { transfer: vectors.map((v) => v.buffer) }
      );
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      id: msg.id,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
