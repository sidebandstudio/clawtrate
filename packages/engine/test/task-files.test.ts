import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  pathFacts,
  ScriptedAgent,
  type AgentAdapter,
  type ChangedFile,
  type ScriptStep,
  type WorkItemStatus,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, type TestContext, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readBytes, readPiece, walk, type Folder } from "../src/bots/files.ts";
import { botPathFacts } from "../src/bots/index.ts";
import {
  createBot,
  ENGINE_PROTOCOL,
  FILE_GONE,
  FILE_NOT_ALLOWED,
  FOLDER_FILE_MAX_BYTES,
  FOLDER_PAGE,
  READ_SCOPES,
  SEARCH_QUERY_REFUSED,
  searchBotFolder,
  startEngine,
  STILL_READING,
  WORKSPACE_SEARCH_HITS,
  WORKSPACE_SEARCH_MAX_DEPTH,
  WORKSPACE_SEARCH_MAX_MS,
  WORKSPACE_SEARCH_QUERY_MAX_CHARS,
} from "../src/index.ts";
import {
  changeNamer,
  checkedChanges,
  EVENT_CHANGES_MAX,
  ITEM_CHANGES_MAX,
  LINKED_PATH_CHARS,
} from "../src/turns/changes.ts";
import { DETAIL_PATH_LINE } from "../src/turns/runner.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A caller given only some scopes, for the tests that need one.
const scopes = vi.hoisted(() => ({ only: null as string[] | null }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      const { only } = scopes;
      return only === null ? given : given?.filter((scope) => only.includes(scope));
    },
  };
});

// A change a test makes once, just after the entry at a path it names is looked at, or just before;
// paths a test has another entry looked at for; the inode a test has given for the entry at a path,
// looked at (`ino`) or open (`openIno`); and each path looked at, or opened, while a test keeps
// them.
const looking = vi.hoisted(() => ({
  then: new Map<string, () => void>(),
  before: new Map<string, () => void>(),
  instead: new Map<string, string>(),
  ino: new Map<string, bigint>(),
  openIno: new Map<string, bigint>(),
  paths: undefined as string[] | undefined,
  opened: undefined as string[] | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  /** `entry` with the inode `ino`, exact or as a number, as the call asked: a number may round it. */
  const withIno = (entry: unknown, ino: bigint | undefined): unknown => {
    if (ino === undefined || entry === undefined) return entry;
    const stats = entry as Fs.Stats | Fs.BigIntStats;
    const given = typeof stats.ino === "bigint" ? ino : Number(ino);
    return Object.assign(Object.create(Object.getPrototypeOf(stats) as object), stats, {
      ino: given,
    });
  };
  // The path each open file was opened by.
  const openedAt = new Map<number, string>();
  const open = original.openSync as (path: Fs.PathLike, ...rest: never[]) => number;
  const openSync = ((path: Fs.PathLike, ...rest: never[]) => {
    looking.opened?.push(String(path));
    const fd = open(path, ...rest);
    openedAt.set(fd, String(path));
    return fd;
  }) as typeof original.openSync;
  const fileStat = original.fstatSync as (fd: number, ...rest: never[]) => unknown;
  const fstatSync = ((fd: number, ...rest: never[]) =>
    withIno(
      fileStat(fd, ...rest),
      looking.openIno.get(openedAt.get(fd) ?? ""),
    )) as typeof original.fstatSync;
  const look = original.lstatSync as (path: Fs.PathLike, ...rest: never[]) => unknown;
  const lstatSync = ((path: Fs.PathLike, ...rest: never[]) => {
    const at = String(path);
    const before = looking.before.get(at);
    looking.before.delete(at);
    before?.();
    looking.paths?.push(at);
    const entry = withIno(look(looking.instead.get(at) ?? path, ...rest), looking.ino.get(at));
    const then = looking.then.get(at);
    looking.then.delete(at);
    then?.();
    return entry;
  }) as typeof original.lstatSync;
  const calls = { lstatSync, fstatSync, openSync };
  return { ...original, ...calls, default: { ...original, ...calls } };
});

/** Runs `then` once, just after the entry at `path` is looked at the `times`th time from now. */
const afterLooks = (path: string, times: number, then: () => void): void =>
  void looking.then.set(path, times === 1 ? then : () => afterLooks(path, times - 1, then));

const SAY: ScriptStep[] = [{ type: "say", pieces: ["Done"] }];
const NOTES = "# Notes\n";
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WINDOWS = process.platform === "win32";
/**
 * Characters a file's name can hold that are shown as U+FFFD, in order: control characters, or on
 * Windows, which refuses those in a name, format characters.
 */
const UNSHOWN = WINDOWS ? ["\u200b", "\u200c", "\u200e"] : ["\u0001", "\u0002", "\u0007"];
const BELL = UNSHOWN[2] as string;

/**
 * Whether `text` holds `path`: as it is, or written in a JSON string; on Windows also with either
 * separator and in any case, as Windows reads a path.
 */
function holdsPath(text: string, path: string): boolean {
  if (!WINDOWS) return text.includes(path);
  const plain = (of: string) => of.replaceAll("\\\\", "\\").replaceAll("/", "\\").toLowerCase();
  return plain(text).includes(plain(path));
}

/** A completed work item that changed these files, as an agent reports it. */
const changed = (id: string, changes: ChangedFile[], status = "completed"): ScriptStep => ({
  type: "work",
  id,
  kind: "file_change",
  title: changes[0]?.path ?? "Edit",
  status: status as "completed",
  changes,
});

/**
 * An engine in a new home in `parent` whose agent plays, in each session it opens, the scripts
 * `plan` gives for the bot's folder; and the owner connected to it.
 */
async function engine(parent = tempDir("engine-task-files-")) {
  const home = join(parent, "home");
  let plan: (folder: string) => ScriptStep[][] = () => [SAY];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession: (input) => new ScriptedAgent({ turns: plan(input.cwd) }).openSession(input),
  };
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const peer = await owner(started.port);
  return {
    home,
    started,
    peer,
    plan: (next: (folder: string) => ScriptStep[][]) => void (plan = next),
  };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** A read's answer: its value, or why it was refused. */
async function read(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `r-${++ids}`;
  peer.send({ t: "read", id, kind, payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  return answer.ok === true ? (answer.value as Frame) : { refused: answer.reason };
}

async function shell(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  peer.send({ t: "follow", stream: "shell" });
  const frame = await until(peer, (each) => each.t === "shell" && match(each));
  peer.send({ t: "unfollow", stream: "shell" });
  return frame;
}

/** A ready bot made over the socket: its id and its folder. */
async function newBot(e: Awaited<ReturnType<typeof engine>>, name = "Ada") {
  const made = await command(e.peer, "bot.create", { name, job: "Helps.", agent: "codex" });
  const botId = (made.made as string[])[0] as string;
  await shell(e.peer, (frame) =>
    (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  return { botId, folder: join(e.home, "bots", botId) };
}

async function newTask(peer: Peer, botId: string): Promise<string> {
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  return (task.made as string[])[0] as string;
}

/** Sends a message to the task and waits for its turns, all `count` of them, to end; their ids. */
async function turn(peer: Peer, taskId: string, count: number): Promise<string[]> {
  await command(peer, "message.send", { taskId, text: "Go" });
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const turns = shown.turns as Frame[];
    if (turns.length === count && turns.every((each) => each.status === "finished")) {
      return turns.map((each) => String(each.id));
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Reads sent together on one connection, their answers taken by id whatever their order. */
async function readTogether(peer: Peer, asked: [string, Frame][]): Promise<Frame[]> {
  const sent = asked.map(([kind, payload]) => {
    const id = `r-${++ids}`;
    peer.send({ t: "read", id, kind, payload });
    return id;
  });
  const answers = new Map<string, Frame>();
  while (answers.size < sent.length) {
    const frame = await peer.next();
    if (frame.t === "answer" && sent.includes(String(frame.id)))
      answers.set(String(frame.id), frame);
  }
  return sent.map((id) => {
    const answer = answers.get(id) as Frame;
    return answer.ok === true ? (answer.value as Frame) : { refused: answer.reason };
  });
}

const files = async (peer: Peer, taskId: string) =>
  (await read(peer, "task.files", { taskId })).files as Frame[];

/** The task as it is shown, once `done` holds of it. */
async function shownWhen(peer: Peer, taskId: string, done: (shown: Frame) => boolean) {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    if (done(shown)) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * What `run` gives with the time `Date.now` says held where it is, so a read's own time limit is
 * not what a busy computer meets first; the clock is put back however `run` ends.
 */
async function timeHeld<T>(run: () => Promise<T>): Promise<T> {
  const at = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(at);
  try {
    return await run();
  } finally {
    now.mockRestore();
  }
}

/** All of a listed file's bytes, read `length` at a time. */
async function readAll(peer: Peer, taskId: string, path: string, length: number) {
  const pieces: Buffer[] = [];
  for (let offset = 0; ;) {
    const piece = await read(peer, "task.files.file", { taskId, path, offset, length });
    if (piece.refused !== undefined) return piece;
    pieces.push(Buffer.from(String(piece.bytes), "base64"));
    offset += pieces.at(-1)!.byteLength;
    if (piece.done === true) return { ...piece, bytes: Buffer.concat(pieces).toString(), pieces };
  }
}

/**
 * A bot's folder, `given` or a new one in a bots folder of its own, holding `note.md` and
 * `out/note.md`; how another takes its place, a link to a folder elsewhere or a real folder moved
 * in, each with other files at those paths; and how the bot's own is put back.
 */
function swappable(given?: string) {
  const root = given === undefined ? tempDir("engine-task-files-bots-") : dirname(given);
  const id =
    given === undefined
      ? createBot(root, { name: "Ada", job: "", agent: "codex" }).id
      : basename(given);
  const folder = join(root, id);
  const at = (...parts: string[]) => join(folder, ...parts);
  const theirs = (parent: string) => {
    mkdirSync(join(parent, "out"), { recursive: true });
    for (const path of [join(parent, "note.md"), join(parent, "out", "note.md")]) {
      writeFileSync(path, "not the bot's");
    }
    return parent;
  };
  mkdirSync(at("out"));
  for (const path of [at("note.md"), at("out", "note.md")]) writeFileSync(path, NOTES);
  const away = theirs(tempDir("engine-task-files-away-"));
  const aside = join(tempDir("engine-task-files-aside-"), "aside");
  const swap = {
    link: () => {
      renameSync(folder, aside);
      symlinkSync(away, folder, "junction");
    },
    moved: () => {
      renameSync(folder, aside);
      renameSync(theirs(join(tempDir("engine-task-files-other-"), "other")), folder);
    },
  };
  const putBack = () => {
    if (lstatSync(folder).isSymbolicLink()) (WINDOWS ? rmdirSync : unlinkSync)(folder);
    else renameSync(folder, join(tempDir("engine-task-files-gone-"), "gone"));
    renameSync(aside, folder);
  };
  return { root, id, folder, at, swap, putBack };
}

describe("a task's files", () => {
  it("F-152: uses the final size and link count even when the file ID stays the same", () => {
    const root = tempDir("engine-task-files-");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const file = join(root, id, "draft.md");
    writeFileSync(file, "one");
    const { ino } = lstatSync(file, { bigint: true });
    onTestFinished(() => looking.then.clear());

    afterLooks(file, 1, () => writeFileSync(file, "one more"));
    const edited = botPathFacts(root, id, ["draft.md"]);
    afterLooks(file, 1, () => linkSync(file, join(root, "other.md")));
    const shared = botPathFacts(root, id, ["draft.md"]);
    expect(looking.then.size).toBe(0);
    expect(lstatSync(file, { bigint: true })).toMatchObject({ ino, nlink: 2n });
    expect([edited, shared]).toEqual([
      [{ size: 8, linked: false }],
      [{ size: null, linked: false }],
    ]);
  });

  it("lists what the agent made, changed and removed, newest first, a turn and a task at a time", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "notes.md"), NOTES);
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out/report.txt"), "report");
    const outside = join(folder, "..", "..", "elsewhere.txt");
    e.plan((cwd) => [
      [
        // Running first, named before what it did is known; then done.
        changed("w1", [{ path: join(cwd, "notes.md"), kind: "changed" }], "running"),
        changed("w1", [{ path: join(cwd, "notes.md"), kind: "made" }]),
        changed("w2", [{ path: "out/report.txt", kind: "changed" }]),
        changed("w3", [{ path: join(cwd, "old.txt"), kind: "removed" }]),
        changed("w4", [{ path: outside, kind: "changed" }]),
        // What failed changed nothing; what does not parse is dropped.
        changed("w5", [{ path: "refused.txt", kind: "made" }], "failed"),
        changed("w6", [
          { path: "", kind: "made" },
          { path: "bad\u0000name", kind: "made" },
          { path: cwd, kind: "changed" },
        ]),
        // An edit held for review changed nothing; its title still names no full path.
        { ...changed("w9", []), title: join(cwd, "held.md") },
        ...SAY,
      ],
      [
        changed("w7", [{ path: "notes.md", kind: "changed" }]),
        // Named through the folder with its links resolved, as a program may name it.
        changed("w8", [{ path: join(realpathSync(cwd), "real.md"), kind: "made" }]),
      ],
    ]);
    const [first] = await turn(e.peer, taskId, 1);
    expect(await files(e.peer, taskId)).toEqual([
      {
        path: "elsewhere.txt",
        name: "elsewhere.txt",
        outside: true,
        change: "changed",
        at: expect.any(Number),
        turnId: first,
        present: false,
        size: null,
      },
      {
        path: "old.txt",
        name: "old.txt",
        outside: false,
        change: "removed",
        at: expect.any(Number),
        turnId: first,
        present: false,
        size: null,
      },
      {
        path: "out/report.txt",
        name: "out/report.txt",
        outside: false,
        change: "changed",
        at: expect.any(Number),
        turnId: first,
        present: true,
        size: 6,
      },
      {
        path: "notes.md",
        name: "notes.md",
        outside: false,
        change: "made",
        at: expect.any(Number),
        turnId: first,
        present: true,
        size: NOTES.length,
      },
    ]);
    writeFileSync(join(folder, "real.md"), "real");
    const [, second] = await turn(e.peer, taskId, 2);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.change, file.turnId]),
    ).toEqual([
      ["real.md", "made", second],
      ["notes.md", "changed", second],
      ["elsewhere.txt", "changed", first],
      ["old.txt", "removed", first],
      ["out/report.txt", "changed", first],
    ]);

    // Another task of the same bot has its own list; one whose agent changed nothing has none.
    const other = await newTask(e.peer, botId);
    e.plan(() => [[changed("w1", [{ path: "other.md", kind: "made" }])]]);
    await turn(e.peer, other, 1);
    expect((await files(e.peer, other)).map((file) => file.path)).toEqual(["other.md"]);
    const quiet = await newTask(e.peer, botId);
    e.plan(() => [SAY]);
    await turn(e.peer, quiet, 1);
    expect(await read(e.peer, "task.files", { taskId: quiet })).toEqual({
      files: [],
      next: null,
      complete: true,
    });
    const counted = await shell(e.peer, () => true);
    const countOf = (id: string) =>
      (counted.tasks as Frame[]).find((task) => task.id === id)?.changedFiles;
    expect([countOf(taskId), countOf(other), countOf(quiet)]).toEqual([5, 1, 0]);

    // A piece of a file's bytes is read, and nothing of them, nor the home's path, is written.
    expect((await readAll(e.peer, taskId, "notes.md", 1024)).bytes).toBe(NOTES);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const written = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
    ].map((row) => String(row.text));
    db.close();
    const homes = [e.home, realpathSync(e.home), realpathSync.native(e.home)];
    for (const text of [...written, ...logged]) {
      for (const home of homes) expect(holdsPath(text, home), text).toBe(false);
      expect(text).not.toContain(NOTES.trim());
    }
    expect(written.join("\n")).toContain('"changes":[{"path":"notes.md","kind":"made"}]');
  });

  it("reads a listed file a piece at a time, and nothing else", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "secret.txt"), "not the bot's");
    writeFileSync(join(folder, "notes.md"), NOTES);
    writeFileSync(join(folder, "picture.bin"), PICTURE);
    writeFileSync(join(folder, "unlisted.txt"), "here, not listed");
    symlinkSync(join(away, "secret.txt"), join(folder, "link.txt"));
    symlinkSync(away, join(folder, "linked"));
    linkSync(join(away, "secret.txt"), join(folder, "hard.txt"));
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "big.bin"), "");
    truncateSync(join(folder, "big.bin"), FOLDER_FILE_MAX_BYTES + 1);
    const odd = ["link.txt", "linked/secret.txt", "hard.txt", "out", "big.bin"];
    if (process.platform !== "win32") {
      execFileSync("mkfifo", [join(folder, "pipe")]);
      // A socket's path has a short limit: it is made near the top and moved in.
      const server = createServer();
      const short = join(tempDir("sock-"), "s");
      await new Promise<void>((resolve) => server.listen(short, resolve));
      renameSync(short, join(folder, "socket"));
      await new Promise((resolve) => server.close(resolve));
      odd.push("pipe", "socket");
    }
    const listed = ["notes.md", "picture.bin", ...odd];
    e.plan(() => [
      [
        changed(
          "w1",
          listed.map((path) => ({ path, kind: "changed" })),
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    // A file reached through a link in the bot's folder is outside it: its name alone is given. A
    // file with a name elsewhere too is not there as a plain file, so its size is not given.
    const present = Object.fromEntries(
      (await files(e.peer, taskId)).map((file) => [
        file.path,
        [file.outside, file.present, file.size],
      ]),
    );
    expect(present).toMatchObject({
      "notes.md": [false, true, NOTES.length],
      "link.txt": [true, false, null],
      "secret.txt": [true, false, null],
      "hard.txt": [false, false, null],
      out: [false, false, null],
      "big.bin": [false, true, FOLDER_FILE_MAX_BYTES + 1],
    });
    expect(present["linked/secret.txt"]).toBeUndefined();

    const whole = await readAll(e.peer, taskId, "notes.md", 3);
    expect(whole).toMatchObject({ name: "notes.md", type: "text/plain", size: NOTES.length });
    expect(whole.bytes).toBe(NOTES);
    expect((whole as { pieces: Buffer[] }).pieces.map((piece) => piece.length)).toEqual([3, 3, 2]);
    // A picture's type comes from its first bytes, whichever piece is read.
    const piece = { taskId, path: "picture.bin", offset: 8, length: 2 };
    expect(await read(e.peer, "task.files.file", piece)).toMatchObject({
      type: "image/png",
      offset: 8,
      bytes: PICTURE.subarray(8, 10).toString("base64"),
      done: false,
    });
    // Past the limit: what it is, and no bytes.
    expect(await read(e.peer, "task.files.file", { taskId, path: "big.bin" })).toMatchObject({
      size: FOLDER_FILE_MAX_BYTES + 1,
      bytes: null,
      done: true,
    });

    const notListed = { refused: "That file is not one the task changed." };
    for (const path of ["unlisted.txt", "../notes.md", join(folder, "notes.md"), "/notes.md"]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    const refused = (path: string) => read(e.peer, "task.files.file", { taskId, path });
    // A file reached through a link when the change was kept is listed outside, so not by its path.
    const linked = ["link.txt", "linked/secret.txt"];
    for (const path of linked) expect(await refused(path)).toEqual(notListed);
    for (const path of odd.filter((path) => path !== "big.bin" && !linked.includes(path))) {
      expect(await refused(path)).toEqual({ refused: "Not a plain file." });
    }
    expect(await read(e.peer, "task.files.file", { taskId: "nope", path: "notes.md" })).toEqual({
      refused: "No such task.",
    });
  });

  it("keeps a file changed through a link outside once the link is gone, and finds a later link as the list is read", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "note.md"), "not the bot's");
    // A link to a folder (a junction on Windows) and one to a file, each outside.
    symlinkSync(away, join(folder, "junction"), "junction");
    symlinkSync(join(away, "note.md"), join(folder, "link.md"), "file");
    // A folder and a file that are plain when the change is kept, and links only later.
    mkdirSync(join(folder, "later"));
    writeFileSync(join(folder, "later", "note.md"), NOTES);
    writeFileSync(join(folder, "plain.md"), NOTES);
    e.plan((cwd) => [
      [
        changed(
          "w1",
          ["junction/note.md", "link.md", "later/note.md", "plain.md"].map((path) => ({
            path: join(cwd, path),
            kind: "changed",
          })),
        ),
        // A reason that goes on past a path through the link names a place outside: not shown.
        {
          type: "work",
          id: "w2",
          kind: "file_change",
          title: "note.md",
          status: "failed",
          changes: [{ path: join(cwd, "junction", "note.md"), kind: "changed", applied: false }],
          detail: `Kept ${join(cwd, "junction", "note.md")}, Vx2 Private Draft`,
        },
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect(
      (shown.items as Frame[]).map((item) => [item.id, item.title, item.detail ?? null]),
    ).toContainEqual(["w2", "note.md", DETAIL_PATH_LINE]);
    const listed = async () =>
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]);
    expect(await listed()).toEqual([
      ["plain.md", false, true],
      ["later/note.md", false, true],
      ["link.md", true, false],
      ["note.md", true, false],
    ]);
    // The links go, and the bot's own folder and file take their names; the plain ones turn links.
    (WINDOWS ? rmdirSync : unlinkSync)(join(folder, "junction"));
    unlinkSync(join(folder, "link.md"));
    mkdirSync(join(folder, "junction"));
    writeFileSync(join(folder, "junction", "note.md"), "the bot's own");
    writeFileSync(join(folder, "link.md"), "the bot's own");
    rmSync(join(folder, "later"), { recursive: true });
    unlinkSync(join(folder, "plain.md"));
    symlinkSync(away, join(folder, "later"), "junction");
    symlinkSync(join(away, "note.md"), join(folder, "plain.md"), "file");
    expect(readFileSync(join(away, "note.md"), "utf8")).toBe("not the bot's");
    expect(await listed()).toEqual([
      ["plain.md", true, false],
      ["note.md", true, false],
      ["link.md", true, false],
      ["note.md", true, false],
    ]);
    const refused = (path: string) => read(e.peer, "task.files.file", { taskId, path });
    for (const path of ["junction/note.md", "link.md"]) {
      expect(await refused(path)).toEqual({ refused: "That file is not one the task changed." });
    }
    expect(await refused("plain.md")).toEqual({ refused: "Not a plain file." });
    expect(await refused("later/note.md")).toEqual({
      refused: "A folder in the way is not a folder.",
    });
    // The record keeps the two reached through a link by their names alone, as outside.
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = db.prepare("SELECT path, outside FROM task_changes ORDER BY id").all();
    db.close();
    expect(rows.map((row) => [row.path, row.outside])).toEqual([
      ["note.md", 1],
      ["link.md", 1],
      ["later/note.md", 0],
      ["plain.md", 0],
    ]);
  });

  it("tells nothing of a file past a folder on its way that changes as the list is read, and names it outside when a link takes that folder's place", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const paths = [
      "out/note.md",
      "moved/note.md",
      "kept/deep/note.md",
      "denied/note.md",
      "plain.md",
    ];
    for (const path of paths) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), NOTES);
    }
    // A folder outside, and one to be moved in from outside, each with files longer than the bot's.
    const secret = "not the bot's, and longer";
    const away = tempDir("engine-task-files-away-");
    const other = join(tempDir("engine-task-files-other-"), "other");
    for (const path of [
      join(away, "note.md"),
      join(away, "deep", "note.md"),
      join(other, "note.md"),
    ]) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, secret);
    }
    e.plan(() => [
      [
        changed(
          "w1",
          paths.map((path) => ({ path, kind: "changed" })),
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    const listed = async () =>
      (await files(e.peer, taskId)).map((file) => [
        file.path,
        file.outside,
        file.present,
        file.size,
      ]);
    expect(await listed()).toEqual([
      ["plain.md", false, true, NOTES.length],
      ["denied/note.md", false, true, NOTES.length],
      ["kept/deep/note.md", false, true, NOTES.length],
      ["moved/note.md", false, true, NOTES.length],
      ["out/note.md", false, true, NOTES.length],
    ]);
    // Just after the list looks at a folder on a file's way, that folder or the one above it is put
    // aside for a link outside or a folder moved in, and stays so.
    const at = (...parts: string[]) => join(folder, ...parts);
    const aside = (name: string) => renameSync(at(name), at(`${name}-aside`));
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    looking.then.set(at("out"), () => {
      aside("out");
      symlinkSync(away, at("out"), "junction");
    });
    looking.then.set(at("moved"), () => {
      aside("moved");
      renameSync(other, at("moved"));
    });
    looking.then.set(at("kept", "deep"), () => {
      aside("kept");
      symlinkSync(away, at("kept"), "junction");
    });
    // And one whose file, looked at through the link, cannot be.
    looking.then.set(at("denied"), () => {
      aside("denied");
      symlinkSync(away, at("denied"), "junction");
    });
    looking.then.set(at("denied", "note.md"), () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    });
    looking.paths = [];
    const whileChanged = await listed();
    const tops = [at("out"), at("moved"), at("kept"), at("denied"), at("plain.md")];
    const looked = looking.paths.filter((path) =>
      tops.some((top) => path === top || path.startsWith(`${top}${sep}`)),
    );
    looking.paths = undefined;
    expect(looking.then.size).toBe(0);
    expect(whileChanged).toEqual([
      ["plain.md", false, true, NOTES.length],
      ["note.md", true, false, null],
      ["note.md", true, false, null],
      ["moved/note.md", false, false, null],
      ["note.md", true, false, null],
    ]);
    // Each folder on the way is looked at again from the top, and nothing past one that changed. A
    // file whose size is told is looked at once more after.
    expect(looked).toEqual([
      ...[at("plain.md"), at("plain.md")],
      ...[at("denied"), at("denied", "note.md"), at("denied")],
      ...[at("kept"), at("kept", "deep"), at("kept", "deep", "note.md"), at("kept")],
      ...[at("moved"), at("moved", "note.md"), at("moved")],
      ...[at("out"), at("out", "note.md"), at("out")],
    ]);
    // Read again with nothing changing, the folder moved in is the bot's own.
    expect(await listed()).toEqual([
      ["plain.md", false, true, NOTES.length],
      ["note.md", true, false, null],
      ["note.md", true, false, null],
      ["moved/note.md", false, true, secret.length],
      ["note.md", true, false, null],
    ]);
  });

  it("tells a walk past a folder that changes or cannot be looked at again from one that reaches nothing, keeps a link it met, and names such a path outside for its item", () => {
    /** A bot's folder whose folders change just after a walk looks at an entry below each, once. */
    const changing = () => {
      const folder = tempDir("engine-task-files-");
      const away = tempDir("engine-task-files-away-");
      const other = join(tempDir("engine-task-files-other-"), "other");
      const at = (...parts: string[]) => join(folder, ...parts);
      for (const name of ["met", "moved", "denied", "plain"]) mkdirSync(at(name));
      mkdirSync(other);
      for (const name of ["moved", "denied"]) writeFileSync(at(name, "note.md"), NOTES);
      writeFileSync(join(other, "note.md"), NOTES);
      writeFileSync(join(away, "note.md"), "not the bot's");
      symlinkSync(away, at("met", "link"), "junction");
      // The folder above a link the walk met is put aside for another; the one above a plain file
      // for a folder moved in; and the one above another file cannot be looked at again.
      const aside = (name: string) => renameSync(at(name), at(`${name}-aside`));
      looking.then.set(at("met", "link"), () => {
        aside("met");
        mkdirSync(at("met"));
      });
      looking.then.set(at("moved", "note.md"), () => {
        aside("moved");
        renameSync(other, at("moved"));
      });
      looking.then.set(at("denied", "note.md"), () =>
        looking.then.set(at("denied"), () => {
          throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
        }),
      );
      return { folder, at };
    };
    onTestFinished(() => looking.then.clear());
    const paths = ["met/link/note.md", "moved/note.md", "denied/note.md", "plain/gone.md"];
    // A list is told of the link, and nothing of a file past a folder that changed; a path that
    // reaches nothing past folders that stay is only absent.
    const listed = changing();
    expect(paths.map((path) => pathFacts(listed.folder, path.split("/")))).toEqual([
      { size: null, linked: true },
      { size: null, linked: false, unsure: true },
      { size: null, linked: false, unsure: true },
      { size: null, linked: false },
    ]);
    expect(looking.then.size).toBe(0);
    // Named, each but the absent one is outside for its item, also once the folders stay and the
    // bot's own folder and file take the link's place; for another item each is in the folder.
    const { folder, at } = changing();
    const named = changeNamer(folder, []);
    const name = (path: string, item?: string) =>
      named({ path: join(folder, path), kind: "changed" }, item);
    const outside = (path: string) => ({ path: basename(path), kind: "changed", outside: true });
    const inside = (path: string) => ({ path, kind: "changed" });
    const once = [...paths.slice(0, 3).map(outside), inside("plain/gone.md")];
    expect(paths.map((path) => name(path, "i1"))).toEqual(once);
    expect(looking.then.size).toBe(0);
    mkdirSync(at("met", "link"));
    writeFileSync(at("met", "link", "note.md"), "the bot's own");
    expect(paths.map((path) => name(path, "i1"))).toEqual(once);
    expect(paths.map((path) => name(path, "i2"))).toEqual(paths.map(inside));
  });

  it("names each path a report gives once, as it is written, and outside for its item in each spelling once one is found through a link", () => {
    const folder = tempDir("engine-task-files-");
    const away = tempDir("engine-task-files-away-");
    const other = join(tempDir("engine-task-files-other-"), "other");
    const at = (...parts: string[]) => join(folder, ...parts);
    for (const name of ["linked", "moved", "plain"]) {
      mkdirSync(at(name));
      writeFileSync(at(name, "note.md"), NOTES);
    }
    mkdirSync(other);
    writeFileSync(join(other, "note.md"), NOTES);
    const aside = (name: string) => renameSync(at(name), at(`${name}-aside`));
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    // Just after the first spelling's walk ends, a link takes its folder's place; and as another
    // spelling's walk begins, a folder moved in takes the other's.
    afterLooks(at("linked"), 2, () => {
      aside("linked");
      symlinkSync(away, at("linked"), "junction");
    });
    afterLooks(at("moved"), 3, () => {
      aside("moved");
      renameSync(other, at("moved"));
    });
    const named = changeNamer(folder, []);
    const spelled = (...parts: string[]) => parts.join(sep);
    const moved = { path: at("moved", "note.md"), kind: "changed" };
    looking.paths = [];
    const report = named.report(
      [
        { path: at("linked", "note.md"), kind: "changed" },
        { path: at("linked", "note.md"), kind: "made" },
        moved,
        { path: at("plain", "note.md"), kind: "changed", applied: false },
        { path: spelled("linked", "note.md"), kind: "changed" },
        { path: spelled("moved", ".", "note.md"), kind: "removed" },
        // Dropped, with nothing looked at for them.
        { path: at("plain", "renamed.md"), kind: "renamed" },
        { path: `${at("plain", "nul.md")}\0`, kind: "changed" },
        { path: "", kind: "changed" },
        { path: 7, kind: "changed" },
      ],
      "i1",
    );
    expect(looking.then.size).toBe(0);
    // One walk for each path as it is written, the bot's folder looked at before it, and again with
    // each folder on the way as it ends.
    const walked = (name: string) => [folder, at(name), at(name, "note.md"), folder, at(name)];
    expect(looking.paths).toEqual([
      ...walked("linked"),
      ...walked("moved"),
      ...walked("plain"),
      ...[folder, at("linked")],
      ...walked("moved"),
    ]);
    const outside = { path: "note.md", outside: true };
    expect([...report.places]).toEqual([
      [at("linked", "note.md"), outside],
      [at("moved", "note.md"), outside],
      [at("plain", "note.md"), { path: "plain/note.md" }],
      [spelled("linked", "note.md"), outside],
      [spelled("moved", ".", "note.md"), outside],
    ]);
    expect(report.changes).toEqual([
      { ...outside, kind: "changed" },
      { ...outside, kind: "made" },
      { ...outside, kind: "changed" },
      { path: "plain/note.md", kind: "changed", applied: false },
      { ...outside, kind: "changed" },
      { ...outside, kind: "removed" },
    ]);
    // The item's later reports name it outside with nothing looked at; another item's do not.
    looking.paths = [];
    expect(named.report([moved], "i1").changes).toEqual([{ ...outside, kind: "changed" }]);
    expect(looking.paths).toEqual([]);
    expect(named.report([moved], "i2").changes).toEqual([
      { path: "moved/note.md", kind: "changed" },
    ]);
  });

  it("tells nothing of a path in a bot's folder once another takes the folder's place as it is walked, and looks no further past it", () => {
    const { root, id, folder, at, swap, putBack } = swappable();
    onTestFinished(() => {
      looking.then.clear();
      looking.before.clear();
      looking.paths = undefined;
    });
    const paths = ["note.md", "out/note.md"];
    const ours = { size: NOTES.length, linked: false };
    const unsure = { size: null, linked: false, unsure: true };
    expect(botPathFacts(root, id, paths)).toEqual([ours, ours]);
    // What is looked at past the folder, but for the `bot.json` the bot is read from.
    const past = (looked: string[]) =>
      looked.filter((path) => path.startsWith(`${folder}${sep}`) && path !== at("bot.json"));
    for (const put of [swap.link, swap.moved]) {
      // Once the bot is read, as its walk first looks past the folder or just after its last look:
      // that walk is told nothing, and nothing past the folder is looked at for the next path.
      for (const when of [looking.before, looking.then]) {
        when.set(at("note.md"), put);
        looking.paths = [];
        expect(botPathFacts(root, id, paths)).toEqual([unsure, unsure]);
        expect(when.size).toBe(0);
        expect(past(looking.paths)).toEqual([at("note.md")]);
        putBack();
      }
    }
    looking.paths = undefined;
    // With the bot's own folder back in its place, each path is told again.
    expect(botPathFacts(root, id, paths)).toEqual([ours, ours]);
  });

  it("reads and lists nothing of a bot's folder once another takes its place after its `bot.json` is read, at its top or below", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const { at, swap, putBack } = swappable(folder);
    const taskId = await newTask(e.peer, botId);
    e.plan((cwd) => [
      [
        changed("w1", [
          { path: join(cwd, "note.md"), kind: "changed" },
          { path: join(cwd, "out", "note.md"), kind: "changed" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    onTestFinished(() => {
      looking.then.clear();
      looking.before.clear();
    });
    const asked: [string, Frame][] = [
      ["task.files.file", { taskId, path: "note.md" }],
      ["task.files.file", { taskId, path: "out/note.md" }],
      ["bot.workspace.file", { botId, path: "note.md" }],
      ["bot.workspace.file", { botId, path: "out/note.md" }],
      ["bot.workspace", { botId }],
      ["bot.workspace", { botId, path: "out" }],
    ];
    const answers = async () => {
      const given: Frame[] = [];
      for (const [kind, payload] of asked) given.push(await read(e.peer, kind, payload));
      return given;
    };
    const listed = async () =>
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]).sort();
    const ours = await answers();
    const notes = Buffer.from(NOTES).toString("base64");
    expect(ours.slice(0, 4).map((piece) => piece.bytes)).toEqual([notes, notes, notes, notes]);
    const pathsOf = (page: Frame | undefined) =>
      (page?.entries as Frame[]).map((entry) => entry.path);
    expect(pathsOf(ours[4])).toEqual(expect.arrayContaining(["note.md", "out"]));
    expect(pathsOf(ours[5])).toEqual(["out/note.md"]);
    const inside = [
      ["note.md", false, true],
      ["out/note.md", false, true],
    ];
    expect(await listed()).toEqual(inside);
    const changedFolder = { refused: "A folder changed while it was in use." };
    for (const put of [swap.link, swap.moved]) {
      // Once the bot is read, just before its folder is looked at again, or just after: no bytes,
      // names, page mark or facts of a file are given.
      for (const when of [looking.before, looking.then]) {
        for (const [kind, payload] of asked) {
          afterLooks(at("bot.json"), 2, () => when.set(folder, put));
          expect(await read(e.peer, kind, payload)).toEqual(changedFolder);
          expect(looking.then.size + looking.before.size).toBe(0);
          putBack();
        }
      }
    }
    // With the bot's own folder back in its place, each is read and listed as before.
    expect(await answers()).toEqual(ours);
    expect(await listed()).toEqual(inside);
  });

  it("gives no outside file's bytes, size or name when a folder on the way is put in another's place and back between two looks", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const at = (...parts: string[]) => join(folder, ...parts);
    mkdirSync(at("out"));
    writeFileSync(at("out", "note.md"), NOTES);
    const secret = "not the bot's, and longer";
    const away = tempDir("engine-task-files-away-");
    for (const name of ["note.md", "secret.md"]) writeFileSync(join(away, name), secret);
    e.plan((cwd) => [[changed("w1", [{ path: join(cwd, "out", "note.md"), kind: "changed" }])]]);
    await turn(e.peer, taskId, 1);
    onTestFinished(() => {
      looking.then.clear();
      looking.before.clear();
    });
    // `out` is put aside for a link to the folder outside just after one look, and put back just
    // before or after another.
    const putBack = () => {
      (WINDOWS ? rmdirSync : unlinkSync)(at("out"));
      renameSync(at("out-aside"), at("out"));
    };
    const swapUntil =
      (when: Map<string, () => void>, path: string, to = away) =>
      () => {
        renameSync(at("out"), at("out-aside"));
        symlinkSync(to, at("out"), "junction");
        when.set(path, putBack);
      };
    const listed = async () => (await files(e.peer, taskId)).map((file) => [file.path, file.size]);
    const ours = [["out/note.md", NOTES.length]];
    expect(await listed()).toEqual(ours);
    const done = () => expect(looking.then.size + looking.before.size).toBe(0);
    // The list: just after the walk looks at `out`, until just after it looks past it. The walk's
    // last look at `out` finds it back, so only the file's own second look tells.
    looking.then.set(at("out"), swapUntil(looking.then, at("out", "note.md")));
    expect(await listed()).toEqual([["out/note.md", null]]);
    done();
    expect(await listed()).toEqual(ours);
    // A file's read, by the task and by the bot's folder: just after its file is first looked at,
    // until just before `out` is looked at again once the file is open.
    for (const [kind, payload] of [
      ["task.files.file", { taskId, path: "out/note.md" }],
      ["bot.workspace.file", { botId, path: "out/note.md" }],
    ] as const) {
      afterLooks(at("out", "note.md"), 1, swapUntil(looking.before, at("out")));
      expect(await read(e.peer, kind, payload)).toEqual({ refused: "The file changed." });
      done();
    }
    // The folder's page: just before its entry is looked at, until just before `out` is looked at
    // again. The entry looked at once more is another, so the page leaves it out.
    // On Windows the open folder prevents the swap. Check that it really was tried.
    looking.before.set(
      at("out", "note.md"),
      WINDOWS
        ? () => {
            expect(() => renameSync(at("out"), at("out-aside"))).toThrow(
              expect.objectContaining({ code: "EBUSY" }),
            );
          }
        : swapUntil(looking.before, at("out")),
    );
    expect(await read(e.peer, "bot.workspace", { botId, path: "out" })).toEqual({
      entries: WINDOWS
        ? [
            {
              name: "note.md",
              path: "out/note.md",
              kind: "file",
              size: NOTES.length,
              changedAt: expect.any(Number),
              engine: false,
            },
          ]
        : [],
      next: null,
    });
    done();
    // The page again: just after the walk's last look at `out`, until just before `out` is looked at
    // between the two reads of its names. A name read only outside, in another case than the bot's
    // own file (which Windows and macOS find by it), is never given.
    const cased = tempDir("engine-task-files-cased-");
    writeFileSync(join(cased, "NOTE.MD"), secret);
    afterLooks(at("out"), 2, swapUntil(looking.before, at("out"), cased));
    expect(await read(e.peer, "bot.workspace", { botId, path: "out" })).toEqual(
      WINDOWS ? { refused: "A folder changed while it was in use." } : { entries: [], next: null },
    );
    done();
    // A search: just after the walk's last look at `out`, until just before `out` is looked at once
    // its names are read. A name the bot's folder does not hold is no hit.
    afterLooks(at("out"), 2, swapUntil(looking.before, at("out")));
    const searched = await read(e.peer, "bot.workspace.search", { botId, query: ".md" });
    done();
    expect((searched.hits as Frame[]).filter((hit) => String(hit.path).startsWith("out/"))).toEqual(
      WINDOWS ? [] : [{ path: "out/note.md", name: "note.md" }],
    );
    // With `out` in its place, each read is the bot's own again.
    expect(await readAll(e.peer, taskId, "out/note.md", 1024)).toMatchObject({ bytes: NOTES });
    expect(await read(e.peer, "bot.workspace", { botId, path: "out" })).toMatchObject({
      entries: [{ path: "out/note.md", size: NOTES.length }],
    });
  });

  it.runIf(WINDOWS)(
    "F-152: refuses repeated folder replacements while reading and recording files",
    async () => {
      const e = await engine();
      const { botId, folder } = await newBot(e);
      const taskId = await newTask(e.peer, botId);
      const out = join(folder, "out");
      const aside = join(folder, "aside");
      const away = tempDir("engine-task-files-away-");
      mkdirSync(out);
      writeFileSync(join(out, "note.md"), NOTES);
      const secret = "only outside the bot's folder";
      for (const name of ["note.md", "secret.md"]) writeFileSync(join(away, name), secret);
      const change = { path: join(out, "secret.md"), kind: "changed" as const };
      e.plan(() => [
        [changed("first", [{ path: "out/note.md", kind: "changed" }])],
        [changed("second", [change])],
      ]);
      await turn(e.peer, taskId, 1);
      let linked = false;
      const swap = () => {
        renameSync(out, aside);
        symlinkSync(away, out, "junction");
        linked = true;
      };
      const restore = () => {
        if (!linked) return;
        rmdirSync(out);
        renameSync(aside, out);
        linked = false;
      };
      function reset() {
        looking.before.clear();
        looking.then.clear();
        restore();
      }
      onTestFinished(reset);
      // The same folder is back at each check of it, and the junction at each lookup below it.
      function repeat(name: string) {
        looking.before.set(join(out, name), () => {
          swap();
          looking.before.set(out, () => {
            restore();
            looking.before.set(join(out, name), swap);
          });
        });
      }
      const path = "out/note.md";
      for (const [kind, payload] of [
        ["task.files.file", { taskId, path }],
        ["bot.workspace.file", { botId, path }],
      ] as const) {
        repeat("note.md");
        const piece = await read(e.peer, kind, payload);
        expect.soft(piece.bytes).toBeUndefined();
        expect.soft(piece.size).toBeUndefined();
        reset();
      }
      repeat("note.md");
      expect.soft((await files(e.peer, taskId))[0]?.size).toBeNull();
      reset();
      for (const [kind, payload] of [
        ["bot.workspace", { botId, path: "out" }],
        ["bot.workspace.search", { botId, query: ".md" }],
      ] as const) {
        afterLooks(out, 2, () => {
          swap();
          looking.before.set(out, () => {
            restore();
            if (kind === "bot.workspace") {
              looking.then.set(out, () => {
                swap();
                looking.before.set(out, () => {
                  restore();
                  repeat("secret.md");
                });
              });
            } else looking.before.set(join(out, "secret.md"), swap);
          });
        });
        const result = await read(e.peer, kind, payload);
        expect.soft(JSON.stringify(result)).not.toContain("secret.md");
        reset();
      }
      repeat("secret.md");
      expect.soft(changeNamer(folder, [])(change, "one")).toEqual({
        kind: "changed",
        path: "secret.md",
        outside: true,
      });
      reset();
      repeat("secret.md");
      await turn(e.peer, taskId, 2);
      reset();
      writeFileSync(join(out, "secret.md"), NOTES);
      expect.soft(await files(e.peer, taskId)).toMatchObject([
        { path: "secret.md", outside: true, size: null, present: false },
        { path, outside: false, size: NOTES.length, present: true },
      ]);
      expect
        .soft(await read(e.peer, "task.files.file", { taskId, path: "out/secret.md" }))
        .toEqual({
          refused: "That file is not one the task changed.",
        });
      expect((await readAll(e.peer, taskId, path, 3)).bytes).toBe(NOTES);
    },
  );

  it("names a path in the bot's folder outside once another takes the folder's place after the namer saw it, and looks no further past it", () => {
    const { folder, at, swap, putBack } = swappable();
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    const named = changeNamer(folder, []);
    const name = (path: string, item?: string) => named({ path: at(path), kind: "changed" }, item);
    const inside = (path: string) => ({ path, kind: "changed" });
    const outside = (path: string) => ({ path: basename(path), kind: "changed", outside: true });
    expect(name("out/note.md", "i0")).toEqual(inside("out/note.md"));
    let item = 0;
    for (const put of [swap.link, swap.moved]) {
      // Before a walk: nothing past the folder is looked at.
      put();
      looking.paths = [];
      expect(name("out/note.md", `i${++item}`)).toEqual(outside("out/note.md"));
      expect(looking.paths).toEqual([folder]);
      putBack();
      // Just after a walk's last look: the folder is looked at again first.
      looking.then.set(at("note.md"), put);
      looking.paths = [];
      expect(name("note.md", `i${++item}`)).toEqual(outside("note.md"));
      expect(looking.then.size).toBe(0);
      expect(looking.paths).toEqual([folder, at("note.md"), folder]);
      putBack();
    }
    looking.paths = undefined;
    // The bot's own folder back, its paths are in it again, but for an item that named one outside.
    expect(name("out/note.md", "i1")).toEqual(outside("out/note.md"));
    expect(name("out/note.md", "i9")).toEqual(inside("out/note.md"));
    expect(name("note.md")).toEqual(inside("note.md"));
    // A namer made while a link takes the folder's place names each path in it outside, and looks
    // at nothing.
    swap.link();
    const later = changeNamer(folder, []);
    looking.paths = [];
    expect(later({ path: at("out", "note.md"), kind: "changed" })).toEqual(outside("note.md"));
    expect(looking.paths).toEqual([]);
    looking.paths = undefined;
    putBack();
  });

  it("reads, lists and tells nothing through a folder or of a file whose inode is another's that a number gives alike", async () => {
    // Two inodes past 2^53 a number gives alike, as two folders' were on NTFS.
    const [first, second] = [10414574138338632n, 10414574138338633n];
    expect(Number(first)).toBe(Number(second));
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const { at } = swappable(folder);
    const taskId = await newTask(e.peer, botId);
    e.plan((cwd) => [
      [
        changed("w1", [
          { path: join(cwd, "note.md"), kind: "changed" },
          { path: join(cwd, "out", "note.md"), kind: "changed" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    onTestFinished(() => {
      looking.then.clear();
      looking.ino.clear();
      looking.openIno.clear();
    });
    const asked: [string, Frame][] = [
      ["task.files.file", { taskId, path: "note.md" }],
      ["bot.workspace.file", { botId, path: "note.md" }],
      ["bot.workspace", { botId }],
      ["task.files.file", { taskId, path: "out/note.md" }],
      ["bot.workspace.file", { botId, path: "out/note.md" }],
      ["bot.workspace", { botId, path: "out" }],
    ];
    const answers = async () => {
      const given: Frame[] = [];
      for (const [kind, payload] of asked) given.push(await read(e.peer, kind, payload));
      return given;
    };
    const listed = async () =>
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]).sort();
    const ours = await answers();
    const present = [
      ["note.md", false, true],
      ["out/note.md", false, true],
    ];
    expect(await listed()).toEqual(present);
    const changedFolder = { refused: "A folder changed while it was in use." };
    // The bot's folder seen with one, then another there with the other, once the bot is read.
    const swapTop = () => {
      looking.ino.set(folder, first);
      afterLooks(at("bot.json"), 2, () => looking.ino.set(folder, second));
    };
    for (const [kind, payload] of asked) {
      swapTop();
      expect(await read(e.peer, kind, payload)).toEqual(changedFolder);
      expect(looking.then.size).toBe(0);
      looking.ino.clear();
    }
    swapTop();
    expect(await listed()).toEqual(present.map(([path]) => [path, false, false]));
    expect(looking.then.size).toBe(0);
    looking.ino.clear();
    // A search goes into no folder of it.
    const search = () => read(e.peer, "bot.workspace.search", { botId, query: "note" });
    const hits = ["note.md", "out/note.md"].map((path) => ({ path, name: "note.md" }));
    expect(await search()).toEqual({ hits, complete: true });
    swapTop();
    expect(await search()).toEqual({ hits: [], complete: true });
    expect(looking.then.size).toBe(0);
    looking.ino.clear();
    // `out` in it seen with one, then another there with the other.
    const swapOut = () => {
      looking.ino.set(at("out"), first);
      afterLooks(at("out"), 1, () => looking.ino.set(at("out"), second));
    };
    // The page above it leaves `out` out, as an entry that is another when it is looked at again.
    const top = ours[2] as Frame;
    const pageAbove = {
      ...top,
      entries: (top.entries as Frame[]).filter((entry) => entry.path !== "out"),
    };
    expect(pageAbove.entries).toHaveLength((top.entries as Frame[]).length - 1);
    const outSwapped = [ours[0], ours[1], pageAbove, changedFolder, changedFolder, changedFolder];
    for (const [index, [kind, payload]] of asked.entries()) {
      swapOut();
      expect(await read(e.peer, kind, payload)).toEqual(outSwapped[index]);
      looking.then.clear();
      looking.ino.clear();
    }
    swapOut();
    expect(await listed()).toEqual([present[0], ["out/note.md", false, false]]);
    looking.ino.clear();
    // A file opened with one, then another at its path with the other: no bytes of it.
    looking.openIno.set(at("note.md"), first);
    looking.ino.set(at("note.md"), second);
    for (const [kind, payload] of asked.slice(0, 2)) {
      expect(await read(e.peer, kind, payload)).toEqual({ refused: "The file changed." });
    }
    looking.ino.clear();
    looking.openIno.clear();
    // With every inode its own, each is read and listed as before.
    expect(await answers()).toEqual(ours);
    expect(await listed()).toEqual(present);
  });

  it("names a path outside once another takes the bot's folder's name, or another name's, with an inode a number gives alike", () => {
    const parent = realpathSync.native(tempDir("engine-task-files-"));
    const real = join(parent, "real");
    mkdirSync(join(real, "bot"), { recursive: true });
    symlinkSync(real, join(parent, "via"), "junction");
    // The bot's folder through a link to the folder above it, and its other name, with no link.
    const folder = join(parent, "via", "bot");
    const other = join(real, "bot");
    onTestFinished(() => {
      looking.ino.clear();
      looking.then.clear();
    });
    const inside = (path: string) => ({ path, kind: "changed" });
    const outside = (path: string) => ({ path, kind: "changed", outside: true });
    const name = (path: string) => named({ path, kind: "changed" });
    // The folder seen with one as the namer is made, and its other name's walk reaching it.
    // The Windows handle also checks the real index, independently of the stand-in.
    const first = WINDOWS ? lstatSync(folder, { bigint: true }).ino : 10414574138338632n;
    const second = first + 1n;
    looking.ino.set(folder, first);
    looking.ino.set(other, first);
    const named = changeNamer(folder, [other]);
    expect(name(join(folder, "a.md"))).toEqual(inside("a.md"));
    expect(name(join(other, "b.md"))).toEqual(inside("b.md"));
    // The other name's walk reaching a folder with the other.
    looking.ino.set(other, second);
    expect(name(join(other, "b.md"))).toEqual(outside("b.md"));
    expect(name(join(folder, "a.md"))).toEqual(inside("a.md"));
    // Another folder with the other in the folder's place.
    looking.ino.set(folder, second);
    expect(name(join(folder, "a.md"))).toEqual(outside("a.md"));
    // On Windows, the folder named in another case: the same entry, then another with the other.
    const plain = join(real, "plain");
    mkdirSync(plain);
    const plainId = WINDOWS ? lstatSync(plain, { bigint: true }).ino : first;
    looking.ino.set(plain, plainId);
    const cased = changeNamer(plain, []);
    const casedName = () => cased({ path: join(real, "PLAIN", "c.md"), kind: "changed" });
    looking.ino.set(join(real, "PLAIN"), plainId);
    expect(casedName()).toEqual(WINDOWS ? inside("c.md") : outside("c.md"));
    looking.ino.set(join(real, "PLAIN"), plainId + 1n);
    expect(casedName()).toEqual(outside("c.md"));
    // The bot's real ID may fit a number. Use a pair that never does for its parent's two
    // spellings, where the Windows check still starts at the bot's own real ID.
    const large = 10414574138338632n;
    expect(Number(large)).toBe(Number(large + 1n));
    const upper = join(parent, "REAL");
    const byParent = () => cased({ path: join(upper, "plain", "d.md"), kind: "changed" });
    looking.ino.set(real, large);
    looking.ino.set(upper, large);
    expect(byParent()).toEqual(WINDOWS ? inside("d.md") : outside("d.md"));
    looking.ino.set(upper, large + 1n);
    expect(byParent()).toEqual(outside("d.md"));
  });

  it("names a path in the bot's folder by its path there in either name a link to a folder above it gives", () => {
    const parent = tempDir("engine-task-files-");
    const real = join(parent, "real");
    mkdirSync(join(real, "bot"), { recursive: true });
    symlinkSync(real, join(parent, "linked"), "junction");
    const folder = join(parent, "linked", "bot");
    const named = changeNamer(folder, [join(real, "bot")]);
    for (const top of [folder, join(real, "bot")]) {
      expect(named({ path: join(top, "out", "note.md"), kind: "made" })).toEqual({
        path: "out/note.md",
        kind: "made",
      });
    }
  });

  it("tells whether another name of the bot's folder leads to it by the folder its walk reached, and looks nothing up again past the walk", () => {
    const parent = realpathSync.native(tempDir("engine-task-files-"));
    const first = join(parent, "first");
    const second = join(parent, "second");
    const via = join(parent, "via");
    mkdirSync(join(first, "bot"), { recursive: true });
    symlinkSync(first, via, "junction");
    // The bot's folder through a link to the folder above it, and its other name, with no link.
    const folder = join(via, "bot");
    const other = join(first, "bot");
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    // Each folder from a path's root down to the path, as a walk looks at them.
    const down = (path: string): string[] =>
      dirname(path) === path ? [] : [...down(dirname(path)), path];
    const named = changeNamer(folder, [other]);
    const report = (item: string, path: string) => {
      looking.paths = [];
      const { changes } = named.report([{ path, kind: "changed" }], item);
      const looked = looking.paths;
      looking.paths = undefined;
      return { changes, looked };
    };
    // While it leads to the folder: its walk, each folder on the way again, then the path's walk.
    expect(report("i1", join(other, "a.md"))).toEqual({
      changes: [{ path: "a.md", kind: "changed" }],
      looked: [...down(other), ...down(first), folder, join(folder, "a.md"), folder],
    });
    // The folder above the bot's takes another name and the link leads there, so the bot's folder
    // stays the same and nothing is at the other name. Just after the other name's walk finds
    // nothing at `first` and looks at each folder above it again, a link there leads to the folder
    // above the bot's: the walk said where the other name leads.
    (WINDOWS ? rmdirSync : unlinkSync)(via);
    renameSync(first, second);
    symlinkSync(second, via, "junction");
    afterLooks(parent, 2, () => symlinkSync(second, first, "junction"));
    expect(report("i2", join(other, "a.md"))).toEqual({
      changes: [{ path: "a.md", kind: "changed", outside: true }],
      looked: [...down(first), ...down(parent)],
    });
    expect(looking.then.size).toBe(0);
  });

  it("names a path by another name of the bot's folder that leads elsewhere now outside for its item, by any name of the folder, and for no other item or path", () => {
    const parent = realpathSync.native(tempDir("engine-task-files-"));
    const first = join(parent, "first");
    const second = join(parent, "second");
    const via = join(parent, "via");
    mkdirSync(join(first, "bot"), { recursive: true });
    symlinkSync(first, via, "junction");
    const folder = join(via, "bot");
    const other = join(first, "bot");
    const named = changeNamer(folder, [other]);
    // The folder above the bot's takes another name and the link leads there, so the bot's folder
    // stays the same; another folder takes the other name.
    (WINDOWS ? rmdirSync : unlinkSync)(via);
    renameSync(first, second);
    symlinkSync(second, via, "junction");
    mkdirSync(join(first, "bot"), { recursive: true });
    const report = (item: string, ...paths: string[]) =>
      named.report(
        paths.map((path) => ({ path, kind: "changed" })),
        item,
      ).changes;
    const inside = (path: string) => ({ path, kind: "changed" });
    const outside = (path: string) => ({ path: basename(path), kind: "changed", outside: true });
    // An item that gave a path by the other name gives it by the bot's folder outside too, in
    // another case on Windows, and alone.
    expect(report("i1", join(other, "out", "a.md"))).toEqual([outside("a.md")]);
    expect(report("i1", join(folder, "out", "a.md"))).toEqual([outside("a.md")]);
    expect(report("i1", join(folder, "OUT", "a.md"))).toEqual([
      WINDOWS ? outside("a.md") : inside("OUT/a.md"),
    ]);
    expect(named({ path: join(folder, "out", "a.md"), kind: "changed" }, "i1")).toEqual(
      outside("a.md"),
    );
    // So in one report, in either order.
    expect(report("i2", join(folder, "b.md"), join(other, "b.md"))).toEqual([
      outside("b.md"),
      outside("b.md"),
    ]);
    expect(report("i3", join(other, "c.md"), join(folder, "c.md"))).toEqual([
      outside("c.md"),
      outside("c.md"),
    ]);
    // Not for another item, nor another path of the item that gave it, nor a path that only has
    // the same name, elsewhere or beside the other name.
    expect(report("i4", join(folder, "out", "a.md"))).toEqual([inside("out/a.md")]);
    expect(report("i1", join(folder, "a.md"), join(folder, "b.md"))).toEqual([
      inside("a.md"),
      inside("b.md"),
    ]);
    const elsewhere = [join(parent, "d.md"), join(first, "d.md"), join(second, "bot", "d.md")];
    expect(report("i5", ...elsewhere)).toEqual(elsewhere.map(outside));
    expect(report("i5", join(folder, "d.md"))).toEqual([inside("d.md")]);
    // Items that give paths by it fill what the session keeps, as through a link; past it, every
    // path is outside.
    const long = "i".repeat(LINKED_PATH_CHARS / 4);
    for (const n of [1, 2, 3])
      expect(report(`${long}${n}`, join(other, "e.md"))).toEqual([outside("e.md")]);
    expect(report("i6", join(folder, "plain.md"))).toEqual([inside("plain.md")]);
    expect(report(`${long}4`, join(other, "e.md"))).toEqual([outside("e.md")]);
    expect(report("i6", join(folder, "plain.md"))).toEqual([outside("plain.md")]);
  });

  it("refuses a hard link as no plain file before it opens it, on each read, while its other name is held open too", () => {
    const folder = realpathSync.native(tempDir("engine-task-files-"));
    const away = tempDir("engine-task-files-away-");
    const secret = join(away, "secret.txt");
    writeFileSync(secret, "not the bot's");
    linkSync(secret, join(folder, "hard.txt"));
    writeFileSync(join(folder, "plain.txt"), NOTES);
    const folders = walk(folder, [], false) as Folder[];
    const reads = (name: string) => [
      () => readPiece(folders, name, 0, 64, 1024)?.bytes,
      () => readBytes(folders, name, 1024)?.bytes,
    ];
    const notPlain = expect.objectContaining({ code: "invalid", message: "not a plain file" });
    onTestFinished(() => void (looking.opened = undefined));
    const opened = (run: () => void): string[] => {
      looking.opened = [];
      run();
      const paths = looking.opened;
      looking.opened = undefined;
      return paths;
    };
    expect(
      opened(() => reads("hard.txt").forEach((read) => expect(read).toThrow(notPlain))),
    ).toEqual([]);
    // A plain file is opened once a read.
    expect(
      opened(() =>
        reads("plain.txt").forEach((read) => expect(new TextDecoder().decode(read())).toBe(NOTES)),
      ),
    ).toEqual([join(folder, "plain.txt"), join(folder, "plain.txt")]);
    if (!WINDOWS) return;
    // On Windows a handle that shares nothing on the other name keeps the hard link from opening.
    const held = openSync(secret, constants.O_RDONLY | 0x10000000);
    try {
      expect(() => readFileSync(join(folder, "hard.txt"))).toThrow(
        expect.objectContaining({ code: "EBUSY" }),
      );
      expect(
        opened(() => reads("hard.txt").forEach((read) => expect(read).toThrow(notPlain))),
      ).toEqual([]);
    } finally {
      closeSync(held);
    }
  });

  it("names a change outside in its title, detail and list when another folder takes the bot's folder's place as its program starts there", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A real folder with the bot's own files, and another file at the path the agent reports.
    const other = join(tempDir("engine-task-files-other-"), "other");
    mkdirSync(join(other, "out"), { recursive: true });
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile()) copyFileSync(join(folder, entry.name), join(other, entry.name));
    }
    writeFileSync(join(other, "out", "note.md"), "not the bot's");
    let moved = false;
    e.plan((cwd) => {
      if (!moved) {
        moved = true;
        renameSync(folder, join(tempDir("engine-task-files-aside-"), "aside"));
        renameSync(other, folder);
      }
      const path = join(cwd, "out", "note.md");
      return [
        [
          {
            type: "work",
            id: "w1",
            kind: "file_change",
            title: "Edit",
            status: "completed",
            changes: [{ path, kind: "changed" }],
            detail: `Kept ${path}.`,
          },
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    expect(moved).toBe(true);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect(
      (shown.items as Frame[])
        .filter((item) => item.kind === "file_change")
        .map((item) => [item.title, item.detail]),
    ).toEqual([["note.md", "Kept note.md."]]);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([["note.md", true, false]]);
    expect(await read(e.peer, "task.files.file", { taskId, path: "out/note.md" })).toEqual({
      refused: "That file is not one the task changed.",
    });
  });

  it("never lists or reads as the one changed a file that takes the place of one reached through a link, when a folder above the link changed as the change was named", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "note.md"), "not the bot's");
    const at = (...parts: string[]) => join(folder, ...parts);
    mkdirSync(at("d"));
    symlinkSync(away, at("d", "link"), "junction");
    // Just after the change is looked at as far as the link, the folder above it is put aside for
    // another.
    onTestFinished(() => looking.then.clear());
    looking.then.set(at("d", "link"), () => {
      renameSync(at("d"), at("d-aside"));
      mkdirSync(at("d"));
    });
    e.plan((cwd) => [
      [changed("w1", [{ path: join(cwd, "d", "link", "note.md"), kind: "changed" }])],
    ]);
    await turn(e.peer, taskId, 1);
    expect(looking.then.size).toBe(0);
    // The bot's own folder and file take the link's place.
    mkdirSync(at("d", "link"));
    writeFileSync(at("d", "link", "note.md"), "the bot's own");
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([["note.md", true, false]]);
    expect(await read(e.peer, "task.files.file", { taskId, path: "d/link/note.md" })).toEqual({
      refused: "That file is not one the task changed.",
    });
  });

  it("says the same of a path in a file change's title, detail and list, and never reads a file that takes the place of one another spelling in its report reached through a link", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const at = (...parts: string[]) => join(folder, ...parts);
    const names = ["linked", "moved", "late"];
    for (const name of names) {
      mkdirSync(at(name));
      writeFileSync(at(name, "note.md"), NOTES);
    }
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "note.md"), "not the bot's");
    const other = join(tempDir("engine-task-files-other-"), "other");
    mkdirSync(other);
    writeFileSync(join(other, "note.md"), "not the bot's");
    const aside = (name: string) => renameSync(at(name), at(`${name}-aside`));
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    // A link takes a folder's place just after the first spelling's walk ends, a folder moved in
    // as the second's begins, and a link just after the walk of an item's only spelling ends.
    afterLooks(at("linked"), 2, () => {
      aside("linked");
      symlinkSync(away, at("linked"), "junction");
    });
    afterLooks(at("moved"), 3, () => {
      aside("moved");
      renameSync(other, at("moved"));
    });
    afterLooks(at("late"), 2, () => {
      aside("late");
      symlinkSync(away, at("late"), "junction");
    });
    e.plan((cwd) => {
      const work = (id: string, name: string, paths: string[]): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: "Edit",
        status: "completed",
        changes: paths.map((path) => ({ path, kind: "changed" })),
        detail: `Kept ${join(cwd, name, "note.md")}.`,
      });
      const plain = (name: string) => join(cwd, name, "note.md");
      const spelled = (name: string) => [name, ".", "note.md"].join(sep);
      return [
        [
          work("w1", "linked", [plain("linked"), plain("linked"), spelled("linked")]),
          work("w2", "moved", [plain("moved"), spelled("moved")]),
          work("w3", "late", [plain("late")]),
        ],
      ];
    });
    looking.paths = [];
    await turn(e.peer, taskId, 1);
    const tops = names.map((name) => at(name));
    const looked = looking.paths.filter((path) =>
      tops.some((top) => path === top || path.startsWith(`${top}${sep}`)),
    );
    looking.paths = undefined;
    expect(looking.then.size).toBe(0);
    // One walk for each path as it is written, and none for the detail.
    expect(looked).toEqual([
      ...[at("linked"), at("linked", "note.md"), at("linked"), at("linked")],
      ...[at("moved"), at("moved", "note.md"), at("moved")],
      ...[at("moved"), at("moved", "note.md"), at("moved")],
      ...[at("late"), at("late", "note.md"), at("late")],
    ]);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect(
      (shown.items as Frame[]).map((item) => [item.id, item.title, item.detail ?? null]),
    ).toEqual([
      ["w1", "note.md, note.md, note.md", "Kept note.md."],
      ["w2", "note.md, note.md", "Kept note.md."],
      ["w3", "late/note.md", "Kept late/note.md."],
    ]);
    // The bot's own folders and files take the links' places; the folder moved in stays. The link
    // that came only once its item's walk ended was never seen, so a read goes by the folder then.
    for (const name of ["linked", "late"]) {
      (WINDOWS ? rmdirSync : unlinkSync)(at(name));
      mkdirSync(at(name));
      writeFileSync(at(name, "note.md"), "the bot's own");
    }
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["late/note.md", false, true],
      ["note.md", true, false],
    ]);
    for (const name of ["linked", "moved"]) {
      expect(await read(e.peer, "task.files.file", { taskId, path: `${name}/note.md` })).toEqual({
        refused: "That file is not one the task changed.",
      });
    }
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT payload_json FROM events WHERE kind = 'item.changed'")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Frame);
    const rows = db.prepare("SELECT path, outside FROM task_changes ORDER BY id").all();
    db.close();
    const outside = { path: "note.md", kind: "changed", outside: true };
    expect(events.map((event) => [event.itemId, event.changes, event.changesTotal])).toEqual([
      ["w1", [outside, outside, outside], 3],
      ["w2", [outside, outside], 2],
      ["w3", [{ path: "late/note.md", kind: "changed" }], 1],
    ]);
    expect(rows.map((row) => [row.path, row.outside])).toEqual([
      ["note.md", 1],
      ["late/note.md", 0],
    ]);
  });

  it("keeps a path an item reported through a link outside for that item once the link is gone, and for no other item", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "note.md"), "not the bot's");
    symlinkSync(away, join(folder, "junction"), "junction");
    e.plan((cwd) => {
      const work = (
        id: string,
        status: WorkItemStatus,
        changes: ChangedFile[],
        detail?: string,
      ): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: "Edit",
        status,
        changes,
        ...(detail !== undefined && { detail }),
      });
      const through = join(cwd, "junction", "note.md");
      const plain: ChangedFile = { path: join(cwd, "plain.md"), kind: "made" };
      return [
        [
          // Reported through the link while the item runs, and completed once the link is gone,
          // spelled as a path in the bot's folder, with a reason that goes on past it.
          work("w1", "running", [{ path: through, kind: "changed" }, plain]),
          { type: "ask", id: "q1", kind: "question", prompt: "Go on?" },
          work(
            "w1",
            "completed",
            [{ path: join("junction", "note.md"), kind: "changed" }, plain],
            `${join("junction", "note.md")}, Vx2 Private Draft`,
          ),
          // Another item reports the same path only once the link is gone.
          work(
            "w2",
            "completed",
            [{ path: through, kind: "changed" }],
            `Kept ${through}, so stopped.`,
          ),
        ],
      ];
    });
    await command(e.peer, "message.send", { taskId, text: "Go" });
    const asked = await shownWhen(e.peer, taskId, (shown) =>
      (shown.requests as Frame[]).some((request) => request.status === "open"),
    );
    // The link goes, and the bot's own folder takes its name, before the item completes.
    (WINDOWS ? rmdirSync : unlinkSync)(join(folder, "junction"));
    mkdirSync(join(folder, "junction"));
    writeFileSync(join(folder, "junction", "note.md"), NOTES);
    const turnId = (asked.turns as Frame[])[0]?.id;
    await command(e.peer, "request.answer", { turnId, requestId: "q1", answer: { text: "Yes" } });
    const shown = await shownWhen(e.peer, taskId, (each) =>
      (each.turns as Frame[]).every((one) => one.status === "finished"),
    );
    expect(
      (shown.items as Frame[]).map((item) => [item.id, item.title, item.detail ?? null]),
    ).toEqual([
      ["w1", "note.md, plain.md", DETAIL_PATH_LINE],
      ["w2", "junction/note.md", "Kept junction/note.md, so stopped."],
    ]);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["junction/note.md", false, true],
      ["plain.md", false, false],
      ["note.md", true, false],
    ]);
    // Only the other item's path is read, and only as the bot's folder now holds it.
    expect((await readAll(e.peer, taskId, "junction/note.md", 1024)).bytes).toBe(NOTES);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) expect(text).not.toContain("Vx2");
  });

  it("goes with its task, and reads as gone with its bot", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const doomed = await newTask(e.peer, botId);
    writeFileSync(join(folder, "notes.md"), NOTES);
    e.plan(() => [[changed("w1", [{ path: "notes.md", kind: "made" }])]]);
    await turn(e.peer, taskId, 1);
    await turn(e.peer, doomed, 1);
    expect(await command(e.peer, "task.delete", { taskId: doomed })).toMatchObject({ ok: true });
    expect(await read(e.peer, "task.files", { taskId: doomed })).toEqual({
      refused: "No such task.",
    });

    await command(e.peer, "bot.remove", { botId });
    await shell(e.peer, (frame) =>
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "removed"),
    );
    expect(await files(e.peer, taskId)).toMatchObject([
      { path: "notes.md", present: false, size: null },
    ]);
    expect(await read(e.peer, "task.files.file", { taskId, path: "notes.md" })).toEqual({
      refused: "No such bot.",
    });
    expect(await read(e.peer, "bot.workspace", { botId })).toEqual({ refused: "No such bot." });

    await command(e.peer, "bot.purge", { botId });
    await shell(e.peer, (frame) => !(frame.bots as Frame[]).some((bot) => bot.id === botId));
    expect(await read(e.peer, "task.files", { taskId })).toEqual({ refused: "No such task." });
  });

  it("gives its list to a caller that may read, and the bot's folder only to one that may operate", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "notes.md"), NOTES);
    e.plan(() => [[changed("w1", [{ path: "notes.md", kind: "made" }])]]);
    await turn(e.peer, taskId, 1);
    onTestFinished(() => void (scopes.only = null));
    const asked: [string, Frame][] = [
      ["task.files", { taskId }],
      ["task.files.file", { taskId, path: "notes.md" }],
      ["bot.workspace", { botId }],
      ["bot.workspace.file", { botId, path: "notes.md" }],
    ];
    const answers = async (given: string[]) => {
      scopes.only = given;
      const peer = await connect(e.started.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: given });
      const answered: Frame[] = [];
      for (const [kind, payload] of asked) answered.push(await read(peer, kind, payload));
      return answered;
    };
    const [list, ...opened] = await answers(["read"]);
    // The list is names and what happened to each: no bytes and no path outside the bot's folder.
    expect(list).toEqual({
      files: [
        {
          path: "notes.md",
          name: "notes.md",
          outside: false,
          change: "made",
          at: expect.any(Number),
          turnId: expect.any(String),
          present: true,
          size: NOTES.length,
        },
      ],
      next: null,
      complete: true,
    });
    expect(opened).toEqual([
      { refused: "not allowed" },
      { refused: "not allowed" },
      { refused: "not allowed" },
    ]);
    const all = await answers(["read", "operate"]);
    expect(all.map((answer) => answer.refused)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("names a changed file only by its shown name in the bot's folder, whatever the agent called it", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A made-up person's home, outside the engine's.
    const person = join("/", "home", "someone", "notes.md");
    const step = (
      id: string,
      title: string,
      status: WorkItemStatus,
      changes?: ChangedFile[],
      detail?: string,
    ): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title,
      status,
      ...(changes && { changes }),
      ...(detail !== undefined && { detail }),
    });
    e.plan((cwd) => [
      [
        // As one agent reports: a write that failed, an edit held for review, a path elsewhere.
        step("c1", join(cwd, "draft.md"), "running", [
          { path: join(cwd, "draft.md"), kind: "changed" },
        ]),
        step(
          "c1",
          join(cwd, "draft.md"),
          "failed",
          [{ path: join(cwd, "draft.md"), kind: "changed", applied: false }],
          `File has not been read yet: ${join(cwd, "draft.md")}`,
        ),
        step("c2", join(cwd, "held.md"), "completed", [
          { path: join(cwd, "held.md"), kind: "changed", applied: false },
        ]),
        step("c3", person, "completed", [{ path: person, kind: "changed" }]),
        // Names with a control character and invisible ones are kept, and shown cleaned.
        step("c4", join(cwd, "bell\u0007.md"), "completed", [
          { path: join(cwd, "bell\u0007.md"), kind: "made" },
          { path: join(cwd, "a\u200bb\ufeff\u2060\u00ad\u{e0041}.md"), kind: "made" },
        ]),
        // Every path dropped, and no changes at all: a plain title.
        step("c5", join(cwd, "x\u0000y"), "completed", [
          { path: join(cwd, "x\u0000y"), kind: "made" },
        ]),
        step("c6", join(cwd, "raw.md"), "completed"),
        // As the other agent reports: one declined patch over two files.
        step("x1", `${join(cwd, "a.md")}, ${person}`, "failed", [
          { path: join(cwd, "a.md"), kind: "made", applied: false },
          { path: person, kind: "changed", applied: false },
        ]),
        // A path it did not report: where it ends cannot be told, so no part of the reason is kept.
        step(
          "c7",
          join(cwd, "copy.md"),
          "failed",
          [{ path: join(cwd, "copy.md"), kind: "made", applied: false }],
          `Kept ${join(cwd, "copy.md")} at ${join(e.home, "copy.md")} and ${person}`,
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.id, item.status, item.title])).toEqual([
      ["c1", "failed", "draft.md"],
      ["c2", "completed", "held.md"],
      ["c3", "completed", "notes.md"],
      ["c4", "completed", "bell\ufffd.md, a\ufffdb\ufffd\ufffd\ufffd\ufffd.md"],
      ["c5", "completed", "File change"],
      ["c6", "completed", "File change"],
      ["x1", "failed", "a.md, notes.md"],
      ["c7", "failed", "copy.md"],
    ]);
    expect(items[0]?.detail).toBe("File has not been read yet: draft.md");
    expect(items.at(-1)?.detail).toBe(DETAIL_PATH_LINE);
    // Each item keeps the changes its last event carried, named as the list names them.
    expect(items.map((item) => item.changes)).toEqual([
      [{ path: "draft.md", kind: "changed", applied: false }],
      [{ path: "held.md", kind: "changed", applied: false }],
      [{ path: "notes.md", kind: "changed", outside: true }],
      [
        { path: "bell\u0007.md", kind: "made" },
        { path: "a\u200bb\ufeff\u2060\u00ad\u{e0041}.md", kind: "made" },
      ],
      [],
      undefined,
      [
        { path: "a.md", kind: "made", applied: false },
        { path: "notes.md", kind: "changed", outside: true, applied: false },
      ],
      [{ path: "copy.md", kind: "made", applied: false }],
    ]);
    for (const item of items)
      expect(`${item.title}${item.detail ?? ""}`).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    // Only what happened is listed; each with its exact path, and a name to show.
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.name, file.outside]),
    ).toEqual([
      ["a\u200bb\ufeff\u2060\u00ad\u{e0041}.md", "a\ufffdb\ufffd\ufffd\ufffd\ufffd.md", false],
      ["bell\u0007.md", "bell\ufffd.md", false],
      ["notes.md", "notes.md", true],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db
        .prepare("SELECT title || detail_json || COALESCE(changes_json, '') AS text FROM items")
        .all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) {
      for (const path of [
        e.home,
        realpathSync(e.home),
        realpathSync.native(e.home),
        join("/", "home", "someone"),
      ]) {
        expect(holdsPath(text, path), text).toBe(false);
      }
    }
  });

  it("keeps no part of a path that only begins with the bot's folder or a path it reported", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A made-up path elsewhere, reported; the names that go on past it are marks found nowhere else.
    const jane = join("/", "home", "someone", "Jane");
    const failed = (id: string, path: string, detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: path,
      status: "failed",
      changes: [{ path, kind: "changed", applied: false }],
      detail,
    });
    e.plan((cwd) => [
      [
        // Each path it reported, and the bot's folder, where it plainly ends.
        failed("c1", join(cwd, "a.md"), `Not read: "${join(cwd, "a.md")}", in ${cwd}.`),
        // A folder beside the bot's, and a path beside the one reported, past a space.
        failed("c2", join(cwd, "b.md"), `Kept b.md in "${cwd} Rt6 Sibling"`),
        failed("c3", jane, `Not read: ${jane} Gf8 Doe`),
        // The same past a mark and a space, as a name can hold them.
        failed("c4", join(cwd, "c.md"), `Kept c.md in "${cwd}, Kp3 Sibling"`),
        failed("c5", jane, `Not read: ${jane}. Hd5 Doe`),
        failed("c6", jane, `Not read: (${jane}) Hd5 Doe`),
        // A longer name past a path in the bot's folder is in it too; any path ends at the end of
        // the text or of a line.
        failed("c7", join(cwd, "d.md"), `Not read: ${join(cwd, "d.md")}, so stopped.`),
        failed("c8", jane, `Not read: ${jane}.\nTried once.`),
        // A separator in a hunk's count is no path's; a path of digits alone still is one.
        failed("c9", join(cwd, "e.md"), `Hunk 1/2 failed: ${join(cwd, "e.md")}`),
        failed("c10", join(cwd, "f.md"), `Hunk 2/2 failed, kept at ${join("/", "20", "26")}`),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.title, item.detail])).toEqual([
      ["a.md", 'Not read: "a.md", in .'],
      ["b.md", DETAIL_PATH_LINE],
      ["Jane", DETAIL_PATH_LINE],
      ["c.md", DETAIL_PATH_LINE],
      ["Jane", DETAIL_PATH_LINE],
      ["Jane", DETAIL_PATH_LINE],
      ["d.md", "Not read: d.md, so stopped."],
      ["Jane", "Not read: Jane. Tried once."],
      ["e.md", "Hunk 1/2 failed: e.md"],
      ["f.md", DETAIL_PATH_LINE],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) {
      expect(text).not.toMatch(/Rt6|Gf8|Kp3|Hd5/);
      for (const path of [e.home, join("/", "home", "someone")]) {
        expect(holdsPath(text, path), text).toBe(false);
      }
    }
  });

  it("keeps no part of a path of digits that goes on past the bot's folder, as through a junction", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A junction named in digits to a folder outside, whose names are digits found nowhere else.
    const away = tempDir("engine-task-files-away-");
    mkdirSync(join(away, "7319051"));
    writeFileSync(join(away, "7319051", "8264058"), "not the bot's");
    symlinkSync(away, join(folder, "5550123"), "junction");
    const failed = (id: string, path: string, detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: path,
      status: "failed",
      changes: [{ path, kind: "changed", applied: false }],
      detail,
    });
    e.plan((cwd) => [
      [
        // Each with the separator the system gives, and on Windows with `/` too.
        ...[sep, "/"].flatMap((s, n) => {
          const at = (...parts: string[]) => [cwd.replaceAll(sep, s), ...parts].join(s);
          const deep = at("5550123", "7319051", "8264058");
          return [
            // Reported through the junction, and going on past a mark.
            failed(`d${n}a`, deep, `Kept ${deep}, so stopped.`),
            // Not reported, and plain prose once the bot's folder is taken out.
            failed(`d${n}b`, at("b.md"), `Hunk ${at("5550123", "7319051")} failed`),
            // A longer name past a path in the bot's folder, going on into one of digits.
            failed(`d${n}c`, at("c.md"), `Kept ${at("c.md")}, 5550123${s}7319051 left`),
            // Digits on each side of the bot's folder, a hunk's count only once it is taken out.
            failed(`d${n}d`, at("d.md"), `Hunk 5550123${s}${at("7319051")} failed`),
            // A hunk's count before a path it reported is kept.
            failed(`d${n}e`, at("e.md"), `Hunk 1/2 failed: ${at("e.md")}`),
            // The path through the junction from the bot's folder, with no folder before it.
            failed(`d${n}f`, at("f.md"), `Kept 5550123${s}7319051${s}8264058`),
          ];
        }),
        // A hunk's count alone, or past where a path surely ends, is no path's.
        failed("d2", join(cwd, "g.md"), "Hunk 1/2 failed"),
        failed("d3", join(cwd, "h.md"), `Not read: ${join(cwd, "h.md")}\nHunk 1/2 failed`),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.title, item.detail])).toEqual([
      ...[sep, "/"].flatMap(() => [
        ["8264058", DETAIL_PATH_LINE],
        ["b.md", DETAIL_PATH_LINE],
        ["c.md", DETAIL_PATH_LINE],
        ["d.md", DETAIL_PATH_LINE],
        ["e.md", "Hunk 1/2 failed: e.md"],
        ["f.md", DETAIL_PATH_LINE],
      ]),
      ["g.md", "Hunk 1/2 failed"],
      ["h.md", "Not read: h.md Hunk 1/2 failed"],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) {
      expect(text).not.toContain("7319051");
      expect(holdsPath(text, e.home), text).toBe(false);
    }
  });

  it("keeps a hunk's count in a file change's detail, and no other path of digits, as through a junction", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A junction named in digits to a folder outside, whose names are digits found nowhere else.
    const away = tempDir("engine-task-files-away-");
    mkdirSync(join(away, "7319051"));
    writeFileSync(join(away, "7319051", "8264058"), "not the bot's");
    symlinkSync(away, join(folder, "5550123"), "junction");
    e.plan((cwd) => {
      const failed = (id: string, detail: string): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: join(cwd, "a.md"),
        status: "failed",
        changes: [{ path: join(cwd, "a.md"), kind: "changed", applied: false }],
        detail,
      });
      // The bot's folder on each line, shown as nothing, so that the reading stops in what is shown.
      const lines = `${cwd}\n`.repeat(Math.floor((64_000 - 8) / (cwd.length + 1)));
      return [
        [
          // The path through the junction from the bot's folder, with the separator the system
          // gives and with `/`: alone, past a mark, first, beside a hunk's count, inside other
          // text, with both separators, and as a hunk's count with a third part.
          ...[sep, "/"].flatMap((s, n) => {
            const deep = `5550123${s}7319051`;
            return [
              `Kept ${deep} here`,
              `Kept ${deep}.`,
              `${deep} left`,
              `Kept ${deep}\nHunk 1/2 failed`,
              `Kept ${deep}, Hunk 1/2 failed`,
              `Kept x${deep}y`,
              `Kept (${deep})`,
              `Kept ${deep}${s === "/" ? "\\" : "/"}8264058`,
              `Hunk ${deep}${s}8264058 failed`,
            ].map((detail, m) => failed(`d${n}${m}`, detail));
          }),
          // Digits not after "Hunk", and a count only once the bot's folder is taken out.
          failed("d2", "Kept 1/2 here"),
          failed("d3", `Hunk 1/${join(cwd, "2")} failed`),
          // A count where the reading stops, as it may go on past there.
          failed("d4", `${lines.padEnd(64_000 - 8, "\n")}Hunk 1/23/7319051`),
          // A hunk's count of any size, alone or with another, and before or past a path reported.
          failed("h1", "Hunk 1/2 failed"),
          failed("h2", "Hunk 12/345 failed."),
          failed("h3", "Hunk 1/2 failed, Hunk 2/2 failed"),
          failed("h4", `Hunk 1/2 failed: ${join(cwd, "a.md")}`),
          failed("h5", `Not read: ${join(cwd, "a.md")}\nHunk 10/20 failed`),
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.id, item.detail])).toEqual([
      ...[0, 1].flatMap((n) =>
        Array.from({ length: 9 }, (_, m) => [`d${n}${m}`, DETAIL_PATH_LINE]),
      ),
      ["d2", DETAIL_PATH_LINE],
      ["d3", DETAIL_PATH_LINE],
      ["d4", DETAIL_PATH_LINE],
      ["h1", "Hunk 1/2 failed"],
      ["h2", "Hunk 12/345 failed."],
      ["h3", "Hunk 1/2 failed, Hunk 2/2 failed"],
      ["h4", "Hunk 1/2 failed: a.md"],
      ["h5", "Not read: a.md Hunk 10/20 failed"],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) {
      expect(text).not.toMatch(/7319051|8264058|Kept 1\/2|Hunk 1\/2…/);
      expect(holdsPath(text, e.home), text).toBe(false);
    }
  });

  it("takes a path it reported out of a detail only where a whole path begins, never the end of a longer one", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A folder in the bot's folder, and links to a folder outside whose names end in its name.
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "draft.txt, Synthetic Marker.txt"), "not the bot's");
    mkdirSync(join(folder, "out"));
    symlinkSync(away, join(folder, "alternate-out"), "junction");
    symlinkSync(away, join(folder, "alternate out"), "junction");
    const draft = join("out", "draft.txt");
    // A made-up path elsewhere, reported, that a path through a link ends with.
    const jane = join("/", "home", "someone", "Jane");
    const failed = (id: string, path: string, detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: path,
      status: "failed",
      changes: [{ path, kind: "changed", applied: false }],
      detail,
    });
    e.plan(() => [
      [
        // The end of a path through a link, past a name's character or a space, as a name can hold one.
        failed("c1", draft, `Kept alternate-${draft}, Synthetic Marker.txt`),
        failed("c2", draft, `Kept alternate ${draft}, Synthetic Marker.txt`),
        failed("c3", jane, `Kept alternate-out${jane}`),
        // A whole path, where it surely begins, and a hunk's count.
        failed("c4", draft, `${draft}\nHunk 1/2 failed`),
        failed("c5", draft, "Hunk 1/2 failed"),
        failed("c6", jane, `Hunk 2/2 failed: ${jane}`),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.id, item.detail])).toEqual([
      ["c1", DETAIL_PATH_LINE],
      ["c2", DETAIL_PATH_LINE],
      ["c3", DETAIL_PATH_LINE],
      ["c4", "out/draft.txt Hunk 1/2 failed"],
      ["c5", "Hunk 1/2 failed"],
      ["c6", "Hunk 2/2 failed: Jane"],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) {
      expect(text).not.toMatch(/Synthetic Marker|alternate/);
      expect(holdsPath(text, e.home), text).toBe(false);
    }
  });

  it("names a path with a drive in it by its name alone, and keeps no such path", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    mkdirSync(join(folder, "out"));
    e.plan((cwd) => [
      [
        changed("w1", [
          // A drive's path written into one in the bot's folder, relative and in full.
          { path: join("out", "C:", "Users", "ExampleFixture", "draft.txt"), kind: "changed" },
          { path: join(cwd, "out", "D:", "Users", "ExampleFixture", "notes.txt"), kind: "made" },
          // On Windows, a name that may be read as a drive's path is dropped.
          ...(WINDOWS
            ? [{ path: join(cwd, "out", "c:Lm5 Stream.txt"), kind: "made" as const }]
            : []),
          { path: join(cwd, "out", "report.txt"), kind: "made" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect((shown.items as Frame[]).map((item) => item.title)).toEqual([
      "draft.txt, notes.txt, out/report.txt",
    ]);
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.outside])).toEqual([
      ["out/report.txt", false],
      ["notes.txt", true],
      ["draft.txt", true],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
      ...db.prepare("SELECT path AS text FROM task_changes").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) expect(text).not.toMatch(/ExampleFixture|Lm5/);
  });

  it("drops a kept change whose path holds a drive's root, and on Windows one with a part that may be read as a drive", () => {
    // Names other systems take as they are, with no drive's root in them.
    const named = [
      { path: "out/c:draft.txt", kind: "made" },
      { path: "C:", kind: "made", outside: true },
      { path: "out/a:b", kind: "made" },
      { path: "out/x\\C:y", kind: "made" },
    ];
    expect(
      checkedChanges([
        { path: "out/C:/Profiles/ExampleFixture/draft.txt", kind: "changed" },
        { path: "out/a\\C:\\Users\\ExampleFixture\\draft.txt", kind: "made" },
        // A drive's root past a space or another letter in a name, with either separator.
        { path: "out/prefix C:\\Users\\ExampleFixture\\draft.txt", kind: "made" },
        { path: "out/prefix c:/Profiles/ExampleFixture/draft.txt", kind: "made" },
        { path: "prefixC:\\draft.txt", kind: "made", outside: true },
        ...named,
        // A stream's name past a file's, and a colon in a longer name, are kept.
        { path: "out/d.md:hidden/e.md", kind: "made" },
        { path: "out/ab:c.md", kind: "made" },
      ]),
    ).toEqual([
      ...(WINDOWS ? [] : named),
      { path: "out/d.md:hidden/e.md", kind: "made" },
      { path: "out/ab:c.md", kind: "made" },
    ]);
  });

  it("names a path with a drive's root written into one of its names by its name alone, and keeps no such path", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    mkdirSync(join(folder, "out"));
    e.plan((cwd) => [
      [
        changed("w1", [
          // Past a space in a name, with either separator, relative and in full. Elsewhere a
          // `\` is part of the name, and such a name is dropped.
          { path: "out/prefix C:\\Users\\ExampleFixture\\back.txt", kind: "made" },
          { path: "out/prefix C:/Profiles/ExampleFixture/slash.txt", kind: "made" },
          { path: `${cwd}/out/prefix c:\\Users\\ExampleFixture\\full-back.txt`, kind: "made" },
          { path: `${cwd}/out/prefix c:/Profiles/ExampleFixture/full-slash.txt`, kind: "made" },
          // Undone again on the way, and right past a letter.
          { path: "out/prefix C:\\Users\\ExampleFixture\\..\\..\\..\\undone.txt", kind: "made" },
          { path: "out/prefixC:/Profiles/ExampleFixture/glued.txt", kind: "made" },
          // A path in the bot's folder from a drive's top is its own.
          { path: join(cwd, "out", "kept.txt"), kind: "made" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const names = WINDOWS
      ? ["back.txt", "slash.txt", "full-back.txt", "full-slash.txt", "undone.txt", "glued.txt"]
      : ["slash.txt", "full-slash.txt", "glued.txt"];
    expect((shown.items as Frame[]).map((item) => item.title)).toEqual([
      `${names.slice(0, 3).join(", ")} and ${names.length - 2} more`,
    ]);
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.outside])).toEqual([
      ["out/kept.txt", false],
      ...names.toReversed().map((name) => [name, true]),
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
      ...db.prepare("SELECT path AS text FROM task_changes").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) expect(text).not.toMatch(/ExampleFixture/);
  });

  it("names a network path by its name alone on Windows, and keeps none on POSIX, where its `\\` is part of a name, nor shows a reason that names one", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    mkdirSync(join(folder, "out"));
    const network = "\\\\example-host\\share\\Users\\ExampleFixture\\network.md";
    e.plan((cwd) => [
      [
        changed("w1", [
          // With `\` alone, and begun with a `/`, as Windows reads either.
          { path: network, kind: "changed" },
          { path: "/\\example-host/share/Profiles/ExampleFixture/mixed.md", kind: "made" },
          { path: join(cwd, "out", "plain.md"), kind: "made" },
        ]),
        {
          type: "work",
          id: "w2",
          kind: "file_change",
          title: "Edit",
          status: "failed",
          changes: [{ path: network, kind: "changed", applied: false }],
          detail: `Could not write ${network} as asked`,
        },
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const names = WINDOWS ? ["network.md", "mixed.md"] : ["mixed.md"];
    expect((shown.items as Frame[]).map((item) => [item.title, item.detail])).toEqual([
      [[...names, "out/plain.md"].join(", "), null],
      [WINDOWS ? "network.md" : "File change", DETAIL_PATH_LINE],
    ]);
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.outside])).toEqual([
      ["out/plain.md", false],
      ...names.toReversed().map((name) => [name, true]),
    ]);
    // A kept change with one is dropped too, and a `\` that begins no root is kept.
    expect(
      checkedChanges([
        { path: "out/\\\\example-host\\share\\a.md", kind: "made" },
        { path: "out/\\b.md", kind: "made" },
        { path: "\\\\example-host", kind: "made", outside: true },
        { path: "out/x\\y.md", kind: "made" },
      ]),
    ).toEqual([{ path: "out/x\\y.md", kind: "made" }]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
      ...db.prepare("SELECT path AS text FROM task_changes").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged])
      expect(text).not.toMatch(/ExampleFixture|example-host/);
  });

  it("keeps a name with a colon in the bot's folder and in a reason as it is, but on Windows, where it may be read as a drive", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const named = ["out/a:b", "out/c:notes.md", "out/C:"];
    e.plan(() => [
      [
        changed("w1", [
          ...named.map((path) => ({ path, kind: "made" as const })),
          // A drive's root in it is another's path.
          { path: "out/a:/rooted.md", kind: "made" },
        ]),
        // Such names in a reason.
        {
          type: "work",
          id: "w2",
          kind: "file_change",
          title: "Edit",
          status: "failed",
          changes: [{ path: "out/a:b", kind: "changed", applied: false }],
          detail: "Kept a:b and c:notes.md",
        },
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const reason = (shown.items as Frame[]).find((item) => item.id === "w2");
    expect([reason?.title, reason?.detail]).toEqual(
      WINDOWS ? ["File change", DETAIL_PATH_LINE] : ["out/a:b", "Kept a:b and c:notes.md"],
    );
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.outside])).toEqual([
      ["rooted.md", true],
      ...(WINDOWS ? [] : named.toReversed().map((path) => [path, false])),
    ]);
    // A byte read takes no name with a colon.
    for (const path of named) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual({
        refused: WINDOWS
          ? "That file is not one the task changed."
          : "Not a path inside the bot's folder.",
      });
    }
  });

  it("keeps an item's path through a link outside for that item, within what a session keeps", () => {
    const folder = tempDir("engine-task-files-");
    const away = tempDir("engine-task-files-away-");
    symlinkSync(away, join(folder, "junction"), "junction");
    symlinkSync(away, join(folder, "link"), "junction");
    const named = changeNamer(folder, []);
    // Whether the path of `parts` in the folder, as written, is named outside.
    const outside = (parts: string[], item?: string) =>
      named({ path: [folder, ...parts].join(sep), kind: "changed" }, item)?.outside === true;
    expect(outside(["junction", "a.md"], "i1")).toBe(true);
    (WINDOWS ? rmdirSync : unlinkSync)(join(folder, "junction"));
    mkdirSync(join(folder, "junction"));
    // Outside for the item that reported it through the link, in another spelling too, and on
    // Windows in another case; inside for another path, another item, and none.
    expect(outside(["junction", "a.md"], "i1")).toBe(true);
    expect(outside([".", "junction", "x", "..", "a.md"], "i1")).toBe(true);
    expect(outside(["JUNCTION", "a.md"], "i1")).toBe(WINDOWS);
    // On Windows a stream, or a period or a space at the end of a part, may name the same entry, so
    // such a path is outside for any item, and for the item that gave it in the plain spelling
    // too; elsewhere each is another name.
    const spelled = [
      ["junction.", "a.md"],
      ["junction ", "a.md. "],
      ["junction", "a.md::$DATA"],
      ["junction::$INDEX_ALLOCATION", "a.md:hidden"],
    ];
    for (const parts of spelled) {
      expect(outside(parts, "i1")).toBe(WINDOWS);
      expect(outside(parts, "spelled")).toBe(WINDOWS);
      expect(outside(parts)).toBe(WINDOWS);
    }
    expect(outside(["junction", "a.md"], "spelled")).toBe(WINDOWS);
    expect(outside(["junction", "b.md"], "spelled")).toBe(false);
    expect(outside(["junction", "b.md"], "i1")).toBe(false);
    expect(outside(["junction", "a.md"], "i2")).toBe(false);
    expect(outside(["junction", "a.md"])).toBe(false);
    // Items that report paths through a link fill what the session keeps; past it, every path is
    // outside.
    const long = "i".repeat(LINKED_PATH_CHARS / 4);
    for (const n of [1, 2, 3]) expect(outside(["link", "a.md"], `${long}${n}`)).toBe(true);
    expect(outside(["plain.md"], "i3")).toBe(false);
    expect(outside(["link", "a.md"], `${long}4`)).toBe(true);
    expect(outside(["plain.md"], "i3")).toBe(true);
    expect(outside(["plain.md"])).toBe(true);
  });

  it("keeps an item's path through a link outside for that item in either spelling of a short (8.3) name on Windows", () => {
    const folder = tempDir("engine-task-files-");
    const away = tempDir("engine-task-files-away-");
    // Two links, one by a long name and one by a name shaped as a short one.
    symlinkSync(away, join(folder, "a-long-junction"), "junction");
    symlinkSync(away, join(folder, "ALONGS~1"), "junction");
    const named = changeNamer(folder, []);
    const outside = (parts: string[], item?: string) =>
      named({ path: [folder, ...parts].join(sep), kind: "changed" }, item)?.outside === true;
    expect(outside(["a-long-junction", "a-long-note.md"], "i1")).toBe(true);
    expect(outside(["ALONGS~1", "note.md"], "i2")).toBe(true);
    // The links go, and the bot's own folders take their names.
    for (const name of ["a-long-junction", "ALONGS~1"]) {
      (WINDOWS ? rmdirSync : unlinkSync)(join(folder, name));
      mkdirSync(join(folder, name));
    }
    // On Windows a short name may be the other's: outside for the item, whichever it gave first.
    expect(outside(["ALONGJ~1", "a-long-note.md"], "i1")).toBe(WINDOWS);
    expect(outside(["a-long-junction", "ALONGN~1.MD"], "i1")).toBe(WINDOWS);
    expect(outside(["ALONGJ~1", "ALONGN~1.MD"], "i1")).toBe(WINDOWS);
    expect(outside(["a-long-short", "note.md"], "i2")).toBe(WINDOWS);
    expect(outside(["ALONGS~1", "NOTE.MD"], "i2")).toBe(WINDOWS);
    // With a stream, or periods and spaces, at the end of a short name too.
    expect(outside(["ALONGJ~1. ", "ALONGN~1.MD::$DATA"], "i1")).toBe(WINDOWS);
    // Not for another name, depth or item.
    expect(outside(["ALONGJ~1", "other.md"], "i1")).toBe(false);
    expect(outside(["other", "ALONGN~1.MD"], "i1")).toBe(false);
    expect(outside(["a-long-short", "other.md"], "i2")).toBe(false);
    expect(outside(["ALONGJ~1"], "i1")).toBe(false);
    expect(outside(["ALONGJ~1", "x", "a-long-note.md"], "i1")).toBe(false);
    expect(outside(["ALONGJ~1", "a-long-note.md"], "i2")).toBe(false);
    expect(outside(["ALONGJ~1", "a-long-note.md"])).toBe(false);
  });

  it("names a path whose `..` takes back a link outside on POSIX, where the system goes through the link, and looks at nothing past the link or above the folder", () => {
    const folder = tempDir("engine-task-files-");
    const away = tempDir("engine-task-files-away-");
    mkdirSync(join(away, "sub"));
    writeFileSync(join(away, "draft.txt"), "not the bot's");
    writeFileSync(join(folder, "draft.txt"), "the bot's own");
    mkdirSync(join(folder, "plain"));
    // A link to a folder outside (a junction on Windows).
    symlinkSync(join(away, "sub"), join(folder, "link"), "junction");
    const at = (...parts: string[]) => join(folder, ...parts);
    const spelled = (...parts: string[]) => [folder, ...parts].join(sep);
    // POSIX takes the `..` from where the link leads; Windows takes it from the text.
    expect(readFileSync(spelled("link", "..", "draft.txt"), "utf8")).toBe(
      WINDOWS ? "the bot's own" : "not the bot's",
    );
    onTestFinished(() => void (looking.paths = undefined));
    // Walked on any system, each `..` is taken back from where the part before it leads.
    looking.paths = [];
    expect(pathFacts(folder, ["link", "..", "draft.txt"])).toEqual({ size: null, linked: true });
    expect(pathFacts(folder, ["plain", "..", "draft.txt"])).toEqual({
      size: "the bot's own".length,
      linked: false,
    });
    const unsure = { size: null, linked: false, unsure: true };
    expect(pathFacts(folder, ["gone", "..", "draft.txt"])).toEqual(unsure);
    expect(pathFacts(folder, ["draft.txt", "..", "draft.txt"])).toEqual(unsure);
    expect(pathFacts(folder, ["..", basename(folder), "draft.txt"])).toEqual(unsure);
    expect(pathFacts(folder, ["plain", "..", "..", basename(folder), "draft.txt"])).toEqual(unsure);
    expect(looking.paths).toEqual([
      at("link"),
      ...[at("plain"), folder, at("draft.txt"), at("plain"), folder],
      at("gone"),
      at("draft.txt"),
      ...[at("plain"), folder, at("plain"), folder],
    ]);
    // Named, the path through the link is outside on POSIX, for its item in the plain spelling
    // too, absolute or read from the folder, with nothing looked at past the link.
    const named = changeNamer(folder, []);
    const name = (path: string, item?: string) => named({ path, kind: "changed" }, item);
    const inside = { path: "draft.txt", kind: "changed" };
    const outside = { ...inside, outside: true };
    looking.paths = [];
    expect(name(spelled("link", "..", "draft.txt"), "i1")).toEqual(WINDOWS ? inside : outside);
    expect(name(["link", "..", "draft.txt"].join(sep), "i2")).toEqual(WINDOWS ? inside : outside);
    const looked = WINDOWS ? [folder, at("draft.txt"), folder] : [folder, at("link")];
    expect(looking.paths).toEqual([...looked, ...looked]);
    expect(name(at("draft.txt"), "i1")).toEqual(WINDOWS ? inside : outside);
    expect(name(at("draft.txt"), "i3")).toEqual(inside);
    expect(name(at("draft.txt"))).toEqual(inside);
    // A `..` that takes back a plain folder is in the folder on both.
    expect(name(spelled("plain", "..", "draft.txt"))).toEqual(inside);
    expect(name(spelled("plain", ".", "..", "plain", "..", "draft.txt"))).toEqual(inside);
    // On POSIX one that takes back what is not a folder, or a part of the folder's own path, cannot
    // be told: outside, and nothing above the folder is looked at.
    looking.paths = [];
    for (const path of [
      spelled("gone", "..", "draft.txt"),
      spelled("draft.txt", "..", "draft.txt"),
      spelled("..", basename(folder), "draft.txt"),
      spelled("plain", "..", "..", basename(folder), "draft.txt"),
    ]) {
      expect(name(path), path).toEqual(WINDOWS ? inside : outside);
    }
    const above = looking.paths.filter(
      (path) => path !== folder && !path.startsWith(`${folder}${sep}`),
    );
    expect(above).toEqual([]);
  });

  it("reads a long detail full of paths, overlapping and reported twice, only as far as it shows", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const jane = join("/", "home", "someone", "Jane");
    e.plan((cwd) => {
      const deep = join(cwd, "a", "b.md");
      // One path the start of another, the bot's folder the start of both, and each given twice.
      const paths = [join(cwd, "a"), deep, deep, jane, jane];
      const once = `${deep}. ${join(cwd, "a")}, ${cwd}\n${jane}\n`;
      const step: ScriptStep = {
        type: "work",
        id: "c1",
        kind: "file_change",
        title: deep,
        status: "failed",
        changes: paths.map((path) => ({ path, kind: "changed", applied: false })),
        detail: once.repeat(5000),
      };
      return [[step]];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const detail = String((shown.items as Frame[]).find((item) => item.id === "c1")?.detail);
    expect(detail).toMatch(/^(?:a\/b\.md\. a, {2}Jane ){100}/);
    expect(detail.endsWith("…")).toBe(true);
    expect([...detail].length).toBeLessThanOrEqual(2000);
    for (const path of [e.home, jane]) expect(holdsPath(detail, path), detail).toBe(false);
  });

  it("keeps a file change that reports a path too long to keep or with a NUL in it, and shows no reason that names one", async () => {
    const e = await engine();
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "plain.md"), NOTES);
    e.plan((cwd) => {
      // Far past the longest path kept, and too long for a pattern to find; and one with a NUL.
      const long = join(cwd, ...Array.from({ length: 50_000 }, () => "Vx2"));
      const nul = join(cwd, "out", "Vx2\0.md");
      const plain = join(cwd, "plain.md");
      const failed = (id: string, detail: string): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: "Edit",
        status: "failed",
        changes: [long, nul, plain].map((path) => ({ path, kind: "changed", applied: false })),
        detail,
      });
      return [
        [
          failed("w1", `Could not change ${plain}.`),
          failed("w2", `Could not change ${long}.`),
          failed("w3", `Could not change ${nul}.`),
          ...SAY,
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect(
      (shown.items as Frame[]).map((item) => [item.id, item.title, item.detail ?? null]),
    ).toEqual([
      ["w1", "plain.md", "Could not change plain.md."],
      ["w2", "plain.md", DETAIL_PATH_LINE],
      ["w3", "plain.md", DETAIL_PATH_LINE],
    ]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT title || COALESCE(detail_json, '') AS text FROM items").all(),
    ].map((row) => String(row.text));
    db.close();
    for (const text of [...rows, ...logged]) expect(text).not.toContain("Vx2");
  });

  it("keeps an item's title and events small, and says when a list is cut short", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const many = ITEM_CHANGES_MAX + 50;
    const long = "n".repeat(1000);
    e.plan(() => [
      [
        changed(
          "w1",
          Array.from({ length: many }, (_, n) => ({ path: `${long}/${n}.txt`, kind: "made" })),
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const title = String((shown.items as Frame[])[0]?.title);
    expect(title).toMatch(new RegExp(` and ${many - 3} more$`));
    expect(title.length).toBeLessThan(400);
    let listed = 0;
    let page = await read(e.peer, "task.files", { taskId });
    for (;;) {
      listed += (page.files as Frame[]).length;
      if (page.next === null) break;
      page = await read(e.peer, "task.files", { taskId, after: page.next });
    }
    expect([listed, page.complete]).toEqual([ITEM_CHANGES_MAX, false]);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT kind, payload_json FROM events WHERE kind IN ('item.changed', 'item.files')")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Frame);
    db.close();
    expect(Math.max(...events.map((event) => (event.changes as unknown[]).length))).toBe(
      EVENT_CHANGES_MAX,
    );
    expect(events.filter((event) => event.changesTotal === many).length).toBeGreaterThan(0);
    expect(Math.max(...events.map((event) => JSON.stringify(event).length))).toBeLessThan(250_000);
  });

  it("keeps on the task's row how many files it lists and a revision that moves at each change", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    e.plan(() => [
      [
        changed("w1", [
          { path: "a.md", kind: "made" },
          { path: "b.md", kind: "made" },
        ]),
      ],
      [changed("w2", [{ path: "a.md", kind: "changed" }])],
      [changed("w3", [{ path: "b.md", kind: "removed" }])],
    ]);
    const row = async () => {
      const found = await shell(e.peer, () => true);
      const task = (found.tasks as Frame[]).find((each) => each.id === taskId);
      return [task?.changedFiles, task?.filesRev];
    };
    await turn(e.peer, taskId, 1);
    expect(await row()).toEqual([2, 1]);
    await turn(e.peer, taskId, 2);
    expect(await row()).toEqual([2, 2]);
    await turn(e.peer, taskId, 3);
    expect(await row()).toEqual([2, 3]);
  });
});

describe("a bot's folder", () => {
  it("F-446: refuses the page if the folder changes during the last skill check", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const skills = join(folder, ".agents", "skills");
    mkdirSync(skills, { recursive: true });
    const last = join(skills, "b");
    writeFileSync(join(skills, "a"), "");
    writeFileSync(last, "");
    onTestFinished(() => {
      looking.then.clear();
      looking.ino.clear();
    });
    // The entry is checked twice for the page and once more to identify a skill link.
    const changed = lstatSync(skills, { bigint: true }).ino + 1n;
    afterLooks(last, 3, () => looking.ino.set(skills, changed));
    const page = await read(e.peer, "bot.workspace", { botId, path: ".agents/skills" });
    expect(looking.then.size).toBe(0);
    expect(page).toEqual({ refused: "A folder changed while it was in use." });
  });

  it("lists one folder at a time in name order, links as links, and reads as a task's files are", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "secret.txt"), "not the bot's");
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out/report.txt"), "report");
    symlinkSync(away, join(folder, "linked"));
    linkSync(join(away, "secret.txt"), join(folder, "hard.txt"));
    writeFileSync(join(folder, `bell${BELL}.txt`), "");
    writeFileSync(join(folder, "\u202eevil.txt"), "");
    for (const hidden of ["a\u200bb", "\ufeffc", "d\u2060", "e\u00ad", "f\u{e0041}"]) {
      writeFileSync(join(folder, hidden), "");
    }
    const top = await read(e.peer, "bot.workspace", { botId });
    const entries = top.entries as Frame[];
    const names = entries.map((entry) => entry.name as string);
    const paths = entries.map((entry) => entry.path as string);
    expect(paths).toEqual([...paths].sort());
    expect(names).toContain("bell\ufffd.txt");
    expect(names).toContain("\ufffdevil.txt");
    expect(names.some((name) => /[\p{Cc}\p{Cf}]/u.test(name))).toBe(false);
    // What is shown is cleaned; what is used is exact, and reads the file back.
    const bell = entries.find((entry) => entry.name === "bell\ufffd.txt");
    expect(bell?.path).toBe(`bell${BELL}.txt`);
    expect(await read(e.peer, "bot.workspace.file", { botId, path: bell?.path })).toMatchObject({
      size: 0,
      done: true,
    });
    for (const hidden of ["a\u200bb", "\ufeffc", "d\u2060", "e\u00ad", "f\u{e0041}"]) {
      expect(names).toContain(hidden.replace(/[\p{Cf}]/gu, "\ufffd"));
    }
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(byName["bot.json"]).toMatchObject({ kind: "file", engine: true });
    expect(byName["CLAUDE.md"]).toMatchObject({ kind: "file", engine: true });
    expect(byName["AGENTS.md"]).toMatchObject({ kind: "file", engine: false });
    expect(byName.out).toMatchObject({ kind: "folder", engine: false });
    // A link's size is the length of where it points, so it is not given.
    expect(byName.linked).toMatchObject({ kind: "link", size: 0 });
    // A file with a name elsewhere too is not a plain file, and its size and time are the other
    // file's, so neither is given.
    expect(byName["hard.txt"]).toMatchObject({ kind: "other", size: 0, changedAt: 0 });
    expect(top.next).toBeNull();

    expect(await read(e.peer, "bot.workspace", { botId, path: "out" })).toEqual({
      entries: [
        {
          name: "report.txt",
          path: "out/report.txt",
          kind: "file",
          size: 6,
          changedAt: expect.any(Number),
          engine: false,
        },
      ],
      next: null,
    });
    const notFolder = { refused: "A folder in the way is not a folder." };
    expect(await read(e.peer, "bot.workspace", { botId, path: "linked" })).toEqual(notFolder);
    expect(await read(e.peer, "bot.workspace.file", { botId, path: "linked/secret.txt" })).toEqual(
      notFolder,
    );
    expect(await read(e.peer, "bot.workspace.file", { botId, path: "out/report.txt" })).toEqual({
      name: "report.txt",
      type: "text/plain",
      size: 6,
      changedAt: expect.any(Number),
      offset: 0,
      bytes: Buffer.from("report").toString("base64"),
      done: true,
    });
    const outside = { refused: "Not a path inside the bot's folder." };
    for (const path of ["../secret.txt", "out/../../x", "/etc/hosts", join(folder, "AGENTS.md")]) {
      expect(await read(e.peer, "bot.workspace.file", { botId, path })).toEqual(outside);
    }
    expect(await read(e.peer, "bot.workspace.file", { botId, path: "out" })).toEqual({
      refused: "Not a plain file.",
    });
    expect(await read(e.peer, "bot.workspace.file", { botId, path: "out/gone.txt" })).toEqual({
      refused: FILE_GONE,
    });
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const locked = join(folder, "out/locked.txt");
      writeFileSync(locked, "secret");
      chmodSync(locked, 0o000);
      onTestFinished(() => chmodSync(locked, 0o644));
      expect(await read(e.peer, "bot.workspace.file", { botId, path: "out/locked.txt" })).toEqual({
        refused: FILE_NOT_ALLOWED,
      });
    }
  });

  it.runIf(WINDOWS)(
    "F-446: shows the latest size and time when a listed file is edited",
    async () => {
      const e = await engine();
      const { botId, folder } = await newBot(e);
      mkdirSync(join(folder, "out"));
      const file = join(folder, "out", "report.txt");
      writeFileSync(file, "one");
      onTestFinished(() => looking.then.clear());
      afterLooks(file, 1, () => writeFileSync(file, "one more"));
      const page = await read(e.peer, "bot.workspace", { botId, path: "out" });
      expect(looking.then.size).toBe(0);
      expect(page).toEqual({
        entries: [
          {
            path: "out/report.txt",
            name: "report.txt",
            kind: "file",
            size: 8,
            changedAt: Number(lstatSync(file, { bigint: true }).mtimeMs),
            engine: false,
          },
        ],
        next: null,
      });
    },
  );

  it("gives a page at a time, never past its limit", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "many"));
    const count = FOLDER_PAGE + 3;
    for (let n = 0; n < count; n++) {
      writeFileSync(join(folder, "many", `${String(n).padStart(4, "0")}.txt`), "");
    }
    const first = await read(e.peer, "bot.workspace", { botId, path: "many", limit: 10_000 });
    expect((first?.entries as Frame[]).length).toBe(FOLDER_PAGE);
    // The mark is opaque: the last exact name, encoded.
    const last = `${String(FOLDER_PAGE - 1).padStart(4, "0")}.txt`;
    expect(first.next).toBe(Buffer.from(last).toString("base64url"));
    const rest = await read(e.peer, "bot.workspace", { botId, path: "many", after: first.next });
    expect((rest.entries as Frame[]).map((entry) => entry.name)).toEqual([
      `0${FOLDER_PAGE}.txt`,
      `0${FOLDER_PAGE + 1}.txt`,
      `0${FOLDER_PAGE + 2}.txt`,
    ]);
    expect(rest.next).toBeNull();
    const two = await read(e.peer, "bot.workspace", { botId, path: "many", limit: 2 });
    expect([(two.entries as Frame[]).length, two.next]).toEqual([
      2,
      Buffer.from("0001.txt").toString("base64url"),
    ]);
  });

  it("orders and pages by exact names, even ones shown alike", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "alike"));
    const alike = [`x${UNSHOWN[0]}`, `x${UNSHOWN[1]}`, "y"];
    for (const name of alike) writeFileSync(join(folder, "alike", name), "");
    const seen: string[] = [];
    let after: unknown = null;
    do {
      const page = await read(e.peer, "bot.workspace", { botId, path: "alike", limit: 1, after });
      seen.push(...(page.entries as Frame[]).map((entry) => String(entry.path)));
      after = page.next;
    } while (after !== null);
    expect(seen).toEqual(alike.map((name) => `alike/${name}`));
  });

  it("reads one folder at a time a connection, without holding the engine", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "many"));
    for (let n = 0; n < 5000; n++) writeFileSync(join(folder, "many", `${n}.txt`), "");
    const [first, second] = await readTogether(e.peer, [
      ["bot.workspace", { botId, path: "many" }],
      ["bot.workspace", { botId, path: "many" }],
    ]);
    expect(second).toEqual({ refused: STILL_READING });
    expect((first?.entries as Frame[]).length).toBe(FOLDER_PAGE);
    // Another connection is not held back by this one.
    const other = await owner(e.started.port);
    const [mine, theirs] = await Promise.all([
      read(e.peer, "bot.workspace", { botId, path: "many" }),
      read(other, "bot.workspace", { botId, path: "many" }),
    ]);
    expect([(mine.entries as Frame[]).length, (theirs.entries as Frame[]).length]).toEqual([
      FOLDER_PAGE,
      FOLDER_PAGE,
    ]);
  });
});

describe("a search of a bot's folder by file name", () => {
  it("F-033: stops between empty folders when the walk runs out of time", async () => {
    const root = tempDir("engine-search-");
    const { id } = createBot(root, { name: "Ada", agent: "codex" });
    const first = join(root, id, "a");
    const last = join(root, id, "z");
    mkdirSync(first);
    mkdirSync(last);
    let time = 0;
    afterLooks(first, 1, () => (time = WORKSPACE_SEARCH_MAX_MS + 1));
    looking.paths = [];
    try {
      const result = await searchBotFolder(root, id, "nothing", 10, { now: () => time });
      expect(result).toEqual({ hits: [], complete: false });
      expect(looking.paths).not.toContain(last);
    } finally {
      looking.paths = undefined;
      looking.then.clear();
    }
  });

  it("finds plain files whose names hold the query, case aside, walked as a folder read is", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const away = tempDir("engine-search-away-");
    writeFileSync(join(away, "notes.txt"), "not the bot's");
    writeFileSync(join(folder, "Notes.md"), "");
    writeFileSync(join(folder, `notes${BELL}.txt`), "");
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out/NOTES-2.txt"), "");
    mkdirSync(join(folder, "deep/a/b"), { recursive: true });
    writeFileSync(join(folder, "deep/a/b/notes.txt"), "");
    for (const skipped of [".git", "node_modules/x"]) {
      mkdirSync(join(folder, skipped), { recursive: true });
      writeFileSync(join(folder, skipped, "notes"), "");
    }
    symlinkSync(away, join(folder, "linked"));
    symlinkSync(join(folder, "Notes.md"), join(folder, "notes-link"));
    // A file with a name elsewhere too, which the folder's list gives as another kind and no read
    // opens, is no hit.
    linkSync(join(away, "notes.txt"), join(folder, "notes-hard.txt"));
    const found = await read(e.peer, "bot.workspace.search", { botId, query: "NoTe" });
    expect(found).toEqual({
      hits: [
        { path: "Notes.md", name: "Notes.md" },
        { path: `notes${BELL}.txt`, name: "notes\ufffd.txt" },
        { path: "out/NOTES-2.txt", name: "NOTES-2.txt" },
        { path: "deep/a/b/notes.txt", name: "notes.txt" },
      ],
      complete: true,
    });
    // The exact path reads the file back, as a folder read's does.
    const path = (found.hits as Frame[])[1]?.path;
    expect(await read(e.peer, "bot.workspace.file", { botId, path })).toMatchObject({ done: true });
    // The engine's own files are left out.
    for (const query of ["bot.json", "CLAUDE"]) {
      expect(await read(e.peer, "bot.workspace.search", { botId, query })).toEqual({
        hits: [],
        complete: true,
      });
    }
    expect(READ_SCOPES["bot.workspace.search"]).toBe("operate");
  });

  it("stops at its bounds and says it did", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "many"));
    for (let n = 0; n < WORKSPACE_SEARCH_HITS + 5; n++) {
      writeFileSync(join(folder, "many", `f-${String(n).padStart(3, "0")}.txt`), "");
    }
    const all = await read(e.peer, "bot.workspace.search", { botId, query: "f-", limit: 10_000 });
    expect([(all.hits as Frame[]).length, all.complete]).toEqual([WORKSPACE_SEARCH_HITS, false]);
    const three = await read(e.peer, "bot.workspace.search", { botId, query: "f-", limit: 3 });
    expect(three).toMatchObject({ hits: [{ path: "many/f-000.txt" }, {}, {}], complete: false });
    const one = await read(e.peer, "bot.workspace.search", { botId, query: "f-104" });
    expect(one).toEqual({ hits: [{ path: "many/f-104.txt", name: "f-104.txt" }], complete: true });
    const root = join(e.home, "bots");
    const visited = await searchBotFolder(root, botId, "f-104", 100, { maxEntries: 20 });
    expect(visited).toEqual({ hits: [], complete: false });
    let time = 0;
    const late = () => (time += WORKSPACE_SEARCH_MAX_MS);
    expect(await searchBotFolder(root, botId, "f-104", 100, { now: late })).toEqual({
      hits: [],
      complete: false,
    });
  });

  it("goes no deeper than its depth limit, and says it stopped", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const chain = (depth: number) => Array.from({ length: depth }, () => "d").join("/");
    mkdirSync(join(folder, chain(40)), { recursive: true });
    writeFileSync(join(folder, chain(WORKSPACE_SEARCH_MAX_DEPTH), "found.txt"), "");
    writeFileSync(join(folder, chain(WORKSPACE_SEARCH_MAX_DEPTH + 1), "found-too-deep.txt"), "");
    // Time held, as the time limit is tested on its own: only the depth limit stops these.
    const found = await timeHeld(() =>
      read(e.peer, "bot.workspace.search", { botId, query: "found" }),
    );
    expect(found).toEqual({
      hits: [{ path: `${chain(WORKSPACE_SEARCH_MAX_DEPTH)}/found.txt`, name: "found.txt" }],
      complete: false,
    });
    // A folder that reaches the limit with nothing below it is searched whole.
    const { botId: other, folder: shallow } = await newBot(e, "Bo");
    mkdirSync(join(shallow, chain(WORKSPACE_SEARCH_MAX_DEPTH)), { recursive: true });
    const whole = await timeHeld(() =>
      read(e.peer, "bot.workspace.search", { botId: other, query: "x" }),
    );
    expect(whole).toEqual({ hits: [], complete: true });
  });

  it("refuses a query that is not one line of 1 to the most characters", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const longest = "x".repeat(WORKSPACE_SEARCH_QUERY_MAX_CHARS);
    for (const query of ["", "a\nb", "a\u2028b", `${longest}x`, 5, undefined]) {
      expect(await read(e.peer, "bot.workspace.search", { botId, query })).toEqual({
        refused: SEARCH_QUERY_REFUSED,
      });
    }
    expect(await read(e.peer, "bot.workspace.search", { botId, query: longest })).toEqual({
      hits: [],
      complete: true,
    });
    expect(await read(e.peer, "bot.workspace.search", { botId: "nobody", query: "x" })).toEqual({
      refused: "No such bot.",
    });
  });

  it("runs one at a time a connection, as a folder read does", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "many"));
    for (let n = 0; n < 5000; n++) writeFileSync(join(folder, "many", `${n}.txt`), "");
    const [first, second] = await readTogether(e.peer, [
      ["bot.workspace.search", { botId, query: "4999" }],
      ["bot.workspace", { botId, path: "many" }],
    ]);
    expect(first).toEqual({ hits: [{ path: "many/4999.txt", name: "4999.txt" }], complete: true });
    expect(second).toEqual({ refused: STILL_READING });
  });
});

describe.runIf(WINDOWS)("a task's files and a bot's folder on Windows", () => {
  const shorts = new Map<string, string>();
  /**
   * The folder's short (8.3) spelling as Windows gives it, the path itself where none is made. The
   * path goes to PowerShell as a value, never as code.
   */
  function shortOf(folder: string): string {
    const command =
      "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:FOLDER).ShortPath";
    if (!shorts.has(folder)) {
      const given = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", command],
        {
          encoding: "utf8",
          env: { ...process.env, FOLDER: folder },
        },
      );
      shorts.set(folder, given.trim());
    }
    return shorts.get(folder) as string;
  }
  /**
   * Skips a case of short names on a disk that makes none, but fails it where the run asks for
   * them (`CLAWTRATE_WINDOWS_SHORT_NAMES=1`, as the `windows` job does, whose disk makes them).
   */
  function noShortNames(context: TestContext): void {
    expect(process.env.CLAWTRATE_WINDOWS_SHORT_NAMES, "this disk makes no short names").not.toBe(
      "1",
    );
    context.skip("this volume makes no short names");
  }
  /** `text` with each letter in its other case. */
  const otherCase = (text: string): string =>
    [...text]
      .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
      .join("");
  const notListed = { refused: "That file is not one the task changed." };
  const notInside = { refused: "Not a path inside the bot's folder." };
  const notPlain = { refused: "Not a plain file." };
  const notFolder = { refused: "A folder in the way is not a folder." };

  /** What the console is given from now on. */
  function logs(): string[] {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    return logged;
  }

  /**
   * Stops the engine and checks no event, receipt or item it wrote, nor `logged`, holds a path,
   * nor any of `fragments` in any case.
   */
  async function writesNoPath(
    e: Awaited<ReturnType<typeof engine>>,
    logged: string[],
    paths: string[],
    fragments: string[] = [],
  ) {
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const rows = [
      ...db.prepare("SELECT payload_json AS text FROM events").all(),
      ...db.prepare("SELECT COALESCE(error, '') || made_json AS text FROM receipts").all(),
      ...db
        .prepare(
          "SELECT title || COALESCE(detail_json, '') || COALESCE(changes_json, '') AS text FROM items",
        )
        .all(),
    ].map((row) => String(row.text));
    db.close();
    const homes = [e.home, realpathSync.native(e.home), shortOf(e.home), ...paths];
    for (const text of [...rows, ...logged]) {
      for (const path of homes) expect(holdsPath(text, path), text).toBe(false);
      for (const fragment of fragments) {
        expect(text.toLowerCase().includes(fragment.toLowerCase()), text).toBe(false);
      }
    }
  }

  it("names each spelling of a path in the bot's folder by its path there, and any other by its name", async () => {
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out", "report.txt"), "report");
    const otherDrive = folder.startsWith("Z") ? "Y" : "Z";
    e.plan((cwd) => [
      [
        changed("w1", [
          // The drive and the folder in another case, `/` for `\`, and both in one path.
          { path: `${otherCase(cwd)}\\out\\report.txt`, kind: "changed" },
          { path: `${cwd.replaceAll("\\", "/")}/out/slash.txt`, kind: "made" },
          { path: `${cwd}/out\\mixed.txt`, kind: "made" },
          { path: "out\\relative.txt", kind: "made" },
          // As a program may give the same place, with `\\?\` or `\\.\` before the drive.
          { path: `\\\\?\\${cwd}\\verbatim.txt`, kind: "made" },
          { path: `\\\\.\\${cwd}\\device-path.txt`, kind: "made" },
          // Another drive, another computer by a name that never resolves, and a root with no
          // drive: none is looked at.
          { path: `${otherDrive}:\\elsewhere\\drive.txt`, kind: "changed" },
          { path: "\\\\server.invalid\\share\\unc.txt", kind: "changed" },
          { path: "\\\\?\\UNC\\server.invalid\\share\\verbatim-unc.txt", kind: "changed" },
          { path: "\\rooted.txt", kind: "changed" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["rooted.txt", true, false],
      ["verbatim-unc.txt", true, false],
      ["unc.txt", true, false],
      ["drive.txt", true, false],
      ["device-path.txt", false, false],
      ["verbatim.txt", false, false],
      ["out/relative.txt", false, false],
      ["out/mixed.txt", false, false],
      ["out/slash.txt", false, false],
      ["out/report.txt", false, true],
    ]);
    expect((await readAll(e.peer, taskId, "out/report.txt", 1024)).bytes).toBe("report");
    for (const path of ["out\\report.txt", "OUT/report.txt", join(folder, "out", "report.txt")]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    await writesNoPath(e, logged, [`${otherDrive}:\\elsewhere`, "\\\\server.invalid\\share"]);
  });

  it("names a path that gives the bot's folder by its short (8.3) or long names by its path there", async (context) => {
    const probe = tempDir("engine-task-files-");
    if (shortOf(probe) === probe) noShortNames(context);
    // The engine's home named by its long names, then by its short ones.
    for (const spell of [(path: string) => realpathSync.native(path), shortOf]) {
      const e = await engine(spell(tempDir("engine-task-files-")));
      const logged = logs();
      const { botId, folder } = await newBot(e);
      const taskId = await newTask(e.peer, botId);
      const away = tempDir("engine-task-files-away-");
      mkdirSync(join(folder, "a-long-folder-name"));
      writeFileSync(join(folder, "a-long-folder-name", "deep.md"), NOTES);
      e.plan((cwd) => [
        [
          changed("w1", [
            { path: `${shortOf(cwd)}\\notes.md`, kind: "made" },
            { path: `${shortOf(cwd)}\\a-long-folder-name\\deep.md`, kind: "changed" },
            { path: `${realpathSync.native(cwd)}\\long.md`, kind: "made" },
            { path: `${shortOf(away)}\\away.md`, kind: "changed" },
          ]),
        ],
      ]);
      await turn(e.peer, taskId, 1);
      expect(
        (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
      ).toEqual([
        ["away.md", true, false],
        ["long.md", false, false],
        ["a-long-folder-name/deep.md", false, true],
        ["notes.md", false, false],
      ]);
      expect((await readAll(e.peer, taskId, "a-long-folder-name/deep.md", 1024)).bytes).toBe(NOTES);
      await writesNoPath(e, logged, [away, shortOf(away)]);
    }
  });

  it("keeps no spelling of the bot's folder, nor of a home it was not given, in a file change's detail", async () => {
    const e = await engine();
    const logged = logs();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A home it was not given stands in for a person's own, with a long name that may have a short
    // one; no real account's folder is named or looked at.
    const person = join(tempDir("engine-task-files-person-"), "a-long-person-home");
    mkdirSync(person);
    // Full and short, in another case, with `/`, and written in JSON: none of them reported.
    const unreported = [
      join(otherCase(e.home), "copy.md"),
      `${shortOf(e.home)}/copy.md`,
      JSON.stringify(join(person, "copy.md")),
      `${shortOf(person).replaceAll("\\", "/")}/copy.md`,
    ];
    const failed = (id: string, path: string, detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: path,
      status: "failed",
      changes: [{ path, kind: "changed", applied: false }],
      detail,
    });
    e.plan((cwd) => {
      const lowerDrive = `${cwd.charAt(0).toLowerCase()}${cwd.slice(1)}`;
      const slashes = cwd.replaceAll("\\", "/");
      return [
        [
          failed("c1", join(cwd, "a.md"), `Not read: ${slashes}/a.md. In ${otherCase(cwd)}.`),
          failed("c2", `${slashes}/b.md`, `Held: ${lowerDrive}\\b.md`),
          failed("c3", join(cwd, "c.md"), `Escaped: ${JSON.stringify(join(cwd, "c.md"))}`),
          failed("c4", `${shortOf(cwd)}\\d.md`, `Short: ${shortOf(cwd)}\\d.md`),
          failed("c5", join(cwd, "e.md"), `Kept ${join(cwd, "e.md")} at ${unreported.join(", ")}`),
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.title, item.detail])).toEqual([
      ["a.md", "Not read: a.md. In ."],
      ["b.md", "Held: b.md"],
      ["c.md", 'Escaped: "c.md"'],
      ["d.md", "Short: d.md"],
      ["e.md", DETAIL_PATH_LINE],
    ]);
    await writesNoPath(e, logged, [person, shortOf(person)]);
  });

  it("names a path by another name of the bot's folder outside in its title, detail and list once another folder takes that name, and reads no file by it", async () => {
    // Made first, so it goes once the engine is closed. Named as the system names it, since the
    // temporary folder may come in a short (8.3) spelling the system never gives back.
    const real = realpathSync.native(tempDir("engine-task-files-real-"));
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // The bots' folder moved behind a link, so the bot's folder has another name, the link resolved.
    const bots = join(e.home, "bots");
    const first = join(real, "first");
    const second = join(real, "second");
    renameSync(bots, first);
    symlinkSync(first, bots, "junction");
    const other = realpathSync.native(folder);
    expect(other).toBe(join(first, botId));
    for (const name of ["sample.md", "other.md"]) writeFileSync(join(folder, name), NOTES);
    const own = lstatSync(folder, { bigint: true }).ino;
    // Just after the item's first report looks at its file, the bots' folder takes another name and
    // the link leads there, so the bot's folder stays the same; another folder takes the other name.
    onTestFinished(() => {
      looking.then.clear();
      looking.paths = undefined;
    });
    looking.then.set(join(folder, "sample.md"), () => {
      rmdirSync(bots);
      renameSync(first, second);
      symlinkSync(second, bots, "junction");
      mkdirSync(join(first, botId), { recursive: true });
      for (const name of ["sample.md", "other.md"]) {
        writeFileSync(join(first, botId, name), "not the bot's");
      }
    });
    const unreported = `Kept ${join(other, "unreported-test.md")}`;
    const work = (id: string, status: string, names: string[], detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: "Edit",
      status: status as "completed",
      ...(names.length > 0 && {
        changes: names.map((name) => ({ path: join(other, name), kind: "changed" as const })),
      }),
      detail,
    });
    const detail = `Not read: ${join(other, "sample.md")}. ${unreported}`;
    e.plan(() => [
      [
        work("w1", "running", ["sample.md"], detail),
        work("w1", "completed", ["sample.md", "other.md"], detail),
        work("w2", "completed", [], unreported),
        // Neither its report nor its detail names the other name.
        {
          type: "work",
          id: "w3",
          kind: "file_change",
          title: "Edit",
          status: "failed",
          changes: [{ path: join(folder, "draft.md"), kind: "changed", applied: false }],
          detail: "Not read.",
        },
      ],
    ]);
    looking.paths = [];
    await turn(e.peer, taskId, 1);
    // The other name is looked up once in each report that names it or whose detail does, as its
    // walk ends: for the item's two reports and the detail alone.
    expect(looking.paths.filter((path) => path === other).length).toBe(3);
    looking.paths = undefined;
    expect(looking.then.size).toBe(0);
    expect(lstatSync(folder, { bigint: true }).ino).toBe(own);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect((shown.items as Frame[]).map((item) => [item.id, item.title, item.detail])).toEqual([
      ["w1", "sample.md, other.md", DETAIL_PATH_LINE],
      ["w2", "File change", DETAIL_PATH_LINE],
      ["w3", "draft.md", "Not read."],
    ]);
    // Each step keeps the files its last report named, so the file in the bot's folder its first
    // report named is no longer its own, as a snapshot and a read of the step give it.
    const outside = (path: string) => ({ path, kind: "changed", outside: true });
    const items = shown.items as Frame[];
    expect(items.map((item) => [item.id, item.changes])).toEqual([
      ["w1", [outside("sample.md"), outside("other.md")]],
      ["w2", undefined],
      ["w3", [{ path: "draft.md", kind: "changed", applied: false }]],
    ]);
    expect(
      await read(e.peer, "task.item", { taskId, turnId: items[0]?.turnId, itemId: "w1" }),
    ).toEqual({ item: items[0], cut: false });
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["other.md", true, false],
      ["sample.md", true, false],
    ]);
    for (const path of ["sample.md", "other.md"]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT payload_json FROM events WHERE kind = 'item.changed'")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Frame);
    const rows = db.prepare("SELECT path, outside FROM task_changes ORDER BY id").all();
    db.close();
    // Before the other name led elsewhere, a path by it was in the bot's folder.
    const said = events.map((event) => [event.itemId, event.title, event.detail, event.changes]);
    expect(said).toEqual([
      [
        "w1",
        "sample.md",
        "Not read: sample.md. Kept unreported-test.md",
        [{ path: "sample.md", kind: "changed" }],
      ],
      ["w1", "sample.md, other.md", DETAIL_PATH_LINE, [outside("sample.md"), outside("other.md")]],
      ["w2", "File change", DETAIL_PATH_LINE, undefined],
      ["w3", "draft.md", "Not read.", [{ path: "draft.md", kind: "changed", applied: false }]],
    ]);
    expect(rows.map((row) => [row.path, row.outside])).toEqual([
      ["sample.md", 1],
      ["other.md", 1],
    ]);
    await writesNoPath(e, logged, [real]);
  });

  it("names a path by the bot's folder outside for its item in its title, detail and list once the item gave it by another name that leads elsewhere now, in either order, and reads no file by it", async () => {
    // Made first, so it goes once the engine is closed. Named as the system names it, since the
    // temporary folder may come in a short (8.3) spelling the system never gives back.
    const real = realpathSync.native(tempDir("engine-task-files-real-"));
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // The bots' folder moved behind a link, so the bot's folder has another name, the link resolved.
    const bots = join(e.home, "bots");
    const first = join(real, "first");
    const second = join(real, "second");
    renameSync(bots, first);
    symlinkSync(first, bots, "junction");
    const other = realpathSync.native(folder);
    expect(other).toBe(join(first, botId));
    const names = ["sample.md", "notes.md", "other.md"];
    mkdirSync(join(folder, "out"));
    for (const name of names) writeFileSync(join(folder, "out", name), NOTES);
    const own = lstatSync(folder, { bigint: true }).ino;
    // As the program starts, once the session's namer saw the bot's folder, the bots' folder takes
    // another name and the link leads there, so the bot's folder stays the same; another folder
    // takes the other name.
    let moved = false;
    const move = () => {
      if (moved) return;
      moved = true;
      rmdirSync(bots);
      renameSync(first, second);
      symlinkSync(second, bots, "junction");
      mkdirSync(join(first, botId, "out"), { recursive: true });
      for (const name of names) writeFileSync(join(first, botId, "out", name), "not the bot's");
    };
    const work = (id: string, status: string, paths: string[], detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: "Edit",
      status: status as "completed",
      changes: paths.map((path) => ({ path, kind: "changed" as const })),
      detail,
    });
    e.plan((cwd) => {
      move();
      const by = (name: string) => join(other, "out", name);
      const at = (name: string) => join(cwd, "out", name);
      // By the bot's folder, then a longer name past a mark, which ends only a path in the folder.
      const kept = (name: string) => `Kept ${at(name)}, Vx2 Private Draft`;
      return [
        [
          work("w1", "running", [by("sample.md")], `Kept ${by("sample.md")}`),
          work("w1", "completed", [at("sample.md")], kept("sample.md")),
          // Another item, which gave no other name.
          work("w2", "completed", [at("sample.md")], kept("sample.md")),
          // Both names in one report, in either order.
          work("w3", "completed", [at("notes.md"), by("notes.md")], kept("notes.md")),
          work("w4", "completed", [by("other.md"), at("other.md")], kept("other.md")),
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    expect(moved).toBe(true);
    expect(lstatSync(folder, { bigint: true }).ino).toBe(own);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect((shown.items as Frame[]).map((item) => [item.id, item.title, item.detail])).toEqual([
      ["w1", "sample.md", DETAIL_PATH_LINE],
      ["w2", "out/sample.md", "Kept out/sample.md, Vx2 Private Draft"],
      ["w3", "notes.md, notes.md", DETAIL_PATH_LINE],
      ["w4", "other.md, other.md", DETAIL_PATH_LINE],
    ]);
    // Each step keeps the files its last report named: the other item's file in the bot's folder,
    // which shares a path with one this item gave by the other name first, is that item's alone.
    const outside = (path: string) => ({ path, kind: "changed", outside: true });
    const items = shown.items as Frame[];
    expect(items.map((item) => [item.id, item.changes])).toEqual([
      ["w1", [outside("sample.md")]],
      ["w2", [{ path: "out/sample.md", kind: "changed" }]],
      ["w3", [outside("notes.md"), outside("notes.md")]],
      ["w4", [outside("other.md"), outside("other.md")]],
    ]);
    expect(
      await read(e.peer, "task.item", { taskId, turnId: items[0]?.turnId, itemId: "w1" }),
    ).toEqual({ item: items[0], cut: false });
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["other.md", true, false],
      ["notes.md", true, false],
      ["out/sample.md", false, true],
      ["sample.md", true, false],
    ]);
    // Only the other item's path is read, and it is the bot's own file.
    for (const path of ["out/notes.md", "out/other.md", "notes.md", "other.md", "sample.md"]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    expect((await readAll(e.peer, taskId, "out/sample.md", 1024)).bytes).toBe(NOTES);
    await e.started.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT payload_json FROM events WHERE kind = 'item.changed'")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Frame);
    const rows = db.prepare("SELECT path, outside FROM task_changes ORDER BY id").all();
    db.close();
    const said = events.map((event) => [event.itemId, event.title, event.detail, event.changes]);
    expect(said).toEqual([
      ["w1", "sample.md", "Kept sample.md", [outside("sample.md")]],
      ["w1", "sample.md", DETAIL_PATH_LINE, [outside("sample.md")]],
      [
        "w2",
        "out/sample.md",
        "Kept out/sample.md, Vx2 Private Draft",
        [{ path: "out/sample.md", kind: "changed" }],
      ],
      ["w3", "notes.md, notes.md", DETAIL_PATH_LINE, [outside("notes.md"), outside("notes.md")]],
      ["w4", "other.md, other.md", DETAIL_PATH_LINE, [outside("other.md"), outside("other.md")]],
    ]);
    expect(rows.map((row) => [row.path, row.outside])).toEqual([
      ["sample.md", 1],
      ["out/sample.md", 0],
      ["notes.md", 1],
      ["other.md", 1],
    ]);
    await writesNoPath(e, logged, [real]);
  });

  it("keeps no name with a drive before it in a file change's detail, reported or not, but where the reported name takes its place", async () => {
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A drive with a name past it and no separator, a path in that drive's own folder; another
    // drive than the bot's, so it names a path outside.
    const drive = folder.startsWith("Z") ? "Y" : "Z";
    const lower = drive.toLowerCase();
    const named = `${drive}:example.md`;
    const failed = (id: string, paths: string[], detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: "Edit",
      status: "failed",
      changes: paths.map((path) => ({ path, kind: "changed", applied: false })),
      detail,
    });
    e.plan((cwd) => {
      const mine = join(cwd, "a.md");
      const many = Array.from({ length: 50 }, (_, n) => join(cwd, `n${n}.md`));
      return [
        [
          // Reported: a relative path is found only where one surely begins.
          failed("c1", [named], `Not read: ${named}`),
          failed("c2", [named], named),
          // In another case, or with marks around it.
          failed("c3", [named], `${lower}${named.slice(1)}`),
          failed("c4", [named], `Not read (${named})`),
          failed("c5", [named], `Not read: '${lower}:Example.MD'.`),
          // Not reported, and reported past the paths a detail is read for.
          failed("c6", [mine], `Kept ${lower}:synthetic.txt`),
          failed("c7", [...many, named], named),
          // A colon past a word or before a space, and a hunk's count, are kept.
          failed("c8", [mine], `Not read: ${mine}. In ${cwd}.`),
          failed("c9", [mine], `Plan A: Hunk 1/2 failed at line:4: ${mine}`),
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    expect((shown.items as Frame[]).map((item) => [item.id, item.title, item.detail])).toEqual([
      ["c1", "example.md", DETAIL_PATH_LINE],
      ["c2", "example.md", "example.md"],
      ["c3", "example.md", DETAIL_PATH_LINE],
      ["c4", "example.md", DETAIL_PATH_LINE],
      ["c5", "example.md", DETAIL_PATH_LINE],
      ["c6", "a.md", DETAIL_PATH_LINE],
      ["c7", "n0.md, n1.md, n2.md and 48 more", DETAIL_PATH_LINE],
      ["c8", "a.md", "Not read: a.md. In ."],
      ["c9", "a.md", "Plan A: Hunk 1/2 failed at line:4: a.md"],
    ]);
    await writesNoPath(e, logged, [], [`${lower}:example`, `${lower}:synthetic`]);
  });

  it("in a folder that tells case apart, takes a path in the bot's folder out of a detail only as it is spelled", async (context) => {
    const parent = tempDir("engine-task-files-");
    try {
      execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", parent, "enable"], {
        stdio: "ignore",
      });
    } catch {
      context.skip("this computer does not let a folder tell case apart");
    }
    const e = await engine(parent);
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // Beside the engine's home, another folder by its name in another case, outside the bot's.
    const twin = join(parent, "HOME", "bots", botId);
    mkdirSync(twin, { recursive: true });
    writeFileSync(join(twin, "memo.txt, Qm4 Private Draft"), "not the bot's");
    expect(folder.toLowerCase()).toBe(twin.toLowerCase());
    const failed = (id: string, detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: "memo.txt",
      status: "failed",
      changes: [{ path: join(folder, "memo.txt"), kind: "changed", applied: false }],
      detail,
    });
    const lowerDrive = `${folder.charAt(0).toLowerCase()}${folder.slice(1)}`;
    e.plan(() => [
      [
        // The twin's spelling of the reported path, and of the bot's folder, going on into a name.
        failed("c1", `Kept ${join(twin, "memo.txt")}, Qm4 Private Draft`),
        failed("c2", `Kept ${join(twin, "Qm4 Private Draft.txt")}`),
        // The path as reported, and with its drive in another case: the reason is kept.
        failed("c3", `Hunk 1/2 failed: ${join(folder, "memo.txt")}`),
        failed("c4", `Hunk 2/2 failed: ${lowerDrive}\\memo.txt, so stopped.`),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.id, item.detail])).toEqual([
      ["c1", DETAIL_PATH_LINE],
      ["c2", DETAIL_PATH_LINE],
      ["c3", "Hunk 1/2 failed: memo.txt"],
      ["c4", "Hunk 2/2 failed: memo.txt, so stopped."],
    ]);
    await writesNoPath(e, logged, [twin], ["Qm4", "Private Draft"]);
  });

  it("keeps no part of a path with spaces in a file change's detail, wherever it ends", async () => {
    // The engine's home, and so the bot's folder, in a folder with spaces in its name.
    const parent = join(tempDir("engine-task-files-"), "Qz7 Private Home");
    mkdirSync(parent);
    const e = await engine(parent);
    const logged = logs();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A made-up person's folder, a drive's top folder whose name starts with a space and another
    // computer's: each part with spaces, and a mark found nowhere else.
    const person = "C:\\Users\\Wq4 Lovelace\\Zx9 Plans";
    const top = "C:\\ Vb3 Hidden";
    const unc = "\\\\server.invalid\\Mn2 Share\\Jk8 Folder";
    // A path on another drive, reported, that a longer one beside it begins with.
    const jane = `${parent.startsWith("Z") ? "Y" : "Z"}:\\Jane`;
    const marks = [
      "Qz7",
      "Wq4",
      "Zx9",
      "Vb3",
      "Mn2",
      "Jk8",
      "Rt6",
      "Gf8",
      "Kp3",
      "Hd5",
      basename(shortOf(parent)),
    ];
    const failed = (id: string, paths: string[], detail: string): ScriptStep => ({
      type: "work",
      id,
      kind: "file_change",
      title: paths[0] as string,
      status: "failed",
      changes: paths.map((path) => ({ path, kind: "changed", applied: false })),
      detail,
    });
    e.plan((cwd) => {
      const many = Array.from({ length: 50 }, (_, n) => join(cwd, `n${n}.md`));
      const copy = join(person, "copy.md");
      return [
        [
          // Each path it reported, the bot's folder too, spaces and all, by its name.
          failed("c1", [join(cwd, "a.md")], `Not read: ${join(cwd, "a.md")}. In ${cwd}.`),
          failed("c2", [join(person, "kept.md")], `Kept "${join(person, "kept.md")}"`),
          // Any other, plain, quoted or in JSON, from a drive's top, another computer, by a short
          // name, up out of the bot's folder, or reported past the first 50: no part is kept.
          failed("c3", [join(cwd, "b.md")], `Kept b.md at ${copy} too`),
          failed("c4", [join(cwd, "c.md")], `Kept c.md at "${copy}"`),
          failed("c5", [join(cwd, "d.md")], `Kept d.md at ${JSON.stringify(copy)}`),
          failed("c6", [join(cwd, "e.md")], `Kept e.md at ${top}\\copy.md`),
          failed("c7", [join(cwd, "f.md")], `Kept f.md at ${unc}\\copy.md`),
          failed("c8", [join(cwd, "g.md")], `Kept g.md at ${shortOf(parent)}\\copy.md`),
          failed("c9", [join(cwd, "h.md")], `Kept h.md at ${cwd}\\..\\..\\Zx9 Plans\\copy.md`),
          failed("c10", [...many, join(person, "late.md")], `Kept ${join(person, "late.md")}`),
          // One that only begins with the bot's folder or a path it reported, in another case
          // and with `/`, and goes on past a space.
          failed("c11", [join(cwd, "i.md")], `Kept i.md in "${otherCase(cwd)} Rt6 Sibling"`),
          failed("c12", [jane], `Not read: ${otherCase(jane).replace("\\", "/")} Gf8 Doe`),
          // The same past a mark and a space, as a name can hold them.
          failed("c13", [join(cwd, "j.md")], `Kept j.md in "${otherCase(cwd)}, Kp3 Sibling"`),
          failed("c14", [jane], `Not read: ${otherCase(jane).replace("\\", "/")}. Hd5 Doe`),
          // A path elsewhere ends where a character no Windows name holds comes.
          failed("c15", [jane, join(cwd, "k.md")], `Kept "${jane}" and "${join(cwd, "k.md")}".`),
        ],
      ];
    });
    await turn(e.peer, taskId, 1);
    e.peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(e.peer, (each) => each.t === "task.snapshot");
    e.peer.send({ t: "unfollow", stream: "task", taskId });
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map((item) => [item.id, item.detail])).toEqual([
      ["c1", "Not read: a.md. In ."],
      ["c2", 'Kept "kept.md"'],
      ...["c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13", "c14"].map((id) => [
        id,
        DETAIL_PATH_LINE,
      ]),
      ["c15", 'Kept "Jane" and "k.md".'],
    ]);
    for (const item of items) {
      for (const mark of marks) {
        expect(`${item.title}${item.detail}`.toLowerCase()).not.toContain(mark.toLowerCase());
      }
    }
    await writesNoPath(e, logged, [parent, shortOf(parent), person, top, unc, jane], marks);
  });

  it("names a path outside in a spelling Windows reads through a live link, and for its item in its title, detail and list in the plain spelling once the link is gone", async () => {
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    symlinkSync(away, join(folder, "junction"), "junction");
    e.plan((cwd) => {
      const work = (
        id: string,
        status: WorkItemStatus,
        paths: string[],
        detail: string,
      ): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: "Edit",
        status,
        changes: paths.map((path) => ({ path, kind: "changed" })),
        detail,
      });
      // Two files through the link as Windows opens it: by the folder's name with a period at its
      // end, and by its own stream. Then each as it is.
      const spelled = [
        join(cwd, "junction.", "note.md"),
        join(cwd, "junction::$INDEX_ALLOCATION", "other.md"),
      ];
      const [note, other] = [join(cwd, "junction", "note.md"), join(cwd, "junction", "other.md")];
      return [
        [
          work("w1", "running", spelled, "Editing"),
          { type: "ask", id: "q1", kind: "question", prompt: "Go on?" },
          work("w1", "completed", [note, other], `${note}, Vx2 Private Draft`),
          // Another item reports one only once the link is gone.
          work("w2", "completed", [note], `Kept ${note}, so stopped.`),
        ],
      ];
    });
    await command(e.peer, "message.send", { taskId, text: "Go" });
    const asked = await shownWhen(e.peer, taskId, (shown) =>
      (shown.requests as Frame[]).some((request) => request.status === "open"),
    );
    // The link goes, and the bot's own folder takes its name, before the item completes.
    rmdirSync(join(folder, "junction"));
    mkdirSync(join(folder, "junction"));
    writeFileSync(join(folder, "junction", "note.md"), NOTES);
    const turnId = (asked.turns as Frame[])[0]?.id;
    await command(e.peer, "request.answer", { turnId, requestId: "q1", answer: { text: "Yes" } });
    const shown = await shownWhen(e.peer, taskId, (each) =>
      (each.turns as Frame[]).every((one) => one.status === "finished"),
    );
    expect(
      (shown.items as Frame[]).map((item) => [item.id, item.title, item.detail ?? null]),
    ).toEqual([
      ["w1", "note.md, other.md", DETAIL_PATH_LINE],
      ["w2", "junction/note.md", "Kept junction/note.md, so stopped."],
    ]);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]),
    ).toEqual([
      ["junction/note.md", false, true],
      ["other.md", true, false],
      ["note.md", true, false],
    ]);
    await writesNoPath(e, logged, [away], ["Vx2"]);
  });

  /**
   * One item reports `notes.md` in the folder `plain` and through the junction `linked` beside it,
   * and another in the other order, each twice; the junction goes, and each completes. Checks each
   * report's event, the record, the task's list and its reads, and that no path is kept. `prepare`
   * runs on the bot's folder first.
   */
  async function besideALink(plain: string, linked: string, prepare = (_folder: string) => {}) {
    const e = await engine();
    const logged = logs();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "notes.md"), "not the bot's");
    prepare(folder);
    mkdirSync(join(folder, plain));
    writeFileSync(join(folder, plain, "notes.md"), NOTES);
    symlinkSync(away, join(folder, linked), "junction");
    e.plan((cwd) => {
      const work = (id: string, status: WorkItemStatus, names: string[]): ScriptStep => ({
        type: "work",
        id,
        kind: "file_change",
        title: "Edit",
        status,
        changes: names.map((name) => ({ path: join(cwd, name, "notes.md"), kind: "changed" })),
      });
      return [
        [
          work("w1", "running", [linked, plain]),
          work("w2", "running", [plain, linked]),
          work("w1", "running", [linked, plain]),
          work("w2", "running", [plain, linked]),
          { type: "ask", id: "q1", kind: "question", prompt: "Go on?" },
          work("w1", "completed", [linked, plain]),
          work("w2", "completed", [plain, linked]),
        ],
      ];
    });
    await command(e.peer, "message.send", { taskId, text: "Go" });
    const asked = await shownWhen(e.peer, taskId, (shown) =>
      (shown.requests as Frame[]).some((request) => request.status === "open"),
    );
    rmdirSync(join(folder, linked));
    const turnId = (asked.turns as Frame[])[0]?.id;
    await command(e.peer, "request.answer", { turnId, requestId: "q1", answer: { text: "Yes" } });
    const shown = await shownWhen(e.peer, taskId, (each) =>
      (each.turns as Frame[]).every((one) => one.status === "finished"),
    );
    const path = `${plain.replaceAll(sep, "/")}/notes.md`;
    expect((shown.items as Frame[]).map((item) => [item.id, item.title])).toEqual([
      ["w1", `notes.md, ${path}`],
      ["w2", `${path}, notes.md`],
    ]);
    expect(
      (await files(e.peer, taskId)).map((file) => [file.path, file.outside, file.present]).sort(),
    ).toEqual(
      [
        ["notes.md", true, false],
        [path, false, true],
      ].sort(),
    );
    expect((await readAll(e.peer, taskId, path, 1024)).bytes).toBe(NOTES);
    const through = `${linked.replaceAll(sep, "/")}/notes.md`;
    expect(await read(e.peer, "task.files.file", { taskId, path: through })).toEqual(notListed);
    await writesNoPath(e, logged, [away]);
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    const events = db
      .prepare("SELECT payload_json FROM events WHERE kind = 'item.changed'")
      .all()
      .map((row) => JSON.parse(String(row.payload_json)) as Frame);
    const rows = db.prepare("SELECT path, outside FROM task_changes").all();
    db.close();
    // Each report names the file in the folder by its path there, and the other by its name.
    const ours = { path, kind: "changed" };
    const theirs = { path: "notes.md", kind: "changed", outside: true };
    const statuses = ["running", "running", "running", "running", "completed", "completed"];
    expect(events.map((event) => [event.itemId, event.status, event.changes])).toEqual(
      statuses.map((status, at) =>
        at % 2 === 0 ? ["w1", status, [theirs, ours]] : ["w2", status, [ours, theirs]],
      ),
    );
    expect(rows.map((row) => [row.path, row.outside]).sort()).toEqual(
      [
        ["notes.md", 1],
        [path, 0],
      ].sort(),
    );
  }

  it("keeps a file in the folder beside a junction an item reported, its folder's name shaped as a short name, in either order, each report and once the junction is gone", async () => {
    await besideALink("OTHER~1", "junction");
  });

  it("in a folder that tells case apart, keeps a file in the folder beside a junction an item reported whose name differs from its folder's only by case, in either order, each report and once the junction is gone", async (context) => {
    await besideALink(join("cased", "Drafts"), join("cased", "DRAFTS"), (folder) => {
      mkdirSync(join(folder, "cased"));
      try {
        execFileSync(
          "fsutil.exe",
          ["file", "setCaseSensitiveInfo", join(folder, "cased"), "enable"],
          { stdio: "ignore" },
        );
      } catch {
        context.skip("this computer does not let a folder tell case apart");
      }
    });
  });

  it("treats a junction as a link, and refuses a hard link and what is not a plain file, on every read", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "secret.txt"), "not the bot's");
    mkdirSync(join(folder, "out"));
    symlinkSync(away, join(folder, "junction"), "junction");
    symlinkSync(away, join(folder, "out", "deeper"), "junction");
    symlinkSync(join(away, "secret.txt"), join(folder, "file-link.txt"), "file");
    linkSync(join(away, "secret.txt"), join(folder, "hard.txt"));
    const reported = [
      "junction/secret.txt",
      "out/deeper/secret.txt",
      "junction",
      "hard.txt",
      "file-link.txt",
      "out",
    ];
    e.plan((cwd) => [
      [
        changed(
          "w1",
          reported.map((path) => ({ path: join(cwd, path), kind: "changed" })),
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    // A file reached through a junction or a link is outside: its name alone is kept, so the two
    // reached through a junction are one. A hard link is no plain file of the folder: neither it
    // nor its size is given as there.
    expect(
      (await files(e.peer, taskId)).map((file) => [
        file.path,
        file.outside,
        file.present,
        file.size,
      ]),
    ).toEqual([
      ["out", false, false, null],
      ["file-link.txt", true, false, null],
      ["hard.txt", false, false, null],
      ["junction", true, false, null],
      ["secret.txt", true, false, null],
    ]);
    const answers = async (kind: string, payload: Frame) => ({
      task: await read(e.peer, "task.files.file", { taskId, ...payload }),
      folder: await read(e.peer, kind, { botId, ...payload }),
    });
    for (const path of ["hard.txt", "out"]) {
      expect(await answers("bot.workspace.file", { path })).toEqual({
        task: notPlain,
        folder: notPlain,
      });
    }
    for (const path of ["file-link.txt", "junction"]) {
      expect(await answers("bot.workspace.file", { path })).toEqual({
        task: notListed,
        folder: notPlain,
      });
    }
    for (const path of ["junction/secret.txt", "out/deeper/secret.txt"]) {
      expect(await answers("bot.workspace.file", { path })).toEqual({
        task: notListed,
        folder: notFolder,
      });
    }
    // The folder's list shows a junction as a link and never goes through it, and gives nothing of
    // the file a hard link shares: neither its size nor its time.
    const top = (await read(e.peer, "bot.workspace", { botId })).entries as Frame[];
    expect(top.find((entry) => entry.path === "junction")).toMatchObject({ kind: "link", size: 0 });
    expect(top.find((entry) => entry.path === "hard.txt")).toMatchObject({
      kind: "other",
      size: 0,
      changedAt: 0,
    });
    const out = (await read(e.peer, "bot.workspace", { botId, path: "out" })).entries as Frame[];
    expect(out).toMatchObject([{ path: "out/deeper", kind: "link" }]);
    for (const path of ["junction", "out/deeper"]) {
      expect(await read(e.peer, "bot.workspace", { botId, path })).toEqual(notFolder);
    }
    // A search offers neither what a link leads to nor the hard link that no read opens.
    for (const query of ["secret", "hard"]) {
      expect(await read(e.peer, "bot.workspace.search", { botId, query })).toEqual({
        hits: [],
        complete: true,
      });
    }
  });

  it("never opens a device name or a spelling Windows reads as another name", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "notes.md"), NOTES);
    mkdirSync(join(folder, "out"));
    // A file a program made by a device's name, through `\\?\`, is listed and never opened.
    writeFileSync(`\\\\?\\${join(folder, "nul")}`, "a file named as a device");
    const devices = ["nul", "CON", "aux.txt", "com1", "LPT¹", "out/prn"];
    // Win32 may name `notes.md`, or a link's target in its place, by each of these, which a lookup
    // does not tell: each is listed outside, by its name.
    const streams = ["notes.md::$DATA", "notes.md:hidden"];
    const trailing = ["notes.md.", "notes.md "];
    e.plan((cwd) => [
      [
        changed(
          "w1",
          [...devices, ...streams, ...trailing].map((path) => ({
            path: join(cwd, path),
            kind: "changed",
          })),
        ),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    const listed = await files(e.peer, taskId);
    expect(listed.map((file) => [file.path, file.outside, file.present]).sort()).toEqual(
      [
        ...devices.map((path) => [path, false, false]),
        ...[...streams, ...trailing].map((path) => [path, true, false]),
      ].sort(),
    );
    for (const path of devices) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notInside);
      expect(await read(e.peer, "bot.workspace.file", { botId, path })).toEqual(notInside);
    }
    // The task reads none of the others, as it lists none in the folder. The folder's own read
    // takes no stream, and Node reads a name with its period or space at the end as written.
    for (const path of [...streams, ...trailing]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    for (const path of streams) {
      expect(await read(e.peer, "bot.workspace.file", { botId, path })).toEqual(notInside);
    }
    for (const path of trailing) {
      expect(await read(e.peer, "bot.workspace.file", { botId, path })).toEqual({
        refused: FILE_GONE,
      });
    }
    expect(await read(e.peer, "bot.workspace", { botId, path: "nul" })).toEqual(notInside);
    const top = (await read(e.peer, "bot.workspace", { botId })).entries as Frame[];
    expect(top.find((entry) => entry.path === "nul")).toMatchObject({ kind: "file" });
  });

  it("takes a listed path only in the case it was listed", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "Notes.md"), NOTES);
    e.plan((cwd) => [
      [changed("w1", [{ path: join(cwd, "Notes.md"), kind: "changed" }])],
      [changed("w2", [{ path: join(cwd, "NOTES.MD"), kind: "changed" }])],
    ]);
    await turn(e.peer, taskId, 1);
    expect((await readAll(e.peer, taskId, "Notes.md", 1024)).bytes).toBe(NOTES);
    for (const path of ["notes.md", "NOTES.MD"]) {
      expect(await read(e.peer, "task.files.file", { taskId, path })).toEqual(notListed);
    }
    // The same file named again in another case is listed as it was named, and read by it.
    await turn(e.peer, taskId, 2);
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.present])).toEqual([
      ["NOTES.MD", true],
      ["Notes.md", true],
    ]);
    expect((await readAll(e.peer, taskId, "NOTES.MD", 1024)).bytes).toBe(NOTES);
    // The bot's folder is read as Windows reads it: its own file, case aside.
    expect(await read(e.peer, "bot.workspace.file", { botId, path: "notes.md" })).toMatchObject({
      size: NOTES.length,
      done: true,
    });
  });

  it("orders and pages a folder by exact names, whatever their case", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    mkdirSync(join(folder, "cased"));
    for (const name of ["a.txt", "B.txt", "c.txt"]) writeFileSync(join(folder, "cased", name), "");
    const pages = async (after: string | null) => {
      const seen: string[] = [];
      let mark = after === null ? null : Buffer.from(after).toString("base64url");
      do {
        const page = await read(e.peer, "bot.workspace", {
          botId,
          path: "cased",
          limit: 1,
          after: mark,
        });
        seen.push(...(page.entries as Frame[]).map((entry) => String(entry.name)));
        mark = page.next as string | null;
      } while (mark !== null);
      return seen;
    };
    expect(await pages(null)).toEqual(["B.txt", "a.txt", "c.txt"]);
    // A mark in another case than any name is compared exactly too.
    expect(await pages("A.TXT")).toEqual(["B.txt", "a.txt", "c.txt"]);
    expect(await pages("b.txt")).toEqual(["c.txt"]);
  });

  it("in a folder that tells case apart, lists, pages and reads each name of a case pair", async (context) => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const pair = join(folder, "pair");
    mkdirSync(pair);
    try {
      execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", pair, "enable"], {
        stdio: "ignore",
      });
    } catch {
      context.skip("this computer does not let a folder tell case apart");
    }
    writeFileSync(join(pair, "x.txt"), "lower");
    writeFileSync(join(pair, "X.txt"), "upper");
    e.plan((cwd) => [
      [
        changed("w1", [
          { path: join(cwd, "pair", "x.txt"), kind: "changed" },
          { path: join(cwd, "pair", "X.txt"), kind: "changed" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    const first = await read(e.peer, "bot.workspace", { botId, path: "pair", limit: 1 });
    expect((first.entries as Frame[]).map((entry) => entry.path)).toEqual(["pair/X.txt"]);
    const rest = await read(e.peer, "bot.workspace", { botId, path: "pair", after: first.next });
    expect([(rest.entries as Frame[]).map((entry) => entry.path), rest.next]).toEqual([
      ["pair/x.txt"],
      null,
    ]);
    expect((await files(e.peer, taskId)).map((file) => [file.path, file.size])).toEqual([
      ["pair/X.txt", 5],
      ["pair/x.txt", 5],
    ]);
    expect((await readAll(e.peer, taskId, "pair/X.txt", 1024)).bytes).toBe("upper");
    expect((await readAll(e.peer, taskId, "pair/x.txt", 1024)).bytes).toBe("lower");
  });

  it("lists and reads a file past Windows' old path limit", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const deep = ["d", "e", "f"].map((letter) => letter.repeat(100));
    mkdirSync(join(folder, ...deep), { recursive: true });
    writeFileSync(join(folder, ...deep, "long.md"), NOTES);
    expect(join(folder, ...deep, "long.md").length).toBeGreaterThan(260);
    e.plan((cwd) => [[changed("w1", [{ path: join(cwd, ...deep, "long.md"), kind: "made" }])]]);
    await turn(e.peer, taskId, 1);
    const path = [...deep, "long.md"].join("/");
    expect(await files(e.peer, taskId)).toMatchObject([
      { path, outside: false, present: true, size: NOTES.length },
    ]);
    expect((await readAll(e.peer, taskId, path, 3)).bytes).toBe(NOTES);
    expect(await read(e.peer, "bot.workspace", { botId, path: deep.join("/") })).toMatchObject({
      entries: [{ path, kind: "file", size: NOTES.length }],
    });
    expect(await read(e.peer, "bot.workspace.search", { botId, query: "long" })).toEqual({
      hits: [{ path, name: "long.md" }],
      complete: true,
    });
  });
});
