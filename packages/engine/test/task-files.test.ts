import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ChangedFile,
  type ScriptStep,
  type WorkItemStatus,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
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
import { EVENT_CHANGES_MAX, ITEM_CHANGES_MAX } from "../src/turns/changes.ts";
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

const SAY: ScriptStep[] = [{ type: "say", pieces: ["Done"] }];
const NOTES = "# Notes\n";
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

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
 * An engine in a new home whose agent plays, in each session it opens, the scripts `plan` gives
 * for the bot's folder; and the owner connected to it.
 */
async function engine() {
  const home = join(tempDir("engine-task-files-"), "home");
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

describe("a task's files", () => {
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
    const homes = [e.home, realpathSync(e.home)];
    for (const text of [...written, ...logged]) {
      for (const home of homes) expect(text).not.toContain(home);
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
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "big.bin"), "");
    truncateSync(join(folder, "big.bin"), FOLDER_FILE_MAX_BYTES + 1);
    const odd = ["link.txt", "linked/secret.txt", "out", "big.bin"];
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
    // A file reached through a link in the bot's folder is outside it: its name alone is given.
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
    for (const path of odd.filter((path) => path !== "big.bin" && path !== "linked/secret.txt")) {
      expect(await refused(path)).toEqual({ refused: "Not a plain file." });
    }
    expect(await refused("linked/secret.txt")).toEqual({
      refused: "A folder in the way is not a folder.",
    });
    expect(await read(e.peer, "task.files.file", { taskId: "nope", path: "notes.md" })).toEqual({
      refused: "No such task.",
    });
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
    ]);
    expect(items[0]?.detail).toBe("File has not been read yet: draft.md");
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
      for (const path of [e.home, realpathSync(e.home), join("/", "home", "someone")]) {
        expect(text).not.toContain(path);
      }
    }
  });

  it("keeps an item's title and events small, and says when a list is cut short", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    const many = ITEM_CHANGES_MAX + 50;
    // Long paths for the files the title names and the first two events carry, short ones after:
    // the item's own event and the next one still carry the most an event can.
    const long = "n".repeat(1000);
    const longOnes = 2 * EVENT_CHANGES_MAX;
    e.plan(() => [
      [
        changed(
          "w1",
          Array.from({ length: many }, (_, n) => ({
            path: n < longOnes ? `${long}/${n}.txt` : `${n}.txt`,
            kind: "made",
          })),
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
    const largest = Math.max(...events.map((event) => JSON.stringify(event).length));
    expect(largest).toBeGreaterThan(EVENT_CHANGES_MAX * long.length);
    expect(largest).toBeLessThan(250_000);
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
  it("lists one folder at a time in name order, links as links, and reads as a task's files are", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const away = tempDir("engine-task-files-away-");
    writeFileSync(join(away, "secret.txt"), "not the bot's");
    mkdirSync(join(folder, "out"));
    writeFileSync(join(folder, "out/report.txt"), "report");
    symlinkSync(away, join(folder, "linked"));
    writeFileSync(join(folder, "bell\u0007.txt"), "");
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
    expect(bell?.path).toBe("bell\u0007.txt");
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
    expect(byName.linked).toMatchObject({ kind: "link" });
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
    for (const name of ["x\u0001", "x\u0002", "y"]) writeFileSync(join(folder, "alike", name), "");
    const seen: string[] = [];
    let after: unknown = null;
    do {
      const page = await read(e.peer, "bot.workspace", { botId, path: "alike", limit: 1, after });
      seen.push(...(page.entries as Frame[]).map((entry) => String(entry.path)));
      after = page.next;
    } while (after !== null);
    expect(seen).toEqual(["alike/x\u0001", "alike/x\u0002", "alike/y"]);
  });

  // Thousands of files: seconds alone, but past the usual limit in a full run on a busy machine.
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
  }, 60_000);
});

describe("a search of a bot's folder by file name", () => {
  it("finds plain files whose names hold the query, case aside, walked as a folder read is", async () => {
    const e = await engine();
    const { botId, folder } = await newBot(e);
    const away = tempDir("engine-search-away-");
    writeFileSync(join(away, "notes.txt"), "not the bot's");
    writeFileSync(join(folder, "Notes.md"), "");
    writeFileSync(join(folder, "notes\u0007.txt"), "");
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
    const found = await read(e.peer, "bot.workspace.search", { botId, query: "NoTe" });
    expect(found).toEqual({
      hits: [
        { path: "Notes.md", name: "Notes.md" },
        { path: "notes\u0007.txt", name: "notes\ufffd.txt" },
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
    expect(await read(e.peer, "bot.workspace.search", { botId, query: "found" })).toEqual({
      hits: [{ path: `${chain(WORKSPACE_SEARCH_MAX_DEPTH)}/found.txt`, name: "found.txt" }],
      complete: false,
    });
    // A folder that reaches the limit with nothing below it is searched whole.
    const { botId: other, folder: shallow } = await newBot(e, "Bo");
    mkdirSync(join(shallow, chain(WORKSPACE_SEARCH_MAX_DEPTH)), { recursive: true });
    expect(await read(e.peer, "bot.workspace.search", { botId: other, query: "x" })).toEqual({
      hits: [],
      complete: true,
    });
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

  // Thousands of files: seconds alone, but past the usual limit in a full run on a busy machine.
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
  }, 60_000);
});
