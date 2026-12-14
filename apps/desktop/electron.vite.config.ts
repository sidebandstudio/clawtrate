import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { pageDefines } from "../../packages/engine/pages/build.ts";
import { defineConfig } from "electron-vite";
import { engineDefines, updateDefines, withCommit } from "./packaging/update-defines.ts";

const pages = join(import.meta.dirname, "../../packages/engine/pages");
const buildEnv = withCommit(process.env, process.cwd());

export default defineConfig({
  main: {
    // The update feed's address and the build's own release date, fixed here
    // for the update engine; docs/decisions.md, "Updates and release signing".
    // The commit, for support, is this checkout's unless the build names one.
    // The bundled engine's version and team, and the engine package the release ships, come
    // from the build's environment (update-defines.ts, `engineDefines`).
    define: {
      ...(await pageDefines(false, pages)),
      ...updateDefines(buildEnv, new Date()),
      ...engineDefines(buildEnv),
    },
    // Workspace packages ship TypeScript source, so they are bundled rather than required;
    // so are `ws`, which setup's synthetic gateway uses, and `json5`, which the settings reader's
    // parse worker runs: the packaged app carries no node_modules, and a build outside the
    // checkout reaches none. The engine is an entry of its own, beside the app's: it runs in a
    // utility process (src/engine/utility.ts).
    build: {
      externalizeDeps: {
        exclude: [
          "@clawtrate/core",
          "@clawtrate/ui",
          "@clawtrate/engine",
          "@clawtrate/engine-client",
          "@clawtrate/agents",
          "@clawtrate/machines",
          "ws",
          "json5",
          "sucrase",
        ],
      },
      rolldownOptions: {
        input: {
          index: "src/main/index.ts",
          engine: "src/engine/utility.ts",
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: ["@clawtrate/core"] },
      // A sandboxed preload must be CommonJS.
      rolldownOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } },
    },
  },
  renderer: {
    root: "src/renderer",
    define: await pageDefines(true, pages),
    plugins: [react()],
    build: { rolldownOptions: { input: "src/renderer/index.html" } },
  },
});
