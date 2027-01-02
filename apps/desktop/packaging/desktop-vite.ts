// Both builds bundle the same application. Only the main process receives the
// release's selection, update addresses and engine manifest.
import react from "@vitejs/plugin-react";
import { interfaceFont } from "../src/renderer/interface-font.ts";
import { defineConfig } from "electron-vite";
import { pageDefines } from "../../../packages/engine/pages/build.ts";

export async function desktopEntries() {
  return defineConfig({
    main: {
      define: await pageDefines(),
      // Workspace packages ship TypeScript source, so they are bundled rather than required;
      // so are `ws`, which setup's synthetic gateway uses, and `json5`, which the settings reader's
      // parse worker runs: the packaged app carries no node_modules, and a build outside the
      // checkout reaches none. The engine is an entry of its own, beside the app's: it runs in a
      // utility process (src/engine/utility.ts).
      build: {
        minify: true,
        externalizeDeps: {
          exclude: [
            "@clawtrate/core",
            "@clawtrate/ui",
            "@clawtrate/engine",
            "@clawtrate/engine-client",
            "@clawtrate/agents",
            "@clawtrate/machines",
            "@modelcontextprotocol/sdk",
            "ws",
            "json5",
            "sucrase",
          ],
        },
        rolldownOptions: {
          input: {
            index: "src/main/index.ts",
            engine: "src/engine/utility.ts",
            "icon-watch-thread": "src/main/icon-watch-thread.ts",
          },
        },
      },
    },
    preload: {
      build: {
        minify: true,
        externalizeDeps: { exclude: ["@clawtrate/core"] },
        // A sandboxed preload must be CommonJS.
        rolldownOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } },
      },
    },
    renderer: {
      root: "src/renderer",
      define: await pageDefines(true),
      plugins: [react(), interfaceFont("file")],
      build: {
        minify: true,
        cssMinify: true,
        rolldownOptions: { input: "src/renderer/index.html" },
      },
    },
  });
}
