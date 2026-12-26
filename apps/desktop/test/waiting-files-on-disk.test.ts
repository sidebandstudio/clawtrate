// The files added to a message in the app's window (`WindowFiles`) are on this device's disk until
// the engine has them: there again after the app ended, each under its own id, and gone from the
// folder once nothing needs them. Each start of the app is a store of its own on the same folder.
import type { BridgeCommand } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import type * as Files from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { answerWaitingFiles, KEPT_FILE_MS, WindowFiles } from "../src/host/waiting-files.ts";

/** A disk with no room left: a file is begun there and its bytes aren't taken. */
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof Files>();
  const open: typeof real.open = async (...asked) => {
    const file = await real.open(...asked);
    if (!disk.full) return file;
    const write = file.writeFile.bind(file);
    file.writeFile = async (data, ...more) => {
      if (typeof data === "string") return write(data, ...more);
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    };
    return file;
  };
  return { ...real, open };
});
afterEach(() => {
  disk.full = false;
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
/** The app as it starts: it knows only what is in the folder. */
function start(dir: string): WindowFiles {
  const files = new WindowFiles();
  files.keepIn(dir);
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
  expect(await files.store([id])).toEqual([id]);
  return id;
}
const inFolder = (dir: string) => (existsSync(dir) ? readdirSync(dir).toSorted() : []);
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

it("#6134: a file the app was still writing as it ended is none, and goes", async () => {
  const dir = folder();
  const id = await kept(start(dir), "plan.txt");
  const half = "11111111-2222-4333-8444-555555555555.part";
  writeFileSync(join(dir, half), "half of");
  const after = start(dir);
  expect(inFolder(dir)).toEqual([id]);
  expect(after.missing([id])).toEqual([]);
});

it("#6134: with no room on the disk a file waits in this window alone, and no other goes for it", async () => {
  const dir = folder();
  const files = start(dir);
  const there = await kept(files, "plan.txt");
  disk.full = true;
  const id = add(files, "beds.txt");
  expect(await files.store([id])).toEqual([]);
  expect(inFolder(dir)).toEqual([there]);
  expect(files.missing([there, id])).toEqual([]);
  expect(bytesOf(files, id)).toEqual(NOTES);
  // It is tried again.
  disk.full = false;
  expect(await files.store([id])).toEqual([id]);
  expect(inFolder(dir)).toEqual([there, id].toSorted());
});

it("#6134: a folder that can't be made loses no file and stops nothing", async () => {
  const home = tempDir("kept-files-");
  writeFileSync(join(home, "taken"), "");
  const files = start(join(home, "taken", "waiting-files"));
  const id = add(files, "plan.txt");
  expect(await files.store([id])).toEqual([]);
  files.sweepDisk([]);
  expect(bytesOf(files, id)).toEqual(NOTES);
});

it("#6134: the folder holds no more files than a window may have waiting", async () => {
  const dir = folder();
  const before = start(dir);
  const ids = Array.from({ length: 64 }, (_, at) => add(before, `${at}.txt`));
  expect(await before.store(ids)).toEqual(ids);
  const after = start(dir);
  const more = add(after, "more.txt");
  expect(await after.store([more])).toEqual([]);
  expect(after.missing([...ids, more])).toEqual([]);
  after.release([ids[0]!]);
  expect(await after.store([more])).toEqual([more]);
  expect(inFolder(dir)).toHaveLength(64);
});

it("#6134: at a start, what no message names goes, but for a file added just now", async () => {
  const dir = folder();
  const before = start(dir);
  const [named, orphan] = [await kept(before, "plan.txt"), await kept(before, "beds.txt")];
  writeFileSync(join(dir, "notes.md"), "not the app's");
  const after = start(dir);
  const added = await kept(after, "ferns.txt");
  after.sweepDisk([named]);
  expect(after.missing([named, orphan, added])).toEqual([orphan]);
  expect(inFolder(dir)).toEqual([named, added, "notes.md"].toSorted());
});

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
  expect(stored).toEqual([first]);
  expect(inFolder(dir)).toEqual([first]);
  // Asked for again, it isn't written again.
  const { ino } = statSync(join(dir, first));
  expect(await ask({ type: "storeAttachments", attachmentIds: [first, second] })).toEqual([
    first,
    second,
  ]);
  expect(statSync(join(dir, first)).ino).toBe(ino);
  const after = start(dir);
  answerWaitingFiles({ type: "sweepAttachments", attachmentIds: [second] }, after, () => false);
  expect(inFolder(dir)).toEqual([second]);
});
