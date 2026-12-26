import type * as Fs from "node:fs";
import { join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ChangedFile,
  type ScriptStep,
} from "@clawtrate/agents";
import { onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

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
const WINDOWS = process.platform === "win32";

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

export {
  afterLooks,
  changed,
  command,
  engine,
  files,
  holdsPath,
  looking,
  newBot,
  newTask,
  NOTES,
  read,
  readAll,
  readTogether,
  SAY,
  scopes,
  shell,
  shownWhen,
  timeHeld,
  turn,
  until,
  WINDOWS,
};
