#!/usr/bin/env node
// `clawtrate-engine --home <folder> --secret-fd <n>`: runs the engine for the app that starts it.
// Standard output carries one line, `{"port":…,"engineId":…}`, once it listens; the engine closes
// when its standard input ends or it is asked to stop.
// `clawtrate-engine serve`, `pair`, `status`, `sharing off`, `tunnel on|off` and `lan on|off`: the engine with no
// app (`serve.ts`). `clawtrate-engine service install`, `uninstall` and `status`: `serve` kept
// running (`service.ts`). `clawtrate-engine update [--now | --back | --check]`: a packaged engine brought to
// the newest release, back to the one before, or only told whether there is a newer one (`update.ts`). `clawtrate-engine work`: this computer as a
// machine another engine's bots work on (`work.ts`). `clawtrate-engine --version` (or `version`): the
// engine's version, the wire's protocol and the record's schema, with `--json` as one JSON object.
import { createReadStream } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";
import type { AgentAdapter } from "@clawtrate/agents";
import type { ChatServiceConfig } from "./chat/service-config.ts";
import { spawnSetUpProgram } from "./agents/setup.ts";
import type { ImportFrom } from "./import/work.ts";
import type { GoogleOptions } from "./connections/accounts.ts";
import { askControl } from "./control.ts";
import { macUnitFolder } from "./control-client.ts";
import { SCHEMA_VERSION } from "./schema.ts";
import { macGoogle } from "./connections/mac.ts";
import { packagedMac } from "./mac/packaged.ts";
import { MAC_COMPUTER_LINK } from "./mac/enabled.ts";
import { realEngineOptions } from "./real.ts";
import { Refusal, refusalJson } from "./refusal.ts";
import {
  personCommandUnavailable,
  runCopied,
  runLanOff,
  runLanOn,
  runPair,
  runServe,
  runSharingOff,
  runStatus,
  runTunnelOff,
  runTunnelOn,
} from "./serve.ts";
import {
  runBounded,
  runService,
  serviceStateOf,
  stableProgram,
  typedProgram,
  type ServiceStarter,
} from "./service.ts";
import type { TrashPlace } from "./bots/trash.ts";
import type { ReadComputer } from "./copied.ts";
import type { Computer } from "./situation.ts";
import { tailscaleStarter } from "./tunnel/tunnel.ts";
import type { LanSetUp } from "./lan/lan.ts";
import { PORT_TAKEN_EXIT, PortTakenError, startEngine, type Engine } from "./start.ts";
import { packagedRoot, runUpdate, UPDATE_FEED } from "./update.ts";
import { lastUpdateOf } from "./update-status.ts";
import { updateStarter, type StartUpdate } from "./update-calls.ts";
import { defaultWorkHome, runWorkCommand } from "./work.ts";
import { UPDATE_KEYS } from "./update-keys.ts";
import { APPS_OFF } from "./apps/on.ts";
import { DEFAULT_FEED, ENGINE_FEED, ENGINE_TEAM_ID, ENGINE_VERSION } from "./version.ts";
import { ENGINE_PROTOCOL } from "./wire/frames.ts";
import { administratorsGroup, sudoTerminal } from "./devices/sudo-check.ts";

/** The owner's secret is refused past this many bytes. */
export const MAX_SECRET_BYTES = 1024;
export { PORT_TAKEN_EXIT };

export interface EngineArgs {
  home: string;
  /** Where the owner's secret is read from: never an argument, the environment or a file. */
  secretFd: number;
}

export function parseEngineArgs(argv: readonly string[]): EngineArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: { home: { type: "string" }, "secret-fd": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const { home, "secret-fd": fd } = values;
  if (home === undefined || home === "") throw new Error("--home <folder> is needed.");
  if (fd === undefined || !/^\d{1,9}$/.test(fd)) throw new Error("--secret-fd <n> is needed.");
  const secretFd = Number(fd);
  // 0 to 2 are the engine's own: its standard input says when to stop.
  if (secretFd < 3) throw new Error("--secret-fd must be 3 or more.");
  return { home, secretFd };
}

/**
 * Reads the owner's secret from `fd`, a pipe the parent passes, up to its first line break or its
 * end, and closes it. A terminal is refused: the secret is never typed.
 */
export function readSecret(
  fd: number,
  isTerminal: (fd: number) => boolean = isatty,
): Promise<string> {
  if (isTerminal(fd)) {
    return Promise.reject(new Error("The owner's secret comes from a pipe, never a terminal."));
  }
  return new Promise((resolve, reject) => {
    const stream = createReadStream("", { fd, autoClose: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const tooLong = () => new Error("The owner's secret is too long.");
    const finish = (error?: Error): void => {
      failure ??= error;
      stream.destroy();
    };
    // Settled once the descriptor is closed.
    stream.on("close", () => {
      const secret = Buffer.concat(chunks).toString("utf8").replace(/\r$/, "");
      if (failure === undefined && Buffer.byteLength(secret) > MAX_SECRET_BYTES)
        failure = tooLong();
      if (failure !== undefined) reject(failure);
      else resolve(secret);
    });
    stream.on("data", (chunk: string | Buffer) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const end = bytes.indexOf(0x0a);
      chunks.push(end === -1 ? bytes : bytes.subarray(0, end));
      size += end === -1 ? bytes.length : end;
      // Room for a line's "\r", taken off before the length counts.
      if (size > MAX_SECRET_BYTES + 1) finish(tooLong());
      else if (end !== -1) finish();
    });
    stream.on("end", () => finish());
    stream.on("error", (error) => finish(error));
  });
}

export interface RunEngineOptions {
  /** The Google sign-in of the engine in the home it is given. */
  google?: (home: string) => GoogleOptions | undefined;
  argv: readonly string[];
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  /** Where other products' homes are looked for; without it, importing is not available. */
  importFrom?: ImportFrom;
  stdin: Readable;
  stdout: Writable;
  computer?: Computer;
  /** The notifications' sender; none sends nothing. */
  pushUrl?: string;
  /** The service for Slack and Discord; none offers neither. */
  chat?: ChatServiceConfig;
  /** What lets the engine listen on the local network once the owner's app turns it on. */
  lan?: LanSetUp;
  /** The person's Trash, where a bot deleted for good goes; without it, its folder is deleted. */
  trash?: TrashPlace;
  serial?: ReadComputer;
  /** What starts the engine's own update outside its service (`update-calls.ts`). */
  update?: StartUpdate;
}

export interface RunningEngine {
  engine: Engine;
  /** Resolves once standard input has ended and the engine has closed. */
  closed: Promise<void>;
}

/** Starts the engine as `argv` says, tells `stdout` where it listens, and closes it when `stdin` ends. */
export async function runEngine(options: RunEngineOptions): Promise<RunningEngine> {
  const { home, secretFd } = parseEngineArgs(options.argv);
  const ownerSecret = await readSecret(secretFd);
  const { agents, env, importFrom, stdin, computer, pushUrl, chat, lan, trash, serial, update } =
    options;
  const google = options.google?.(home);
  const engine = await startEngine({
    home,
    ...(google && { google }),
    ownerSecret,
    agents,
    env,
    ...(importFrom === undefined ? {} : { importFrom }),
    ...(computer && { computer }),
    ...(pushUrl === undefined ? {} : { pushUrl }),
    ...(chat && { chat }),
    ...(lan && { lan }),
    ...(trash && { trash }),
    ...(serial && { serial }),
    ...(update && { update }),
  });
  const { port, engineId } = engine;
  options.stdout.write(`${JSON.stringify({ port, engineId })}\n`);
  const closed = new Promise<void>((resolve, reject) => {
    const close = (): void => void engine.close().then(resolve, reject);
    // An input that ended before the engine listened has nothing more to say.
    if (stdin.readableEnded || stdin.destroyed) return close();
    stdin.once("end", close).once("close", close).resume();
  });
  return { engine, closed };
}

/** The exit code for a failure: `PORT_TAKEN_EXIT` for a taken port, 1 for anything else. */
export const exitCodeOf = (error: unknown): number =>
  error instanceof PortTakenError ? PORT_TAKEN_EXIT : 1;

const fail = (error: unknown): never => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(exitCodeOf(error));
};

/**
 * `fail`, for a command run with `--json`: the refusal's fixed word as one JSON object on standard
 * output, and nothing on standard error.
 */
const failFor =
  (argv: readonly string[]) =>
  (error: unknown): never => {
    if (!argv.includes("--json")) return fail(error);
    process.stdout.write(refusalJson(error));
    process.exit(exitCodeOf(error));
  };

/** The local network, listened on only once a person turns it on. */
const realLan = (platform: NodeJS.Platform): LanSetUp => ({ platform });

/** The Google sign-in this program's own signed module gives the engine in `home`. */
const ownGoogle = (home: string): GoogleOptions | undefined =>
  macGoogle(join(dirname(import.meta.filename), "connections.node"), home).google;

/** The version folders of a packaged engine this program runs from, as `current` names it. */
const ownProgramRoot = (): string | undefined =>
  stableProgram(process.execPath, import.meta.filename).current
    ? dirname(dirname(dirname(import.meta.filename)))
    : undefined;

/** The service may have resolved its entry just before an update moved current back. */
export function serveProgramRoot(node: string, entry: string, version: string): string | undefined {
  try {
    return packagedRoot(node, entry, version).root;
  } catch {
    return undefined;
  }
}

/** This program's own `update`, run outside the engine's service by `engine.update`. */
const ownUpdate = (): StartUpdate =>
  updateStarter(process.execPath, import.meta.filename, process.platform);

/** `serve`, `pair`, `status` or `sharing off`, run for the person at this computer. */
async function personCommand(command: string, argv: readonly string[]): Promise<void> {
  const { platform } = process;
  const unavailable = personCommandUnavailable(command, platform);
  const json =
    command === "pair" || command === "status" || (command === "tunnel" && argv[0] === "on");
  const fail = failFor(json ? argv : []);
  if (unavailable !== undefined) return fail(new Refusal(unavailable, "platform"));
  const personHome = homedir();
  const { stdout } = process;
  const program = typedProgram(ownProgramRoot(), personHome);
  if (command === "serve") {
    const stop = new AbortController();
    process.once("SIGTERM", () => stop.abort());
    process.once("SIGINT", () => stop.abort());
    const real = realEngineOptions(process.env);
    const programRoot =
      serveProgramRoot(process.execPath, import.meta.filename, ENGINE_VERSION) ?? ownProgramRoot();
    const { closed } = await runServe({
      argv,
      ...real,
      google: ownGoogle,
      ...packagedMac(platform, process.execPath, import.meta.filename),
      // The person's own tunnel program, looked at and changed only when they ask.
      tunnel: tailscaleStarter(real.env),
      lan: realLan(platform),
      // `work` runs on macOS and Linux.
      ...(platform !== "win32" && { workHome: defaultWorkHome(personHome) }),
      personHome,
      platform,
      setUp: { start: spawnSetUpProgram, home: personHome },
      update: ownUpdate(),
      stdout,
      stop: stop.signal,
      ...(programRoot === undefined ? {} : { programRoot }),
      ...(process.geteuid === undefined ? {} : { euid: process.geteuid() }),
      // Marking a device from the administrator's Terminal: a Mac first.
      ...(platform === "darwin" && {
        markTerminal: sudoTerminal(),
        markAdministrator: administratorsGroup(userInfo().username),
      }),
    }).catch(fail);
    await closed.catch(fail);
  } else if (command === "pair") {
    const euid = process.geteuid?.() ?? -1;
    await runPair({ argv, personHome, platform, stdout, euid, program }).catch(fail);
  } else if (command === "status") {
    // When no engine answers, whether its service is installed and down, read only.
    const serviceState = (home: string) =>
      serviceStateOf(
        {
          platform,
          unitFolder: unitFolderOf(platform, personHome),
          uid: process.getuid?.() ?? -1,
          starter: systemStarter,
        },
        home,
      );
    const root = ownProgramRoot();
    const lastUpdate = (home: string) =>
      root === undefined ? undefined : lastUpdateOf(root, home);
    const status = { argv, personHome, platform, stdout, program, serviceState, lastUpdate };
    process.exit(await runStatus(status).catch(fail));
  } else if (command === "tunnel" && argv[0] === "on") {
    await runTunnelOn({ argv: argv.slice(1), personHome, platform, stdout, program }).catch(fail);
  } else if (command === "lan" && argv[0] === "on") {
    await runLanOn({ argv: argv.slice(1), personHome, platform, stdout, program }).catch(fail);
  } else if (command === "lan" && argv[0] === "off") {
    await runLanOff({ argv: argv.slice(1), personHome, platform, stdout, program }).catch(fail);
  } else if (command === "copied") {
    const [answer, ...rest] = argv;
    if (answer !== "here" && answer !== "not-here")
      return fail(
        new Refusal("Use: clawtrate-engine copied here|not-here [--home <folder>]", "usage"),
      );
    const options = { argv: rest, personHome, platform, stdout, program };
    await runCopied(options, answer === "here").catch(fail);
  } else if (argv[0] !== "off") {
    const which = command === "tunnel" || command === "lan" ? "on|off" : "off";
    fail(new Refusal(`Use: clawtrate-engine ${command} ${which} [--home <folder>]`, "usage"));
  } else if (command === "tunnel") {
    await runTunnelOff({ argv: argv.slice(1), personHome, platform, stdout, program }).catch(fail);
  } else {
    await runSharingOff({ argv: argv.slice(1), personHome, platform, stdout, program }).catch(fail);
  }
  process.exit(0);
}

/** Where the service's unit is kept: `~/Library/LaunchAgents` on macOS, systemd's user folder else. */
function unitFolderOf(platform: NodeJS.Platform, personHome: string): string {
  const config = process.env.XDG_CONFIG_HOME?.startsWith("/")
    ? process.env.XDG_CONFIG_HOME
    : join(personHome, ".config");
  return platform === "darwin" ? macUnitFolder(personHome) : join(config, "systemd", "user");
}

/** The system's own service programs: run here alone, never in a test. */
const systemStarter: ServiceStarter = (command, deadline) =>
  runBounded(command, deadline === undefined ? {} : { deadline });

/** `service install`, `uninstall` or `status`, with this computer's own folders and programs. */
async function serviceCommand(argv: readonly string[]): Promise<void> {
  const { platform, env } = process;
  const personHome = homedir();
  const fail = failFor(argv);
  await runService({
    argv,
    platform,
    personHome,
    program: typedProgram(ownProgramRoot(), personHome),
    node: process.execPath,
    entry: import.meta.filename,
    version: ENGINE_VERSION,
    path: env.PATH ?? "",
    env,
    unitFolder: unitFolderOf(platform, personHome),
    uid: process.getuid?.() ?? -1,
    euid: process.geteuid?.() ?? -1,
    user: userInfo().username,
    starter: systemStarter,
    ask: (home) => askControl(home, { request: "status" }, platform),
    stdout: process.stdout,
  }).catch(fail);
  process.exit(0);
}

/**
 * `update [--now | --back | --check]`. The feed's address and its keys are the build's constants, and the fetch is
 * Node's own: nothing in the arguments or the environment can name another.
 */
/** What a signal ignored does: nothing. */
const ignoreSignal = (): void => {};

async function updateCommand(argv: readonly string[]): Promise<void> {
  const { platform, arch } = process;
  // A terminal closed meanwhile makes each write to it fail: the update goes on, saying nothing.
  process.stdout.on("error", () => {});
  await runUpdate({
    argv,
    platform,
    arch,
    euid: process.geteuid?.() ?? -1,
    program: typedProgram(ownProgramRoot(), homedir()),
    node: process.execPath,
    entry: import.meta.filename,
    version: ENGINE_VERSION,
    schema: SCHEMA_VERSION,
    team: ENGINE_TEAM_ID,
    feed: UPDATE_FEED,
    keys: UPDATE_KEYS,
    fetch: (url, init) => fetch(url, init),
    run: runBounded,
    service: {
      unitFolder: unitFolderOf(platform, homedir()),
      uid: process.getuid?.() ?? -1,
      starter: systemStarter,
    },
    ask: (home, waiting) =>
      askControl(home, { request: "status", ...(waiting && { waiting }) }, platform),
    stdout: process.stdout,
    // A closed terminal or Ctrl-C mid-switch is ignored until the switch has ended either way.
    critical: (on) => {
      for (const signal of ["SIGHUP", "SIGINT"] as const) {
        if (on) process.on(signal, ignoreSignal);
        else process.off(signal, ignoreSignal);
      }
    },
  }).catch(failFor(argv));
  process.exit(0);
}

/** `work`, `work on|off`, `work limit`, `work join` or `work leave`, for the person at this computer. */
async function workCommand(argv: readonly string[]): Promise<void> {
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  process.once("SIGINT", () => stop.abort());
  const { agents, env } = realEngineOptions(process.env);
  await runWorkCommand({
    argv,
    personHome: homedir(),
    agents,
    env,
    stdin: process.stdin,
    stdout: process.stdout,
    signal: stop.signal,
  }).catch(fail);
  process.exit(0);
}

/**
 * What `--version` prints: one line a person reads, or with `json` one JSON object. Its `team` is
 * the signing team `update` checks on macOS, or null for a build given none, which skips that check.
 * A build given a feed other than the release's says it: `feed` in the object, and in the line. One
 * packaged without apps says `"apps":"off"` in the object.
 */
export function versionText(json: boolean, feed: string = ENGINE_FEED): string {
  const otherFeed = feed === DEFAULT_FEED ? undefined : feed;
  if (json) {
    const team = ENGINE_TEAM_ID ?? null;
    const said = {
      version: ENGINE_VERSION,
      protocol: ENGINE_PROTOCOL,
      schema: SCHEMA_VERSION,
      team,
      ...(MAC_COMPUTER_LINK && { computerLink: 1 }),
      ...(APPS_OFF !== undefined && { apps: "off" }),
    };
    return `${JSON.stringify(otherFeed === undefined ? said : { ...said, feed: otherFeed })}\n`;
  }
  const which =
    ENGINE_VERSION === "source"
      ? " run from source"
      : ENGINE_VERSION === "unversioned"
        ? ", an unversioned build"
        : ` ${ENGINE_VERSION}`;
  const updates = otherFeed === undefined ? "" : `, updates from ${otherFeed}`;
  return `clawtrate-engine${which}, protocol ${ENGINE_PROTOCOL}, record schema ${SCHEMA_VERSION}${updates}\n`;
}

const PERSON_COMMANDS = new Set(["serve", "pair", "status", "sharing", "tunnel", "lan", "copied"]);

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "--version" || command === "version") {
    if (rest.some((arg) => arg !== "--json")) {
      failFor(rest)(new Refusal("Use: clawtrate-engine --version [--json]", "usage"));
    }
    process.stdout.write(versionText(rest.includes("--json")));
    process.exit(0);
  }
  if (command !== undefined && PERSON_COMMANDS.has(command)) return personCommand(command, rest);
  if (command === "service") return serviceCommand(rest);
  if (command === "update") return updateCommand(rest);
  if (command === "work") return workCommand(rest);
  const started: { running?: Promise<RunningEngine> } = {};
  // First, so a stop asked for while the engine starts still closes what it started.
  const stop = (): void =>
    void started.running?.then(({ engine }) => engine.close()).then(() => process.exit(0), fail);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const running = (started.running = runEngine({
    argv: process.argv.slice(2),
    ...realEngineOptions(process.env),
    google: ownGoogle,
    // As `serve` has it: the owner's app turns it on from its own socket.
    lan: realLan(process.platform),
    update: ownUpdate(),
    stdin: process.stdin,
    stdout: process.stdout,
  }));
  const { closed } = await running.catch(fail);
  await closed.catch(fail);
  process.exit(0);
}

if (import.meta.main) await main();
