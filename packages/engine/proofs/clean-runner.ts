// The engine against the real programs, on a computer that is thrown away after one run: a
// GitHub-hosted runner, and nowhere else. It refuses any other computer before it does anything.
// `.github/workflows/engine-proofs.yml` runs it on macOS and Linux:
//
// 1. `serve`, `status`, `pair`, a device paired with the code, `sharing off`, `serve` stopped.
// 2. On Linux, the lock tool and what it answers; two engines asked for the same install at once;
//    an installer that fails, tried again; an installer ended for want of memory; and the
//    service's engine started again in the middle of each install, which goes on.
//    Then each agent's program installed by the engine's own install.
// 3. Each sign-in the engine starts itself started and stopped, where its program is there. Of what
//    Codex's and Claude Code's print, only the page's link is given, in one answer, to who asked.
// 4. `service install`, `status`, `pair`, the engine ended by its pid and started again by the
//    system, and `service uninstall`.
//
// A maker's site that is down (5xx or 429) says nothing of the install: that one is asked for again
// a few times (`install-tries.ts`), and with the site still down it is not proven.
//
// Each step prints one line saying what it proved; the first that does not hold ends the run with
// one line saying why, and a failing exit. No secret, code or token is ever printed.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import type { AgentAdapter } from "@clawtrate/agents";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  type EngineClient,
  type EngineSocket,
} from "../../engine-client/src/index.ts";
import {
  BASH,
  fetchInstaller,
  httpsGet,
  INSTALL_LOCKS,
  INSTALLER_MAX_BYTES,
  INSTALLERS,
  installLockFile,
  installPath,
  LOCK_BUSY,
  startRecord,
  type InstallerGet,
  type InstallLock,
} from "../src/agents/install.ts";
import {
  COPILOT_VERSION,
  installLine,
  KIRO_VERSION,
  OPENCODE_VERSION,
} from "../src/agents/installers.ts";
import { setUpStarter, STOP_GRACE_MS } from "../src/agents/setup.ts";
import { PIN_PATTERN } from "../src/lan/key.ts";
import { realEngineOptions } from "../src/real.ts";
import { SERVICE_LABEL, SERVICE_LOG, SYSTEMD_UNIT } from "../src/service.ts";
import { startEngine, type Engine } from "../src/start.ts";
import {
  ENGINE_PROTOCOL,
  isOffered,
  offerUnreleased,
  type KnownAgent,
  type ShellAgent,
} from "../src/wire/frames.ts";
import { streamsRefused } from "./install-streams.ts";
import {
  columnsHolding,
  filesHolding,
  heldAcross,
  heldIn,
  holdBack,
  linesOf,
  notThePage,
  telling,
  whyNoLink,
  withoutLink,
} from "./sign-in-output.ts";
import {
  answered,
  installTries,
  timeline,
  type Asked,
  type Hop,
  type Step,
} from "./install-tries.ts";

/** What this proof knows of one agent whose installer the engine runs; each path is from the home. */
interface Proven {
  /** Its program, where its installer puts it. */
  readonly program: string;
  /** The one version the engine installs, where it names one. */
  readonly version?: string;
  /** What else its installer makes. */
  readonly makes: readonly string[];
  /** Its program's own home, which the program writes whenever it runs, as a look runs it. */
  readonly home: readonly string[];
  /** What it writes as it installs though its maker's pages don't list it: allowed, and named on a line. */
  readonly unlisted: readonly string[];
  /** Whether the engine starts its sign-in, so that this proof starts and stops it. */
  readonly signIn: boolean;
  /** Its sign-in goes by a page and a code: what `agent.sign-in.away` is given beside the agent. */
  readonly byCode?: Readonly<Record<string, string>>;
  /** Runs with no sign-in too, so its look says nothing of one. */
  readonly runsWithout?: true;
}

/** The agents this proof installs, in this order. */
const AGENTS = {
  codex: {
    program: ".local/bin/codex",
    makes: [".local/bin/codex-code-mode-host"],
    home: [".codex"],
    unlisted: [],
    signIn: true,
  },
  claude: {
    program: ".local/bin/claude",
    makes: [".local/share/claude"],
    home: [".claude", ".claude.json"],
    unlisted: [".cache/claude", ".local/state/claude"],
    signIn: true,
  },
  opencode: {
    program: ".opencode/bin/opencode",
    version: OPENCODE_VERSION,
    makes: [],
    home: [
      ".opencode",
      ".config/opencode",
      ".local/share/opencode",
      ".local/state/opencode",
      ".cache/opencode",
    ],
    unlisted: [],
    signIn: false,
    runsWithout: true,
  },
  kiro: {
    program: ".local/bin/kiro-cli",
    version: KIRO_VERSION,
    makes: [".local/bin/kiro-cli-chat", ".local/bin/kiro-cli-term"],
    home: [".kiro", "Library/Application Support/kiro-cli", ".local/share/kiro-cli"],
    unlisted: [],
    signIn: true,
    byCode: { account: "builder-id" },
  },
  copilot: {
    program: ".local/bin/copilot",
    version: COPILOT_VERSION.replace(/^v/, ""),
    makes: [],
    home: [".copilot", "Library/Caches/copilot", ".cache/copilot"],
    // Its program's own marks for this computer.
    unlisted: [".cache/Microsoft/DeveloperTools/deviceid", ".local/state/gh/device-id"],
    signIn: true,
    byCode: {},
  },
} as const satisfies Partial<Record<KnownAgent, Proven>>;
type BotAgent = keyof typeof AGENTS;
const KINDS = Object.keys(AGENTS) as BotAgent[];
const proven = (agent: BotAgent): Proven => AGENTS[agent];
/**
 * Whether a finished look says of `agent` what it has to with nobody signed in: one that runs
 * without a sign-in has only its free models then, which wait for the person's choice.
 */
const saysNoSignIn = (agent: BotAgent, row: { state: string; freeModels?: string }): boolean =>
  proven(agent).runsWithout
    ? row.state === "unknown" && row.freeModels === "offered"
    : row.state === "not-signed-in";
/** What a row says of an agent, for a line that says why something isn't proven. */
const saidOf = ({ state, freeModels }: { state: string; freeModels?: string }): string =>
  freeModels === undefined ? state : `${state}, free models ${freeModels}`;
/** Those a released engine offers, as the service runs one; read before the rest are offered here. */
const RELEASED = KINDS.filter(isOffered);

const { platform } = process;
const ROOT = join(import.meta.dirname, "..", "..", "..");
const BIN = join(ROOT, "packages", "engine", "src", "bin.ts");
/** The host a device is paired for: a name nothing resolves, sent only as the `Host` header. */
const PAIR_HOST = "proof.example";
/** How long an installer may take here; the engine's own limit is longer. */
const INSTALL_WAIT_MS = 5 * 60_000;
/** The units' time between starts (`ThrottleInterval`, `RestartSec`), and the engine's own start. */
const RESTART_MS = 5_000;
const START_MS = 20_000;

class NotProven extends Error {}

/** Where the script's own words go: past what holds the engine's back, while sign-ins run. */
let print = (line: string): void => console.log(line);
const proved = (line: string): void => print(`proved: ${line}`);
const said = (line: string): void => print(`seen: ${line}`);
function hold(condition: unknown, why: string): asserts condition {
  if (!condition) throw new NotProven(why);
}

/** The first line of `text` with something in it. */
const firstLine = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "(nothing)";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks for an install, again while its maker's site is down. */
const trying = installTries(said, sleep);

/** `probe`'s first answer that is not undefined, asked every `every` ms until `ms` have passed. */
async function until<T>(
  what: string,
  ms: number,
  probe: () => Promise<T | undefined> | T | undefined,
  every = 250,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new NotProven(`${what} did not happen within ${ms / 1000} s`);
    await sleep(every);
  }
}

/** Every process this script started itself, by pid: none of them is the service's engine. */
const ours = new Set<number>();

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a program with its output read, ended by its own handle past `ms`. */
function run(
  command: string,
  args: readonly string[],
  ms = 60_000,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid !== undefined) ours.add(child.pid);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), ms);
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: `${command} could not be started` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

/** `clawtrate-engine <args>`, as a person runs it. */
const engineCommand = (...args: string[]): Promise<Ran> => run(process.execPath, [BIN, ...args]);

/** A new, empty folder under the runner's temporary folder. */
const newFolder = (name: string): string =>
  mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), `${name}-`));

// ---------------------------------------------------------------------------------------------
// A device, made with the engine's own client.

/** Pairs a device with `code` through `PAIR_HOST`, and waits for it to read the shell. */
async function pairDevice(port: number, code: string): Promise<EngineClient> {
  let handed = 0;
  const client = createEngineClient({
    pair: { code, name: "Proof runner" },
    onPaired: () => (handed += 1),
    open: (url) => new WebSocket(url, { headers: { host: PAIR_HOST } }) as unknown as EngineSocket,
  });
  void client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await until("the device's pairing", 20_000, () => {
    const { status, error } = client.state.connection;
    if (status === "error") throw new NotProven(`the device was refused: ${error?.code}`);
    return status === "connected" && client.subscriptions() !== null ? true : undefined;
  });
  hold(handed === 1, "the device was not handed its session once");
  hold(
    client.state.connection.scopes?.join(",") === "read,operate,manage",
    "the device's session has other scopes than a device's",
  );
  return client;
}

/** The code and link `pair` printed, checked against each other. */
function pairPrinted(ran: Ran): string {
  hold(ran.code === 0, `pair failed: ${firstLine(ran.stderr)}`);
  const code = /^Code: (\S+)$/m.exec(ran.stdout)?.[1];
  const link = /^Link: (\S+)$/m.exec(ran.stdout)?.[1];
  hold(code !== undefined && link !== undefined, "pair printed no code or no link");
  const [ours, key] = link.split("&key=");
  hold(
    ours === `clawtrate://pair?host=${PAIR_HOST}&code=${code}` && PIN_PATTERN.test(key ?? ""),
    "pair's link does not carry its host, its code and the engine's key",
  );
  return code;
}

// ---------------------------------------------------------------------------------------------
// 1. With no app.

async function withNoApp(): Promise<void> {
  const home = join(newFolder("serve"), "home");
  const serve = spawn(process.execPath, [BIN, "serve", "--home", home], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<number | null>((resolve) => serve.once("exit", resolve));
  let printed = "";
  serve.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
  serve.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
  try {
    await until("serve's start", START_MS, () =>
      printed.includes(`The engine is running in ${home}.`) ? true : undefined,
    );
    const port = Number(/listens on 127\.0\.0\.1:(\d+)\./.exec(printed)?.[1]);
    proved(`serve runs on a new home and listens on 127.0.0.1:${port}`);

    const status = await engineCommand("status", "--home", home);
    hold(status.code === 0, `status failed: ${firstLine(status.stderr)}`);
    hold(
      status.stdout.includes(`listens on 127.0.0.1:${port}.`) &&
        status.stdout.includes("Sharing is off."),
      `status said: ${firstLine(status.stdout)}`,
    );
    proved(`status answers: ${status.stdout.trim().replace(/\n/g, " ")}`);

    const code = pairPrinted(await engineCommand("pair", "--home", home, "--host", PAIR_HOST));
    proved(`pair --host ${PAIR_HOST} prints a link and a code`);

    const device = await pairDevice(port, code);
    proved("a device made with the engine's client pairs with that code and reads the shell");

    const off = await engineCommand("sharing", "off", "--home", home);
    hold(off.code === 0, `sharing off failed: ${firstLine(off.stderr)}`);
    await until("the device's session's end", 10_000, () =>
      device.state.connection.error?.code === DEVICE_SESSION_ENDED ? true : undefined,
    );
    device.stop();
    proved("sharing off ends that device's session");
  } finally {
    serve.kill("SIGTERM");
  }
  const code = await exited;
  hold(code === 0, `serve ended with ${code}`);
  hold(!existsSync(join(home, "control.sock")), "serve left its control socket");
  proved("serve stops on SIGTERM with 0, and its control socket is gone");
}

// ---------------------------------------------------------------------------------------------
// The engine as the desktop app's own launch starts it, reached as its owner.

/** What Linux's scope comes with before the lock tool, and the one variable it needs. */
const RUNTIME = `/run/user/${userInfo().uid}`;
/** Whether an install here runs in a scope of its own: the engine's own way of asking, once. */
let scoped = false;

interface Started {
  command: string;
  args: readonly string[];
  stdio: SpawnOptions["stdio"];
  /** As it started, why its streams aren't an installer's. */
  refused: string | undefined;
  env: SpawnOptions["env"];
  child: ChildProcess;
  /** All it printed on each output the engine reads: heard here beside the engine, from its start. */
  printed: Buffer[][];
}

/** Whether it only tried an installer's lock. */
const onlyTried = (args: readonly string[]): boolean => args.slice(-2).join(" ") === "-c exit 0";

/** Node's own `spawn`, with each start the engine made kept: the engine's own record of it. */
const keeping = (started: Started[], steps: Step[]): typeof spawn =>
  ((command: string, args: readonly string[], options: SpawnOptions) => {
    const { stdio, env } = options;
    const refused = streamsRefused(stdio);
    const child = spawn(command, [...args], options);
    const printed: Buffer[][] = [[], []];
    for (const [n, output] of [child.stdout, child.stderr].entries())
      output?.on("data", (chunk: Buffer) => printed[n]!.push(Buffer.from(chunk)));
    started.push({ command, args: [...args], stdio, refused, env, child, printed });
    const what = onlyTried(args) ? "a try of the lock" : "an installer or a sign-in";
    const step: Step = { what, began: Date.now() };
    steps.push(step);
    child.once("exit", (code, signal) => {
      step.ended = Date.now();
      step.says = `ended with ${code ?? signal}`;
    });
    return child;
  }) as unknown as typeof spawn;

/** Those that started an installer: the rest only tried its lock. */
const installersOf = (started: readonly Started[]): Started[] =>
  started.filter(({ args }) => !onlyTried(args));

/** Keeps each look `adapter` makes in `steps`: when, and whether it found the program. */
function keepLooks(agent: string, adapter: AgentAdapter, steps: Step[]): void {
  const look = adapter.look?.bind(adapter);
  if (look === undefined) return;
  adapter.look = async (input) => {
    const step: Step = { what: `a look at ${agent}`, began: Date.now() };
    steps.push(step);
    try {
      const answer = await look(input);
      if (!answer.found) step.says = "not found";
      else step.says = "couldNotLook" in answer ? "there, but it could not be looked at" : "found";
      return answer;
    } catch (error) {
      step.says = "failed";
      throw error;
    } finally {
      step.ended = Date.now();
    }
  };
}

interface Owner {
  /** What the engine welcomed it with. */
  welcome: Record<string, unknown>;
  /** Every frame's text the engine sent: its events as a client hears them. */
  texts: string[];
  /** Every list of agents a shell carried, in order. */
  shells: ShellAgent[][];
  row(agent: BotAgent): ShellAgent | undefined;
  call(
    kind: string,
    payload: Record<string, unknown>,
    ms: number,
  ): Promise<Record<string, unknown>>;
  close(): void;
}

/** A connection to the engine: its owner's, by its secret, or a device's, by its session or a code. */
async function owner(
  port: number,
  hello: { credential: string } | { pair: { code: string; name: string } },
): Promise<Owner> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const texts: string[] = [];
  const shells: ShellAgent[][] = [];
  const answers = new Map<string, (frame: Record<string, unknown>) => void>();
  let welcome: (frame: Record<string, unknown>) => void = () => {};
  const welcomed = new Promise<Record<string, unknown>>((resolve) => (welcome = resolve));
  socket.on("message", (data) => {
    const text = String(data);
    texts.push(text);
    const frame = JSON.parse(text) as Record<string, unknown>;
    if (frame.t === "welcome" || frame.t === "refused") welcome(frame);
    if (frame.t === "shell" && Array.isArray(frame.agents))
      shells.push(frame.agents as ShellAgent[]);
    if (frame.t === "answer") answers.get(String(frame.id))?.(frame);
  });
  await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
  socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello }));
  const greeted = await welcomed;
  hold(greeted.t === "welcome", "the engine refused its owner or a device of its own");
  // The agents it reads, said before the shell as the app does: unsaid, only two are sent to it.
  socket.send(
    JSON.stringify({
      ...{ t: "call", id: "reads", kind: "connection.understands" },
      payload: { agents: KINDS },
    }),
  );
  socket.send(JSON.stringify({ t: "follow", stream: "shell" }));
  let next = 0;
  return {
    welcome: greeted,
    texts,
    shells,
    row: (agent) => shells.at(-1)?.find((each) => each.agent === agent),
    call(kind, payload, ms) {
      const id = `proof-${(next += 1)}`;
      const answered = new Promise<Record<string, unknown>>((resolve) => answers.set(id, resolve));
      socket.send(JSON.stringify({ t: "call", id, kind, payload }));
      return Promise.race([
        answered,
        sleep(ms).then(() => {
          throw new NotProven(`${kind} was not answered within ${ms / 1000} s`);
        }),
      ]);
    },
    close: () => socket.close(),
  };
}

/** One engine's fetches of installers: what each answered, and the engine's own fetch that keeps it. */
interface Fetched {
  hops: Hop[];
  /** How many bytes the body of the last complete answer held. */
  bytes: number;
  get: InstallerGet;
}

/** The engine's own fetch, its default, with each answer's status, redirect and size kept. */
function keptFetch(): Fetched {
  const kept: Fetched = {
    hops: [],
    bytes: 0,
    async get(url, signal) {
      const answer = await httpsGet(url, signal).catch((error: unknown) => {
        kept.hops.push({
          says: `${url.host} ${(error as NodeJS.ErrnoException).code ?? "failed"}`,
        });
        throw error;
      });
      const { body, location, status } = answer;
      const to = location === null ? "" : ` → ${new URL(location, url).host}`;
      kept.hops.push({ status, says: `${url.host} ${status}${to}` });
      async function* counted(): AsyncIterable<Uint8Array> {
        let bytes = 0;
        for await (const part of body) {
          bytes += part.byteLength;
          yield part;
        }
        kept.bytes = bytes;
      }
      return { ...answer, body: counted() };
    },
  };
  return kept;
}

interface Running {
  engine: Engine;
  owner: Owner;
  /** Another app of the owner's. */
  another(): Promise<Owner>;
  started: Started[];
  /** Its looks and its starts, in order. */
  steps: Step[];
  fetched: Fetched;
}

/** Once a shell shows how each of these agents' programs is. */
const looked = (reached: Owner, agents: readonly BotAgent[] = KINDS): Promise<true> =>
  until("the first look at each agent", 60_000, () =>
    agents.every((agent) => {
      const state = reached.row(agent)?.state;
      return state !== undefined && state !== "looking";
    })
      ? true
      : undefined,
  );

/**
 * The engine with the real options and the set-up the desktop's launch passes, and its owner.
 * `person`: the home folder of whom it installs for. `fetch`: what gives it each installer, made
 * from the kept fetch. `log`: what is told the lines of its log.
 */
async function startAsTheApp(
  home: string,
  started: Started[],
  person = homedir(),
  fetch: (kept: InstallerGet) => InstallerGet = (kept) => kept,
  log?: (line: string) => void,
): Promise<Running> {
  const secret = randomBytes(32).toString("base64url");
  const fetched = keptFetch();
  const steps: Step[] = [];
  const options = realEngineOptions({ ...process.env, HOME: person });
  for (const [agent, adapter] of options.agents) keepLooks(agent, adapter, steps);
  const start = setUpStarter(keeping(started, steps));
  const engine = await startEngine({
    home,
    ownerSecret: secret,
    ...options,
    ...(log && { log }),
    setUp: { home: person, start, fetch: fetch(fetched.get) },
  });
  const another = () => owner(engine.port, { credential: secret });
  const reached = await another();
  // The first follow looks at each agent; the shell shows `looking` until it ends.
  await looked(reached);
  return { engine, owner: reached, another, started, steps, fetched };
}

async function stop({ engine, owner: reached }: Running): Promise<void> {
  reached.close();
  await engine.close();
}

// ---------------------------------------------------------------------------------------------
// 2. Installing an agent's program.

/** The paths under the person's home that are an installer's and its program's own, and the shared lock's. */
function documented(agent: BotAgent, home: string): string[] {
  const { program, makes, home: own } = proven(agent);
  const lock = installLockFile(INSTALL_LOCKS[platform]!, home, INSTALLERS[agent]!);
  return [
    ...[program, ...makes, ...own].map((path) => join(home, path)),
    lock,
    join(dirname(lock), INSTALLERS[agent]!.starts),
  ];
}

/** The shell profiles an installer could add its folder to `PATH` in: none may change. */
const PROFILES = [".profile", ".bash_profile", ".bashrc", ".zprofile", ".zshrc", ".zshenv"];

/** Each profile's hash, or `missing`. */
const profiles = (home: string): Map<string, string> =>
  new Map(
    PROFILES.map((name) => {
      const path = join(home, name);
      return [
        name,
        existsSync(path)
          ? createHash("sha256").update(readFileSync(path)).digest("hex")
          : "missing",
      ];
    }),
  );

/**
 * Whether a change at `path` is one the system's own programs may have made, whatever the job did:
 * anywhere in the person's Library but `LaunchAgents`, or in the photo library macOS makes and opens
 * by itself, and never a path named for an agent or its maker. On the runs, the system wrote across
 * the Library during every install, its caches, containers, preferences, keychains and stores, in
 * more folders each run, some long after the installer had ended: each such change is printed, and
 * none is counted as the installer's.
 */
const maybeSystem = (home: string, path: string): boolean => {
  const parts = relative(home, path).split(sep);
  return (
    ((parts[0] === "Library" && parts[1] !== "LaunchAgents") ||
      (parts[0] === "Pictures" && parts[1] === "Photos Library.photoslibrary")) &&
    !parts.some((part) => /claude|codex|anthropic|openai|opencode|kiro|copilot/i.test(part))
  );
};

/** What is in macOS's Applications folder: no installer here may put an app there or take one away. */
const applications = (): string =>
  platform === "darwin" ? readdirSync("/Applications").toSorted().join(", ") : "";

/** `paths` counted by their first three folders under `home`. */
function grouped(home: string, paths: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const key = `~/${relative(home, path).split(sep).slice(0, 3).join("/")}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => `${key} (${count})`).join(", ");
}

/** Within `path`, or `path` itself. */
const inside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}${sep}`);

/**
 * Each path under `root` that changed or was made at or after `since`: a file or link by its status
 * change time, which no program can set (some caches stamp times to come), and a folder when it
 * was made then. A folder that can't be read is named in `unread`.
 */
function changedSince(root: string, since: number, skip: readonly string[]) {
  const found: string[] = [];
  const unread: string[] = [];
  const walk = (folder: string): void => {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      unread.push(folder);
      return;
    }
    for (const name of names) {
      const path = join(folder, name);
      if (skip.some((each) => inside(path, each))) continue;
      let stat: Stats;
      try {
        stat = lstatSync(path);
      } catch {
        // Gone since the folder was read: nothing is left there.
        continue;
      }
      if (stat.isDirectory()) {
        if (stat.birthtimeMs >= since) found.push(path);
        walk(path);
      } else if (stat.ctimeMs >= since) found.push(path);
    }
  };
  walk(root);
  return { found, unread };
}

/**
 * The folders on this process's `PATH` outside the person's home, or in a folder the walk passes
 * by, that this account may write in, each with what it holds: every entry's kind, size, status
 * change time and a link's target.
 */
function writablePath(home: string, skip: readonly string[]): Map<string, string> {
  const held = new Map<string, string>();
  for (const folder of new Set((process.env.PATH ?? "").split(delimiter))) {
    if (
      !folder.startsWith("/") ||
      (inside(folder, home) && !skip.some((each) => inside(folder, each)))
    )
      continue;
    try {
      accessSync(folder, constants.W_OK);
    } catch {
      continue;
    }
    for (const name of readdirSync(folder).sort()) {
      const stat = lstatSync(join(folder, name));
      const target = stat.isSymbolicLink() ? ` → ${readlinkSync(join(folder, name))}` : "";
      held.set(join(folder, name), `${stat.mode} ${stat.size} ${stat.ctimeMs}${target}`);
    }
    held.set(folder, "a writable folder on PATH");
  }
  return held;
}

/** The version the engine's look read and kept for `agent`'s program, from its record. */
function keptVersion(home: string, agent: BotAgent): string | undefined {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const row = db
      .prepare("SELECT models_seen_json FROM subscription_state WHERE subscription_id = ?")
      .get(agent);
    const seen = row?.models_seen_json;
    if (typeof seen !== "string") return undefined;
    const version = (JSON.parse(seen) as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } finally {
    db.close();
  }
}

/**
 * Linux's lock as an install takes it, in a folder of this proof's own, with `sleep` for an
 * installer: taken once, refused with `LOCK_BUSY` while held, and held until its installer has
 * ended, also when `flock` itself was ended first. Then each answer `INSTALL_LOCKS` counts on.
 */
async function locking({ tool, flags, unsure, neverStarted }: InstallLock): Promise<void> {
  const lock = join(newFolder("lock"), "install.lock");
  const take = () => run(tool, [...flags, lock, BASH, "-c", "exit 0"]);
  hold((await take()).code === 0, "a free lock could not be taken");
  const holder = spawn(tool, [...flags, lock, BASH, "-c", "sleep 6; exit 0"], { stdio: "ignore" });
  const ended = new Promise((resolve) => holder.once("exit", resolve));
  await until("the lock's being held", 4_000, async () =>
    (await take()).code === LOCK_BUSY ? true : undefined,
  );
  holder.kill("SIGKILL");
  await ended;
  const after = (await take()).code;
  hold(after === LOCK_BUSY, `with flock ended and its installer running, the lock gave ${after}`);
  await until("the lock's release at its installer's end", 15_000, async () =>
    (await take()).code === 0 ? true : undefined,
  );
  proved(
    `${tool} ${flags.join(" ")} refuses a held lock with ${LOCK_BUSY}, and holds it until its installer has ended, also with flock itself ended first`,
  );

  const answers = async (what: string, wanted: number, started: boolean, args: string[]) => {
    const { code } = await run(tool, [...flags, ...args]);
    hold(code === wanted, `${tool} answered ${code} for ${what}`);
    hold(
      !unsure.includes(wanted) && neverStarted.includes(wanted) === !started,
      `the engine takes ${wanted}, ${tool}'s answer for ${what}, for something else`,
    );
    proved(`${tool} answers ${wanted} for ${what}`);
  };
  for (const [signal, number] of [
    ["TERM", 15],
    ["KILL", 9],
  ] as const)
    await answers(`a script ended by SIG${signal}`, 128 + number, true, [
      lock,
      BASH,
      "-c",
      `kill -${signal} $$`,
    ]);
  const closed = newFolder("closed");
  chmodSync(closed, 0o000);
  await answers("a lock file in a folder it may not read", 66, false, [
    join(closed, "install.lock"),
    BASH,
    "-c",
    "exit 0",
  ]);
  await answers("a lock file in a folder that isn't there", 66, false, [
    join(newFolder("missing"), "none", "install.lock"),
    BASH,
    "-c",
    "exit 0",
  ]);
  await answers("a bash that isn't there", 69, false, [
    lock,
    join(newFolder("no-bash"), "bash"),
    "-c",
    "exit 0",
  ]);
}

/** An answer to `agent.install`: its result, or why it failed. */
const installAnswer = (answer: Record<string, unknown>): string => {
  const value = answer.value as { result?: string; reason?: string } | undefined;
  return value?.result === "failed" ? String(value.reason) : String(value?.result ?? answer.reason);
};

/** One press of install: what this engine answered, and what its fetches got since the press. */
async function pressed({ owner: reached, fetched }: Running, agent: BotAgent): Promise<Asked> {
  fetched.hops = [];
  fetched.bytes = 0;
  const { hops } = fetched;
  try {
    const answer = await reached.call("agent.install", { agent }, INSTALL_WAIT_MS);
    return { answer: installAnswer(answer), hops };
  } catch (error) {
    throw new NotProven(answered({ answer: (error as Error).message, hops }));
  }
}

/**
 * The same of the service's engine, which gave `answer` before any installer was seen. It fetches
 * in a process of its own, so this is what the site answers this proof right after, asked as the
 * engine asks.
 */
async function ofTheService(agent: BotAgent, answer: string): Promise<Asked> {
  const { hops, get } = keptFetch();
  const after = (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  };
  // What it got is in `hops`, also when it failed.
  await fetchInstaller(INSTALLERS[agent]!, after, get).catch(() => {});
  return { answer, hops, after: true };
}

/** The starts of `agent`'s installs on record for `person`. */
const recordsOf = (person: string, agent: BotAgent) => {
  const spec = INSTALLERS[agent]!;
  return startRecord(dirname(installLockFile(INSTALL_LOCKS[platform]!, person, spec)), spec.starts);
};

/** Before another try: a start the failed download left would be set aside by it, and not be seen. */
function leftNoStart(person: string, agent: BotAgent): void {
  const left = recordsOf(person, agent).names().length;
  hold(left === 0, `the ${agent} download that failed left ${left} starts on record`);
}

/**
 * What `agent`'s program in the home of `person` prints first for its version, which is the fixed
 * one where the engine names one; undefined when it doesn't run.
 */
async function programRuns(person: string, agent: BotAgent): Promise<string | undefined> {
  const { program, version } = proven(agent);
  const ran = await run(join(person, program), ["--version"], 60_000, {
    ...process.env,
    HOME: person,
  });
  if (ran.code !== 0) return undefined;
  const says = firstLine(ran.stdout);
  hold(
    version === undefined || /\d+\.\d+\.\d+/.exec(says)?.[0] === version,
    `the installed ${agent} says ${says}, and the engine installs ${version}`,
  );
  return says;
}

/** Two engines, each with its own home, asked at the same moment to install for the same person. */
async function installingTwice(): Promise<void> {
  const startBoth = async () => {
    const person = realpathSync(newFolder("person"));
    const both = await Promise.all(
      ["one", "two"].map((name) => startAsTheApp(join(newFolder(name), "home"), [], person)),
    );
    return { person, both };
  };
  let { person, both } = await startBoth();
  for (const agent of KINDS) {
    const what = `two engines asked at once to install ${agent}`;
    let since = 0;
    const { asked, why } = await trying(what, async (attempt) => {
      if (attempt > 1) {
        leftNoStart(person, agent);
        // One of the two may have installed it: another try has a person and engines of its own.
        for (const each of both) await stop(each);
        ({ person, both } = await startBoth());
      }
      since = Date.now();
      return Promise.all(both.map((each) => pressed(each, agent)));
    });
    const answers = asked.map(({ answer }) => answer);
    const right = answers.toSorted().join(" ") === "busy installed";
    if (!right)
      for (const [n, { steps }] of both.entries())
        said(`${agent}, engine ${n + 1} after the press: ${timeline(steps, since)}`);
    hold(right, `${what} answered ${why}`);
    const version = await programRuns(person, agent);
    hold(version !== undefined, `${agent}, installed by one of two engines, does not run`);
    proved(
      `two engines asked at once to install ${agent} for one person: one installs it (${version}), the other says busy`,
    );
  }
  for (const each of both) await stop(each);
}

/**
 * An installer that ends with an error, a made-up one, and the maker's own on the second press: the
 * first leaves no start on record, so the second starts at once and installs.
 */
async function triedAgain(): Promise<void> {
  const person = realpathSync(newFolder("person"));
  const home = join(newFolder("again"), "home");
  let fails = true;
  const running = await startAsTheApp(home, [], person, (kept) => async (url, signal) => {
    if (!fails) return kept(url, signal);
    const body = (async function* () {
      yield Buffer.from("#!/bin/bash\nexit 1\n");
    })();
    return { status: 200, location: null, body, close: () => {} };
  });
  for (const agent of KINDS) {
    const before = installersOf(running.started).length;
    fails = true;
    const { answer: first } = await pressed(running, agent);
    hold(first === "installer-failed", `an installer that ended with an error answered ${first}`);
    const left = recordsOf(person, agent).names().length;
    hold(left === 0, `the ${agent} install that failed left ${left} starts on record`);
    fails = false;
    const { asked, why } = await trying(`the second press for ${agent}`, async (attempt) => {
      if (attempt > 1) leftNoStart(person, agent);
      return [await pressed(running, agent)];
    });
    const second = asked[0]!.answer;
    const version = await programRuns(person, agent);
    // Over every try: one whose download failed starts no installer.
    const starts = installersOf(running.started).length - before;
    hold(
      second === "installed" && version !== undefined && starts === 2,
      `the second press for ${agent} answered ${why}, after ${starts} starts`,
    );
    proved(
      `an installer of ${agent} that ends with an error leaves no start on record, and a second press starts it again: ${second} (${version})`,
    );
  }
  await stop(running);
}

/**
 * The control group of the installer that `home`'s engine runs, as a folder, once it is in a scope
 * of its own: known by the bash that runs its script, which `flock` starts only with the lock taken.
 */
function scopeOf(home: string): string | undefined {
  const installs = join(home, "installs") + sep;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const [program, script] = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (program !== BASH || !script?.startsWith(installs)) continue;
      const group = readFileSync(`/proc/${pid}/cgroup`, "utf8").trim().replace(/^0::/, "");
      if (group.endsWith(".scope")) return join("/sys/fs/cgroup", group);
    } catch {
      // One that ended meanwhile.
    }
  }
  return undefined;
}

/** How many programs the system has ended for want of memory under `group`, a control group. */
const endedForMemory = (group: string): number =>
  Number(/^oom_kill (\d+)$/m.exec(readFileSync(join(group, "memory.events"), "utf8"))?.[1]);

/**
 * The service's engine started again in the middle of each install, asked by a device. The
 * installer goes on, held still by its control group while the new engine is looked at: its row
 * says installing and a second press is busy; and, let go, it installs. Before that, one installer
 * ended for want of memory, under a unit without its `OOMPolicy` line: its engine runs on.
 */
async function restartedMidway(lockTool: InstallLock): Promise<void> {
  if (!scoped) {
    said("no user service manager answers here, so a restart during an install is not proven");
    return;
  }
  const person = realpathSync(newFolder("person"));
  const home = join(newFolder("restarted"), "home");
  // The person's home is made up, the unit's folder the one the user manager reads.
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  const env = { ...process.env, HOME: person, XDG_CONFIG_HOME: config };
  const engineFor = (...args: string[]) =>
    run(process.execPath, [BIN, ...args, "--home", home], 60_000, env);
  const made = await engineFor("service", "install");
  hold(made.code === 0, `service install failed: ${firstLine(made.stderr)}`);
  const portNow = async (): Promise<number> =>
    Number(
      /listens on 127\.0\.0\.1:(\d+)\./.exec(await serviceRunning(home, START_MS + 10_000))?.[1],
    );
  const { code } = JSON.parse((await engineFor("pair", "--here", "--json")).stdout) as {
    code: string;
  };
  let device = await owner(await portNow(), { pair: { code, name: "Proof runner" } });
  const credential = (device.welcome.device as { token: string }).token;
  await looked(device, RELEASED);

  const manager = async (...args: string[]): Promise<string> => {
    const ran = await run("systemctl", ["--user", ...args]);
    hold(ran.code === 0, `systemctl --user ${args.join(" ")} failed: ${firstLine(ran.stderr)}`);
    return ran.stdout.trim();
  };
  const startAgain = async (): Promise<void> => {
    device.close();
    // Past the unit's own limit on how often it starts: these are the proof's restarts.
    await run("systemctl", ["--user", "reset-failed", SYSTEMD_UNIT]);
    await manager("restart", SYSTEMD_UNIT);
    device = await owner(await portNow(), { credential });
    await looked(device, RELEASED);
  };
  /** Presses install, and the installer's scope once it runs in one. */
  const press = async (agent: BotAgent): Promise<{ scope: string; answer: Promise<string> }> => {
    type Pressed = Asked & { going?: { scope: string; answer: Promise<string> } };
    const what = `the install of ${agent} asked of the service`;
    const { asked, why } = await trying(what, async (attempt): Promise<Pressed[]> => {
      if (attempt > 1) leftNoStart(person, agent);
      let early: string | undefined;
      // Its answer is lost when its engine is started again: the race it is in ends with this run.
      const answer = device.call("agent.install", { agent }, INSTALL_WAIT_MS).then(installAnswer);
      answer.then(
        (each) => (early = each),
        () => {},
      );
      const seen = `the ${agent} installer's start in a scope of its own`;
      const probe = () => (early === undefined ? scopeOf(home) : null);
      const scope = await until(seen, 90_000, probe, 20).catch(async (error: Error) => {
        throw new NotProven(answered(await ofTheService(agent, error.message)));
      });
      if (scope === null) return [await ofTheService(agent, early!)];
      return [{ answer: "its installer started", going: { scope, answer } }];
    });
    const going = asked[0]!.going;
    hold(going !== undefined, `agent.install ${agent} answered ${why}, before it was seen`);
    return going;
  };
  const scripts = () => readdirSync(join(home, "installs"));

  const first = RELEASED[0]!;
  const unit = join(config, "systemd", "user", SYSTEMD_UNIT);
  const whole = readFileSync(unit, "utf8");
  const without = whole.replace("OOMPolicy=continue\n", "");
  hold(without !== whole, "the unit has no OOMPolicy line");
  writeFileSync(unit, without);
  await manager("daemon-reload");
  await startAgain();
  const policy = await manager("show", SYSTEMD_UNIT, "--property=OOMPolicy", "--value");
  hold(policy === "stop", `without its line, the unit's OOMPolicy is ${policy}`);
  const before = await servicePid();
  const small = await press(first);
  const parent = dirname(small.scope);
  const ended = endedForMemory(parent);
  // No memory for it at all: the system ends what runs there.
  writeFileSync(join(small.scope, "memory.max"), "0");
  const came = await small.answer;
  hold(came === "installer-failed", `an installer ended for want of memory answered ${came}`);
  hold(endedForMemory(parent) > ended, "the system ended no program for want of memory");
  // Longer than the unit waits before it starts an engine that has ended.
  await sleep(RESTART_MS + 2_000);
  const now = await servicePid();
  hold(now !== undefined && now === before, `the engine's pid was ${before}, and is ${now}`);
  proved(
    `the ${first} installer, ended for want of memory under a unit without OOMPolicy=continue: the engine runs on, and the press answers ${came}`,
  );
  writeFileSync(unit, whole);
  await manager("daemon-reload");
  await startAgain();

  for (const agent of KINDS) {
    if (!RELEASED.includes(agent)) {
      said(`the service runs a released engine, which doesn't offer ${agent}: not proven for it`);
      continue;
    }
    const lock = installLockFile(lockTool, person, INSTALLERS[agent]!);
    const records = recordsOf(person, agent);
    const { scope } = await press(agent);
    const still = (value: 0 | 1): Promise<true> => {
      writeFileSync(join(scope, "cgroup.freeze"), String(value));
      return until(
        `the ${agent} installer's being ${value ? "held still" : "let go"}`,
        10_000,
        () =>
          !existsSync(scope) ||
          readFileSync(join(scope, "cgroup.events"), "utf8").includes(`frozen ${value}`)
            ? true
            : undefined,
      );
    };
    await still(1);
    const script = scripts().join(", ");
    await startAgain();
    await until(`the ${agent} row's saying installing after the restart`, 20_000, () =>
      device.row(agent)?.installing ? true : undefined,
    );
    const held = await run(lockTool.tool, [...lockTool.flags, lock, "/usr/bin/true"]);
    hold(held.code === LOCK_BUSY, `after the restart the ${agent} lock answers ${held.code}`);
    const second = installAnswer(await device.call("agent.install", { agent }, 60_000));
    hold(second === "busy", `a second press for ${agent} after the restart answered ${second}`);
    const kept = scripts().join(", ");
    hold(kept === script, `the engine's folder held ${script}, and after the restart ${kept}`);
    hold(device.row(agent)?.installing, `the ${agent} row stopped saying installing by itself`);
    proved(
      `the engine started again in the middle of the install of ${agent}: the installer keeps its lock, the row says installing, and a second press is busy`,
    );
    await still(0);
    const row = await until(`the end of the install of ${agent}`, INSTALL_WAIT_MS, () => {
      const each = device.row(agent);
      if (each === undefined || each.installing || each.state === "looking") return undefined;
      // Until the look at its end, the row has the last one's.
      return each.state !== "not-found" || each.installUnfinished ? each : undefined;
    });
    const version = await programRuns(person, agent);
    hold(
      saysNoSignIn(agent, row) && !row.installUnfinished && version !== undefined,
      `after its install went on, the look says ${saidOf(row)} of ${agent}, whose program ${version === undefined ? "does not run" : `says ${version}`}`,
    );
    hold(records.names().length === 0, `the ${agent} install left its start on record`);
    hold(scripts().length === 0, `the ${agent} install left ${scripts().join(", ")}`);
    const next = installAnswer(await device.call("agent.install", { agent }, INSTALL_WAIT_MS));
    hold(next === "already", `the press after the install of ${agent} answered ${next}`);
    proved(
      `the install of ${agent} went on to its end: the row's look finds the program, which runs (${version}), and no start on record or script is left`,
    );
  }
  device.close();
  const removed = await engineFor("service", "uninstall");
  hold(removed.code === 0, `service uninstall failed: ${firstLine(removed.stderr)}`);
}

async function installing(home: string): Promise<void> {
  const person = homedir();
  for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "COPILOT_GITHUB_TOKEN"])
    hold(process.env[name] === undefined, `${name} is set, and no account may be here`);
  const running = await startAsTheApp(home, []);
  const { owner: reached, started } = running;
  for (const agent of KINDS) {
    hold(reached.row(agent)?.state === "not-found", `before any install, the look found ${agent}`);
  }
  proved(`before: the look finds no program for ${KINDS.join(" or ")}`);

  const lockTool = INSTALL_LOCKS[platform]!;
  for (const agent of KINDS) {
    const row = reached.row(agent)!;
    hold(row.canInstall, `the ${agent} row offers no install`);
    hold(
      row.installCommand === installLine(agent, platform),
      `the ${agent} row shows ${JSON.stringify(row.installCommand)}`,
    );
    const starts = row.canSignIn || row.signsInBy !== undefined;
    hold(
      starts === proven(agent).signIn,
      `the ${agent} row says ${starts ? "the engine starts its sign-in" : "the engine starts no sign-in"}`,
    );
  }
  if (platform === "linux") {
    const { tool, flags } = lockTool.scope!;
    const asked = await run(tool, [...flags, BASH, "-c", "exit 0"], 20_000, {
      ...{ HOME: person, PATH: installPath(person), XDG_RUNTIME_DIR: RUNTIME },
    });
    scoped = asked.code === 0;
    said(
      `${[tool, ...flags].join(" ")} answers ${asked.code}: an install here runs ${scoped ? "in" : "without"} a scope of its own`,
    );
    await locking(lockTool);
    await installingTwice();
    await triedAgain();
    await restartedMidway(lockTool);
  }

  // The checkout, the runner's tools, the runner itself and this job's temporary folder (which holds
  // the engine's own homes) are walked past: no installer writes in them.
  const skip = [
    process.env.GITHUB_WORKSPACE,
    process.env.RUNNER_TOOL_CACHE,
    process.env.RUNNER_TEMP,
    join(person, "actions-runner"),
    home,
  ].filter((each): each is string => each !== undefined && each !== "");
  for (const agent of KINDS) {
    const spec = INSTALLERS[agent]!;
    const lock = installLockFile(lockTool, person, spec);
    const taking = [...lockTool.flags, lock];
    /** The whole start before `/bin/bash`, the scope's first where there is one. */
    const wantedStart = [
      ...(scoped ? [lockTool.scope!.tool, ...lockTool.scope!.flags] : []),
      ...[lockTool.tool, ...taking],
    ];
    const since = Date.now() - 1_000;
    const before = installersOf(started).length;
    const profilesBefore = profiles(person);
    const pathBefore = writablePath(person, skip);
    const appsBefore = applications();
    // What is counted from here on is counted over every try.
    const { asked, why } = await trying(`agent.install ${agent}`, async (attempt) => {
      if (attempt > 1) leftNoStart(person, agent);
      return [await pressed(running, agent)];
    });
    const ended = Date.now();
    hold(asked[0]!.answer === "installed", `agent.install ${agent} answered ${why}`);
    hold(
      reached.shells.some((shell) => shell.find((each) => each.agent === agent)?.installing),
      `the ${agent} row never showed installing`,
    );
    const row = await until(`the ${agent} row's look after the install`, 30_000, () => {
      const now = reached.row(agent);
      return now !== undefined && !now.installing && now.state !== "looking" ? now : undefined;
    });
    hold(saysNoSignIn(agent, row), `after the install, the ${agent} row is ${saidOf(row)}`);
    const launches = installersOf(started).slice(before);
    const launch = launches[0];
    const script = launch?.args[wantedStart.length];
    const own = spec.args ?? [];
    const launched = [...wantedStart, BASH, script, ...own];
    hold(
      launches.length === 1 &&
        JSON.stringify([launch!.command, ...launch!.args]) === JSON.stringify(launched),
      `the install of ${agent} started ${JSON.stringify(launches.map((each) => [each.command, ...each.args]))}`,
    );
    // The language is the runner's; every other variable is one the engine names.
    const { LANG: _, ...given } = launch!.env ?? {};
    const wanted: Record<string, string> = {
      HOME: person,
      PATH: installPath(person),
      ...spec.env,
      ...(scoped && { XDG_RUNTIME_DIR: RUNTIME }),
    };
    const names = Object.keys({ ...given, ...wanted });
    hold(
      names.every((name) => given[name] === wanted[name]),
      `the install of ${agent} was given other variables: ${names.filter((name) => given[name] !== wanted[name]).join(", ")}`,
    );
    const terminal = await run(BASH, ["-c", ": < /dev/tty"]);
    hold(terminal.code !== 0, `the installer of ${agent} had a terminal`);
    const { child, refused } = launch!;
    hold(
      refused === undefined &&
        child.stdin === null &&
        child.stdout === null &&
        child.stderr === null,
      `the installer of ${agent} was given ${refused ?? "a pipe to the engine"}: ${JSON.stringify(launch!.stdio)}`,
    );
    const version = await programRuns(person, agent);
    hold(version !== undefined, `the installed ${agent} does not run`);
    proved(
      `agent.install ${agent}: installed by ${[...wantedStart, BASH, "<its script>", ...own].join(" ")}, with ${Object.entries(
        wanted,
      )
        .map(([name, value]) => `${name}=${value}`)
        .join(
          " ",
        )}, no input, a private file for its output and no terminal; the row showed installing, its look now finds the program, with no sign-in, and the program runs (${version})`,
    );
    const apps = applications();
    hold(apps === appsBefore, `the install of ${agent} changed Applications, now ${apps}`);
    if (platform === "darwin")
      proved(`the install of ${agent} put no app in Applications and took none away`);
    said(
      `the ${agent} installer is ${running.fetched.bytes} bytes; the engine takes up to ${INSTALLER_MAX_BYTES}`,
    );

    const profilesAfter = profiles(person);
    const touched = PROFILES.filter((name) => profilesBefore.get(name) !== profilesAfter.get(name));
    hold(
      touched.length === 0,
      `the install of ${agent} changed the shell profile ${touched.map((name) => `~/${name} (${profilesBefore.get(name) === "missing" ? "made" : "changed"})`).join(", ")}`,
    );
    proved(`the install of ${agent} made or changed none of ~/${PROFILES.join(", ~/")}`);

    const allowed = documented(agent, person);
    // An agent installed before is looked at meanwhile, and its program may still write its own files.
    const others = KINDS.slice(0, KINDS.indexOf(agent)).map((each) => {
      const { program, makes, home: own, unlisted } = proven(each);
      const paths = [program, ...makes, ...own, ...unlisted].map((path) => join(person, path));
      return { agent: each, paths };
    });
    const { found: changed, unread } = changedSince(person, since, skip);
    hold(
      unread.length === 0,
      `the walk of the person's home could not read ${unread.length} folders: ${unread
        .slice(0, 8)
        .map((path) => `~/${relative(person, path)}`)
        .join(", ")}`,
    );
    const pathAfter = writablePath(person, skip);
    const pathChanged = [...new Set([...pathBefore.keys(), ...pathAfter.keys()])].filter(
      (path) => pathBefore.get(path) !== pathAfter.get(path),
    );
    hold(
      pathChanged.length === 0,
      `the install of ${agent} changed the writable folders on PATH: ${pathChanged.slice(0, 8).join(", ")}`,
    );
    const pathFolders = [...pathBefore].filter(([, what]) => what === "a writable folder on PATH");
    proved(
      `the install of ${agent} changed nothing in the ${pathFolders.length} writable folders on PATH outside the walk: ${pathFolders.map(([path]) => path).join(", ") || "none"}`,
    );
    // A path in one of the installer's own, or a new folder that holds one.
    const placeOf = (path: string): string | undefined =>
      allowed.find((each) => inside(path, each)) ?? allowed.find((each) => inside(each, path));
    const meanwhile = changed.filter(
      (path) => placeOf(path) === undefined && maybeSystem(person, path),
    );
    if (meanwhile.length > 0) {
      said(
        `${meanwhile.length} paths in ~/Library outside LaunchAgents or in the photo library, named for neither agent, changed meanwhile, not counted as the installer's: ${grouped(person, meanwhile)}`,
      );
    }
    let left = changed.filter((path) => !meanwhile.includes(path));
    for (const other of others) {
      const theirs = left.filter(
        (path) =>
          placeOf(path) === undefined &&
          other.paths.some((each) => inside(path, each) || inside(each, path)),
      );
      if (theirs.length === 0) continue;
      said(
        `${theirs.length} paths of ${other.agent}'s own, installed before, changed meanwhile, not counted as the ${agent} installer's: ${grouped(person, theirs)}`,
      );
      left = left.filter((path) => !theirs.includes(path));
    }
    const unlisted = proven(agent).unlisted.map((path) => join(person, path));
    const named = left.filter(
      (path) =>
        placeOf(path) === undefined &&
        unlisted.some((each) => inside(path, each) || inside(each, path)),
    );
    if (named.length > 0) {
      said(
        `the install of ${agent} wrote ${named.length} paths its maker's pages do not list, under ${grouped(person, named)}`,
      );
    }
    const outside = left.filter((path) => placeOf(path) === undefined && !named.includes(path));
    const when = (path: string): string => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined) return `~/${relative(person, path)} (gone)`;
      const at = ((stat.isDirectory() ? stat.birthtimeMs : stat.ctimeMs) - since) / 1000;
      const holds = stat.isDirectory() ? `, holding ${readdirSync(path).length}` : "";
      return `~/${relative(person, path)} (${at.toFixed(1)} s in${holds})`;
    };
    hold(
      outside.length === 0,
      `the install of ${agent}, which ran ${((ended - since) / 1000).toFixed(1)} s, left ${outside.length} paths outside its own: ${outside.slice(0, 12).map(when).join(", ")}`,
    );
    const where = [
      ...new Set(
        left
          .filter((path) => !named.includes(path))
          .map((path) => `~/${relative(person, placeOf(path)!)}`),
      ),
    ];
    proved(
      `the install of ${agent} made or changed ${left.length - named.length} other files and folders in the person's home, walked whole but for ${skip.map((path) => (inside(path, person) ? `~/${relative(person, path)}` : path)).join(", ")}; all are under ${where.join(", ")}`,
    );

    const free = await run(lockTool.tool, [...taking, "/usr/bin/true"]);
    hold(free.code === 0, `the lock ${lock} is still held: ${lockTool.tool} exited ${free.code}`);
    const records = recordsOf(person, agent).names();
    hold(records.length === 0, `the install's start record is still there: ${records.length}`);
    const installs = join(home, "installs");
    const scripts = existsSync(installs) ? readdirSync(installs) : [];
    hold(scripts.length === 0, `the install left ${scripts.join(", ")} in the engine's home`);
    proved(`the ${agent} lock is released, its start record removed, and no script is left`);

    const again = await pressed(running, agent);
    hold(again.answer === "already", `a second agent.install ${agent} answered ${answered(again)}`);
    hold(
      installersOf(started).length === before + 1,
      `a second agent.install ${agent} started a program`,
    );
    proved(`a second agent.install ${agent} answers already and starts nothing`);
  }
  await stop(running);

  for (const agent of KINDS) {
    const version = keptVersion(home, agent);
    if (version !== undefined) {
      proved(`the engine's look read ${agent}'s version and kept it: ${version}`);
      continue;
    }
    // Only Claude Code's look reads one.
    hold(agent !== "claude", `the engine's look kept no version for ${agent}`);
    said(
      `the engine's look keeps no version for ${agent}; the installed program says ${await programRuns(person, agent)}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 3. A sign-in started and stopped.

/** What a call answers, where that is one of these words; anything else is never printed here. */
const ANSWERS = new Set([
  ...["started", "already", "stopped", "none", "failed", "not-found", "signing-in"],
  ...["could-not-start", "not-supported", "no-address", "device-off", "account-needed"],
  ...["no-key-store", "finished", "expired", "not-finished", "code-refused"],
]);
const wordOf = (answer: unknown): string =>
  typeof answer === "string" && ANSWERS.has(answer) ? answer : "something else";
const answerOf = ({ value }: Record<string, unknown>): string => {
  const { reason, result } = (value ?? {}) as { reason?: unknown; result?: unknown };
  return wordOf(reason ?? result);
};

/** One that goes by a page and a code: both come in the answer, and neither is printed here. */
async function signingInByCode(
  reached: Owner,
  agent: BotAgent,
  given: Readonly<Record<string, string>>,
): Promise<void> {
  const answer = await reached.call("agent.sign-in.away", { agent, ...given }, 60_000);
  const value = answer.value as Record<string, unknown> | undefined;
  if (platform === "linux" && value?.reason === "no-key-store") {
    proved(`agent.sign-in.away ${agent}: no key store is here, so no sign-in is started`);
    return;
  }
  hold(
    value?.result === "started" &&
      value.way === "device" &&
      String(value.url).startsWith("https://") &&
      /^\S+$/u.test(String(value.code ?? "")),
    `agent.sign-in.away ${agent} answered ${answerOf(answer)}`,
  );
  await until(`the ${agent} row showing its sign-in`, 10_000, () =>
    reached.row(agent)?.signingIn === true ? true : undefined,
  );
  proved(`agent.sign-in.away ${agent}: gives its page and a code, and the row shows it signing in`);
  const stopped = await reached.call("agent.sign-in.stop", { agent }, 30_000);
  hold(
    (stopped.value as { result?: string } | undefined)?.result === "stopped",
    `agent.sign-in.stop ${agent} answered ${answerOf(stopped)}`,
  );
  await until(`the ${agent} row's return`, 30_000, () =>
    reached.row(agent)?.signingIn === false ? true : undefined,
  );
  proved(`agent.sign-in.stop ${agent}: the row no longer shows it signing in`);
}

/**
 * Everyone can read a job's log, so while sign-ins run only the script's own words are printed:
 * what the engine writes to either output is looked through and never printed, and a failure that is
 * none of the script's own says only where in it, as its message could hold a program's words.
 */
async function signingIn(home: string): Promise<void> {
  const failing = (error: unknown): string => {
    const line = /clean-runner\.ts:(\d+)/u.exec(String((error as Error | undefined)?.stack))?.[1];
    return `the sign-ins' part failed${line === undefined ? "" : ` at line ${line} of its script`}`;
  };
  const wrote = [holdBack(process.stdout), holdBack(process.stderr)] as const;
  const before = print;
  print = wrote[0].print;
  const crashed = (error: unknown): void => {
    print(`not proven: ${failing(error)}`);
    process.exit(1);
  };
  process.on("uncaughtException", crashed);
  try {
    await signIns(home, () => wrote.map((each) => each.text()));
  } catch (error) {
    throw error instanceof NotProven ? error : new NotProven(failing(error));
  } finally {
    process.off("uncaughtException", crashed);
    print = before;
    for (const each of wrote) each.release();
  }
}

/** `wrote` gives what this process wrote to its output and its errors since it was asked. */
async function signIns(home: string, wrote: () => string[]): Promise<void> {
  const logged: string[] = [];
  const running = await startAsTheApp(home, [], undefined, undefined, (line) => logged.push(line));
  const { owner: reached, started } = running;
  /** Every app that never asks for a sign-in here, by who it is. */
  const others = new Map<string, Owner>();
  /** The device's name, which the record keeps: what looks for a sign-in's lines there finds it. */
  const name = `Proof ${randomBytes(8).toString("hex")}`;
  interface Printed {
    /** What must be nowhere, and how many lines are too short or common to be looked for. */
    hidden: string[];
    untold: number;
    lines: number;
    link: string | undefined;
    /** The call whose answer the link is in. */
    id: string;
  }
  const printed = new Map<"codex" | "claude", Printed>();
  const missing: string[] = [];
  try {
    others.set("the owner's other app", await running.another());
    const made = await reached.call("device.code.create", {}, 10_000);
    const code = (made.value as { code?: string } | undefined)?.code;
    hold(code !== undefined, "the engine gave no code for a device");
    others.set("a paired device", await owner(running.engine.port, { pair: { code, name } }));
    const apps = [reached, ...others.values()];
    /** What the engine had said before any sign-in: its own words. */
    const ownWords = [...apps.flatMap(({ texts }) => texts), ...logged, ...wrote()].join("\n");
    for (const agent of KINDS) {
      if (reached.row(agent)?.state === "not-found") {
        said(`no ${agent} program is on this runner, so no sign-in of it is started`);
        continue;
      }
      if (!proven(agent).signIn) {
        said(`the engine doesn't start ${agent}'s sign-in, so none is started here`);
        continue;
      }
      const { byCode } = proven(agent);
      if (byCode !== undefined) {
        await signingInByCode(reached, agent, byCode);
        continue;
      }
      if (agent !== "codex" && agent !== "claude") continue;
      const before = started.length;
      const answer = await reached.call("agent.sign-in", { agent }, 60_000);
      const value = (answer.value ?? {}) as Record<string, unknown>;
      hold(value.result === "started", `agent.sign-in ${agent} answered ${answerOf(answer)}`);
      const launches = started.slice(before);
      hold(launches.length === 1, `agent.sign-in ${agent} started ${launches.length} programs`);
      const { child, stdio, args, printed: outputs } = launches[0]!;
      const linesNow = () => linesOf(outputs.map((each) => Buffer.concat(each).toString()));
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      // Its two outputs are read for the link. Only Claude Code's page can end on a code to give it.
      const takesCode = agent === "claude";
      hold(
        JSON.stringify(stdio) === JSON.stringify([takesCode ? "pipe" : "ignore", "pipe", "pipe"]) &&
          (child.stdin !== null) === takesCode &&
          child.stdout !== null &&
          child.stderr !== null,
        `the ${agent} sign-in was started with other streams than it should have`,
      );
      hold(
        child.pid !== undefined && child.exitCode === null && child.signalCode === null,
        `the ${agent} sign-in had ended at once: ${child.exitCode ?? child.signalCode}`,
      );
      await until(`the ${agent} row showing its sign-in to every app`, 10_000, () =>
        apps.every((app) => app.row(agent)?.signingIn === true) ? true : undefined,
      );
      hold(
        child.exitCode === null && child.signalCode === null,
        `the ${agent} sign-in ended by itself: ${child.exitCode ?? child.signalCode}`,
      );
      proved(
        `agent.sign-in ${agent}: "${agent} ${args.join(" ")}" runs and the row shows it signing in; the engine reads its two outputs and ${takesCode ? "holds its input for a code" : "gives it no input"}`,
      );
      const link = typeof value.link === "string" ? value.link : undefined;
      const given = ["id", ...(link ? ["link"] : []), "result"];
      if (link && takesCode) given.push("takesCode");
      hold(
        Object.keys(answer).sort().join() === "id,ok,t,value" &&
          Object.keys(value).sort().join() === given.join(),
        `agent.sign-in ${agent} answered with other fields than it should`,
      );
      // Also while it waits: what is kept for a moment only would be gone at the end.
      const soFar = telling([...linesNow(), ...(link ? [link] : [])], ownWords);
      const inUse = filesHolding(home, soFar.hidden).length;
      hold(inUse === 0, `what ${agent} printed is in ${inUse} files of the engine's home`);

      const ended = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
      const stopped = await reached.call("agent.sign-in.stop", { agent }, 30_000);
      hold(
        stopped.ok === true && (stopped.value as { result?: string }).result === "stopped",
        `agent.sign-in.stop ${agent} answered ${answerOf(stopped)}`,
      );
      await Promise.race([
        ended,
        sleep(STOP_GRACE_MS * 2 + 5_000).then(() => {
          throw new NotProven(`the ${agent} sign-in was still running after its stop`);
        }),
      ]);
      // A program it started may hold its outputs: all it printed itself is in by then.
      await Promise.race([closed, sleep(STOP_GRACE_MS)]);
      const row = await until(`the ${agent} row's return`, 30_000, () => {
        const now = reached.row(agent);
        return now?.signingIn === false && now.state === "not-signed-in" ? now : undefined;
      });
      proved(
        `agent.sign-in.stop ${agent}: the program is gone (${child.signalCode ?? child.exitCode}), and the row is back to not signed in, its last sign-in ${wordOf(row.lastSignIn)}`,
      );

      const lines = linesNow();
      const { hidden } = telling([...lines, ...(link ? [link] : [])], ownWords);
      const { untold } = telling(lines, ownWords);
      printed.set(agent, { hidden, untold, lines: lines.length, link, id: String(answer.id) });
      if (link === undefined) {
        missing.push(`the ${agent} sign-in gives no link: ${whyNoLink(agent, lines)}`);
        continue;
      }
      const page = new URL(link);
      const wrong = notThePage(agent, page);
      hold(wrong === undefined, `the ${agent} sign-in's link ${wrong}`);
      hold(
        lines.some((line) => URL.parse(line.slice(line.indexOf("https://")))?.href === page.href),
        `the ${agent} sign-in's link is none it printed`,
      );
      proved(`the ${agent} sign-in gives its link, on its maker's sign-in page`);
    }
  } finally {
    for (const app of others.values()) app.close();
    await stop(running);
  }

  // The engine has ended. What was sent, logged and kept is all there.
  const record = join(home, "record.sqlite");
  hold(
    columnsHolding(record, [name]).length > 0 && filesHolding(home, [name]).length > 0,
    "the device's name isn't found in the engine's home, so nothing else would be",
  );
  const [output = "", errors = ""] = wrote();
  for (const [agent, { hidden, untold, lines, link, id }] of printed) {
    const asked = withoutLink(reached.texts, id, link);
    hold(asked !== undefined, `the answer to ${agent}'s sign-in isn't one answer with one link`);
    const sent = [
      ["the app that asked", asked] as const,
      ...[...others].map(([who, app]) => [who, app.texts] as const),
    ];
    for (const [who, texts] of sent)
      hold(!heldAcross(texts, hidden), `${who} was sent more that ${agent} printed`);
    hold(!heldAcross(logged, hidden), `the engine's log holds something ${agent} printed`);
    hold(heldIn(output, hidden) === 0, `the engine's output holds something ${agent} printed`);
    hold(heldIn(errors, hidden) === 0, `the engine's errors hold something ${agent} printed`);
    const files = filesHolding(home, hidden).length;
    const columns = columnsHolding(record, hidden).length;
    hold(
      files + columns === 0,
      `what ${agent} printed is in ${files} files of the engine's home and ${columns} columns of its record`,
    );
    proved(
      `the ${agent} sign-in printed ${lines} lines, ${untold} of them too short or common to look for; ${link === undefined ? "it gave no link" : "its link came once, in one answer to the app that asked"}; no other line, not the link again and no long value of an address's query is in the rest of the ${sent.map(([, texts]) => texts.length).join(", ")} frames sent to ${sent.map(([who]) => who).join(", ")}, in the engine's log, output or errors, or in its home's files and its record's columns`,
    );
  }
  if (missing.length > 0) throw new NotProven(missing.join("; "));
}

// ---------------------------------------------------------------------------------------------
// 4. The service.

const uid = process.getuid?.() ?? -1;
const target = `gui/${uid}/${SERVICE_LABEL}`;

/** The engine's pid as the system's own service manager says it; undefined when none runs. */
async function servicePid(): Promise<number | undefined> {
  if (platform === "darwin") {
    const printed = await run("launchctl", ["print", target]);
    const pid = Number(/^\s*pid = (\d+)\s*$/m.exec(printed.stdout)?.[1]);
    return pid > 0 ? pid : undefined;
  }
  const shown = await run("systemctl", [
    "--user",
    "show",
    SYSTEMD_UNIT,
    "--property=MainPID",
    "--value",
  ]);
  const pid = Number(shown.stdout.trim());
  return shown.code === 0 && pid > 0 ? pid : undefined;
}

/** `service status`, once it says the system runs the service and the engine answers. */
const serviceRunning = (home: string, ms: number) =>
  until("service status saying running, with the engine answering", ms, async () => {
    const status = await engineCommand("service", "status", "--home", home);
    return status.code === 0 &&
      status.stdout.includes("the system says it is running") &&
      /listens on 127\.0\.0\.1:\d+\./.test(status.stdout)
      ? status.stdout
      : undefined;
  });

/** Every file of `folder` but `left`, by its path from it: its kind, its mode, and its bytes' hash. */
function tree(folder: string, left: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const from = relative(folder, path);
      if (left.includes(from)) continue;
      const stat = lstatSync(path);
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isDirectory()) {
        found.set(from, `folder ${mode}`);
        walk(path);
      } else if (stat.isFile()) {
        const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
        found.set(from, `file ${mode} ${hash}`);
      } else found.set(from, `other ${mode}`);
    }
  };
  walk(folder);
  return found;
}

/** What a running engine changes in its home, as the page says: its record, its socket, its log. */
const CHANGED_BY_RUNNING = [
  "record.sqlite",
  "record.sqlite-wal",
  "record.sqlite-shm",
  "record.sqlite-journal",
  "control.sock",
  SERVICE_LOG,
  `${SERVICE_LOG}.1`,
];

async function service(): Promise<void> {
  const person = homedir();
  if (platform === "linux") {
    const manager = await run("systemctl", ["--user", "show-environment"]);
    if (manager.code !== 0) {
      said(
        `no user service manager answers here (${firstLine(manager.stderr)}), so the service is not proven on Linux`,
      );
      return;
    }
  }
  const home = join(newFolder("service"), "home");
  const config = process.env.XDG_CONFIG_HOME?.startsWith("/")
    ? process.env.XDG_CONFIG_HOME
    : join(person, ".config");
  const unit =
    platform === "darwin"
      ? join(person, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`)
      : join(config, "systemd", "user", SYSTEMD_UNIT);
  hold(!existsSync(unit), `${unit} was there before the install`);

  const installed = await engineCommand("service", "install", "--home", home);
  hold(installed.code === 0, `service install failed: ${firstLine(installed.stderr)}`);
  hold(existsSync(unit), `service install wrote no ${unit}`);
  proved(`service install: ${firstLine(installed.stdout)}`);

  const status = await serviceRunning(home, START_MS + 10_000);
  proved(`service status: ${status.trim().replace(/\n/g, " ")}`);
  const port = Number(/listens on 127\.0\.0\.1:(\d+)\./.exec(status)?.[1]);
  const code = pairPrinted(await engineCommand("pair", "--home", home, "--host", PAIR_HOST));
  (await pairDevice(port, code)).stop();
  proved("pair against the service prints a code a device pairs with");

  const pid = await servicePid();
  hold(pid !== undefined, "the system names no pid for the service");
  hold(
    !ours.has(pid) && pid !== process.pid,
    `the service's pid ${pid} is one this script started`,
  );
  const killed = Date.now();
  process.kill(pid, "SIGKILL");
  const again = await until(
    "the service's start after its engine was ended",
    RESTART_MS + START_MS,
    async () => {
      const now = await servicePid();
      return now !== undefined && now !== pid ? now : undefined;
    },
  );
  await serviceRunning(home, START_MS);
  proved(
    `the engine, ended by its pid ${pid}, was started again by the system as ${again} and answers, ${((Date.now() - killed) / 1000).toFixed(1)} s later`,
  );

  if (platform === "darwin") {
    // A unit there that the system has not loaded: what `launchctl print` answers, and the repair.
    const out = await run("launchctl", ["bootout", target]);
    hold(out.code === 0, `launchctl bootout failed: ${out.code} ${firstLine(out.stderr)}`);
    const unloaded = await run("launchctl", ["print", target]);
    said(
      `launchctl print of an unloaded service exits ${unloaded.code}: ${firstLine(unloaded.stderr || unloaded.stdout)}`,
    );
    const shown = await engineCommand("service", "status", "--home", home);
    hold(
      shown.stdout.includes("but the system has not loaded it"),
      `service status of an unloaded service said: ${firstLine(shown.stdout)}`,
    );
    const loaded = await engineCommand("service", "install", "--home", home);
    hold(
      loaded.code === 0 && loaded.stdout.includes("was not loaded; it is loaded now."),
      `service install of an unloaded service said: ${firstLine(loaded.stdout || loaded.stderr)}`,
    );
    await serviceRunning(home, START_MS + 10_000);
    proved("an unloaded service is said to be so, and service install loads it again");
  }

  const kept = tree(home, CHANGED_BY_RUNNING);
  const removed = await engineCommand("service", "uninstall", "--home", home);
  hold(removed.code === 0, `service uninstall failed: ${firstLine(removed.stderr)}`);
  hold(!existsSync(unit), `service uninstall left ${unit}`);
  if (platform === "darwin") {
    const missing = await run("launchctl", ["print", target]);
    said(
      `launchctl print of a missing service exits ${missing.code}: ${firstLine(missing.stderr || missing.stdout)}`,
    );
    hold(missing.code !== 0, "launchctl still prints the service after the uninstall");
  } else {
    const shown = await run("systemctl", [
      "--user",
      "show",
      SYSTEMD_UNIT,
      "--property=LoadState",
      "--property=ActiveState",
    ]);
    said(`systemctl --user show of the removed unit: ${shown.stdout.trim().replace(/\n/g, " ")}`);
    hold(
      /^ActiveState=inactive$/m.test(shown.stdout),
      "the unit is still active after the uninstall",
    );
  }
  hold((await servicePid()) === undefined, "the system still names a pid for the service");
  const asked = await engineCommand("status", "--home", home);
  hold(
    asked.code !== 0 && asked.stderr.includes("No engine is running"),
    `status after the uninstall said: ${firstLine(asked.stdout)}`,
  );
  const now = tree(home, CHANGED_BY_RUNNING);
  const differ = [...new Set([...kept.keys(), ...now.keys()])].filter(
    (path) => kept.get(path) !== now.get(path),
  );
  hold(differ.length === 0, `the uninstall changed the home's ${differ.join(", ")}`);
  proved(
    `service uninstall: the unit is gone, the service stopped, and the home's ${kept.size} other entries are byte for byte as they were (left out: ${CHANGED_BY_RUNNING.join(", ")})`,
  );

  // The page: the home is left as it is, with its record and its bots; the log is in the home.
  const recordPath = join(home, "record.sqlite");
  hold(existsSync(recordPath), "service uninstall removed the record");
  const db = new DatabaseSync(recordPath, { readOnly: true });
  let counts: string;
  try {
    const count = (table: string) =>
      Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
    counts = `${count("bots")} bots and ${count("tasks")} tasks`;
  } finally {
    db.close();
  }
  hold(existsSync(join(home, SERVICE_LOG)), `service uninstall removed ${SERVICE_LOG}`);
  proved(
    `after the uninstall the record opens read-only, with ${counts}, and ${SERVICE_LOG} is still there`,
  );
}

// ---------------------------------------------------------------------------------------------

/** Why this computer is not one the proof may run on; undefined on a GitHub-hosted runner. */
function notARunner(): string | undefined {
  const env = process.env;
  if (env.GITHUB_ACTIONS !== "true") return "not GitHub Actions";
  if (env.RUNNER_ENVIRONMENT !== "github-hosted") return "not a GitHub-hosted runner";
  const user = userInfo().username;
  if (user !== "runner") return "not the runner's own account";
  const homes = platform === "darwin" ? "/Users" : "/home";
  if (realpathSync(homedir()) !== join(homes, user)) return "not the runner's own home";
  return undefined;
}

async function main(): Promise<void> {
  if (platform !== "darwin" && platform !== "linux") {
    console.log(`This proof covers macOS and Linux; ${platform} is not proven here.`);
    return;
  }
  const refused = notARunner();
  if (refused !== undefined) {
    console.error(`refusing to run: ${refused}`);
    process.exitCode = 1;
    return;
  }
  // The engines this process starts offer every agent; the program's own (`bin.ts`), the released.
  offerUnreleased(true);
  try {
    await withNoApp();
    const home = join(newFolder("agents"), "home");
    await installing(home);
    await signingIn(home);
    await service();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.log(`not proven: ${why}`);
    if (!(error instanceof NotProven) && error instanceof Error) console.log(error.stack);
    process.exitCode = 1;
  }
}

await main();
process.exit();
