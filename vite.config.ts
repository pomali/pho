import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

const stripOversizedOrtWasm = () => ({
  name: "strip-oversized-ort-wasm",
  generateBundle(_options: unknown, bundle: Record<string, unknown>) {
    for (const fileName of Object.keys(bundle)) {
      if (fileName.includes("ort-wasm") && fileName.endsWith(".wasm")) {
        delete bundle[fileName];
      }
    }
  },
});

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [solid(), stripOversizedOrtWasm()],
  worker: {
    format: "es" as const,
    plugins: () => [stripOversizedOrtWasm()],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
