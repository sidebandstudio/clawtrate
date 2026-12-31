// What the checks of the tunnel on Windows share: the stand-in for Tailscale in a folder of the
// test's own, the starter the engine is given for it, and the tunnel alone on a clock the test moves.
import { mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { removeFolder } from "../../../test/run-temp.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { tailscaleStarter } from "../src/index.ts";
import { createTunnel } from "../src/tunnel/tunnel.ts";
import { manualClock } from "./socket.ts";
import { windowsTailscaleStandIn, type StandInState } from "./tailscale-stand-in.ts";

/**
 * A folder of the test's own by its real path: a junction on the way to the temporary folder, as
 * some computers have, would make every lookup below refuse for that reason alone.
 */
export const folder = (prefix: string) => realpathSync.native(tempDir(prefix));

/**
 * What is left at `name` in `root`, each entry with the error its removal gives now. Node's own
 * error for a folder names neither. Never a full path.
 */
function leftIn(root: string, name = "."): string[] {
  const path = join(root, name);
  const shown = name === "." ? "the folder itself" : name;
  const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "an unknown error";
  const inside: string[] = [];
  try {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const at = name === "." ? entry.name : `${name}/${entry.name}`;
      if (entry.isDirectory()) {
        inside.push(...leftIn(root, at));
        continue;
      }
      try {
        unlinkSync(join(root, at));
        inside.push(`${at} (removed now)`);
      } catch (error) {
        inside.push(`${at} (${code(error)})`);
      }
    }
  } catch (error) {
    inside.push(`${shown} can't be listed (${code(error)})`);
  }
  try {
    rmdirSync(path);
    return [...inside, `${shown} (removed now)`];
  } catch (error) {
    return [...inside, `${shown} (${code(error)})`];
  }
}

/** Removal can delete the call log before it fails on the folder itself. */
export function removeStandIn(remove: () => void, calls?: () => { pid: number }[], root?: string) {
  let pids: Set<number> | undefined;
  try {
    if (calls) pids = new Set(calls().map(({ pid }) => pid));
  } catch {
    // A missing or incomplete log must not prevent removal.
  }
  try {
    remove();
  } catch (error) {
    const alive: number[] = [];
    let unknown = !pids;
    for (const pid of pids ?? []) {
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        unknown = true;
        continue;
      }
      try {
        process.kill(pid, 0);
        alive.push(pid);
      } catch (probe) {
        if ((probe as NodeJS.ErrnoException).code !== "ESRCH") unknown = true;
      }
    }
    const status = alive.join(", ") || (unknown ? "unable to tell" : "none");
    const note = unknown && alive.length ? " Unable to check every PID." : "";
    console.error(`Tailscale stand-in PIDs still running: ${status}.${note}`);
    if (root !== undefined)
      console.error(`Left in the stand-in's folder: ${leftIn(root).join(", ")}.`);
    throw error;
  }
}

/** The stand-in in a folder of the test's own, and the starter the engine is given for it. */
export function installed(initial: Partial<StandInState> = {}) {
  const root = mkdtempSync(join(tmpdir(), "tailscale-"));
  let stand: ReturnType<typeof windowsTailscaleStandIn> | undefined;
  onTestFinished(() => removeStandIn(() => removeFolder(root), stand?.calls, root));
  stand = windowsTailscaleStandIn(realpathSync.native(root), initial);
  return { stand, starter: tailscaleStarter(stand.env, "win32") };
}

/** The tunnel alone, on a clock the test moves, for an engine listening on `port`. */
export function tunnelOn(starter: ReturnType<typeof installed>["starter"], port = 47_123) {
  const clock = manualClock();
  const home = tempDir("tunnel-");
  const tunnel = createTunnel({ starter, home, clock, keepPort: () => {}, released: () => {} });
  tunnel.listening(port);
  onTestFinished(() => tunnel.close());
  const look = async () => {
    const answered = await tunnel.callers["tunnel.look"]!({}, new AbortController().signal);
    if (!("value" in answered)) throw new Error(answered.refused);
    return (answered.value as { tunnel: Record<string, unknown> }).tunnel;
  };
  return { tunnel, clock, home, look };
}

/** The adds and removes the stand-in was asked for. */
export const changes = (stand: ReturnType<typeof installed>["stand"]) =>
  stand.calls().filter(({ args }) => args[0] === "serve" && args[1] !== "status");
