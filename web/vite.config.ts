import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Budget for anything the browser downloads before first paint.
const INITIAL_CHUNK_LIMIT_KB = 500;

// Vite's chunkSizeWarningLimit applies to every chunk, lazy or not. This plugin
// keeps a strict budget on the chunks loaded at startup (the entry plus its
// static imports), so a regression in the app shell still warns even though the
// global limit below is raised for lazy vendor chunks.
function initialChunkBudget(limitKb: number): Plugin {
  return {
    name: "initial-chunk-budget",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks = new Map(
        Object.values(bundle).flatMap((c) => (c.type === "chunk" ? [[c.fileName, c] as const] : [])),
      );
      const seen = new Set<string>();
      const queue = [...chunks.values()].filter((c) => c.isEntry).map((c) => c.fileName);
      while (queue.length) {
        const name = queue.pop()!;
        if (seen.has(name)) continue;
        seen.add(name);
        queue.push(...(chunks.get(name)?.imports ?? []));
      }
      for (const name of seen) {
        const kb = Buffer.byteLength(chunks.get(name)!.code) / 1024;
        if (kb > limitKb) {
          this.warn(`initial chunk ${name} is ${kb.toFixed(0)} kB (budget ${limitKb} kB); move code behind a dynamic import()`);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), initialChunkBudget(INITIAL_CHUNK_LIMIT_KB)],
  build: {
    // Raised only for lazy vendor chunks we cannot split further. All of them are
    // reached through dynamic import() and never load at startup:
    //  - mermaid (MermaidBlock): elk layout ~1.5 MB, mermaid.core, cynefin diagram;
    //    themed per resolved theme and imported only when a diagram renders
    //  - shiki (lib/shiki.ts, the only Shiki import): oniguruma wasm and the grammars
    //    langFromPath returns (cpp is the largest), each fetched on first use
    //  - xterm (PtyTerminalImpl, loaded by the PtyTerminal wrapper on first mount)
    // Each is a single upstream module, so manualChunks cannot make them smaller.
    // Startup chunks are held to INITIAL_CHUNK_LIMIT_KB by initialChunkBudget.
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        // Long-lived vendor code in its own chunks, so app deploys don't
        // invalidate the browser's cached copy of React and React Query.
        manualChunks(id) {
          if (!id.includes("/node_modules/")) return;
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-vendor";
          if (id.includes("/node_modules/@tanstack/")) return "query-vendor";
        },
      },
    },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4173",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:4173",
        ws: true,
      },
    },
  },
});
