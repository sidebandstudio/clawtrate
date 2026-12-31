// What a person is told when a file of theirs can't go up (#7027): which file, why, and what to do.
// And that a file is on the disk before the record names it (#8659).
// A full disk is a stand-in for the system's own write; every name is invented.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import { existsSync, readdirSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createUploads, UPLOAD_IDLE_SECONDS } from "../src/tools/uploads.ts";
import { MAX_FILE_NAME_BYTES } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/** The write that fails now, and the system's code for it. */
const disk = vi.hoisted(() => ({
  fails: null as string | null,
  code: "ENOSPC",
  /** What was done to an uploaded file, in order. */
  steps: [] as string[],
  /** The files store's folder, by the number it was opened under. */
  folder: undefined as number | undefined,
  /** What a file's writing through waits for. */
  slow: undefined as Promise<void> | undefined,
  /** Whether a file's writing through waits now. */
  waits: false,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  const failing =
    <A extends unknown[], R>(name: string, call: (...args: A) => R) =>
    (...args: A): R => {
      if (disk.fails === name && String(args[0]).includes("uploads"))
        throw Object.assign(new Error(`${disk.code}: /private/home`), { code: disk.code });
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
    openSync: (...args: Parameters<typeof real.openSync>) => {
      const fd = real.openSync(...args);
      disk.folder = basename(String(args[0])) === "files" ? fd : undefined;
      return fd;
    },
    fsyncSync: (fd: number) => {
      real.fsyncSync(fd);
      if (fd !== disk.folder) return;
      if (disk.fails === "folder") throw Object.assign(new Error("EINVAL"), { code: "EINVAL" });
      disk.steps.push("folder written through");
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof FsPromises>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const { slow } = disk;
      const file = await real.open(...args);
      if (!String(args[0]).includes("uploads")) return file;
      const sync = file.sync.bind(file);
      file.sync = async () => {
        disk.waits = slow !== undefined;
        await slow;
        if (disk.fails === "flush")
          throw Object.assign(new Error(`${disk.code}: /private/home`), { code: disk.code });
        await sync();
        disk.steps.push("file written through");
      };
      return file;
    },
  };
});
afterEach(
  () =>
    void Object.assign(disk, {
      ...{ fails: null, code: "ENOSPC", steps: [], folder: undefined },
      ...{ slow: undefined, waits: false },
    }),
);

async function uploads() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const home = tempDir("engine-home-");
  const files = createFileStore(home);
  const sweep = () => sweepUnused(record, files);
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
  const owner = connection.signal;
  const call = (kind: string, payload: Record<string, unknown>) =>
    made.callers[kind]!(payload, owner);
  /** A file of four bytes, all of it come: its upload's id, or the first refusal on the way. */
  const come = async (name: string): Promise<{ uploadId: string } | { refused: string }> => {
    const begun = await call("file.put.begin", { taskId, name, size: 4 });
    if ("refused" in begun) return begun;
    const { uploadId } = begun.value as { uploadId: string };
    const bytes = Buffer.from("beds").toString("base64");
    const piece = await call("file.put.piece", { uploadId, offset: 0, bytes });
    return "refused" in piece ? piece : { uploadId };
  };
  /** The first refusal on the way of a file of four bytes, or null where it went up. */
  const put = async (name: string): Promise<string | null> => {
    const up = await come(name);
    if ("refused" in up) return up.refused;
    const end = await call("file.put.end", up);
    return "refused" in end ? end.refused : null;
  };
  const stored = () => (existsSync(join(home, "files")) ? readdirSync(join(home, "files")) : []);
  return {
    ...{ put, come, call, clock, connection, stored },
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
    await expect(put("beds.pdf")).rejects.toThrow("EIO");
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

it("#8659: a file is written through to the disk before the record names it", async () => {
  const { put } = await uploads();
  expect(await put("beds.pdf")).toBeNull();
  expect(disk.steps).toEqual([
    "file written through",
    "moved",
    // Windows opens no folder to write it through.
    ...(process.platform === "win32" ? [] : ["folder written through"]),
    "recorded",
  ]);
});

it("#8659: a file that can't be written through is refused, and nothing of it stays", async () => {
  const { put, left, stored } = await uploads();
  disk.fails = "flush";
  expect(await put("beds.pdf")).toBe(
    "beds.pdf couldn't be saved. The computer that keeps this chat is full. " +
      "Make some room there, then send it again.",
  );
  disk.code = "EIO";
  await expect(put("beds.pdf")).rejects.toThrow("EIO");
  expect([left(), stored(), disk.steps]).toEqual([[], [], []]);
  disk.fails = null;
  expect(await put("beds.pdf")).toBeNull();
});

it("#8659: a file still goes up where the system can't write its folder through", async () => {
  const { put } = await uploads();
  disk.fails = "folder";
  expect(await put("beds.pdf")).toBeNull();
  expect(disk.steps.at(-1)).toBe("recorded");
});

/** Writing through waits until the function this returns is called. */
function slowDisk(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  disk.slow = promise;
  return resolve;
}

it("#8659: on a slow disk other files still go up, and an end said again gets the same file", async () => {
  const { put, come, call, clock } = await uploads();
  const slow = await come("film.mov");
  const go = slowDisk();
  const ends = [call("file.put.end", slow), call("file.put.end", slow)];
  disk.slow = undefined;
  expect(await put("beds.pdf")).toBeNull();
  // Longer than an upload may go without a piece: all of this one's have come.
  clock.advance((UPLOAD_IDLE_SECONDS + 1) * 1000);
  go();
  const [first, again] = await Promise.all(ends);
  expect(first).toMatchObject({ value: { name: "film.mov" } });
  expect(again).toEqual(first);
  expect(disk.steps.filter((step) => step === "recorded")).toHaveLength(2);
});

it.each([null, "flush"])(
  "#8659: a connection that closes while its file is written through leaves nothing (failing: %s)",
  async (fails) => {
    const { come, call, connection, left, stored } = await uploads();
    const up = await come("beds.pdf");
    const go = slowDisk();
    const end = call("file.put.end", up);
    await vi.waitFor(() => expect(disk.waits).toBe(true));
    connection.abort();
    disk.fails = fails;
    go();
    expect(await end).toEqual({ refused: "That upload is not open." });
    expect([left(), stored()]).toEqual([[], []]);
    expect(disk.steps).not.toContain("recorded");
  },
);
