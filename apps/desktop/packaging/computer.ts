import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkDefinitions } from "./computer-link.ts";
import type { ComputerProof } from "./computer-proof.ts";
import { checkUniversal } from "./mac-slices.ts";

import credits from "../../../tools/credits/manual.json" with { type: "json" };

const { sourceUrl, version } = credits.portedCode.find((entry) => entry.id === "cua-driver")!;
const sha256 = "7d491f67f54be5f3b380ffd85c64b242" + "eaefd05dad6df78012cde227c95aee2a";

/** Only the pinned universal executable, outside the archive, before signing the app. */
function stageDriver(helpers: string) {
  const folder = mkdtempSync(join(tmpdir(), "computer-"));
  try {
    const archive = join(folder, "driver.tar.gz");
    const asset = `cua-driver-rs-${version}-darwin-universal-binary.tar.gz`;
    execFileSync("/usr/bin/curl", [
      "--fail",
      "--location",
      "--proto",
      "=https",
      "--retry",
      "2",
      "--max-time",
      "120",
      "--silent",
      "--show-error",
      "--output",
      archive,
      `${sourceUrl}/releases/download/cua-driver-rs-v${version}/${asset}`,
    ]);
    if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== sha256)
      throw new Error("The computer driver download did not match its checksum.");
    execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", folder, "cua-driver"]);
    const driver = join(folder, "cua-driver");
    if (!lstatSync(driver).isFile()) throw new Error("Expected a computer driver executable.");
    checkUniversal(driver);
    mkdirSync(helpers, { recursive: true });
    const target = join(helpers, "cua-driver");
    copyFileSync(driver, target);
    chmodSync(target, 0o755);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function stageComputer(helpers: string, team: string | null, proof?: ComputerProof) {
  stageDriver(helpers);
  // The bots' pointers (`tools/brand/src/make-cursors.ts`), which the driver reads from the app.
  cpSync(
    join(import.meta.dirname, "..", "resources", "cursors"),
    join(helpers, "..", "Resources", "cursors"),
    { recursive: true },
  );
  execFileSync("/usr/bin/xcrun", [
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
    ...(team
      ? [...linkDefinitions(team, "desktop", proof), "-framework", "Security", "-lbsm"]
      : []),
    "-framework",
    "Foundation",
    "-framework",
    "IOKit",
    "-framework",
    "CoreGraphics",
    "-framework",
    "ApplicationServices",
    "-framework",
    "AppKit",
    "-weak_framework",
    "ScreenCaptureKit",
    "-framework",
    "CoreMedia",
    "-framework",
    "CoreImage",
    join(import.meta.dirname, "mac", "console.m"),
    join(import.meta.dirname, "mac", "preview.m"),
    "-o",
    join(helpers, "ClawtrateConsole"),
  ]);
}
