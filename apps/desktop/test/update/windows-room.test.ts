import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as tree from "../../src/main/update-tree-fs.ts";
import {
  installerSizes,
  noRoomWords,
  updateShortfall,
  type Drive,
} from "../../src/main/update/windows-room.ts";

vi.mock("../../src/main/update-tree-fs.ts", { spy: true });
vi.mock("node:fs/promises", { spy: true });

const MB = 1024 * 1024;
let dir: string;
let installer: string;
let app: string;
let temporary: string;

/** One LZMA2 chunk of `packed` bytes that unpacks to `size`; `fresh` also carries its properties. */
function chunk(size: number, packed: number, fresh = false): Buffer {
  const head = Buffer.alloc(fresh ? 6 : 5);
  head[0] = (fresh ? 0xe0 : 0x80) | ((size - 1) >> 16);
  head.writeUInt16BE((size - 1) & 0xffff, 1);
  head.writeUInt16BE(packed - 1, 3);
  return Buffer.concat([head, Buffer.alloc(packed, 0xff)]);
}
/** A chunk kept as it is. */
const plain = (size: number) => Buffer.concat([Buffer.from([1, 0, size - 1]), Buffer.alloc(size)]);
const END = Buffer.from([0]);

/** An archive as 7-Zip lays it out: its start, the streams, then the packed list and its record. */
function archive(streams: Buffer, says = streams.length): Buffer {
  const list = Buffer.alloc(20, 0);
  const record = Buffer.alloc(24);
  // The number takes two more bytes, as in a real installer it takes three or four.
  record.set([0x17, 0x06, 0xc0 | (says >> 16), says & 0xff, (says >> 8) & 0xff, 0x01, 0x09, 20]);
  const start = Buffer.alloc(32);
  start.set([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]);
  start.writeBigUInt64LE(BigInt(streams.length + list.length), 12);
  start.writeBigUInt64LE(BigInt(record.length), 20);
  return Buffer.concat([start, streams, list, record]);
}
/** The archive in an installer, after a program that itself holds an archive's signature. */
function setup(inside: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32LE(inside.length);
  const program = Buffer.concat([Buffer.alloc(500, 7), inside.subarray(0, 8), Buffer.alloc(500)]);
  return Buffer.concat([program, length, inside, Buffer.alloc(300, 9)]);
}
/** 40 chunks of 2 MB, less than the largest a chunk can be, and two short streams beside them. */
const big = 40 * 2 * MB;
const streams = Buffer.concat([
  ...[chunk(70_000, 300, true), END],
  ...[chunk(2 * MB, 65_536, true), ...Array.from({ length: 39 }, () => chunk(2 * MB, 9)), END],
  ...[plain(200), END],
]);
const APP = 70_000 + big + 200;
const ARCHIVE = archive(streams).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-room-"));
  installer = join(dir, "setup.exe");
  app = join(dir, "app");
  temporary = join(dir, "temporary");
  mkdirSync(join(app, "resources"), { recursive: true });
  mkdirSync(temporary);
  writeFileSync(installer, setup(archive(streams)));
  // The old app: 12 MB, some of it in a folder.
  writeFileSync(join(app, "Clawtrate.exe"), Buffer.alloc(8 * MB, 1));
  writeFileSync(join(app, "resources", "app.asar"), Buffer.alloc(4 * MB, 1));
  sized(1);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const OLD = 12 * MB;
/** Kept for the installer's own files. */
const BESIDE = 10 * MB;
/** What each file takes on the drive, as a share of its size, whatever this computer's disk does. */
function sized(share: number) {
  const { lstat } = tree;
  vi.mocked(tree.lstat).mockImplementation((async (path: string) => {
    const size = path.endsWith("app.asar") ? 4 * MB : 8 * MB;
    return { size, blocks: (size * share) / 512 };
  }) as unknown as typeof lstat);
}
/** One drive, or two, with this many bytes free. */
const drives =
  (forApp: number, forTemporary?: number): Drive =>
  async (folder) =>
    folder === app || forTemporary === undefined
      ? { id: 1, free: forApp }
      : { id: 2, free: forTemporary };
const look = (read: Drive) => updateShortfall(installer, app, temporary, read);

it("#8655: the new app's size is read from the installer without unpacking it", async () => {
  expect(await installerSizes(installer)).toEqual({ archive: ARCHIVE, app: APP });
});

it.each([
  ["no archive", () => Buffer.alloc(5000, 7)],
  ["an archive that is cut short", () => setup(archive(streams)).subarray(0, 20_000)],
  ["streams that end after the archive says", () => setup(archive(streams, streams.length - 3))],
  [
    "a chunk of another kind",
    () => setup(archive(Buffer.concat([Buffer.from([3]), plain(200).subarray(1), streams]))),
  ],
  [
    "a list that isn't packed",
    () => {
      const inside = archive(streams);
      inside[inside.length - 24] = 1;
      return setup(inside);
    },
  ],
])("#8655: an update goes on when its installer holds %s", async (_, file) => {
  writeFileSync(installer, file());
  expect(await installerSizes(installer)).toBeNull();
  expect(await look(drives(0))).toBeNull();
});

it("#8655: with one drive, an update is refused only below what its last way in takes", async () => {
  const least = ARCHIVE + APP - OLD + BESIDE;
  expect(await look(drives(least))).toBeNull();
  const short = await look(drives(least - 1));
  // What it asks for is enough for the usual way, with both copies of the new app.
  expect(short!.bytes).toBe(ARCHIVE + 2 * APP - OLD + BESIDE - (least - 1));
});

it("#8655: with two drives, each is held to what the update takes there", async () => {
  const unpacked = ARCHIVE + APP + BESIDE;
  const more = APP - OLD + BESIDE;
  expect(await look(drives(more, unpacked))).toBeNull();
  expect((await look(drives(more, unpacked - 1)))!.bytes).toBe(1);
  expect((await look(drives(more - 5, unpacked)))!.bytes).toBe(5);
  // Plenty on the other drive doesn't make up for it.
  expect((await look(drives(unpacked, unpacked - 1)))!.bytes).toBe(1);
});

it("#8655: with room to spare the old app isn't measured", async () => {
  expect(await look(drives(ARCHIVE + APP + BESIDE))).toBeNull();
  expect(tree.readdir).not.toHaveBeenCalled();
});

it("#8655: an update goes on when the free space or the old app can't be read, or Windows compresses it", async () => {
  expect(await look(drives(0))).not.toBeNull();
  expect(await look(() => Promise.reject(new Error("no drive")))).toBeNull();
  sized(0.6);
  expect(await look(drives(0))).toBeNull();
  sized(1);
  vi.mocked(tree.readdir).mockRejectedValueOnce(new Error("no folder"));
  expect(await look(drives(0))).toBeNull();
});

it("#8655: this computer's drives can be read", async () => {
  // Far less than any computer that runs this has free.
  expect(await updateShortfall(installer, app, temporary)).toBeNull();
  const { drive } = (await look(async () => ({ id: 1, free: 0 })))!;
  // Only Windows has drive letters.
  expect(drive).toEqual(process.platform === "win32" ? expect.stringMatching(/^[a-z]:$/i) : null);
});

describe("the drive that is named", () => {
  /** The temporary folder is on a full drive 2, at `real`; `roots` says which drive each letter is. */
  const named = (real: () => Promise<string>, roots: Record<string, number>) =>
    updateShortfall(
      installer,
      app,
      temporary,
      async (folder) => {
        if (folder === temporary) return { id: 2, free: 0 };
        if (folder === app) return { id: 1, free: Number.MAX_SAFE_INTEGER };
        return { id: roots[folder], free: 0 };
      },
      async (folder) => (folder === temporary ? real() : folder),
    );
  const bytes = ARCHIVE + APP + BESIDE;

  it("#8655: is the one a linked folder leads to", async () => {
    const roots = { "C:\\": 1, "D:\\": 2 };
    expect(await named(async () => "D:\\Temp", roots)).toEqual({ drive: "D:", bytes });
  });

  it("#8655: follows the links of this computer's own folders, for either full drive", async () => {
    vi.mocked(realpath).mockImplementation(async (path) =>
      path === temporary ? "D:\\Temp" : "E:\\Clawtrate",
    );
    const ids: Record<string, number> = { [app]: 5, "E:\\": 5, [temporary]: 4, "D:\\": 4 };
    const full = (id: number) =>
      updateShortfall(installer, app, temporary, async (folder) => ({
        id: ids[folder],
        free: ids[folder] === id ? 0 : Number.MAX_SAFE_INTEGER,
      }));
    expect((await full(4))!.drive).toBe("D:");
    expect((await full(5))!.drive).toBe("E:");
  });

  it.each([
    ["the real folder can't be found", () => Promise.reject(new Error("no answer"))],
    ["the full drive has no letter of its own", async () => "C:\\mounted\\Temp"],
    ["the folder is on a network share", async () => "\\\\server\\share\\Temp"],
  ])("#8655: isn't named when %s", async (_, real) => {
    const short = await named(real, { "C:\\": 1, "\\\\server\\share\\": 2 });
    expect(short).toEqual({ drive: null, bytes });
    expect(noRoomWords(short!).message).toBe("There isn't enough room on the disk for the update.");
  });
});

it.each([0, 1, 100_000])(
  "#8655: with two drives, freeing just the number shown leaves room for the installer's own files (%i bytes under it)",
  async (under) => {
    // So full that what is missing is a number that is shown as it is, or just under one.
    const missing = 50 * MB - under;
    const free = ARCHIVE + APP + BESIDE - missing;
    const short = (await look(drives(Number.MAX_SAFE_INTEGER, free)))!;
    const shown = Number(/about (\d+) MB/.exec(noRoomWords(short).detail)![1]) * MB;
    expect(shown).toBe(50 * MB);
    expect(free + shown - (ARCHIVE + APP)).toBeGreaterThanOrEqual(BESIDE);
    expect(await look(drives(Number.MAX_SAFE_INTEGER, free + shown))).toBeNull();
  },
);

it.each([
  [1, "50"],
  [50 * MB, "50"],
  [50 * MB + 1, "100"],
  [391 * MB, "400"],
])("#8655: %i bytes short is said in words, rounded up", (bytes, said) => {
  expect(noRoomWords({ drive: "C:", bytes })).toEqual({
    message: "There isn't enough room on drive C: for the update.",
    detail: `Free up about ${said} MB there, then choose Restart to Update again.`,
  });
});
