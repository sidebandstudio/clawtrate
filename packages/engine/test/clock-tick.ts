import { lstatSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../../test/temp-dir.ts";

/**
 * Waits until the disk gives a later time than now. It keeps times in steps of some milliseconds, so
 * two changes in one step have the same time and nothing tells them apart.
 */
export function untilDiskClockMoves(): void {
  const probe = join(tempDir("clock-tick-"), "probe");
  const now = (): bigint => {
    rmSync(probe, { force: true });
    writeFileSync(probe, "");
    return lstatSync(probe, { bigint: true }).ctimeNs;
  };
  const start = now();
  const end = performance.now() + 5_000;
  while (now() <= start)
    if (performance.now() > end) throw new Error("The disk's clock never moved on.");
}
