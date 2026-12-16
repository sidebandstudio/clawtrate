// Stand-ins for agent setup in the engine and client tests.
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { MARKER } from "../src/agents/install-attempt-windows.ts";
import type { StartSetUpProgram } from "../src/agents/setup.ts";
import { manualClock } from "./socket.ts";

/** A clock that moves only when the test says, and counts the timers armed on it. */
export function countingClock() {
  const clock = manualClock();
  let armed = 0;
  return {
    now: clock.now,
    advance: clock.advance,
    armed: () => armed,
    after(ms: number, fn: () => void) {
      armed += 1;
      let done = false;
      const settle = () => {
        if (done) return false;
        done = true;
        armed -= 1;
        return true;
      };
      const cancel = clock.after(ms, () => {
        if (settle()) fn();
      });
      return () => {
        if (settle()) cancel();
      };
    },
  };
}

/**
 * A starter for the Windows install: its preparation, the one start given the installer's digest,
 * is made here as its PowerShell makes it (the attempt's folder, its empty script, and the marker
 * that binds their IDs and the digest) and ends at once; every other start goes to `start`. Each
 * preparation's launch is kept in `made`.
 */
export const windowsPrepared =
  (start: StartSetUpProgram, made: ProgramLaunch[] = []): StartSetUpProgram =>
  (launch) => {
    const sha = launch.env.CLAWTRATE_SHA256;
    if (sha === undefined) return start(launch);
    made.push(launch);
    const dir = launch.env.CLAWTRATE_ATTEMPT!;
    const script = join(dir, "install.ps1");
    const marker = join(dir, MARKER);
    mkdirSync(dir);
    writeFileSync(script, "", { flag: "wx" });
    writeFileSync(marker, "", { flag: "wx" });
    const ids = [dir, script, marker].map((path) => lstatSync(path, { bigint: true }).ino);
    writeFileSync(marker, [basename(dir), ...ids, sha].join("|"));
    return {
      exited: Promise.resolve({ code: 0, signal: null, started: true }),
      end: async () => {},
    };
  };
