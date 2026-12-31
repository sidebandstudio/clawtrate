// What a person is told when a file of theirs can't go up (#7027): which file, why, and what to do.
// And that a file is on the disk before the record names it (#8659), and that a file which goes
// again after a lost connection isn't counted beside its own first try (#8761).
// A full disk is a stand-in for the system's own write; every name is invented.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Caller } from "../src/devices/devices.ts";
import { NothingKept } from "../src/nothing-kept.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createUploads, UPLOAD_LEAST_MINUTES } from "../src/tools/uploads.ts";
import { NO_ROOM } from "../src/tools/no-room.ts";
import { MAX_UNSENT_FILE_BYTES } from "../src/tools/put.ts";
import {
  FAULT_LINE,
  MAX_FILE_NAME_BYTES,
  MAX_SENT_FILE_BYTES,
  MAX_TASK_FILE_BYTES,
  TOO_MUCH_WAITING,
} from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type Through = "file" | "folder" | "home";
/** The write that fails now, and the system's code for it. */
const disk = vi.hoisted(() => ({
  fails: null as string | null,
  code: "ENOSPC",
  /** Nothing of an upload can be removed. */
  stuck: false,
  /** What was done to an uploaded file, in order. */
  steps: [] as string[],
  /** What was begun to be written through, failed or not. */
  begun: [] as string[],
  /** What waits, for as long as `slow` does. */
  waits: null as string | null,
  slow: undefined as Promise<void> | undefined,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  const failure = () =>
    Object.assign(new Error(`${disk.code}: /private/home`), { code: disk.code });
  const failing =
    <A extends unknown[], R>(name: string, call: (...args: A) => R) =>
    (...args: A): R => {
      if (disk.fails === name && String(args[0]).includes("uploads")) throw failure();
      return call(...args);
    };
  return {
    ...real,
    writeFileSync: failing("begin", real.writeFileSync),
    appendFileSync: failing("piece", real.appendFileSync),
    renameSync: failing("end", (...args: Parameters<typeof real.renameSync>) => {
      real.renameSync(...args);
      if (String(args[0]).includes("uploads")) disk.steps.push("moved");
    }),
    rmSync: (...args: Parameters<typeof real.rmSync>) => {
      if (disk.stuck && String(args[0]).includes("uploads")) throw failure();
      real.rmSync(...args);
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof FsPromises>();
  const through = (path: string): Through | undefined => {
    if (basename(dirname(path)) === "uploads") return "file";
    if (basename(path) === "files") return "folder";
    return basename(path).startsWith("engine-home-") ? "home" : undefined;
  };
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const file = await real.open(...args);
      const what = through(String(args[0]));
      if (what === undefined) return file;
      const sync = file.sync.bind(file);
      file.sync = async () => {
        disk.begun.push(what);
        if (disk.waits === what) await disk.slow;
        if (disk.fails === what)
          throw Object.assign(new Error(`${disk.code}: /private/home`), { code: disk.code });
        await sync();
        disk.steps.push(`${what} written through`);
      };
      return file;
    },
  };
});
afterEach(() => {
  Object.assign(disk, { fails: null, code: "ENOSPC", stuck: false, waits: null, slow: undefined });
  Object.assign(disk, { steps: [], begun: [] });
});

async function uploads() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const home = tempDir("engine-home-");
  const files = createFileStore(home);
  const sweeps = { fail: false };
  const sweep = () => {
    if (sweeps.fail) throw new Error("no sweep");
    sweepUnused(record, files);
  };
  const clock = manualClock();
  const made = createUploads({ record, files, sweep, home, clock });
  onTestFinished(() => made.close());
  record.subscribe((event) => void (event.kind === "file.put" && disk.steps.push("recorded")));
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  commit("bot.settle", { botId: "ada", work: "create", ok: true });
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const connection = new AbortController();
  const call = async (
    kind: string,
    payload: Record<string, unknown>,
    owner: AbortSignal = connection.signal,
    caller?: Caller,
  ) => made.callers[kind]!(payload, owner, caller);
  /** A file of four bytes, all of it come: its upload's id, or the first refusal on the way. */
  const come = async (
    name: string,
    text = "beds",
  ): Promise<{ uploadId: string; refused?: never } | { refused: string }> => {
    const begun = await call("file.put.begin", { taskId, name, size: 4 });
    if ("refused" in begun) return begun;
    const { uploadId } = begun.value as { uploadId: string };
    const bytes = Buffer.from(text).toString("base64");
    const piece = await call("file.put.piece", { uploadId, offset: 0, bytes });
    return "refused" in piece ? piece : { uploadId };
  };
  /** The first refusal on the way of a file of four bytes, or null where it went up. */
  const put = async (name: string): Promise<string | null> => {
    const up = await come(name);
    if (up.refused !== undefined) return up.refused;
    const end = await call("file.put.end", up);
    return "refused" in end ? end.refused : null;
  };
  /** Leaves room for `room` bytes and no more in the chat, or among all the files that wait. */
  const fill = (what: "chat" | "waiting", room: number) => {
    const most = what === "chat" ? MAX_TASK_FILE_BYTES : MAX_UNSENT_FILE_BYTES;
    const [type, hash] = ["application/zip", "c".repeat(64)];
    const fileIds: string[] = [];
    for (let left = most - room; left > 0; left -= MAX_SENT_FILE_BYTES) {
      const size = Math.min(left, MAX_SENT_FILE_BYTES);
      const { receipt } = commit("file.put", { taskId, name: "a.zip", type, size, hash });
      fileIds.push(receipt.made[0]!);
      // A draft's file is its chat's, and doesn't wait to be sent.
      if (what === "chat") commit("file.keep", { taskId, fileIds: fileIds.slice(-1) });
    }
  };
  const stored = () => (existsSync(join(home, "files")) ? readdirSync(join(home, "files")) : []);
  return {
    ...{ put, come, call, clock, connection, stored, sweep, sweeps, home, fill, taskId },
    close: () => made.close(),
    deleteTask: () => void commit("task.delete", { taskId }),
    unsentBytes: () => record.view((state) => state.unsentFileBytes()),
    left: () => readdirSync(join(home, "uploads")),
  };
}

it.each(["begin", "piece", "end"])(
  "#7027: a disk that is full at an upload's %s names the file and says what to do",
  async (at) => {
    const { put, left } = await uploads();
    expect(await put("rota.txt")).toBeNull();
    for (const code of ["ENOSPC", "EDQUOT"]) {
      Object.assign(disk, { fails: at, code });
      expect(await put("beds.pdf")).toBe(
        "beds.pdf couldn't be saved. The computer that keeps this chat is full. " +
          "Make some room there, then send it again.",
      );
      expect(left()).toEqual([]);
    }
    // Any other error is no full disk: it says nothing of one, nor of a path.
    disk.code = "EIO";
    await expect(put("beds.pdf")).rejects.toThrow(new NothingKept(FAULT_LINE));
    disk.fails = null;
    expect(await put("beds.pdf")).toBeNull();
  },
);

it("#7027: a name that can't be sent is said with the file's name, so it is found among several", async () => {
  const { put } = await uploads();
  const next = "Rename the file, then add it again.";
  expect(await put("May:June.pdf")).toBe(
    `May:June.pdf has a character in its name that can't be sent, such as : or /. ${next}`,
  );
  expect(await put(`${"x".repeat(MAX_FILE_NAME_BYTES)}.pdf`)).toBe(
    `${"x".repeat(79)}… has a name that's too long. ${next}`,
  );
  expect(await put(" ")).toBe("A file needs a name.");
});

/** What is written through waits until the function this returns is called. */
function slowDisk(what: Through): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  Object.assign(disk, { waits: what, slow: promise, begun: [] });
  return resolve;
}
const reached = (what: Through) => vi.waitFor(() => expect(disk.begun).toContain(what));
const recorded = () => disk.steps.filter((step) => step === "recorded").length;
const NOT_OPEN = { refused: "That upload is not open." };

it("#8659: a file and its place are written through to the disk before the record names it", async () => {
  const { put } = await uploads();
  expect(await put("beds.pdf")).toBeNull();
  const steps = ["file written through", "moved", "folder written through"];
  // The home's list of names has the store's own folder: once is enough.
  expect(disk.steps).toEqual([...steps, "home written through", "recorded"]);
  disk.steps = [];
  expect(await put("beds.pdf")).toBeNull();
  expect(disk.steps).toEqual([...steps, "recorded"]);
});

it.each<Through>(["file", "folder", "home"])(
  "#8659: a disk that fails to write the %s through refuses the file, and it can be sent again",
  async (what) => {
    const { put, left, stored } = await uploads();
    disk.fails = what;
    expect(await put("beds.pdf")).toBe(
      "beds.pdf couldn't be saved. The computer that keeps this chat is full. " +
        "Make some room there, then send it again.",
    );
    disk.code = "EIO";
    await expect(put("beds.pdf")).rejects.toThrow(new NothingKept(FAULT_LINE));
    expect([left(), stored(), recorded()]).toEqual([[], [], 0]);
    disk.fails = null;
    expect(await put("beds.pdf")).toBeNull();
    expect([stored().length, recorded()]).toEqual([1, 1]);
  },
);

it("#8659: a failed file takes no bytes with it that another file has", async () => {
  const { put, stored } = await uploads();
  expect(await put("beds.pdf")).toBeNull();
  Object.assign(disk, { fails: "folder", code: "EIO" });
  await expect(put("same-beds.pdf")).rejects.toThrow(FAULT_LINE);
  expect(stored()).toHaveLength(1);
});

it.each(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])(
  "#8659: a file still goes up on a disk that says %s of writing a folder through",
  async (code) => {
    const { put } = await uploads();
    Object.assign(disk, { fails: "folder", code });
    expect(await put("beds.pdf")).toBeNull();
    expect(disk.begun).toContain("folder");
    expect(recorded()).toBe(1);
  },
);

it.each<Through>(["file", "folder", "home"])(
  "#8659: while a slow disk writes the %s through, another file goes up and the first still counts",
  async (what) => {
    const { put, come, call, clock, stored, sweep, unsentBytes } = await uploads();
    const slow = await come("film.mov");
    const go = slowDisk(what);
    const first = call("file.put.end", slow);
    await reached(what);
    disk.waits = null;
    // Its place among the uploads of its connection is still taken.
    const more = [await come("a.txt", "cots"), await come("b.txt"), await come("c.txt")];
    expect(await put("d.txt")).toMatch(/^At most 4 files go up at once/);
    expect(await call("file.put.end", more[0]!)).toMatchObject({ value: { name: "a.txt" } });
    expect(recorded()).toBe(1);
    // What was moved in already is no one's yet, and stays.
    expect(stored()).toHaveLength(what === "file" ? 1 : 2);
    expect(await call("file.put.end", more[1]!)).toMatchObject({ value: { name: "b.txt" } });
    // A late piece is refused, and longer than either of an upload's times ends nothing.
    expect(await call("file.put.piece", { ...slow, offset: 4, bytes: "YmVkcw==" })).toEqual(
      NOT_OPEN,
    );
    clock.advance((UPLOAD_LEAST_MINUTES + 1) * 60_000);
    go();
    const answer = await first;
    expect(answer).toMatchObject({ value: { name: "film.mov" } });
    // One stored copy for the two of the same bytes, for as long as one of them is there.
    expect([recorded(), stored().length]).toEqual([3, 2]);
    await call("file.drop", { fileId: (answer as { value: { fileId: string } }).value.fileId });
    // Looked at before the next file of the same bytes could bring them back.
    sweep();
    expect([unsentBytes(), stored().length]).toEqual([8, 2]);
    expect(await put("rota.txt")).toBeNull();
    expect([unsentBytes(), stored().length]).toEqual([12, 2]);
  },
);

it("#8659: a copy that a power cut left empty is replaced when the same file goes up again", async () => {
  const { put, stored, home } = await uploads();
  expect(await put("beds.pdf")).toBeNull();
  const copy = join(home, "files", stored()[0]!);
  writeFileSync(copy, "");
  expect(await put("beds.pdf")).toBeNull();
  expect(readFileSync(copy, "utf8")).toBe("beds");
});

it("#8659: an end said again from another connection meanwhile gets the same file, so it can go", async () => {
  const { come, call, connection, unsentBytes } = await uploads();
  const up = await come("beds.pdf");
  const go = slowDisk("file");
  const first = call("file.put.end", up);
  await reached("file");
  const other = new AbortController().signal;
  const again = call("file.put.end", up, other);
  // Nothing else of the upload is another connection's.
  expect(await call("file.put.piece", { ...up, offset: 4, bytes: "YmVkcw==" }, other)).toEqual(
    NOT_OPEN,
  );
  go();
  const answer = await first;
  expect(await again).toEqual(answer);
  connection.abort();
  expect([recorded(), unsentBytes()]).toEqual([1, 4]);
  const { fileId } = (answer as { value: { fileId: string } }).value;
  await call("file.drop", { fileId }, other);
  expect(unsentBytes()).toBe(0);
  expect(await call("file.put.end", up, other)).toEqual(NOT_OPEN);
});

it("#8659: an end not said yet is only the connection's that began the upload", async () => {
  const { come, call } = await uploads();
  const up = await come("beds.pdf");
  expect(await call("file.put.end", up, new AbortController().signal)).toEqual(NOT_OPEN);
  expect(await call("file.put.end", up)).toMatchObject({ value: { name: "beds.pdf" } });
});

it.each(
  (["file", "folder", "home"] as const).flatMap((what) =>
    ["its connection closes", "its task is deleted", "the engine closes"].flatMap((why) =>
      [null, what].map((fails) => ({ what, why, fails })),
    ),
  ),
)(
  "#8659: nothing of a file stays when $why while its $what is written through (failing: $fails)",
  async ({ what, why, fails }) => {
    const { come, call, connection, close, deleteTask, left, stored, sweep, unsentBytes } =
      await uploads();
    const up = await come("beds.pdf");
    const go = slowDisk(what);
    const ends = [call("file.put.end", up)];
    await reached(what);
    ends.push(call("file.put.end", up, new AbortController().signal));
    if (why === "its connection closes") connection.abort();
    else if (why === "its task is deleted") deleteTask();
    else close();
    disk.fails = fails;
    go();
    expect(await Promise.all(ends)).toEqual([NOT_OPEN, NOT_OPEN]);
    // As the next start does.
    if (why === "the engine closes") sweep();
    expect([left(), stored(), recorded(), unsentBytes()]).toEqual([[], [], 0, 0]);
  },
);

it.each<Through>(["file", "folder", "home"])(
  "#8659: once the engine has closed, an upload whose %s is still written through changes nothing in the home",
  async (what) => {
    const { come, call, close, home } = await uploads();
    const up = await come("beds.pdf");
    const go = slowDisk(what);
    const end = call("file.put.end", up);
    await reached(what);
    close();
    // The next engine in this home is storing a file of its own.
    if (what !== "file") writeFileSync(join(home, "files", ".next.tmp"), "");
    const before = readdirSync(home, { recursive: true }).toSorted();
    go();
    expect(await end).toEqual(NOT_OPEN);
    expect(readdirSync(home, { recursive: true }).toSorted()).toEqual(before);
  },
);

it("#8659: an upload that can't be removed hides no answer, and its closing connection throws nothing", async () => {
  const { put, come, connection, left } = await uploads();
  disk.stuck = true;
  Object.assign(disk, { fails: "file", code: "EIO" });
  await expect(put("beds.pdf")).rejects.toThrow(FAULT_LINE);
  disk.code = "ENOSPC";
  expect(await put("beds.pdf")).toMatch(/^beds\.pdf couldn't be saved\./);
  await come("film.mov");
  const thrown = vi.fn();
  process.once("uncaughtException", thrown);
  onTestFinished(() => void process.off("uncaughtException", thrown));
  connection.abort();
  await new Promise((resolve) => setImmediate(resolve));
  expect(thrown).not.toHaveBeenCalled();
  expect(left()).toHaveLength(3);
});

it("#8659: a sweep that fails hides neither a file that went up nor why one didn't", async () => {
  const { put, sweeps } = await uploads();
  sweeps.fail = true;
  expect(await put("beds.pdf")).toBeNull();
  Object.assign(disk, { fails: "folder", code: "EIO" });
  await expect(put("beds.pdf")).rejects.toThrow(FAULT_LINE);
});

const FULL = [
  { what: "chat", said: NO_ROOM },
  { what: "waiting", said: TOO_MUCH_WAITING },
] as const;

it.each(FULL)(
  "#8761: a file goes again once its lost first try is given up, and another one still doesn't fit ($what)",
  async ({ what, said }) => {
    const { call, come, fill, left, taskId } = await uploads();
    fill(what, 7);
    const up = await come("beds.pdf");
    const back = new AbortController().signal;
    const begin = () => call("file.put.begin", { taskId, name: "beds.pdf", size: 4 }, back);
    // The first connection hasn't closed here: its upload counts until it is gone.
    expect(await begin()).toEqual({ refused: said });
    expect(await call("file.put.end", { ...up, lost: true }, back)).toEqual(NOT_OPEN);
    expect(left()).toEqual([]);
    expect(await begin()).toMatchObject({ value: {} });
    // What the first connection still carried changes nothing.
    expect(await call("file.put.end", up)).toEqual(NOT_OPEN);
    expect(await begin()).toEqual({ refused: said });
  },
);

it.each(FULL)(
  "#8761: a lost first try that is being saved counts until its file is dropped ($what)",
  async ({ what, said }) => {
    const { call, come, fill, taskId } = await uploads();
    fill(what, 7);
    const up = await come("beds.pdf");
    const go = slowDisk("file");
    const first = call("file.put.end", up);
    await reached("file");
    const back = new AbortController().signal;
    const begin = () => call("file.put.begin", { taskId, name: "beds.pdf", size: 4 }, back);
    const lost = call("file.put.end", { ...up, lost: true }, back);
    expect(await begin()).toEqual({ refused: said });
    go();
    expect(await lost).toEqual(await first);
    expect(await begin()).toEqual({ refused: said });
    const { fileId } = ((await first) as { value: { fileId: string } }).value;
    await call("file.drop", { fileId }, back);
    expect(await begin()).toMatchObject({ value: {} });
  },
);

it("#8761: only the device that began an upload can say that it is lost", async () => {
  const { call, connection, left, taskId } = await uploads();
  const { signal } = connection;
  const from = (deviceId: string): Caller => ({ deviceId, host: "engine.test" });
  const phone = from("phone");
  const begun = await call("file.put.begin", { taskId, name: "beds.pdf", size: 4 }, signal, phone);
  const { uploadId } = (begun as { value: { uploadId: string } }).value;
  const lost = (caller?: Caller) =>
    call("file.put.end", { uploadId, lost: true }, new AbortController().signal, caller);
  for (const other of [from("tablet"), undefined]) {
    expect(await lost(other)).toEqual(NOT_OPEN);
    expect(left()).toEqual([uploadId]);
  }
  const piece = { uploadId, offset: 0, bytes: "YmU=" };
  expect(await call("file.put.piece", piece, signal, phone)).toEqual({ value: { received: 2 } });
  expect(await lost(phone)).toEqual(NOT_OPEN);
  expect(left()).toEqual([]);
});

it("#8761: an upload goes by the id its client gave it, unless that is no id or is taken", async () => {
  const { call, taskId, left } = await uploads();
  const given = randomUUID();
  const begin = async (uploadId: unknown) => {
    const begun = await call("file.put.begin", { taskId, name: "beds.pdf", size: 0, uploadId });
    return (begun as { value: { uploadId: string } }).value.uploadId;
  };
  expect(await begin(given)).toBe(given);
  const others = [await begin(given), await begin("../record"), await begin(given.toUpperCase())];
  expect(left().toSorted()).toEqual([given, ...others].toSorted());
  expect(new Set([given, given.toUpperCase(), ...others]).size).toBe(5);
  // One that ended is taken too, while its file waits to be sent.
  expect(await call("file.put.end", { uploadId: given })).toMatchObject({ value: {} });
  expect(await begin(given)).not.toBe(given);
});
