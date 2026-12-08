import { execFileSync } from "node:child_process";
import {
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
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, FOLDER_FILE_MAX_BYTES, FOLDER_PAGE, startEngine } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A caller without `read`, for the one test that needs one.
const scopes = vi.hoisted(() => ({ withoutRead: false }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      return scopes.withoutRead ? given?.filter((scope) => scope !== "read") : given;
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
        outside: true,
        change: "changed",
        at: expect.any(Number),
        turnId: first,
        present: false,
        size: null,
      },
      {
        path: "old.txt",
        outside: false,
        change: "removed",
        at: expect.any(Number),
        turnId: first,
        present: false,
        size: null,
      },
      {
        path: "out/report.txt",
        outside: false,
        change: "changed",
        at: expect.any(Number),
        turnId: first,
        present: true,
        size: 6,
      },
      {
        path: "notes.md",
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
    expect(await read(e.peer, "task.files", { taskId: quiet })).toEqual({ files: [], next: null });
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
    const present = Object.fromEntries(
      (await files(e.peer, taskId)).map((file) => [file.path, [file.present, file.size]]),
    );
    expect(present).toMatchObject({
      "notes.md": [true, NOTES.length],
      "link.txt": [false, null],
      "linked/secret.txt": [false, null],
      out: [false, null],
      "big.bin": [true, FOLDER_FILE_MAX_BYTES + 1],
    });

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

  it("is read only by a caller that may read", async () => {
    const e = await engine();
    const { botId } = await newBot(e);
    const taskId = await newTask(e.peer, botId);
    scopes.withoutRead = true;
    onTestFinished(() => void (scopes.withoutRead = false));
    const peer = await connect(e.started.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    const asked: [string, Frame][] = [
      ["task.files", { taskId }],
      ["task.files.file", { taskId, path: "notes.md" }],
      ["bot.workspace", { botId }],
      ["bot.workspace.file", { botId, path: "AGENTS.md" }],
    ];
    for (const [kind, payload] of asked) {
      expect(await read(peer, kind, payload)).toEqual({ refused: "not allowed" });
    }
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
    const top = await read(e.peer, "bot.workspace", { botId });
    const entries = top.entries as Frame[];
    const names = entries.map((entry) => entry.name as string);
    expect(names).toEqual([...names].sort());
    expect(names).toContain("bell\ufffd.txt");
    expect(names).toContain("\ufffdevil.txt");
    expect(names.some((name) => /[\p{Cc}\u202e]/u.test(name))).toBe(false);
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(byName["bot.json"]).toMatchObject({ kind: "file", engine: true });
    expect(byName["CLAUDE.md"]).toMatchObject({ kind: "file", engine: true });
    expect(byName["AGENTS.md"]).toMatchObject({ kind: "file", engine: false });
    expect(byName.out).toMatchObject({ kind: "folder", engine: false });
    expect(byName.linked).toMatchObject({ kind: "link" });
    expect(top.next).toBeNull();

    expect(await read(e.peer, "bot.workspace", { botId, path: "out" })).toEqual({
      entries: [
        { name: "report.txt", kind: "file", size: 6, changedAt: expect.any(Number), engine: false },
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
    expect((first.entries as Frame[]).length).toBe(FOLDER_PAGE);
    expect(first.next).toBe(`${String(FOLDER_PAGE - 1).padStart(4, "0")}.txt`);
    const rest = await read(e.peer, "bot.workspace", { botId, path: "many", after: first.next });
    expect((rest.entries as Frame[]).map((entry) => entry.name)).toEqual([
      `0${FOLDER_PAGE}.txt`,
      `0${FOLDER_PAGE + 1}.txt`,
      `0${FOLDER_PAGE + 2}.txt`,
    ]);
    expect(rest.next).toBeNull();
    const two = await read(e.peer, "bot.workspace", { botId, path: "many", limit: 2 });
    expect([(two.entries as Frame[]).length, two.next]).toEqual([2, "0001.txt"]);
  });
});
