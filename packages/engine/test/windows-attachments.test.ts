// A person's files on Windows, end to end on the real disk: put with the `file.put` calls, kept in
// the engine's store, and copied for the bot's agent into the task's own folder. Each case starts
// an engine in a home of its own in a temporary folder of the test's, made by Windows PowerShell
// with one rule, for the current account, that what is made in it inherits. The agent is the
// scripted one; the program that opens what it is handed, or holds a copy open, is Windows
// PowerShell, as a program an agent runs there would. Nothing outside those folders is read,
// changed or removed, and no agent, account or gateway of the machine's is touched. Elsewhere
// these are skipped (`files.test.ts` holds the cases for every system).
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type TurnFile } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { createFileStore } from "../src/tools/files.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const POWERSHELL = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
/** .NET calls alone, so no module is looked for or loaded. */
const PRELUDE = "$ErrorActionPreference='Stop'\n$PSModuleAutoLoadingPreference='None'\n";

/** Runs `script` in Windows PowerShell with `values` in its environment; what it printed. */
function powershell(script: string, values: Record<string, string>): string {
  return execFileSync(
    POWERSHELL,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PRELUDE + script],
    { env: { ...process.env, ...values }, encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );
}

const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/**
 * A home made new in a temporary folder of the test's: the current account owns it, and its one
 * rule gives that account full control, inherited by every file and folder made in it and by
 * nothing above. The folder's full name, as the system has it.
 */
function privateHome(): string {
  const home = join(realpathSync.native(tempDir("engine-win-files-")), "home");
  powershell(
    "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User\n" +
      "$acl=[Security.AccessControl.DirectorySecurity]::new()\n" +
      "$acl.SetOwner($me)\n" +
      "$acl.SetAccessRuleProtection($true,$false)\n" +
      "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))\n" +
      "[void][IO.Directory]::CreateDirectory($env:CLAWTRATE_HOME,$acl)",
    { CLAWTRATE_HOME: home },
  );
  return home;
}

/**
 * Each path's access list: its flags and its entries, each naming its account by SID, read from
 * the descriptor's binary form, as SDDL writes some accounts as two letters (LA, the built-in
 * Administrator a hosted runner runs as). With the current account's SID.
 */
function accessOf(paths: string[]): {
  user: string;
  lists: { flags: string; entries: string[] }[];
} {
  const out = powershell(
    "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value\n" +
      'foreach ($p in $env:CLAWTRATE_ACCESS_PATHS -split "`n") {\n' +
      "$acl=if ([IO.Directory]::Exists($p)) {[IO.Directory]::GetAccessControl($p)} else {[IO.File]::GetAccessControl($p)}\n" +
      "$raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)\n" +
      "$sids=foreach ($ace in $raw.DiscretionaryAcl) {$ace.SecurityIdentifier.Value}\n" +
      "($acl.GetSecurityDescriptorSddlForm('Access'),(@($sids) -join ',')) -join '|'\n" +
      "}",
    { CLAWTRATE_ACCESS_PATHS: paths.join("\n") },
  );
  const [user, ...lines] = out.split(/\r?\n/).filter(Boolean);
  expect(lines).toHaveLength(paths.length);
  const lists = lines.map((line) => {
    const [sddl, accounts] = line.split("|");
    const match = /^D:([A-Z]*)((?:\([^)]*\))*)$/.exec(sddl!);
    expect(match, line).not.toBeNull();
    const entries = match![2]!.match(/\([^)]*\)/g) ?? [];
    const sids = accounts ? accounts.split(",") : [];
    expect(sids, line).toHaveLength(entries.length);
    return {
      flags: match![1]!,
      entries: entries.map((entry, index) => entry.replace(/[^;]*\)$/, `${sids[index]})`)),
    };
  });
  return { user: user!, lists };
}

/** Each file's SHA-256, as a Windows program reads it whole by the path it was given. */
function readByWindows(paths: readonly string[]): string[] {
  const out = powershell(
    "$sha=[Security.Cryptography.SHA256]::Create()\n" +
      'foreach ($p in $env:CLAWTRATE_READ_PATHS -split "`n") {\n' +
      "[BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($p))).Replace('-','').ToLowerInvariant()\n" +
      "}",
    { CLAWTRATE_READ_PATHS: paths.join("\n") },
  );
  return out.split(/\r?\n/).filter(Boolean);
}

/**
 * Holds `path` open in a Windows PowerShell of its own, as a program an agent ran would, sharing
 * it with `share` (.NET's `FileShare`: "Read" lets no one delete it, as most Windows programs
 * open a file). `release` lets go: the program reads the file through its handle first and
 * answers the bytes' SHA-256.
 */
async function holdOpen(path: string, share: string): Promise<{ release(): Promise<string> }> {
  const child = spawn(
    POWERSHELL,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      PRELUDE +
        "$f=[IO.File]::Open($env:CLAWTRATE_HELD,'Open','Read',$env:CLAWTRATE_SHARE)\n" +
        "[Console]::Out.WriteLine('held')\n" +
        "[Console]::Out.Flush()\n" +
        "[void][Console]::In.ReadToEnd()\n" +
        "$sha=[Security.Cryptography.SHA256]::Create()\n" +
        "[BitConverter]::ToString($sha.ComputeHash($f)).Replace('-','').ToLowerInvariant()\n" +
        "$f.Close()",
    ],
    {
      env: { ...process.env, CLAWTRATE_HELD: path, CLAWTRATE_SHARE: share },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (data: Buffer) => (out += String(data)));
  child.stderr.on("data", (data: Buffer) => (err += String(data)));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  onTestFinished(async () => {
    if (child.exitCode === null) child.stdin.end();
    await exited;
  });
  await new Promise<void>((resolve, reject) => {
    const look = () => out.includes("held") && (child.stdout.off("data", look), resolve());
    child.stdout.on("data", look);
    void exited.then(() => reject(new Error(`The holder ended first: ${err}`)));
  });
  return {
    async release() {
      child.stdin.end();
      expect(await exited, err).toBe(0);
      return out.split(/\r?\n/).filter(Boolean).at(-1) ?? "";
    },
  };
}

/** What is in a folder, recursively, each folder marked with a trailing `/` and a link with `@`. */
function contents(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const entry = lstatSync(path);
      if (entry.isSymbolicLink()) found.push(`${prefix}${name}@`);
      else if (entry.isDirectory()) {
        found.push(`${prefix}${name}/`);
        walk(path, `${prefix}${name}/`);
      } else found.push(`${prefix}${name}`);
    }
  };
  walk(folder, "");
  return found;
}

const SAY = [{ type: "say" as const, pieces: ["Got it"] }];

/** An engine in `home` with the scripted agent as `codex`, and the files each turn was handed. */
async function engine(home: string) {
  const agent = new ScriptedAgent({ turns: Array.from({ length: 10 }, () => SAY) });
  const given: (readonly TurnFile[])[] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (given.push(turn.files), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  return { engine: started, given, peer: await owner(started.port) };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `w-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function ask(peer: Peer, t: "read" | "call", kind: string, payload: Frame): Promise<Frame> {
  const id = `w-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.t === "answer" && frame.id === id);
}

const made = (result: Frame): string => (result.made as string[])[0] as string;

async function botAndTask(peer: Peer): Promise<{ botId: string; taskId: string }> {
  peer.send({ t: "follow", stream: "shell" });
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" }),
  );
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  return { botId, taskId: await newTask(peer, botId) };
}

const newTask = async (peer: Peer, botId: string): Promise<string> =>
  made(await command(peer, "task.create", { botId, title: "Plan" }));

/** A file put in one piece and ready to send: its id. */
async function putFile(peer: Peer, taskId: string, name: string, bytes: Buffer): Promise<string> {
  const begun = await ask(peer, "call", "file.put.begin", { taskId, name, size: bytes.length });
  const { uploadId } = begun.value as { uploadId: string };
  const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
  expect(await ask(peer, "call", "file.put.piece", piece)).toMatchObject({ ok: true });
  const ended = await ask(peer, "call", "file.put.end", { uploadId });
  expect(ended).toMatchObject({ ok: true });
  return (ended.value as { fileId: string }).fileId;
}

/** The task's turns once `count` have finished. */
async function finished(peer: Peer, taskId: string, count: number): Promise<void> {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const turns = shown.turns as Frame[];
    expect(turns.filter((turn) => turn.status === "failed")).toEqual([]);
    if (turns.length === count && turns.every((turn) => turn.status === "finished")) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Sends `files` in a message of the task and waits for its turn: the copies the agent got. */
async function sent(
  running: Awaited<ReturnType<typeof engine>>,
  taskId: string,
  files: string[],
  turns: number,
): Promise<readonly TurnFile[]> {
  const result = await command(running.peer, "message.send", { taskId, text: "Read", files });
  expect(result).toMatchObject({ ok: true });
  await finished(running.peer, taskId, turns);
  return running.given.at(-1) ?? [];
}

const deleted = async (peer: Peer, taskId: string) =>
  expect(await command(peer, "task.delete", { taskId })).toMatchObject({ ok: true });

describe.runIf(process.platform === "win32")("a person's files on Windows", () => {
  it("hands each file as a private copy of its own, named for Windows, that a program opens whole", async () => {
    const home = privateHome();
    const running = await engine(home);
    const { taskId } = await botAndTask(running.peer);
    // Device names Windows keeps, as a person might name a file, and names that differ only in case,
    // which one folder could not hold side by side.
    const names: [string, string][] = [
      ["CON", "file"],
      ["prn.txt", "file.txt"],
      ["Aux.PDF", "file.pdf"],
      ["nul .txt", "file.txt"],
      ["COM1.log", "file.log"],
      ["lpt9", "file"],
      ["CONIN$.txt", "CONIN.txt"],
      ["Report.txt", "Report.txt"],
      ["report.TXT", "report.txt"],
      ["REPORT.txt", "REPORT.txt"],
      ["plan for 2027 (final).docx", "plan for 2027 final.docx"],
      ["名前 notes.md", "notes.md"],
    ];
    const bytes = names.map(([name], index) => Buffer.from(`made-up bytes ${index} of ${name}\n`));
    const fileIds: string[] = [];
    for (const [index, [name]] of names.entries()) {
      fileIds.push(await putFile(running.peer, taskId, name, bytes[index]!));
    }
    // A message carries at most ten files.
    const handed = [
      ...(await sent(running, taskId, fileIds.slice(0, 10), 1)),
      ...(await sent(running, taskId, fileIds.slice(10), 2)),
    ];
    const folder = join(home, "task-files", taskId);
    expect(handed.map((file) => [file.name, file.path])).toEqual(
      names.map(([name, safe], index) => [name, join(folder, fileIds[index]!, safe)]),
    );
    // Each is its own file, whole, as a Windows program reads it by the path it was given.
    expect(readByWindows(handed.map((file) => file.path))).toEqual(bytes.map(sha256));

    // A copy of its own, not another name of the stored file: what the agent writes to it never
    // reaches the store, and the person's file reads back as it was put.
    const first = handed[0]!.path;
    const stored = join(home, "files", sha256(bytes[0]!));
    const [copy, kept] = [first, stored].map((path) => lstatSync(path, { bigint: true }));
    expect([copy!.nlink, kept!.nlink]).toEqual([1n, 1n]);
    expect(copy!.ino).not.toBe(kept!.ino);
    writeFileSync(first, "the agent's own notes\n");
    expect(readFileSync(stored)).toEqual(bytes[0]);
    const read = await ask(running.peer, "read", "task.file", { taskId, fileId: fileIds[0]! });
    expect(Buffer.from((read.value as { bytes: string }).bytes, "base64")).toEqual(bytes[0]);

    // Modes keep no other account out on Windows: every folder on the way and each copy takes the
    // home's one rule, inherited, and gets no rule of its own, so none is wider than the home.
    const paths = [
      home,
      join(home, "files"),
      stored,
      join(home, "task-files"),
      folder,
      join(folder, fileIds[0]!),
      ...handed.map((file) => file.path),
    ];
    const { user, lists } = accessOf(paths);
    expect(user).toMatch(/^S-1-5-/);
    const inFolder = { flags: "", entries: [`(A;OICIID;FA;;;${user})`] };
    const inFile = { flags: "", entries: [`(A;ID;FA;;;${user})`] };
    expect(lists).toEqual([
      { flags: "P", entries: [`(A;OICI;FA;;;${user})`] },
      inFolder,
      inFile,
      inFolder,
      inFolder,
      inFolder,
      ...handed.map(() => inFile),
    ]);
  }, 60_000);

  it("makes a copy whole through a file of its own and hands over none that a stop cut short", async () => {
    const home = privateHome();
    const running = await engine(home);
    const { taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes, all of them\n");
    const fileId = await putFile(running.peer, taskId, "notes.txt", bytes);
    // What a copy a stopped engine was making leaves: its temporary file, longer than the file.
    const own = join(home, "task-files", taskId, fileId);
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "notes.txt.part"), "cut ".repeat(64));
    const [file] = await sent(running, taskId, [fileId], 1);
    expect(file?.path).toBe(join(own, "notes.txt"));
    expect(readdirSync(own)).toEqual(["notes.txt"]);
    expect(readByWindows([file!.path])).toEqual([sha256(bytes)]);
  }, 60_000);

  it("removes a deleted task's folder without following a junction or another name, a read-only copy too", async () => {
    const home = privateHome();
    const running = await engine(home);
    const { taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes\n");
    const [file] = await sent(
      running,
      taskId,
      [await putFile(running.peer, taskId, "a.txt", bytes)],
      1,
    );
    // A folder elsewhere, and what an agent may leave in the task's folder: junctions to it, which
    // Windows lets any account make, another name of a file in it, and its copy marked read-only.
    const outside = realpathSync.native(tempDir("engine-win-outside-"));
    writeFileSync(join(outside, "kept.txt"), "kept\n");
    writeFileSync(join(outside, "second.txt"), "second\n");
    const folder = join(home, "task-files", taskId);
    symlinkSync(outside, join(folder, "junction"), "junction");
    symlinkSync(outside, join(file!.path, "..", "junction"), "junction");
    linkSync(join(outside, "second.txt"), join(folder, "second name.txt"));
    chmodSync(file!.path, 0o444);
    expect(lstatSync(join(folder, "junction")).isSymbolicLink()).toBe(true);

    await deleted(running.peer, taskId);
    expect(existsSync(folder)).toBe(false);
    expect(contents(outside)).toEqual(["kept.txt", "second.txt"]);
    expect(readFileSync(join(outside, "kept.txt"), "utf8")).toBe("kept\n");
    expect(readFileSync(join(outside, "second.txt"), "utf8")).toBe("second\n");
    expect(lstatSync(join(outside, "second.txt")).nlink).toBe(1);
  }, 60_000);

  it("keeps a copy a program holds open until it lets go, and removes it at the next delete or start", async () => {
    const home = privateHome();
    let running = await engine(home);
    const { botId, taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes the agent's program has open\n");
    const handed = await sent(
      running,
      taskId,
      [
        await putFile(running.peer, taskId, "open.txt", bytes),
        await putFile(running.peer, taskId, "closed.txt", Buffer.from("made-up, not open\n")),
      ],
      1,
    );
    const [open] = handed.map((file) => file.path);
    const folder = join(home, "task-files", taskId);
    // Shared for reading only: Windows removes no name of a file open like this.
    const holder = await holdOpen(open!, "Read");
    await deleted(running.peer, taskId);
    // The task is gone, and its stored files with it. The removal stops at the open copy, so it
    // stays, and so may what comes after it in the folder, none of it handed over again.
    expect(existsSync(open!)).toBe(true);
    expect(existsSync(join(home, "files", sha256(bytes)))).toBe(false);
    expect(await command(running.peer, "message.send", { taskId, text: "More" })).toMatchObject({
      ok: false,
    });
    // The program reads it whole to the end.
    expect(await holder.release()).toBe(sha256(bytes));

    // Let go: the next task deleted takes the rest.
    const other = await newTask(running.peer, botId);
    await deleted(running.peer, other);
    expect(existsSync(folder)).toBe(false);

    // Still held when the engine stops: the next start removes it.
    const later = await newTask(running.peer, botId);
    const [held] = await sent(
      running,
      later,
      [await putFile(running.peer, later, "later.txt", bytes)],
      1,
    );
    const again = await holdOpen(held!.path, "Read");
    await deleted(running.peer, later);
    expect(existsSync(held!.path)).toBe(true);
    await running.engine.close();
    expect(await again.release()).toBe(sha256(bytes));
    running = await engine(home);
    expect(existsSync(join(home, "task-files", later))).toBe(false);

    // A program that lets others delete the file does not keep it.
    const last = await newTask(running.peer, botId);
    const [shared] = await sent(
      running,
      last,
      [await putFile(running.peer, last, "shared.txt", bytes)],
      1,
    );
    const sharing = await holdOpen(shared!.path, "Read, Delete");
    await deleted(running.peer, last);
    expect(existsSync(join(home, "task-files", last))).toBe(false);
    expect(await sharing.release()).toBe(sha256(bytes));
  }, 90_000);

  it("goes on when a program holds a stored file open, and removes it at the next sweep once let go", async () => {
    const home = privateHome();
    const store = createFileStore(home);
    const [first, second] = [
      Buffer.from("made-up bytes one\n"),
      Buffer.from("made-up bytes two\n"),
    ];
    const [one, two] = [store.hold(first), store.hold(second)];
    store.release(one);
    store.release(two);
    const holder = await holdOpen(store.path(one), "Read");
    // Neither is held by a task: the open one stays, the other goes.
    expect(() => store.sweep(() => false)).not.toThrow();
    expect([existsSync(store.path(one)), existsSync(store.path(two))]).toEqual([true, false]);
    expect(await holder.release()).toBe(sha256(first));
    store.sweep(() => false);
    expect(existsSync(store.path(one))).toBe(false);

    // In a running engine: the task's delete stands, and the engine goes on.
    const running = await engine(home);
    const { botId, taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes in the store\n");
    await sent(running, taskId, [await putFile(running.peer, taskId, "notes.txt", bytes)], 1);
    const stored = join(home, "files", sha256(bytes));
    const again = await holdOpen(stored, "Read");
    await deleted(running.peer, taskId);
    expect(existsSync(stored)).toBe(true);
    const other = await newTask(running.peer, botId);
    const dropped = await putFile(running.peer, other, "other.txt", Buffer.from("made-up\n"));
    expect(await again.release()).toBe(sha256(bytes));
    // A file dropped sweeps the store again.
    expect(await ask(running.peer, "call", "file.drop", { fileId: dropped })).toMatchObject({
      ok: true,
    });
    expect(readdirSync(join(home, "files"))).toEqual([]);
  }, 60_000);
});
