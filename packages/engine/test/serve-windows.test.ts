// `serve` and the commands that reach it, on Windows, in this process: homes in a temporary folder
// of the test's own, a scripted agent and stand-ins for Tailscale and the local network that run
// nothing. Each engine stops by its signal, which Ctrl+C, Ctrl+Break and the console's closing
// abort; an engine ended from outside is played by putting back the control file it leaves.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { basename, join, parse, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AgentSetUp } from "../src/agents/setup.ts";
import { CONTROL_SOCKET, CONTROL_WAIT_MS } from "../src/control.ts";
import {
  askWindowsControl,
  CONTROL_FILE,
  CONTROL_FILE_NEW,
  controlFileText,
  controlKeys,
  helloLine,
  openRequest,
  parseControlFile,
  sealAnswer,
} from "../src/control-windows.ts";
import { readHomeFacts } from "../src/home-windows.ts";
import type * as HomeWindows from "../src/home-windows.ts";
import { LAN_NOT_ON_WINDOWS } from "../src/lan/key.ts";
import type { LanSetUp } from "../src/lan/lan.ts";
import { latestCopy } from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  CLOSED_MS,
  MAX_FAILED_STARTS,
  OPENED_KEY,
  openedFor,
} from "../src/record-switch.ts";
import { Refusal, refusalOf } from "../src/refusal.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import {
  runPair,
  runServe,
  runSharingOff,
  runStatus,
  runTunnelOff,
  runTunnelOn,
  runLanOn,
  type ControlCommandOptions,
} from "../src/serve.ts";
import { serviceStateOf } from "../src/service.ts";
import {
  LAUNCHER_FILE,
  launcherArgs,
  TASK_PREFIX,
  WINDOWS_KEPT,
  type TaskFound,
  type WindowsTasks,
} from "../src/service-windows.ts";
import { PortTakenError, startEngine } from "../src/start.ts";
import { TUNNEL_RECORD, type TunnelStarter } from "../src/tunnel/tunnel.ts";
import { FILES_NOT_READY } from "../src/turns/files.ts";
import { ENGINE_VERSION } from "../src/version.ts";
import { DEVICE_SCOPES } from "../src/devices/devices.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { BEFORE_QUOTES } from "./helpers.ts";
import { connect, manualClock, type Frame, type Peer } from "./socket.ts";

const RUN_SECRET = "serve-windows-run-secret-3b8e-41d0-9c62-7a5f";
const HOST = "box.tailnet.example";

/**
 * When `gives` is set, what the home check gives in place of Windows PowerShell's look, and each
 * home it was asked about; else the check is the real one.
 */
const homeCheck = vi.hoisted(() => ({
  gives: undefined as
    | undefined
    | ((use: "serve" | "reach") => { home: string; found: "missing" | "ready" }),
  asked: [] as string[],
  /**
   * When set, what Windows PowerShell prints of the folders and copies of a task's files is
   * changed by it before it is judged: no rule on disk is ever changed.
   */
  places: undefined as undefined | ((stdout: string, paths: readonly string[]) => string),
  /** Each set of paths of a task's files that was judged. */
  placesAsked: [] as string[][],
}));
vi.mock("../src/home-windows.ts", async (importOriginal) => {
  const real = await importOriginal<typeof HomeWindows>();
  const checkWindowsHome: typeof real.checkWindowsHome = async (home, use, read) => {
    if (homeCheck.gives === undefined) return real.checkWindowsHome(home, use, read);
    homeCheck.asked.push(home);
    return homeCheck.gives(use);
  };
  const checkWindowsPlaces: typeof real.checkWindowsPlaces = async (
    paths,
    read = real.readHomeFacts,
  ) => {
    homeCheck.placesAsked.push(paths.map(([path]) => path));
    const { places } = homeCheck;
    if (places === undefined) return real.checkWindowsPlaces(paths, read);
    return real.checkWindowsPlaces(paths, async (...args) => places(await read(...args), args[0]));
  };
  return { ...real, checkWindowsHome, checkWindowsPlaces };
});

/** Text written to it, kept. */
function output() {
  const out = { text: "" };
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      out.text += String(chunk);
      done();
    },
  });
  return Object.assign(out, { stream });
}

/** A person's home and an engine's home, not made yet, inside a folder this test owns. */
function homes() {
  const root = tempDir("serve-windows-");
  const personHome = join(root, "person");
  mkdirSync(personHome);
  return { root, personHome, home: join(root, "home") };
}

/** A stand-in for what starts a program: it starts nothing. */
const setUp = (personHome: string): AgentSetUp => ({
  home: personHome,
  platform: "win32",
  start: () => {
    throw new Error("nothing is started in a test");
  },
  fetch: () => Promise.reject(new Error("nothing is fetched in a test")),
  canRun: () => false,
});

/** Tailscale and the local network as Windows has them for the engine: nothing is ever run. */
const tunnel: TunnelStarter = {
  platform: "win32",
  run: () => Promise.reject(new Error("nothing is run in a test")),
};
const lan: LanSetUp = {
  platform: "win32",
  openssl: () => undefined,
  bonjour: {
    publish: () => Promise.reject(new Error("nothing is published in a test")),
    close: async () => {},
  },
};

async function serveIn(
  personHome: string,
  argv: string[],
  codex = new ScriptedAgent({ turns: [] }),
) {
  const out = output();
  const stop = new AbortController();
  const serving = await runServe({
    argv,
    agents: new Map([["codex", codex]]),
    env: { ENGINE_TEST: "yes" },
    personHome,
    platform: "win32",
    setUp: setUp(personHome),
    tunnel,
    lan,
    stdout: out.stream,
    stop: stop.signal,
    makeSecret: () => RUN_SECRET,
  });
  onTestFinished(async () => {
    stop.abort();
    await serving.closed;
  });
  const stopped = async () => {
    stop.abort();
    await serving.closed;
  };
  return { ...serving, out, stop: stopped };
}

/** A port nothing listens on just now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Runs `command` with `argv` in `personHome`, and what it printed. */
async function command(
  run: (options: ControlCommandOptions) => Promise<unknown>,
  personHome: string,
  argv: string[],
) {
  const out = output();
  const returned = await run({ argv, personHome, platform: "win32", stdout: out.stream });
  return { returned, text: out.text };
}

const reasonOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    (error: unknown) => refusalOf(error),
  );

/** What `promise` is refused with; one that is not refused fails the test. */
const refusedBy = (promise: Promise<unknown>): Promise<Refusal> =>
  promise.then(
    () => {
      throw new Error("It was not refused.");
    },
    (error: unknown) => error as Refusal,
  );

/** The first frame `peer` is sent that `match` takes, skipping the others. */
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let commands = 0;
/** The id the engine gave what `kind` made, once it is answered. */
async function made(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `serve-windows-${++commands}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return (result.made as string[])[0]!;
}

/** The owner on `port`, with the run's secret, as no person ever is under `serve`. */
async function ownerAt(port: number): Promise<Peer> {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: RUN_SECRET });
  expect(await peer.next()).toMatchObject({ t: "welcome" });
  return peer;
}

/** A bot on the scripted agent, ready, and a task of it. */
async function botAndTask(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const botId = await made(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  return { botId, taskId: await made(peer, "task.create", { botId, title: "Plan" }) };
}

/** What a call answers, once it is answered with a value. */
async function called(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `serve-windows-${++commands}`;
  peer.send({ t: "call", id, kind, payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  expect(answer).toMatchObject({ ok: true });
  return answer.value as Frame;
}

/** A file put in `taskId` in one piece, ready to send: its id. */
async function putFile(peer: Peer, taskId: string, name: string, bytes: Buffer): Promise<string> {
  const { uploadId } = await called(peer, "file.put.begin", { taskId, name, size: bytes.length });
  await called(peer, "file.put.piece", { uploadId, offset: 0, bytes: bytes.toString("base64") });
  return (await called(peer, "file.put.end", { uploadId })).fileId as string;
}

/** Waits until the task's turns are `turns`, each its status and the line it failed with. */
async function turnsEnded(
  peer: Peer,
  taskId: string,
  turns: readonly (readonly [string, string | null])[],
): Promise<void> {
  await vi.waitFor(
    async () => {
      peer.send({ t: "follow", stream: "task", taskId });
      const frame = await until(peer, (each) => each.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      const seen = (frame.turns as Frame[]).map((turn) => [
        turn.status,
        turn.failureMessage ?? null,
      ]);
      expect(seen).toEqual(turns);
    },
    { timeout: 30_000, interval: 200 },
  );
}

/**
 * What Windows PowerShell printed, with one more rule on `folder`: everyone may read it and all
 * that is made in it.
 */
const openToEveryone = (folder: string) => (stdout: string, paths: readonly string[]) => {
  const at = paths.indexOf(folder);
  return stdout
    .split(/\r?\n/)
    .map((line) =>
      at !== -1 && line.startsWith(`${at}|`) ? `${line};0,3,${0x1200a9},S-1-1-0` : line,
    )
    .join("\n");
};

/**
 * The words Windows PowerShell 5.1 reads in the command at the end of `line`, as a person who
 * pasted it would run it; it throws when PowerShell can't read it.
 */
function wordsOf(line: string): string[] {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$tokens = $null",
    "$errors = $null",
    "$ast = [Management.Automation.Language.Parser]::ParseInput($env:CLAWTRATE_LINE, [ref]$tokens, [ref]$errors)",
    "if ($errors.Count -gt 0) { exit 3 }",
    "foreach ($word in $ast.EndBlock.Statements[0].PipelineElements[0].CommandElements) {",
    "  if ($word -is [Management.Automation.Language.StringConstantExpressionAst]) { $text = $word.Value }",
    "  else { $text = $word.Extent.Text }",
    "  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))",
    "}",
  ].join("\n");
  const printed = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      encoding: "utf8",
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"),
        ),
        CLAWTRATE_LINE: line.slice(line.indexOf("clawtrate-engine ")),
      },
    },
  );
  return printed
    .split(/\r?\n/)
    .filter((word) => word !== "")
    .map((word) => Buffer.from(word, "base64").toString("utf8"));
}

const BEFORE = SCHEMA_VERSION - 1;

/** Makes the record in `home` the release before's, opened to apps there: a start migrates it. */
function asBefore(home: string): void {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    db.exec(`${BEFORE_QUOTES} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
      INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');`);
  } finally {
    db.close();
  }
}

/** The rows `sql` gives from the record at `path`, which no engine holds. */
function rowsOf(path: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** `node:fs` as a module object: a function set on it reaches the engine's own imports. */
const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

/** Whether a file opened with `flags` can be written through what it was opened with. */
const writable = (flags: NodeFs.OpenMode | undefined): boolean =>
  typeof flags === "number"
    ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0
    : /[wa+]/.test(flags ?? "r");

type DiskStep =
  | { flushed: string; writable: boolean; ok: boolean }
  | { closed: string }
  | { renamed: string; to: string };

/**
 * Each flush of a file the engine opened, each close of one and each rename, in order, from now
 * until the test ends. Every call goes on to the system's own, so each flush is a real one.
 */
function diskSteps(): DiskStep[] {
  const steps: DiskStep[] = [];
  const open = new Map<number, { path: string; writable: boolean }>();
  const { openSync, fsyncSync, closeSync, renameSync } = fs;
  fs.openSync = (...args: Parameters<typeof openSync>) => {
    const fd = openSync(...args);
    const [path, flags] = args;
    open.set(fd, { path: String(path), writable: writable(flags) });
    return fd;
  };
  fs.fsyncSync = (fd: number) => {
    const file = open.get(fd);
    try {
      fsyncSync(fd);
    } catch (error) {
      if (file !== undefined)
        steps.push({ flushed: file.path, writable: file.writable, ok: false });
      throw error;
    }
    if (file !== undefined) steps.push({ flushed: file.path, writable: file.writable, ok: true });
  };
  fs.closeSync = (fd: number) => {
    const file = open.get(fd);
    closeSync(fd);
    open.delete(fd);
    if (file !== undefined) steps.push({ closed: file.path });
  };
  fs.renameSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
    renameSync(from, to);
    steps.push({ renamed: String(from), to: String(to) });
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, { openSync, fsyncSync, closeSync, renameSync });
    syncBuiltinESMExports();
  });
  return steps;
}

/**
 * How many times a file was renamed into place as `name`. Each time, the file renamed must have
 * been flushed first through a descriptor that could write it, the flush done, and that
 * descriptor closed before the rename.
 */
function flushedEach(steps: readonly DiskStep[], name: string): number {
  const renames = steps.flatMap((step, at) =>
    "renamed" in step && basename(step.to) === name ? [{ from: step.renamed, at }] : [],
  );
  for (const { from, at } of renames) {
    const flushed = steps
      .slice(0, at)
      .findLastIndex((step) => "flushed" in step && step.flushed === from);
    expect(steps[flushed]).toEqual({ flushed: from, writable: true, ok: true });
    expect(steps.slice(flushed, at)).toContainEqual({ closed: from });
  }
  return renames.length;
}

describe.runIf(process.platform === "win32")("serve on Windows", () => {
  it("serves in a home it makes, answers status, pair and sharing off, and leaves no control file once stopped", async () => {
    const { personHome, home } = homes();
    const port = await freePort();
    const serving = await serveIn(personHome, ["--home", home, "--port", String(port)]);
    expect(serving.out.text).toBe(
      [
        `The engine is running in ${home}.`,
        `It listens on 127.0.0.1:${port}.`,
        // With no tunnel of its own on Windows, the engine needs the address one serves it at.
        `To let a device in, give the address a tunnel serves port ${port} at, with: clawtrate-engine pair --home '${home}' --host <name>`,
        "",
      ].join("\n"),
    );
    expect(readdirSync(home)).toContain(CONTROL_FILE);
    const { engineId } = serving.engine;

    const status = await command(runStatus, personHome, ["--home", home]);
    expect(status).toEqual({
      returned: 0,
      text: `The engine ${engineId} listens on 127.0.0.1:${port}.\nSharing is off.\n`,
    });
    const json = await command(runStatus, personHome, ["--home", home, "--json"]);
    expect(json.returned).toBe(0);
    expect(JSON.parse(json.text)).toEqual({
      running: true,
      home,
      port,
      engineId,
      version: ENGINE_VERSION,
      sharing: false,
      devices: 0,
      tunnel: expect.objectContaining({ available: false, on: false }),
      lan: expect.objectContaining({ on: false, listening: false }),
    });

    // The code's shape alone is looked at; nothing of it is printed.
    const paired = await command(runPair, personHome, ["--home", home, "--host", HOST, "--json"]);
    expect(JSON.parse(paired.text)).toEqual({
      code: expect.stringMatching(/^[A-Z2-7]{20}$/),
      codeId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      host: HOST,
      expiresAt: expect.any(String),
    });
    const pair = await command(runPair, personHome, ["--home", home, "--host", HOST]);
    expect(pair.text).toMatch(
      /^Code: [A-Z2-7]{20}\nGood once, until .+\.\nAddress: box\.tailnet\.example\nLink: clawtrate:\/\/pair\?/,
    );
    const here = await command(runPair, personHome, ["--home", home, "--here", "--json"]);
    expect(JSON.parse(here.text)).toMatchObject({ port, engineId });
    expect((await command(runStatus, personHome, ["--home", home])).text).toContain(
      "Sharing is on, with 0 devices.",
    );
    expect(await command(runSharingOff, personHome, ["--home", home])).toEqual({
      returned: undefined,
      text: "Sharing is off. Every device has to pair again.\n",
    });

    await serving.stop();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    expect(existsSync(join(home, CONTROL_FILE_NEW))).toBe(false);
    await expect(command(runStatus, personHome, ["--home", home])).rejects.toThrow(
      new Refusal(
        `No engine is running in ${home}; start one with: clawtrate-engine serve --home '${home}'`,
        "no-engine",
      ),
    );
    expect(await command(runStatus, personHome, ["--home", home, "--json"])).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home })}\n`,
    });
    // The run's owner secret was never written.
    for (const name of readdirSync(home, { recursive: true, withFileTypes: true })) {
      if (!name.isFile()) continue;
      expect(readFileSync(join(name.parentPath, name.name)).includes(RUN_SECRET)).toBe(false);
    }
  });

  it("lets a paired device run a bot's turn, come back with its own token, and not after sharing off", async () => {
    const { personHome, home } = homes();
    const port = await freePort();
    const reply = "Hello from the scripted agent.";
    const codex = new ScriptedAgent({ turns: [[{ type: "say", pieces: [reply] }]] });
    const serving = await serveIn(personHome, ["--home", home, "--port", String(port)], codex);
    const paired = await command(runPair, personHome, ["--home", home, "--host", HOST, "--json"]);
    const { code } = JSON.parse(paired.text) as { code: string };

    const phone = await connect(port, { host: HOST });
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    const welcome = await phone.next();
    expect(welcome).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
    const { token } = (welcome as { device: { token: string } }).device;
    phone.send({ t: "follow", stream: "shell" });
    const botId = await made(phone, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await until(
      phone,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    phone.send({ t: "unfollow", stream: "shell" });
    const taskId = await made(phone, "task.create", { botId, title: "Plan" });
    phone.send({ t: "follow", stream: "task", taskId });
    await until(phone, (frame) => frame.t === "task.snapshot");
    await made(phone, "message.send", { taskId, text: "Hello" });
    const events = await until(
      phone,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
    );
    expect((events.events as Frame[]).find((event) => event.kind === "turn.ended")).toMatchObject({
      payload: { status: "finished" },
    });
    phone.socket.close();
    await phone.closed;

    // Back with the token it was given, it finds the reply in the task.
    const again = await connect(port, { host: HOST });
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await again.next()).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
    again.send({ t: "follow", stream: "task", taskId });
    expect(JSON.stringify(await until(again, (frame) => frame.t === "task.snapshot"))).toContain(
      reply,
    );
    expect((await command(runStatus, personHome, ["--home", home])).text).toContain(
      "Sharing is on, with 1 device.",
    );

    // Sharing off closes the address the code was made for, and the token opens nothing.
    await command(runSharingOff, personHome, ["--home", home]);
    await expect(connect(port, { host: HOST })).rejects.toThrow("Unexpected server response: 403");
    const refused = await connect(port);
    refused.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await refused.next()).toEqual({ t: "refused", reason: "credential" });

    await serving.stop();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    // Neither the code nor the token was printed.
    expect(serving.out.text).not.toContain(code);
    expect(serving.out.text).not.toContain(token);
  });

  it("judges a task's folder an earlier engine left before it copies into it or hands a copy over, and changes no rule", async () => {
    const { personHome, home } = homes();
    const say: ScriptStep[] = [{ type: "say", pieces: ["Read."] }];
    const agent = () => new ScriptedAgent({ turns: [say, say, say] });
    const first = await serveIn(
      personHome,
      ["--home", home, "--port", String(await freePort())],
      agent(),
    );
    const me = await ownerAt(first.engine.port);
    const { taskId } = await botAndTask(me);
    const notes = await putFile(me, taskId, "notes.txt", Buffer.from("notes\n"));
    await made(me, "message.send", { taskId, text: "Read", files: [notes] });
    await turnsEnded(me, taskId, [["finished", null]]);
    const folder = join(home, "task-files", taskId);
    expect(readdirSync(folder)).toEqual([notes]);
    // Even a copy this engine just made gets checked before the agent sees it.
    expect(homeCheck.placesAsked.at(-1)).toContain(join(folder, notes, "notes.txt"));
    const rules = async () =>
      (await readHomeFacts([folder], parse(folder).root, -1, false)).split(/\r?\n/)[2];
    const before = await rules();
    await first.stop();

    // The next engine finds the folder left, and Windows says another account may read it and
    // all that is made in it.
    homeCheck.places = openToEveryone(folder);
    onTestFinished(() => {
      homeCheck.places = undefined;
      homeCheck.placesAsked.length = 0;
    });
    const second = await serveIn(
      personHome,
      ["--home", home, "--port", String(await freePort())],
      agent(),
    );
    const again = await ownerAt(second.engine.port);
    const sheet = await putFile(again, taskId, "sheet.txt", Buffer.from("sheet\n"));
    const refused = ["failed", FILES_NOT_READY] as const;
    await made(again, "message.send", { taskId, text: "Read", files: [sheet] });
    await turnsEnded(again, taskId, [["finished", null], refused]);
    await made(again, "message.send", { taskId, text: "Again", files: [notes] });
    await turnsEnded(again, taskId, [["finished", null], refused, refused]);
    // Nothing was written in it, and no rule was changed.
    expect(readdirSync(folder)).toEqual([notes]);
    expect(homeCheck.placesAsked.flat()).toContain(folder);
    expect(await rules()).toBe(before);

    // As Windows says it is, the same folder is taken. A file sent again by
    // its id is a new one, with a folder of its own.
    homeCheck.places = undefined;
    await made(again, "message.send", { taskId, text: "Now", files: [sheet] });
    await turnsEnded(again, taskId, [["finished", null], refused, refused, ["finished", null]]);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(readdirSync(folder)).toContain(notes);
    const asked = homeCheck.placesAsked.length;
    await made(again, "message.send", { taskId, text: "More", files: [notes] });
    const finished = ["finished", null] as const;
    const taken = [finished, refused, refused, finished, finished] as const;
    await turnsEnded(again, taskId, taken);
    expect(homeCheck.placesAsked.slice(asked).flat()).toContain(folder);
    const checked = homeCheck.placesAsked.length;

    // Another folder put in its place since is judged anew.
    renameSync(folder, `${folder}-before`);
    mkdirSync(folder);
    homeCheck.places = openToEveryone(folder);
    await made(again, "message.send", { taskId, text: "Last", files: [notes] });
    await turnsEnded(again, taskId, [...taken, refused]);
    expect(homeCheck.placesAsked).toHaveLength(checked + 1);
    expect(readdirSync(folder)).toEqual([]);
    await second.stop();
  }, 90_000);

  it("uses the full path it checked for a home given as a drive alone or from the current folder", async () => {
    const { root, personHome } = homes();
    // Where a home given from the current folder would be, were it used as given.
    const work = join(root, "work");
    mkdirSync(work);
    const before = process.cwd();
    process.chdir(work);
    onTestFinished(() => process.chdir(before));
    // The check gives the full path, a folder of the test's here; `Q:` is a drive this computer
    // has none of, so nothing is ever opened through the home as given.
    const home = join(root, "checked");
    let found: "missing" | "ready" = "ready";
    homeCheck.gives = (use) => {
      if (use === "serve") mkdirSync(home, { recursive: true });
      return { home, found };
    };
    onTestFinished(() => {
      homeCheck.gives = undefined;
      homeCheck.asked.length = 0;
    });
    const port = await freePort();
    const serving = await serveIn(personHome, ["--home", "Q:", "--port", String(port)]);
    expect(serving.out.text).toBe(
      [
        `The engine is running in ${home}.`,
        `It listens on 127.0.0.1:${port}.`,
        `To let a device in, give the address a tunnel serves port ${port} at, with: clawtrate-engine pair --home '${home}' --host <name>`,
        "",
      ].join("\n"),
    );
    expect(readdirSync(home)).toContain(CONTROL_FILE);
    for (const given of ["Q:", "eng", "Q:eng"]) {
      const status = await command(runStatus, personHome, ["--home", given, "--json"]);
      expect(JSON.parse(status.text)).toMatchObject({ running: true, home, port });
    }
    const paired = await command(runPair, personHome, ["--home", "eng", "--host", HOST, "--json"]);
    expect(JSON.parse(paired.text)).toMatchObject({ host: HOST });
    expect(JSON.parse(readFileSync(join(home, "serve.json"), "utf8"))).toEqual({ host: HOST });
    expect((await command(runSharingOff, personHome, ["--home", "Q:"])).text).toBe(
      "Sharing is off. Every device has to pair again.\n",
    );
    await serving.stop();
    const noEngine = `No engine is running in ${home}; start one with: clawtrate-engine serve --home '${home}'`;
    await expect(command(runStatus, personHome, ["--home", "eng"])).rejects.toThrow(noEngine);
    // A home the check finds missing is said by its full path too.
    found = "missing";
    expect(await command(runStatus, personHome, ["--home", "Q:", "--json"])).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home })}\n`,
    });
    await expect(command(runSharingOff, personHome, ["--home", "eng"])).rejects.toThrow(noEngine);
    // Each was checked as given, and nothing was made or read in the current folder.
    expect(new Set(homeCheck.asked)).toEqual(new Set(["Q:", "eng", "Q:eng"]));
    expect(readdirSync(work)).toEqual([]);
  });

  it("after an engine ended from outside, finds none even with another program on its port, and starts again", async () => {
    const { personHome, home } = homes();
    const first = await serveIn(personHome, ["--home", home, "--port", String(await freePort())]);
    const left = parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;
    await first.stop();

    // Its file, left as Task Manager's End task leaves it, now names a port another program
    // holds: it sends a challenge and an answer of its own, which nothing shows.
    const forged = sealAnswer(controlKeys(randomBytes(32)), randomBytes(32), "", '{"ok":true}');
    const squatter = createServer((socket) => {
      socket.on("error", () => {});
      socket.write(`${helloLine(randomBytes(32))}\n`);
      socket.once("data", () => socket.end(`${forged}\n`));
    });
    await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void squatter.close());
    const held = (squatter.address() as { port: number }).port;
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port: held, key: left.key }));
    const noEngine = `No engine is running in ${home}; start one with: clawtrate-engine serve --home '${home}'`;
    await expect(command(runStatus, personHome, ["--home", home])).rejects.toThrow(noEngine);
    expect(await command(runStatus, personHome, ["--home", home, "--json"])).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home })}\n`,
    });
    expect(
      await reasonOf(command(runPair, personHome, ["--home", home, "--host", HOST, "--json"])),
    ).toBe("no-engine");
    await expect(command(runSharingOff, personHome, ["--home", home])).rejects.toThrow(noEngine);
    // One that sends a challenge, reads the request and never answers: none either, once the
    // command's wait is over.
    let asked = 0;
    const silent = createServer((socket) => {
      socket.on("error", () => {});
      socket.write(`${helloLine(randomBytes(32))}\n`);
      socket.on("data", () => (asked += 1));
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void silent.close());
    const quiet = (silent.address() as { port: number }).port;
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port: quiet, key: left.key }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const json = command(runStatus, personHome, ["--home", home, "--json"]);
    await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);
    vi.advanceTimersByTime(CONTROL_WAIT_MS.status);
    expect(await json).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home })}\n`,
    });
    vi.useRealTimers();

    // The next start replaces the file and serves.
    const second = await serveIn(personHome, ["--home", home]);
    const now = parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;
    expect(now.port).not.toBe(held);
    expect(now.key.equals(left.key)).toBe(false);
    expect((await command(runStatus, personHome, ["--home", home])).text).toContain(
      `The engine ${second.engine.engineId} listens on`,
    );
    await second.stop();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    // Two starts and six commands, each with a home check in Windows PowerShell, around a wait
    // of up to 30 seconds for the silent program to be reached.
  }, 90_000);

  it("asks its engine for status once, and says what each answer means", async () => {
    const { personHome, home } = homes();
    mkdirSync(home);
    homeCheck.gives = () => ({ home, found: "ready" });
    onTestFinished(() => {
      homeCheck.gives = undefined;
      homeCheck.asked.length = 0;
    });
    // An engine on the channel that gives the answer the test sets, or, with none, ends the
    // connection once it is asked, as one that is closing does; each request it opens is kept.
    const key = randomBytes(32);
    const keys = controlKeys(key);
    let answer: object | undefined;
    const requests: (string | undefined)[] = [];
    const engine = createServer((socket) => {
      socket.on("error", () => {});
      const challenge = randomBytes(32);
      socket.write(`${helloLine(challenge)}\n`);
      let pending = "";
      socket.on("data", (chunk: Buffer) => {
        pending += String(chunk);
        const end = pending.indexOf("\n");
        if (end === -1) return;
        const line = pending.slice(0, end);
        requests.push(openRequest(keys, challenge, line)?.toString());
        if (answer === undefined) return void socket.destroy();
        socket.end(`${sealAnswer(keys, challenge, line, JSON.stringify(answer))}\n`);
      });
    });
    await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void engine.close());
    const { port } = engine.address() as { port: number };
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key }));
    // Its service is looked at only once no engine answers.
    const looked: string[] = [];
    const serviceState = async (at: string) => void looked.push(at);
    const status = async (given: object | undefined, ...argv: string[]) => {
      answer = given;
      requests.length = 0;
      looked.length = 0;
      const said = command((options) => runStatus({ ...options, serviceState }), personHome, [
        "--home",
        home,
        ...argv,
      ]);
      await said.catch(() => {});
      expect(requests).toEqual(['{"request":"status"}']);
      expect(looked).toEqual(given === undefined ? [home] : []);
      return said;
    };

    const open = { ok: true, port: 4321, engineId: "e-1", version: "9.0.0", sharing: false };
    expect(await status({ ...open, devices: 0, tunnel: null, lan: null })).toEqual({
      returned: 0,
      text: "The engine e-1 listens on 127.0.0.1:4321.\nSharing is off.\n",
    });
    const busy = await refusedBy(status({ ok: false, reason: "busy" }));
    expect([busy.reason, busy.message]).toEqual([
      "busy",
      "The engine is busy; try again in a moment.",
    ]);
    const starting = { ok: false, reason: "settling", version: "9.0.0", schema: SCHEMA_VERSION };
    expect(await status(starting)).toEqual({
      returned: 1,
      text: "The engine 9.0.0 is starting. It has changed its record for the new version and opens to apps in a few seconds.\n",
    });
    expect(await status(starting, "--json")).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home, starting: true, version: "9.0.0", schema: SCHEMA_VERSION })}\n`,
    });
    const held = {
      ok: false,
      reason: "held",
      why: "failing",
      version: "9.0.0",
      failures: 3,
      schema: BEFORE,
      reads: SCHEMA_VERSION,
      detail: "Its port is taken.",
      service: false,
    };
    expect(await status(held)).toEqual({
      returned: 1,
      text: "The engine 9.0.0 is not open to apps. It failed to start 3 times in a row, so it is staying closed and has left its record as it was before the update. The last failure: Its port is taken. To go back to the version before, run `clawtrate-engine update --back`.\n",
    });
    // One that ends as it is asked is no engine.
    const noEngine = `No engine is running in ${home}; start one with: clawtrate-engine serve --home '${home}'`;
    await expect(status(undefined)).rejects.toThrow(noEngine);
    expect(await status(undefined, "--json")).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home })}\n`,
    });
  });

  it("says when no engine answers and its service's task is turned off or not running, with what starts it", async () => {
    const { root, personHome } = homes();
    const home = join(root, "it's home");
    mkdirSync(home);
    homeCheck.gives = () => ({ home, found: "ready" });
    onTestFinished(() => {
      homeCheck.gives = undefined;
      homeCheck.asked.length = 0;
    });
    // Task Scheduler with the task `service install` writes for a home, as it gives it back. Only
    // looks are answered: status changes no task.
    const refuse = () => Promise.reject(new Error("status changes no task"));
    let looks = 0;
    let found: TaskFound | Error = { kind: "none" };
    const tasks: WindowsTasks = {
      look: async () => {
        looks += 1;
        if (found instanceof Error) throw found;
        return { me: "S-1-5-21-1-2-3-1001", name: `${TASK_PREFIX}S-1-5-21-1-2-3-1001`, found };
      },
      put: refuse,
      start: refuse,
      restart: refuse,
      remove: refuse,
      hold: refuse,
    };
    const ours = (state: number, enabled: boolean, serves = home): TaskFound => ({
      kind: "ours",
      state,
      enabled,
      result: 0,
      program: [
        win32.join(serves, LAUNCHER_FILE),
        ...launcherArgs({
          program: "C:\\node\\node.exe",
          args: ["C:\\engine\\bin.mjs", "serve", "--home", serves],
          kept: WINDOWS_KEPT,
          values: {},
        }),
      ],
      folder: personHome,
      actions: 1,
    });
    const serviceState = (at: string) =>
      serviceStateOf(
        { platform: "win32", unitFolder: join(root, "no units"), uid: -1, starter: refuse, tasks },
        at,
      );
    const status = (...argv: string[]) =>
      command((options) => runStatus({ ...options, serviceState }), personHome, [
        "--home",
        home,
        ...argv,
      ]);
    const quoted = `'${home.replace("'", "''")}'`;
    for (const [state, enabled, service, words] of [
      [1, false, "unloaded", "turned off"],
      [3, true, "stopped", "stopped"],
    ] as const) {
      found = ours(state, enabled);
      const said = await status();
      expect(said).toEqual({
        returned: 1,
        text: `No engine is running in ${home}: its service is installed but ${words}. To start it, run \`clawtrate-engine service install --home ${quoted}\`.\n`,
      });
      expect(wordsOf(/`(.*)`/.exec(said.text)![1]!)).toEqual([
        "clawtrate-engine",
        "service",
        "install",
        "--home",
        home,
      ]);
      expect(await status("--json")).toEqual({
        returned: 1,
        text: `${JSON.stringify({ running: false, home, service })}\n`,
      });
    }
    // Running with no engine answering yet, not said, no task, another's, one for another home, or
    // Task Scheduler not answering: the refusal that says how to serve, as with no service.
    const noEngine = `No engine is running in ${home}; start one with: clawtrate-engine serve --home ${quoted}`;
    for (const each of [
      ours(4, true),
      ours(0, true),
      { kind: "none" },
      { kind: "other", what: "denied" },
      ours(3, true, join(root, "another")),
      new Error("Task Scheduler did not answer as the engine expected."),
    ] satisfies (TaskFound | Error)[]) {
      found = each;
      await expect(status()).rejects.toThrow(noEngine);
      expect(await status("--json")).toEqual({
        returned: 1,
        text: `${JSON.stringify({ running: false, home })}\n`,
      });
    }
    // One look a command, and only because no engine answered.
    expect(looks).toBe(16);
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
  });

  it("refuses a home reached through a junction, and a command never makes a home", async () => {
    const { root, personHome } = homes();
    const target = join(root, "target");
    mkdirSync(target);
    const home = join(root, "through");
    symlinkSync(target, home, "junction");
    await expect(
      serveIn(personHome, ["--home", home, "--port", String(await freePort())]),
    ).rejects.toThrow(`${home} is a link; the engine reads nothing through one.`);
    expect(readdirSync(target)).toEqual([]);

    const missing = join(root, "missing");
    expect(await command(runStatus, personHome, ["--home", missing, "--json"])).toEqual({
      returned: 1,
      text: `${JSON.stringify({ running: false, home: missing })}\n`,
    });
    expect(await reasonOf(command(runPair, personHome, ["--home", missing, "--here"]))).toBe(
      "no-engine",
    );
    expect(await reasonOf(command(runSharingOff, personHome, ["--home", missing]))).toBe(
      "no-engine",
    );
    expect(existsSync(missing)).toBe(false);
  });

  it("refuses a folder it keeps or sweeps files in that is a junction, and touches nothing at its target", async () => {
    const { root, personHome, home } = homes();
    await (await serveIn(personHome, ["--home", home, "--port", String(await freePort())])).stop();
    // What a start's sweeps would remove: a folder no task has, a stored file's name and a part.
    const left = [".part.tmp", "a".repeat(64), "no-such-task"];
    for (const name of ["task-files", "files", "uploads"]) {
      const target = join(root, `target-${name}`);
      mkdirSync(join(target, "no-such-task"), { recursive: true });
      writeFileSync(join(target, "a".repeat(64)), "kept");
      writeFileSync(join(target, ".part.tmp"), "kept");
      const link = join(home, name);
      // The folder the first start made, if it made one, gives its place to the junction.
      rmSync(link, { recursive: true, force: true });
      symlinkSync(target, link, "junction");
      const started = await serveIn(personHome, [
        "--home",
        home,
        "--port",
        String(await freePort()),
      ]).then(
        () => "started",
        (error: unknown) => (error as Error).message,
      );
      expect(readdirSync(target).sort()).toEqual(left);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(started).toBe(`${link} is a link; the engine reads nothing through one.`);
      // The junction alone goes; its target stays.
      rmSync(link, { recursive: true });
    }
  });

  it("prints commands a person can paste into PowerShell, for a home whose name holds quote marks", async () => {
    const { root, personHome } = homes();
    // Each mark PowerShell ends a quoted word at, a variable, its escape character and spaces.
    const home = join(root, "it's \u2018one\u2019 \u201atwo\u201b $three `four");
    const quoted = `'${join(root, "it''s \u2018\u2018one\u2019\u2019 \u201a\u201atwo\u201b\u201b $three `four")}'`;
    const port = await freePort();
    const serving = await serveIn(personHome, ["--home", home, "--port", String(port)]);
    const fresh = serving.out.text.split("\n")[2]!;
    expect(fresh).toBe(
      `To let a device in, give the address a tunnel serves port ${port} at, with: clawtrate-engine pair --home ${quoted} --host <name>`,
    );
    // With no host, the way out names --host alone: Windows has no Tailscale for the engine.
    const noAddress = await refusedBy(command(runPair, personHome, ["--home", home]));
    expect(noAddress).toEqual(
      new Refusal(
        `This engine can only be reached from this computer. Give the address a tunnel serves port ${port} at, with: clawtrate-engine pair --home ${quoted} --host <name>`,
        "no-address",
      ),
    );
    expect(refusalOf(noAddress)).toBe("no-address");
    // Once a host is kept, pair needs none.
    await command(runPair, personHome, ["--home", home, "--host", HOST]);
    await serving.stop();
    const noEngine = await refusedBy(command(runStatus, personHome, ["--home", home]));
    expect(noEngine).toEqual(
      new Refusal(
        `No engine is running in ${home}; start one with: clawtrate-engine serve --home ${quoted}`,
        "no-engine",
      ),
    );
    const again = await serveIn(personHome, ["--home", home, "--port", String(await freePort())]);
    const kept = again.out.text.split("\n")[2]!;
    expect(kept).toBe(`To let a device in, run: clawtrate-engine pair --home ${quoted}`);

    // Read by Windows PowerShell as pasted, each gives the home back as it is.
    const pair = ["clawtrate-engine", "pair", "--home", home];
    expect(wordsOf(fresh.replace("<name>", HOST))).toEqual([...pair, "--host", HOST]);
    expect(wordsOf(noAddress.message.replace("<name>", HOST))).toEqual([...pair, "--host", HOST]);
    expect(wordsOf(kept)).toEqual(pair);
    expect(wordsOf(noEngine.message)).toEqual(["clawtrate-engine", "serve", "--home", home]);
  });

  it("refuses Tailscale and the local network plainly, as Windows does not have them yet", async () => {
    const { personHome, home } = homes();
    const port = await freePort();
    await serveIn(personHome, ["--home", home, "--port", String(port)]);
    // A record of an entry on Tailscale, as an engine elsewhere keeps one: never read here.
    const added = {
      httpsPort: 443,
      target: "http://127.0.0.1:47000",
      confirmed: true,
      writtenAt: 0,
    };
    writeFileSync(join(home, TUNNEL_RECORD), `${JSON.stringify({ added: [added] })}\n`);
    const cases: [typeof runPair, string[]][] = [
      [runTunnelOn, []],
      [runTunnelOn, ["--json"]],
      [runTunnelOff, []],
      [runPair, ["--tailscale"]],
      [runPair, ["--tailscale", "--json"]],
    ];
    for (const [run, argv] of cases) {
      const refused = command(run, personHome, ["--home", home, ...argv]);
      await expect(refused).rejects.toThrow(
        new Refusal("The engine does not use Tailscale on this system.", "tunnel"),
      );
      expect(await reasonOf(refused)).toBe("tunnel");
    }
    // None of them reached the engine, so its tunnel has not been looked at.
    const status = await command(runStatus, personHome, ["--home", home, "--json"]);
    expect(JSON.parse(status.text).tunnel).toEqual({
      available: false,
      on: false,
      command: `tailscale serve --bg --https=443 http://127.0.0.1:${port}`,
    });
    const lanOn = command(runLanOn, personHome, ["--home", home]);
    await expect(lanOn).rejects.toThrow(new Refusal(LAN_NOT_ON_WINDOWS, "lan"));
    expect(await reasonOf(lanOn)).toBe("lan");
  });

  it("migrates a record with a bot's task in it, says it is starting over its channel while closed, keeps the copy from before, then opens", async () => {
    const { root, personHome, home } = homes();
    const reply = "Kept across the migration.";
    const codex = new ScriptedAgent({ turns: [[{ type: "say", pieces: [reply] }]] });
    const first = await serveIn(
      personHome,
      ["--home", home, "--port", String(await freePort())],
      codex,
    );
    const me = await ownerAt(first.engine.port);
    const { botId, taskId } = await botAndTask(me);
    await made(me, "message.send", { taskId, text: "Hello" });
    await turnsEnded(me, taskId, [["finished", null]]);
    me.socket.close();
    await me.closed;
    await first.stop();
    asBefore(home);

    // The next start migrates it, on a clock of the test's, and stays closed until it is moved on.
    // Its channel answers once Windows PowerShell has put the control file in place, which can be
    // before the start goes on to wait on the clock: the clock moves on only once it waits, for a
    // time no connection's deadline on the channel shares.
    const flushes = diskSteps();
    const closedMs = CLOSED_MS + 1_000;
    const clock = manualClock();
    const after = clock.after;
    let waits!: () => void;
    const waiting = new Promise<void>((resolve) => (waits = resolve));
    clock.after = (ms, fn) => {
      if (ms === closedMs) waits();
      return after(ms, fn);
    };
    const port = await freePort();
    const stop = new AbortController();
    const starting = startEngine({
      home,
      ownerSecret: RUN_SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: { ENGINE_TEST: "yes" },
      setUp: setUp(personHome),
      tunnel,
      lan,
      control: { platform: "win32" },
      port,
      clock,
      closedMs,
      stop: stop.signal,
    });
    onTestFinished(async () => {
      stop.abort();
      await (await starting.catch(() => undefined))?.close();
    });
    const said = `The engine ${ENGINE_VERSION} is starting. It has changed its record for the new version and opens to apps in a few seconds.\n`;
    await vi.waitFor(
      async () =>
        expect(await command(runStatus, personHome, ["--home", home])).toEqual({
          returned: 1,
          text: said,
        }),
      { timeout: 30_000, interval: 50 },
    );
    const json = await command(runStatus, personHome, ["--home", home, "--json"]);
    expect(json.returned).toBe(1);
    expect(JSON.parse(json.text)).toEqual({
      running: false,
      home,
      starting: true,
      version: ENGINE_VERSION,
      schema: SCHEMA_VERSION,
    });
    // Over the channel its control file names, never a socket, and nothing but its status.
    expect(readdirSync(home)).toContain(CONTROL_FILE);
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
    for (const request of [{ request: "code", host: null }, { request: "sharing-off" }] as const) {
      expect(await askWindowsControl(home, request)).toEqual({ ok: false, reason: "starting" });
    }
    // The start it is on was written whole: flushed for real before it took its place.
    expect(flushedEach(flushes, ATTEMPT_FILE)).toBe(1);
    // The copy made first holds the record as it was: the bot, its task's reply, the old schema.
    const kept = join(root, "copy.sqlite");
    copyFileSync(join(home, latestCopy(home)!.name), kept);
    expect(rowsOf(kept, "SELECT value FROM meta WHERE key = 'schema_version'")).toEqual([
      { value: String(BEFORE) },
    ]);
    expect(rowsOf(kept, "SELECT id FROM bots")).toEqual([{ id: botId }]);
    expect(rowsOf(kept, `SELECT text FROM messages WHERE task_id = '${taskId}'`)).toContainEqual({
      text: reply,
    });
    expect(rowsOf(kept, "SELECT name FROM pragma_table_info('messages')")).not.toContainEqual({
      name: "quotes_json",
    });

    await waiting;
    clock.advance(closedMs);
    const engine = await starting;
    expect(await command(runStatus, personHome, ["--home", home])).toEqual({
      returned: 0,
      text: `The engine ${engine.engineId} listens on 127.0.0.1:${port}.\nSharing is off.\n`,
    });
    expect(existsSync(join(home, ATTEMPT_FILE))).toBe(false);
    const again = await ownerAt(port);
    again.send({ t: "follow", stream: "task", taskId });
    expect(JSON.stringify(await until(again, (frame) => frame.t === "task.snapshot"))).toContain(
      reply,
    );
    again.socket.close();
    await again.closed;
    await engine.close();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    const record = join(home, "record.sqlite");
    const db = new DatabaseSync(record);
    try {
      expect(openedFor(db)).toBe(SCHEMA_VERSION);
    } finally {
      db.close();
    }
    expect(rowsOf(record, "SELECT value FROM meta WHERE key = 'schema_version'")).toEqual([
      { value: String(SCHEMA_VERSION) },
    ]);
  }, 90_000);

  it("holds a record closed after three starts that migrate it fail, says why over its channel, and serve and status say so", async () => {
    const { personHome, home } = homes();
    await (await serveIn(personHome, ["--home", home, "--port", String(await freePort())])).stop();
    asBefore(home);
    const record = join(home, "record.sqlite");
    const schema = () => rowsOf(record, "SELECT value FROM meta WHERE key = 'schema_version'");
    // Its port held by another program: each start migrates, fails there, and puts the record back.
    const port = await freePort();
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => holder.close(() => resolve())));
    const flushes = diskSteps();
    for (let failure = 1; failure <= MAX_FAILED_STARTS; failure += 1) {
      await expect(serveIn(personHome, ["--home", home, "--port", String(port)])).rejects.toThrow(
        PortTakenError,
      );
      expect(schema()).toEqual([{ value: String(BEFORE) }]);
    }
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);

    const held = await serveIn(personHome, ["--home", home, "--port", String(port)]);
    expect(held.engine.held).toEqual({ why: "failing" });
    expect(held.out.text).toBe(
      `The engine in ${home} is not open to apps. To see why, run \`clawtrate-engine status --home '${home}'\`.\n`,
    );
    // Over the channel its control file names, never a socket, and nothing but its status.
    expect(readdirSync(home)).toContain(CONTROL_FILE);
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
    const detail = `Port ${port} is in use by another program; the engine keeps its port for its devices.`;
    expect(await askWindowsControl(home, { request: "status" })).toEqual({
      ok: false,
      reason: "held",
      why: "failing",
      version: ENGINE_VERSION,
      failures: MAX_FAILED_STARTS,
      schema: BEFORE,
      reads: SCHEMA_VERSION,
      detail,
      service: false,
    });
    expect(await askWindowsControl(home, { request: "code", host: null })).toEqual({
      ok: false,
      reason: "starting",
    });
    expect(await command(runStatus, personHome, ["--home", home])).toEqual({
      returned: 1,
      text: `The engine ${ENGINE_VERSION} is not open to apps. It failed to start 3 times in a row, so it is staying closed and has left its record as it was before the update. The last failure: ${detail} To go back to the version before, run \`clawtrate-engine update --back\`.\n`,
    });
    const json = await command(runStatus, personHome, ["--home", home, "--json"]);
    expect(json.returned).toBe(1);
    expect(JSON.parse(json.text)).toEqual({
      running: false,
      home,
      held: {
        why: "failing",
        version: ENGINE_VERSION,
        failures: MAX_FAILED_STARTS,
        schema: BEFORE,
        reads: SCHEMA_VERSION,
        detail,
        service: false,
      },
    });
    // Each start wrote where it was whole, flushed for real before it took its place: as it
    // migrated and as it failed, three times, then as the fourth held the record.
    expect(flushedEach(flushes, ATTEMPT_FILE)).toBe(MAX_FAILED_STARTS * 2 + 1);

    await held.stop();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    expect(schema()).toEqual([{ value: String(BEFORE) }]);
  }, 90_000);
});
