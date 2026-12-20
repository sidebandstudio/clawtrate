// A reference whose bytes the engine can't read back, on a disk that fails a read (#3868 review):
// giving that name again is refused, and what is there stays. Reads fail only while `failing`.
import type * as Fs from "node:fs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { addReferenceFile, referenceTaken } from "../src/bots/references.ts";

const disk = vi.hoisted(() => ({ failing: false }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const readSync = ((...args: Parameters<typeof fs.readSync>) => {
    if (disk.failing) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    return fs.readSync(...args);
  }) as typeof fs.readSync;
  return { ...fs, default: { ...fs, readSync }, readSync };
});

const TRIP = "Harbour Line departs at 9:15 AM from platform 4.\n";

it("#3868 review: a file there that fails to read is never written over: its name is refused as taken", () => {
  const folder = tempDir("references-io-");
  addReferenceFile(folder, "trip.txt", TRIP, []);
  disk.failing = true;
  try {
    expect(() => addReferenceFile(folder, "trip.txt", "Something else.\n", [])).toThrow(
      referenceTaken("trip.txt").slice(1, -1),
    );
  } finally {
    disk.failing = false;
  }
  expect(readFileSync(join(folder, "references", "trip.txt"), "utf8")).toBe(TRIP);
});
