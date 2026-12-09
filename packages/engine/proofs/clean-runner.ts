// The engine against the real programs, on a computer that is thrown away after one run: a
// GitHub-hosted runner, and nowhere else. It refuses any other computer before it does anything.
// `.github/workflows/engine-proofs.yml` runs it on macOS and Linux:
//
// 1. `serve`, `status`, `pair`, a device paired with the code, `sharing off`, `serve` stopped.
// 2. On macOS, each agent's program installed by the engine's own install; on Linux, the row's
//    command and the install's plain refusal.
// 3. Each agent's own sign-in started and stopped, where its program is there.
// 4. `service install`, `status`, `pair`, the engine ended by its pid and started again by the
//    system, and `service uninstall`.
//
// Each step prints one line saying what it proved; the first that does not hold ends the run with
// one line saying why, and a failing exit. No secret, code or token is ever printed.
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  type EngineClient,
  type EngineSocket,
} from "../../engine-client/src/index.ts";
import {
  httpsGet,
  INSTALLER_MAX_BYTES,
  INSTALLERS,
  installLockFile,
  installPath,
  LOCKF,
  startRecord,
  type InstallerGet,
} from "../src/agents/install.ts";
import { installLine } from "../src/agents/installers.ts";
import { setUpStarter, STOP_GRACE_MS } from "../src/agents/setup.ts";
import { realEngineOptions } from "../src/real.ts";
import { SERVICE_LABEL, SERVICE_LOG, SYSTEMD_UNIT } from "../src/service.ts";
import { startEngine, type Engine } from "../src/start.ts";
import { AGENTS, ENGINE_PROTOCOL, type BotAgent, type ShellAgent } from "../src/wire/frames.ts";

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

const proved = (line: string): void => console.log(`proved: ${line}`);
const said = (line: string): void => console.log(`seen: ${line}`);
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
function run(command: string, args: readonly string[], ms = 60_000): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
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
  hold(
    link === `clawtrate://pair?host=${PAIR_HOST}&code=${code}`,
    "pair's link does not carry its host and its code",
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

interface Started {
  command: string;
  args: readonly string[];
  stdio: SpawnOptions["stdio"];
  env: SpawnOptions["env"];
  child: ChildProcess;
}

/** Node's own `spawn`, with each start the engine made kept: the engine's own record of it. */
const keeping = (started: Started[]): typeof spawn =>
  ((command: string, args: readonly string[], options: SpawnOptions) => {
    const child = spawn(command, [...args], options);
    started.push({ command, args: [...args], stdio: options.stdio, env: options.env, child });
    return child;
  }) as unknown as typeof spawn;

interface Owner {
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

async function owner(port: number, secret: string): Promise<Owner> {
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
  socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: secret }));
  hold((await welcomed).t === "welcome", "the engine refused its owner");
  socket.send(JSON.stringify({ t: "follow", stream: "shell" }));
  let next = 0;
  return {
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

/** Each answer the installers' fetch got, as `host status [→ host]`: never a body. */
const hops: string[] = [];
/** How many bytes the body of the fetch's last complete answer held. */
const fetched = { bytes: 0 };

/** The engine's own fetch, its default, with each answer's status, redirect and size kept. */
const keptGet: InstallerGet = async (url, signal) => {
  const answer = await httpsGet(url, signal).catch((error: unknown) => {
    hops.push(`${url.host} ${(error as NodeJS.ErrnoException).code ?? "failed"}`);
    throw error;
  });
  const to = answer.location === null ? "" : ` → ${new URL(answer.location, url).host}`;
  hops.push(`${url.host} ${answer.status}${to}`);
  const { body } = answer;
  async function* counted(): AsyncIterable<Uint8Array> {
    let bytes = 0;
    for await (const part of body) {
      bytes += part.byteLength;
      yield part;
    }
    fetched.bytes = bytes;
  }
  return { ...answer, body: counted() };
};

interface Running {
  engine: Engine;
  owner: Owner;
  started: Started[];
}

/** The engine with the real options and the set-up the desktop's launch passes, and its owner. */
async function startAsTheApp(home: string, started: Started[]): Promise<Running> {
  const secret = randomBytes(32).toString("base64url");
  const engine = await startEngine({
    home,
    ownerSecret: secret,
    ...realEngineOptions(process.env),
    setUp: { home: homedir(), start: setUpStarter(keeping(started)), fetch: keptGet },
  });
  const reached = await owner(engine.port, secret);
  // The first follow looks at each agent; the shell shows `looking` until it ends.
  await until("the first look at each agent", 60_000, () =>
    AGENTS.every((agent) => {
      const state = reached.row(agent)?.state;
      return state !== undefined && state !== "looking";
    })
      ? true
      : undefined,
  );
  return { engine, owner: reached, started };
}

async function stop({ engine, owner: reached }: Running): Promise<void> {
  reached.close();
  await engine.close();
}

// ---------------------------------------------------------------------------------------------
// 2. Installing an agent's program.

/**
 * The folders named for an agent's program that it writes as it installs, though its maker's
 * pages do not list them: allowed, and named on a line of their own.
 */
const UNLISTED: Readonly<Record<BotAgent, readonly string[]>> = {
  claude: [".cache/claude", ".local/state/claude"],
  codex: [],
};

/** The paths under the person's home each installer documents as its own, and the shared lock's. */
function documented(agent: BotAgent, home: string): string[] {
  const own =
    agent === "claude"
      ? [".local/bin/claude", ".local/share/claude", ".claude", ".claude.json"]
      : [".local/bin/codex", ".local/bin/codex-code-mode-host", ".codex"];
  const lock = installLockFile(home, INSTALLERS[agent]);
  return [
    ...own.map((path) => join(home, path)),
    lock,
    join(dirname(lock), INSTALLERS[agent].starts),
  ];
}

/** Each program's own home, which its program writes whenever it runs, as a look runs it. */
const OWN_HOME: Readonly<Record<BotAgent, readonly string[]>> = {
  claude: [".claude", ".claude.json"],
  codex: [".codex"],
};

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

/** The names of Apple's own preference files in the person's Library, as they are now. */
const applePreferences = (home: string): Set<string> => {
  const folder = join(home, "Library", "Preferences");
  return new Set(
    existsSync(folder)
      ? readdirSync(folder).filter((name) => /^com\.apple\..*\.plist$/.test(name))
      : [],
  );
};

/**
 * Whether `path` is one of Apple's own preference files that was already there before the
 * install: the system's preferences program rewrites those whatever the job does. A new file in
 * `Preferences`, and anything below it, is never one.
 */
const rewrittenPreference = (home: string, before: Set<string>, path: string): boolean => {
  const parts = relative(home, path).split(sep);
  return (
    parts.length === 3 &&
    parts[0] === "Library" &&
    parts[1] === "Preferences" &&
    before.has(parts[2]!) &&
    lstatSync(path, { throwIfNoEntry: false })?.isFile() !== false
  );
};

/**
 * The folders of the person's Library the system's own programs wrote in, whatever the job did,
 * while the installs ran on the green runs: caches, containers, stores and logs of Apple's own
 * programs. Never `LaunchAgents`, `Preferences` or `Application Support`.
 */
const systemOwn = (home: string, path: string): boolean => {
  const [library, folder, next = ""] = relative(home, path).split(sep);
  if (library !== "Library" || folder === undefined) return false;
  if (["Biome", "HomeKit", "Safari", "Suggestions", "homeenergyd"].includes(folder)) return true;
  if (folder === "Caches" && (next === "CloudKit" || next.startsWith("com.apple."))) return true;
  if (["Containers", "HTTPStorages", "Logs"].includes(folder)) return next.startsWith("com.apple.");
  return folder === "Group Containers" && next.startsWith("group.com.apple.");
};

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

async function installing(home: string): Promise<void> {
  const person = homedir();
  const running = await startAsTheApp(home, []);
  const { owner: reached, started } = running;
  for (const agent of AGENTS) {
    hold(reached.row(agent)?.state === "not-found", `before any install, the look found ${agent}`);
  }
  proved(`before: the look finds no program for ${AGENTS.join(" or ")}`);

  if (platform === "linux") {
    for (const agent of AGENTS) {
      const row = reached.row(agent)!;
      hold(row.canInstall === false, `the ${agent} row offers an install on Linux`);
      hold(
        row.installCommand === installLine(agent, "linux"),
        `the ${agent} row shows ${JSON.stringify(row.installCommand)}`,
      );
      const answer = await reached.call("agent.install", { agent }, 30_000);
      const value = answer.value as { result?: string; reason?: string } | undefined;
      hold(
        answer.ok === true && value?.result === "failed" && value.reason === "not-supported",
        `agent.install ${agent} on Linux answered ${JSON.stringify(answer)}`,
      );
      hold(started.length === 0, "an install on Linux started a program");
      proved(
        `Linux: the ${agent} row shows "${row.installCommand}", and agent.install answers not-supported, starting nothing`,
      );
    }
    await stop(running);
    return;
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
  for (const agent of AGENTS) {
    const spec = INSTALLERS[agent];
    const lock = installLockFile(person, spec);
    const since = Date.now() - 1_000;
    const before = started.length;
    const profilesBefore = profiles(person);
    const preferencesBefore = applePreferences(person);
    const pathBefore = writablePath(person, skip);
    hops.length = 0;
    fetched.bytes = 0;
    const answer = await reached.call("agent.install", { agent }, INSTALL_WAIT_MS);
    const ended = Date.now();
    const value = answer.value as { result?: string; reason?: string } | undefined;
    hold(
      answer.ok === true && value?.result === "installed",
      `agent.install ${agent} answered ${JSON.stringify(answer.value ?? answer.reason)}; its fetch got ${hops.join(", ") || "no answer"}`,
    );
    hold(
      reached.shells.some((shell) => shell.find((each) => each.agent === agent)?.installing),
      `the ${agent} row never showed installing`,
    );
    const row = await until(`the ${agent} row's look after the install`, 30_000, () => {
      const now = reached.row(agent);
      return now !== undefined && !now.installing && now.state !== "looking" ? now : undefined;
    });
    hold(row.state === "not-signed-in", `after the install, the ${agent} row is ${row.state}`);
    const launches = started.slice(before);
    hold(
      launches.length === 1 &&
        launches[0]!.command === LOCKF &&
        launches[0]!.args.slice(0, 5).join(" ") === `-k -s -t 0 ${lock}` &&
        launches[0]!.env?.PATH === installPath(person),
      `the install of ${agent} started ${JSON.stringify(launches.map((each) => [each.command, ...each.args]))}`,
    );
    proved(
      `agent.install ${agent}: installed by ${launches[0]!.command} ${launches[0]!.args.slice(0, 5).join(" ")} /bin/bash <its script>, with PATH=${launches[0]!.env?.PATH}; the row showed installing, and its look now finds the program, not signed in`,
    );
    said(
      `the ${agent} installer is ${fetched.bytes} bytes; the engine takes up to ${INSTALLER_MAX_BYTES}`,
    );

    const profilesAfter = profiles(person);
    const touched = PROFILES.filter((name) => profilesBefore.get(name) !== profilesAfter.get(name));
    hold(
      touched.length === 0,
      `the install of ${agent} changed the shell profile ${touched.map((name) => `~/${name} (${profilesBefore.get(name) === "missing" ? "made" : "changed"})`).join(", ")}`,
    );
    proved(`the install of ${agent} made or changed none of ~/${PROFILES.join(", ~/")}`);

    // An agent installed before is looked at meanwhile, and its program writes its own home.
    const earlier = AGENTS.slice(0, AGENTS.indexOf(agent)).flatMap((each) =>
      OWN_HOME[each].map((path) => join(person, path)),
    );
    const allowed = [...documented(agent, person), ...earlier];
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
    const meanwhile = changed.filter((path) => systemOwn(person, path));
    if (meanwhile.length > 0) {
      said(
        `${meanwhile.length} files of the system's own changed meanwhile, under ${grouped(person, meanwhile)}`,
      );
    }
    const rewritten = changed.filter((path) =>
      rewrittenPreference(person, preferencesBefore, path),
    );
    if (rewritten.length > 0) {
      said(
        `${rewritten.length} of Apple's own preference files, there before the install, were rewritten meanwhile: ${rewritten.map((path) => relative(join(person, "Library", "Preferences"), path)).join(", ")}`,
      );
    }
    const left = changed.filter((path) => !meanwhile.includes(path) && !rewritten.includes(path));
    // A path in one of the installer's own, or a new folder that holds one.
    const placeOf = (path: string): string | undefined =>
      allowed.find((each) => inside(path, each)) ?? allowed.find((each) => inside(each, path));
    const unlisted = UNLISTED[agent].map((path) => join(person, path));
    const named = left.filter(
      (path) => placeOf(path) === undefined && unlisted.some((each) => inside(path, each)),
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

    const free = await run(LOCKF, ["-k", "-s", "-t", "0", lock, "/usr/bin/true"]);
    hold(free.code === 0, `the lock ${lock} is still held: lockf exited ${free.code}`);
    const records = startRecord(dirname(lock), spec.starts).names();
    hold(records.length === 0, `the install's start record is still there: ${records.length}`);
    const installs = join(home, "installs");
    const scripts = existsSync(installs) ? readdirSync(installs) : [];
    hold(scripts.length === 0, `the install left ${scripts.join(", ")} in the engine's home`);
    proved(`the ${agent} lock is released, its start record removed, and no script is left`);

    const again = await reached.call("agent.install", { agent }, 60_000);
    hold(
      again.ok === true && (again.value as { result?: string }).result === "already",
      `a second agent.install ${agent} answered ${JSON.stringify(again.value ?? again.reason)}`,
    );
    hold(started.length === before + 1, `a second agent.install ${agent} started a program`);
    proved(`a second agent.install ${agent} answers already and starts nothing`);
  }
  await stop(running);

  for (const agent of AGENTS) {
    const version = keptVersion(home, agent);
    if (version !== undefined) {
      proved(`the engine's look read ${agent}'s version and kept it: ${version}`);
      continue;
    }
    // Codex's look is over `app-server`, which gives no version; every other look reads one.
    hold(agent === "codex", `the engine's look kept no version for ${agent}`);
    const own = await run(join(person, ".local", "bin", agent), ["--version"]);
    hold(own.code === 0, `the installed ${agent} does not run: ${firstLine(own.stderr)}`);
    said(
      `the engine's look keeps no version for ${agent}; the installed program says ${firstLine(own.stdout)}`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 3. A sign-in started and stopped.

async function signingIn(home: string): Promise<void> {
  const running = await startAsTheApp(home, []);
  const { owner: reached, started } = running;
  try {
    for (const agent of AGENTS) {
      if (reached.row(agent)?.state === "not-found") {
        said(`no ${agent} program is on this runner, so no sign-in of it is started`);
        continue;
      }
      const before = started.length;
      const answer = await reached.call("agent.sign-in", { agent }, 60_000);
      hold(
        answer.ok === true && (answer.value as { result?: string }).result === "started",
        `agent.sign-in ${agent} answered ${JSON.stringify(answer.value ?? answer.reason)}`,
      );
      const launches = started.slice(before);
      hold(launches.length === 1, `agent.sign-in ${agent} started ${launches.length} programs`);
      const { child, stdio, args } = launches[0]!;
      hold(
        JSON.stringify(stdio) === JSON.stringify(["ignore", "ignore", "ignore"]) &&
          child.stdin === null &&
          child.stdout === null &&
          child.stderr === null,
        `the ${agent} sign-in was started with ${JSON.stringify(stdio)}`,
      );
      hold(
        child.pid !== undefined && child.exitCode === null && child.signalCode === null,
        `the ${agent} sign-in had ended at once: ${child.exitCode ?? child.signalCode}`,
      );
      await until(`the ${agent} row showing its sign-in`, 10_000, () =>
        reached.row(agent)?.signingIn === true ? true : undefined,
      );
      hold(
        child.exitCode === null && child.signalCode === null,
        `the ${agent} sign-in ended by itself: ${child.exitCode ?? child.signalCode}`,
      );
      proved(
        `agent.sign-in ${agent}: "${agent} ${args.join(" ")}" runs and the row shows it signing in; the engine started it with its three streams ignored and holds none of them, so nothing it prints can reach the engine`,
      );

      const ended = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
      const stopped = await reached.call("agent.sign-in.stop", { agent }, 30_000);
      hold(
        stopped.ok === true && (stopped.value as { result?: string }).result === "stopped",
        `agent.sign-in.stop ${agent} answered ${JSON.stringify(stopped.value ?? stopped.reason)}`,
      );
      await Promise.race([
        ended,
        sleep(STOP_GRACE_MS * 2 + 5_000).then(() => {
          throw new NotProven(`the ${agent} sign-in was still running after its stop`);
        }),
      ]);
      const row = await until(`the ${agent} row's return`, 30_000, () => {
        const now = reached.row(agent);
        return now?.signingIn === false && now.state === "not-signed-in" ? now : undefined;
      });
      proved(
        `agent.sign-in.stop ${agent}: the program is gone (${child.signalCode ?? child.exitCode}), and the row is back to not signed in, its last sign-in ${row.lastSignIn}`,
      );
    }
  } finally {
    await stop(running);
  }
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
