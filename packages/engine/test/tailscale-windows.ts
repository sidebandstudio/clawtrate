// What the checks of the tunnel on Windows share: the stand-in for Tailscale in a folder of the
// test's own, the starter the engine is given for it, and the tunnel alone on a clock the test moves.
import { realpathSync } from "node:fs";
import { onTestFinished } from "vitest";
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

/** The stand-in in a folder of the test's own, and the starter the engine is given for it. */
export function installed(initial: Partial<StandInState> = {}) {
  const stand = windowsTailscaleStandIn(folder("tailscale-"), initial);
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
