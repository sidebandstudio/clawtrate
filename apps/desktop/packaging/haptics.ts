// The trackpad feedback module of the Mac app (mac/haptics.m): built while packaging into the app's
// Helpers, beside its other helpers, so the app's signature covers it, and loaded by the main process
// (src/main/haptics.ts). It is a Node-API module, whose interface is the same for every Node and
// Electron, so it is built against the header of the Node running the build and needs no package.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HAPTICS_FILE } from "../src/main/haptics.ts";

/** The folder of Node's own headers, beside the Node that runs the build. */
export function nodeHeaders(execPath: string = process.execPath): string {
  const folder = join(dirname(execPath), "..", "include", "node");
  if (!existsSync(join(folder, "node_api.h")))
    throw new Error("Node's headers are missing beside the Node running the build: node_api.h.");
  return folder;
}

/** Build the module, for both Mac architectures, into the app's Helpers folder. */
export function buildHaptics(helpers: string): void {
  mkdirSync(helpers, { recursive: true });
  // Its own temporary folder: clang leaves an empty folder there for each architecture.
  const scratch = mkdtempSync(join(tmpdir(), "haptics-build-"));
  try {
    compile(helpers, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function compile(helpers: string, scratch: string): void {
  execFileSync(
    "/usr/bin/xcrun",
    [
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Werror",
      "-O2",
      "-arch",
      "arm64",
      "-arch",
      "x86_64",
      "-mmacosx-version-min=12.0",
      // A module the app's own Node-API functions are found in when it loads.
      "-bundle",
      "-undefined",
      "dynamic_lookup",
      "-isystem",
      nodeHeaders(),
      "-framework",
      "AppKit",
      join(import.meta.dirname, "mac", "haptics.m"),
      "-o",
      join(helpers, HAPTICS_FILE),
    ],
    { env: { ...process.env, TMPDIR: scratch } },
  );
}

/**
 * The module in a packaged app: its signature holds, and it loads through Node-API and answers.
 * Outside an app with a key window it asks the trackpad for nothing, and says so.
 */
export function checkHaptics(app: string): void {
  const file = join(app, "Contents", "Helpers", HAPTICS_FILE);
  execFileSync("codesign", ["--verify", "--strict", file]);
  const loaded = { exports: {} as { perform?: unknown; forceClick?: unknown } };
  process.dlopen(loaded, file);
  const { perform, forceClick } = loaded.exports;
  if (
    typeof perform !== "function" ||
    perform(0) !== false ||
    // Present, never called here: the setting it reads is the person's own.
    typeof forceClick !== "function"
  )
    throw new Error(`${HAPTICS_FILE} did not load as the trackpad feedback module.`);
}
