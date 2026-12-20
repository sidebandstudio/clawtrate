// A reference whose bytes the engine can't read back, on a disk that fails a read (#3868 review):
// giving that name again is refused, and what is there stays. Reads fail only while `failing`.
import type * as Fs from "node:fs";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { flushFolder, hashText } from "../src/bots/files.ts";
import {
  addReferenceFile,
  readReferenceFile,
  referenceFiles,
  referenceTaken,
} from "../src/bots/references.ts";

const disk = vi.hoisted(() => ({ failing: false, failNext: 0 }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const readSync = ((...args: Parameters<typeof fs.readSync>) => {
    if (disk.failing || disk.failNext > 0) {
      disk.failNext = Math.max(0, disk.failNext - 1);
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    }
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

it("#3868 review: giving the same name again replaces the person's earlier file, whatever a read before it said", () => {
  const folder = tempDir("references-io-");
  addReferenceFile(folder, "trip.txt", TRIP, []);
  const given = (text: string) => [
    { name: "trip.txt", addedAt: 1, hash: hashText(text), size: Buffer.byteLength(text) },
  ];
  // One read fails: the list calls the person's file missing, and they give it again.
  disk.failNext = 1;
  const files = referenceFiles(folder, given(TRIP));
  expect(files).toEqual([expect.objectContaining({ name: "trip.txt", missing: true })]);
  const later = "Harbour Line departs at 9:45 AM from platform 2.\n";
  addReferenceFile(folder, "trip.txt", later, files);
  // What they gave the second time is the file, read after read.
  expect(readReferenceFile(folder, "trip.txt", given(later))).toBe(later);
  expect(readReferenceFile(folder, "trip.txt", given(later))).toBe(later);
});

it("#3868 review: a folder flush never opens through a link to a folder", () => {
  const root = tempDir("references-flush-link-");
  mkdirSync(join(root, "elsewhere"));
  symlinkSync(join(root, "elsewhere"), join(root, "references"));
  expect(() => flushFolder(join(root, "references"))).toThrow();
});
