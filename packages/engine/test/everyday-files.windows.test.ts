// What a person does every day with a bot's files, on a real Windows disk: the files a task
// changed, the bot's folder, a file sent with a message and one the bot sends back. Each case runs
// a whole engine in a temporary home, with the scripted agent as the bot's program. A file another
// program has open is held by Windows PowerShell. Every name and text is invented.
import { execFileSync, spawn } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ChangedFile,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { FILE_UNREADABLE, startEngine } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const SAY: ScriptStep = { type: "say", pieces: ["Done"] };

/** A completed work item that changed these files, as an agent reports it. */
const changed = (id: string, changes: ChangedFile[]): ScriptStep => ({
  type: "work",
  id,
  kind: "file_change",
  title: "Edit",
  status: "completed",
  changes,
});

/** A file handed to a turn, and what its path held as the turn began. */
interface Handed {
  name: string | undefined;
  path: string;
  bytes: Buffer;
}

/** A bot with a task, on an engine whose home has the name the system gives it in full. */
async function bot() {
  const home = join(realpathSync.native(tempDir("engine-everyday-files-")), "home");
  let steps: ScriptStep[] = [SAY];
  const handed: Handed[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const session = await new ScriptedAgent({ turns: [steps] }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          for (const { name, path } of turn.files)
            handed.push({ name, path, bytes: readFileSync(path) });
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" }),
  );
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const taskId = made(await command(peer, "task.create", { botId, title: "Plan" }));
  return {
    home,
    engine,
    peer,
    botId,
    taskId,
    handed,
    folder: join(home, "bots", botId),
    /** Sends a message and answers the task once its one turn, of these steps, has ended. */
    async run(next: ScriptStep[], files: string[] = []): Promise<Frame> {
      steps = [...next, SAY];
      const sent = await command(peer, "message.send", { taskId, text: "Go", files });
      expect(sent).toMatchObject({ ok: true });
      for (;;) {
        peer.send({ t: "follow", stream: "task", taskId });
        const shown = await until(
          peer,
          (each) => each.t === "task.snapshot" && each.taskId === taskId,
        );
        peer.send({ t: "unfollow", stream: "task", taskId });
        const [turn] = shown.turns as Frame[];
        expect(turn?.status, JSON.stringify(turn)).not.toBe("failed");
        if (turn?.status === "finished") return shown;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    },
    /** The task's changed files, by their paths. */
    async files(): Promise<Record<string, Frame>> {
      const { files } = await read(peer, "task.files", { taskId });
      return Object.fromEntries((files as Frame[]).map((file) => [String(file.path), file]));
    },
    /** What opening a changed file gives: its text, or why it was refused. */
    open: (path: string) => opened(peer, "task.files.file", { taskId, path }),
    /** The same for a file of the bot's folder. */
    openInFolder: (path: string) => opened(peer, "bot.workspace.file", { botId, path }),
  };
}

const made = (result: Frame): string => (result.made as string[])[0] as string;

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

/** A read's or a call's answer: its value, or why it was refused. */
async function read(peer: Peer, kind: string, payload: Frame, t = "read"): Promise<Frame> {
  const id = `r-${++ids}`;
  peer.send({ t, id, kind, payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  return answer.ok === true ? (answer.value as Frame) : { refused: answer.reason };
}

async function opened(peer: Peer, kind: string, payload: Frame): Promise<unknown> {
  const piece = await read(peer, kind, payload);
  return piece.refused === undefined
    ? Buffer.from(String(piece.bytes), "base64").toString()
    : { refused: piece.refused };
}

/** A person's file, put in one piece and ready to send: its id. */
async function put(peer: Peer, taskId: string, name: string, bytes: Buffer): Promise<string> {
  const begun = await read(peer, "file.put.begin", { taskId, name, size: bytes.length }, "call");
  expect(begun.refused, name).toBeUndefined();
  const { uploadId } = begun;
  await read(
    peer,
    "file.put.piece",
    { uploadId, offset: 0, bytes: bytes.toString("base64") },
    "call",
  );
  const ended = await read(peer, "file.put.end", { uploadId }, "call");
  expect(ended.refused, name).toBeUndefined();
  return String(ended.fileId);
}

/** Holds `path` open in another program that shares it as `share` says, until `release`. */
async function heldOpen(path: string, share: "None" | "ReadWrite") {
  const program = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const script =
    "$ErrorActionPreference='Stop'\n" +
    "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','ReadWrite',$env:CLAWTRATE_SHARE)\n" +
    "[Console]::Out.WriteLine('held')\n" +
    "[void][Console]::In.ReadToEnd()\n" +
    "$f.Close()";
  const child = spawn(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CLAWTRATE_HELD: path, CLAWTRATE_SHARE: share },
    windowsHide: true,
  });
  let said = "";
  child.stderr.on("data", (data: Buffer) => (said += String(data)));
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", (error) => {
      said += error.message;
      resolve();
    });
  });
  const release = async () => {
    child.stdin.end();
    await ended;
  };
  onTestFinished(release);
  await Promise.race([
    new Promise((resolve) => child.stdout.once("data", resolve)),
    ended.then(() => {
      throw new Error(`The other program ended first: ${said}`);
    }),
  ]);
  return { release };
}

/** Everything the record holds of what happened, as text. */
function recorded(home: string): string {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    return [
      "SELECT payload_json AS text FROM events",
      "SELECT COALESCE(error, '') || made_json AS text FROM receipts",
      "SELECT title || detail_json || COALESCE(changes_json, '') AS text FROM items",
      "SELECT path AS text FROM task_changes",
    ]
      .flatMap((query) => db.prepare(query).all())
      .map((row) => String(row.text))
      .join("\n");
  } finally {
    db.close();
  }
}

describe.runIf(process.platform === "win32")("a bot's files, every day on Windows", () => {
  it("#2111: a task lists the files its bot made, changed and removed, and opens each, however the bot spells their paths", async () => {
    const ada = await bot();
    const { folder } = ada;
    mkdirSync(join(folder, "Reports/May"), { recursive: true });
    writeFileSync(join(folder, "plan.md"), "the plan");
    writeFileSync(join(folder, "Reports/summary.txt"), "the summary");
    writeFileSync(join(folder, "Reports/May/costs.csv"), "the costs");
    writeFileSync(join(folder, "Reports/May/notes.txt"), "the notes");
    writeFileSync(join(folder, "old.txt"), "old");
    rmSync(join(folder, "old.txt"));
    const otherDrive = (path: string) => path.replace(/^[A-Z]/, (drive) => drive.toLowerCase());
    await ada.run([
      changed("w1", [{ path: join(folder, "plan.md"), kind: "changed" }]),
      changed("w2", [{ path: otherDrive(join(folder, "Reports/summary.txt")), kind: "made" }]),
      changed("w3", [
        { path: `${folder.replaceAll("\\", "/")}/Reports\\May/costs.csv`, kind: "made" },
      ]),
      changed("w4", [{ path: `${folder.toUpperCase()}\\Reports\\May\\notes.txt`, kind: "made" }]),
      changed("w5", [{ path: ".\\old.txt", kind: "removed" }]),
    ]);
    expect(await ada.files()).toMatchObject({
      "plan.md": { change: "changed", outside: false, present: true, size: 8 },
      "Reports/summary.txt": { change: "made", outside: false, present: true, size: 11 },
      "Reports/May/costs.csv": { change: "made", outside: false, present: true, size: 9 },
      "Reports/May/notes.txt": { change: "made", outside: false, present: true, size: 9 },
      "old.txt": { change: "removed", outside: false, present: false, size: null },
    });
    expect(await ada.open("plan.md")).toBe("the plan");
    expect(await ada.open("Reports/summary.txt")).toBe("the summary");
    expect(await ada.open("Reports/May/costs.csv")).toBe("the costs");
    expect(await ada.open("Reports/May/notes.txt")).toBe("the notes");
    // Only a path as it is listed opens, also where Windows would find the file by another one.
    expect(await ada.open("PLAN.md")).toEqual({
      refused: "That file is not one the task changed.",
    });
  }, 60_000);

  it("#2111: a file whose path is longer than 260 characters is listed, found in its folder and opens", async () => {
    const ada = await bot();
    const deep = Array.from({ length: 5 }, (_, n) => `${n} ${"long folder name ".repeat(3)}end`);
    const path = [...deep, "plan.md"].join("/");
    mkdirSync(join(ada.folder, ...deep), { recursive: true });
    writeFileSync(join(ada.folder, path), "the plan");
    expect(join(ada.folder, path).length).toBeGreaterThan(260);
    await ada.run([changed("w1", [{ path: join(ada.folder, path), kind: "made" }])]);
    expect(await ada.files()).toMatchObject({ [path]: { outside: false, present: true, size: 8 } });
    expect(await ada.open(path)).toBe("the plan");
    const inside = await read(ada.peer, "bot.workspace", {
      botId: ada.botId,
      path: deep.join("/"),
    });
    expect(inside.entries).toMatchObject([{ name: "plan.md", path, kind: "file", size: 8 }]);
    expect(await ada.openInFolder(path)).toBe("the plan");
  }, 60_000);

  it("#2111: the bot's folder shows names with spaces and accents as they are, and each opens", async () => {
    const ada = await bot();
    // The second é is an e and an accent of its own: another file, shown alike.
    const names = ["Café.txt", "Cafe\u0301.txt", "名前.txt", "my plan (final) & more.txt"];
    mkdirSync(join(ada.folder, "Été 2027/Mes notes"), { recursive: true });
    for (const name of names)
      writeFileSync(join(ada.folder, "Été 2027/Mes notes", name), `text of ${name}`);
    const inside = async (path: string) => {
      const page = await read(ada.peer, "bot.workspace", { botId: ada.botId, path });
      return (page.entries as Frame[] | undefined)?.map((entry) => entry.path) ?? page;
    };
    expect(await inside("")).toContain("Été 2027");
    expect(await inside("Été 2027")).toEqual(["Été 2027/Mes notes"]);
    const paths = names.map((name) => `Été 2027/Mes notes/${name}`);
    expect(await inside("Été 2027/Mes notes")).toEqual([...paths].sort());
    for (const [index, path] of paths.entries())
      expect(await ada.openInFolder(path)).toBe(`text of ${names[index]}`);
  }, 60_000);

  it("#2111: names that differ only by case are each listed once, a page at a time, and each opens its own file", async () => {
    const ada = await bot();
    const cased = join(ada.folder, "cased");
    mkdirSync(cased);
    execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", cased, "enable"], {
      encoding: "utf8",
    });
    const names = ["PLAN.txt", "Plan.txt", "plan.txt"];
    for (const name of names) writeFileSync(join(cased, name), `text of ${name}`);
    expect(readdirSync(cased).sort()).toEqual(names);
    const seen: unknown[] = [];
    let after: unknown = null;
    do {
      const page = await read(ada.peer, "bot.workspace", {
        botId: ada.botId,
        path: "cased",
        limit: 1,
        after,
      });
      expect(page.refused).toBeUndefined();
      seen.push(...(page.entries as Frame[]).map((entry) => entry.name));
      after = page.next;
    } while (after !== null && seen.length < 10);
    expect(seen).toEqual(names);
    await ada.run([
      changed(
        "w1",
        names.map((name) => ({ path: join(cased, name), kind: "made" })),
      ),
    ]);
    for (const name of names) {
      expect(await ada.openInFolder(`cased/${name}`)).toBe(`text of ${name}`);
      expect(await ada.open(`cased/${name}`)).toBe(`text of ${name}`);
    }
  }, 60_000);

  it("#2111: a file open in another program opens too, and one that program keeps to itself says so until it lets go", async () => {
    const ada = await bot();
    writeFileSync(join(ada.folder, "shared.txt"), "shared");
    writeFileSync(join(ada.folder, "locked.txt"), "locked");
    await heldOpen(join(ada.folder, "shared.txt"), "ReadWrite");
    const { release } = await heldOpen(join(ada.folder, "locked.txt"), "None");
    const top = await read(ada.peer, "bot.workspace", { botId: ada.botId });
    expect(top.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "locked.txt", kind: "file", size: 6 }),
        expect.objectContaining({ path: "shared.txt", kind: "file", size: 6 }),
      ]),
    );
    expect(await ada.openInFolder("shared.txt")).toBe("shared");
    expect(await ada.openInFolder("locked.txt")).toEqual({ refused: FILE_UNREADABLE });
    await release();
    expect(await ada.openInFolder("locked.txt")).toBe("locked");
  }, 60_000);

  it("#2112: the bot opens a picture and files sent under names Windows reserves or refuses, and the person opens each again", async () => {
    const ada = await bot();
    const sent: [string, Buffer][] = [
      ["Été (1).PNG", PICTURE],
      ["aux.txt", Buffer.from("a reserved name")],
      ["what now?.txt", Buffer.from("characters Windows refuses")],
      ['<a|b> "c"*.txt', Buffer.from("more of them")],
      ["ends in a dot.", Buffer.from("a dot Windows drops")],
      ["notes.txt", Buffer.from("small letters")],
      ["NOTES.TXT", Buffer.from("capitals")],
    ];
    const fileIds: string[] = [];
    for (const [name, bytes] of sent) fileIds.push(await put(ada.peer, ada.taskId, name, bytes));
    await ada.run([], fileIds);
    expect(ada.handed.map(({ name, bytes }) => [name, bytes])).toEqual(sent);
    // Each copy is a file of its own under the very name its path says, in the task's folder.
    for (const { path, name } of ada.handed) {
      expect(readdirSync(dirname(path)), name).toEqual([basename(path)]);
      expect(dirname(dirname(path)), name).toBe(join(ada.home, "task-files", ada.taskId));
    }
    for (const [index, fileId] of fileIds.entries()) {
      const [name, bytes] = sent[index]!;
      const again = await read(ada.peer, "task.file", { taskId: ada.taskId, fileId });
      expect([again.name, again.bytes]).toEqual([name, bytes.toString("base64")]);
    }
  }, 60_000);

  it("#2112: a file the bot sends back keeps its name and opens whole, also once the bot removes its own", async () => {
    const ada = await bot();
    mkdirSync(join(ada.folder, "Été"));
    const path = "Été/Trip plan (final).png";
    writeFileSync(join(ada.folder, path), PICTURE);
    const shown = await ada.run([
      { type: "tool", id: "call-1", tool: "send_file", input: { path, caption: "The plan" } },
    ]);
    const message = (shown.messages as Frame[]).find((each) => each.file != null);
    const file = message?.file as Frame | undefined;
    expect(file, JSON.stringify(shown.items)).toMatchObject({
      name: "Trip plan (final).png",
      type: "image/png",
      size: PICTURE.length,
    });
    rmSync(join(ada.folder, path));
    const again = await read(ada.peer, "task.file", { taskId: ada.taskId, fileId: file!.id });
    expect(again).toMatchObject({ bytes: PICTURE.toString("base64"), done: true });
  }, 60_000);

  it("#2111: a file on another drive, on a network share or past a junction is named only and never opens, and no full path is kept", async () => {
    const ada = await bot();
    const { folder } = ada;
    const away = realpathSync.native(tempDir("engine-everyday-away-"));
    writeFileSync(join(away, "secret.txt"), "not the bot's");
    writeFileSync(join(away, "twin.txt"), "not the bot's");
    symlinkSync(away, join(folder, "linked"), "junction");
    linkSync(join(away, "twin.txt"), join(folder, "twin.txt"));
    const drive = folder.startsWith("Q:") ? "R:" : "Q:";
    await ada.run([
      changed("w1", [
        { path: `${drive}\\Team plans\\budget.xlsx`, kind: "changed" },
        { path: "\\\\files.example\\Team plans\\share.docx", kind: "changed" },
        { path: "//files.example/Team plans/slashes.docx", kind: "changed" },
        { path: join(away, "beside.txt"), kind: "changed" },
        { path: join(folder, "linked", "secret.txt"), kind: "changed" },
        { path: join(folder, "twin.txt"), kind: "changed" },
      ]),
    ]);
    const files = await ada.files();
    const outside = ["budget.xlsx", "share.docx", "slashes.docx", "beside.txt", "secret.txt"];
    expect(Object.keys(files).sort()).toEqual([...outside, "twin.txt"].sort());
    for (const path of outside)
      expect(files[path]).toMatchObject({ name: path, outside: true, present: false, size: null });
    const refused = { refused: expect.any(String) };
    for (const path of [...outside, "linked/secret.txt", "twin.txt"]) {
      expect(await ada.open(path), path).toEqual(refused);
      expect(await ada.openInFolder(path), path).toEqual(refused);
    }
    const notInside = { refused: "Not a path inside the bot's folder." };
    for (const path of [
      join(away, "secret.txt"),
      `${drive}/Team plans/budget.xlsx`,
      "\\\\files.example\\Team plans\\share.docx",
      "..\\..\\record.sqlite",
      "linked\\secret.txt",
    ])
      expect(await ada.openInFolder(path), path).toEqual(notInside);
    // The folder shows the junction as a link, and does not go into it.
    const top = await read(ada.peer, "bot.workspace", { botId: ada.botId });
    expect((top.entries as Frame[]).find((entry) => entry.path === "linked")?.kind).toBe("link");
    expect(await read(ada.peer, "bot.workspace", { botId: ada.botId, path: "linked" })).toEqual({
      refused: "A folder in the way is not a folder.",
    });
    await ada.engine.close();
    const kept = recorded(ada.home).toLowerCase();
    for (const path of ["team plans", basename(away), basename(dirname(ada.home))])
      expect(kept, path).not.toContain(path.toLowerCase());
  }, 60_000);
});
