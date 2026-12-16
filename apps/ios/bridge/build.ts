// `pnpm ios:bridge`: the SwiftUI app's core as one script, `core.js`, a resource of ClawtrateKit
// that JavaScriptCore runs (`BridgeCore.swift`). It is committed, so Xcode and `swift build` need
// no Node; `test/ios-bridge.test.ts` fails when it no longer matches its sources.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";

export const BUNDLE = join(
  import.meta.dirname,
  "../ClawtrateKit/Sources/ClawtrateKit/Resources/core.js",
);

/** Builds `core.js` into `outDir` and gives its text. */
export async function buildBridge(outDir: string): Promise<string> {
  await build({
    configFile: false,
    root: import.meta.dirname,
    logLevel: "warn",
    resolve: { alias: { react: join(import.meta.dirname, "src/no-react.ts") } },
    build: {
      outDir,
      emptyOutDir: false,
      target: "es2024",
      minify: true,
      reportCompressedSize: false,
      lib: {
        entry: join(import.meta.dirname, "src/core.ts"),
        formats: ["iife"],
        name: "clawtrate",
        fileName: () => "core.js",
      },
    },
  });
  return readFileSync(join(outDir, "core.js"), "utf8");
}

if (import.meta.main) {
  await buildBridge(join(BUNDLE, ".."));
  console.log(`Built ${BUNDLE}.`);
}
