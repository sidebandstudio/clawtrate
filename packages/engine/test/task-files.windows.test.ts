import type * as Fs from "node:fs";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  constants,
  openSync,
  readFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type * as Threads from "node:worker_threads";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ChangedFile,
  type ScriptStep,
  type WorkItemStatus,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as helper from "../src/bots/hold-windows.ts";
import { FILE_GONE, FILE_UNREADABLE, startEngine } from "../src/index.ts";
import { changeNamer } from "../src/turns/changes.ts";
import { DETAIL_PATH_LINE } from "../src/turns/runner.ts";
import { keepFolderHelper, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

keepFolderHelper();

const looking = vi.hoisted(() => ({
  then: new Map<string, () => void>(),
  before: new Map<string, () => void>(),
  paths: undefined as string[] | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const look = original.lstatSync as (path: Fs.PathLike, ...rest: never[]) => unknown;
  const lstatSync = ((path: Fs.PathLike, ...rest: never[]) => {
    const at = String(path);
    const before = looking.before.get(at);
    looking.before.delete(at);
    before?.();
    looking.paths?.push(at);
    const entry = look(path, ...rest);
    const then = looking.then.get(at);
    looking.then.delete(at);
    then?.();
    return entry;
  }) as typeof original.lstatSync;
  return { ...original, lstatSync, default: { ...original, lstatSync } };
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
async function engine(parent = tempDir("engine-task-files-"), start = startEngine) {
  const home = join(parent, "home");
  let plan: (folder: string) => ScriptStep[][] = () => [SAY];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession: (input) => new ScriptedAgent({ turns: plan(input.cwd) }).openSession(input),
  };
  const started = await start({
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

/**
 * From here on an engine imported anew runs, in place of its helper's `own` script, what `script`
 * makes of it. Each start of one is added to what this returns.
 */
function replaceHelper(script: (own: string) => string): string[] {
  const starts: string[] = [];
  vi.resetModules();
  vi.doMock("node:worker_threads", async (load) => {
    const threads = await load<typeof Threads>();
    return {
      ...threads,
      Worker: class extends threads.Worker {
        constructor(code: string, options: Threads.WorkerOptions) {
          const own = Buffer.from(String(options.workerData), "base64").toString("utf16le");
          const workerData = Buffer.from(script(own), "utf16le").toString("base64");
          super(code, { ...options, workerData });
          starts.push("helper");
        }
      },
    };
  });
  onTestFinished(() => {
    vi.doUnmock("node:worker_threads");
    vi.resetModules();
  });
  return starts;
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

/** How the folder `out` is swapped for a junction to `away` as files in it are looked at. */
function swaps(out: string, aside: string, away: string) {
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
  return { swap, restore, reset, repeat };
}

describe.runIf(process.platform === "win32")("a task's files and a bot's folder on Windows", () => {
  it("#2111 F-152: omits unchecked entries while reading and recording task files", async () => {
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
    const { swap, restore, reset, repeat } = swaps(out, aside, away);
    onTestFinished(reset);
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
    expect.soft(await read(e.peer, "task.files", { taskId })).toEqual({
      files: [],
      unchecked: 1,
      complete: true,
      next: null,
    });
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
    expect.soft(await read(e.peer, "task.files.file", { taskId, path: "out/secret.md" })).toEqual({
      refused: "That file is not one the task changed.",
    });
    expect((await readAll(e.peer, taskId, path, 3)).bytes).toBe(NOTES);
  });

  it("#6099: an engine closes within five seconds while a folder waits for a helper that hasn't started", async () => {
    // A real PowerShell that never says it is ready.
    const starts = replaceHelper(() => "[Threading.Thread]::Sleep(60000)");
    const { startEngine: start } = await import("../src/index.ts");
    const e = await engine(undefined, start);
    const { botId } = await newBot(e);
    e.peer.send({ t: "read", id: "waits", kind: "bot.workspace", payload: { botId } });
    // A read answered after it says that the folder is being read.
    await read(e.peer, "devices.list", {});
    const from = performance.now();
    await e.started.close();
    expect(performance.now() - from).toBeLessThan(5_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(starts).toEqual(["helper"]);
  }, 40_000);

  /** A task whose run is over and reported `plan.md`, in an engine with the helper `replaceHelper` set. */
  async function reported() {
    const { startEngine: start } = await import("../src/index.ts");
    const e = await engine(undefined, start);
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    writeFileSync(join(folder, "plan.md"), NOTES);
    e.plan(() => [[changed("first", [{ path: "plan.md", kind: "made" }])]]);
    await turn(e.peer, taskId, 1);
    return { ...e, folder, taskId };
  }

  it("#6400: an engine opens and works while its helper still starts, and a file a run made opens once the helper has checked it", async () => {
    const resume = join(tempDir("engine-late-helper-"), "resume");
    const waits = `while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(20) }`;
    const starts = replaceHelper((own) => `${waits}\n${own}`);
    const { started, peer, taskId } = await reported();
    let given = false;
    const page = read(await owner(started.port), "task.files", { taskId });
    const answered = () => (given = true);
    void page.then(answered, answered);
    await read(peer, "devices.list", {});
    expect(given).toBe(false);
    writeFileSync(resume, "");
    const made = { path: "plan.md", outside: false, present: true, size: NOTES.length };
    const { files: listed, unchecked } = await page;
    expect(listed).toMatchObject([made]);
    expect(unchecked).toBeUndefined();
    expect((await readAll(peer, taskId, "plan.md", 3)).bytes).toBe(NOTES);
    expect(starts).toEqual(["helper"]);
    // The run waits up to ten seconds for the helper before it goes on.
  }, 40_000);

  it("#8703: a file put in place of the run's before a late helper answers is never listed or read as the run's", async () => {
    const resume = join(tempDir("engine-late-helper-"), "resume");
    const waits = `while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(20) }`;
    const starts = replaceHelper((own) => `${waits}\n${own}`);
    const { startEngine: start } = await import("../src/index.ts");
    const e = await engine(undefined, start);
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    for (const name of ["kept.md", "plan.md"]) writeFileSync(join(folder, name), NOTES);
    e.plan(() => [
      [
        changed("first", [
          { path: "kept.md", kind: "made" },
          { path: "plan.md", kind: "made" },
        ]),
      ],
    ]);
    // The run waits up to ten seconds for the helper before it goes on.
    await turn(e.peer, taskId, 1);
    writeFileSync(join(folder, "new.tmp"), "put there by someone else");
    renameSync(join(folder, "new.tmp"), join(folder, "plan.md"));
    writeFileSync(resume, "");
    const page = await read(e.peer, "task.files", { taskId });
    expect(page).toMatchObject({ files: [{ path: "kept.md", present: true }], unchecked: 1 });
    expect(await read(e.peer, "task.files.file", { taskId, path: "plan.md" })).toEqual({
      refused: "That file is not one the task changed.",
    });
    expect((await readAll(e.peer, taskId, "kept.md", 3)).bytes).toBe(NOTES);
    expect(starts).toEqual(["helper"]);
  }, 40_000);

  it("#8703: a file whose late check came after its run ended stays the bot's when a program saves a new one over it", async () => {
    const resume = join(tempDir("engine-late-helper-"), "resume");
    const waits = `while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(20) }`;
    const starts = replaceHelper((own) => `${waits}\n${own}`);
    const looks = vi.spyOn(await import("../src/bots/hold-windows.ts"), "onceHelperAnswers");
    onTestFinished(() => looks.mockRestore());
    // The run waits up to ten seconds for the helper before it goes on.
    const { folder, peer, taskId } = await reported();
    await vi.waitFor(() => expect(looks).toHaveBeenCalledTimes(1));
    writeFileSync(resume, "");
    // Nobody opened the list or the file.
    expect(await looks.mock.results[0]!.value).toBe(true);
    const saved = "saved again";
    writeFileSync(join(folder, "new.tmp"), saved);
    renameSync(join(folder, "new.tmp"), join(folder, "plan.md"));
    const page = await read(peer, "task.files", { taskId });
    expect(page).toMatchObject({ files: [{ path: "plan.md", present: true, size: saved.length }] });
    expect(page.unchecked).toBeUndefined();
    expect((await readAll(peer, taskId, "plan.md", 20)).bytes).toBe(saved);
    expect(starts).toEqual(["helper"]);
  }, 40_000);

  it("#6400: a run that starts with the engine never takes a file put in place of its own for it, with a helper later than five seconds", async () => {
    const resume = join(tempDir("engine-late-helper-"), "resume");
    const waits = `while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(20) }`;
    const starts = replaceHelper((own) => `${waits}\n${own}`);
    const { startEngine: start } = await import("../src/index.ts");
    const e = await engine(undefined, start);
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const out = join(folder, "out");
    const away = tempDir("engine-task-files-away-");
    mkdirSync(out);
    writeFileSync(join(away, "sample.md"), "only outside the bot's folder");
    const { repeat, reset } = swaps(out, join(folder, "aside"), away);
    onTestFinished(reset);
    e.plan(() => [[changed("first", [{ path: join(out, "sample.md"), kind: "changed" }])]]);
    // Only the helper tells that the file looked at is another one.
    repeat("sample.md");
    // Past the five seconds a later run waits, and within the ten this one does.
    const late = new Promise((resolve) => setTimeout(resolve, 5_500));
    await Promise.all([turn(e.peer, taskId, 1), late.then(() => writeFileSync(resume, ""))]);
    reset();
    writeFileSync(join(out, "sample.md"), NOTES);
    expect(await files(e.peer, taskId)).toMatchObject([
      { path: "sample.md", outside: true, size: null, present: false },
    ]);
    expect(await read(e.peer, "task.files.file", { taskId, path: "out/sample.md" })).toEqual({
      refused: "That file is not one the task changed.",
    });
    expect(starts).toEqual(["helper"]);
  }, 40_000);

  it("#6400: with a helper that ends and never answered, an engine opens and works, and gives no file a run made", async () => {
    replaceHelper(() => "[Threading.Thread]::Sleep(6000)");
    const { peer, taskId } = await reported();
    expect(await read(peer, "task.files", { taskId })).toMatchObject({ files: [], unchecked: 1 });
    expect(await read(peer, "task.files.file", { taskId, path: "plan.md" })).toEqual({
      refused: FILE_UNREADABLE,
    });
    // The run waits up to ten seconds for the helper before it goes on.
  }, 40_000);

  it("#2111: a turn prepares file reports before opening the session and releases them at the end", async () => {
    const { prepareReports } = helper;
    const calls: string[] = [];
    const prepare = vi.spyOn(helper, "prepareReports").mockImplementation(async () => {
      const done = await prepareReports();
      calls.push("ready");
      return () => {
        calls.push("released");
        done();
      };
    });
    onTestFinished(() => {
      prepare.mockRestore();
    });
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    e.plan(() => {
      calls.push("session");
      return [[changed("first", [{ path: "plan.md", kind: "changed" }])]];
    });
    await turn(e.peer, taskId, 1);
    await vi.waitFor(() => expect(calls).toEqual(["ready", "session", "released"]));
  });

  it("#2111: a regular file in place of a parent leaves the task's other files available", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const nested = "notes/plan.md";
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, nested), NOTES);
    writeFileSync(join(folder, "other.md"), NOTES);
    e.plan(() => [
      [
        changed("first", [
          { path: nested, kind: "made" },
          { path: "other.md", kind: "made" },
        ]),
      ],
    ]);
    await turn(e.peer, taskId, 1);
    renameSync(join(folder, "notes"), join(folder, "old"));
    writeFileSync(join(folder, "notes"), NOTES);
    const page = await read(e.peer, "task.files", { taskId });
    expect(page).not.toHaveProperty("unchecked");
    expect(page.files).toMatchObject([
      { path: "other.md", present: true },
      { path: nested, present: false },
    ]);
  });

  it("#2111 F-446: shows the latest size and time when a listed file is edited", async () => {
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
  });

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

  it("#2111: names each spelling of a path in the bot's folder by its path there, and any other by its name", async () => {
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

  it("#2111: a bot's own files are recognised however Windows spells the folder", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const short = shortOf(folder);
    expect(short, "this disk makes no short names").not.toBe(folder);
    const path = "plan.md";
    writeFileSync(join(folder, path), NOTES);
    e.plan(() => [[changed("first", [{ path: join(short, path), kind: "changed" }])]]);
    await turn(e.peer, taskId, 1);
    const writer = openSync(join(folder, path), "a");
    try {
      expect(await files(e.peer, taskId)).toMatchObject([
        { path, outside: false, present: true, size: NOTES.length },
      ]);
      expect((await readAll(e.peer, taskId, path, 1024)).bytes).toBe(NOTES);
      expect(await read(e.peer, "bot.workspace.file", { botId, path })).toMatchObject({
        bytes: Buffer.from(NOTES).toString("base64"),
      });
    } finally {
      closeSync(writer);
    }
  });

  it("#2111: a failed change doesn't show the folder's full path", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    e.plan((cwd) => {
      const path = join(cwd, "plan.md");
      const spellings = [
        path,
        path.replaceAll("\\", "/"),
        otherCase(path[0]!) + path.slice(1),
        path.replaceAll("\\", "\\\\"),
      ];
      return [
        spellings.map((spelling, i): ScriptStep => ({
          type: "work",
          id: `change-${i}`,
          kind: "file_change",
          title: path,
          status: "failed",
          changes: [{ path, kind: "changed", applied: false }],
          detail: `Could not write ${spelling}: it is open elsewhere`,
        })),
      ];
    });
    await turn(e.peer, taskId, 1);
    const shown = await shownWhen(e.peer, taskId, () => true);
    const items = (shown.items as Frame[]).filter((item) => item.kind === "file_change");
    expect(items.map(({ title, detail }) => [title, detail])).toEqual(
      Array(4).fill(["plan.md", "Could not write plan.md: it is open elsewhere"]),
    );
  });

  it("#2111: names a path that gives the bot's folder by its short (8.3) or long names by its path there", async () => {
    const probe = tempDir("engine-task-files-");
    expect(shortOf(probe), "this disk makes no short names").not.toBe(probe);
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

  it("#2111: keeps no spelling of the bot's folder, nor of a home it was not given, in a file change's detail", async () => {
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

  it("#2111: names a path by another name of the bot's folder outside in its title, detail and list once another folder takes that name, and reads no file by it", async () => {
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

  it("#2111: names a path by the bot's folder outside for its item in its title, detail and list once the item gave it by another name that leads elsewhere now, in either order, and reads no file by it", async () => {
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

  it("#2111: keeps no name with a drive before it in a file change's detail, reported or not, but where the reported name takes its place", async () => {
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

  it("#2111: in a folder that tells case apart, takes a path in the bot's folder out of a detail only as it is spelled", async () => {
    const parent = tempDir("engine-task-files-");
    execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", parent, "enable"], {
      stdio: "ignore",
    });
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

  it("#2111: keeps no part of a path with spaces in a file change's detail, wherever it ends", async () => {
    // The engine's home, and so the bot's folder, in a folder with spaces in its name.
    const parent = join(tempDir("engine-task-files-"), "Qz7 Private Home");
    mkdirSync(parent);
    const e = await engine(parent);
    const logged = logs();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    // A made-up person's folder, a drive's top folder whose name starts with a space and another
    // computer's: each part with spaces, and a mark found nowhere else.
    const person = "C:\\Fixtures\\Wq4 Sample\\Zx9 Plans";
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

  it("#2111: names a path outside in a spelling Windows reads through a live link, and for its item in its title, detail and list in the plain spelling once the link is gone", async () => {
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

  it("#2111: keeps a file in the folder beside a junction an item reported, its folder's name shaped as a short name, in either order, each report and once the junction is gone", async () => {
    await besideALink("OTHER~1", "junction");
  });

  it("#2111: in a folder that tells case apart, keeps a file in the folder beside a junction an item reported whose name differs from its folder's only by case, in either order, each report and once the junction is gone", async () => {
    await besideALink(join("cased", "Drafts"), join("cased", "DRAFTS"), (folder) => {
      mkdirSync(join(folder, "cased"));
      execFileSync(
        "fsutil.exe",
        ["file", "setCaseSensitiveInfo", join(folder, "cased"), "enable"],
        { stdio: "ignore" },
      );
    });
  });

  it("#2111: a locked task file stays listed and can be previewed once the lock is released", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const path = "plan.txt";
    writeFileSync(join(folder, path), "Plan");
    e.plan(() => [[changed("w1", [{ path, kind: "made" }])]]);
    await turn(e.peer, taskId, 1);
    const preview = () => read(e.peer, "task.files.file", { taskId, path });
    const held = openSync(join(folder, path), constants.O_RDONLY | 0x10000000);
    try {
      expect(await files(e.peer, taskId)).toMatchObject([{ path, present: true, size: 4 }]);
      expect(await preview()).toEqual({ refused: FILE_UNREADABLE });
    } finally {
      closeSync(held);
    }
    expect(await preview()).toMatchObject({ bytes: Buffer.from("Plan").toString("base64") });
  });

  it("#2111: treats a junction as a link, and refuses a hard link and what is not a plain file, on every read", async () => {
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
    const held = openSync(join(away, "secret.txt"), constants.O_RDONLY | 0x10000000);
    try {
      expect(() => readFileSync(join(folder, "hard.txt"))).toThrow(
        expect.objectContaining({ code: "EBUSY" }),
      );
      expect(await answers("bot.workspace.file", { path: "hard.txt" })).toEqual({
        task: notPlain,
        folder: notPlain,
      });
    } finally {
      closeSync(held);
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

  it("#2111: never opens a device name or a spelling Windows reads as another name", async () => {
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

  it("#2111: takes a listed path only in the case it was listed", async () => {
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

  it("#2111: orders and pages a folder by exact names, whatever their case", async () => {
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

  it("#2111: in a folder that tells case apart, lists, pages and reads each name of a case pair", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const pair = join(folder, "pair");
    mkdirSync(pair);
    execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", pair, "enable"], {
      stdio: "ignore",
    });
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

  it("#2111: lists and reads a file past Windows' old path limit", async () => {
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
