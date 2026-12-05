// Paths, ports and the one guarded way to run the OpenClaw CLI against the
// development profile. Every `openclaw` subprocess in this repo goes through an
// `OpenclawRunner`, which checks the state folder first (state-guard.ts) and
// always passes `--dev` and a scrubbed environment.

import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
  type StdioOptions,
} from "node:child_process";
import type { Writable } from "node:stream";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { OPENCLAW_VERSION, openclawProgram, type Program } from "./pinned.ts";
import type { OpenclawVersion } from "./versions.ts";
import {
  DEFAULT_GATEWAY_PORT,
  DEFAULT_PROVIDER_PORT,
  profileArgs,
  profileFor,
  runDirFor,
  stateDirFor,
  validateInstanceName,
} from "./instance.ts";
import { scriptedNodeDir } from "./scripted-node.ts";
import {
  processIdentity,
  readMarker,
  readRunRecord,
  spawnRefusal,
  type Identify,
} from "./state-guard.ts";

/** The default instance's ports. Named instances record their own. */
export const GATEWAY_PORT = DEFAULT_GATEWAY_PORT;
export const PROVIDER_PORT = DEFAULT_PROVIDER_PORT;
export const PROVIDER_ID = "scripted";
export const IOS_STREAM_HOLD_FILE = "ios-stream-hold";
export const MODEL_ID = "dev-1";
export const MODEL_REF = `${PROVIDER_ID}/${MODEL_ID}`;

/** OpenClaw's own location for the `--dev` profile under a given home. */
export function devStateDir(home: string = homedir()): string {
  return stateDirFor(null, home);
}

const TOOL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The checkout this tool belongs to. Recorded in markers, never committed. */
export const CHECKOUT_DIR = realpathSync(join(TOOL_DIR, "../.."));
/** Run state for processes this tool started (PIDs, logs). Git-ignored. */
export const RUN_DIR = join(TOOL_DIR, ".run");

/**
 * The state folder must be the instance's own folder directly under the home:
 * `~/.openclaw-dev` or `~/.openclaw-clawtrate-dev-<name>`. Nothing else.
 */
export function assertInstanceStateDir(
  path: string,
  instance: string | null,
  home: string = homedir(),
): void {
  if (instance !== null) validateInstanceName(instance);
  if (path !== stateDirFor(instance, home) || dirname(path) !== home) {
    const expected = instance === null ? "~/.openclaw-dev" : `~/.openclaw-${profileFor(instance)}`;
    throw new Error(`refusing to use ${path}: this instance lives only in ${expected}`);
  }
}

/** The hosted T3 Code check's own instance (t3-code-hosted.ts). */
export const HOSTED_T3_INSTANCE = "t3-hosted";

/** A GitHub-hosted Linux runner: the only place the hosted T3 Code check runs. */
export function onHostedRunner(): boolean {
  return (
    process.platform === "linux" &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted"
  );
}

/**
 * An instance that may trust a check's own HTTPS name (`--ios-t3-proof-ca`): the iPhone check's,
 * or the hosted T3 Code check's, and that one only on a GitHub-hosted runner.
 */
export function mayTrustCheckName(instance: string | null): boolean {
  return (
    instance?.startsWith("ios-") === true || (instance === HOSTED_T3_INSTANCE && onHostedRunner())
  );
}

/** Variables passed through from the caller's shell. Everything else is dropped. */
export const PASSTHROUGH_ENV = ["TMPDIR", "LANG", "LC_ALL", "TZ", "USER"] as const;

/**
 * The computer's own program folders: the only part of its `PATH` a gateway gets (#933). OpenClaw
 * asks an agent tool it finds on `PATH` for its sign-in, so a folder a person installs tools into
 * (`~/.local/bin`, Homebrew's) never reaches a gateway, nor anything the gateway starts.
 */
export const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] as const;

/**
 * Set for the gateway and every OpenClaw command, and so inherited by all they start. OpenClaw's
 * `ensureOpenClawCliOnPath` (gateway start, every CLI command, the node host, the ACP client)
 * otherwise appends Homebrew's folders, `~/.local/bin`, `~/.npm-global/bin`, pnpm's, bun's and
 * yarn's to the `PATH` it was given; with this set it changes nothing (#933).
 */
export const PATH_BOOTSTRAPPED_ENV = "OPENCLAW_PATH_BOOTSTRAPPED";

/**
 * Every agent tool OpenClaw runs or looks for by name (`claude`, `codex`, `gemini`), and the
 * programs of the coding-agent harnesses it can start. Each gets a stand-in that fails, first on a
 * gateway's `PATH`, so a lookup by name never goes on to a folder of the person's.
 */
export const AGENT_TOOLS = [
  "agent",
  "claude",
  "codex",
  "copilot",
  "cursor-agent",
  "droid",
  "gemini",
  "grok",
  "kimi",
  "kiro-cli",
  "opencode",
  "qwen",
] as const;

/** What each of those stand-ins does: fail at once, printing nothing. */
export const STAND_IN_SCRIPT = "#!/bin/sh\nexit 1\n";

/** The folder of those stand-ins this tool makes, beside the Node link folders. */
export const AGENT_STAND_INS_DIR = join(RUN_DIR, "path", "agent-tools");

/**
 * The one way a folder of the caller's reaches a gateway's `PATH`: a test's stand-in programs. It
 * must be a folder inside the computer's temporary folder.
 */
export const STAND_INS_ENV = "DEV_GATEWAY_STAND_INS";

/**
 * The development gateway runs on macOS and Linux. Its `PATH`, its stand-ins and the gate it starts
 * every process through are POSIX, and nothing on Windows uses it (#933).
 */
export function refuseWindows(platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32")
    throw new Error("The development gateway runs on macOS and Linux only, not on Windows.");
}

/** A folder that goes on a gateway's `PATH`, refused if a colon would split it into two. */
function pathEntry(dir: string, what: string): string {
  if (dir.includes(":"))
    throw new Error(`${what} can't go on a PATH: its name has a colon (${dir})`);
  return dir;
}

/** The stand-ins folder a test asked for, checked; or null. */
export function standInsDir(source: NodeJS.ProcessEnv): string | null {
  const asked = source[STAND_INS_ENV];
  if (!asked) return null;
  const dir = realpathSync(resolve(asked));
  const temp = realpathSync(tmpdir());
  if (!dir.startsWith(temp + sep) || !statSync(dir).isDirectory())
    throw new Error(`${STAND_INS_ENV} must name a folder inside ${temp}`);
  return pathEntry(dir, `The ${STAND_INS_ENV} folder`);
}

/**
 * A folder holding one link, `node`, to the Node a gateway runs on: for a program that finds Node
 * by name, without the rest of the folder Node is installed in.
 */
export function nodeLinkDir(node: string, root: string = RUN_DIR): string {
  const target = realpathSync(node);
  const dir = join(root, "path", createHash("sha256").update(target).digest("hex").slice(0, 12));
  const link = join(dir, "node");
  mkdirSync(dir, { recursive: true });
  let current: string | null = null;
  try {
    current = readlinkSync(link);
  } catch {
    // No link yet.
  }
  if (current !== target) {
    // Made under a name of its own, then renamed over `node`: two starts at once both end with
    // the link, since every link in this folder names the same Node.
    const made = join(dir, `node.${process.pid}.${randomBytes(4).toString("hex")}`);
    symlinkSync(target, made);
    renameSync(made, link);
  }
  return dir;
}

/**
 * Puts this tool's agent stand-ins (`AGENT_TOOLS`) in `root`, each written under a name of its own
 * and renamed into place, so two starts at once both end with all of them. Returns the folder.
 */
export function agentStandInsDir(root: string = AGENT_STAND_INS_DIR): string {
  mkdirSync(root, { recursive: true });
  for (const name of AGENT_TOOLS) {
    const file = join(root, name);
    try {
      if (readFileSync(file, "utf8") === STAND_IN_SCRIPT && statSync(file).mode & 0o100) continue;
    } catch {
      // Not there yet.
    }
    const made = join(root, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}`);
    writeFileSync(made, STAND_IN_SCRIPT);
    chmodSync(made, 0o755);
    renameSync(made, file);
  }
  return root;
}

/**
 * A gateway's `PATH`: a test's stand-ins, this tool's agent stand-ins, the instance's `npm` when its
 * start asked for one, the folder with its Node, the system's folders.
 */
export function gatewayPath(
  source: NodeJS.ProcessEnv,
  nodeDir: string | null = null,
  agentStandIns: string | null = null,
  npmDir: string | null = null,
): string {
  const tools =
    agentStandIns === null ? null : pathEntry(agentStandIns, "The folder of agent stand-ins");
  const npm = npmDir === null ? null : pathEntry(npmDir, "The folder with the gateway's npm");
  const node = nodeDir === null ? null : pathEntry(nodeDir, "The folder with the gateway's Node");
  return [standInsDir(source), tools, npm, node, ...SYSTEM_PATH].filter(Boolean).join(":");
}

/**
 * The folder in an instance's state that holds one link, `npm`, to the npm beside the Node its
 * gateway runs on: `plugins.install` runs `npm` by name on both versions. Only a start with
 * `--with-npm` or `--install-plugin` makes it, and `reset` removes it with the state.
 */
export const npmDirIn = (stateDir: string) => join(stateDir, "npm-path");

/** Makes `npmDirIn(stateDir)` for the gateway's Node `node`; returns the folder. */
export function giveNpm(stateDir: string, node: string): string {
  const npm = join(dirname(realpathSync(node)), "npm");
  if (!existsSync(npm)) throw new Error(`No npm beside the gateway's Node (${npm})`);
  const dir = npmDirIn(stateDir);
  mkdirSync(dir, { recursive: true });
  symlinkSync(npm, join(dir, "npm"));
  return dir;
}

/** The instance's npm folder for its gateway's `PATH`, or null when its start didn't ask for it. */
export const npmEntry = (stateDir: string) =>
  existsSync(npmDirIn(stateDir)) ? npmDirIn(stateDir) : null;

function allowlisted(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of PASSTHROUGH_ENV) {
    const value = source[key];
    if (value) env[key] = value;
  }
  return env;
}

/**
 * The home folder OpenClaw runs with: one of the instance's own, inside its state folder, empty of
 * profile files (#933). Before a command a bot runs on the gateway, both versions read a `PATH`
 * from a login shell (`$SHELL -l -c`, here `/bin/sh -l -c`, since no `SHELL` is passed) started
 * with the process's `HOME` and without `ZDOTDIR` (`dist/shell-env-*.mjs`). That shell reads the
 * profile files in that home, so with the person's own it would run whatever they call. OpenClaw's
 * own folders follow `OPENCLAW_HOME`, which stays the person's home, so they don't move.
 */
export function gatewayHome(stateDir: string): string {
  return join(stateDir, "home");
}

/**
 * The whole environment OpenClaw runs with: an allowlist from the caller plus
 * the dev profile paths. Provider keys, tokens, base URLs and profile overrides
 * in the caller's shell never reach the gateway or the CLI.
 */
export function openclawEnv(
  source: NodeJS.ProcessEnv = process.env,
  instance: { name: string | null; stateDir: string; gatewayPort: number } = {
    name: null,
    stateDir: devStateDir(),
    gatewayPort: GATEWAY_PORT,
  },
  nodeDir: string | null = null,
  agentStandIns: string | null = null,
  npmDir: string | null = null,
): NodeJS.ProcessEnv {
  return {
    ...allowlisted(source),
    PATH: gatewayPath(source, nodeDir, agentStandIns, npmDir),
    [PATH_BOOTSTRAPPED_ENV]: "1",
    ...(instance.name !== null && source.FS_SAFE_NATIVE_MODE === "require"
      ? { FS_SAFE_NATIVE_MODE: "require" }
      : {}),
    HOME: gatewayHome(instance.stateDir),
    OPENCLAW_HOME: homedir(),
    OPENCLAW_PROFILE: profileFor(instance.name),
    OPENCLAW_STATE_DIR: instance.stateDir,
    OPENCLAW_CONFIG_PATH: join(instance.stateDir, "openclaw.json"),
    OPENCLAW_GATEWAY_PORT: String(instance.gatewayPort),
    NO_COLOR: "1",
  };
}

/**
 * The scripted provider gets the allowlist, the system's folders as its `PATH` (it starts nothing,
 * and a test's stand-ins are for the gateway alone) and the port it listens on.
 */
export function providerEnv(
  source: NodeJS.ProcessEnv = process.env,
  port?: number,
): NodeJS.ProcessEnv {
  const env = { ...allowlisted(source), PATH: SYSTEM_PATH.join(":") };
  return port === undefined ? env : { ...env, SCRIPTED_PROVIDER_PORT: String(port) };
}

/** The instance's profile options first; callers may never choose a profile themselves. */
export function guardArgs(args: string[], instance: string | null = null): string[] {
  if (
    args.some(
      (arg) =>
        arg === "--profile" ||
        arg.startsWith("--profile=") ||
        arg === "--dev" ||
        arg.startsWith("--dev="),
    )
  ) {
    throw new Error("the dev-gateway tool never selects another OpenClaw profile");
  }
  return [...profileArgs(instance), ...args];
}

export type RunResult = { status: number | null; stdout: string; stderr: string };

/** Thrown instead of spawning OpenClaw against absent, foreign or stale state. */
export class SpawnRefusedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SpawnRefusedError";
  }
}

export type RunnerOptions = {
  /** The instance name; null or absent is the default instance. */
  instance?: string | null;
  stateDir: string;
  /** The tool's run file, with the run id and PIDs `start` recorded. */
  runFile: string;
  /** A stand-in OpenClaw program, for tests, taken as the pin; otherwise pinned.ts finds one. */
  bin?: string;
  spawnImpl?: typeof spawn;
  spawnSyncImpl?: typeof spawnSync;
  identify?: Identify;
  /** The checkout whose run file proves ownership. */
  checkout?: string;
  /** The computer's platform, for tests; Windows is refused (`refuseWindows`). */
  platform?: NodeJS.Platform;
};

/**
 * The single boundary for OpenClaw subprocesses. Before anything is spawned it
 * asks `spawnRefusal()` whether the state folder is the tool's own and belongs
 * to the running gateway (or to the start that is creating it).
 */
export class OpenclawRunner {
  /** Set by `start` while it prepares fresh state, before the gateway is running. */
  freshRunId: string | null = null;
  readonly instance: string | null;
  readonly stateDir: string;
  readonly runFile: string;
  private program: Program | null;
  private readonly spawnImpl: typeof spawn;
  private readonly spawnSyncImpl: typeof spawnSync;
  private readonly identify: Identify;
  private readonly checkout: string;

  constructor(options: RunnerOptions) {
    refuseWindows(options.platform);
    this.instance = options.instance ?? null;
    this.stateDir = options.stateDir;
    this.runFile = options.runFile;
    this.program = options.bin
      ? { command: options.bin, args: [], version: OPENCLAW_VERSION }
      : null;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.spawnSyncImpl = options.spawnSyncImpl ?? spawnSync;
    this.identify = options.identify ?? processIdentity;
    this.checkout = options.checkout ?? CHECKOUT_DIR;
  }

  /** The OpenClaw program and its leading arguments: the pinned copy unless one was given. */
  private openclaw(): Program {
    this.program ??= openclawProgram();
    return this.program;
  }

  /**
   * The folder with the Node the gateway runs on: the pinned program's own Node, or, for an
   * `OPENCLAW_BIN` program that may find Node by name, `OPENCLAW_NODE` or this tool's Node.
   */
  private nodeDir(): string {
    const program = this.openclaw();
    const node =
      program.args.length > 0 ? program.command : (process.env.OPENCLAW_NODE ?? process.execPath);
    return nodeLinkDir(node);
  }

  /** Gives the instance's gateway the npm beside its Node (`giveNpm`), before it starts. */
  giveNpm(): void {
    giveNpm(this.stateDir, join(this.nodeDir(), "node"));
  }

  /** The OpenClaw version this runner's program is, which the gateway it starts runs. */
  openclawVersion(): OpenclawVersion {
    return this.openclaw().version;
  }

  /** Why OpenClaw must not run now, or null. */
  refusal(): string | null {
    return spawnRefusal({
      stateDir: this.stateDir,
      run: readRunRecord(this.runFile),
      freshRunId: this.freshRunId,
      instance: this.instance,
      checkout: this.checkout,
      identify: this.identify,
    });
  }

  /** The gateway port: fixed for the default instance, from the accepted marker otherwise. */
  gatewayPort(): number {
    if (this.instance === null) return GATEWAY_PORT;
    const port = readMarker(this.stateDir)?.gatewayPort;
    if (port === undefined) throw new SpawnRefusedError(`${this.stateDir} records no gateway port`);
    return port;
  }

  private assertAllowed(): void {
    const reason = this.refusal();
    if (reason) throw new SpawnRefusedError(reason);
  }

  /**
   * OpenClaw also loads a `.env` from its working directory, so it always runs
   * inside the state folder the guard has just accepted.
   */
  private baseOptions() {
    const instance = {
      name: this.instance,
      stateDir: this.stateDir,
      gatewayPort: this.gatewayPort(),
    };
    mkdirSync(gatewayHome(this.stateDir), { recursive: true });
    return {
      cwd: this.stateDir,
      env: openclawEnv(
        process.env,
        instance,
        this.nodeDir(),
        agentStandInsDir(),
        npmEntry(this.stateDir),
      ),
    };
  }

  /** Run an OpenClaw CLI command and wait for it. `input` is written to its stdin. */
  runSync(args: string[], options: { input?: string } = {}): RunResult {
    this.assertAllowed();
    const { command, args: lead } = this.openclaw();
    const result = this.spawnSyncImpl(command, [...lead, ...guardArgs(args, this.instance)], {
      ...this.baseOptions(),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      ...(options.input === undefined ? {} : { input: options.input }),
    });
    if (result.error) throw result.error;
    return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) };
  }

  /** Async variant, so several bots can be seeded at once. */
  run(args: string[], options: { signal?: AbortSignal } = {}): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      this.assertAllowed();
      const { command, args: lead } = this.openclaw();
      const child = this.spawnImpl(command, [...lead, ...guardArgs(args, this.instance)], {
        ...this.baseOptions(),
        stdio: ["ignore", "pipe", "pipe"],
        signal: options.signal,
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  }

  /** Start a long-running OpenClaw process detached from this one, behind a gate (`gatedSpawn`). */
  spawnGated(args: string[], options: SpawnOptions, iosT3ProofCa?: string): Gated {
    this.assertAllowed();
    const { command, args: lead } = this.openclaw();
    const base = this.baseOptions();
    if (iosT3ProofCa !== undefined) {
      if (
        !mayTrustCheckName(this.instance) ||
        this.freshRunId === null ||
        args[0] !== "gateway" ||
        args[1] !== "run" ||
        !statSync(iosT3ProofCa).isFile()
      ) {
        throw new SpawnRefusedError(
          "The T3 Code proof needs a new iPhone development gateway and its test CA.",
        );
      }
      base.env.NODE_EXTRA_CA_CERTS = resolve(iosT3ProofCa);
      base.env.NODE_OPTIONS = `--import=${new URL("./t3-callback-proof.mjs", import.meta.url).href}`;
    }
    return gatedSpawn(this.spawnImpl, command, [...lead, ...guardArgs(args, this.instance)], {
      ...options,
      ...base,
      detached: true,
    });
  }

  /**
   * The scripted node host (`scripted-node.ts`): the same guard and profile,
   * with its own state folder inside the instance's, where it also runs.
   */
  spawnNodeGated(args: string[], env: NodeJS.ProcessEnv, options: SpawnOptions): Gated {
    this.assertAllowed();
    const base = this.baseOptions();
    const dir = env.OPENCLAW_STATE_DIR;
    if (dir !== scriptedNodeDir(this.stateDir)) {
      throw new SpawnRefusedError(
        "the node's state folder must be its own folder inside the instance's",
      );
    }
    const { command, args: lead } = this.openclaw();
    return gatedSpawn(this.spawnImpl, command, [...lead, ...guardArgs(args, this.instance)], {
      ...options,
      cwd: dir,
      env: { ...base.env, ...env },
      detached: true,
    });
  }
}

/**
 * The shell a gated process starts as. It waits for one line on file
 * descriptor 3, then replaces itself with the real command, keeping its PID
 * and start time. If the pipe closes first, because the process that spawned
 * it died before recording it, it exits without running anything.
 */
export const GATE_SCRIPT = 'read -r _ <&3 || exit 70; exec "$0" "$@" 3<&-';

export type Gated = {
  child: ChildProcess;
  /** Let the command run. Called only once its PID and start time are recorded. */
  release(): void;
  /** Make it exit without running the command. */
  abort(): void;
};

/**
 * Spawn a command so that it cannot run before the caller has recorded it.
 * A spawn followed by a file write is not atomic against the caller being
 * killed; with the gate, a process the caller never recorded never runs.
 */
export function gatedSpawn(
  spawnFn: typeof spawn,
  command: string,
  args: string[],
  options: SpawnOptions,
): Gated {
  const base: unknown[] = Array.isArray(options.stdio)
    ? options.stdio
    : ["ignore", "ignore", "ignore"];
  const stdio = [base[0], base[1], base[2], "pipe"] as StdioOptions;
  const child: ChildProcess = spawnFn("/bin/sh", ["-c", GATE_SCRIPT, command, ...args], {
    ...options,
    stdio,
  });
  const gate = child.stdio[3] as Writable | null | undefined;
  // A gate that closes early only means the command does not run.
  gate?.on("error", () => {});
  return {
    child,
    // Closed once the line is written, so the gate never keeps this process alive.
    release: () => gate?.end("go\n", () => gate.destroy()),
    abort: () => gate?.destroy(),
  };
}

/** Where an instance lives: its OpenClaw state and this checkout's run files for it. */
export type InstancePaths = {
  name: string | null;
  stateDir: string;
  configPath: string;
  runDir: string;
  runFile: string;
  connectionFile: string;
};

export function instancePaths(
  name: string | null,
  options: { home?: string; runRoot?: string } = {},
): InstancePaths {
  const home = options.home ?? homedir();
  const stateDir = stateDirFor(name, home);
  assertInstanceStateDir(stateDir, name, home);
  const runDir = runDirFor(name, options.runRoot ?? RUN_DIR);
  return {
    name,
    stateDir,
    configPath: join(stateDir, "openclaw.json"),
    runDir,
    runFile: join(runDir, "state.json"),
    // Read by the preview host's `--dev-gateway` mode.
    connectionFile: join(runDir, "connection.json"),
  };
}

/** Parse the first JSON document in CLI output, tolerating leading log lines. */
export function parseJsonOutput<T>(text: string): T {
  const start = text.search(/^[[{]/m);
  if (start < 0) throw new Error(`expected JSON output, got: ${text.slice(0, 300)}`);
  return JSON.parse(text.slice(start)) as T;
}
