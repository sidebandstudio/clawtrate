// The files added to a message in the app's window (`WindowFiles`) are on this device's disk until
// the engine has them: there again after the app ended, each under its own id, and gone from the
// folder once nothing needs them. Each start of the app is a store of its own on the same folder.
import type { BridgeCommand } from "@clawtrate/core";
import { createEngineSession, ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type * as Sync from "node:fs";
import type * as Files from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { answerWaitingFiles, KEPT_FILE_MS, WindowFiles } from "../src/host/waiting-files.ts";

/**
 * `read`: the bytes of the files read whole. `making`: what the folder waits for to be made.
 * `writing`: what a file's bytes wait for to be written.
 * With no room left on the disk (`full`), a file is begun there and its bytes aren't taken. `held`:
 * what another program holds, by the end of its path: it can't be opened (`open`), read whole
 * (`read`), listed (`list`), renamed (`rename`) or asked about (`stat`), with this error.
 */
const disk = vi.hoisted(() => ({
  read: 0,
  making: null as Promise<void> | null,
  writing: null as Promise<void> | null,
  full: false,
  held: null as { path: string; from: readonly string[]; code: string } | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof Sync>();
  const unless =
    <A extends unknown[], R>(how: string, ask: (...given: A) => R) =>
    (...given: A): R => {
      const { held } = disk;
      if (held?.from.includes(how) && String(given[0]).endsWith(held.path))
        throw Object.assign(new Error(held.code), { code: held.code });
      return ask(...given);
    };
  return {
    ...real,
    openSync: unless("open", real.openSync),
    renameSync: unless("rename", real.renameSync),
    readFileSync: unless("read", (...given: unknown[]) => {
      const read = (real.readFileSync as (...given: unknown[]) => string | Buffer)(...given);
      disk.read += read.length;
      return read;
    }),
    readdirSync: unless("list", real.readdirSync as (...given: unknown[]) => unknown),
    statSync: unless("stat", real.statSync as (...given: unknown[]) => unknown),
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof Files>();
  const open: typeof real.open = async (...asked) => {
    const file = await real.open(...asked);
    if (!disk.full && !disk.writing) return file;
    const write = file.writeFile.bind(file);
    file.writeFile = async (data, ...more) => {
      if (typeof data === "string") return write(data, ...more);
      if (!disk.full) return (await disk.writing, write(data, ...more));
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    };
    return file;
  };
  const mkdir = async (...asked: Parameters<typeof real.mkdir>) => {
    if (disk.making) await disk.making;
    return real.mkdir(...asked);
  };
  return { ...real, mkdir, open };
});
afterEach(() => {
  disk.read = 0;
  disk.making = null;
  disk.writing = null;
  disk.full = false;
  disk.held = null;
  vi.restoreAllMocks();
});

const HOME = "this-mac";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
/** Any bytes a file may have, line ends and zeros among them. */
const NOTES = Buffer.from([10, 0, 123, 10, 255, 13, 10, 0, 34, 125, 10]);

const folder = () => join(tempDir("kept-files-"), "waiting-files");
const { store } = WindowFiles.prototype;
/**
 * The app as it starts: it knows only what is in the folder. What it still writes as the test ends
 * is waited for before the folder is removed: a later write would make the folder again (#6937).
 */
function start(dir: string): WindowFiles {
  const files = new WindowFiles();
  files.keepIn(dir);
  onTestFinished(async () => void (await store.call(files, [])));
  return files;
}
const add = (files: WindowFiles, name: string, bytes: Buffer = NOTES, type = "text/plain") =>
  files.add(
    { fileName: name, mimeType: type },
    bytes.byteLength,
    () => bytes.toString("base64"),
    HOME,
    1,
  ).id;
/** One added and on the disk. */
async function kept(files: WindowFiles, name: string, bytes?: Buffer, type?: string) {
  const id = add(files, name, bytes, type);
  expect(await files.store([id])).toEqual({ there: [id], full: [] });
  return id;
}
const inFolder = (dir: string) => (existsSync(dir) ? readdirSync(dir).toSorted() : []);
/** Makes a file one from so long ago. */
const age = (dir: string, name: string, ms: number) =>
  utimesSync(join(dir, name), new Date(), new Date(Date.now() - ms));
/** The bytes of a file as a message would take them. */
function bytesOf(files: WindowFiles, id: string) {
  files.bring([id], 1);
  return Buffer.from(files.get([id])[0]!.content, "base64");
}

it("#6134: files added to a message are there after a restart, as they were", async () => {
  const dir = folder();
  const before = start(dir);
  const picture = await kept(before, "image.png", PNG, "image/png");
  const notes = await kept(before, "notes.txt");

  const after = start(dir);
  expect(after.missing([picture, notes])).toEqual([]);
  expect(after.renew([picture, notes])).toEqual([]);
  expect([bytesOf(after, picture), bytesOf(after, notes)]).toEqual([PNG, NOTES]);
  expect(after.get([picture])[0]).toMatchObject({
    ...{ type: "image", fileName: "image.png", mimeType: "image/png" },
  });
  // Still the computer's they were added for, and no other's.
  expect(after.belongTo([picture, notes], HOME)).toBe(true);
  expect(after.belongTo([notes], "another")).toBe(false);
});

it("#6134: a file's name stands in no name on the disk, and only its person can read it", async () => {
  const dir = folder();
  const files = start(dir);
  const id = await kept(files, "for Dr. Rowan.txt");
  expect(inFolder(dir)).toEqual([id]);
  if (process.platform === "win32") return;
  expect(statSync(join(dir, id)).mode & 0o777).toBe(0o600);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
});

it("#6134: two files with one name are each their own", async () => {
  const dir = folder();
  const before = start(dir);
  const first = await kept(before, "plan.txt", Buffer.from("Water the beds"));
  const second = await kept(before, "plan.txt", Buffer.from("Mist the ferns"));
  const after = start(dir);
  expect(bytesOf(after, second).toString()).toBe("Mist the ferns");
  after.release([second]);
  expect(bytesOf(after, first).toString()).toBe("Water the beds");
  expect(inFolder(dir)).toEqual([first]);
});

it("#6134: a file that came back is sent as it was added, and leaves nothing on the disk", async () => {
  const dir = folder();
  const before = start(dir);
  const attachmentIds = [
    await kept(before, "image.png", PNG, "image/png"),
    await kept(before, "notes.txt"),
  ];
  const files = start(dir);
  const { address } = await engine([[{ type: "say", pieces: ["Got it."] }]]);
  const me = await peer(address);
  const botId = await bot(me);
  const session = createEngineSession(me.client, { attachments: files });
  onTestFinished(() => session.dispose());
  const { key } = await session.apply({ type: "newTask", botId, label: null });
  await session.apply({ type: "openSession", key });
  // As the app's main process does before a command that names them.
  files.bring(attachmentIds, 1);
  const send = { type: "sendMessage", key, text: "Both", mode: "auto", attachmentIds } as const;
  const { messageId } = await session.apply(send);
  await until(me.client, ({ transcripts }) =>
    transcripts[key]?.items.find((item) => item.attachments),
  );
  const sent = me.client.record(key)!.messages.find((each) => each.id === messageId)!.files;
  const bytes = await Promise.all(
    sent.map(async ({ id }) => {
      const read = await me.client.read("task.file", { taskId: key, fileId: id, offset: 0 });
      return Buffer.from((read as { bytes: string }).bytes, "base64");
    }),
  );
  expect(bytes).toEqual([PNG, NOTES]);
  expect(inFolder(dir)).toEqual([]);
  expect(files.missing(attachmentIds)).toEqual(attachmentIds);
});

it("#6134: a file taken off or let go with its message is gone from the disk", async () => {
  const dir = folder();
  const before = start(dir);
  const [now, later] = [await kept(before, "plan.txt"), await kept(before, "beds.txt")];
  before.release([now]);
  expect(inFolder(dir)).toEqual([later]);
  // Also after a restart, with its bytes not read again.
  start(dir).release([later]);
  expect(inFolder(dir)).toEqual([]);
});

it.each([0, 1, 2, 3, 5, 8])(
  "#6134: a file let go while it is being written leaves nothing (%i steps in)",
  async (steps) => {
    const dir = folder();
    const files = start(dir);
    const id = add(files, "plan.txt", Buffer.alloc(300_000, 7));
    const stored = files.store([id]);
    for (let step = 0; step < steps; step += 1) await new Promise(setImmediate);
    files.release([id]);
    await stored;
    expect(inFolder(dir)).toEqual([]);
    expect(start(dir).missing([id])).toEqual([id]);
  },
);

it("#6134: with its page gone, a file on the disk is still there for the next one", async () => {
  const files = start(folder());
  const [stored, only] = [await kept(files, "plan.txt"), add(files, "beds.txt")];
  files.releasePage(1);
  expect(files.missing([stored, only])).toEqual([only]);
  expect(bytesOf(files, stored)).toEqual(NOTES);
});

it.each([
  ["cut short", (path: string) => truncateSync(path, statSync(path).size - 1)],
  ["cut within what it says it is", (path: string) => truncateSync(path, 20)],
  ["empty", (path: string) => truncateSync(path, 0)],
  ["no file of the app's", (path: string) => writeFileSync(path, "{}\nbeds")],
  [
    "with other bytes",
    (path: string) => {
      const bytes = readFileSync(path);
      bytes[bytes.length - 1]! ^= 1;
      writeFileSync(path, bytes);
    },
  ],
])("#6134: a file found %s after a crash is lost, and no other", async (_, damage) => {
  const dir = folder();
  const before = start(dir);
  const [bad, good] = [await kept(before, "plan.txt"), await kept(before, "beds.txt")];
  damage(join(dir, bad));
  const after = start(dir);
  after.bring([bad, good], 1);
  expect(after.missing([bad, good])).toEqual([bad]);
  expect(bytesOf(after, good)).toEqual(NOTES);
});

it.each([
  ["opened", ["open"], "EBUSY"],
  ["opened or asked about", ["open", "stat"], "EPERM"],
])(
  "#6134: a file that can't be %s as the app starts is there all the same, and whole once it can",
  async (_, from, code) => {
    const dir = folder();
    const id = await kept(start(dir), "plan.txt");
    disk.held = { path: id, from, code };
    const after = start(dir);
    expect(after.missing([id])).toEqual([]);
    expect(after.renew([id])).toEqual([]);
    after.sweepDisk([id]);
    disk.held = null;
    expect(inFolder(dir)).toEqual([id]);
    expect(bytesOf(after, id)).toEqual(NOTES);
  },
);

it("#6134: a file that can't be opened as the app starts and turns out damaged is gone once it can", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  truncateSync(join(dir, id), 20);
  disk.held = { path: id, from: ["open"], code: "EBUSY" };
  const after = start(dir);
  expect(after.missing([id])).toEqual([]);
  disk.held = null;
  after.bring([id], 1);
  expect(after.missing([id])).toEqual([id]);
  start(dir).sweepDisk([id]);
  expect(inFolder(dir)).toEqual([]);
});

it("#6134: with the folder not to be read as the app starts, its files are there once it can", async () => {
  const dir = folder();
  const [named, orphan] = [await kept(start(dir), "plan.txt"), await kept(start(dir), "beds.txt")];
  disk.held = { path: "waiting-files", from: ["list"], code: "EMFILE" };
  const after = start(dir);
  after.sweepDisk([named]);
  const gone = "11111111-2222-4333-8444-555555555555";
  expect(after.missing([named, gone])).toEqual([gone]);
  disk.held = null;
  age(dir, orphan, 14 * 24 * 60 * 60_000);
  expect(after.missing([named])).toEqual([]);
  // What couldn't be read once says nothing sure of the rest until the next start.
  after.sweepDisk([named]);
  expect(inFolder(dir)).toEqual([named, orphan].toSorted());
  expect(bytesOf(after, named)).toEqual(NOTES);
  start(dir).sweepDisk([named]);
  expect(inFolder(dir)).toEqual([named, orphan].toSorted());
});

it.each([
  ["open", "as it is sent", "plan.txt can't be read right now. Try again in a moment."],
  ["read", "as it is sent", "plan.txt can't be read right now. Try again in a moment."],
  ["open", "since the start", "A file can't be read right now. Try again in a moment."],
])(
  "#6134: a message whose file can't be read (%s, %s) doesn't go, says which, and goes with it at the next Send",
  async (how, since, words) => {
    const dir = folder();
    const id = await kept(start(dir), "plan.txt");
    if (since === "since the start") disk.held = { path: id, from: [how], code: "EBUSY" };
    const files = start(dir);
    const { address } = await engine([[{ type: "say", pieces: ["Got it."] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    const session = createEngineSession(me.client, { attachments: files });
    onTestFinished(() => session.dispose());
    const { key } = await session.apply({ type: "newTask", botId, label: null });
    await session.apply({ type: "openSession", key });
    const send = () => {
      files.bring([id], 1);
      return session.apply({
        ...{ type: "sendMessage", key, text: "Read it", mode: "auto" },
        attachmentIds: [id],
      });
    };
    disk.held = { path: id, from: [how], code: "EBUSY" };
    const refused = await send().catch((error: unknown) => error as Error & { files?: unknown });
    expect(refused).toMatchObject({ message: words });
    // Nothing says that its file is lost.
    expect(refused).not.toHaveProperty("files");
    expect(files.renew([id])).toEqual([]);
    disk.held = null;
    expect(inFolder(dir)).toEqual([id]);
    const { messageId } = await send();
    await until(me.client, ({ transcripts }) =>
      transcripts[key]?.items.find((item) => item.attachments),
    );
    const sent = me.client.record(key)!.messages.filter(({ role }) => role === "person");
    expect(sent.map((each) => [each.id, each.files.length])).toEqual([[messageId, 1]]);
    expect(inFolder(dir)).toEqual([]);
  },
);

it("#6448: a draft still has a complete file after a restart during the last disk write", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  // The bytes reached the disk but the process ended before the rename.
  renameSync(join(dir, id), join(dir, id + ".part"));
  const after = start(dir);
  after.sweepDisk([id]);
  expect(after.renew([id])).toEqual([]);
  expect(bytesOf(after, id)).toEqual(NOTES);
  expect(after.belongTo([id], HOME)).toBe(true);
  expect(after.belongTo([id], "another")).toBe(false);
  const again = start(dir);
  expect(bytesOf(again, id)).toEqual(NOTES);
  again.release([id]);
  expect(inFolder(dir)).toEqual([]);
});

it("#6448: a completed write wins over a second copy, and a whole file that nothing names stays", async () => {
  const dir = folder();
  const id = await kept(start(dir), "first.txt");
  const gone = await kept(start(dir), "second.txt");
  renameSync(join(dir, gone), join(dir, gone + ".part"));
  const duplicate = readFileSync(join(dir, id));
  duplicate[duplicate.length - 1]! ^= 1;
  writeFileSync(join(dir, id + ".part"), duplicate);
  const after = start(dir);
  after.sweepDisk([id]);
  expect(inFolder(dir)).toEqual([id, gone + ".part"].toSorted());
  expect(bytesOf(after, id)).toEqual(NOTES);
  // Named again, it is there as it was.
  expect(bytesOf(after, gone)).toEqual(NOTES);
});

it("#6448: a whole copy under its first name is used where the other is damaged", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  const bytes = readFileSync(join(dir, id));
  writeFileSync(join(dir, id + ".part"), bytes);
  bytes[bytes.length - 1]! ^= 1;
  writeFileSync(join(dir, id), bytes);
  for (const files of [start(dir), start(dir)]) {
    files.sweepDisk([id]);
    age(dir, id + ".part", 14 * 24 * 60 * 60_000);
    expect(bytesOf(files, id)).toEqual(NOTES);
  }
});

it.each(["truncated", "changed", "wrong id"])(
  "#6448: a %s temporary file cannot return as a draft attachment",
  async (damage) => {
    const dir = folder();
    const id = await kept(start(dir), "plan.txt");
    const part = join(dir, id + ".part");
    renameSync(join(dir, id), part);
    const bytes = readFileSync(part);
    if (damage === "truncated") truncateSync(part, bytes.length - 1);
    if (damage === "changed") {
      bytes[bytes.length - 1]! ^= 1;
      writeFileSync(part, bytes);
    }
    if (damage === "wrong id")
      renameSync(part, join(dir, "11111111-2222-4333-8444-555555555555.part"));
    const after = start(dir);
    expect(after.missing([id])).toEqual([id]);
    after.sweepDisk([]);
    expect(inFolder(dir)).toHaveLength(1);
    expect(start(dir).missing([id])).toEqual([id]);
  },
);

it("#6448: a blocked rename keeps the right copy with each draft until it is sent or discarded", async () => {
  const dir = folder();
  const id = await kept(start(dir), "notes.txt");
  const other = await kept(start(dir), "report.txt");
  renameSync(join(dir, id), join(dir, id + ".part"));
  disk.held = { path: id + ".part", from: ["rename"], code: "EBUSY" };
  const after = start(dir);
  expect(inFolder(dir).sort()).toEqual([id + ".part", other].sort());
  after.sweepDisk([id, other]);
  expect(bytesOf(after, id)).toEqual(NOTES);
  after.release([id]);
  expect(inFolder(dir)).toEqual([other]);
  disk.held = null;
  expect(bytesOf(start(dir), other)).toEqual(NOTES);
});

it("#6448: a temporary read error at restart lets the draft try its complete copy later", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  const part = id + ".part";
  renameSync(join(dir, id), join(dir, part));
  disk.held = { path: part, from: ["open", "read"], code: "EBUSY" };
  const after = start(dir);
  after.sweepDisk([id]);
  expect(after.renew([id])).toEqual([]);
  disk.held = null;
  expect(bytesOf(after, id)).toEqual(NOTES);
  after.release([id]);
  expect(inFolder(dir)).toEqual([]);
});

it("#6448: an old complete temporary copy survives a blocked listing and a restart without its reference", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  renameSync(join(dir, id), join(dir, id + ".part"));
  age(dir, id + ".part", 8 * 24 * 60 * 60_000);
  disk.held = { path: "waiting-files", from: ["list"], code: "EMFILE" };
  const blocked = start(dir);
  blocked.sweepDisk([id]);
  expect(bytesOf(blocked, id)).toEqual(NOTES);
  disk.held = null;
  const next = start(dir);
  next.sweepDisk([]);
  expect(bytesOf(next, id)).toEqual(NOTES);
});

it("#6448: a complete copy still under its first name outlives a start that can't list the folder", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  // The app ended after the last byte and before the rename.
  renameSync(join(dir, id), join(dir, id + ".part"));
  disk.held = { path: "waiting-files", from: ["list"], code: "EMFILE" };
  const blocked = start(dir);
  // The page lets go of the names of files that this says are lost.
  const named = [id].filter((each) => !blocked.renew([id]).includes(each));
  blocked.sweepDisk(named);
  disk.held = null;
  const after = start(dir);
  after.sweepDisk(named);
  expect(named).toEqual([id]);
  expect(after.renew([id])).toEqual([]);
  expect(bytesOf(after, id)).toEqual(NOTES);
});

it("#6134: a named file interrupted before its last byte is discarded", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  const half = "11111111-2222-4333-8444-555555555555.part";
  writeFileSync(join(dir, half), "half of");
  const after = start(dir);
  after.sweepDisk([id, half.slice(0, -5)]);
  expect(inFolder(dir)).toEqual([id]);
  expect(after.missing([id])).toEqual([]);
});

it("#6134: with no room on the disk a file waits in this window alone, and no other goes for it", async () => {
  const dir = folder();
  const files = start(dir);
  const there = await kept(files, "plan.txt");
  disk.full = true;
  const id = add(files, "beds.txt");
  expect(await files.store([id])).toEqual({ there: [], full: [id] });
  expect(inFolder(dir)).toEqual([there]);
  expect(files.missing([there, id])).toEqual([]);
  expect(bytesOf(files, id)).toEqual(NOTES);
  // It is tried again.
  disk.full = false;
  expect(await files.store([id])).toEqual({ there: [id], full: [] });
  expect(inFolder(dir)).toEqual([there, id].toSorted());
});

it("#6134: a folder that can't be made loses no file and stops nothing", async () => {
  const home = tempDir("kept-files-");
  writeFileSync(join(home, "taken"), "");
  const files = start(join(home, "taken", "waiting-files"));
  const id = add(files, "plan.txt");
  // Not for want of room.
  expect(await files.store([id])).toEqual({ there: [], full: [] });
  files.sweepDisk([]);
  expect(bytesOf(files, id)).toEqual(NOTES);
});

it("#6134: the folder holds no more files than a window may have waiting", async () => {
  const dir = folder();
  const before = start(dir);
  const ids = Array.from({ length: 64 }, (_, at) => add(before, `${at}.txt`));
  expect(await before.store(ids)).toEqual({ there: ids, full: [] });
  const after = start(dir);
  const more = add(after, "more.txt");
  expect(await after.store([more])).toEqual({ there: [], full: [] });
  expect(after.missing([...ids, more])).toEqual([]);
  after.release([ids[0]!]);
  expect(await after.store([more])).toEqual({ there: [more], full: [] });
  expect(inFolder(dir)).toHaveLength(64);
});

it("#6134 #6448: a start leaves files without a reference even when their copies are old", async () => {
  const dir = folder();
  const before = start(dir);
  const [named, orphan] = [await kept(before, "plan.txt"), await kept(before, "beds.txt")];
  writeFileSync(join(dir, "notes.md"), "not the app's");
  const after = start(dir);
  const added = await kept(after, "ferns.txt");
  after.sweepDisk([named]);
  expect(inFolder(dir)).toEqual([named, orphan, added, "notes.md"].toSorted());
  for (const id of [named, orphan]) age(dir, id, 2 * KEPT_FILE_MS);
  const last = start(dir);
  last.sweepDisk([]);
  expect(last.missing([named, orphan, added])).toEqual([]);
  expect(inFolder(dir)).toEqual([named, orphan, added, "notes.md"].toSorted());
});

it("#6448: files without a reference stay even when they take up more than 1 GB", () => {
  const dir = folder();
  mkdirSync(dir, { recursive: true });
  const HOUR = 60 * 60_000;
  /** One of 400 MB, with nothing in it. */
  const big = (digit: number, ms: number) => {
    const id = "00000000-2222-4333-8444-555555555555".replace("0", `${digit}`);
    const info = { id, fileName: "big.bin", mimeType: "text/plain", sizeBytes: 400_000_000 };
    const head = `${JSON.stringify({ info, at: Date.now(), sha256: "" })}\n`;
    writeFileSync(join(dir, id), head);
    truncateSync(join(dir, id), head.length + info.sizeBytes);
    age(dir, id, ms);
    return id;
  };
  expect(3 * 400_000_000).toBeGreaterThan(1024 ** 3);
  const [first, second, third] = [big(1, 23 * HOUR), big(2, 22 * HOUR), big(3, HOUR)];
  start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual([first, second, third]);
  age(dir, second, 25 * HOUR);
  age(dir, third, 26 * HOUR);
  start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual([first, second, third]);
});

const DAY_MS = 24 * 60 * 60_000;
/** A copy as the app writes one, at `name`: of the file `id`, whose bytes were `bytes`. */
function copy(dir: string, name: string, id: string, bytes: Buffer, found = bytes) {
  mkdirSync(dir, { recursive: true });
  const info = { id, fileName: "plan.txt", mimeType: "text/plain", sizeBytes: bytes.length };
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const head = `${JSON.stringify({ info, at: Date.now(), sha256 })}\n`;
  writeFileSync(join(dir, name), Buffer.concat([Buffer.from(head), found]));
}

it("#6622: the only complete copy outlives a failed listing, a read by its id and restarts without its reference; a second copy of it doesn't", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  renameSync(join(dir, id), join(dir, id + ".part"));
  age(dir, id + ".part", 2 * KEPT_FILE_MS);
  disk.held = { path: "waiting-files", from: ["list"], code: "EMFILE" };
  const blocked = start(dir);
  expect(blocked.renew([id])).toEqual([]);
  expect(bytesOf(blocked, id)).toEqual(NOTES);
  blocked.sweepDisk([id]);
  disk.held = null;
  // Nothing names it from here on.
  for (let restart = 0; restart < 3; restart += 1) {
    start(dir).sweepDisk([]);
    expect(inFolder(dir)).toEqual([id]);
    writeFileSync(join(dir, id + ".part"), readFileSync(join(dir, id)));
    age(dir, id + ".part", 2 * KEPT_FILE_MS);
  }
  // With either of them not to be read, nothing says that one is enough.
  disk.held = { path: id, from: ["open"], code: "EBUSY" };
  start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual([id, id + ".part"]);
  disk.held = null;
  const last = start(dir);
  last.sweepDisk([]);
  expect(inFolder(dir)).toEqual([id]);
  expect(bytesOf(last, id)).toEqual(NOTES);
});

it("#6622: a write that was interrupted and that nothing names goes after a day, on a start that can read the folder", () => {
  const dir = folder();
  const [cut, fresh] = [randomUUID(), randomUUID()];
  for (const id of [cut, fresh]) copy(dir, id + ".part", id, NOTES, NOTES.subarray(1));
  age(dir, cut + ".part", 25 * 60 * 60_000);
  age(dir, fresh + ".part", 23 * 60 * 60_000);
  disk.held = { path: "waiting-files", from: ["list"], code: "EMFILE" };
  const blocked = start(dir);
  disk.held = null;
  blocked.sweepDisk([]);
  expect(inFolder(dir)).toHaveLength(2);
  start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual([fresh + ".part"]);
});

it("#6622: an interrupted write goes once 24 hours have passed since its last byte, not a moment before", () => {
  const dir = folder();
  const id = randomUUID();
  copy(dir, id + ".part", id, NOTES, NOTES.subarray(1));
  const last = Date.now() - 1_000;
  utimesSync(join(dir, id + ".part"), new Date(last), new Date(last));
  const now = vi.spyOn(Date, "now");
  // The app that wrote it ended just now, then up to the moment itself.
  for (const [passed, left] of [
    [0, 1],
    [DAY_MS - 1, 1],
    [DAY_MS, 0],
  ] as const) {
    now.mockReturnValue(last + passed);
    start(dir).sweepDisk([]);
    expect(inFolder(dir)).toHaveLength(left);
  }
});

it("#6622: a file being written as a start clears the folder is written to its end, however old it looks", async () => {
  const dir = folder();
  const files = start(dir);
  const id = add(files, "plan.txt");
  const writing = Promise.withResolvers<void>();
  disk.writing = writing.promise;
  const stored = files.store([id]);
  await vi.waitFor(() => expect(inFolder(dir)).toEqual([id + ".part"]));
  // Its page went meanwhile: no draft names it, and it isn't in memory for one.
  files.releasePage(1);
  expect(files.missing([id])).toEqual([id]);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * DAY_MS);
  files.sweepDisk([]);
  now.mockRestore();
  expect(inFolder(dir)).toEqual([id + ".part"]);
  writing.resolve();
  await stored;
  expect(inFolder(dir)).toEqual([id]);
  expect(bytesOf(start(dir), id)).toEqual(NOTES);
});

it("#6622: a second copy is one of the very same bytes: one of the same name, length and word for its bytes stays when they differ", () => {
  const dir = folder();
  const [same, differs] = [randomUUID(), randomUUID()];
  const [cut, blocked] = [randomUUID(), randomUUID()];
  const others = Buffer.from(NOTES).fill(7, 3, 4);
  expect(others).toHaveLength(NOTES.length);
  expect(others.equals(NOTES)).toBe(false);
  for (const id of [same, differs, cut, blocked]) copy(dir, id, id, NOTES);
  copy(dir, same + ".part", same, NOTES);
  copy(dir, differs + ".part", differs, NOTES, others);
  // Interrupted beside a finished one, and not a day ago.
  copy(dir, cut + ".part", cut, NOTES, NOTES.subarray(1));
  const before = inFolder(dir);
  // One can't be read whole: this start removes nothing, the genuine second copy neither.
  copy(dir, blocked + ".part", blocked, NOTES);
  disk.held = { path: blocked + ".part", from: ["read"], code: "EBUSY" };
  start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual([...before, blocked + ".part"].toSorted());
  disk.held = null;
  for (let restart = 0; restart < 3; restart += 1) start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual(
    [same, differs, differs + ".part", cut, cut + ".part", blocked].toSorted(),
  );
  for (const id of [same, differs, cut, blocked]) expect(bytesOf(start(dir), id)).toEqual(NOTES);
});

it("#6622: what may be the only copy of something stays: renamed, changed, unknown, or two that differ under one id", () => {
  const dir = folder();
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const [renamed, changed, unknown, two, damaged] = ids as [string, string, string, string, string];
  const other = Buffer.from("Mist the ferns");
  const flipped = Buffer.from(NOTES.map((byte, at) => (at === 0 ? byte ^ 1 : byte)));
  copy(dir, renamed + ".part", randomUUID(), NOTES);
  copy(dir, changed + ".part", changed, NOTES, flipped);
  writeFileSync(join(dir, unknown + ".part"), "half of");
  // As the system names a second one.
  copy(dir, `${renamed} 2.part`, renamed, NOTES, NOTES.subarray(1));
  copy(dir, two, two, NOTES);
  copy(dir, two + ".part", two, other);
  copy(dir, damaged, damaged, NOTES, flipped);
  copy(dir, damaged + ".part", damaged, NOTES);
  const all = inFolder(dir);
  expect(all).toHaveLength(8);
  for (const name of all) age(dir, name, 2 * KEPT_FILE_MS);
  for (let restart = 0; restart < 3; restart += 1) start(dir).sweepDisk([]);
  expect(inFolder(dir)).toEqual(all);
  expect(bytesOf(start(dir), damaged)).toEqual(NOTES);
});

it("#6622: however many copies nothing names, a start reads none of them whole, and clears at most one large file's worth", async () => {
  const dir = folder();
  const named = await kept(start(dir), "plan.txt");
  renameSync(join(dir, named), join(dir, named + ".part"));
  const size = ENGINE_ATTACHMENTS.ceiling.bytes * 0.6;
  const large = Buffer.alloc(size);
  for (let at = 0; at < 5; at += 1) {
    const id = randomUUID();
    copy(dir, id + ".part", id, large);
    if (at < 3) copyFileSync(join(dir, id + ".part"), join(dir, id));
  }
  for (let at = 0; at < 300; at += 1) {
    const id = randomUUID();
    copy(dir, id + ".part", id, NOTES);
  }
  disk.read = 0;
  const files = start(dir);
  expect(disk.read).toBe(0);
  expect(files.missing([named])).toEqual([]);
  expect(disk.read).toBeLessThan(1_000);
  // A second copy a start, until none is left.
  for (const left of [2, 1, 0, 0]) {
    disk.read = 0;
    start(dir).sweepDisk([named]);
    expect(disk.read).toBeLessThanOrEqual(2 * ENGINE_ATTACHMENTS.ceiling.bytes);
    expect(inFolder(dir)).toHaveLength(306 + left);
  }
  expect(bytesOf(files, named)).toEqual(NOTES);
});

it("#6448: files that nothing names don't keep a new one off the disk", async () => {
  const dir = folder();
  const before = start(dir);
  for (let at = 0; at < 64; at += 1) await kept(before, `${at}.txt`);
  const after = start(dir);
  after.sweepDisk([]);
  await kept(after, "more.txt");
  expect(inFolder(dir)).toHaveLength(65);
});

it.each([
  ["the folder", "waiting-files", "list"],
  ["a file", "", "open"],
])(
  "#6448: while %s can't be read as the app starts, that start removes nothing",
  async (_, path, how) => {
    const dir = folder();
    const [named, orphan] = [
      await kept(start(dir), "plan.txt"),
      await kept(start(dir), "beds.txt"),
    ];
    const half = "11111111-2222-4333-8444-555555555555.part";
    writeFileSync(join(dir, half), "half of");
    age(dir, orphan, 14 * 24 * 60 * 60_000);
    const all = [named, orphan, half].toSorted();
    const references = [named, half.slice(0, -5)];
    disk.held = { path: path || named, from: [how], code: "EBUSY" };
    const after = start(dir);
    after.sweepDisk(references);
    disk.held = null;
    after.sweepDisk(references);
    expect(inFolder(dir)).toEqual(all);
    start(dir).sweepDisk(references);
    expect(inFolder(dir)).toEqual([named, orphan].toSorted());
  },
);

it("#6134: a file is kept for 30 days", async () => {
  const dir = folder();
  const now = Date.now();
  const id = await kept(start(dir), "plan.txt");
  const at = vi.spyOn(Date, "now");
  at.mockReturnValue(now + KEPT_FILE_MS - 60_000);
  start(dir).sweepDisk([id]);
  expect(inFolder(dir)).toEqual([id]);
  at.mockReturnValue(now + KEPT_FILE_MS + 60_000);
  const last = start(dir);
  last.sweepDisk([id]);
  expect(inFolder(dir)).toEqual([]);
  expect(last.missing([id])).toEqual([id]);
});

it("#6134: the window's page is answered which of its files are on the disk", async () => {
  const dir = folder();
  const files = start(dir);
  const ask = (command: BridgeCommand) =>
    Promise.resolve(answerWaitingFiles(command, files, () => false)?.answer);
  const [first, second] = [add(files, "plan.txt"), add(files, "beds.txt")];
  const stored = await ask({ type: "storeAttachments", attachmentIds: [first, "gone"] });
  expect(stored).toEqual({ there: [first], full: [] });
  expect(inFolder(dir)).toEqual([first]);
  // Asked for again, it isn't written again.
  const { ino } = statSync(join(dir, first));
  expect(await ask({ type: "storeAttachments", attachmentIds: [first, second] })).toEqual({
    there: [first, second],
    full: [],
  });
  expect(statSync(join(dir, first)).ino).toBe(ino);
  const after = start(dir);
  for (const id of [first, second]) age(dir, id, 14 * 24 * 60 * 60_000);
  answerWaitingFiles({ type: "sweepAttachments", attachmentIds: [second] }, after, () => false);
  expect(inFolder(dir)).toEqual([first, second].toSorted());
});

describe("#6937: a test that ends while a file is still to be written", () => {
  let dir: string | undefined;
  let stored: Promise<unknown> | undefined;

  it("#6937: ends with the write held back until after its last step", async () => {
    dir = folder();
    const files = start(dir);
    const { promise, resolve } = Promise.withResolvers<void>();
    disk.making = promise;
    stored = files.store([add(files, "plan.txt")]);
    await new Promise(setImmediate);
    expect(inFolder(dir)).toEqual([]);
    onTestFinished(() => void setTimeout(resolve, 100));
  });

  it("#6937: has left no folder behind once that write is over", async () => {
    expect(await stored).toMatchObject({ full: [] });
    expect(existsSync(dirname(dir!))).toBe(false);
  });
});
