// Run by held-start-kill.ts, for held-start.test.ts and stale-switch-start.test.ts, as a process of
// its own, which it ends with SIGKILL by its handle:
// starts version 2.0.0 of the engine on the home it is given, which migrates its record, and
// - `settling`: stays closed far longer than the test waits, so it is killed before it commits;
// - `marked`: commits at once and says "marked" the moment the mark is on disk, then waits there.
import { writeSync } from "node:fs";
import { startEngine } from "../src/start.ts";

const [home = "", mode = ""] = process.argv.slice(2);
const hold = (): never => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error("Not reached.");
};
await startEngine({
  home,
  ownerSecret: "child-secret-7d2e-41a9-b6c3-0f8e5a",
  agents: new Map(),
  env: {},
  version: "2.0.0",
  control: { platform: process.platform },
  closedMs: mode === "marked" ? 0 : 10 * 60_000,
  committed: () => {
    if (mode !== "marked") return;
    writeSync(1, "marked\n");
    hold();
  },
});
writeSync(1, "open\n");
hold();
