// What a person is told when a file of theirs can't go up (#7027): which file, why, and what to do.
// A full disk is a stand-in for the system's own write; every name is invented.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createUploads } from "../src/tools/uploads.ts";
import { MAX_FILE_NAME_BYTES } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/** The write that fails now, and the system's code for it. */
const disk = vi.hoisted(() => ({ fails: null as string | null, code: "ENOSPC" }));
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
    renameSync: failing("end", real.renameSync),
  };
});
afterEach(() => void Object.assign(disk, { fails: null, code: "ENOSPC" }));

async function uploads() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const home = tempDir("engine-home-");
  const files = createFileStore(home);
  const sweep = () => sweepUnused(record, files);
  const made = createUploads({ record, files, sweep, home, clock: manualClock() });
  onTestFinished(() => made.close());
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  commit("bot.settle", { botId: "ada", work: "create", ok: true });
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const owner = new AbortController().signal;
  const call = (kind: string, payload: Record<string, unknown>) =>
    made.callers[kind]!(payload, owner);
  /** The first refusal on the way of a file of four bytes, or null where it went up. */
  const put = async (name: string): Promise<string | null> => {
    const begun = await call("file.put.begin", { taskId, name, size: 4 });
    if ("refused" in begun) return begun.refused;
    const { uploadId } = begun.value as { uploadId: string };
    const bytes = Buffer.from("beds").toString("base64");
    const piece = await call("file.put.piece", { uploadId, offset: 0, bytes });
    if ("refused" in piece) return piece.refused;
    const end = await call("file.put.end", { uploadId });
    return "refused" in end ? end.refused : null;
  };
  return { put, left: () => readdirSync(join(home, "uploads")) };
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
