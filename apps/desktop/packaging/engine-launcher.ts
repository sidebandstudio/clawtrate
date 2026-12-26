// The Mac app's launcher (mac/engine-launcher.m): built while packaging into the app's Helpers, so
// the app's signature covers it. The app starts the program of this Mac's background engine through
// it (src/host/engine-program.ts).

import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINE_LAUNCHER } from "../src/host/engine-launcher.ts";
import { checkUniversal } from "./mac-slices.ts";

/** Build it, for both Mac architectures, into the app's Helpers folder. */
export function buildLauncher(helpers: string): void {
  mkdirSync(helpers, { recursive: true });
  // Its own temporary folder: clang leaves something there for each architecture.
  const scratch = mkdtempSync(join(tmpdir(), "launcher-build-"));
  try {
    execFileSync(
      "/usr/bin/xcrun",
      [
        "clang",
        "-Wall",
        "-Werror",
        "-O2",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=12.0",
        join(import.meta.dirname, "mac", "engine-launcher.m"),
        "-o",
        join(helpers, ENGINE_LAUNCHER),
      ],
      { env: { ...process.env, TMPDIR: scratch } },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The launcher in a packaged app: an executable file for both architectures whose signature holds,
 * and which becomes the program it is given. Throws naming the check that failed.
 */
export function checkLauncher(app: string): void {
  const file = join(app, "Contents", "Helpers", ENGINE_LAUNCHER);
  const stat = lstatSync(file);
  if (!stat.isFile() || !(stat.mode & 0o100))
    throw new Error(`${ENGINE_LAUNCHER} is not an executable file.`);
  checkUniversal(file);
  execFileSync("codesign", ["--verify", "--strict", "--all-architectures", file]);
  const ran = spawnSync(file, ["/bin/sh", "-c", 'printf "%s" "$1"; exit 5', "sh", "a b"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (ran.stdout !== "a b" || ran.status !== 5)
    throw new Error(`${ENGINE_LAUNCHER} did not run the program it was given.`);
}
