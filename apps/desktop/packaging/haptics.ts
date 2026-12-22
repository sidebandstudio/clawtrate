// The main process's own small modules in the Mac app: the trackpad's feedback (mac/haptics.m,
// src/main/haptics.ts) and what keeps a waiting question's notification at a quit (mac/notices.m,
// src/main/notices.ts). They are built while packaging into the app's Helpers, beside its other
// helpers, so the app's signature covers them. Each is a Node-API module, whose interface is the same
// for every Node and Electron, so it is built against the header of the Node running the build and
// needs no package.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HAPTICS_FILE } from "../src/main/haptics.ts";
import { NOTICES_FILE } from "../src/main/notices.ts";

/** Each module: its file in Helpers, its source in mac/, and the system frameworks it uses. */
const MODULES = [
  { file: HAPTICS_FILE, source: "haptics.m", frameworks: ["AppKit"] },
  { file: NOTICES_FILE, source: "notices.m", frameworks: ["Foundation", "UserNotifications"] },
];
export const MODULE_FILES = MODULES.map(({ file }) => file);

/** The folder of Node's own headers, beside the Node that runs the build. */
export function nodeHeaders(execPath: string = process.execPath): string {
  const folder = join(dirname(execPath), "..", "include", "node");
  if (!existsSync(join(folder, "node_api.h")))
    throw new Error("Node's headers are missing beside the Node running the build: node_api.h.");
  return folder;
}

/** Build the modules, for both Mac architectures, into the app's Helpers folder. */
export function buildModules(helpers: string): void {
  mkdirSync(helpers, { recursive: true });
  // Its own temporary folder: clang leaves an empty folder there for each architecture.
  const scratch = mkdtempSync(join(tmpdir(), "modules-build-"));
  try {
    for (const module of MODULES) compile(module, helpers, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function compile(
  { file, source, frameworks }: (typeof MODULES)[number],
  helpers: string,
  scratch: string,
): void {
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
      ...frameworks.flatMap((framework) => ["-framework", framework]),
      join(import.meta.dirname, "mac", source),
      "-o",
      join(helpers, file),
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

/** The module that keeps notifications at a quit, in a packaged app: signed, and it loads. */
export function checkNotices(app: string): void {
  const file = join(app, "Contents", "Helpers", NOTICES_FILE);
  execFileSync("codesign", ["--verify", "--strict", "--all-architectures", file]);
  const loaded = { exports: {} as { keep?: unknown } };
  process.dlopen(loaded, file);
  const { keep } = loaded.exports;
  // Given nothing to keep, it changes nothing in this process.
  if (typeof keep !== "function" || keep([]) !== 0)
    throw new Error(`${NOTICES_FILE} did not load as the module that keeps notifications.`);
}
