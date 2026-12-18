import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { teamRequirement } from "../../../packages/engine/src/update.ts";
import { APP_ID } from "../src/main/identity.ts";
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
    execFileSync("/usr/bin/lipo", [driver, "-verify_arch", "arm64", "x86_64"]);
    mkdirSync(helpers, { recursive: true });
    const target = join(helpers, "cua-driver");
    copyFileSync(driver, target);
    chmodSync(target, 0o755);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function compile(output: string, extra: string[]) {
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
    extra.length ? "-mmacosx-version-min=13.5" : "-mmacosx-version-min=12.0",
    "-framework",
    "Foundation",
    "-framework",
    "IOKit",
    "-framework",
    "CoreGraphics",
    "-weak_framework",
    "ScreenCaptureKit",
    "-framework",
    "CoreMedia",
    "-framework",
    "CoreImage",
    join(import.meta.dirname, "mac", "console.m"),
    join(import.meta.dirname, "mac", "preview.m"),
    ...extra,
    "-o",
    output,
  ]);
}

export function stageComputer(helpers: string) {
  stageDriver(helpers);
  compile(join(helpers, "ClawtrateConsole"), []);
}

export const NODE_IDENTIFIER = "dev.clawtrate.engine.node";
export const DRIVER_IDENTIFIER = "dev.clawtrate.engine.computer.driver";
// Only the active location is reachable by the engine. Keep shipping the signed bundle for
// upgrade checks until a Mac with existing grants has exercised the complete package.
const ENGINE_COMPUTER_USE: boolean = false;
export const COMPUTER_APP = `lib/${ENGINE_COMPUTER_USE ? "computer" : "staged"}.noindex/Clawtrate.app`;
export const COMPUTER_BIN = "Contents/MacOS/Clawtrate";
export const DRIVER_BIN = "Contents/MacOS/cua-driver";

export function stageEngineComputer(app: string, team: string | null, engineDigest: string) {
  const native = join(import.meta.dirname, "mac");
  stageDriver(join(app, "Contents/MacOS"));
  copyFileSync(join(native, "engine-host.plist"), join(app, "Contents/Info.plist"));
  compile(join(app, COMPUTER_BIN), [
    "-DENGINE_HOST",
    // Share the updater's Developer ID rule. Only codesign's -R option needs the leading "=".
    `-DTEAM_REQUIREMENT=${JSON.stringify(teamRequirement(team ?? "UNSIGNED00").slice(1))}`,
    `-DAPP_ID="${APP_ID}"`,
    `-DNODE_ID="${NODE_IDENTIFIER}"`,
    `-DDRIVER_ID="${DRIVER_IDENTIFIER}"`,
    `-DENGINE_DIGEST="${engineDigest}"`,
    "-framework",
    "AppKit",
    "-framework",
    "ApplicationServices",
    "-framework",
    "Security",
    "-lbsm",
    join(native, "engine-peer.m"),
    join(native, "engine-host.m"),
  ]);
  const symbols = execFileSync("/usr/bin/nm", ["-arch", "all", "-um", join(app, COMPUTER_BIN)], {
    encoding: "utf8",
  });
  checkHelperImports(symbols);
}

export function checkHelperImports(symbols: string) {
  const allowed = new Set([
    "_SecCodeCheckValidity",
    "_SecCodeCopyGuestWithAttributes",
    "_SecRequirementCreateWithString",
    "_SecStaticCodeCheckValidity",
    "_SecStaticCodeCreateWithPath",
    "_kSecGuestAttributeAudit",
    "_kSecGuestAttributePid",
  ]);
  const security = [...symbols.matchAll(/(\S+) \(from Security\)/g)];
  if (!security.length || security.some(([, name]) => !name || !allowed.has(name)))
    throw new Error("The computer helper imports an unexpected security API.");
}
