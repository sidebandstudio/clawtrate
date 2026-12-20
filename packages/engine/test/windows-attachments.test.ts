// A person's files on Windows, end to end on the real disk: put with the `file.put` calls, kept in
// the engine's store, and copied for the bot's agent into the task's own folder. Each case starts
// an engine in a home of its own in a temporary folder of the test's, made by Windows PowerShell
// with one rule, for the current account, that what is made in it inherits. The agent is the
// scripted one; the program that opens what it is handed, or holds a copy open, is Windows
// PowerShell, as a program an agent runs there would. Nothing outside those folders is read,
// changed or removed, and no agent, account or gateway of the machine's is touched. Elsewhere
// these are skipped (`files.test.ts` holds the cases for every system). The cases of a stored file
// a sweep can't remove run on every system, with the system's refusal played by a stand-in, or in
// an engine's own process by a folder in the store, which no system removes as a file.
import { createHash, randomUUID } from "node:crypto";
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
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptedAgent, type AgentAdapter, type TurnFile } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  MAX_ENGINE_UPLOADS,
  MAX_SENT_FILE_BYTES,
  startEngine,
  TOO_MUCH_WAITING,
} from "../src/index.ts";
import * as windowsFiles from "../src/tools/windows-files.ts";
import { windowsUploads } from "../src/tools/windows-uploads.ts";
import { createFileStore, FILE_NOT_REMOVED_LINE } from "../src/tools/files.ts";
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

/** `node:fs` as a module object: a function set on it reaches the engine's own imports. */
const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

/**
 * Until `lift`, the system refuses to remove each path of `codes`, or each path `codes` gives a code
 * for, with its code, as Windows refuses a file another program holds open (`EBUSY` from `unlink`)
 * or one it won't let go (`EPERM`), in words that name the path, as the system's do. Each refusal
 * is noted as its call and code.
 */
function refuseRemoving(codes: Record<string, string> | ((path: string) => string | undefined)): {
  calls: string[];
  lift(): void;
} {
  const { rmSync, unlinkSync } = fs;
  const calls: string[] = [];
  const codeOf =
    typeof codes === "function"
      ? codes
      : (path: string) => (Object.hasOwn(codes, path) ? codes[path] : undefined);
  const refusing =
    <T extends (at: NodeFs.PathLike, ...rest: never[]) => void>(name: string, real: T) =>
    (at: NodeFs.PathLike, ...rest: never[]): void => {
      const path = String(at);
      const code = codeOf(path);
      if (code === undefined) return real(at, ...rest);
      calls.push(`${name} ${code}`);
      const words = `${code}: refused, ${name} '${path}'`;
      throw Object.assign(new Error(words), { code, syscall: name, path });
    };
  const change = windowsFiles.changeWindowsFile;
  const native = vi
    .spyOn(windowsFiles, "changeWindowsFile")
    .mockImplementation((source, target, expected) => {
      if (target) return change(source, target, expected);
      refusing("discard", () => change(source, undefined, expected))(source.path);
    });
  fs.rmSync = refusing("rm", rmSync) as typeof rmSync;
  fs.unlinkSync = refusing("unlink", unlinkSync) as typeof unlinkSync;
  syncBuiltinESMExports();
  let lifted = false;
  const lift = (): void => {
    if (lifted) return;
    lifted = true;
    native.mockRestore();
    fs.rmSync = rmSync;
    fs.unlinkSync = unlinkSync;
    syncBuiltinESMExports();
  };
  onTestFinished(lift);
  return { calls, lift };
}

/** Each line the process says on its console until the test ends, with the method that said it. */
function consoleLines(): string[] {
  const said: string[] = [];
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      said.push(`${method}: ${args.map(String).join(" ")}`);
    });
    onTestFinished(() => spy.mockRestore());
  }
  return said;
}

/**
 * What the process writes to its standard error until the test ends, kept in place of written; each
 * write's callback is called after, as a written one's is.
 */
function stderrWrites(): string[] {
  const written: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: unknown,
    ...rest: unknown[]
  ) => {
    written.push(String(chunk));
    const done = rest.find((each) => typeof each === "function") as (() => void) | undefined;
    if (done !== undefined) process.nextTick(done);
    return true;
  }) as typeof process.stderr.write);
  onTestFinished(() => spy.mockRestore());
  return written;
}

/** Each line names nothing of the file or its home, and none of the system's words. */
function namesNothing(lines: readonly string[], ...secrets: string[]): void {
  for (const line of lines) {
    for (const secret of [...secrets, "refused", "EPERM", "EACCES", "EBUSY"]) {
      expect(line).not.toContain(secret);
    }
  }
}

const SAY = [{ type: "say" as const, pieces: ["Got it"] }];

/**
 * An engine in `home` with the scripted agent as `codex`, and the files each turn was handed; what
 * it tells its log goes in `told`, unless it is started without one (`logged` false). A log that
 * `throws` throws each line after taking it, with the home in its words.
 */
async function engine(home: string, logged: boolean | "throws" = true) {
  const told: string[] = [];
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
  const clock = manualClock();
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock,
    ...(logged && {
      log: (line: string): void => {
        told.push(line);
        if (logged === "throws") throw new Error(`The log failed in ${home}.`);
      },
    }),
  });
  onTestFinished(() => started.close());
  return { engine: started, clock, given, told, peer: await owner(started.port) };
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

/** Sends one piece and leaves the upload open. */
async function beginFile(
  peer: Peer,
  taskId: string,
  name: string,
  bytes: Buffer,
  size = bytes.length,
): Promise<string> {
  const begun = await ask(peer, "call", "file.put.begin", { taskId, name, size });
  expect(begun).toMatchObject({ ok: true });
  const { uploadId } = begun.value as { uploadId: string };
  const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
  expect(await ask(peer, "call", "file.put.piece", piece)).toMatchObject({ ok: true });
  return uploadId;
}

/** A file put in one piece and ready to send: its id. */
async function putFile(peer: Peer, taskId: string, name: string, bytes: Buffer): Promise<string> {
  const uploadId = await beginFile(peer, taskId, name, bytes);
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

/** Resolves once `ready` holds, looking every few milliseconds. */
async function settled(ready: () => boolean): Promise<void> {
  while (!ready()) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** The engine's package: a process started in it imports `@clawtrate/agents` as the engine does. */
const ENGINE_PACKAGE = fileURLToPath(new URL("..", import.meta.url));

/**
 * The engine in a process of its own, as an app that gives it no log starts it, in `home`, with the
 * scripted agent as `codex` and the tests' owner's secret. It says its port on standard output and
 * closes once its standard input ends. What it says on each output is kept, and `alive` waits for
 * a step, failing with how the process ended if it ends first.
 */
function engineProcess(home: string) {
  const source = [
    'import { ScriptedAgent } from "@clawtrate/agents";',
    "const { startEngine } = await import(process.env.CLAWTRATE_ENGINE_SOURCE);",
    'const say = [{ type: "say", pieces: ["Got it"] }];',
    'const agents = new Map([["codex", new ScriptedAgent({ turns: [say] })]]);',
    "const { CLAWTRATE_HOME: home, CLAWTRATE_SECRET: ownerSecret } = process.env;",
    "const engine = await startEngine({ home, ownerSecret, agents, env: {} });",
    "process.stdout.write(`${engine.port}\\n`);",
    'process.stdin.on("end", () => void engine.close().then(() => process.exit(0))).resume();',
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd: ENGINE_PACKAGE,
    env: {
      ...process.env,
      CLAWTRATE_ENGINE_SOURCE: pathToFileURL(join(ENGINE_PACKAGE, "src", "index.ts")).href,
      CLAWTRATE_HOME: home,
      CLAWTRATE_SECRET: SECRET,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const said = { out: "", err: "" };
  child.stdout.on("data", (data: Buffer) => (said.out += String(data)));
  child.stderr.on("data", (data: Buffer) => (said.err += String(data)));
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  });
  const alive = <T>(step: Promise<T>): Promise<T> =>
    Promise.race([
      step,
      ended.then(({ code, signal }) => {
        throw new Error(`The engine's process ended (${code ?? signal}): ${said.err}`);
      }),
    ]);
  return { child, said, ended, alive };
}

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
    const told: string[] = [];
    const store = createFileStore(home, { log: (line) => void told.push(line) });
    const [first, second] = [
      Buffer.from("made-up bytes one\n"),
      Buffer.from("made-up bytes two\n"),
    ];
    const [one, two] = [store.hold(first), store.hold(second)];
    store.release(one);
    store.release(two);
    const holder = await holdOpen(store.path(one), "Read");
    // Neither is held by a task: the open one stays, the other goes. A file held open is no
    // failure, so nothing is told.
    expect(() => store.sweep(() => false)).not.toThrow();
    expect([existsSync(store.path(one)), existsSync(store.path(two))]).toEqual([true, false]);
    expect(told).toEqual([]);
    expect(await holder.release()).toBe(sha256(first));
    store.sweep(() => false);
    expect(existsSync(store.path(one))).toBe(false);

    // In a running engine: the task's delete stands, and the engine goes on, telling nothing.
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
    expect(running.told).toEqual([]);
  }, 60_000);

  it("removes a link in the store without following it, and tells of a folder it can't remove", async () => {
    const home = privateHome();
    const told: string[] = [];
    const store = createFileStore(home, { log: (line) => void told.push(line) });
    const kept = store.hold(Buffer.from("made-up bytes a task holds\n"));
    // Names a sweep takes for stored files no task holds, as only a program with the home's own
    // rights could put there: a junction to a folder elsewhere, another name of a file elsewhere,
    // and a folder with a file in it.
    const outside = realpathSync.native(tempDir("engine-win-outside-"));
    writeFileSync(join(outside, "kept.txt"), "kept\n");
    const [junction, second, folder] = ["a", "b", "c"].map((digit) => digit.repeat(64));
    symlinkSync(outside, store.path(junction!), "junction");
    linkSync(join(outside, "kept.txt"), store.path(second!));
    mkdirSync(store.path(folder!));
    writeFileSync(join(store.path(folder!), "inside.txt"), "inside\n");

    store.sweep(() => false);
    // Each link goes itself, and what it led to stays whole. The folder is no file, so it stays as
    // it is, and the log is told once, naming nothing of it.
    expect(readdirSync(join(home, "files")).sort()).toEqual([kept, folder].sort());
    expect(contents(outside)).toEqual(["kept.txt"]);
    expect(readFileSync(join(outside, "kept.txt"), "utf8")).toBe("kept\n");
    expect(lstatSync(join(outside, "kept.txt")).nlink).toBe(1);
    expect(contents(store.path(folder!))).toEqual(["inside.txt"]);
    expect(told).toEqual([FILE_NOT_REMOVED_LINE]);
    namesNothing(told, home, folder!);

    // Without a log, the sweep throws the same line, with nothing of the file or the system's.
    let thrown: unknown;
    try {
      createFileStore(home).sweep((hash) => hash === kept);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect({ ...(thrown as Error), message: (thrown as Error).message }).toEqual({
      message: FILE_NOT_REMOVED_LINE,
    });
    expect(readdirSync(join(home, "files")).sort()).toEqual([kept, folder].sort());
  }, 60_000);
});

describe.runIf(process.platform === "win32")("unfinished attachments on Windows", () => {
  const bytes = Buffer.from("some of the notes\n");

  // Leave real files as a crash would. A name alone cannot establish ownership.
  async function interrupted(home: string, count: number): Promise<string[]> {
    // Use the same asynchronous startup as file.put.begin before making the files.
    // A cold launch must not consume the deadline for the first rename.
    await windowsFiles.prepareWindowsFiles(new AbortController().signal);
    mkdirSync(home, { recursive: true });
    const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
    return Array.from({ length: count }, () => {
      const file = staging.create();
      staging.append(file, bytes);
      return file.path;
    });
  }

  async function uploadTask() {
    const home = join(tempDir("engine-uploads-"), "home");
    const running = await engine(home);
    const { botId, taskId } = await botAndTask(running.peer);
    return { ...running, home, folder: join(home, "uploads"), taskId, botId };
  }

  async function twoPieces(peer: Peer, taskId: string, home: string) {
    const begun = await ask(peer, "call", "file.put.begin", {
      taskId,
      name: "notes.txt",
      size: bytes.length,
    });
    expect(begun).toMatchObject({ ok: true });
    const { uploadId } = begun.value as { uploadId: string };
    const folders = readdirSync(home).filter(
      (name) => name.startsWith("uploads") && existsSync(join(home, name, uploadId)),
    );
    expect(folders).toHaveLength(1);
    const folder = join(home, folders[0]!);
    const { user, lists } = accessOf([folder, join(folder, uploadId)]);
    expect(lists).toEqual([
      { flags: "", entries: [`(A;OICIID;FA;;;${user})`] },
      { flags: "", entries: [`(A;ID;FA;;;${user})`] },
    ]);
    for (const [offset, data] of [
      [0, bytes.subarray(0, 3)],
      [3, bytes.subarray(3)],
    ] as const)
      expect(
        await ask(peer, "call", "file.put.piece", {
          uploadId,
          offset,
          bytes: data.toString("base64"),
        }),
      ).toMatchObject({ ok: true, value: { received: offset + data.length } });
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: true });
    expect(readFileSync(join(home, "files", sha256(bytes)))).toEqual(bytes);
    return folder;
  }

  it("#2112: a two-piece upload after a restart inherits the private home again", async () => {
    const home = privateHome();
    const folder = join(home, "uploads");
    const first = await engine(home);
    const { taskId } = await botAndTask(first.peer);
    await first.engine.close();
    // A folder moved in from outside the private home can carry different inherited rules.
    const other = join(tempDir("previous-staging-"), "old");
    mkdirSync(other);
    fs.renameSync(other, folder);
    const { peer } = await engine(home);
    expect(existsSync(folder)).toBe(false);
    expect(await twoPieces(peer, taskId, home)).toBe(folder);
  }, 60_000);

  it("#2112: startup keeps unrelated notes and accepts an upload in a fresh private folder", async () => {
    const home = privateHome();
    const folder = join(home, "uploads");
    mkdirSync(folder);
    const other = join(folder, "notes.txt");
    writeFileSync(other, "keep");
    const { peer, engine: running } = await engine(home);
    const { taskId } = await botAndTask(peer);
    const fresh = await twoPieces(peer, taskId, home);
    expect(fresh).not.toBe(folder);
    await running.close();
    expect(existsSync(fresh)).toBe(false);
    expect(readdirSync(folder)).toEqual(["notes.txt"]);
    expect(readFileSync(other, "utf8")).toBe("keep");
  }, 60_000);

  it.each(["ready", "failed", "closed"])(
    "#2112: startup protects abandoned uploads while the Windows helper is %s",
    async (state) => {
      const home = tempDir("engine-uploads-");
      const [path] = await interrupted(home, 1);
      const start = Promise.withResolvers<void>();
      const prepare = vi
        .spyOn(windowsFiles, "prepareWindowsFiles")
        .mockReturnValueOnce(start.promise);
      const change = vi.spyOn(windowsFiles, "changeWindowsFile");
      try {
        const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
        const open = new Map();
        expect(change).not.toHaveBeenCalled();
        expect(readFileSync(path!)).toEqual(bytes);
        staging.retry();
        expect(staging.fits(bytes.length, open)).toBe(false);
        expect(change).not.toHaveBeenCalled();
        if (state === "closed") staging.close();
        if (state === "failed") start.reject(new Error("No helper"));
        else start.resolve();
        await start.promise.catch(() => {});
        if (state === "closed") {
          expect(prepare.mock.calls[0]![0].aborted).toBe(true);
          expect(change).not.toHaveBeenCalled();
          expect(readFileSync(path!)).toEqual(bytes);
          return;
        }
        if (state === "failed") {
          expect(change).not.toHaveBeenCalled();
          expect(staging.fits(bytes.length - 1, open)).toBe(false);
          expect(staging.fits(bytes.length, open)).toBe(true);
          staging.retry();
        }
        expect(change).toHaveBeenCalledOnce();
        expect(existsSync(path!)).toBe(false);
        expect(staging.fits(0, open)).toBe(true);
        staging.close();
      } finally {
        change.mockRestore();
        prepare.mockRestore();
      }
    },
  );

  it("#2112: startup continues past an EPERM and retries only the refused upload", async () => {
    const home = tempDir("engine-uploads-");
    const folder = join(home, "uploads");
    const paths = (await interrupted(home, 3)).sort();
    const refused = paths[0]!;
    const lock = refuseRemoving({ [refused]: "EPERM" });
    const { clock, peer } = await engine(home);
    expect(lock.calls).toEqual(["discard EPERM"]);
    expect(contents(folder)).toHaveLength(1);
    expect(readFileSync(refused)).toEqual(bytes);
    const { taskId } = await botAndTask(peer);
    expect(await putFile(peer, taskId, "new.txt", bytes)).toBeTruthy();
    lock.lift();
    clock.advance(60_000);
    expect(contents(folder)).toEqual([]);
  });

  it.each(["expiry", "disconnect", "shutdown"])(
    "#2112: an EPERM during %s ends every upload and leaves only the refused file",
    async (when) => {
      const { engine: running, peer, taskId, folder, clock, home } = await uploadTask();
      const leaving = await owner(running.port);
      const id = await beginFile(leaving, taskId, "one.txt", bytes);
      await beginFile(leaving, taskId, "two.txt", bytes);
      const lock = refuseRemoving({ [join(folder, id)]: "EPERM" });
      if (when === "shutdown") await running.close();
      else if (when === "expiry") clock.advance(60_000);
      else {
        leaving.socket.close();
        await vi.waitFor(() => expect(readdirSync(folder)).toEqual([id]));
      }
      expect(lock.calls).toContain("discard EPERM");
      expect(readdirSync(folder)).toEqual([id]);
      expect(readFileSync(join(folder, id))).toEqual(bytes);
      lock.lift();
      if (when === "shutdown") {
        await engine(home);
        await vi.waitFor(() => expect(contents(folder)).toEqual([]), { timeout: 20_000 });
      } else {
        clock.advance(60_000);
        expect(await putFile(peer, taskId, "new.txt", bytes)).toBeTruthy();
      }
      expect(contents(folder)).toEqual([]);
    },
  );

  it("#2112: a folder removal refusal leaves the old folder alone at startup and the new one at shutdown", () => {
    const home = tempDir("engine-uploads-");
    const original = join(home, "uploads");
    mkdirSync(original);
    const remove = fs.rmdirSync;
    const refused: string[] = [];
    fs.rmdirSync = (path) => {
      refused.push(String(path));
      throw Object.assign(new Error("Cannot remove folder"), { code: "EPERM" });
    };
    syncBuiltinESMExports();
    try {
      const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
      const upload = staging.create();
      expect(staging.discard(upload, 0)).toBe(true);
      staging.close();
    } finally {
      fs.rmdirSync = remove;
      syncBuiltinESMExports();
    }
    expect(refused).toHaveLength(2);
    expect(refused[0]).toBe(original);
    expect(refused[1]).not.toBe(original);
    expect(readdirSync(original)).toEqual([]);
    expect(readdirSync(refused[1]!)).toEqual([]);
  });

  it("#2112: startup preserves a replacement and an unrelated UUID even after another restart", async () => {
    const home = privateHome();
    const folder = join(home, "uploads");
    const old = (await interrupted(home, 1))[0]!;
    const other = join(folder, randomUUID());
    const unrelated = join(home, `uploads-${randomUUID()}`);
    mkdirSync(unrelated);
    fs.renameSync(old, join(home, "moved"));
    writeFileSync(old, Buffer.alloc(bytes.length, 1));
    writeFileSync(other, "unknown");
    const first = await engine(home);
    const { taskId } = await botAndTask(first.peer);
    const firstFolder = await twoPieces(first.peer, taskId, home);
    expect(firstFolder).not.toBe(folder);
    await first.engine.close();
    expect(existsSync(firstFolder)).toBe(false);
    const second = await engine(home);
    expect(existsSync(unrelated)).toBe(true);
    expect(await twoPieces(second.peer, taskId, home)).not.toBe(folder);
    expect(readFileSync(old)).toEqual(Buffer.alloc(bytes.length, 1));
    expect(readFileSync(other, "utf8")).toBe("unknown");
    expect(readFileSync(join(home, "moved"))).toEqual(bytes);
  }, 60_000);

  it("#2112: startup never removes an original file now in a different uploads folder", async () => {
    const home = join(tempDir("engine-uploads-"), "home");
    const old = (await interrupted(home, 1))[0]!;
    const folder = join(home, "uploads");
    fs.renameSync(folder, join(home, "moved"));
    mkdirSync(folder);
    fs.renameSync(join(home, "moved", readdirSync(join(home, "moved"))[0]!), old);
    await engine(home);
    expect(readFileSync(old)).toEqual(bytes);
  });

  it("#2112: a new upload can reuse a deleted hash immediately", async () => {
    const { peer, taskId, home } = await uploadTask();
    const stored = join(home, "files", sha256(bytes));
    const first = await putFile(peer, taskId, "first.txt", bytes);
    expect(await ask(peer, "call", "file.drop", { fileId: first })).toMatchObject({ ok: true });
    expect(existsSync(stored)).toBe(false);
    const second = await putFile(peer, taskId, "second.txt", bytes);
    expect(second).not.toBe(first);
    expect(readFileSync(stored)).toEqual(bytes);
  });

  it.each(["kept", "discarded"])(
    "#2112: a published file with a restored creation time is %s after the final read",
    async (outcome) => {
      const { peer, taskId, home } = await uploadTask();
      const stored = join(home, "files", sha256(bytes));
      const uploadId = await beginFile(peer, taskId, "again.txt", bytes);
      const change = windowsFiles.changeWindowsFile;
      // Model the identity the held handle reports when Windows restores the
      // creation time from the previous use of the same destination name.
      let sameIndex = false;
      let newTime = false;
      const move = vi
        .spyOn(windowsFiles, "changeWindowsFile")
        .mockImplementation((from, to, expected) => {
          const result = change(from, to, expected);
          if (to?.path !== stored) return result;
          powershell(
            "[IO.File]::SetCreationTimeUtc($env:CLAWTRATE_FILE,[datetime]::new(2001,1,1))",
            {
              CLAWTRATE_FILE: stored,
            },
          );
          const info = lstatSync(stored, { bigint: true });
          const after = [info.dev, info.ino, info.birthtimeNs].join(":");
          sameIndex = from.file.startsWith([info.dev, info.ino, ""].join(":"));
          newTime = after !== from.file;
          return after;
        });
      const open = fs.openSync;
      let checked = false;
      fs.openSync = (path, flags, mode) => {
        if (path === stored && flags === "r") {
          checked = true;
          if (outcome === "discarded")
            throw Object.assign(new Error("Read failed"), { code: "EACCES" });
        }
        return open(path, flags, mode);
      };
      syncBuiltinESMExports();
      let answer;
      try {
        answer = await ask(peer, "call", "file.put.end", { uploadId });
      } finally {
        fs.openSync = open;
        syncBuiltinESMExports();
        move.mockRestore();
      }
      expect(sameIndex && newTime).toBe(true);
      expect(checked).toBe(true);
      expect(answer).toMatchObject({ ok: outcome === "kept" });
      if (outcome === "kept") expect(readFileSync(stored)).toEqual(bytes);
      else expect(existsSync(stored)).toBe(false);
    },
  );

  it.each(["free", "busy", "replaced"])(
    "#2112: a failed final read sweeps only the unclaimed original when the hash is %s",
    async (state) => {
      const { peer, taskId, home, clock } = await uploadTask();
      const stored = join(home, "files", sha256(bytes));
      const uploadId = await beginFile(peer, taskId, "first.txt", bytes);
      const refusal = refuseRemoving(state === "busy" ? { [stored]: "EBUSY" } : {});
      const open = fs.openSync;
      let failed = false;
      fs.openSync = (path, flags, mode) => {
        if (path === stored && flags === "r") {
          failed = true;
          if (state === "replaced") {
            fs.renameSync(stored, join(home, "first-copy"));
            writeFileSync(stored, "different file");
          }
          throw Object.assign(new Error("Read failed"), { code: "EACCES" });
        }
        return open(path, flags, mode);
      };
      syncBuiltinESMExports();
      try {
        expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
      } finally {
        fs.openSync = open;
        syncBuiltinESMExports();
        refusal.lift();
      }
      expect(failed).toBe(true);
      if (state === "free") {
        expect(existsSync(stored)).toBe(false);
        return;
      }
      if (state === "replaced") {
        expect(readFileSync(stored, "utf8")).toBe("different file");
        return;
      }
      expect(refusal.calls).toEqual(["discard EBUSY"]);
      const before = lstatSync(stored, { bigint: true });
      const fileId = await putFile(peer, taskId, "second.txt", bytes);
      clock.advance(60_000);
      expect(lstatSync(stored, { bigint: true }).ino).toBe(before.ino);
      const read = await ask(peer, "read", "task.file", { taskId, fileId });
      expect(Buffer.from((read.value as { bytes: string }).bytes, "base64")).toEqual(bytes);
      expect(await ask(peer, "call", "file.drop", { fileId })).toMatchObject({ ok: true });
      expect(existsSync(stored)).toBe(false);
    },
  );

  it.each(["an upload", "a byte write"])(
    "#2112: %s cannot replace a file that arrives at the hash just before publication",
    async (kind) => {
      const { peer, taskId, home, folder } = await uploadTask();
      const stored = join(home, "files", sha256(bytes));
      const change = windowsFiles.changeWindowsFile;
      let arrived: bigint | undefined;
      const other = Buffer.alloc(bytes.length, 2);
      const move = vi
        .spyOn(windowsFiles, "changeWindowsFile")
        .mockImplementation((from, to, expected) => {
          if (to?.path === stored) {
            writeFileSync(stored, other, { flag: "wx" });
            arrived = lstatSync(stored, { bigint: true }).ino;
          }
          return change(from, to, expected);
        });
      try {
        if (kind === "an upload") {
          const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
          expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
            ok: false,
          });
        } else {
          // A direct byte write now creates the hash exclusively. Race the
          // create itself, as the upload case races its move above.
          const open = fs.openSync;
          fs.openSync = (path, flags, mode) => {
            if (path === stored && flags === "wx") {
              const fd = open(stored, "wx", 0o600);
              try {
                writeFileSync(fd, other);
              } finally {
                fs.closeSync(fd);
              }
              arrived = lstatSync(stored, { bigint: true }).ino;
            }
            return open(path, flags, mode);
          };
          syncBuiltinESMExports();
          try {
            expect(() => createFileStore(home).hold(bytes)).toThrow();
          } finally {
            fs.openSync = open;
            syncBuiltinESMExports();
          }
        }
      } finally {
        move.mockRestore();
      }
      expect(lstatSync(stored, { bigint: true }).ino).toBe(arrived);
      expect(readFileSync(stored)).toEqual(other);
      expect(contents(join(home, "files"))).toEqual([sha256(bytes)]);
      expect(contents(folder)).toEqual([]);
    },
  );

  it.each(["another name", "another file", "other bytes"])(
    "#2112: an upload with %s at the hash after the move receives no receipt",
    async (kind) => {
      const { peer, taskId, home } = await uploadTask();
      const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
      const stored = join(home, "files", sha256(bytes));
      const other = join(home, "other");
      const change = windowsFiles.changeWindowsFile;
      const move = vi
        .spyOn(windowsFiles, "changeWindowsFile")
        .mockImplementation((from, to, expected) => {
          const result = change(from, to, expected);
          if (to?.path !== stored) return result;
          if (kind === "another name") linkSync(stored, other);
          else if (kind === "another file") {
            fs.renameSync(stored, other);
            writeFileSync(stored, bytes);
          } else writeFileSync(stored, Buffer.alloc(bytes.length, 1));
          return result;
        });
      try {
        expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
      } finally {
        move.mockRestore();
      }
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
        ok: false,
        reason: "That upload is not open.",
      });
      if (kind === "other bytes")
        expect(readFileSync(stored)).toEqual(Buffer.alloc(bytes.length, 1));
      else expect(readFileSync(other)).toEqual(bytes);
    },
  );

  it.each(["expiry", "retry"])(
    "#2112: swapping the upload after the last identity check at %s cannot delete its replacement",
    async (when) => {
      const { peer, taskId, home, folder, clock } = await uploadTask();
      const id = await beginFile(peer, taskId, "notes.txt", bytes);
      const path = join(folder, id);
      if (when === "retry") {
        const lock = refuseRemoving({ [path]: "EBUSY" });
        clock.advance(60_000);
        expect(lock.calls).toEqual(["discard EBUSY"]);
        lock.lift();
      }
      const original = join(home, "moved");
      const race = refuseRemoving((at) => {
        if (at === path) {
          fs.renameSync(at, original);
          writeFileSync(at, "replacement");
        }
        return undefined;
      });
      clock.advance(60_000);
      race.lift();
      clock.advance(60_000);
      expect(readFileSync(path, "utf8")).toBe("replacement");
      expect(readFileSync(original)).toEqual(bytes);
    },
  );

  function denyStat(path: string) {
    const stat = fs.lstatSync;
    let denied = false;
    fs.lstatSync = new Proxy(stat, {
      apply(target, self, args) {
        if (args[0] === path) {
          denied = true;
          throw Object.assign(new Error("Stat failed"), { code: "EACCES" });
        }
        return Reflect.apply(target, self, args);
      },
    });
    syncBuiltinESMExports();
    return () => {
      fs.lstatSync = stat;
      syncBuiltinESMExports();
      expect(denied).toBe(true);
    };
  }

  it("#2112: startup skips an unreadable upload and still removes its neighbors", async () => {
    const home = tempDir("engine-uploads-");
    const paths = (await interrupted(home, 3)).sort();
    const path = paths[0]!;
    const lift = denyStat(path);
    try {
      windowsUploads(home, MAX_ENGINE_UPLOADS);
    } finally {
      lift();
    }
    expect(paths.filter((file) => existsSync(file))).toEqual([path]);
    expect(readFileSync(path)).toEqual(bytes);
    windowsUploads(home, MAX_ENGINE_UPLOADS);
    expect(existsSync(path)).toBe(false);
  });

  it("#2112: an unreadable directory at startup allows one rescan and at most four removals a minute", async () => {
    const home = tempDir("engine-uploads-");
    const folder = join(home, "uploads");
    const paths = await interrupted(home, 5);
    const open = new Map();
    const read = fs.readdirSync;
    let scans = 0;
    fs.readdirSync = new Proxy(read, {
      apply(target, self, args) {
        if (args[0] === folder && ++scans <= 2)
          throw Object.assign(new Error("Cannot list uploads"), { code: "EACCES" });
        return Reflect.apply(target, self, args);
      },
    });
    syncBuiltinESMExports();
    try {
      const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
      const room = paths.length * bytes.length;
      expect(staging.fits(room, open)).toBe(false);
      staging.retry();
      expect(staging.fits(room, open)).toBe(false);
      expect(staging.fits(room, open)).toBe(false);
      expect(scans).toBe(2);
      staging.retry();
      expect(staging.fits(room, open)).toBe(true);
      expect(paths.filter((path) => existsSync(path))).toHaveLength(1);
      expect(staging.fits(0, open)).toBe(false);
      expect(staging.fits(bytes.length, open)).toBe(true);
      expect(scans).toBe(3);
      staging.retry();
      expect(staging.fits(0, open)).toBe(true);
      expect(paths.some((path) => existsSync(path))).toBe(false);
    } finally {
      fs.readdirSync = read;
      syncBuiltinESMExports();
    }
  });

  it("#2112: an incomplete startup scan blocks uploads until hidden and queued bytes are counted once", async () => {
    const home = tempDir("engine-uploads-");
    const hidden = join(home, `uploads-${randomUUID()}`);
    await interrupted(home, 1);
    fs.renameSync(join(home, "uploads"), hidden);
    const note = join(hidden, "notes.txt");
    writeFileSync(note, "keep");
    const lock = refuseRemoving(() => "EBUSY");
    const queued = (await interrupted(home, 1))[0]!;
    lock.calls.length = 0;
    const open = new Map();
    const room = 2 * bytes.length;
    const lift = denyStat(hidden);
    let staging: ReturnType<typeof windowsUploads>;
    try {
      staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
      expect(staging.fits(room, open)).toBe(false);
      staging.retry();
      expect(staging.fits(room, open)).toBe(false);
      expect(lock.calls).toHaveLength(2);
    } finally {
      lift();
    }

    // A new minute permits one full accounting pass even while the queue is busy.
    expect(staging.fits(room, open)).toBe(false);
    staging.retry();
    expect(staging.fits(room - 1, open)).toBe(false);
    expect(staging.fits(room, open)).toBe(true);
    expect(lock.calls).toHaveLength(3);
    lock.lift();
    staging.retry();
    expect(existsSync(queued)).toBe(false);
    expect(staging.fits(bytes.length - 1, open)).toBe(false);
    expect(staging.fits(bytes.length, open)).toBe(true);
    staging.retry();
    expect(staging.fits(0, open)).toBe(true);
    expect(readFileSync(note, "utf8")).toBe("keep");
  });

  // Reserve fifteen slots without writing the files. The sixteenth has exactly
  // the room left by stored files and any bytes still waiting for cleanup.
  async function fill(port: number, taskId: string, other: string, waiting: number) {
    let peer = await owner(port);
    for (let i = 0; i < 15; i++) {
      if (i && i % 4 === 0) peer = await owner(port);
      expect(
        await ask(peer, "call", "file.put.begin", {
          taskId: i < 8 ? taskId : other,
          name: "open.txt",
          size: MAX_SENT_FILE_BYTES,
        }),
      ).toMatchObject({ ok: true });
    }
    const last = (size: number) =>
      ask(peer, "call", "file.put.begin", {
        taskId: other,
        name: "last.txt",
        size,
      });
    const fits = MAX_SENT_FILE_BYTES - waiting;
    expect(await last(fits + 1)).toMatchObject({ ok: false, reason: TOO_MUCH_WAITING });
    expect(await last(fits)).toMatchObject({ ok: true });
  }

  it.each(["expiry", "end"])(
    "#2112: EACCES on the first lookup at %s keeps exactly the received bytes charged",
    async (when) => {
      const { peer, engine: running, clock, botId, taskId, folder } = await uploadTask();
      const other = await newTask(peer, botId);
      const size = when === "expiry" ? bytes.length + 1 : bytes.length;
      const uploadId = await beginFile(peer, taskId, "held.txt", bytes, size);
      const path = join(folder, uploadId);
      await beginFile(peer, taskId, "free.txt", bytes);
      const lift = denyStat(path);
      try {
        if (when === "end")
          expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
            ok: false,
          });
        clock.advance(60_000);
      } finally {
        lift();
      }
      expect(readdirSync(folder)).toEqual([uploadId]);
      expect(readFileSync(path)).toEqual(bytes);
      await fill(running.port, taskId, other, bytes.length);
      clock.advance(60_000);
      expect(contents(folder)).toEqual([]);
    },
    60_000,
  );

  it.each(["before", "during", "after"])(
    "#2112: a helper timeout %s the source rename keeps one charge and leaves a replacement alone",
    (when) => {
      const home = tempDir("engine-uploads-");
      const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
      const upload = staging.create();
      staging.append(upload, bytes);
      const files = createFileStore(home);
      const hash = sha256(bytes);
      const change = windowsFiles.changeWindowsFile;
      let original = upload.path;
      let replacement = "";
      let moves = 0;
      let finishMove: (() => void) | undefined;
      const helper = vi.spyOn(windowsFiles, "changeWindowsFile").mockImplementation((from, to) => {
        if (to) {
          moves++;
          const finish = () => {
            if (when !== "before") {
              change(from, to);
              original = to.path;
            }
            replacement = when === "before" ? to.path : from.path;
            writeFileSync(replacement, "keep", { flag: "wx" });
          };
          if (when === "during") finishMove = finish;
          else finish();
          throw Object.assign(new Error("Lost reply"), { code: "EIO" });
        }
        if (from.path === original) throw Object.assign(new Error("Busy"), { code: "EBUSY" });
        change(from);
      });
      try {
        expect(() =>
          staging.store(upload, files, bytes.length, hash, () => {
            throw new Error("An unpublished upload cannot trigger a store sweep");
          }),
        ).toThrow("Lost reply");
      } finally {
        helper.mockRestore();
      }
      // The helper may have been in flight when the first discard failed.
      finishMove?.();
      expect(moves).toBe(1);
      expect(existsSync(files.path(hash))).toBe(false);
      expect(readFileSync(original)).toEqual(bytes);
      const open = new Map();
      expect(staging.fits(bytes.length - 1, open)).toBe(false);
      expect(staging.fits(bytes.length, open)).toBe(true);
      staging.retry();
      expect(existsSync(original)).toBe(false);
      expect(readFileSync(replacement, "utf8")).toBe("keep");
      expect(staging.fits(0, open)).toBe(true);
    },
  );

  it("#2112: a failed batch keeps overflow charged through an incomplete scan and retries four at a time", async () => {
    const home = tempDir("engine-uploads-");
    const paths = (await interrupted(home, MAX_ENGINE_UPLOADS + 1)).sort();
    const lock = refuseRemoving((path) => (paths.includes(path) ? "EPERM" : undefined));
    const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
    const open = new Map();
    expect(staging.fits(paths.length * bytes.length - 1, open)).toBe(false);
    expect(staging.fits(paths.length * bytes.length, open)).toBe(true);
    expect(lock.calls).toHaveLength(paths.length);
    lock.lift();
    staging.retry();
    const left = () => paths.filter((path) => existsSync(path));
    expect(left()).toHaveLength(paths.length - 4);
    for (let i = 0; i < 4; i++) staging.retry();
    expect(left()).toHaveLength(1);
    const lift = denyStat(left()[0]!);
    try {
      expect(staging.fits(0, open)).toBe(false);
    } finally {
      lift();
    }
    expect(staging.fits(bytes.length - 1, open)).toBe(false);
    staging.retry();
    expect(staging.fits(0, open)).toBe(true);
    expect(left()).toHaveLength(0);
  });

  it("#2112: EACCES during a busy upload's retry keeps every waiting byte charged", () => {
    const home = tempDir("engine-uploads-");
    const staging = windowsUploads(home, MAX_ENGINE_UPLOADS);
    const upload = staging.create();
    staging.append(upload, bytes);
    const lock = refuseRemoving({ [upload.path]: "EBUSY" });
    expect(staging.discard(upload, bytes.length)).toBe(false);
    lock.lift();
    const open = new Map();
    const lift = denyStat(upload.path);
    try {
      staging.retry();
    } finally {
      lift();
    }
    expect(readFileSync(upload.path)).toEqual(bytes);
    expect(staging.fits(bytes.length - 1, open)).toBe(false);
    expect(staging.fits(bytes.length, open)).toBe(true);
    staging.retry();
    expect(existsSync(upload.path)).toBe(false);
    expect(staging.fits(0, open)).toBe(true);
  });

  it("#2112: a bot can store bytes without waiting for a Windows upload helper", () => {
    const home = join(tempDir("engine-direct-file-"), "home");
    const store = createFileStore(home);
    const helper = vi.spyOn(windowsFiles, "changeWindowsFile").mockImplementation(() => {
      throw new Error("No upload helper.");
    });
    try {
      const hash = store.hold(bytes);
      expect(hash).toBe(sha256(bytes));
      expect(readFileSync(store.path(hash))).toEqual(bytes);
      const first = lstatSync(store.path(hash), { bigint: true });
      expect(store.hold(bytes)).toBe(hash);
      expect(lstatSync(store.path(hash), { bigint: true }).ino).toBe(first.ino);
      expect(helper).not.toHaveBeenCalled();
      store.release(hash);
      store.release(hash);
      store.sweep(() => false);
      expect(existsSync(store.path(hash))).toBe(false);
    } finally {
      helper.mockRestore();
    }
  });

  it("#2112: a direct write refuses a junction in place of the file store", () => {
    const root = tempDir("engine-direct-link-");
    const home = join(root, "home");
    const outside = join(root, "outside");
    mkdirSync(home);
    mkdirSync(outside);
    symlinkSync(outside, join(home, "files"), "junction");
    const store = createFileStore(home);
    expect(() => store.hold(bytes)).toThrow();
    expect(readdirSync(outside)).toEqual([]);
  });

  it("#2112: an interrupted direct write releases its hold for the next sweep", () => {
    const store = createFileStore(join(tempDir("engine-direct-flush-"), "home"));
    const path = store.path(sha256(bytes));
    const flush = fs.fsyncSync;
    fs.fsyncSync = () => {
      throw new Error("Flush failed");
    };
    syncBuiltinESMExports();
    try {
      expect(() => store.hold(bytes)).toThrow("Flush failed");
    } finally {
      fs.fsyncSync = flush;
      syncBuiltinESMExports();
    }
    expect(existsSync(path)).toBe(true);
    store.sweep(() => false);
    expect(existsSync(path)).toBe(false);
    expect(store.hold(bytes)).toBe(sha256(bytes));
  });

  it("#2112: neither an upload nor a direct byte write reuses a same-length edit in the store", async () => {
    const { peer, taskId, home } = await uploadTask();
    const store = createFileStore(home);
    const hash = store.hold(bytes);
    const edited = Buffer.alloc(bytes.length, 1);
    writeFileSync(store.path(hash), edited);
    expect(() => store.hold(bytes)).toThrow();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
    store.sweep(() => false);
    expect(readFileSync(store.path(hash))).toEqual(edited);
    store.release(hash);
    store.sweep(() => false);
    expect(existsSync(store.path(hash))).toBe(false);
  });

  it("#2112: a successful move that carries a same-length edit cannot publish it or damage a duplicate", async () => {
    const { home, folder, peer, taskId } = await uploadTask();
    const stored = join(home, "files", sha256(bytes));
    for (const duplicate of [false, true]) {
      if (duplicate) await putFile(peer, taskId, "original.txt", bytes);
      const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
      const path = join(folder, uploadId);
      let moved = false;
      const change = windowsFiles.changeWindowsFile;
      const move = vi
        .spyOn(windowsFiles, "changeWindowsFile")
        .mockImplementation((from, to, expected) => {
          if (from.path === path && to) writeFileSync(path, Buffer.alloc(bytes.length, 1));
          const result = change(from, to, expected);
          if (from.path === path && to) moved = true;
          return result;
        });
      try {
        expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
      } finally {
        move.mockRestore();
      }
      expect(moved).toBe(true);
      expect(contents(folder)).toEqual([]);
      if (duplicate) expect(readFileSync(stored)).toEqual(bytes);
      else expect(contents(join(home, "files"))).toEqual([]);
    }
  });

  it("#2112: an edit to the private copy during publication leaves no file or receipt", async () => {
    const { peer, taskId, home, folder } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const stored = join(home, "files", sha256(bytes));
    let changed = false;
    const change = windowsFiles.changeWindowsFile;
    const move = vi
      .spyOn(windowsFiles, "changeWindowsFile")
      .mockImplementation((from, to, expected) => {
        if (to?.path === stored) {
          expect(from.path).not.toBe(join(folder, uploadId));
          writeFileSync(from.path, Buffer.alloc(bytes.length, 1));
          changed = true;
        }
        return change(from, to, expected);
      });
    try {
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
    } finally {
      move.mockRestore();
    }
    expect(changed).toBe(true);
    expect(contents(join(home, "files"))).toEqual([]);
    expect(contents(folder)).toEqual([]);
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
      ok: false,
      reason: "That upload is not open.",
    });
    await putFile(peer, taskId, "notes.txt", bytes);
    expect(readFileSync(stored)).toEqual(bytes);
  });

  it("#2112: a writer holding the upload cannot edit the stored copy through its old handle", async () => {
    const { home, folder, peer, taskId } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const fd = fs.openSync(join(folder, uploadId), "r+");
    try {
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: true });
      fs.writeFileSync(fd, Buffer.alloc(bytes.length, 1));
      expect(readFileSync(join(home, "files", sha256(bytes)))).toEqual(bytes);
    } finally {
      fs.closeSync(fd);
    }
  });

  it("#2112: a lock lasting past ten retries lets another private upload finish before and after release", async () => {
    const home = privateHome();
    const path = (await interrupted(home, 1))[0]!;
    const held = refuseRemoving({ [path]: "EBUSY" });
    const running = await engine(home);
    for (let minute = 0; minute < 12; minute++) running.clock.advance(60_000);
    expect(held.calls).toHaveLength(11);
    const peer = await owner(running.engine.port);
    const { taskId } = await botAndTask(peer);
    expect(await twoPieces(peer, taskId, home)).not.toBe(join(home, "uploads"));
    expect(readFileSync(path)).toEqual(bytes);
    held.lift();
    expect(await twoPieces(peer, taskId, home)).not.toBe(join(home, "uploads"));
    await running.engine.close();
    await engine(home);
    await vi.waitFor(() => expect(existsSync(path)).toBe(false), { timeout: 20_000 });
  }, 60_000);

  it("#2112: locked uploads, including overflow and exhausted retries, count toward the waiting limit", async () => {
    const home = join(tempDir("engine-uploads-"), "home");
    const paths = await interrupted(home, MAX_ENGINE_UPLOADS + 1);
    const held = refuseRemoving((path) => (paths.includes(path) ? "EBUSY" : undefined));
    const running = await engine(home);
    const { botId, taskId } = await botAndTask(running.peer);
    const other = await newTask(running.peer, botId);
    const third = await newTask(running.peer, botId);
    await putFile(running.peer, third, "kept.txt", Buffer.from("x"));

    const reserve = (locked: number) =>
      fill(running.engine.port, taskId, other, 1 + locked * bytes.length);
    await reserve(paths.length);
    for (let minute = 0; minute < 41; minute++) running.clock.advance(60_000);
    expect(held.calls).toHaveLength(paths.length + 10 * MAX_ENGINE_UPLOADS);
    await reserve(paths.length);
    held.lift();
    running.clock.advance(60_000);
    // Reclaim only the next four when a new upload actually needs their space.
    await reserve(paths.length - 4);
    expect(paths.filter((path) => existsSync(path))).toHaveLength(paths.length - 4);
  }, 60_000);

  it("#2112: a same-length edit before the last call cannot enter the store under the old hash", async () => {
    const { folder, home, peer, taskId } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const path = join(folder, uploadId);
    const before = lstatSync(path, { bigint: true });
    writeFileSync(path, Buffer.alloc(bytes.length, 1));
    expect(lstatSync(path, { bigint: true }).ino).toBe(before.ino);
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
    expect(contents(join(home, "files"))).toEqual([]);
    expect(contents(folder)).toEqual([]);
  });

  it("#2112: a refused move to the store leaves a replacement at the upload path alone", async () => {
    const { peer, taskId, home, folder } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const path = join(folder, uploadId);
    const change = windowsFiles.changeWindowsFile;
    const move = vi
      .spyOn(windowsFiles, "changeWindowsFile")
      .mockImplementation((from, to, expected) => {
        if (from.path === path && to) {
          fs.renameSync(path, join(home, "moved"));
          writeFileSync(path, "replacement");
        }
        return change(from, to, expected);
      });
    try {
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
    } finally {
      move.mockRestore();
    }
    expect(readFileSync(path, "utf8")).toBe("replacement");
    expect(contents(join(home, "files"))).toEqual([]);
  });

  it("#2112: a locked duplicate leaves the original readable and retries just the upload", async () => {
    const { peer, clock, taskId, home, folder } = await uploadTask();
    const fileId = await putFile(peer, taskId, "a.txt", bytes);
    const uploadId = await beginFile(peer, taskId, "b.txt", bytes);
    const held = await holdOpen(join(folder, uploadId), "Read");
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
    expect(await held.release()).toBe(sha256(bytes));
    clock.advance(60_000);
    expect(contents(folder)).toEqual([]);
    const read = await ask(peer, "read", "task.file", { taskId, fileId });
    expect(Buffer.from((read.value as { bytes: string }).bytes, "base64")).toEqual(bytes);
    expect(readFileSync(join(home, "files", sha256(bytes)))).toEqual(bytes);
  }, 60_000);

  it("#2112: a locked first piece ends the upload and removes its bytes after release", async () => {
    const { peer, clock, taskId, folder } = await uploadTask();
    const begun = await ask(peer, "call", "file.put.begin", {
      taskId,
      name: "a.txt",
      size: bytes.length,
    });
    const { uploadId } = begun.value as { uploadId: string };
    const held = await holdOpen(join(folder, uploadId), "None");
    const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
    expect(await ask(peer, "call", "file.put.piece", piece)).toMatchObject({ ok: false });
    expect(await held.release()).toBe(sha256(""));
    expect(await ask(peer, "call", "file.put.piece", piece)).toMatchObject({ ok: false });
    clock.advance(60_000);
    expect(contents(folder)).toEqual([]);
  }, 60_000);

  it("#2112: disconnect ends a locked upload and cleanup removes the file once released", async () => {
    const { peer, clock, engine: running, taskId, folder } = await uploadTask();
    const leaving = await owner(running.port);
    const uploadId = await beginFile(leaving, taskId, "notes.txt", bytes);
    const held = await holdOpen(join(folder, uploadId), "None");
    await beginFile(leaving, taskId, "more.txt", bytes);
    leaving.socket.close();
    await vi.waitFor(() => expect(readdirSync(folder)).toEqual([uploadId]));
    expect(await held.release()).toBe(sha256(bytes));
    clock.advance(60_000);
    expect(contents(folder)).toEqual([]);
    expect(await putFile(peer, taskId, "notes.txt", bytes)).toBeTruthy();
  }, 60_000);

  it("#2112: cleanup retries four locked files a minute and leaves overflow for restart", async () => {
    const home = join(tempDir("engine-uploads-"), "home");
    const folder = join(home, "uploads");
    const paths = await interrupted(home, 17);
    const attempts: string[] = [];
    let stillHeld: string | undefined;
    const refusal = refuseRemoving((path) => {
      if (!paths.includes(path) || (stillHeld && path !== stillHeld)) return;
      attempts.push(path);
      return "EBUSY";
    });
    const first = await engine(home);
    expect(attempts).toHaveLength(17);
    for (let round = 0; round < 2; round++) {
      attempts.length = 0;
      for (let minute = 1; minute <= 4; minute++) {
        first.clock.advance(60_000);
        expect(attempts).toHaveLength(4 * minute);
      }
      expect(new Set(attempts).size).toBe(16);
    }
    // A permanent lock also gives up its place after ten retries, two already tried.
    stillHeld = attempts[0];
    attempts.length = 0;
    for (let minute = 0; minute < 15; minute++) first.clock.advance(60_000);
    expect(attempts).toHaveLength(8);
    refusal.lift();
    expect(readdirSync(folder)).toHaveLength(2);
    await first.engine.close();
    expect(readdirSync(folder)).toHaveLength(2);
    await engine(home);
    await vi.waitFor(() => expect(contents(folder)).toEqual([]), { timeout: 20_000 });
  });

  it("#2112: expiring or finishing an upload leaves its replacement alone", async () => {
    const { home, folder, peer, clock, taskId } = await uploadTask();
    const expiring = await beginFile(peer, taskId, "old.txt", bytes);
    const ending = await beginFile(peer, taskId, "notes.txt", bytes);
    for (const id of [expiring, ending]) {
      fs.renameSync(join(folder, id), join(home, id));
      writeFileSync(join(folder, id), "replacement");
    }
    expect(await ask(peer, "call", "file.put.end", { uploadId: ending })).toMatchObject({
      ok: false,
    });
    clock.advance(60_000);
    for (const id of [expiring, ending])
      expect(readFileSync(join(folder, id), "utf8")).toBe("replacement");
    expect(contents(join(home, "files"))).toEqual([]);
  });

  it("#2112: a changed creation time or a second name stops an upload from entering the store", async () => {
    const { home, folder, peer, taskId } = await uploadTask();
    const changed = await beginFile(peer, taskId, "changed.txt", bytes);
    const linked = await beginFile(peer, taskId, "linked.txt", bytes);
    // Model a reused file number without relying on when Windows will actually reuse one.
    const path = join(folder, changed);
    const before = lstatSync(path, { bigint: true });
    powershell("[IO.File]::SetCreationTimeUtc($env:CLAWTRATE_FILE,[datetime]::new(2001,1,1))", {
      CLAWTRATE_FILE: path,
    });
    const after = lstatSync(path, { bigint: true });
    expect([after.dev, after.ino]).toEqual([before.dev, before.ino]);
    expect(after.birthtimeNs).not.toBe(before.birthtimeNs);
    linkSync(join(folder, linked), join(home, "other"));
    for (const uploadId of [changed, linked]) {
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({ ok: false });
      expect(readFileSync(join(folder, uploadId))).toEqual(bytes);
    }
    expect(contents(join(home, "files"))).toEqual([]);
  }, 60_000);

  it("#2112: a piece neither recreates a missing upload nor appends to a replacement", async () => {
    const { home, peer, taskId } = await uploadTask();
    for (const replace of [false, true]) {
      const begun = await ask(peer, "call", "file.put.begin", {
        taskId,
        name: "notes.txt",
        size: bytes.length,
      });
      const { uploadId } = begun.value as { uploadId: string };
      const path = join(home, "uploads", uploadId);
      fs.renameSync(path, join(home, uploadId));
      if (replace) writeFileSync(path, "replacement");
      const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
      expect(await ask(peer, "call", "file.put.piece", piece)).toMatchObject({ ok: false });
      expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
        ok: false,
        reason: "That upload is not open.",
      });
      if (replace) expect(readFileSync(path, "utf8")).toBe("replacement");
      else expect(existsSync(path)).toBe(false);
    }
  });

  it.each(["folder", "junction"])(
    "#2112: changing uploads to another %s prevents writing, storing or deleting files there",
    async (kind) => {
      const { home, folder, peer, clock, taskId } = await uploadTask();
      const moved = join(home, "moved");
      const pending = await beginFile(peer, taskId, "held.txt", bytes);
      const refusal = refuseRemoving({ [join(folder, pending)]: "EBUSY" });
      clock.advance(60_000);
      expect(refusal.calls).toEqual(["discard EBUSY"]);
      refusal.lift();
      const expiring = await beginFile(peer, taskId, "old.txt", bytes);
      const ending = await beginFile(peer, taskId, "notes.txt", bytes);
      fs.renameSync(folder, moved);
      if (kind === "junction") symlinkSync(moved, folder, "junction");
      else {
        mkdirSync(folder);
        for (const id of [pending, expiring, ending])
          fs.renameSync(join(moved, id), join(folder, id));
      }
      expect(await ask(peer, "call", "file.put.end", { uploadId: ending })).toMatchObject({
        ok: false,
      });
      expect(
        await ask(peer, "call", "file.put.begin", { taskId, name: "new.txt", size: 1 }),
      ).toMatchObject({ ok: false });
      clock.advance(60_000);
      expect(readdirSync(folder).sort()).toEqual([pending, expiring, ending].sort());
      expect(contents(join(home, "files"))).toEqual([]);
    },
  );

  it("#2112: missing uploads and a missing folder stay gone until a new upload begins", async () => {
    const { folder, peer, clock, taskId } = await uploadTask();
    const held = await beginFile(peer, taskId, "held.txt", bytes);
    const refusal = refuseRemoving({ [join(folder, held)]: "EBUSY" });
    clock.advance(60_000);
    refusal.lift();
    const ending = await beginFile(peer, taskId, "notes.txt", bytes);
    fs.unlinkSync(join(folder, held));
    fs.unlinkSync(join(folder, ending));
    fs.rmdirSync(folder);
    expect(await ask(peer, "call", "file.put.end", { uploadId: ending })).toMatchObject({
      ok: false,
    });
    clock.advance(60_000);
    expect(existsSync(folder)).toBe(false);
    expect(await putFile(peer, taskId, "new.txt", bytes)).toBeTruthy();
  });

  it("#2112: startup leaves a file that arrives as the last unfinished upload goes", async () => {
    const home = join(tempDir("engine-uploads-"), "home");
    const folder = join(home, "uploads");
    const old = (await interrupted(home, 1))[0]!;
    const arrival = refuseRemoving((path) => {
      if (path === old) writeFileSync(join(folder, "new"), "new");
      return undefined;
    });
    await engine(home);
    arrival.lift();
    expect(readdirSync(folder)).toEqual(["new"]);
  });

  it("#2112: an idle upload held open expires and the next attachment reaches the bot", async () => {
    const running = await uploadTask();
    const { peer, clock, home, folder, taskId } = running;
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const held = await holdOpen(join(folder, uploadId), "Read");
    await beginFile(peer, taskId, "notes.txt", bytes);
    clock.advance(60_000);
    expect(readdirSync(folder)).toEqual([uploadId]);
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
      ok: false,
      reason: "That upload is not open.",
    });
    expect(await held.release()).toBe(sha256(bytes));

    // The next cleanup must leave an upload still in progress alone.
    clock.advance(30_000);
    const next = await beginFile(peer, taskId, "notes.txt", bytes);
    clock.advance(30_000);
    expect(readdirSync(folder)).toEqual([next]);
    const ended = await ask(peer, "call", "file.put.end", { uploadId: next });
    expect(ended).toMatchObject({ ok: true });
    const { fileId } = ended.value as { fileId: string };
    const [file] = await sent(running, taskId, [fileId], 1);
    expect(file?.path).toBe(join(home, "task-files", taskId, fileId, "notes.txt"));
    expect(readByWindows([file!.path])).toEqual([sha256(bytes)]);
  }, 60_000);

  it("#2112: a locked upload that cannot be stored stays unsent and is removed once released", async () => {
    const { home, folder, peer, clock, taskId } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const path = join(folder, uploadId);
    const held = await holdOpen(path, "Read");
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
      ok: false,
      reason: "failed",
    });
    expect(await held.release()).toBe(sha256(bytes));
    clock.advance(60_000);
    expect(existsSync(path)).toBe(false);
    expect(contents(join(home, "files"))).toEqual([]);
    expect(await ask(peer, "call", "file.put.end", { uploadId })).toMatchObject({
      ok: false,
      reason: "That upload is not open.",
    });
  }, 60_000);

  it("#2112: deleting a task ends its locked upload and cleanup leaves a replacement alone", async () => {
    const { home, folder, peer, clock, taskId } = await uploadTask();
    const uploadId = await beginFile(peer, taskId, "notes.txt", bytes);
    const path = join(folder, uploadId);
    const held = await holdOpen(path, "Read");
    await beginFile(peer, taskId, "another.txt", bytes);
    await deleted(peer, taskId);
    expect(readdirSync(folder)).toEqual([uploadId]);
    expect(await held.release()).toBe(sha256(bytes));
    fs.renameSync(path, join(home, "moved"));
    writeFileSync(path, "replacement");
    clock.advance(60_000);
    expect(readFileSync(path, "utf8")).toBe("replacement");
  }, 60_000);

  it("#2112: shutdown removes other uploads around a replacement without deleting it", async () => {
    const { peer, taskId, home, folder, engine: running } = await uploadTask();
    await beginFile(peer, taskId, "one.txt", bytes);
    const id = await beginFile(peer, taskId, "two.txt", bytes);
    await beginFile(peer, taskId, "three.txt", bytes);
    const path = join(folder, id);
    fs.renameSync(path, join(home, "moved"));
    writeFileSync(path, "replacement");
    await running.close();
    expect(readdirSync(folder)).toEqual([id]);
    expect(readFileSync(path, "utf8")).toBe("replacement");
    expect(readFileSync(join(home, "moved"))).toEqual(bytes);
  });

  it("#2112: the engine closes and restarts while a program holds an unfinished upload open", async () => {
    const home = privateHome();
    const folder = join(home, "uploads");
    const first = await engine(home);
    const { taskId } = await botAndTask(first.peer);
    const uploadId = await beginFile(first.peer, taskId, "notes.txt", bytes);
    const held = await holdOpen(join(folder, uploadId), "Read");
    await beginFile(first.peer, taskId, "notes.txt", bytes);
    const other = await beginFile(first.peer, taskId, "other.txt", bytes);
    fs.renameSync(join(folder, other), join(home, other));
    await first.engine.close();
    expect(readdirSync(folder)).toEqual([uploadId]);

    // A crash may also leave an ordinary upload behind.
    fs.renameSync(join(home, other), join(folder, other));
    const second = await engine(home);
    await vi.waitFor(() => expect(readdirSync(folder)).toEqual([uploadId]), { timeout: 20_000 });
    expect(await ask(second.peer, "call", "file.put.end", { uploadId })).toMatchObject({
      ok: false,
      reason: "That upload is not open.",
    });
    const fresh = await twoPieces(second.peer, taskId, home);
    expect(fresh).not.toBe(folder);
    expect(readdirSync(folder)).toEqual([uploadId]);
    expect(await held.release()).toBe(sha256(bytes));
    second.clock.advance(60_000);
    expect(contents(folder)).toEqual([]);
    expect(await twoPieces(second.peer, taskId, home)).toBe(fresh);
  }, 60_000);
});

describe("a stored file a sweep can't remove", () => {
  /**
   * A store on `platform` with three files no task holds, and what it told its log, if it has one.
   * The third's hash sorts last, so a sweep that stopped at either of the others would miss it on a
   * disk that lists names in order. A log that `throws` throws each line after taking it.
   */
  function storeOn(platform: NodeJS.Platform, logged = true, throws = false) {
    const home = join(tempDir("engine-store-"), "home");
    const told: string[] = [];
    const log = (line: string): void => {
      told.push(line);
      if (throws) throw new Error(`The log failed in ${home}.`);
    };
    const store = createFileStore(home, { platform, ...(logged && { log }) });
    const [first, second, last] = ["kept", "held", "other"].map((word) => {
      const hash = store.hold(Buffer.from(`made-up bytes ${word}\n`));
      store.release(hash);
      return hash;
    }) as [string, string, string];
    expect([first, second, last].sort()).toEqual([first, second, last]);
    const [one, two, three] = [first, second, last].map((hash) => store.path(hash));
    return { home, store, told, hashes: [first, second, last], paths: [one!, two!, three!] };
  }

  it("keeps on Windows a file another program holds open, untold, and takes one gone as removed", () => {
    const { home, store, told, paths } = storeOn("win32");
    const [busy, gone, free] = paths;
    const refusal = refuseRemoving({ [busy!]: "EBUSY", [gone!]: "ENOENT" });
    store.sweep(() => false);
    expect(refusal.calls.sort()).toEqual(["unlink EBUSY", "unlink ENOENT"]);
    expect(told).toEqual([]);
    expect([existsSync(busy!), existsSync(free!)]).toEqual([true, false]);
    // Let go: the next sweep removes it.
    refusal.lift();
    store.sweep(() => false);
    expect(readdirSync(join(home, "files"))).toEqual([]);
    expect(told).toEqual([]);
  });

  it("tells its log once a sweep when files can't go for another reason, on every system, and tries them again", () => {
    // macOS and Linux remove as before, and take no refusal as a file held open.
    const cases = [
      ["win32", "EPERM", "unlink"],
      ["win32", "EACCES", "unlink"],
      ["linux", "EACCES", "rm"],
      ["darwin", "EPERM", "rm"],
      ["linux", "EBUSY", "rm"],
    ] as const;
    for (const [platform, code, call] of cases) {
      const said = `${platform} ${code}`;
      const { home, store, told, hashes, paths } = storeOn(platform);
      const [one, two, free] = paths;
      const refusal = refuseRemoving({ [one!]: code, [two!]: code });
      store.sweep(() => false);
      // Both are tried, and the one after them still goes.
      expect(refusal.calls.sort(), said).toEqual([`${call} ${code}`, `${call} ${code}`]);
      expect(
        paths.map((path) => existsSync(path)),
        said,
      ).toEqual([true, true, false]);
      expect(told, said).toEqual([FILE_NOT_REMOVED_LINE]);
      store.sweep(() => false);
      expect(told, said).toEqual([FILE_NOT_REMOVED_LINE, FILE_NOT_REMOVED_LINE]);
      refusal.lift();
      store.sweep(() => false);
      expect(readdirSync(join(home, "files")), said).toEqual([]);
      expect(told, said).toHaveLength(2);
      expect(existsSync(free!), said).toBe(false);
      namesNothing(told, home, ...hashes);
    }
  });

  it("throws its line without a log at the first file that can't go, naming nothing of it", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { home, store, hashes, paths } = storeOn(platform, false);
      const code = platform === "win32" ? "EPERM" : "EACCES";
      const refusal = refuseRemoving(Object.fromEntries(paths.map((path) => [path, code])));
      let thrown: unknown;
      try {
        store.sweep(() => false);
      } catch (error) {
        thrown = error;
      }
      refusal.lift();
      expect(refusal.calls, platform).toHaveLength(1);
      expect(thrown, platform).toBeInstanceOf(Error);
      expect({ ...(thrown as Error), message: (thrown as Error).message }, platform).toEqual({
        message: FILE_NOT_REMOVED_LINE,
      });
      namesNothing([String((thrown as Error).stack).split("\n")[0]!], home, ...hashes);
    }
  });

  it("goes on past a log that throws, tries every file and tells the log once a sweep", () => {
    for (const platform of ["win32", "linux"] as const) {
      const { home, store, told, hashes, paths } = storeOn(platform, true, true);
      const code = platform === "win32" ? "EPERM" : "EACCES";
      const [one, two] = paths;
      const refusal = refuseRemoving({ [one!]: code, [two!]: code });
      // The log throws at whichever refused file comes first; the other is still tried, and the
      // free one goes.
      expect(() => store.sweep(() => false), platform).not.toThrow();
      expect(refusal.calls, platform).toHaveLength(2);
      expect(
        paths.map((path) => existsSync(path)),
        platform,
      ).toEqual([true, true, false]);
      expect(told, platform).toEqual([FILE_NOT_REMOVED_LINE]);
      // The next sweep tries both again and tells the log once more.
      expect(() => store.sweep(() => false), platform).not.toThrow();
      expect(refusal.calls, platform).toHaveLength(4);
      expect(told, platform).toEqual([FILE_NOT_REMOVED_LINE, FILE_NOT_REMOVED_LINE]);
      refusal.lift();
      store.sweep(() => false);
      expect(readdirSync(join(home, "files")), platform).toEqual([]);
      expect(told, platform).toHaveLength(2);
      namesNothing(told, home, ...hashes);
    }
  });

  it("goes on in a running engine: the task's delete stands, an upload ends and the log is told without a path", async () => {
    const home = join(tempDir("engine-store-"), "home");
    const said = consoleLines();
    const written = stderrWrites();
    const running = await engine(home);
    const { botId, taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes the system won't let go\n");
    await sent(running, taskId, [await putFile(running.peer, taskId, "notes.txt", bytes)], 1);
    const stored = join(home, "files", sha256(bytes));
    const [call, code] = process.platform === "win32" ? ["unlink", "EPERM"] : ["rm", "EACCES"];
    const refusal = refuseRemoving({ [stored]: code });
    await deleted(running.peer, taskId);
    expect(refusal.calls).toEqual([`${call} ${code}`]);
    expect(existsSync(stored)).toBe(true);
    expect(running.told).toEqual([FILE_NOT_REMOVED_LINE]);
    // An upload ends with its own file, and the sweep after it is refused and told again.
    const other = await newTask(running.peer, botId);
    const dropped = await putFile(running.peer, other, "other.txt", Buffer.from("made-up\n"));
    expect(running.told).toEqual([FILE_NOT_REMOVED_LINE, FILE_NOT_REMOVED_LINE]);
    // Once the system lets it go, the next sweep removes it and tells nothing.
    refusal.lift();
    expect(await ask(running.peer, "call", "file.drop", { fileId: dropped })).toMatchObject({
      ok: true,
    });
    expect(readdirSync(join(home, "files"))).toEqual([]);
    expect(running.told).toHaveLength(2);
    namesNothing(running.told, home, sha256(bytes), "notes");
    // Its log alone is told: nothing goes to standard error as well.
    expect(said).toEqual([]);
    expect(written).toEqual([]);
  }, 60_000);

  it("goes on in a running engine whose log throws: the delete stands, the other file goes and an upload ends", async () => {
    const home = join(tempDir("engine-store-"), "home");
    const running = await engine(home, "throws");
    const { botId, taskId } = await botAndTask(running.peer);
    const both = ["one", "two"].map((word) => Buffer.from(`made-up notes ${word}\n`));
    for (const [index, bytes] of both.entries()) {
      await putFile(running.peer, taskId, `notes-${index}.txt`, bytes);
    }
    const stored = both.map((bytes) => join(home, "files", sha256(bytes)));
    // The system won't let go of the first of them a sweep tries, in whatever order the disk
    // lists them, so the log throws before the sweep reaches the other.
    const [call, code] = process.platform === "win32" ? ["unlink", "EPERM"] : ["rm", "EACCES"];
    let refused: string | undefined;
    const refusal = refuseRemoving((path) => {
      if (!stored.includes(path)) return undefined;
      refused ??= path;
      return path === refused ? code : undefined;
    });
    await deleted(running.peer, taskId);
    expect(refusal.calls).toEqual([`${call} ${code}`]);
    expect(stored.filter((path) => existsSync(path))).toEqual([refused]);
    expect(running.told).toEqual([FILE_NOT_REMOVED_LINE]);
    // An upload ends with its own file, though the sweep after it is refused and the log throws.
    const other = await newTask(running.peer, botId);
    const dropped = await putFile(running.peer, other, "other.txt", Buffer.from("made-up\n"));
    expect(refusal.calls).toEqual([`${call} ${code}`, `${call} ${code}`]);
    expect(running.told).toEqual([FILE_NOT_REMOVED_LINE, FILE_NOT_REMOVED_LINE]);
    refusal.lift();
    expect(await ask(running.peer, "call", "file.drop", { fileId: dropped })).toMatchObject({
      ok: true,
    });
    expect(readdirSync(join(home, "files"))).toEqual([]);
    expect(running.told).toHaveLength(2);
    namesNothing(running.told, home, ...both.map((bytes) => sha256(bytes)), "notes");
  }, 60_000);

  it("says the line on standard error, and only there, in a running engine started without a log", async () => {
    const home = join(tempDir("engine-store-"), "home");
    const said = consoleLines();
    const written = stderrWrites();
    const listening = process.stderr.listenerCount("error");
    const running = await engine(home, false);
    const { botId, taskId } = await botAndTask(running.peer);
    const bytes = Buffer.from("made-up notes the system won't let go\n");
    await sent(running, taskId, [await putFile(running.peer, taskId, "notes.txt", bytes)], 1);
    const stored = join(home, "files", sha256(bytes));
    const refusal = refuseRemoving({ [stored]: process.platform === "win32" ? "EPERM" : "EACCES" });
    await deleted(running.peer, taskId);
    expect(existsSync(stored)).toBe(true);
    expect(written).toEqual([`${FILE_NOT_REMOVED_LINE}\n`]);
    // The sweep at an upload's end is refused too, and says it once more.
    const other = await newTask(running.peer, botId);
    const dropped = await putFile(running.peer, other, "other.txt", Buffer.from("made-up\n"));
    expect(written).toEqual([`${FILE_NOT_REMOVED_LINE}\n`, `${FILE_NOT_REMOVED_LINE}\n`]);
    refusal.lift();
    expect(await ask(running.peer, "call", "file.drop", { fileId: dropped })).toMatchObject({
      ok: true,
    });
    expect(readdirSync(join(home, "files"))).toEqual([]);
    expect(written).toHaveLength(2);
    // Nothing through the console, and no listener left on standard error once its writes ended.
    expect(said).toEqual([]);
    expect(process.stderr.listenerCount("error")).toBe(listening);
    expect(running.told).toEqual([]);
    namesNothing(written, home, sha256(bytes), "notes");
  }, 60_000);

  it("goes on in an engine's own process without a log once the reader of its standard error has closed", async () => {
    const home = join(tempDir("engine-store-"), "home");
    // A folder named as a stored file no task holds: no system removes it as a file, so each
    // sweep of the engine's own process is refused, with no stand-in.
    const folder = join(home, "files", "f".repeat(64));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "inside.txt"), "made-up\n");
    const running = engineProcess(home);
    const { said, alive } = running;
    // Its start's sweep says the line once on standard error, and nothing else.
    await alive(settled(() => said.out.endsWith("\n") && said.err.endsWith("\n")));
    expect(said.err).toBe(`${FILE_NOT_REMOVED_LINE}\n`);
    const port = Number(said.out);
    // Then the reader closes, and each line said there after fails in the system's own pipe.
    const closed = new Promise((resolve) => running.child.stderr.once("close", resolve));
    running.child.stderr.destroy();
    await closed;
    const peer = await alive(owner(port));
    const { botId, taskId } = await alive(botAndTask(peer));
    const [one, two, three] = ["one", "two", "three"].map((word) =>
      Buffer.from(`made-up notes ${word}\n`),
    ) as [Buffer, Buffer, Buffer];
    // Each upload's end sweeps, and so does the delete.
    await alive(putFile(peer, taskId, "one.txt", one));
    await alive(putFile(peer, taskId, "two.txt", two));
    await alive(deleted(peer, taskId));
    const other = await alive(newTask(peer, botId));
    await alive(putFile(peer, other, "three.txt", three));
    // The deleted task's files went, the folder stays whole and the last upload's file is kept.
    expect(readdirSync(join(home, "files")).sort()).toEqual([sha256(three), "f".repeat(64)].sort());
    expect(contents(folder)).toEqual(["inside.txt"]);
    // It ends when its input does, having said nothing more on standard output.
    running.child.stdin.end();
    expect(await running.ended).toEqual({ code: 0, signal: null });
    expect(said.out).toBe(`${port}\n`);
  }, 60_000);
});
