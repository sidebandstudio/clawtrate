import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { nodeHeaders } from "./haptics.ts";

/** Only the release inputs go into the signed binary. Runtime environment variables have no effect. */
export function releaseConnections(env: NodeJS.ProcessEnv): string {
  const clientId = env.CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID?.trim() ?? "";
  const groups = (env.CLAWTRATE_RELEASE_GOOGLE_GROUPS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value === "mail" || value === "calendar");
  return JSON.stringify({ clientId, groups });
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
