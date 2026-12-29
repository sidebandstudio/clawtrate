// A reference whose bytes the engine can't read back, on a disk that fails a read (#3868 review):
// giving that name again is refused, and what is there stays. Reads fail only while `failing`.
// The same stand-in counts the bytes read and the looks at entries, and keeps every file's times
// still while `still` is set, as a disk that keeps times in steps does within one step (#4228).
import type * as Fs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { untilDiskClockMoves } from "./clock-tick.ts";
import { flushFolder, hashText } from "../src/bots/files.ts";
import {
  addReferenceFile,
  givenFilesRead,
  readReferenceFile,
  REFERENCE_CHANGED,
  REFERENCE_GONE,
  referenceFiles,
  referencesNow,
  referenceTaken,
  removeReferenceFile,
} from "../src/bots/references.ts";
import { FILE_UNREADABLE } from "../src/wire/frames.ts";

const disk = vi.hoisted(() => ({
  failing: false,
  failNext: 0,
  bytes: 0,
  looks: 0,
  still: undefined as bigint | undefined,
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof Fs>();
  const readSync = ((...args: Parameters<typeof fs.readSync>) => {
    if (disk.failing || disk.failNext > 0) {
      disk.failNext = Math.max(0, disk.failNext - 1);
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    }
    const read = fs.readSync(...args);
    disk.bytes += read;
    return read;
  }) as typeof fs.readSync;
  const lstatSync = ((...args: Parameters<typeof fs.lstatSync>) => {
    disk.looks += 1;
    const entry = fs.lstatSync(...args);
    if (disk.still !== undefined && entry !== undefined && "mtimeNs" in entry)
      Object.assign(entry, { mtimeNs: disk.still, ctimeNs: disk.still });
    return entry;
  }) as typeof fs.lstatSync;
  return { ...fs, default: { ...fs, readSync, lstatSync }, readSync, lstatSync };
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

/** The files given in `texts`, in a folder of their own, with the record's rows of them. */
function givenFiles(texts: Record<string, string>) {
  const folder = tempDir("references-io-");
  const given = Object.entries(texts).map(([name, text], i) => ({
    name,
    addedAt: i + 1,
    ...addReferenceFile(folder, name, text, []),
  }));
  return { folder, given, at: (name: string) => join(folder, "references", name) };
}

/** What the list says of each file now, and how many bytes it read to say it. */
function listed(folder: string, given: Parameters<typeof referenceFiles>[1]) {
  disk.bytes = 0;
  const missing = referenceFiles(folder, given)
    .filter((file) => file.missing)
    .map((file) => file.name);
  return { missing, bytes: disk.bytes };
}

/** The clock a minute on: what was written so far was written well before now, also on the disk. */
function later() {
  if (disk.still === undefined) untilDiskClockMoves();
  const now = Date.now() + 60_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
}

it("#4228: given files are read once, and no byte of them again while nothing changed", () => {
  const notes = "Bring the passport.\n";
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP, "notes.txt": notes });
  later();
  expect(listed(folder, given)).toEqual({ missing: [], bytes: TRIP.length + notes.length });
  expect(listed(folder, given)).toEqual({ missing: [], bytes: 0 });
  expect(listed(folder, given)).toEqual({ missing: [], bytes: 0 });
  // One changed: only that one is read. The same bytes written again are what the person gave.
  writeFileSync(at("notes.txt"), notes);
  expect(listed(folder, given)).toEqual({ missing: [], bytes: notes.length });
  expect(listed(folder, given).bytes).toBe(0);
});

it("#4228: a file changed to the same size is found, also with its time put back", () => {
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP });
  later();
  expect(listed(folder, given).missing).toEqual([]);
  const { atime, mtime } = statSync(at("trip.txt"));
  writeFileSync(at("trip.txt"), TRIP.replace("9:15", "9:45"));
  utimesSync(at("trip.txt"), atime, mtime);
  expect(listed(folder, given).missing).toEqual(["trip.txt"]);
});

it("#4228: a file changed in the same moment it was read, its size and time the same, is found", () => {
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP });
  disk.still = BigInt(Date.now()) * 1_000_000n;
  onTestFinished(() => void (disk.still = undefined));
  expect(listed(folder, given)).toEqual({ missing: [], bytes: TRIP.length });
  writeFileSync(at("trip.txt"), TRIP.replace("9:15", "9:45"));
  expect(listed(folder, given).missing).toEqual(["trip.txt"]);
  later();
  expect(listed(folder, given).missing).toEqual(["trip.txt"]);
});

it("#4228: a file that stops being readable after it was checked is missing, and is back once it can be read", () => {
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP });
  later();
  expect(listed(folder, given).missing).toEqual([]);
  chmodSync(at("trip.txt"), 0o000);
  onTestFinished(() => chmodSync(at("trip.txt"), 0o644));
  expect(listed(folder, given).missing).toEqual(["trip.txt"]);
  chmodSync(at("trip.txt"), 0o644);
  expect(listed(folder, given).missing).toEqual([]);
});

it("#4228: a change the disk never shows is listed once an open or a removal finds it, and the row can then be removed", () => {
  const changed = TRIP.replace("9:15", "9:45");
  disk.still = BigInt(Date.now()) * 1_000_000n;
  onTestFinished(() => void (disk.still = undefined));
  const opened = givenFiles({ "trip.txt": TRIP });
  const removed = givenFiles({ "trip.txt": TRIP });
  later();
  for (const { folder, given, at } of [opened, removed]) {
    expect(listed(folder, given).missing).toEqual([]);
    writeFileSync(at("trip.txt"), changed);
    // Nothing of the change shows: the list still says it is there, without a read.
    expect(listed(folder, given)).toEqual({ missing: [], bytes: 0 });
  }
  const remove = ({ folder, given }: typeof removed, missing: boolean) =>
    removeReferenceFile(folder, "trip.txt", given, { addedAt: given[0]!.addedAt, missing });
  expect(() => readReferenceFile(opened.folder, "trip.txt", opened.given)).toThrow(
    REFERENCE_GONE.slice(1, -1),
  );
  expect(() => remove(removed, false)).toThrow(REFERENCE_CHANGED.slice(1, -1));
  for (const each of [opened, removed]) {
    expect(listed(each.folder, each.given).missing).toEqual(["trip.txt"]);
    // As it is listed now, its row goes, and what is there stays.
    expect(() => remove(each, true)).not.toThrow();
    expect(readFileSync(each.at("trip.txt"), "utf8")).toBe(changed);
  }
});

it("#4228: a removal whose read of the file fails says it can't be read, not that it changed, and works once it can", () => {
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP });
  expect(listed(folder, given).missing).toEqual([]);
  const remove = () =>
    removeReferenceFile(folder, "trip.txt", given, { addedAt: 1, missing: false });
  disk.failNext = 1;
  expect(remove).toThrow(FILE_UNREADABLE.slice(1, -1));
  expect(readFileSync(at("trip.txt"), "utf8")).toBe(TRIP);
  remove();
  expect(existsSync(at("trip.txt"))).toBe(false);
});

/** How the named files stand now, and how many bytes were read to say it. */
function standing(folder: string, given: Parameters<typeof referencesNow>[1], ...names: string[]) {
  disk.bytes = 0;
  const now = referencesNow(folder, given, names).map((file) => [file.name, file.now]);
  return { now, bytes: disk.bytes };
}

it("#3867: only the files asked about are read, each once, and what is known of the rest stays known", () => {
  const texts = { "trip.txt": TRIP, "notes.txt": "Bring the passport.\n", "seat.txt": "14C\n" };
  const { folder, given } = givenFiles(texts);
  later();
  expect(standing(folder, given, "notes.txt")).toEqual({
    now: [["notes.txt", "here"]],
    bytes: texts["notes.txt"].length,
  });
  expect(standing(folder, given, "notes.txt").bytes).toBe(0);
  // Another line asks for another file: the first stays known, and the third was never read.
  expect(standing(folder, given, "trip.txt").bytes).toBe(TRIP.length);
  expect(standing(folder, given, "notes.txt", "trip.txt").bytes).toBe(0);
  expect(listed(folder, given).bytes).toBe(texts["seat.txt"].length);
});

it("#3867: a file asked about is here, gone, changed or unread, and one never given is answered by nothing", () => {
  const { folder, given, at } = givenFiles({
    "here.txt": TRIP,
    "gone.txt": TRIP,
    "longer.txt": TRIP,
    "same-size.txt": TRIP,
    "locked.txt": TRIP,
  });
  rmSync(at("gone.txt"));
  writeFileSync(at("longer.txt"), `${TRIP}And back at noon.\n`);
  writeFileSync(at("same-size.txt"), TRIP.replace("9:15", "9:45"));
  chmodSync(at("locked.txt"), 0o000);
  onTestFinished(() => chmodSync(at("locked.txt"), 0o644));
  writeFileSync(at("own.txt"), "The bot's own.\n");
  const names = [...given.map((each) => each.name), "own.txt"];
  expect(standing(folder, given, ...names).now).toEqual([
    ["here.txt", "here"],
    ["gone.txt", "gone"],
    ["longer.txt", "changed"],
    ["same-size.txt", "changed"],
    ["locked.txt", "unread"],
  ]);
  // While the disk fails its reads nothing is claimed of the file, and one failed read is tried again.
  disk.failing = true;
  try {
    expect(standing(folder, given, "here.txt").now).toEqual([["here.txt", "unread"]]);
  } finally {
    disk.failing = false;
  }
  disk.failNext = 1;
  expect(standing(folder, given, "here.txt").now).toEqual([["here.txt", "here"]]);
});

it("#4472: with a link in place of the bot's folder of files, each file in it counts as removed", () => {
  const { folder, given } = givenFiles({ "trip.txt": TRIP, "seat.txt": "14C\n" });
  const elsewhere = tempDir("references-elsewhere-");
  renameSync(join(folder, "references"), join(elsewhere, "references"));
  symlinkSync(join(elsewhere, "references"), join(folder, "references"));
  writeFileSync(join(elsewhere, "references", "seat.txt"), "Row 14, by the window.\n");
  expect(standing(folder, given, "trip.txt", "seat.txt")).toEqual({
    now: [
      ["trip.txt", "gone"],
      ["seat.txt", "gone"],
    ],
    bytes: 0,
  });
  for (const name of ["trip.txt", "TRIP.txt"])
    expect(readBy(folder, given, `references/${name}`)).toMatchObject({ read: [], bytes: 0 });
});

/** Which given files a call of `paths` read, with the looks and the bytes it took to say so. */
function readBy(folder: string, given: Parameters<typeof givenFilesRead>[2], ...paths: string[]) {
  disk.bytes = 0;
  disk.looks = 0;
  const read = givenFilesRead({ folder, real: folder }, paths, given).map((file) => file.name);
  return { read, looks: disk.looks, bytes: disk.bytes };
}

it("#3867: a read outside the given files' folder, or by a bot given none, never touches the disk", () => {
  const { folder, given } = givenFiles({ "trip.txt": TRIP });
  const nothing = { read: [], looks: 0, bytes: 0 };
  expect(readBy(folder, given, "notes.md", "/work/trip.txt", "old/references/trip.txt")).toEqual(
    nothing,
  );
  expect(readBy(folder, given, "way/../references/trip.txt")).toEqual(nothing);
  expect(readBy(folder, [], "references/trip.txt")).toEqual(nothing);
  expect(readBy(folder, given, "references/trip.txt").looks).toBeGreaterThan(0);
});

it("#3867: a given file read again and again is read once to know it, and once more only when it changed", () => {
  const { folder, given, at } = givenFiles({ "trip.txt": TRIP, "seat.txt": "14C\n" });
  later();
  const trip = () => readBy(folder, given, "references/trip.txt");
  expect(trip()).toMatchObject({ read: ["trip.txt"], bytes: TRIP.length });
  expect(trip()).toMatchObject({ read: ["trip.txt"], bytes: 0 });
  // Another file read between leaves it known, and so is it for the line that asks how it stands.
  expect(readBy(folder, given, "references/seat.txt").bytes).toBe(4);
  expect(trip()).toMatchObject({ read: ["trip.txt"], bytes: 0 });
  expect(standing(folder, given, "trip.txt")).toEqual({ now: [["trip.txt", "here"]], bytes: 0 });
  writeFileSync(at("trip.txt"), TRIP.replace("9:15", "9:45"));
  expect(trip()).toMatchObject({ read: [], bytes: TRIP.length });
  expect(trip()).toMatchObject({ read: [], bytes: 0 });
});
