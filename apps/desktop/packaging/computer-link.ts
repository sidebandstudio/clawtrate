// Only the installed app can host a Mac. The engine ships a bare connector, never an app.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { teamRequirement } from "../../../packages/engine/src/update.ts";
import { TEAM_ID_PATTERN } from "../../../packages/engine/src/version.ts";
import { APP_ID } from "../src/main/identity.ts";
import type { ComputerProof } from "./computer-proof.ts";
import type { EngineTarget } from "./engine-pins.ts";
import { nodeHeaders } from "./haptics.ts";

export const NODE_IDENTIFIER = "dev.clawtrate.engine.node";
export const LINK_IDENTIFIER = "dev.clawtrate.engine.computer-link";
export const LINK_FILE = "ClawtrateLink";
export const LINK_MODULE = "ClawtrateLink.node";
const native = join(import.meta.dirname, "mac");
// A regular release keeps both ends dormant and declares no protocol.
export const LINK_ENABLED: boolean = false;

/** Apply the same checked selection to the two peers and the desktop console. */
export function linkDefinitions(
  team: string | null,
  kind: ComputerProof["kind"],
  proof?: ComputerProof,
): string[] {
  if (team !== null && !TEAM_ID_PATTERN.test(team))
    throw new Error("The Mac connection needs a valid release team.");
  if (proof && (!team || proof.team !== team || proof.kind !== kind))
    throw new Error("The Mac connection needs its selected release team.");
  return [
    `-DLINK_ENABLED=${team && (proof || LINK_ENABLED) ? 1 : 0}`,
    `-DTEAM_REQUIREMENT=${JSON.stringify(teamRequirement(team ?? "UNSIGNED00").slice(1))}`,
    `-DAPP_ID="${APP_ID}"`,
    ...(proof && kind === "engine-darwin"
      ? [`-DINSTALL_VERSION=${JSON.stringify(proof.version)}`, "-larchive.2"]
      : []),
  ];
}

function compile(file: string, options: string[]) {
  // Like the trackpad module, a universal build leaves per-slice folders behind.
  const scratch = mkdtempSync(join(tmpdir(), "link-build-"));
  try {
    execFileSync(
      "/usr/bin/xcrun",
      [
        "clang",
        "-fobjc-arc",
        "-Wall",
        "-Werror",
        "-O2",
        "-mmacosx-version-min=12.0",
        `-DLINK_ID="${LINK_IDENTIFIER}"`,
        "-framework",
        "Foundation",
        "-framework",
        "Security",
        "-lbsm",
        join(native, "link-channel.c"),
        ...options,
        "-o",
        file,
      ],
      { env: { ...process.env, TMPDIR: scratch } },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const symbols = execFileSync("/usr/bin/nm", ["-arch", "all", "-um", file], { encoding: "utf8" });
  checkLinkImports(symbols);
}

/** Security.framework is used only to check signed code. */
export function checkLinkImports(symbols: string) {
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
    throw new Error("The computer link has unexpected security imports.");
}

export function buildEngineLink(
  file: string,
  target: EngineTarget,
  team: string | null,
  digest: string,
  proof?: ComputerProof,
) {
  if (!target.startsWith("darwin-") || !/^[0-9a-f]{64}$/.test(digest))
    throw new Error("The Mac connection needs a matching engine build.");
  compile(file, [
    ...linkDefinitions(team, "engine-darwin", proof),
    "-arch",
    target === "darwin-arm64" ? "arm64" : "x86_64",
    `-DNODE_ID="${NODE_IDENTIFIER}"`,
    `-DENGINE_DIGEST="${digest}"`,
    "-framework",
    "AppKit",
    "-framework",
    "IOKit",
    "-framework",
    "CoreGraphics",
    join(native, "engine-link.m"),
  ]);
}

export function buildLinkModule(helpers: string, team: string | null, proof?: ComputerProof) {
  mkdirSync(helpers, { recursive: true });
  compile(join(helpers, LINK_MODULE), [
    ...linkDefinitions(team, "desktop", proof),
    "-arch",
    "arm64",
    "-arch",
    "x86_64",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-isystem",
    nodeHeaders(),
    join(native, "link-module.m"),
  ]);
}

/** Check both slices and load only. Calling the exports would start accepting invitations. */
export function checkLinkModule(app: string) {
  const file = join(app, "Contents", "Helpers", LINK_MODULE);
  execFileSync("/usr/bin/lipo", [file, "-verify_arch", "arm64", "x86_64"]);
  const loaded = { exports: {} as { directory?: unknown; accept?: unknown } };
  process.dlopen(loaded, file);
  if (typeof loaded.exports.directory !== "function" || typeof loaded.exports.accept !== "function")
    throw new Error("The installed computer connection did not load.");
}
