import { requireOrdinaryBuild } from "../../packages/engine/scripts/computer-build.ts";
import react from "@vitejs/plugin-react";
import { interfaceFont } from "./src/renderer/interface-font.ts";
import { pageDefines } from "../../packages/engine/pages/build.ts";
import { defineConfig } from "electron-vite";
import { engineDefines, updateDefines, withCommit } from "./packaging/update-defines.ts";

requireOrdinaryBuild(process.env);
const buildEnv = withCommit(process.env, process.cwd());

// OpenCode and any other agent a released build doesn't offer yet, offered by the engine of a
// development run (`electron-vite dev` with CLAWTRATE_OFFER_UNRELEASED=1) and never by a build:
// any build fixes the switch off, so a packaged app carries no way to turn it on. A development
// run is the one whose command is `dev`: the word anywhere else, as in `build --mode dev`, is not.
const offerUnreleased = (command: "build" | "serve"): Record<string, string> => ({
  __CLAWTRATE_OFFER_UNRELEASED__: JSON.stringify(
    command === "serve" && process.env.CLAWTRATE_OFFER_UNRELEASED === "1",
  ),
});

export default defineConfig({
  main: {
    // The update feed's address and the build's own release date, fixed here
    // for the update engine; docs/decisions.md, "Updates and release signing".
    // The commit, for support, is this checkout's unless the build names one.
    // The bundled engine's version and team, and the engine package the release ships, come
    // from the build's environment (update-defines.ts, `engineDefines`).
    define: {
      ...(await pageDefines()),
      ...updateDefines(buildEnv, new Date()),
      ...engineDefines(buildEnv),
      ...offerUnreleased(process.argv[2] === "dev" ? "serve" : "build"),
    },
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
