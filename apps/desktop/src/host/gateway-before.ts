// An install that connected to an OpenClaw gateway, as its first launch on the engine finds it: the
// connection its gateway build saved in `gateway/state.json` of the app's data folder, read as plain
// JSON. Nothing else of that folder is opened, its credentials least of all, and nothing is written
// there. Once that first launch is past, a mark in the data folder itself says so.
import { loopbackHost, type GatewayBefore } from "@clawtrate/core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The mark that the first launch after the move is past, beside `gateway/`, never in it. */
const SEEN = "gateway-welcome-seen.json";

/** The record Clawtrate kept of the OpenClaw it installed on this computer. */
const INSTALL_RECORD = "openclaw-install.json";

/** The saved connection, `connection` in the gateway build's settings, or null. */
function savedConnection(dataDir: string): Record<string, unknown> | null {
  try {
    const settings = JSON.parse(readFileSync(join(dataDir, "gateway", "state.json"), "utf8"));
    const saved = settings?.connection;
    const connection = typeof saved === "string" ? JSON.parse(saved) : null;
    return typeof connection?.url === "string" ? connection : null;
  } catch {
    return null;
  }
}

/**
 * Where the install's gateway ran, or null for an install that never connected to one, or whose
 * first launch after the move is past. This computer when the saved address is loopback, its
 * connection went by local connect (`route`), or Clawtrate installed OpenClaw here; otherwise the
 * address's host.
 */
export function readGatewayBefore(dataDir: string): GatewayBefore | null {
  if (existsSync(join(dataDir, SEEN))) return null;
  const connection = savedConnection(dataDir);
  if (connection === null) return null;
  let host: string;
  try {
    host = new URL(connection.url as string).hostname;
  } catch {
    return null;
  }
  if (
    loopbackHost(host) ||
    typeof connection.route === "string" ||
    existsSync(join(dataDir, INSTALL_RECORD))
  )
    return { at: "here" };
  return { at: "host", host: host.replace(/^\[(.*)\]$/, "$1") };
}

/** Marks the first launch after the move as past: later launches open as usual. */
export function markGatewayWelcomeSeen(dataDir: string): void {
  writeFileSync(join(dataDir, SEEN), "{}\n", { mode: 0o600 });
}
