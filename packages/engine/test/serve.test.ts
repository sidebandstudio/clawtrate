import { spawn } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect as connectSocket, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ProgramLaunch } from "@clawtrate/agents";
import type { AgentSetUp } from "../src/agents/setup.ts";
import {
  answerControl,
  askControl,
  checkControlPath,
  CONTROL_WAIT_MS,
  CONTROL_DRAIN_MS,
  controlFailure,
  finishConnection,
  CONTROL_DEADLINE_MS,
  CONTROL_SOCKET,
  MAX_CONTROL_CONNECTIONS,
  MAX_CONTROL_REQUEST_BYTES,
} from "../src/control.ts";
import {
  defaultServeHome,
  personCommandUnavailable,
  pairLink,
  runPair,
  runServe,
  runLanOff,
  runLanOn,
  runSharingOff,
  runStatus,
  runTunnelOff,
  runTunnelOn,
  SERVE_FILE,
} from "../src/serve.ts";
import { launcherFile } from "../src/control-client.ts";
import { LAN_FOLDER, LAN_KEY_FILE, PIN_PATTERN, pinOf } from "../src/lan/key.ts";
import { KEY_GONE } from "../src/key-words.ts";
import { LAN_NO_ADDRESS, lanPortTaken } from "../src/lan/lan.ts";
import type { LanSetUp } from "../src/lan/lan.ts";
import { exitCodeOf, PORT_TAKEN_EXIT } from "../src/bin.ts";
import { PortTakenError, startEngine } from "../src/start.ts";
import {
  TUNNEL_COMMAND_MS,
  TUNNEL_REQUEST_MS,
  type TunnelRun,
  type TunnelStarter,
} from "../src/tunnel/tunnel.ts";
import type { ServerOwner } from "../src/server.ts";
import { FILE_NOT_REMOVED_LINE } from "../src/tools/files.ts";
import {
  connect,
  freePort,
  heldAfter,
  listenOn,
  manualClock,
  SECRET,
  type Frame,
  type Peer,
} from "./socket.ts";
import { EARLY_GOOGLE_FILE } from "../src/connections/mac.ts";
import type { GoogleOptions } from "../src/connections/accounts.ts";
import { EARLY_BUILD, googleFrom } from "./google-module.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { SERVICE_ENV } from "../src/service.ts";
import { ATTEMPT_FILE } from "../src/record-switch.ts";
import { Refusal, refusalJson, refusalOf } from "../src/refusal.ts";
import { ENGINE_VERSION } from "../src/version.ts";
import { DatabaseSync } from "node:sqlite";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { BEFORE_LAST_MIGRATION } from "./helpers.ts";

/** The run's owner's secret, looked for afterwards in the home and the output. */
const RUN_SECRET = "serve-run-secret-7c41-2b9e-4d80-a6f3-1e5d";
const HOST = "box.tailnet.example";
/** How long a check waits for the engine's own work, longer than a busy computer needs. */
const WORK = { timeout: 10_000 };
/** A code's id, as the engine makes one: a random UUID. */
const CODE_ID = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);

/**
 * A stand-in for the tunnel's program: it runs nothing and answers the four forms the engine uses.
 * `hold` makes `serve status` wait until it settles; `calls` is every command given.
 */
function tunnelStand(options: { hold?: Promise<void>; found?: boolean } = {}) {
  const tcp: Record<string, unknown> = {};
  const web: Record<string, unknown> = {};
  const calls: string[][] = [];
  const printed = (stdout: string, code = 0): TunnelRun => ({ found: true, code, stdout });
  const starter: TunnelStarter = {
    platform: "darwin",
    async run(args) {
      calls.push([...args]);
      if (options.found === false) return { found: false };
      const key = args.join(" ");
      if (key === "version") return printed("1.80.3\n");
      if (key === "status --json") {
        const self = { DNSName: `${HOST}.`, CapMap: { https: null } };
        return printed(JSON.stringify({ BackendState: "Running", Self: self }));
      }
      if (key === "serve status --json") {
        await options.hold;
        return printed(JSON.stringify({ TCP: tcp, Web: web }));
      }
      const port = args.find((arg) => arg.startsWith("--https="))?.slice(8) ?? "";
      if (args[1] === "--bg") {
        tcp[port] = { HTTPS: true };
        web[`${HOST}:${port}`] = { Handlers: { "/": { Proxy: args.at(-1) } } };
        return printed("");
      }
      if (args.at(-1) === "off") {
        delete tcp[port];
        delete web[`${HOST}:${port}`];
        return printed("");
      }
      return printed("", 1);
    },
  };
  /** An entry made by hand that serves `target` at `port`. */
  const byHand = (port: number, target: string) => {
    tcp[String(port)] = { HTTPS: true };
    web[`${HOST}:${port}`] = { Handlers: { "/": { Proxy: target } } };
  };
  return { starter, calls, byHand, tcp, web };
}

/** A gate a test opens by hand. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** The scripted agent as `codex`, with a look that is never reached here. */
function agents(): Map<string, AgentAdapter> {
  const scripted = new ScriptedAgent({ turns: [] });
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => scripted.capabilities(),
    openSession: (input) => scripted.openSession(input),
    look: () => Promise.resolve({ found: false }),
  };
  return new Map([["codex", adapter]]);
}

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

/** A person's home and an engine's home inside a folder this test owns. */
function homes() {
  // macOS's default TMPDIR under /var/folders/ is ~49 bytes; adding the Vitest run folder,
  // test prefix and `.clawtrate-engine/control.sock` exceeds the 104-byte AF_UNIX path limit.
  const parent = process.platform === "darwin" && tmpdir().length > 20 ? "/tmp" : undefined;
  const root = tempDir("serve-", parent);
  const personHome = join(root, "person");
  mkdirSync(personHome);
  return { personHome, home: join(root, "home") };
}

/** A stand-in for what starts a program: it records the launch and starts nothing. */
function setUpStand(personHome: string) {
  const launches: ProgramLaunch[] = [];
  const setUp: AgentSetUp = {
    home: personHome,
    platform: "linux",
    start: (launch) => {
      launches.push(launch);
      throw new Error("nothing is started in a test");
    },
    fetch: () => Promise.reject(new Error("nothing is fetched in a test")),
    canRun: () => false,
  };
  return { launches, setUp };
}

async function serveIn(
  personHome: string,
  argv: string[],
  tunnel?: TunnelStarter,
  lan?: LanSetUp,
  env: Record<string, string> = {},
  workHome?: string,
  google?: (home: string) => GoogleOptions | undefined,
  programRoot?: string,
) {
  const out = output();
  const stop = new AbortController();
  const { setUp, launches } = setUpStand(personHome);
  const serving = await runServe({
    argv,
    agents: agents(),
    env: { ENGINE_TEST: "yes", ...env },
    personHome,
    platform: process.platform,
    setUp,
    stdout: out.stream,
    stop: stop.signal,
    homeWaitMs: 0,
    makeSecret: () => RUN_SECRET,
    ...(tunnel === undefined ? {} : { tunnel }),
    ...(lan === undefined ? {} : { lan }),
    ...(workHome === undefined ? {} : { workHome }),
    ...(google && { google }),
    ...(programRoot === undefined ? {} : { programRoot }),
  });
  onTestFinished(async () => {
    stop.abort();
    await serving.closed;
  });
  const stopped = async () => {
    stop.abort();
    await serving.closed;
  };
  return { ...serving, out, stop: stopped, launches };
}

/** The pin of the engine's key in a home. */
const keyOf = (home: string) =>
  pinOf(createPrivateKey(readFileSync(join(home, LAN_FOLDER, LAN_KEY_FILE))));

// Only fixtures that can use any port get a second choice. Another listener
// can claim the first after freePort closes it. Explicit and remembered ports
// go straight to serveIn, including the tests of the engine's refusal.
async function onFreePort<T>(start: (port: number) => Promise<T>, choose = freePort) {
  const port = await choose();
  try {
    return await start(port);
  } catch (error) {
    if (!(error instanceof PortTakenError) || error.port !== port) throw error;
    return start(await choose());
  }
}

async function serveHere(
  personHome: string,
  home?: string,
  {
    tunnel,
    lan,
    env,
    workHome,
    google,
    choose,
  }: {
    tunnel?: TunnelStarter;
    lan?: LanSetUp;
    env?: Record<string, string>;
    workHome?: string;
    google?: (home: string) => GoogleOptions | undefined;
    choose?: () => Promise<number>;
  } = {},
) {
  const args = home === undefined ? [] : ["--home", home];
  return onFreePort(
    (port) =>
      serveIn(personHome, [...args, "--port", String(port)], tunnel, lan, env, workHome, google),
    choose,
  );
}

/** Writes `text` to the socket at `path` and resolves with all it is sent before it closes. */
function raw(path: string, text?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connectSocket(path, () => {
      if (text !== undefined) socket.write(text);
    });
    let got = "";
    socket.on("data", (data) => (got += String(data)));
    socket.on("close", () => resolve(got));
    // A connection closed as it comes may fail its write; what it was sent is the answer.
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") reject(error);
    });
  });
}

/** Every file under `folder`, read whole. */
function filesUnder(folder: string): Buffer[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name)));
}

async function pairIn(personHome: string, argv: string[]) {
  const out = output();
  await runPair({ argv, personHome, platform: process.platform, stdout: out.stream });
  return out.text;
}

const portTaken = (port: number) =>
  `Port ${port} is in use by another program; the engine keeps its port for its devices.`;

const codeOf = (text: string): string => /^Code: (\S+)$/m.exec(text)?.[1] ?? "";

describe("serve", () => {
  it("has a default home of its own under the person's home", () => {
    expect(defaultServeHome("/made-up/person")).toBe("/made-up/person/.clawtrate-engine");
  });

  it("listens, says where, keeps its port, and stops on its signal", async () => {
    const { personHome, home, port } = await heldAfter(async () => {
      const { personHome, home } = homes();
      const port = await freePort();
      const first = await serveIn(personHome, ["--home", home, "--port", String(port)]);
      expect(first.engine.port).toBe(port);
      expect(first.out.text).toBe(
        [
          `The engine is running in ${home}.`,
          `It listens on 127.0.0.1:${port}.`,
          `To let a device in, run: clawtrate-engine pair --home ${home}`,
          "",
        ].join("\n"),
      );
      expect(statSync(home).mode & 0o777).toBe(0o700);
      await first.stop();
      expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);

      // The next run takes the port the engine kept in its record, with no device paired: the
      // settings file holds no port.
      expect(existsSync(join(home, SERVE_FILE))).toBe(false);
      const second = await serveIn(personHome, ["--home", home]);
      expect(second.engine.port).toBe(port);
      await second.stop();
      return { personHome, home, port };
    });

    // The kept port taken by another program: the same line, and the exit code for it.
    const taken = serveIn(personHome, ["--home", home]);
    await expect(taken).rejects.toBeInstanceOf(PortTakenError);
    await expect(taken).rejects.toThrow(portTaken(port));
    expect(exitCodeOf(await taken.catch((error: unknown) => error))).toBe(PORT_TAKEN_EXIT);
  });

  it("#4249: serve offers a build's early Google client only once its own home asks, read at its start", async () => {
    const { personHome, home } = homes();
    const google = (at: string) => googleFrom(EARLY_BUILD, at).google;
    for (const given of [home, undefined]) {
      const own = given ?? defaultServeHome(personHome);
      const groups = async (asked: boolean) => {
        const serving = await serveHere(personHome, given, { google });
        // Asked for while it runs: nothing changes until its next start.
        if (!asked) writeFileSync(join(own, EARLY_GOOGLE_FILE), "");
        const peer = await connect(serving.engine.port);
        peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: RUN_SECRET });
        const welcome = await peer.next();
        await serving.stop();
        return welcome.google;
      };
      expect(await groups(false)).toEqual({ groups: [], disconnect: true });
      expect(await groups(true)).toEqual({ groups: ["calendar"], disconnect: true });
    }
  });

  it("uses its default home when none is given", async () => {
    const { personHome } = homes();
    const serving = await serveHere(personHome);
    expect(serving.out.text).toContain(`running in ${defaultServeHome(personHome)}.`);
    expect(serving.out.text).toContain("run: clawtrate-engine pair\n");
    expect(existsSync(join(defaultServeHome(personHome), CONTROL_SOCKET))).toBe(true);
  });

  it("F-713 #2535: the person's own engine moves this computer's bots, and one given a home doesn't", async () => {
    const { personHome, home } = homes();
    const workHome = join(personHome, ".clawtrate-work");
    const shellOf = async (port: number) => {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: RUN_SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      peer.send({ t: "follow", stream: "shell" });
      return peer.next();
    };
    const own = await serveHere(personHome, undefined, { workHome });
    expect(await shellOf(own.engine.port)).toMatchObject({ t: "shell", work: { joined: false } });
    await own.stop();
    const given = await serveHere(personHome, home, { workHome });
    expect(await shellOf(given.engine.port)).not.toHaveProperty("work");
  });

  for (const underService of [true, false]) {
    it(`tells the shell it goes on when Clawtrate is closed only under its own service${underService ? "" : ": not without its variable"}`, async () => {
      const { personHome, home } = homes();
      const { engine } = await serveHere(personHome, home, {
        env: underService ? { [SERVICE_ENV]: "1" } : {},
      });
      const peer = await connect(engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: RUN_SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      peer.send({ t: "follow", stream: "shell" });
      expect(await peer.next()).toMatchObject({ t: "shell", runsOnItsOwn: underService });
    });
  }

  it("#3803: a fixture starts on a new port when a listener takes its first choice", async () => {
    const { personHome, home } = homes();
    const blocker = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void blocker.close());
    const { port } = blocker.address() as { port: number };
    const choose = vi.fn(freePort).mockResolvedValueOnce(port);
    const { engine } = await serveHere(personHome, home, { choose });
    expect(engine.port).not.toBe(port);
    expect(choose).toHaveBeenCalledTimes(2);
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      ok: true,
    });
  });

  it("fails plainly on a port in use and never picks another", async () => {
    const { personHome, home } = homes();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void blocker.close());
    const { port } = blocker.address() as { port: number };
    const given = serveIn(personHome, ["--home", home, "--port", String(port)]);
    await expect(given).rejects.toBeInstanceOf(PortTakenError);
    await expect(given).rejects.toThrow(portTaken(port));
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
  });

  it("counts a port as taken when another program listens on every address", async () => {
    const { personHome, home } = homes();
    for (const address of ["::", "0.0.0.0"]) {
      const other = createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => other.listen(0, address, resolve));
      const { port } = other.address() as { port: number };
      const given = serveIn(personHome, ["--home", home, "--port", String(port)]);
      await expect(given).rejects.toBeInstanceOf(PortTakenError);
      await expect(given).rejects.toThrow(portTaken(port));
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it("refuses a second engine in the same home with the engine's own line", async () => {
    const { personHome, home } = homes();
    await serveHere(personHome, home);
    const choose = vi.fn(freePort);
    await expect(serveHere(personHome, home, { choose })).rejects.toThrow(
      `Another engine is running in ${home}.`,
    );
    expect(choose).toHaveBeenCalledTimes(1);
    // On the same port too.
    await expect(serveIn(personHome, ["--home", home])).rejects.toThrow(
      `Another engine is running in ${home}.`,
    );
    // The first one's socket still answers.
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      ok: true,
    });
  });

  it("writes and prints nothing of its secret", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const text = await pairIn(personHome, ["--home", home, "--host", HOST]);
    await serving.stop();
    for (const file of filesUnder(home)) expect(file.includes(RUN_SECRET)).toBe(false);
    expect(serving.out.text + text).not.toContain(RUN_SECRET);
  });

  it("lets a paired device install an agent, and starts no sign-in for it", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const code = codeOf(await pairIn(personHome, ["--home", home, "--host", HOST]));
    const peer = await connect(serving.engine.port, { host: HOST });
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    // With set-up given, an install is answered for this computer (not offered off macOS)...
    peer.send({ t: "call", id: "i-1", kind: "agent.install", payload: { agent: "codex" } });
    expect(await peer.next()).toMatchObject({
      id: "i-1",
      ok: true,
      value: { result: "failed", reason: "not-supported" },
    });
    // ...and a sign-in stays the owner's.
    peer.send({ t: "call", id: "s-1", kind: "agent.sign-in", payload: { agent: "codex" } });
    expect(await peer.next()).toMatchObject({ id: "s-1", ok: false, reason: "not allowed" });
    expect(serving.launches).toEqual([]);
  });
});

describe("serve's output", () => {
  /** The engine's package: a process started in it imports `@clawtrate/agents` as the engine does. */
  const ENGINE_PACKAGE = fileURLToPath(new URL("..", import.meta.url));

  /**
   * `serve` in a process of its own, as `clawtrate-engine serve` runs it, writing to the process's
   * own standard output, with the scripted agent as `codex` and the tests' owner's secret. It stops
   * once its standard input ends. What it says on each output is kept, and `alive` waits for a
   * step, failing with how the process ended if it ends first.
   */
  async function serveProcess(personHome: string, home: string, port: number) {
    const source = [
      'import { ScriptedAgent } from "@clawtrate/agents";',
      "const { runServe } = await import(process.env.CLAWTRATE_SERVE_SOURCE);",
      'const { PortTakenError, PORT_TAKEN_EXIT } = await import(new URL("./start.ts", process.env.CLAWTRATE_SERVE_SOURCE));',
      "const { CLAWTRATE_HOME: home, CLAWTRATE_PORT: port, CLAWTRATE_PERSON: personHome } = process.env;",
      "const stop = new AbortController();",
      'process.stdin.on("end", () => stop.abort()).resume();',
      "const { closed } = await runServe({",
      '  argv: ["--home", home, "--port", port],',
      '  agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),',
      '  env: { ENGINE_TEST: "yes" },',
      "  personHome,",
      "  platform: process.platform,",
      '  setUp: { start: () => { throw new Error("Nothing is set up here."); }, home: personHome },',
      "  stdout: process.stdout,",
      "  stop: stop.signal,",
      "  makeSecret: () => process.env.CLAWTRATE_SECRET,",
      "}).catch((error) => {",
      "  if (error instanceof PortTakenError && error.port === Number(port)) process.exit(PORT_TAKEN_EXIT);",
      "  throw error;",
      "});",
      "await closed;",
      "process.exit(0);",
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      cwd: ENGINE_PACKAGE,
      env: {
        ...process.env,
        CLAWTRATE_SERVE_SOURCE: pathToFileURL(join(ENGINE_PACKAGE, "src", "serve.ts")).href,
        CLAWTRATE_HOME: home,
        CLAWTRATE_PORT: String(port),
        CLAWTRATE_PERSON: personHome,
        CLAWTRATE_SECRET: SECRET,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const said = { out: "", err: "" };
    const listening = new Promise<void>((resolve) => {
      child.stdout.on("data", (data: Buffer) => {
        said.out += String(data);
        if (said.out.includes(`clawtrate-engine pair --home ${home}\n`)) resolve();
      });
    });
    child.stderr.on("data", (data: Buffer) => (said.err += String(data)));
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal })),
    );
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await ended;
    });
    const alive = <T>(step: Promise<T>): Promise<T> =>
      Promise.race([
        step,
        ended.then(({ code, signal }) => {
          if (code === PORT_TAKEN_EXIT) throw new PortTakenError(port);
          throw new Error(`serve ended (${code ?? signal}): ${said.err}`);
        }),
      ]);
    await alive(listening);
    return { child, said, ended, alive, port };
  }

  let ids = 0;
  /** Sends `frame` with an id of its own; the result or answer for it. */
  async function answered(peer: Peer, frame: Frame): Promise<Frame> {
    const id = `o-${++ids}`;
    peer.send({ ...frame, id });
    for (;;) {
      const got = await peer.next();
      if ((got.t === "result" || got.t === "answer") && got.id === id) return got;
    }
  }

  const made = (result: Frame): string => (result.made as string[])[0] as string;

  /** A file put in one piece into the task: the end's answer. */
  async function putFile(peer: Peer, taskId: string, name: string, bytes: Buffer) {
    const begun = await answered(peer, {
      t: "call",
      kind: "file.put.begin",
      payload: { taskId, name, size: bytes.length },
    });
    const { uploadId } = begun.value as { uploadId: string };
    const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
    expect(
      await answered(peer, { t: "call", kind: "file.put.piece", payload: piece }),
    ).toMatchObject({ ok: true });
    return answered(peer, { t: "call", kind: "file.put.end", payload: { uploadId } });
  }

  const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

  it("#4559: the output check starts its own process on another port if the first was taken", async () => {
    const { personHome, home } = homes();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void blocker.close());
    const { port } = blocker.address() as { port: number };
    const choose = vi.fn(freePort).mockResolvedValueOnce(port);
    const serving = await onFreePort((next) => serveProcess(personHome, home, next), choose);
    expect(serving.port).not.toBe(port);
    expect(choose).toHaveBeenCalledTimes(2);
    serving.child.stdin.end();
    expect(await serving.ended).toEqual({ code: 0, signal: null });
  });

  it("goes on once the reader of its output has closed, having said a file it can't remove once a sweep", async () => {
    const { personHome, home } = homes();
    // A folder named as a stored file no task holds: no system removes it as a file, so each sweep
    // of the engine's own process is refused, with no stand-in.
    const folder = join(home, "files", "f".repeat(64));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "inside.txt"), "made-up\n");
    const serving = await onFreePort((port) => serveProcess(personHome, home, port));
    const { said, alive, port } = serving;
    // Its start's sweep says the line once, with nothing of the folder, before the lines it always
    // says.
    const started = [
      FILE_NOT_REMOVED_LINE,
      `The engine is running in ${home}.`,
      `It listens on 127.0.0.1:${port}.`,
      `To let a device in, run: clawtrate-engine pair --home ${home}`,
      "",
    ].join("\n");
    expect(said.out).toBe(started);
    // Then the reader closes, and each line written there after fails in the system's own pipe.
    const closed = new Promise((resolve) => serving.child.stdout.once("close", resolve));
    serving.child.stdout.destroy();
    await closed;

    const peer = await alive(connect(port));
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await alive(peer.next())).toMatchObject({ t: "welcome" });
    const command = (kind: string, payload: Frame) =>
      alive(answered(peer, { t: "command", kind, payload }));
    const botId = made(await command("bot.create", { name: "Ada", job: "Helps.", agent: "codex" }));
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const frame = await alive(peer.next());
      const bots = frame.t === "shell" ? (frame.bots as Frame[]) : [];
      if (bots.some((bot) => bot.id === botId && bot.status === "ready")) break;
    }
    peer.send({ t: "unfollow", stream: "shell" });
    const taskId = made(await command("task.create", { botId, title: "Plan" }));
    const [one, two, three] = ["one", "two", "three"].map((word) =>
      Buffer.from(`made-up notes ${word}\n`),
    ) as [Buffer, Buffer, Buffer];
    // Each upload's end sweeps, and so does the delete.
    expect(await alive(putFile(peer, taskId, "one.txt", one))).toMatchObject({ ok: true });
    expect(await alive(putFile(peer, taskId, "two.txt", two))).toMatchObject({ ok: true });
    expect(await command("task.delete", { taskId })).toMatchObject({ ok: true });
    const other = made(await command("task.create", { botId, title: "Next" }));
    expect(await alive(putFile(peer, other, "three.txt", three))).toMatchObject({ ok: true });
    // The deleted task's files went, the folder stays whole and the last upload's file is kept.
    expect(readdirSync(join(home, "files")).sort()).toEqual([sha256(three), "f".repeat(64)].sort());
    expect(readdirSync(folder)).toEqual(["inside.txt"]);
    // It stops when asked, as it always did, with nothing said on standard error.
    serving.child.stdin.end();
    expect(await serving.ended).toEqual({ code: 0, signal: null });
    expect(said.err).toBe("");
  }, 60_000);
});

describe("serve as root", () => {
  it("is refused before anything is written", async () => {
    const { personHome, home } = homes();
    const { setUp } = setUpStand(personHome);
    const out = output();
    await expect(
      runServe({
        argv: ["--home", home],
        agents: agents(),
        env: {},
        personHome,
        platform: process.platform,
        setUp,
        stdout: out.stream,
        stop: new AbortController().signal,
        euid: 0,
      }),
    ).rejects.toThrow(new Refusal("Clawtrate doesn't run bots as root.", "root"));
    expect(existsSync(home)).toBe(false);
    expect(readdirSync(personHome)).toEqual([]);
    expect(out.text).toBe("");
  });
});

describe("the control socket", () => {
  it("makes a code, says the status and turns sharing off, as the owner", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const { port, engineId } = serving.engine;
    expect(await askControl(home, { request: "status" }, process.platform)).toEqual({
      ok: true,
      port,
      engineId,
      version: ENGINE_VERSION,
      sharing: false,
      devices: 0,
      tunnel: null,
      lan: null,
      // This start's own id, its start finished: what `update` waits for.
      start: expect.stringMatching(/^[0-9a-f-]{36}$/),
      running: true,
      // What `update` waits on, for a while, before it restarts the engine.
      turnsRunning: false,
    });
    const made = await askControl(home, { request: "code", host: HOST }, process.platform);
    expect(made).toMatchObject({
      ok: true,
      host: HOST,
      code: expect.stringMatching(/^[A-Z2-7]{20}$/),
      codeId: CODE_ID,
    });
    const peer = await connect(port, { host: HOST });
    peer.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: (made as unknown as { code: string }).code, name: "Phone" },
    });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      sharing: true,
      devices: 1,
    });

    expect(await askControl(home, { request: "sharing-off" }, process.platform)).toEqual({
      ok: true,
    });
    expect(await peer.next()).toMatchObject({ t: "refused", reason: "revoked" });
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      sharing: false,
      devices: 0,
    });
  });

  it("refuses what it does not know and what carries more", async () => {
    const { personHome, home } = homes();
    await serveHere(personHome, home);
    const path = join(home, CONTROL_SOCKET);
    const refused = (reason: string) => `${JSON.stringify({ ok: false, reason })}\n`;
    expect(await raw(path, '{"request":"secret"}\n')).toBe(refused("unknown request"));
    expect(await raw(path, '{"request":"status","all":true}\n')).toBe(refused("unknown request"));
    expect(await raw(path, "not json\n")).toBe(refused("malformed"));
    expect(await raw(path, `${"x".repeat(MAX_CONTROL_REQUEST_BYTES + 1)}`)).toBe(
      refused("too large"),
    );
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      sharing: false,
    });
  });

  it(
    "cuts a silent connection at its deadline and takes only a few at once",
    async () => {
      const { personHome, home } = homes();
      await serveHere(personHome, home);
      const path = join(home, CONTROL_SOCKET);
      const silent = Array.from({ length: MAX_CONTROL_CONNECTIONS }, () => raw(path));
      // Past the limit, one is told the engine is busy.
      await new Promise((resolve) => setTimeout(resolve, 200));
      const began = Date.now();
      expect(await raw(path, '{"request":"status"}\n')).toBe(
        `${JSON.stringify({ ok: false, reason: "busy" })}\n`,
      );
      expect(Date.now() - began).toBeLessThan(CONTROL_DEADLINE_MS / 2);
      expect(await Promise.all(silent)).toEqual(silent.map(() => ""));
      expect(Date.now() - began).toBeGreaterThan(CONTROL_DEADLINE_MS / 2);
      expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
        ok: true,
      });
    },
    CONTROL_DEADLINE_MS * 4,
  );

  it("cuts a connection once it has its answer, and says when it is busy", async () => {
    const { personHome, home } = homes();
    await serveHere(personHome, home);
    const path = join(home, CONTROL_SOCKET);
    // Clients that read their answer and never close their side: each place is given back.
    for (let round = 0; round < 2; round++) {
      const answers = await Promise.all(
        Array.from(
          { length: MAX_CONTROL_CONNECTIONS },
          () =>
            new Promise<string>((resolve, reject) => {
              const socket = connectSocket({ path, allowHalfOpen: true }, () =>
                socket.write('{"request":"status"}\n'),
              );
              onTestFinished(() => void socket.destroy());
              let got = "";
              socket.on("data", (data) => (got += String(data)));
              socket.once("end", () => resolve(got));
              socket.once("error", reject);
            }),
        ),
      );
      for (const answer of answers) expect(answer).toContain('"ok":true');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      ok: true,
    });

    // At the limit, one more is told the engine is busy, and the command says so plainly.
    const silent = Array.from({ length: MAX_CONTROL_CONNECTIONS }, () => {
      const socket = connectSocket(path);
      onTestFinished(() => void socket.destroy());
      return new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    });
    await Promise.all(silent);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const out = output();
    await expect(
      runStatus({
        argv: ["--home", home],
        personHome,
        platform: process.platform,
        stdout: out.stream,
      }),
    ).rejects.toThrow(/^The engine is busy; try again in a moment\.$/);
  });

  it("is this user's alone, and gone once the engine closes", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const path = join(home, CONTROL_SOCKET);
    expect(lstatSync(path).isSocket()).toBe(true);
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
    await serving.stop();
    expect(existsSync(path)).toBe(false);
  });

  it("replaces a socket a dead engine left, and refuses a link or a file", async () => {
    const { personHome, home } = homes();
    mkdirSync(home, { mode: 0o700 });
    const path = join(home, CONTROL_SOCKET);
    // A socket file no one listens on any more.
    const left: Server = createServer();
    await new Promise<void>((resolve) => left.listen(join(home, "left.sock"), resolve));
    renameSync(join(home, "left.sock"), path);
    await new Promise((resolve) => left.close(resolve));
    expect(lstatSync(path).isSocket()).toBe(true);
    const serving = await serveHere(personHome, home);
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      ok: true,
    });
    await serving.stop();

    const elsewhere = join(tempDir("serve-elsewhere-"), "target");
    writeFileSync(elsewhere, "");
    symlinkSync(elsewhere, path);
    await expect(serveHere(personHome, home)).rejects.toThrow(
      `${path} is not a socket; it is left as it is.`,
    );
    expect(lstatSync(path).isSymbolicLink()).toBe(true);

    renameSync(path, join(home, "link"));
    writeFileSync(path, "kept");
    await expect(serveHere(personHome, home)).rejects.toThrow("is not a socket");
    expect(readFileSync(path, "utf8")).toBe("kept");
  });

  it("answers in full a client that reads only once the engine is done with it", async () => {
    const { home } = homes();
    const clock = manualClock();
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      clock,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    const socket = connectSocket(join(home, CONTROL_SOCKET));
    onTestFinished(() => void socket.destroy());
    socket.pause();
    socket.write('{"request":"status"}\n');
    await new Promise((resolve) => setTimeout(resolve, 100));
    clock.advance(CONTROL_DRAIN_MS);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const got = new Promise<string>((resolve, reject) => {
      let text = "";
      socket.on("data", (data) => (text += String(data)));
      socket.once("end", () => resolve(text));
      socket.once("error", reject);
    });
    socket.resume();
    expect(JSON.parse(await got)).toMatchObject({ ok: true, engineId: engine.engineId });
  });

  it("says busy to a client whose request it never reads", async () => {
    const { personHome, home } = homes();
    await serveHere(personHome, home);
    const path = join(home, CONTROL_SOCKET);
    const silent = Array.from({ length: MAX_CONTROL_CONNECTIONS }, () => {
      const socket = connectSocket(path);
      onTestFinished(() => void socket.destroy());
      return new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    });
    await Promise.all(silent);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Far more than the engine reads before it answers: much of it is certainly unread.
    const got = await new Promise<string>((resolve, reject) => {
      const socket = connectSocket(path, () => socket.write(Buffer.alloc(256 * 1024, 0x61)));
      onTestFinished(() => void socket.destroy());
      let text = "";
      socket.on("data", (data) => (text += String(data)));
      socket.once("end", () => resolve(text));
      socket.once("error", reject);
    });
    expect(got).toBe(`${JSON.stringify({ ok: false, reason: "busy" })}\n`);
  });

  it("writes the answer, then ends, then drains, and only then destroys", () => {
    const steps: string[] = [];
    const listeners: { data?: (chunk: Buffer) => void; close?: () => void } = {};
    let flushed = () => {};
    const socket = {
      end: (text: string, done: () => void) => (steps.push(`end ${text.trim()}`), (flushed = done)),
      on: (_event: "data", listener: (chunk: Buffer) => void) => (listeners.data = listener),
      once: (_event: "close", listener: () => void) => (listeners.close = listener),
      removeAllListeners: () => steps.push("stop reading the request"),
      resume: () => steps.push("read and drop"),
      destroy: () => steps.push("destroy"),
    };
    const clock = manualClock();
    finishConnection(socket, { ok: false, reason: "busy" }, clock, () => steps.push("release"));
    listeners.data?.(Buffer.from("more"));
    expect(steps).toEqual([
      "stop reading the request",
      "read and drop",
      'end {"ok":false,"reason":"busy"}',
    ]);
    clock.advance(CONTROL_DRAIN_MS);
    expect(steps).not.toContain("destroy");
    flushed();
    expect(steps.at(-1)).toBe("release");
    clock.advance(CONTROL_DRAIN_MS - 1);
    expect(steps).not.toContain("destroy");
    clock.advance(1);
    expect(steps.at(-1)).toBe("destroy");

    // A client that closes first ends the drain: nothing is destroyed after.
    const second: string[] = [];
    let close = () => {};
    finishConnection(
      {
        ...socket,
        end: (_text: string, done: () => void) => done(),
        once: (_event: "close", listener: () => void) => (close = listener),
        destroy: () => second.push("destroy"),
      },
      { ok: true },
      clock,
      () => {},
    );
    close();
    clock.advance(CONTROL_DRAIN_MS);
    expect(second).toEqual([]);
  });

  it("reads a reset before any answer as busy, and keeps any other failure", () => {
    const failure = (code: string) => Object.assign(new Error(`${code} from the system`), { code });
    expect(controlFailure(failure("ECONNRESET"), false)).toEqual({ ok: false, reason: "busy" });
    expect(controlFailure(failure("EPIPE"), false)).toEqual({ ok: false, reason: "busy" });
    expect(controlFailure(failure("ECONNRESET"), true)).toMatchObject({ code: "ECONNRESET" });
    expect(controlFailure(failure("ENOENT"), false)).toMatchObject({ name: "NoEngineError" });
    expect(controlFailure(failure("EACCES"), false)).toMatchObject({ code: "EACCES" });
  });

  it("waits for a code the tunnel's look holds up, keeping every rule while it waits", async () => {
    const { home } = homes();
    const clock = manualClock();
    const look = gate();
    const stand = tunnelStand({ hold: look.opened });
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      clock,
      tunnel: stand.starter,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    stand.byHand(443, `http://127.0.0.1:${engine.port}`);
    const path = join(home, CONTROL_SOCKET);

    // Asked with no host, the code waits on the look for the tunnel's host; past the request's
    // deadline it is still answered.
    const waiting = askControl(home, { request: "code" }, process.platform);
    await vi.waitFor(
      () => expect(stand.calls.map((call) => call.join(" "))).toContain("serve status --json"),
      WORK,
    );
    clock.advance(CONTROL_DEADLINE_MS);

    // The other places, taken by clients that close while their answers are made: each place is
    // held until its work has ended, and nothing reaches them.
    const closing = Array.from({ length: MAX_CONTROL_CONNECTIONS - 1 }, () => {
      const socket = connectSocket(path, () => socket.write('{"request":"code"}\n'));
      let got = "";
      socket.on("data", (data) => (got += String(data)));
      return { socket, got: () => got };
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const { socket } of closing) socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await askControl(home, { request: "status" }, process.platform)).toEqual({
      ok: false,
      reason: "busy",
    });

    look.open();
    expect(await waiting).toMatchObject({ ok: true, host: HOST, code: expect.any(String) });
    for (const { got } of closing) expect(got()).toBe("");
    await vi.waitFor(
      async () =>
        expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
          ok: true,
        }),
      WORK,
    );
  });

  it("holds a place until its work ends, so requests whose clients left do not pile up", async () => {
    const { home } = homes();
    const look = gate();
    const stand = tunnelStand({ hold: look.opened });
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      tunnel: stand.starter,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    const path = join(home, CONTROL_SOCKET);
    // One after another, each sends its request and leaves.
    for (let each = 0; each < 30; each++) {
      const socket = connectSocket(path, () => socket.write('{"request":"tunnel-on"}\n'));
      socket.on("error", () => {});
      await new Promise((resolve) => setTimeout(resolve, 10));
      socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    look.open();
    await vi.waitFor(
      async () =>
        expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
          ok: true,
        }),
      WORK,
    );
    // A turn on is a look, then for the first an add and a look after it: four turns at most.
    const looks = stand.calls.filter((call) => call.join(" ") === "version");
    expect(looks.length).toBeLessThanOrEqual(MAX_CONTROL_CONNECTIONS + 1);
    const adds = stand.calls.filter((call) => call[1] === "--bg");
    expect(adds).toHaveLength(1);
  });

  it("answers a client that ends its writing side after its line, a waiting request too", async () => {
    const { home } = homes();
    const look = gate();
    const stand = tunnelStand({ hold: look.opened });
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      tunnel: stand.starter,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    stand.byHand(443, `http://127.0.0.1:${engine.port}`);
    const path = join(home, CONTROL_SOCKET);
    /** As a pipe into a socket tool sends: the text, then the end of what it writes. */
    const piped = (text: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = connectSocket({ path, allowHalfOpen: true }, () => socket.end(text));
        onTestFinished(() => void socket.destroy());
        let got = "";
        socket.on("data", (data) => (got += String(data)));
        socket.once("end", () => resolve(got));
        socket.once("error", reject);
      });
    const code = piped('{"request":"code"}\n');
    await vi.waitFor(
      () => expect(stand.calls.map((call) => call.join(" "))).toContain("serve status --json"),
      WORK,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    look.open();
    expect(JSON.parse(await code)).toMatchObject({
      ok: true,
      host: HOST,
      code: expect.any(String),
    });
    // With no line's end, the end of what it writes ends the line.
    expect(JSON.parse(await piped('{"request":"status"}'))).toMatchObject({ ok: true });
  });

  it("closes while a code waits on the tunnel, answering nothing more", async () => {
    const { home } = homes();
    const look = gate();
    const stand = tunnelStand({ hold: look.opened });
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      tunnel: stand.starter,
      control: { platform: process.platform },
    });
    const waiting = askControl(home, { request: "code" }, process.platform).then(
      (answer) => answer,
      (error: Error) => error.message,
    );
    await vi.waitFor(() => expect(stand.calls.length).toBeGreaterThan(2), WORK);
    await engine.close();
    look.open();
    expect(await waiting).toBe("The engine's answer could not be read.");
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
  });

  it("cuts a silent connection by the engine's own clock", async () => {
    const { home } = homes();
    const clock = manualClock();
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      clock,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    const silent = raw(join(home, CONTROL_SOCKET));
    await new Promise((resolve) => setTimeout(resolve, 50));
    clock.advance(CONTROL_DEADLINE_MS);
    const cut = await Promise.race([
      silent.then(() => "cut"),
      new Promise((resolve) => setTimeout(() => resolve("still open"), 1000)),
    ]);
    expect(cut).toBe("cut");
  });

  it("measures the socket's path by the system it is given", async () => {
    // 104 bytes with its closing zero on macOS, 108 on Linux.
    const path = `/${"p".repeat(104)}`;
    expect(() => checkControlPath(path, "darwin")).toThrow("use a shorter --home");
    expect(() => checkControlPath(path, "linux")).not.toThrow();
    const { personHome } = homes();
    const home = join(tempDir("s-"), "h".repeat(100)).slice(0, 104 - CONTROL_SOCKET.length - 1);
    const status = (platform: NodeJS.Platform) =>
      runStatus({ argv: ["--home", home], personHome, platform, stdout: output().stream });
    await expect(status("darwin")).rejects.toThrow("use a shorter --home");
    await expect(status("linux")).rejects.toThrow("No engine is running in");
  });

  it("is not opened by an engine started the app's way", async () => {
    const { home } = homes();
    const engine = await startEngine({ home, ownerSecret: SECRET, agents: agents(), env: {} });
    onTestFinished(() => engine.close());
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
  });
});

describe("the tunnel through the control socket", () => {
  it("turns the engine's own tunnel on and off, and status shows it", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const { port } = serving.engine;
    const ask = (request: string) =>
      askControl(home, { request } as never, process.platform) as Promise<Record<string, unknown>>;
    expect(await ask("tunnel-on")).toEqual({ ok: true, result: "on", host: HOST });
    expect(stand.calls).toContainEqual([
      "serve",
      "--bg",
      "--https=443",
      `http://127.0.0.1:${port}`,
    ]);
    expect((await ask("status")).tunnel).toEqual({
      available: true,
      on: true,
      host: HOST,
      ours: true,
      command: `tailscale serve --bg --https=443 http://127.0.0.1:${port}`,
    });
    expect(await ask("tunnel-off")).toEqual({ ok: true, result: "off", removed: true });
    expect((await ask("status")).tunnel).toMatchObject({ available: true, on: false });
  });

  it("is refused by an engine given no tunnel, whose status has none", async () => {
    const { personHome, home } = homes();
    await serveHere(personHome, home);
    const ask = (request: string) =>
      askControl(home, { request } as never, process.platform) as Promise<Record<string, unknown>>;
    expect(await ask("tunnel-on")).toEqual({
      ok: false,
      reason: "This engine does not set up a tunnel.",
    });
    expect(await ask("tunnel-off")).toMatchObject({ ok: false });
    expect((await ask("status")).tunnel).toBeNull();
  });
});

describe("the local network through the control socket", () => {
  /** On 127.0.0.1 alone, with a Bonjour that publishes nothing. */
  const lanStand = () => {
    const published: unknown[] = [];
    const lan: LanSetUp = {
      bonjour: {
        async publish(service) {
          published.push(service);
          return { hostname: () => service.name, end: async () => {} };
        },
        close: async () => {},
      },
      addresses: () => ["127.0.0.1"],
      bindHost: "127.0.0.1",
      firstPort: 0,
    };
    return { lan, published };
  };
  const command = async (
    run: typeof runLanOn,
    personHome: string,
    home: string,
    ...more: string[]
  ): Promise<string> => {
    const out = output();
    await run({
      argv: ["--home", home, ...more],
      personHome,
      platform: process.platform,
      stdout: out.stream,
    });
    return out.text;
  };

  it("lan on listens, pair gives a link with the pin, and lan off and sharing off turn it off", async () => {
    const { personHome, home } = homes();
    // It closes its listener and opens it again on the same port: one no other test's server is given.
    const lan = { ...lanStand().lan, firstPort: await freePort() };
    await serveHere(personHome, home, { lan });
    const ask = (request: string) =>
      askControl(home, { request } as never, process.platform) as Promise<Record<string, unknown>>;
    expect((await ask("status")).lan).toEqual({ on: false, listening: false, addresses: [] });
    const said = await command(runLanOn, personHome, home);
    const shown = (await ask("status")).lan as { port: number };
    expect(shown).toEqual({
      on: true,
      listening: true,
      port: expect.any(Number),
      addresses: ["127.0.0.1"],
    });
    const host = `127.0.0.1:${shown.port}`;
    expect(said).toBe(
      `The engine listens on the local network at ${host}.\nTo let a device in, run: clawtrate-engine pair --home ${home}\n`,
    );
    // With no tunnel and no host kept, a code is for the local network.
    const made = JSON.parse(await pairIn(personHome, ["--home", home, "--json"])) as {
      code: string;
      host: string;
      pin: string;
    };
    expect(made).toEqual({
      code: expect.any(String),
      codeId: CODE_ID,
      host,
      expiresAt: expect.any(String),
      pin: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      key: made.pin,
    });
    const text = await pairIn(personHome, ["--home", home]);
    expect(text).toContain(`Address: ${host}\n`);
    expect(text).toMatch(
      new RegExp(
        `Link: clawtrate://pair\\?host=127\\.0\\.0\\.1%3A${shown.port}&code=[A-Z2-7]{20}&pin=${made.pin}&key=${made.pin}\n`,
      ),
    );

    expect(await command(runLanOff, personHome, home)).toBe(
      "The engine no longer listens on the local network.\n",
    );
    expect((await ask("status")).lan).toMatchObject({ on: false, listening: false });
    expect(await ask("lan-on")).toMatchObject({ ok: true, port: shown.port, pin: made.pin });
    expect(await ask("sharing-off")).toEqual({ ok: true });
    expect((await ask("status")).lan).toMatchObject({ on: false, listening: false });
    // Off, a code for it is refused, and never made for no host.
    await expect(pairIn(personHome, ["--home", home, "--lan"])).rejects.toThrow(LAN_NO_ADDRESS);
    await expect(pairIn(personHome, ["--home", home])).rejects.toThrow(
      "This engine can only be reached from this computer.",
    );
    // --port listens on another and keeps it.
    const other = await freePort();
    expect(await command(runLanOn, personHome, home, "--port", String(other))).toContain(
      `127.0.0.1:${other}.`,
    );
    expect((await ask("status")).lan).toMatchObject({ listening: true, port: other });
  });

  it("gives a code with no host the tunnel's host first; --lan asks for the local network", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const { lan } = lanStand();
    await serveHere(personHome, home, { tunnel: stand.starter, lan });
    await command(runLanOn, personHome, home);
    await pairIn(personHome, ["--home", home, "--tailscale"]);
    const json = async (...argv: string[]) =>
      JSON.parse(await pairIn(personHome, ["--home", home, ...argv, "--json"])) as {
        host: string;
        pin?: string;
        key: string;
      };
    // Both on: the tunnel, which reaches the engine from anywhere. Its code names the engine's key
    // apart from the pin, which only a connection to the engine itself shows.
    const tunnelled = await json();
    expect(tunnelled).toEqual({
      code: expect.any(String),
      codeId: CODE_ID,
      host: HOST,
      expiresAt: expect.any(String),
      key: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(await pairIn(personHome, ["--home", home])).toMatch(
      new RegExp(`Link: clawtrate://pair\\?host=\\S+&code=[A-Z2-7]{20}&key=${tunnelled.key}\n`),
    );
    const onLan = await json("--lan");
    expect(onLan.key).toBe(tunnelled.key);
    expect(onLan.host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(onLan.pin).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const also of [["--host", HOST], ["--tailscale"], ["--here"], ["--new-key"]])
      await expect(pairIn(personHome, ["--home", home, "--lan", ...also])).rejects.toThrow(
        "--lan can't be given with --host, --tailscale, --here or --new-key.",
      );
    // The tunnel off: the local network.
    await runTunnelOff({
      argv: ["--home", home],
      personHome,
      platform: process.platform,
      stdout: output().stream,
    });
    expect(await json()).toMatchObject({ host: onLan.host, pin: onLan.pin });
    // A host given, or kept, still comes first.
    expect((await json("--host", "other.example:8443")).host).toBe("other.example:8443");
    expect(await json()).toEqual({
      code: expect.any(String),
      codeId: CODE_ID,
      host: "other.example:8443",
      expiresAt: expect.any(String),
      key: onLan.key,
    });
  });

  it("#5146: pair names the port another program holds, and works once it is closed", async () => {
    const { personHome, home } = homes();
    const firstPort = await freePort();
    const lan = { ...lanStand().lan, firstPort };
    const first = await serveHere(personHome, home, { lan });
    await command(runLanOn, personHome, home);
    await first.stop();
    const holder = (await listenOn(firstPort))!;
    onTestFinished(() => void holder.close());
    await serveHere(personHome, home, { lan });
    const taken = `Another program on this computer is using port ${firstPort}. Close it, then run this again.`;
    for (const [way, reason] of [
      [[], "no-address"],
      [["--json"], "no-address"],
      [["--lan"], "lan"],
    ] as const) {
      const refused = await pairIn(personHome, ["--home", home, ...way]).catch(
        (error: unknown) => error,
      );
      expect((refused as Refusal).message).toBe(taken);
      // The word `--json` prints is the one from before.
      expect(refusalOf(refused)).toBe(reason);
    }
    // A host of the person's own needs no port of the engine's.
    expect(await pairIn(personHome, ["--home", home, "--here"])).toContain("Code: ");
    // At once, not only when the engine next looks at the port by itself.
    await new Promise((resolve) => holder.close(resolve));
    expect(await pairIn(personHome, ["--home", home])).toContain(
      `Address: 127.0.0.1:${firstPort}\n`,
    );
  });

  it("#5146: with --new-key, pair says the key was made, and to run the command without it", async () => {
    const { personHome } = homes();
    // The line is one to copy: a folder with a space in its name is one word of it.
    const home = join(personHome, "my bots");
    const program = "~/.local/bin/clawtrate-engine";
    const firstPort = await freePort();
    const lan = { ...lanStand().lan, firstPort };
    const first = await serveHere(personHome, home, { lan });
    await command(runLanOn, personHome, home);
    await first.stop();
    const before = keyOf(home);
    rmSync(join(home, LAN_FOLDER, LAN_KEY_FILE));
    const holder = (await listenOn(firstPort))!;
    onTestFinished(() => void holder.close());
    await serveHere(personHome, home, { lan });
    const said = () => {
      const { stream: stdout } = output();
      const argv = ["--home", home, "--new-key"];
      return runPair({ argv, personHome, program, platform: process.platform, stdout }).catch(
        (error: Error) => error.message,
      );
    };
    const taken = `Another program on this computer is using port ${firstPort}. Close it, then run this: ~/.local/bin/clawtrate-engine pair --home '${home}'`;
    expect(await said()).toBe(`The new key was made. ${taken}`);
    const made = keyOf(home);
    expect(made).not.toBe(before);
    // Given a second time it makes no other key, and doesn't say that it did.
    expect(await said()).toBe(taken);
    expect(keyOf(home)).toBe(made);
    await new Promise((resolve) => holder.close(resolve));
    expect(await pairIn(personHome, ["--home", home])).toContain(`&key=${made}\n`);
  });

  it("#5146: with --new-key, lan on says the key was made, and to run the command without it", async () => {
    const { personHome, home } = homes();
    const [firstPort, other] = [await freePort(), await freePort()];
    const lan = { ...lanStand().lan, firstPort };
    const first = await serveHere(personHome, home, { lan });
    await first.stop();
    const before = keyOf(home);
    rmSync(join(home, LAN_FOLDER, LAN_KEY_FILE));
    const holders = [(await listenOn(firstPort))!, (await listenOn(other))!];
    onTestFinished(() => holders.forEach((holder) => void holder.close()));
    // The local network was never on, so no status says that the key is gone.
    await serveHere(personHome, home, { lan });
    const said = (...flags: string[]) =>
      command(runLanOn, personHome, home, ...flags).catch((error: Error) => error.message);
    const taken = (port: number) =>
      `Another program on this computer is using port ${port}. Close it, then run this: clawtrate-engine lan on --home ${home}`;
    expect(await said("--new-key")).toBe(`The new key was made. ${taken(firstPort)}`);
    const made = keyOf(home);
    expect(made).not.toBe(before);
    // Given a second time it makes no other key, and doesn't say that it did.
    expect(await said("--new-key", "--port", String(other))).toBe(
      `${taken(other)} --port ${other}`,
    );
    expect(keyOf(home)).toBe(made);
    // Without it, the words are the engine's own.
    expect(await said()).toBe(lanPortTaken(firstPort));
    await Promise.all(holders.map((holder) => new Promise((done) => holder.close(done))));
    expect(await said()).toContain(`at 127.0.0.1:${firstPort}.\n`);
  });

  it("#4124: with the launcher in its place, each line that names a command gives its whole path", async () => {
    const { personHome, home } = homes();
    const program = "~/.local/bin/clawtrate-engine";
    const root = join(personHome, "program");
    mkdirSync(join(root, "1.0.0", "bin"), { recursive: true });
    writeFileSync(join(root, "1.0.0", "bin", "clawtrate-engine"), "");
    symlinkSync("1.0.0", join(root, "current"));
    mkdirSync(join(personHome, ".local", "bin"), { recursive: true });
    symlinkSync(join(root, "current", "bin", "clawtrate-engine"), launcherFile(personHome));
    const run = async (way: typeof runLanOn, ...more: string[]) => {
      const out = output();
      const argv = ["--home", home, ...more];
      const told = await way({
        argv,
        personHome,
        program,
        platform: "darwin",
        stdout: out.stream,
      }).catch((error: Error) => error.message);
      return typeof told === "string" ? told : out.text;
    };
    expect(await run(runLanOn)).toBe(
      `No engine is running in ${home}; start one with: ${program} serve --home ${home}`,
    );
    const key = join(home, LAN_FOLDER, LAN_KEY_FILE);
    const serve = () =>
      onFreePort((port) =>
        serveIn(
          personHome,
          ["--home", home, "--port", String(port)],
          undefined,
          lanStand().lan,
          {},
          undefined,
          undefined,
          root,
        ),
      );
    const first = await serve();
    expect(first.out.text).toContain(`run: ${program} pair --home ${home}\n`);
    expect(await run(runPair)).toContain(`with: ${program} pair --home ${home} --host <name>;`);
    expect(await run(runPair)).toMatch(
      new RegExp(`with: ${program} pair --home \\S+ --tailscale$`),
    );
    expect(await run(runPair, "--mine")).toContain(`: sudo ${program} pair --mine`);
    expect(await run(runLanOn)).toContain(`run: ${program} pair --home ${home}\n`);
    await first.stop();
    rmSync(key);
    await serve();
    for (const [way, typed, ...more] of [
      [runPair, "pair", "--lan"],
      [runPair, "pair", "--host", HOST],
      [runLanOn, "lan on"],
    ] as const)
      expect(await run(way, ...more)).toContain(
        `with \`${program} ${typed} --home ${home} --new-key\`.`,
      );
  });

  it("#4551: with the engine's key gone, lan on says how to make a new one, and only then makes it", async () => {
    const { personHome, home } = homes();
    const key = join(home, LAN_FOLDER, LAN_KEY_FILE);
    const first = await serveHere(personHome, home, { lan: lanStand().lan });
    await first.engine.close();
    rmSync(key);
    await serveHere(personHome, home, { lan: lanStand().lan });
    const refused = await command(runLanOn, personHome, home).catch((error: unknown) => error);
    expect((refused as Refusal).message).toBe(
      `The engine's key is gone. Make a new one with \`clawtrate-engine lan on --home ${home} --new-key\`. Devices that check the old one must then pair again.`,
    );
    expect(refusalOf(refused)).toBe("key-gone");
    expect(existsSync(key)).toBe(false);
    // Nor is a code with a link to this computer itself: none could be checked.
    await expect(pairIn(personHome, ["--home", home, "--here"])).rejects.toMatchObject({
      reason: "key-gone",
    });
    expect(await command(runLanOn, personHome, home, "--new-key")).toContain(
      "listens on the local network",
    );
    expect(existsSync(key)).toBe(true);
  });

  it("lan on says why it is refused, and the engine serves on", async () => {
    const { personHome, home } = homes();
    const { lan } = lanStand();
    mkdirSync(join(home, LAN_FOLDER), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, LAN_FOLDER, LAN_KEY_FILE), "not a key", { mode: 0o600 });
    await serveHere(personHome, home, { lan });
    const refused = await command(runLanOn, personHome, home).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(Refusal);
    const words = (command: string) =>
      `The engine's key can't be read. Restart this computer first. If that doesn't help, make a new one with \`clawtrate-engine ${command} --home ${home} --new-key\`; every device must then pair again.`;
    expect((refused as Refusal).message).toBe(words("lan on"));
    expect(refusalOf(refused)).toBe("key-unreadable");
    // No device could check the engine it reached, so there is no code for one either.
    const none = await pairIn(personHome, ["--home", home, "--host", HOST]).catch(
      (error: unknown) => error,
    );
    expect((none as Refusal).message).toBe(words("pair"));
    expect(refusalOf(none)).toBe("key-unreadable");
    expect(readFileSync(join(home, LAN_FOLDER, LAN_KEY_FILE), "utf8")).toBe("not a key");
    expect((await askControl(home, { request: "status" }, process.platform)).ok).toBe(true);
    // The person asks for a new one: the old file stays beside it.
    expect(await command(runLanOn, personHome, home, "--new-key")).toContain(
      "listens on the local network",
    );
    expect(readFileSync(join(home, LAN_FOLDER, "key-unreadable-1.pem"), "utf8")).toBe("not a key");
  });

  it("#4551: a key the engine can't move out of the way is said with the command that moves it", async () => {
    const { personHome, home } = homes();
    mkdirSync(home, { recursive: true });
    const byHand = "sudo mv /a/lan/key.pem /a/lan/key-unreadable-1.pem";
    // A stand-in engine: only another user's file can't be moved, and a check has no other user.
    const asked: string[] = [];
    const server = createServer((socket) =>
      socket.on("data", (data) => {
        asked.push((JSON.parse(String(data)) as { request: string }).request);
        const said = asked.at(-1) === "key-renew" ? { byHand } : { port: 4790 };
        socket.end(`${JSON.stringify({ ok: true, ...said })}\n`);
      }),
    );
    await new Promise<void>((resolve) => server.listen(join(home, CONTROL_SOCKET), resolve));
    onTestFinished(() => void server.close());
    for (const run of [
      () => pairIn(personHome, ["--home", home, "--host", HOST, "--new-key"]),
      () => command(runLanOn, personHome, home, "--new-key"),
    ]) {
      const stuck = await run().catch((error: unknown) => error);
      expect((stuck as Refusal).message).toBe(
        `The engine can't move the old key. Move it by hand, then try again: ${byHand}`,
      );
      expect(refusalOf(stuck)).toBe("key-unreadable");
    }
    // Nothing is asked for after it.
    expect(asked).toEqual(["status", "key-renew", "key-renew"]);
  });

  it("#7445: only the installation named in an SSH request can renew its key", async () => {
    const { personHome, home } = homes();
    const first = await serveHere(personHome, home);
    const key = join(home, LAN_FOLDER, LAN_KEY_FILE);
    await first.engine.close();
    rmSync(key);
    const { engine } = await serveHere(personHome, home);
    const renew = (id: string) => pairIn(personHome, ["--home", home, "--renew-for", id]);
    await expect(renew("0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f")).rejects.toThrow();
    expect(existsSync(key)).toBe(false);
    expect(await renew(engine.engineId)).toBe("");
    expect(existsSync(key)).toBe(true);
    const pin = keyOf(home);
    expect(await renew(engine.engineId)).toBe("");
    expect(keyOf(home)).toBe(pin);
  });

  it("#4551: with the engine's key gone, pair makes no code, says how to make a new key, and only then makes both", async () => {
    const { personHome, home } = homes();
    const key = join(home, LAN_FOLDER, LAN_KEY_FILE);
    const first = await serveHere(personHome, home);
    const before = keyOf(home);
    await first.engine.close();
    rmSync(key);
    await serveHere(personHome, home);
    for (const way of [["--host", HOST], ["--lan"]]) {
      const none = await pairIn(personHome, ["--home", home, ...way]).catch(
        (error: unknown) => error,
      );
      expect(refusalOf(none)).toBe("key-gone");
      expect((none as Refusal).message).toBe(
        `The engine's key is gone. Make a new one with \`clawtrate-engine pair --home ${home} --new-key\`. Devices that check the old one must then pair again.`,
      );
    }
    // An app that connects over SSH asks this at every connection: it goes on without the key.
    const here = JSON.parse(await pairIn(personHome, ["--home", home, "--here", "--json"]));
    expect(here).toMatchObject({ code: expect.any(String), port: expect.any(Number) });
    expect(here).not.toHaveProperty("key");
    expect(existsSync(key)).toBe(false);
    const made = JSON.parse(
      await pairIn(personHome, ["--home", home, "--host", HOST, "--new-key", "--json"]),
    ) as { key: string };
    expect(made.key).toBe(keyOf(home));
    expect(made.key).not.toBe(before);
    // The host given above was kept.
    expect(await pairIn(personHome, ["--home", home])).toContain(`&key=${made.key}\n`);
  });
});

describe("tunnel on", () => {
  const tunnelOn = async (personHome: string, home: string, json = false) => {
    const out = output();
    await runTunnelOn({
      argv: ["--home", home, ...(json ? ["--json"] : [])],
      personHome,
      platform: process.platform,
      stdout: out.stream,
    });
    return out.text;
  };
  const reasonOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "none",
      (error: unknown) => refusalOf(error),
    );

  it("turns the engine's entry on and says its host, making no code", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const started = serving.out.text;
    expect(await tunnelOn(personHome, home)).toBe(`Tailscale serves this engine at ${HOST}.\n`);
    expect(serving.out.text.slice(started.length)).toBe(
      "Tailscale now serves this engine, on HTTPS port 443.\n",
    );
    // Already on: the same answer, and nothing added again.
    expect(JSON.parse(await tunnelOn(personHome, home, true))).toEqual({
      on: true,
      host: HOST,
      port: 443,
    });
    expect(serving.out.text.slice(started.length).split("\n")).toHaveLength(2);
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      sharing: false,
    });
  });

  it("gives the port with the host when the entry is on another port", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    stand.byHand(8443, `http://127.0.0.1:${serving.engine.port}`);
    expect(JSON.parse(await tunnelOn(personHome, home, true))).toEqual({
      on: true,
      host: HOST,
      port: 8443,
    });
    expect(await tunnelOn(personHome, home)).toBe(
      `Tailscale serves this engine at ${HOST}:8443.\n`,
    );
  });

  it("refuses as pair --tailscale does, with a fixed word", async () => {
    const { personHome, home } = homes();
    expect(await reasonOf(tunnelOn(personHome, home, true))).toBe("no-engine");
    const serving = await serveHere(personHome, home, {
      tunnel: tunnelStand({ found: false }).starter,
    });
    await expect(tunnelOn(personHome, home)).rejects.toThrow(
      new Refusal(
        `Tailscale is not on this computer. To serve the engine by hand: tailscale serve --bg --https=443 http://127.0.0.1:${serving.engine.port}`,
        "tunnel",
      ),
    );
    // An engine given no tunnel.
    const other = homes();
    await serveHere(other.personHome, other.home);
    await expect(tunnelOn(other.personHome, other.home, true)).rejects.toThrow(
      new Refusal("This engine does not set up a tunnel.", "tunnel"),
    );
  });
});

describe("how long a request waits", () => {
  /** An owner whose tunnel's host comes when `host` settles; `made` counts the codes made. */
  function ownerStand(host: Promise<string | undefined>) {
    const made: unknown[] = [];
    const owner: ServerOwner = {
      call: async (_kind, payload) => {
        made.push(payload);
        return { value: { code: "CODE", expiresAt: 0, host: (payload as { host: string }).host } };
      },
      sharing: () => ({ on: false, devices: 0 }),
      tunnel: () => undefined,
      tunnelHost: () => host,
      lan: () => undefined,
      codeWaits: () => false,
      codeInstead: async () => undefined,
      noKey: () => undefined,
      markFromTerminal: () => {},
    };
    return { engine: { port: 1, engineId: "engine", owner }, made };
  }

  it("makes no code once the host has taken too long, or once its caller has gone", async () => {
    const clock = manualClock();
    const never = ownerStand(new Promise(() => {}));
    const slow = answerControl(
      never.engine,
      '{"request":"code"}',
      new AbortController().signal,
      clock,
    );
    clock.advance(TUNNEL_REQUEST_MS);
    expect(await slow).toEqual({ ok: false, reason: "slow" });
    expect(never.made).toEqual([]);

    const host = gate();
    const late = ownerStand(host.opened.then(() => HOST));
    const caller = new AbortController();
    const left = answerControl(late.engine, '{"request":"code"}', caller.signal, clock);
    caller.abort();
    host.open();
    expect(await left).toEqual({ ok: false, reason: "gone" });
    expect(late.made).toEqual([]);
  });

  it("passes on the choice of the local network as made, so a code is never for no host", async () => {
    const stand = ownerStand(Promise.resolve(undefined));
    // The local network listened when it was looked at, and is gone when the code is made.
    stand.engine.owner.lan = () => ({
      on: true,
      listening: true,
      port: 4791,
      addresses: ["127.0.0.1"],
    });
    stand.engine.owner.call = async (_kind, payload) => {
      stand.made.push(payload);
      return { refused: LAN_NO_ADDRESS };
    };
    const clock = manualClock();
    const answer = await answerControl(
      stand.engine,
      JSON.stringify({ request: "code" }),
      new AbortController().signal,
      clock,
    );
    expect(stand.made).toEqual([{ lan: true }]);
    expect(answer).toEqual({ ok: false, reason: LAN_NO_ADDRESS });
    // With neither, nothing is asked for.
    stand.engine.owner.lan = () => ({ on: false, listening: false, addresses: [] });
    expect(
      await answerControl(stand.engine, '{"request":"code"}', new AbortController().signal, clock),
    ).toEqual({ ok: false, reason: "no-address" });
    // An address would not help an engine that has no key to show.
    stand.engine.owner.noKey = () => KEY_GONE;
    expect(
      await answerControl(stand.engine, '{"request":"code"}', new AbortController().signal, clock),
    ).toEqual({ ok: false, reason: KEY_GONE });
    expect(stand.made).toHaveLength(1);
    expect(
      await answerControl(
        stand.engine,
        '{"request":"code","lan":true,"host":"a.example"}',
        new AbortController().signal,
        clock,
      ),
    ).toEqual({ ok: false, reason: "malformed" });
  });

  it("is longer for the client than for the engine, for each kind", async () => {
    expect(CONTROL_WAIT_MS["tunnel-on"]).toBeGreaterThan(TUNNEL_REQUEST_MS);
    expect(CONTROL_WAIT_MS["tunnel-off"]).toBeGreaterThan(TUNNEL_REQUEST_MS);
    expect(CONTROL_WAIT_MS.code).toBeGreaterThan(TUNNEL_REQUEST_MS);
    // A stand-in engine that reads the request and never answers.
    const home = tempDir("wait-");
    const server = createServer((socket) => socket.on("data", () => heard.open()));
    await new Promise<void>((resolve) => server.listen(join(home, CONTROL_SOCKET), resolve));
    onTestFinished(() => void server.close());
    let heard = gate();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const asked = (request: "status" | "tunnel-on") => {
      heard = gate();
      const answer = askControl(home, { request }, process.platform).then(
        () => "answered",
        (error: Error) => error.message,
      );
      return { answer, heard: heard.opened };
    };
    const on = asked("tunnel-on");
    await on.heard;
    vi.advanceTimersByTime(TUNNEL_REQUEST_MS);
    const still = await Promise.race([on.answer, Promise.resolve("waiting")]);
    expect(still).toBe("waiting");
    vi.advanceTimersByTime(CONTROL_WAIT_MS["tunnel-on"] - TUNNEL_REQUEST_MS);
    expect(await on.answer).toBe("No answer came.");
    const status = asked("status");
    await status.heard;
    vi.advanceTimersByTime(CONTROL_WAIT_MS.status);
    expect(await status.answer).toBe("No answer came.");
  });

  it("tells pair --tailscale the engine's own answer when Tailscale is slow; the next pair finds the entry", async () => {
    const { personHome, home } = homes();
    const clock = manualClock();
    const stand = tunnelStand();
    let each = TUNNEL_COMMAND_MS - 1000;
    let begun = 0;
    const starter: TunnelStarter = {
      platform: "darwin",
      run: (args, signal) => {
        begun += 1;
        if (each === 0) return stand.starter.run(args, signal);
        return new Promise((resolve) =>
          clock.after(each, () => resolve(stand.starter.run(args, signal))),
        );
      },
    };
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      clock,
      tunnel: starter,
      control: { platform: process.platform },
    });
    onTestFinished(() => engine.close());
    const pairing = pairIn(personHome, ["--home", home, "--tailscale"]).then(
      (text) => text,
      (error: Error) => error.message,
    );
    // Once the turn on has begun: the request's line is in, and only the tunnel's clock runs.
    await vi.waitFor(() => expect(begun).toBe(1), WORK);
    for (let at = 0; at < TUNNEL_REQUEST_MS; at += each) {
      clock.advance(each);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await pairing).toMatch(
      /^The entry the engine added does not show yet; try again in a moment\. /,
    );
    each = 0;
    expect(await pairIn(personHome, ["--home", home, "--tailscale"])).toContain(
      `Address: ${HOST}\n`,
    );
  });
});

describe("pair --tailscale and tunnel off", () => {
  const tunnelOff = async (personHome: string, home: string) => {
    const out = output();
    await runTunnelOff({
      argv: ["--home", home],
      personHome,
      platform: process.platform,
      stdout: out.stream,
    });
    return out.text;
  };

  it("turns the engine's tunnel on, makes a code that carries its host, and off again", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const started = serving.out.text;
    const text = await pairIn(personHome, ["--home", home, "--tailscale"]);
    // Whoever asked for it, serve's own output says the entry is there.
    expect(serving.out.text).toBe(
      `${started}Tailscale now serves this engine, on HTTPS port 443.\n`,
    );
    expect(text).toContain(`Address: ${HOST}\n`);
    expect(text).toContain(`Link: ${pairLink(HOST, codeOf(text), undefined, keyOf(home))}\n`);
    const peer = await connect(serving.engine.port, { host: HOST });
    peer.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: codeOf(text), name: "Phone" },
    });
    expect(await peer.next()).toMatchObject({ t: "welcome" });

    expect(await tunnelOff(personHome, home)).toBe("The engine's entry on Tailscale is removed.\n");
    expect(serving.out.text.slice(started.length)).toBe(
      "Tailscale now serves this engine, on HTTPS port 443.\nTailscale no longer serves this engine on HTTPS port 443.\n",
    );
    expect(await tunnelOff(personHome, home)).toBe("No entry on Tailscale serves this engine.\n");
  });

  it("#2112: says nothing was removed yet, and that the engine removes it if it shows, while its add may still show", async () => {
    const { personHome } = homes();
    // A stand-in engine whose add is not seen yet: it answers each request as the engine does.
    const home = tempDir("pending-");
    const server = createServer((socket) =>
      socket.once("data", (chunk) => {
        const { request } = JSON.parse(String(chunk)) as { request: string };
        const tunnel = { available: true, on: false, offPending: true, command: "c" };
        const answer =
          request === "tunnel-off"
            ? { ok: true, result: "failed", reason: "pending" }
            : { ok: true, tunnel };
        socket.end(JSON.stringify(answer));
      }),
    );
    await new Promise<void>((resolve) => server.listen(join(home, CONTROL_SOCKET), resolve));
    onTestFinished(() => void server.close());
    expect(await tunnelOff(personHome, home)).toBe(
      "The entry the engine added does not show yet, so nothing was removed. The engine removes it if it shows within two minutes of the add.\n",
    );
  });

  it("makes no code when the tunnel is not available, and says what to run by hand", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand({ found: false });
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const out = output();
    await expect(
      runPair({
        argv: ["--home", home, "--tailscale"],
        personHome,
        platform: process.platform,
        stdout: out.stream,
      }),
    ).rejects.toThrow(
      new Refusal(
        `Tailscale is not on this computer. To serve the engine by hand: tailscale serve --bg --https=443 http://127.0.0.1:${serving.engine.port}`,
        "tunnel",
      ),
    );
    expect(out.text).toBe("");
    expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
      sharing: false,
    });
    await expect(
      pairIn(personHome, ["--home", home, "--tailscale", "--host", HOST]),
    ).rejects.toThrow("--tailscale and --host can't be given together.");
  });

  it("leaves an entry it did not add, and names a leftover, each with its command", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    stand.byHand(8443, `http://127.0.0.1:${serving.engine.port}`);
    expect(await tunnelOff(personHome, home)).toBe(
      "The entry serving this engine on Tailscale was not added by it; to remove it by hand: tailscale serve --https=8443 --set-path=/ off\n",
    );
    // An entry the engine added for a port it no longer listens on, still served.
    stand.byHand(10000, "http://127.0.0.1:1");
    writeFileSync(
      join(home, "tunnel.json"),
      JSON.stringify({
        added: [{ httpsPort: 10000, target: "http://127.0.0.1:1", confirmed: true, writtenAt: 0 }],
      }),
    );
    expect(await tunnelOff(personHome, home)).toContain(
      "\nAn entry the engine added for an earlier port is still there; to remove it by hand: tailscale serve --https=10000 --set-path=/ off\n",
    );
  });
});

describe("pair", () => {
  it("prints a code, its address and its link, and remembers the host given", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const text = await pairIn(personHome, ["--home", home, "--host", HOST]);
    const code = codeOf(text);
    expect(text).toMatch(new RegExp(`^Code: ${code}\nGood once, until .+\\.\nAddress: ${HOST}\n`));
    expect(text).toContain(`Link: ${pairLink(HOST, code, undefined, keyOf(home))}\n`);
    expect(pairLink(HOST, code)).toBe(`clawtrate://pair?host=${HOST}&code=${code}`);

    // The code lets a device in through that host.
    const peer = await connect(serving.engine.port, { host: HOST });
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    expect(await peer.next()).toMatchObject({
      t: "welcome",
      device: { token: expect.any(String) },
    });

    // Next time the remembered host is used, and the tunnel is not looked at.
    stand.byHand(8443, `http://127.0.0.1:${serving.engine.port}`);
    const before = stand.calls.length;
    expect(await pairIn(personHome, ["--home", home])).toContain(`Address: ${HOST}\n`);
    expect(stand.calls.length).toBe(before);
  });

  it("keeps a host given with :443 as a device sends it, and pairs through it", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const pairThrough = async (code: string) => {
      const peer = await connect(serving.engine.port, { host: HOST });
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
    };
    const first = await pairIn(personHome, ["--home", home, "--host", `${HOST.toUpperCase()}:443`]);
    expect(first).toContain(`Address: ${HOST}\n`);
    expect(first).toContain(`Link: ${pairLink(HOST, codeOf(first), undefined, keyOf(home))}\n`);
    await pairThrough(codeOf(first));
    // The remembered host, with no flag.
    const second = await pairIn(personHome, ["--home", home]);
    expect(second).toContain(`Address: ${HOST}\n`);
    await pairThrough(codeOf(second));
    // One remembered with :443 by an earlier version is read the same way.
    writeFileSync(
      join(home, SERVE_FILE),
      JSON.stringify({ port: serving.engine.port, host: `${HOST}:443` }),
    );
    const third = await pairIn(personHome, ["--home", home]);
    expect(third).toContain(`Address: ${HOST}\n`);
    await pairThrough(codeOf(third));
    // The socket's own request takes the same rule.
    expect(
      await askControl(home, { request: "code", host: `${HOST}:443` }, process.platform),
    ).toMatchObject({
      host: HOST,
    });
  });

  it("takes the address the tunnel serves this engine's port at, from the engine's look", async () => {
    const { personHome, home } = homes();
    const stand = tunnelStand();
    const serving = await serveHere(personHome, home, { tunnel: stand.starter });
    const { port } = serving.engine;
    // An entry made by hand.
    stand.byHand(8443, `http://127.0.0.1:${port}`);
    const byHand = await pairIn(personHome, ["--home", home]);
    expect(byHand).toContain(`Address: ${HOST}:8443\n`);
    const peer = await connect(port, { host: `${HOST}:8443` });
    peer.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: codeOf(byHand), name: "Phone" },
    });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    // Nothing found by the tunnel is remembered.
    expect(
      existsSync(join(home, SERVE_FILE)) && readFileSync(join(home, SERVE_FILE), "utf8"),
    ).not.toContain("host");
  });

  it("with no address makes no code and prints no link", async () => {
    // No tunnel at all; no tunnel program; a tunnel that serves another port; one that serves
    // this port over plain HTTP.
    const setUps: ((port: number) => TunnelStarter | undefined)[] = [
      () => undefined,
      () => tunnelStand({ found: false }).starter,
      (port) => {
        const stand = tunnelStand();
        stand.byHand(443, `http://127.0.0.1:${port + 1}`);
        return stand.starter;
      },
      (port) => {
        const stand = tunnelStand();
        stand.tcp["80"] = { HTTP: true };
        stand.web[`${HOST}:80`] = { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } };
        return stand.starter;
      },
    ];
    for (const setUp of setUps) {
      const { personHome, home } = homes();
      const port = await freePort();
      await serveIn(personHome, ["--home", home, "--port", String(port)], setUp(port));
      const out = output();
      await expect(
        runPair({
          argv: ["--home", home],
          personHome,
          platform: process.platform,
          stdout: out.stream,
        }),
      ).rejects.toThrow(
        new Refusal(
          `This engine can only be reached from this computer. Give the address a tunnel serves port ${port} at, with: clawtrate-engine pair --home ${home} --host <name>; or let the engine add one on Tailscale, with: clawtrate-engine pair --home ${home} --tailscale`,
          "no-address",
        ),
      );
      expect(out.text).toBe("");
      expect(await askControl(home, { request: "status" }, process.platform)).toMatchObject({
        sharing: false,
      });
    }
  });

  it("--here makes a code for this computer itself, with no address, and keeps nothing", async () => {
    const { personHome, home } = homes();
    // No tunnel and no host kept: a code for another computer could not be made.
    const serving = await serveHere(personHome, home);
    const text = await pairIn(personHome, ["--home", home, "--here"]);
    const code = codeOf(text);
    // Its link names this computer itself and the engine's key: only there does it lead anywhere.
    const { key } = JSON.parse(await pairIn(personHome, ["--home", home, "--here", "--json"]));
    const link = `clawtrate://pair\\?host=127\\.0\\.0\\.1%3A${serving.engine.port}&code=${code}&key=${key}`;
    expect(key).toMatch(PIN_PATTERN);
    expect(text).toMatch(
      new RegExp(
        `^Code: ${code}\nGood once, until .+, from this computer only\\.\nLink: ${link}\n$`,
      ),
    );
    expect(existsSync(join(home, SERVE_FILE))).toBe(false);
    // The code lets a client in on the engine's own loopback name and port.
    const peer = await connect(serving.engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Mac" } });
    expect(await peer.next()).toMatchObject({
      t: "welcome",
      device: { token: expect.any(String) },
    });
  });

  it("--here is given alone, and says to run serve when no engine runs", async () => {
    const { personHome, home } = homes();
    for (const other of [["--host", HOST], ["--tailscale"]]) {
      await expect(pairIn(personHome, ["--home", home, "--here", ...other])).rejects.toThrow(
        new Refusal("--here can't be given with --host or --tailscale.", "usage"),
      );
    }
    await expect(
      pairIn(personHome, ["--home", home, "--here", "--new-key", "--json"]),
    ).rejects.toThrow(
      new Refusal("--here can't be given with both --new-key and --json.", "usage"),
    );
    await expect(pairIn(personHome, ["--home", home, "--here"])).rejects.toMatchObject({
      reason: "no-engine",
    });
  });

  it("says to run serve when no engine runs in the home", async () => {
    const { personHome, home } = homes();
    await expect(pairIn(personHome, ["--home", home, "--host", HOST])).rejects.toThrow(
      `No engine is running in ${home}; start one with: clawtrate-engine serve --home ${home}`,
    );
    const out = output();
    await expect(
      runStatus({ argv: [], personHome, platform: process.platform, stdout: out.stream }),
    ).rejects.toThrow(
      `No engine is running in ${defaultServeHome(personHome)}; start one with: clawtrate-engine serve`,
    );
  });

  it("says what is wrong in one plain line, never the system's own error", async () => {
    const { personHome, home } = homes();
    const run = (argv: string[]) =>
      runStatus({
        argv: ["--home", home, ...argv],
        personHome,
        platform: process.platform,
        stdout: output().stream,
      });
    const noEngine = `No engine is running in ${home}; start one with: clawtrate-engine serve --home ${home}`;
    // A regular file where the socket would be.
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, CONTROL_SOCKET), "");
    await expect(run([])).rejects.toThrow(new Refusal(noEngine, "no-engine"));
    // A home whose path is too long for a socket: the line `serve` gives, before any connect.
    const long = join(tempDir("serve-long-"), "h".repeat(120));
    await expect(
      runStatus({
        argv: ["--home", long],
        personHome,
        platform: process.platform,
        stdout: output().stream,
      }),
    ).rejects.toThrow("The home's path is too long for its control socket; use a shorter --home.");
  });

  it.skipIf(process.getuid?.() === 0)(
    "says plainly that the home's settings file cannot be read",
    async () => {
      const { personHome, home } = homes();
      mkdirSync(home, { mode: 0o700 });
      const file = join(home, SERVE_FILE);
      writeFileSync(file, "{}", { mode: 0o600 });
      chmodSync(file, 0o000);
      onTestFinished(() => chmodSync(file, 0o600));
      const line = `The engine's settings file ${file} cannot be read.`;
      await expect(serveIn(personHome, ["--home", home])).rejects.toThrow(
        new Refusal(line, "settings"),
      );
    },
  );

  it("fails serve on a settings file it cannot understand, and leaves it as it is", async () => {
    const { personHome, home } = homes();
    mkdirSync(home, { mode: 0o700 });
    const file = join(home, SERVE_FILE);
    const line = `The engine's settings file ${file} cannot be understood; it is left as it is.`;
    for (const text of ["{host", "[]", '"text"', '{"host":5}', '{"host":"a b"}']) {
      writeFileSync(file, text);
      await expect(serveIn(personHome, ["--home", home])).rejects.toThrow(
        new Refusal(line, "settings"),
      );
      expect(readFileSync(file, "utf8")).toBe(text);
    }
  });

  it("status and sharing off print their lines", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    await pairIn(personHome, ["--home", home, "--host", HOST]);
    const status = output();
    await runStatus({
      argv: ["--home", home],
      personHome,
      platform: process.platform,
      stdout: status.stream,
    });
    expect(status.text).toBe(
      `The engine ${serving.engine.engineId} listens on 127.0.0.1:${serving.engine.port}.\nSharing is on, with 0 devices.\n`,
    );
    // #5167: with the last update known, its line comes last.
    const updated = output();
    await runStatus({
      ...{ argv: ["--home", home], personHome, platform: process.platform },
      stdout: updated.stream,
      lastUpdate: () => ({ result: "running" }),
    });
    expect(updated.text).toBe(`${status.text}An update is running now.\n`);
    const off = output();
    await runSharingOff({
      argv: ["--home", home],
      personHome,
      platform: process.platform,
      stdout: off.stream,
    });
    expect(off.text).toBe("Sharing is off. Every device has to pair again.\n");
  });
});

const reasonOfPair = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    (error: unknown) => refusalOf(error),
  );

describe("--json", () => {
  it("status gives one object, for a running engine and for none", async () => {
    const { personHome, home } = homes();
    const status = async () => {
      const out = output();
      const code = await runStatus({
        argv: ["--home", home, "--json"],
        personHome,
        platform: process.platform,
        stdout: out.stream,
      });
      return { code, said: JSON.parse(out.text) as unknown, lines: out.text.split("\n").length };
    };
    expect(await status()).toEqual({
      code: 1,
      said: { running: false, home, lastUpdate: null },
      lines: 2,
    });
    const serving = await serveHere(personHome, home);
    const { engineId, port } = serving.engine;
    const running = { running: true, home, port, engineId, version: ENGINE_VERSION };
    const lastUpdate = null;
    expect(await status()).toEqual({
      code: 0,
      said: { ...running, sharing: false, devices: 0, tunnel: null, lan: null, lastUpdate },
      lines: 2,
    });
    await pairIn(personHome, ["--home", home, "--host", HOST]);
    expect((await status()).said).toEqual({
      ...running,
      sharing: true,
      devices: 0,
      tunnel: null,
      lan: null,
      lastUpdate,
    });
    await serving.stop();
    expect((await status()).said).toEqual({ running: false, home, lastUpdate });
  });

  it("pair gives the code, its host and when it ends, and the code lets a device in", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const text = await pairIn(personHome, ["--home", home, "--host", HOST, "--json"]);
    expect(text.endsWith("}\n") && text.split("\n").length).toBe(2);
    const said = JSON.parse(text) as { code: string; host: string; expiresAt: string };
    expect(said).toEqual({
      code: expect.any(String),
      codeId: CODE_ID,
      host: HOST,
      expiresAt: expect.any(String),
      key: keyOf(home),
    });
    expect(new Date(said.expiresAt).toISOString()).toBe(said.expiresAt);
    expect(Date.parse(said.expiresAt)).toBeGreaterThan(Date.now());
    const peer = await connect(serving.engine.port, { host: HOST });
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: said.code, name: "Phone" } });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
  });

  it("pair --here gives the code, when it ends and its engine's port and id, and nothing else", async () => {
    const { personHome, home } = homes();
    const serving = await serveHere(personHome, home);
    const text = await pairIn(personHome, ["--home", home, "--here", "--json"]);
    expect(text.endsWith("}\n") && text.split("\n").length).toBe(2);
    const said = JSON.parse(text) as { code: string; expiresAt: string };
    // The port, id and key are the serving engine's own.
    expect(said).toEqual({
      code: expect.any(String),
      codeId: CODE_ID,
      expiresAt: expect.any(String),
      port: serving.engine.port,
      engineId: serving.engine.engineId,
      key: keyOf(home),
    });
    expect(new Date(said.expiresAt).toISOString()).toBe(said.expiresAt);
    const peer = await connect(serving.engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: said.code, name: "Mac" } });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    expect(
      await reasonOfPair(pairIn(personHome, ["--home", home, "--here", "--host", HOST, "--json"])),
    ).toBe("usage");
  });

  it("refuses with a fixed word, never a sentence or the code", async () => {
    const { personHome, home } = homes();
    const pairWith = (argv: string[]) => pairIn(personHome, ["--home", home, ...argv, "--json"]);
    const reasonOf = (promise: Promise<unknown>) =>
      promise.then(
        () => "none",
        (error: unknown) => refusalOf(error),
      );
    expect(await reasonOf(pairWith(["--host", HOST]))).toBe("no-engine");
    expect(await reasonOf(pairWith(["--host", HOST, "--tailscale"]))).toBe("usage");
    expect(await reasonOf(pairWith(["--host", "a b"]))).toBe("usage");
    expect(await reasonOf(pairWith(["--what"]))).toBe("usage");
    await serveHere(personHome, home);
    expect(await reasonOf(pairWith([]))).toBe("no-address");
    writeFileSync(join(home, SERVE_FILE), "{host");
    expect(await reasonOf(pairWith([]))).toBe("settings");
    expect(refusalJson(new Refusal("A sentence.", "no-address"))).toBe(
      '{"refused":"no-address"}\n',
    );
    expect(refusalJson(new Error("Anything else."))).toBe('{"refused":"failed"}\n');
  });
});

describe("on Windows", () => {
  it("says in one line that the commands are not available yet", () => {
    expect(personCommandUnavailable("serve", "win32")).toBe(
      "clawtrate-engine serve is not available on Windows yet.",
    );
    expect(personCommandUnavailable("pair", "win32")).toBe(
      "clawtrate-engine pair is not available on Windows yet.",
    );
    expect(personCommandUnavailable("serve", "darwin")).toBeUndefined();
    expect(personCommandUnavailable("pair", "linux")).toBeUndefined();
  });
});

describe("serve on an engine that holds its record closed", () => {
  it("says it is not open to apps and how to see why, never that it listens or how to pair", async () => {
    const { personHome } = homes();
    // The command is one to copy: a folder with a space in its name is one word of it.
    const home = join(personHome, "my bots");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const record = join(home, "record.sqlite");
    writeFileSync(record, "", { mode: 0o600 });
    openDatabase(record).close();
    const db = new DatabaseSync(record);
    db.exec(
      `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key = 'schema_version';`,
    );
    db.close();
    // Its port held by another program: each start migrates, fails there, and puts the record back.
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const { port } = holder.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => holder.close(() => resolve())));
    for (let failure = 1; failure <= 3; failure += 1) {
      await expect(serveIn(personHome, ["--home", home, "--port", String(port)])).rejects.toThrow(
        PortTakenError,
      );
    }
    const held = await serveIn(personHome, ["--home", home, "--port", String(port)]);
    expect(held.engine.held).toEqual({ why: "failing" });
    expect(held.out.text).toBe(
      `The engine in ${home} is not open to apps. To see why, run \`clawtrate-engine status --home '${home}'\`.\n`,
    );
  });
});

describe("serve on a record a file keeps closed", () => {
  it("#5672: ends for its service to start it again, and goes on by hand", async () => {
    const { personHome } = homes();
    const home = join(personHome, "blocked");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    openDatabase(join(home, "record.sqlite")).close();
    const real = fs.readFileSync;
    onTestFinished(() => {
      fs.readFileSync = real;
      syncBuiltinESMExports();
    });
    fs.readFileSync = ((...args: Parameters<typeof real>) => {
      if (args[0] !== join(home, ATTEMPT_FILE)) return real(...args);
      throw Object.assign(new Error("held"), { code: "EBUSY", syscall: "open", path: args[0] });
    }) as typeof real;
    syncBuiltinESMExports();
    const serve = async (env: Record<string, string>) => {
      const stop = new AbortController();
      const serving = await runServe({
        ...{
          argv: ["--home", home],
          agents: agents(),
          env,
          personHome,
          platform: process.platform,
        },
        ...{ setUp: setUpStand(personHome).setUp, stdout: output().stream, stop: stop.signal },
        ...{ makeSecret: () => RUN_SECRET, blockedMs: 20 },
      });
      expect(serving.engine.held).toEqual({ why: "blocked" });
      return { stop, closed: serving.closed.then(() => "stopped", String) };
    };
    const own = await serve({ [SERVICE_ENV]: "1" });
    const upAfter = (ms: number) => new Promise<string>((resolve) => setTimeout(resolve, ms, "up"));
    onTestFinished(() => own.stop.abort());
    expect(await Promise.race([own.closed, upAfter(5_000)])).toContain("look again");
    const byHand = await serve({});
    expect(await Promise.race([byHand.closed, upAfter(200)])).toBe("up");
    byHand.stop.abort();
    expect(await byHand.closed).toBe("stopped");
  });
});

describe("status with no engine answering", () => {
  it("says when the engine's service is installed but not loaded or stopped, and what starts it", async () => {
    const { personHome } = homes();
    // The command is one to copy: a folder with a space in its name is one word of it.
    const home = join(personHome, "my bots");
    for (const [service, words] of [
      ["unloaded", "not loaded"],
      ["stopped", "stopped"],
    ] as const) {
      const out = output();
      const asked = {
        argv: ["--home", home],
        personHome,
        platform: process.platform,
        stdout: out.stream,
        serviceState: () => Promise.resolve(service),
      };
      expect(await runStatus(asked)).toBe(1);
      expect(out.text).toBe(
        `No engine is running in ${home}: its service is installed but ${words}. To start it, run \`clawtrate-engine service install --home '${home}'\`.\n`,
      );
      const json = output();
      expect(
        await runStatus({ ...asked, argv: [...asked.argv, "--json"], stdout: json.stream }),
      ).toBe(1);
      expect(JSON.parse(json.text)).toEqual({ running: false, home, service, lastUpdate: null });
    }
    // With no service of its own, or one running, as before: the refusal that says how to serve.
    await expect(
      runStatus({
        argv: ["--home", home],
        personHome,
        platform: process.platform,
        stdout: output().stream,
        serviceState: () => Promise.resolve(undefined),
      }),
    ).rejects.toMatchObject({ reason: "no-engine" });
  });
});
