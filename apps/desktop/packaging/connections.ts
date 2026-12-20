import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { nodeHeaders } from "./haptics.ts";

/**
 * The release's public Google sign-in settings: a desktop client id and the permitted groups. Both
 * Mac builds that compile connections.node, the app's and the standalone engine's, get these two.
 */
export const RELEASE_CONNECTION_VARIABLES = [
  "CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID",
  "CLAWTRATE_RELEASE_GOOGLE_GROUPS",
] as const;

/** Only the release inputs go into the signed binary. Runtime environment variables have no effect. */
export function releaseConnections(env: NodeJS.ProcessEnv): string {
  const [clientIdVariable, groupsVariable] = RELEASE_CONNECTION_VARIABLES;
  const clientId = env[clientIdVariable]?.trim() ?? "";
  const groups = (env[groupsVariable] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value === "mail" || value === "calendar");
  return JSON.stringify({ clientId, groups });
}

/**
 * The settings a built connections.node carries: each distinct settings text compiled into it, as
 * the C string `releaseConnections` gives the compiler. A universal module holds one per architecture.
 */
export function carriedConnections(module: Uint8Array): string[] {
  const text = Buffer.from(module.buffer, module.byteOffset, module.byteLength).toString("latin1");
  return [...new Set(text.match(/\{"clientId":[^\0]*?\}(?=\0)/g) ?? [])];
}

/** One Node-API module for the app's utility process and the standalone Mac engine. */
export function buildConnections(file: string, env: NodeJS.ProcessEnv): void {
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-DCLAWTRATE_CONNECTIONS=" + JSON.stringify(releaseConnections(env)),
    "-fobjc-arc",
    "-Wall",
    "-Werror",
    "-O2",
    "-arch",
    "arm64",
    "-arch",
    "x86_64",
    "-mmacosx-version-min=12.0",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-isystem",
    nodeHeaders(),
    "-framework",
    "Foundation",
    "-framework",
    "Security",
    "-framework",
    "LocalAuthentication",
    join(import.meta.dirname, "mac", "connections.m"),
    "-o",
    file,
  ]);
}
