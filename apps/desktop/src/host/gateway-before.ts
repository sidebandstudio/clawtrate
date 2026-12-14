// An install that connected to an OpenClaw gateway, as its first launch on the engine finds it: the
// connection its gateway build saved in `gateway/state.json` of the app's data folder, read as plain
// JSON. Nothing else of that folder is opened, its credentials least of all, and nothing is written
// there. Once that first launch is past, a mark in the data folder itself says so.
import { loopbackHost, type GatewayBefore } from "@clawtrate/core";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The mark that the first launch after the move is past, beside `gateway/`, never in it. */
const SEEN = "gateway-welcome-seen.json";

/** The record Clawtrate kept of the OpenClaw it installed on this computer. */
const INSTALL_RECORD = "openclaw-install.json";

/** Past this, the settings are not the gateway build's: read at startup, before the window opens. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/** Whether anything is at `path`, a link included, without following it. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The saved connection's address and local-connect route, from `connection` in the gateway build's
 * settings, or null. Nothing else of it is kept: a token saved with it is never held.
 */
function savedConnection(dataDir: string): { url: string; route: unknown } | null {
  const path = join(dataDir, "gateway", "state.json");
  try {
    // A link is never followed, and a file past the cap isn't read.
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) return null;
    const saved: unknown = JSON.parse(readFileSync(path, "utf8"))?.connection;
    if (typeof saved !== "string") return null;
    const { url, route } = JSON.parse(saved) as { url?: unknown; route?: unknown };
    return typeof url === "string" ? { url, route } : null;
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
  // Anything at the mark's place, a link included, is never followed: the welcome is past.
  if (present(join(dataDir, SEEN))) return null;
  const connection = savedConnection(dataDir);
  if (connection === null) return null;
  let host: string;
  try {
    host = new URL(connection.url).hostname;
  } catch {
    return null;
  }
  if (
    loopbackHost(host) ||
    (typeof connection.route === "string" && connection.route !== "") ||
    existsSync(join(dataDir, INSTALL_RECORD))
  )
    return { at: "here" };
  return { at: "host", host: host.replace(/^\[(.*)\]$/, "$1") };
}

/** Marks the first launch after the move as past: later launches open as usual. */
export function markGatewayWelcomeSeen(dataDir: string): void {
  writeFileSync(join(dataDir, SEEN), "{}\n", { mode: 0o600 });
}
