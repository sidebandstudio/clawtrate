// `clawtrate-engine serve`, `pair`, `status` and `sharing off`: the engine on a computer nobody
// sits at. `serve` runs it in the foreground; the others reach it through its control socket.
// `status` and `pair` take `--json`: one JSON object on standard output in place of the sentences.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { AgentAdapter } from "@clawtrate/agents";
import type { ChatServiceConfig } from "./chat/service-config.ts";
import type { AgentSetUp } from "./agents/setup.ts";
import type { GoogleOptions } from "./connections/accounts.ts";
import { askControl, NoEngineError, type ControlAnswer, type ControlRequest } from "./control.ts";
import { defaultServeHome, launcherFile } from "./control-client.ts";
import {
  openCodeSocket,
  openMarkSocket,
  type CodeSocket,
  type MarkSocket,
} from "./administrator.ts";
import { hostName } from "./devices/devices.ts";
import { MARK_HEAR_MS, type TerminalWay } from "./devices/mark.ts";
import { MARK_WORDS } from "./devices/mark-words.ts";
import { isDeviceName, type ShellLan } from "./wire/frames.ts";
import { LAN_NO_ADDRESS, lanPortTaken, type LanSetUp } from "./lan/lan.ts";
import { CURRENT_LINK } from "./program-folder.ts";
import { Refusal } from "./refusal.ts";
import { shellWord } from "./shell-word.ts";
import {
  launcherLeads,
  PROGRAM_NAME,
  rootRefused,
  rotateServiceLog,
  SERVICE_ENV,
  START_LIMIT_S,
  typedProgram,
  type ServiceState,
} from "./service.ts";
import type { ImportFrom } from "./import/work.ts";
import type { TrashPlace } from "./bots/trash.ts";
import type { Computer } from "./situation.ts";
import { KEY_GONE, KEY_UNREADABLE } from "./key-words.ts";
import type { ComputerHost } from "./computer.ts";
import type { ReadComputer } from "./copied.ts";
import { logTo, startEngine, SYSTEM_CLOCK, type Engine } from "./start.ts";
import type { StartUpdate } from "./update-calls.ts";
import { lastUpdateJson, lastUpdateLine, type UpdateSaid } from "./update-status.ts";
import { addArgs, removeArgs } from "./tunnel/tailscale.ts";
import { TUNNEL_NOT_AVAILABLE, type TunnelStarter } from "./tunnel/tunnel.ts";

export { defaultServeHome };

/** The port `serve` listens on when none was given and none was kept. */
export const DEFAULT_SERVE_PORT = 4790;
/** What `pair` keeps in the home: the address a device is given. The port is in the record. */
export const SERVE_FILE = "serve.json";

/**
 * The link a phone opens to pair, with the engine's key: `pin` where the phone finds it on the
 * connection itself, on the local network alone, and `key` for a device that checks it on any other.
 */
export const pairLink = (host: string, code: string, pin?: string, key?: string): string =>
  `clawtrate://pair?${new URLSearchParams({ host, code, ...(pin === undefined ? {} : { pin }), ...(key === undefined ? {} : { key }) }).toString()}`;

interface Kept {
  host?: string;
}

const validPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535;

/** What the home keeps; nothing when it keeps no file. */
function readKept(home: string): Kept {
  const path = join(home, SERVE_FILE);
  let text: string;
  try {
    if (!lstatSync(path).isFile()) throw new Error("not a file");
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Refusal(`The engine's settings file ${path} cannot be read.`, "settings", {
      cause: error,
    });
  }
  // A host a person gave is never dropped for a file that cannot be read.
  const garbled = new Refusal(
    `The engine's settings file ${path} cannot be understood; it is left as it is.`,
    "settings",
  );
  let kept: unknown;
  try {
    kept = JSON.parse(text);
  } catch (error) {
    throw new Refusal(garbled.message, "settings", { cause: error });
  }
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) throw garbled;
  const { host } = kept as Record<string, unknown>;
  const named = host === undefined ? undefined : hostName(host);
  if (host !== undefined && named === undefined) throw garbled;
  return named === undefined ? {} : { host: named };
}

function keep(home: string, change: Kept): void {
  const path = join(home, SERVE_FILE);
  const kept = readKept(home);
  try {
    writeFileSync(path, `${JSON.stringify({ ...kept, ...change })}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
  } catch (error) {
    throw new Error(`The engine's settings file ${path} cannot be written.`, { cause: error });
  }
}

const parsePort = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const port = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (!validPort(port)) throw new Refusal("--port takes a number from 1 to 65535.", "usage");
  return port;
};

const homeOf = (given: string | undefined, personHome: string): string => {
  if (given === "") throw new Refusal("--home takes a folder.", "usage");
  return given ?? defaultServeHome(personHome);
};

/** How long a look at whether a port answers waits. */
export const PORT_LOOK_MS = 500;

/** Whether anything accepts a connection at `host`'s `port` within `PORT_LOOK_MS`. */
const answers = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (yes: boolean): void => {
      socket.destroy();
      resolve(yes);
    };
    socket.setTimeout(PORT_LOOK_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

/**
 * Whether nothing answers on `port` at loopback: a program listening on every address does not
 * stop a bind to loopback alone, and a tunnel pointed at `localhost` could reach it.
 */
const portFree = async (port: number): Promise<boolean> =>
  !(await Promise.all([answers("127.0.0.1", port), answers("::1", port)])).includes(true);

/** `starter`, with a line on `stdout` each time an add or remove of an entry has been done. */
const announced = (starter: TunnelStarter, stdout: Writable): TunnelStarter => ({
  ...starter,
  async run(args, signal) {
    const ran = await starter.run(args, signal);
    const httpsPort = Number(args.find((arg) => arg.startsWith("--https="))?.slice(8));
    const is = (form: readonly string[]): boolean => JSON.stringify(form) === JSON.stringify(args);
    if (ran.found && ran.code === 0 && is(addArgs(httpsPort, args.at(-1) ?? ""))) {
      stdout.write(`Tailscale now serves this engine, on HTTPS port ${httpsPort}.\n`);
    } else if (ran.found && ran.code === 0 && is(removeArgs(httpsPort))) {
      stdout.write(`Tailscale no longer serves this engine on HTTPS port ${httpsPort}.\n`);
    }
    return ran;
  },
});

/** A secret for this run alone, in memory only: nothing ever needs it. */
const runSecret = (): string => randomBytes(48).toString("base64url");

export interface RunServeOptions {
  /** The Google sign-in of the engine in the home it is given. */
  google?: (home: string) => GoogleOptions | undefined;
  /** The arguments after `serve`. */
  argv: readonly string[];
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  /** The person's home folder: where the default home is. */
  personHome: string;
  /** This computer's system: the control socket's path is measured for it. */
  platform: NodeJS.Platform;
  /** What installs an agent's program and starts its sign-in. */
  setUp: AgentSetUp;
  /** What starts the engine's own update outside its service (`update-calls.ts`). */
  update?: StartUpdate;
  /** What lets the engine look at the tunnel program and add or remove its own entry. */
  tunnel?: TunnelStarter;
  /** What lets the engine listen on the local network once a person turns it on. */
  lan?: LanSetUp;
  importFrom?: ImportFrom;
  serial?: ReadComputer;
  /** The port of a home that has none of its own: `DEFAULT_SERVE_PORT`, but in a test. */
  defaultPort?: number;
  /** How long a service's engine whose record is blocked waits before it ends to look again: `BLOCKED_MS`. */
  blockedMs?: number;
  /**
   * This computer's `work` home: the engine in its default home, the person's own, moves its bots
   * to the computer that home joined (`StartEngineOptions.workHome`). One given `--home` doesn't.
   */
  workHome?: string;
  computer?: Computer;
  computerHost?: ComputerHost;
  /** The notifications' sender; none sends nothing. */
  pushUrl?: string;
  /** `CLAWTRATE_ENGINE_PUSH_URL` is set but can't be used: said once, at the start. */
  pushUnusable?: true;
  /** The service for Slack and Discord; none offers neither. */
  chat?: ChatServiceConfig;
  /** The person's Trash, where a bot deleted for good goes; without it, its folder is deleted. */
  trash?: TrashPlace;
  stdout: Writable;
  /** The engine closes once it aborts; a start still closed after a migration puts its record back. */
  stop: AbortSignal;
  /** A packaged engine's version folders (`StartEngineOptions.programRoot`). */
  programRoot?: string;
  /** Makes the run's owner's secret; tests pass one they can look for. */
  makeSecret?: () => string;
  /** The effective user id, where the system has one: root, 0, is refused before anything. */
  euid?: number;
  /** Whether the administrator's Terminal can confirm a device as the owner's (`sudoTerminal`). */
  markTerminal?: () => Promise<TerminalWay>;
  /** Whether the bots' account is an administrator, as far as that is known (`administratorsGroup`). */
  markAdministrator?: () => Promise<boolean | undefined>;
}

export interface Serving {
  engine: Engine;
  /** Resolves once the engine has closed. */
  closed: Promise<void>;
}

/**
 * The command a packaged engine tells a waiting device the computer's administrator types: the
 * person's launcher when it leads to this program, else the program. Paths are written from `~`,
 * which the person's shell fills in before `sudo` runs, so the text names no user; `--home` is
 * always given, as `sudo` gives root's home on Linux. None outside the person's home.
 */
export function servedCommand(
  programRoot: string | undefined,
  home: string,
  personHome: string,
): string | undefined {
  const typed = typedAs(programRoot, home, personHome);
  return typed && `sudo ${typed.program} pair --home ${typed.home}`;
}

/** What the person types on this computer to turn sharing off, its program as `servedCommand` has it. */
export function sharingOffCommand(
  programRoot: string | undefined,
  home: string,
  personHome: string,
): string {
  const typed = typedAs(programRoot, home, personHome);
  const inHome = resolve(home) === defaultServeHome(personHome);
  return `${typed?.program ?? "clawtrate-engine"} sharing off${inHome ? "" : ` --home ${typed?.home ?? home}`}`;
}

/**
 * The program and the home as a person types them; undefined where one is outside their home. A home
 * folder that is a link is told by the folder it leads to as well, as Node tells a program's own path.
 */
function typedAs(
  programRoot: string | undefined,
  home: string,
  personHome: string,
): { program: string; home: string } | undefined {
  if (programRoot === undefined) return undefined;
  const within = (folder: string, path: string) => {
    const rest = relative(folder, path);
    return rest === "" || isAbsolute(rest) || rest.split(sep)[0] === ".." ? undefined : rest;
  };
  const typed = (path: string) => {
    const rest = within(personHome, path) ?? within(ledTo(personHome), path);
    if (rest === undefined) return undefined;
    return /^[\w@%+=:,./-]+$/.test(rest) ? `~/${rest}` : `~/'${rest.replaceAll("'", `'\\''`)}'`;
  };
  const program = join(programRoot, CURRENT_LINK, "bin", PROGRAM_NAME);
  const named = launcherLeads(programRoot, personHome) ? launcherFile(personHome) : program;
  const [typedName, typedHome] = [typed(named), typed(home)];
  return typedName && typedHome ? { program: typedName, home: typedHome } : undefined;
}

/** The folder itself, every link followed; as it is where it can't be. */
function ledTo(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/**
 * The program `pair --mine` is run as, by its absolute path, as `servedCommand` names it: the
 * person's launcher when it leads to this program, else the program. Undefined where that gives none,
 * and for a home other than the default, the only one it looks in with no `--home`.
 */
export function servedProgram(
  programRoot: string | undefined,
  home: string,
  personHome: string,
): string | undefined {
  if (servedCommand(programRoot, home, personHome) === undefined) return undefined;
  if (resolve(home) !== defaultServeHome(personHome)) return undefined;
  return launcherLeads(programRoot!, personHome)
    ? launcherFile(personHome)
    : join(programRoot!, CURRENT_LINK, "bin", PROGRAM_NAME);
}

/**
 * How long an engine its service runs stays up with its record blocked (`HeldWhy`) before it ends for
 * the service to start it again. Longer than all the time systemd counts starts over, so that its next
 * start is the first of a new count, however many failed just before this one.
 */
export const BLOCKED_MS = (START_LIMIT_S + 10) * 1000;
const BLOCKED_AGAIN = "The engine ends to look again at what kept it closed.";

/** Starts the engine in its home and keeps it running until `stop` aborts. */
export async function runServe(options: RunServeOptions): Promise<Serving> {
  if (options.euid === 0) throw rootRefused();
  const { values } = parseArgs({
    args: [...options.argv],
    options: { home: { type: "string" }, port: { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const home = homeOf(values.home, options.personHome);
  const port = parsePort(values.port);
  // A settings file that can't be read or understood fails the start before anything else.
  readKept(home);
  rotateServiceLog(home, options.env[SERVICE_ENV] === "1");
  const { agents, env, setUp, importFrom, computer, pushUrl, makeSecret = runSecret } = options;
  // The port is the engine's to keep, in its record: the one given, else the last one, else the
  // default. A taken one fails the start with the engine's own line, never moving to another.
  const command = servedCommand(options.programRoot, home, options.personHome);
  const program = servedProgram(options.programRoot, home, options.personHome);
  const google = options.google?.(home);
  const typed = typedProgram(options.programRoot, options.personHome);
  const engine = await startEngine({
    home,
    program: typed,
    ...(google && { google }),
    ownerSecret: makeSecret(),
    waitForYes: "never",
    // No app is given the owner's credential, so none can turn sharing off.
    sharingOffCommand: sharingOffCommand(options.programRoot, home, options.personHome),
    ...(command !== undefined && { administratorCommand: command }),
    ...(options.markTerminal && { markTerminal: options.markTerminal }),
    ...(options.markAdministrator && { markAdministrator: options.markAdministrator }),
    ...(program !== undefined && { markProgram: program }),
    // Its own unit's variable: the one thing that says no app holds this engine up.
    runsOnItsOwn: options.env[SERVICE_ENV] === "1",
    ...(port === undefined ? {} : { port }),
    fixedPort: { fallback: options.defaultPort ?? DEFAULT_SERVE_PORT, free: portFree },
    agents,
    env,
    setUp,
    control: { platform: options.platform },
    ...(options.tunnel === undefined ? {} : { tunnel: announced(options.tunnel, options.stdout) }),
    ...(options.lan === undefined ? {} : { lan: options.lan }),
    ...(importFrom === undefined ? {} : { importFrom }),
    ...(options.workHome !== undefined &&
      values.home === undefined && { workHome: options.workHome }),
    ...(computer && { computer }),
    ...(options.computerHost && { computerHost: options.computerHost }),
    ...(pushUrl === undefined ? {} : { pushUrl }),
    ...(options.pushUnusable && { pushUnusable: true }),
    ...(options.chat && { chat: options.chat }),
    ...(options.trash && { trash: options.trash }),
    ...(options.serial && { serial: options.serial }),
    ...(options.update && { update: options.update }),
    stop: options.stop,
    ...(options.programRoot === undefined ? {} : { programRoot: options.programRoot }),
    // A line its output can't take, as once that output's reader has closed, ends nothing.
    log: logTo(options.stdout),
  });
  const closed = new Promise<void>((resolve, reject) => {
    const close = (): void => void engine.close().then(resolve, reject);
    if (options.stop.aborted) return close();
    options.stop.addEventListener("abort", close, { once: true });
    // What blocks a start can go by itself: its service, which starts it again, has it look again.
    if (engine.held?.why !== "blocked" || options.env[SERVICE_ENV] !== "1") return;
    const again = setTimeout(() => {
      options.stop.removeEventListener("abort", close);
      engine.close().then(() => reject(new Error(BLOCKED_AGAIN)), reject);
    }, options.blockedMs ?? BLOCKED_MS);
    options.stop.addEventListener("abort", () => clearTimeout(again), { once: true });
  });
  options.stdout.write(
    engine.held !== undefined
      ? // Held closed: it listens nowhere, and no device can be let in.
        `The engine in ${home} is not open to apps. To see why, run \`${typed} status${homeFlag(values.home)}\`.\n`
      : [
          `The engine is running in ${home}.`,
          `It listens on 127.0.0.1:${engine.port}.`,
          `To let a device in, run: ${typed} pair${homeFlag(values.home)}`,
          "",
        ].join("\n"),
  );
  return { engine, closed };
}

/** The line for a command that is not available on `platform`; undefined where it is. */
export const personCommandUnavailable = (
  command: string,
  platform: NodeJS.Platform,
): string | undefined =>
  platform === "win32" ? `clawtrate-engine ${command} is not available on Windows yet.` : undefined;

export interface ControlCommandOptions {
  /** The arguments after the command. */
  argv: readonly string[];
  personHome: string;
  /** This program as its lines tell the person to type it (`typedProgram`); else its name alone. */
  program?: string;
  /** This computer's system: the control socket's path is measured for it. */
  platform: NodeJS.Platform;
  stdout: Writable;
  /** Root, for `pair`: the computer's administrator, whose code never waits for a yes. */
  euid?: number;
  /** Where `pair` run as root opens its socket; /tmp, but for tests. */
  terminalFolder?: string;
  /**
   * `pair --mine`'s questions in the Terminal: `prompt` written, the line typed back; undefined once
   * nothing more can be typed.
   */
  question?: (prompt: string) => Promise<string | undefined>;
}

/** The arguments of a command that reaches the engine; `json` only where the command takes it. */
const parseControlArgs = (argv: readonly string[], forPair: boolean, json = false) =>
  parseArgs({
    args: [...argv],
    options: {
      home: { type: "string" },
      ...(forPair && {
        host: { type: "string" },
        tailscale: { type: "boolean" },
        here: { type: "boolean" },
        lan: { type: "boolean" },
        "new-key": { type: "boolean" },
        "renew-for": { type: "string" },
        mine: { type: "boolean" },
      }),
      ...(json && { json: { type: "boolean" } }),
    },
    strict: true,
    allowPositionals: false,
  }).values as {
    home?: string;
    host?: string;
    tailscale?: boolean;
    here?: boolean;
    lan?: boolean;
    "new-key"?: boolean;
    "renew-for"?: string;
    mine?: boolean;
    json?: boolean;
  };

/** Why the tunnel can't be turned on or off, as a sentence. */
const TUNNEL_REASONS: Readonly<Record<string, string>> = {
  "not-found": "Tailscale is not on this computer.",
  "not-signed-in": "Tailscale is not signed in.",
  "not-running": "Tailscale is not running.",
  "no-https": "Tailscale has no HTTPS name for this computer.",
  version: "This version of Tailscale is not one the engine can use.",
  "not-supported": "The engine does not use Tailscale on this system.",
  failed: "Tailscale did not answer as the engine expected.",
  "no-port": "Every port the engine may use on Tailscale already serves something.",
  pending: "The entry the engine added does not show yet; try again in a moment.",
  slow: "Tailscale took too long to answer.",
};
const tunnelReason = (reason: unknown): string =>
  TUNNEL_REASONS[String(reason)] ?? TUNNEL_REASONS.failed!;

/** The tunnel as `status` shows it; undefined for an engine without one. */
const tunnelOf = (status: Record<string, unknown>) =>
  (status.tunnel ?? undefined) as
    | { on: boolean; host?: string; command: string; leftover?: { command: string } }
    | undefined;

const homeFlag = (given: string | undefined): string =>
  given === undefined ? "" : ` --home ${shellWord(given)}`;

/**
 * The engine's key is gone or can't be read, in words for the Terminal: `command` with `--new-key`
 * makes a new one; none names the command just typed. Undefined for any other refusal.
 */
const noKey = (
  command: string | undefined,
  reason: string,
  program = PROGRAM_NAME,
): Refusal | undefined => {
  const how =
    command === undefined
      ? "by running the same command again with --new-key at its end"
      : `with \`${program} ${command} --new-key\``;
  return reason === KEY_GONE
    ? new Refusal(
        `The engine's key is gone. Make a new one ${how}. Devices that check the old one must then pair again.`,
        "key-gone",
      )
    : reason === KEY_UNREADABLE
      ? new Refusal(
          `The engine's key can't be read. Restart this computer first. If that doesn't help, make a new one ${how}; every device must then pair again.`,
          "key-unreadable",
        )
      : undefined;
};

/** No code, as no device can be marked as the owner's here. Undefined for any other refusal. */
const noMark = (reason: string): Refusal | undefined =>
  reason === MARK_WORDS.unconfirmable
    ? new Refusal(`${reason} No code was made.`, "mark-unconfirmable")
    : reason === MARK_WORDS.notAdministrator
      ? new Refusal(`${reason} No code was made.`, "mark-not-administrator")
      : undefined;

type ControlPlace = Pick<ControlCommandOptions, "platform" | "program"> & {
  home: string;
  given: string | undefined;
};

/** Where a command asks: its home, and what its lines name. */
const placeOf = (
  home: string,
  given: string | undefined,
  { platform, program }: ControlCommandOptions,
): ControlPlace => ({ home, given, platform, ...(program !== undefined && { program }) });

async function ask(
  { home, given, platform, program = PROGRAM_NAME }: ControlPlace,
  request: ControlRequest,
  refused: (reason: string) => Error | undefined = () => undefined,
): Promise<ControlAnswer & { ok: true }> {
  let answer: ControlAnswer;
  try {
    answer = await askControl(home, request, platform);
  } catch (error) {
    if (error instanceof NoEngineError) {
      throw new Refusal(
        `No engine is running in ${home}; start one with: ${program} serve${homeFlag(given)}`,
        "no-engine",
        { cause: error },
      );
    }
    throw error;
  }
  if (!answer.ok && answer.reason === "busy") {
    throw new Refusal("The engine is busy; try again in a moment.", "busy");
  }
  if (!answer.ok)
    throw refused(answer.reason) ?? new Error(`The engine refused: ${answer.reason}.`);
  return answer;
}

/** What `pair` says of an engine started before an update of its program, which knows less. */
const OTHER_VERSION =
  "The engine that's running is another version. Restart it, then run this again. No code was made.";

/** What ends `pair` before it is done, as Ctrl-C does. */
const ENDS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

type CodeRequest = Extract<ControlRequest, { request: "code" }>;

/** The refusals of the control socket that `pair`, run as root, repeats or puts into words. */
const ROOT_REASONS = new Set([
  "starting",
  "failed",
  "no-address",
  "slow",
  LAN_NO_ADDRESS,
  KEY_GONE,
  KEY_UNREADABLE,
]);

/** `refused` for `pair` run as root: no other text of the control socket's reaches the Terminal. */
const forRoot =
  (refused: (reason: string) => Error | undefined = () => undefined) =>
  (reason: string): Error | undefined =>
    ROOT_REASONS.has(reason) ? refused(reason) : new Error("The engine said no. No code was made.");

/**
 * Asks for a code. Run as root, it asks as the computer's administrator, whose code never waits for
 * a yes.
 */
async function askCode(
  where: ControlPlace,
  request: CodeRequest,
  options: ControlCommandOptions,
  refused: (reason: string) => Error | undefined = () => undefined,
): Promise<ControlAnswer & { ok: true }> {
  return options.euid === 0
    ? askAsAdministrator(where, request, options, refused)
    : ask(where, request, refused);
}

/**
 * The administrator's code, which comes with all about it to this program's own socket
 * (`administrator.ts`), for exactly what was asked here. The control socket says only yes or no.
 */
async function askAsAdministrator(
  where: ControlPlace,
  request: CodeRequest,
  options: ControlCommandOptions,
  refused: (reason: string) => Error | undefined,
): Promise<ControlAnswer & { ok: true }> {
  const UNCONFIRMED = "The engine couldn't confirm that the computer's administrator ran this.";
  const unconfirmed = () => new Refusal(`${UNCONFIRMED} No code was made.`, "not-administrator");
  const no = (reason: string) => {
    if (reason === "not-administrator") return unconfirmed();
    // An engine started before an update of its program.
    if (reason === "unknown request") return new Refusal(OTHER_VERSION, "not-administrator");
    return forRoot(refused)(reason);
  };
  // The person can't remove a socket root left in /tmp, so none stays when `pair` is ended.
  let socket: CodeSocket | undefined;
  // It stays set until the socket is gone: `sudo` passes a signal on, so one can come twice.
  const ended = (signal: NodeJS.Signals) => {
    socket?.close();
    for (const each of ENDS) process.off(each, ended);
    process.kill(process.pid, signal);
  };
  const { challenge } = await ask(where, { request: "administrator-challenge" }, no);
  for (const signal of ENDS) process.on(signal, ended);
  try {
    socket = openCodeSocket(challenge, SYSTEM_CLOCK, options.terminalFolder);
    if (socket === undefined) throw unconfirmed();
    const { request: _, ...asked } = request;
    const administrators = {
      request: "administrator-code",
      challenge: challenge as string,
    } as const;
    const { ok: _yes, ...more } = await ask(where, { ...administrators, ...asked }, no);
    // The engine says yes and nothing else: an answer with more in it isn't its own.
    const made = Object.keys(more).length === 0 ? socket.take(asked) : undefined;
    // The engine may have made one: only that it came here alone, for what was asked, isn't sure.
    if (made === undefined) throw new Refusal(UNCONFIRMED, "not-administrator");
    return { ok: true, ...made };
  } finally {
    socket?.close();
    for (const signal of ENDS) process.off(signal, ended);
  }
}

/** What the engine says to `pair --mine`, every field checked; undefined for anything else. */
type MarkSaid =
  | { wrong: number }
  | { device: { name: string; joinedAt: number; sends: boolean } }
  | { end: "gone" | "failed" | "unconfirmable" }
  | { marked: true };

function markSaid(line: string | undefined): MarkSaid | undefined {
  if (line === undefined) return undefined;
  let read: unknown;
  try {
    read = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof read !== "object" || read === null || Array.isArray(read)) return undefined;
  const said = read as Record<string, unknown>;
  const keys = Object.keys(said);
  if (keys.length !== 1) return undefined;
  const { wrong, device, end, marked } = said;
  if (Number.isInteger(wrong) && (wrong as number) >= 0) return { wrong: wrong as number };
  if (end === "gone" || end === "failed" || end === "unconfirmable") return { end };
  if (marked === true) return { marked };
  if (typeof device !== "object" || device === null) return undefined;
  const { name, joinedAt, sends, ...more } = device as Record<string, unknown>;
  const right =
    Object.keys(more).length === 0 &&
    // Printed in the Terminal: one line of what can be seen, as a device's name always is.
    isDeviceName(name) &&
    typeof sends === "boolean" &&
    Number.isInteger(joinedAt) &&
    (joinedAt as number) > 0 &&
    (joinedAt as number) <= 8.64e15;
  return right ? { device: { name, joinedAt: joinedAt as number, sends } } : undefined;
}

/**
 * `pair --mine`, as root: the code a device shows goes to the engine on a socket only root could
 * open (`administrator.ts`), the engine names that device and when it joined, and only a yes typed
 * here marks it. The code goes nowhere else.
 */
async function markAsAdministrator(
  where: ControlPlace,
  options: ControlCommandOptions,
): Promise<void> {
  const { stdout, question = askInTerminal(stdout) } = options;
  const unconfirmed = () =>
    new Refusal(
      `The engine couldn't confirm that the computer's administrator ran this. ${MARK_WORDS.nothingChanged}`,
      "not-administrator",
    );
  const no = (reason: string) => {
    if (reason === "not-administrator") return unconfirmed();
    if (reason === "unknown request") {
      return new Refusal(
        `The engine that's running is another version. Restart it, then run this again. ${MARK_WORDS.nothingChanged}`,
        "not-administrator",
      );
    }
    return forRoot()(reason);
  };
  const nothing = () => new Refusal(MARK_WORDS.nothingChanged, "failed");
  let code = await question(MARK_WORDS.typeCode);
  if (code === undefined) throw nothing();
  // The person can't remove a socket root left in /tmp, so none stays when `pair` is ended.
  let socket: MarkSocket | undefined;
  const ended = (signal: NodeJS.Signals) => {
    socket?.close();
    for (const each of ENDS) process.off(each, ended);
    process.kill(process.pid, signal);
  };
  const { challenge } = await ask(where, { request: "administrator-challenge" }, no);
  for (const signal of ENDS) process.on(signal, ended);
  try {
    socket = openMarkSocket(challenge, SYSTEM_CLOCK, options.terminalFolder);
    if (socket === undefined) throw unconfirmed();
    const { ok: _yes, ...more } = await ask(
      where,
      { request: "administrator-mark", challenge: challenge as string },
      no,
    );
    // The engine says yes and nothing else, and is the one connection to the socket.
    const talk = Object.keys(more).length === 0 ? await socket.one(MARK_ANSWER_MS) : undefined;
    if (talk === undefined) throw unconfirmed();
    let said: MarkSaid | undefined;
    for (;;) {
      talk.say({ code });
      said = markSaid(await talk.hear(MARK_HEAR_MS));
      if (said === undefined || !("wrong" in said)) break;
      if (said.wrong === 0) throw new Refusal(MARK_WORDS.noneWaiting, "failed");
      stdout.write(`${MARK_WORDS.noneWaiting}\n`);
      code = await question(MARK_WORDS.typeCode);
      if (code === undefined) throw nothing();
    }
    if (said !== undefined && "end" in said && said.end === "gone")
      throw new Refusal(MARK_WORDS.goneDevice, "failed");
    if (said === undefined || !("device" in said)) throw unconfirmed();
    const { name, joinedAt, sends } = said.device;
    const when = new Date(joinedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    stdout.write(`${MARK_WORDS.joined(name, when)}\n`);
    const yes = /^\s*y(es)?\s*$/i.test((await question(MARK_WORDS.question(name, sends))) ?? "");
    const sent = talk.say({ yes });
    if (!yes) {
      stdout.write(`${MARK_WORDS.nothingChanged}\n`);
      return;
    }
    const done = markSaid(await talk.hear(MARK_HEAR_MS));
    if (done !== undefined && "marked" in done) {
      stdout.write(`${MARK_WORDS.marked(name)}\n`);
      return;
    }
    if (done !== undefined && "end" in done) {
      throw done.end === "unconfirmable"
        ? new Refusal(MARK_WORDS.unconfirmable, "not-administrator")
        : new Refusal(MARK_WORDS[done.end](name), "failed");
    }
    // The engine may have marked it, unless the yes never went.
    throw sent ? new Refusal(MARK_WORDS.unheard(name), "failed") : unconfirmed();
  } finally {
    socket?.close();
    for (const signal of ENDS) process.off(signal, ended);
  }
}

/** How long `pair --mine` waits for the engine's connection to show, once the engine said it is. */
const MARK_ANSWER_MS = 2000;

/** A question asked in this Terminal, its answer read from standard input. */
const askInTerminal =
  (stdout: Writable) =>
  async (prompt: string): Promise<string | undefined> => {
    const { createInterface } = await import("node:readline/promises");
    const lines = createInterface({ input: process.stdin, output: stdout, terminal: false });
    const closed = new Promise<undefined>((resolve) =>
      lines.once("close", () => resolve(undefined)),
    );
    try {
      return await Promise.race([lines.question(prompt), closed]);
    } finally {
      lines.close();
    }
  };

/**
 * `--new-key`: a new key for the engine, where its last one is gone or can't be read. Run as root,
 * the command to move the old one by hand isn't printed: it comes from the control socket. Answers
 * whether it made one: an engine with a key to show makes no other.
 */
async function renewKey(where: ControlPlace, root = false, engineId?: string): Promise<boolean> {
  const made = await ask(
    where,
    { request: "key-renew", ...(engineId !== undefined && { engineId }) },
    root ? forRoot() : (reason) => new Refusal(reason, "failed"),
  );
  if (typeof made.byHand !== "string") return made.made === true;
  throw new Refusal(
    root
      ? "The engine can't move the old key. Run the same command without sudo to see how to move it by hand. No code was made."
      : `The engine can't move the old key. Move it by hand, then try again: ${made.byHand}`,
    "key-unreadable",
  );
}

/**
 * Makes a code and prints it with the address and the link a phone opens; with `--json`, one
 * object: `{ code, codeId, host, expiresAt, key }`, `host` null for a code for this computer itself,
 * `key` the engine's, `pin` for a code for the local network, and `waitsForMark` where the device
 * then waits to be marked as the owner's. With no `--host`, `--tailscale` or
 * kept host, the code carries the host the engine's tunnel serves it at, else it is for the local
 * network while the engine listens there; `--lan` asks for one for the local network on purpose.
 * Its link carries the engine's pin. `--here` makes a code for this computer itself: for a client
 * that reaches the engine on its own loopback (through a forward from another computer, say). It
 * prints only the code, when it ends and a link with the engine's key and this computer's own
 * address, with `--json` `{ code, codeId, expiresAt, port, engineId, key }` (the port, id and key of
 * the engine that made the code, from the same answer), and writes nothing to the engine's settings.
 * `--new-key` has the engine make a new key first, where its last one is gone or can't be read; only
 * `--here --json` needs none, and gives a code without `key` then. Run as root, it neither
 * reads nor writes those settings, and gives no address but one typed with `--host` or the engine's
 * own.
 */
export async function runPair(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, true, true);
  const home = homeOf(values.home, options.personHome);
  const { platform } = options;
  // The app over SSH asks only for renewal on the engine it knows. No setup code is needed.
  const engineId = values["renew-for"];
  if (engineId !== undefined) {
    if (!engineId || Object.keys(values).some((key) => key !== "home" && key !== "renew-for"))
      throw new Refusal("--renew-for takes an engine id and only goes with --home.", "usage");
    await renewKey(placeOf(home, values.home, options), options.euid === 0, engineId);
    return;
  }
  if (values.mine === true) {
    const { host, tailscale, here, lan, "new-key": newKey, json } = values;
    if (host !== undefined || [tailscale, here, lan, newKey, json].includes(true))
      throw new Refusal(MARK_WORDS.mineAlone, "usage");
    if (platform !== "darwin") throw new Refusal(MARK_WORDS.unavailable, "platform");
    if (options.euid !== 0)
      throw new Refusal(MARK_WORDS.needsSudo(options.program ?? PROGRAM_NAME), "not-administrator");
    return markAsAdministrator(placeOf(home, values.home, options), options);
  }
  if (values.tailscale === true && values.host !== undefined) {
    throw new Refusal("--tailscale and --host can't be given together.", "usage");
  }
  if (values.lan === true) {
    const { host, tailscale, here, "new-key": newKey } = values;
    if (host !== undefined || tailscale === true || here === true || newKey === true) {
      throw new Refusal(
        "--lan can't be given with --host, --tailscale, --here or --new-key.",
        "usage",
      );
    }
    return pairLan(home, values, options);
  }
  if (values.here === true) {
    if (values.host !== undefined || values.tailscale === true) {
      throw new Refusal("--here can't be given with --host or --tailscale.", "usage");
    }
    if (values["new-key"] === true && values.json === true) {
      throw new Refusal("--here can't be given with both --new-key and --json.", "usage");
    }
    return pairHere(home, values, options);
  }
  let given: string | undefined;
  if (values.host !== undefined) {
    given = hostName(values.host);
    if (given === undefined)
      throw new Refusal("--host takes a name, with a port when it is not 443.", "usage");
  }
  const root = options.euid === 0;
  const where = placeOf(home, values.home, options);
  // As root, nothing a device could be given comes from the home or the control socket.
  const status = root ? undefined : await ask(where, { request: "status" });
  const renewed = values["new-key"] === true ? { made: await renewKey(where, root) } : undefined;
  let host = given ?? (values.tailscale === true || root ? undefined : readKept(home).host);
  if (values.tailscale === true) {
    const on = await ask(where, { request: "tunnel-on" }, root ? forRoot() : undefined);
    if (on.result !== "on") {
      const again = root ? undefined : await ask(where, { request: "status" });
      const command = again && tunnelOf(again)?.command;
      const byHand = command === undefined ? "" : ` To serve the engine by hand: ${command}`;
      throw new Refusal(`${tunnelReason(on.reason)}${byHand}`, "tunnel");
    }
    if (!root) host = on.host as string;
  }
  // Root writes nothing in the person's home.
  if (given !== undefined && !root) keep(home, { host: given });
  const program = options.program ?? PROGRAM_NAME;
  // With no host, the engine gives the one its tunnel serves it at, and makes no code without one.
  const noAddress = (reason: string) =>
    reason === "no-address"
      ? new Refusal(
          root
            ? "This engine has no address of its own. Run the same command again with --host <name>, the address you reach it at, or with --tailscale, which adds one on Tailscale."
            : `This engine can only be reached from this computer. Give the address a tunnel serves port ${status?.port as number} at, with: ${program} pair${homeFlag(values.home)} --host <name>; or let the engine add one on Tailscale, with: ${program} pair${homeFlag(values.home)} --tailscale`,
          "no-address",
        )
      : reason === "slow"
        ? new Refusal(`${tunnelReason(reason)} No code was made.`, "slow")
        : (noKey(`pair${homeFlag(values.home)}`, reason, options.program) ?? noMark(reason));
  const answer = await onItsPort(
    () =>
      askCode(
        where,
        host === undefined ? { request: "code" } : { request: "code", host },
        options,
        noAddress,
      ),
    where,
    options,
    renewed,
  );
  // Run as root, `pair` takes only the engine's own address, or one typed.
  const typed = host?.startsWith("[") ? `'${host}'` : host;
  const flag = typed === undefined || values.tailscale === true ? "" : ` --host ${typed}`;
  printCode(answer, values.json === true, options, flag);
}

/** What another program on the engine's port stops, and what to do; `made`: with a new key. */
const portHeld = (port: number, again: string, made = false): string =>
  `${made ? "The new key was made. " : ""}Another program on this computer is using port ${port}. Close it, then run ${again}`;

/**
 * The code `make` asks for. Refused as the engine has no address, while another program holds the
 * port it listens on for other computers: the engine tries that port again now, and the refusal
 * names it when it is still held. `renewed`: `--new-key` was given, and whether it made a key, so
 * the command to run again is the one without it. Run as root, nothing more is asked or said.
 */
async function onItsPort(
  make: () => Promise<ControlAnswer & { ok: true }>,
  where: ControlPlace,
  options: ControlCommandOptions,
  renewed?: { made: boolean },
): Promise<ControlAnswer & { ok: true }> {
  try {
    return await make();
  } catch (error) {
    if (options.euid === 0 || !(error instanceof Refusal)) throw error;
    if (error.reason !== "no-address" && error.message !== LAN_NO_ADDRESS) throw error;
    const { lan } = await ask(where, { request: "status" });
    const { reason, port } = (lan ?? {}) as Partial<ShellLan>;
    if (reason !== "port-taken" || port === undefined) throw error;
    const again =
      renewed === undefined
        ? "this again."
        : `this: ${options.program ?? PROGRAM_NAME} pair${homeFlag(where.given)}`;
    const words = portHeld(port, again, renewed?.made);
    await ask(where, { request: "lan-on" }, (refused) =>
      refused === lanPortTaken(port) ? new Refusal(words, error.reason) : error,
    );
    return make();
  }
}

const NOBODY = "No other device can say yes yet.";

/**
 * The line under a code whose device will wait, as the engine says with it (`ServerOwner.codeWaits`,
 * `codeInstead`): whose yes it waits for or, with no device to give one, what works in its place.
 * `flag`: this `pair`'s own, for the administrator's. Only on a Mac does `sudo` keep the person's
 * home, where `pair` looks for the engine.
 */
function waitLines(answer: ControlAnswer & { ok: true }, flag: string, platform: string): string[] {
  const { waits, instead } = answer;
  if (waits === true) return ["It waits for your yes on a device that's already connected."];
  if (typeof instead !== "string") return [];
  if (instead === "app")
    return [`${NOBODY} Make the code in the app instead: Settings › Computers.`];
  if (instead === "account")
    return [
      `${NOBODY} An administrator of this computer can make your account an administrator too. Then run this again. Your account can be changed back afterwards.`,
    ];
  if (instead === "administrator" && platform === "darwin")
    return [`${NOBODY} Run this with sudo, as this computer's administrator.`];
  if (instead === "administrator" || instead === "nobody") return [NOBODY];
  return [`${NOBODY} Make the code with the administrator's command instead: ${instead}${flag}`];
}

/** A code made, as `pair` prints it: the code, when it ends, the address and the link. */
function printCode(
  answer: ControlAnswer & { ok: true },
  json: boolean,
  { stdout, platform }: ControlCommandOptions,
  flag: string,
): void {
  const code = answer.code as string;
  const [pin, key] = [answer.pin, answer.key].map((each) =>
    typeof each === "string" ? each : undefined,
  );
  if (json) {
    const expiresAt = new Date(answer.expiresAt as number).toISOString();
    const { codeId } = answer;
    const keys = { ...(pin && { pin }), ...(key && { key }) };
    const mark = answer.waitsForMark === true && { waitsForMark: true };
    const made = { code, codeId, host: answer.host ?? null, expiresAt, ...keys, ...mark };
    stdout.write(`${JSON.stringify(made)}\n`);
    return;
  }
  const host = answer.host as string;
  const expires = new Date(answer.expiresAt as number).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  stdout.write(
    [
      `Code: ${code}`,
      `Good once, until ${expires}.`,
      ...waitLines(answer, flag, platform),
      `Address: ${host}`,
      `Link: ${pairLink(host, code, pin, key)}`,
      "",
    ].join("\n"),
  );
}

/** `pair --lan`: a code for the local network, refused when the engine does not listen there. */
async function pairLan(
  home: string,
  values: { home?: string; json?: boolean },
  options: ControlCommandOptions,
): Promise<void> {
  const where = placeOf(home, values.home, options);
  const make = () =>
    askCode(
      where,
      { request: "code", lan: true },
      options,
      (reason) =>
        noKey(`pair${homeFlag(values.home)}`, reason, options.program) ??
        noMark(reason) ??
        new Refusal(reason, "lan"),
    );
  const answer = await onItsPort(make, where, options);
  printCode(answer, values.json === true, options, " --lan");
}

/**
 * `pair --here`: a code for this computer itself, when it ends, and a link that names the engine's
 * key; nothing kept. With `--json`, the port, id and key of the engine that made it in the link's
 * place, from the same answer.
 */
async function pairHere(
  home: string,
  values: { home?: string; json?: boolean; "new-key"?: boolean },
  options: ControlCommandOptions,
): Promise<void> {
  const where = placeOf(home, values.home, options);
  const json = values.json === true;
  if (values["new-key"] === true) await renewKey(where, options.euid === 0);
  // Without the engine's key there is no link, and no screen takes the code alone.
  const request = { request: "code", host: null, ...(!json && { link: true as const }) } as const;
  const answer = await askCode(where, request, options, (reason) =>
    reason === "unknown request" ? new Refusal(OTHER_VERSION, "failed") : noKey(undefined, reason),
  );
  const code = answer.code as string;
  const expiresAt = new Date(answer.expiresAt as number);
  if (json) {
    const { codeId, port, engineId, key } = answer;
    const made = { code, codeId, expiresAt: expiresAt.toISOString(), port, engineId, key };
    options.stdout.write(`${JSON.stringify(made)}\n`);
    return;
  }
  const expires = expiresAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  // The port and the key come from where the code did: the control socket, or as root its own.
  const link = pairLink(
    `127.0.0.1:${answer.port as number}`,
    code,
    undefined,
    answer.key as string,
  );
  options.stdout.write(
    [
      `Code: ${code}`,
      `Good once, until ${expires}, from this computer only.`,
      ...waitLines(answer, " --here", options.platform),
      `Link: ${link}`,
      "",
    ].join("\n"),
  );
}

/**
 * Prints the engine's port and id, and whether sharing is on. With `--json`, one object: `running`
 * and `home`, and for a running engine its port, id, version, sharing, devices and tunnel; with
 * none running, `{ running: false, home }` and the exit code 1, as the sentence has. Each has
 * `lastUpdate`, and the sentences end with it, but for an engine not open to apps, whose own line
 * says what its update came to. Gives the exit code.
 */
export async function runStatus(
  options: ControlCommandOptions & {
    /** How the service that runs a home is, when no engine answers there (`serviceStateOf`). */
    serviceState?: (home: string) => Promise<ServiceState | undefined>;
    /** How the last update of this program ended (`lastUpdateOf`); none for one not from a release. */
    lastUpdate?: (home: string) => UpdateSaid | undefined;
  },
): Promise<number> {
  const values = parseControlArgs(options.argv, false, true);
  const home = homeOf(values.home, options.personHome);
  const json = values.json === true;
  const updated = options.lastUpdate?.(home);
  const lastUpdate = lastUpdateJson(updated);
  /** Its line after `said`, of an engine on `version`. */
  const withUpdate = (said: string, version?: string): string => {
    const command = `${options.program ?? PROGRAM_NAME} update${homeFlag(values.home)}`;
    return updated === undefined ? said : `${said}\n${lastUpdateLine(updated, command, version)}`;
  };
  // An engine not open to apps answers its status with why (`ClosedControl`), never `ok`.
  const closed = await askControl(home, { request: "status" }, options.platform).catch(
    () => undefined,
  );
  if (closed?.ok === false && (closed.reason === "settling" || closed.reason === "held")) {
    options.stdout.write(
      json
        ? `${JSON.stringify({ ...closedStatus(home, closed), lastUpdate })}\n`
        : closedLine(closed, options.program),
    );
    return 1;
  }
  let status: ControlAnswer & { ok: true };
  try {
    status = await ask(placeOf(home, values.home, options), { request: "status" });
  } catch (error) {
    if (!(error instanceof Refusal) || error.reason !== "no-engine") throw error;
    // No engine answers: its service may be installed and not loaded, as one an update from
    // before stopped and never started again. That is said, with what starts it.
    const service = await options.serviceState?.(home).catch(() => undefined);
    const down = service === "unloaded" || service === "stopped" ? service : undefined;
    if (json) {
      options.stdout.write(
        `${JSON.stringify({ running: false, home, ...(down && { service: down }), lastUpdate })}\n`,
      );
      return 1;
    }
    if (down === undefined)
      throw new Refusal(withUpdate(error.message), error.reason, { cause: error });
    const said = `No engine is running in ${home}: its service is installed but ${down === "unloaded" ? "not loaded" : "stopped"}. To start it, run \`${options.program ?? PROGRAM_NAME} service install${homeFlag(values.home)}\`.`;
    options.stdout.write(`${withUpdate(said)}\n`);
    return 1;
  }
  if (json) {
    const { port, engineId, version, sharing, devices, tunnel, lan } = status;
    const { copied } = status;
    const shown = {
      ...{ running: true, home, port, engineId, version, sharing, devices, tunnel, lan },
      ...(copied !== undefined && { copied }),
    };
    options.stdout.write(`${JSON.stringify({ ...shown, lastUpdate })}\n`);
    return 0;
  }
  const devices = status.devices as number;
  const sharing =
    status.sharing === true
      ? `Sharing is on, with ${devices} ${devices === 1 ? "device" : "devices"}.`
      : "Sharing is off.";
  const listens = `The engine ${String(status.engineId)} listens on 127.0.0.1:${String(status.port)}.`;
  const program = options.program ?? PROGRAM_NAME;
  const copied =
    status.copied === undefined
      ? ""
      : `\nIt was copied from another computer, and its bots don't work here. If they should, run: ${program} copied here${homeFlag(values.home)}${status.copied === "asking" ? `\nIf not, run: ${program} copied not-here${homeFlag(values.home)}` : ""}`;
  options.stdout.write(
    `${withUpdate(`${listens}\n${sharing}${copied}`, status.version as string | undefined)}\n`,
  );
  return 0;
}

/** `status --json` for an engine not open to apps. */
function closedStatus(home: string, said: ControlAnswer & { ok: false }): object {
  const { version, schema } = said;
  if (said.reason === "settling") return { running: false, home, starting: true, version, schema };
  const { why, failures, reads, detail, service, copyGone } = said;
  const held = { why, version, failures, schema, reads, detail, service: service === true };
  return {
    running: false,
    home,
    held: { ...held, ...(copyGone === true && { copyGone }) },
  };
}

/** What `status` says of an engine not open to apps. */
export function closedLine(said: ControlAnswer & { ok: false }, program = PROGRAM_NAME): string {
  const { version, failures, detail, service, copyGone } = said as Record<string, unknown>;
  if (said.reason === "settling") {
    return `The engine ${String(version)} is starting. It has changed its record for the new version and opens to apps in a few seconds.\n`;
  }
  const named = typeof detail === "string" && detail !== "";
  const told = named ? detail : "it ended before it said why";
  const whole = /[.!?]$/.test(told);
  const why = whole ? told : `${told}.`;
  // A start after a hold tries again: for an engine its service runs, `service install` restarts
  // it. One started any other way has no command that does, so none is said.
  const again =
    service === true
      ? ` To try again once the cause is fixed, run \`${program} service install\`.`
      : "";
  const back = ` To go back to the version before, run \`${program} update --back\`.`;
  if (said.why === "blocked") {
    // Nothing is decided yet, and the version before would meet the same: no way back is named.
    const next =
      service === true
        ? " It tries again by itself every five minutes."
        : " Once that is fixed, start it again.";
    return `The engine ${String(version)} is not open to apps. ${why} Your record is safe, and the engine is staying closed until it can go on.${next}\n`;
  }
  if (said.why === "no-copy") {
    // An engine from before said an error's code alone, or a part of a sentence.
    const [inside, after] = !named ? ["", ""] : whole ? ["", ` ${told}`] : [` (${told})`, ""];
    return `The engine ${String(version)} is not open to apps. It could not keep a copy of its record before changing it${inside}, so it is staying closed and the update wasn't installed.${after}${again}${back}\n`;
  }
  if (copyGone === true) {
    // The version before can't read the record as it is, so `update --back` is refused, and `update`
    // finishes the switch to this version before it looks for another: neither is a way out for one
    // its service runs.
    const newer =
      service === true
        ? ""
        : " If it still can't start, install a newer version once there is one.";
    return `The engine ${String(version)} is not open to apps. It failed to start ${String(failures)} times in a row, so it is staying closed. It could not put its record back as it was before the update, because the copy it made first is gone or can't be used. The record is still there, changed for ${String(version)}, and the version before can't read it. The last failure: ${why}${again}${newer}\n`;
  }
  return `The engine ${String(version)} is not open to apps. It failed to start ${String(failures)} times in a row, so it is staying closed. Its record was put back. The last failure: ${why}${again}${back}\n`;
}

/**
 * Turns the engine's own entry on Tailscale on and says the host it serves the engine at, as
 * `pair --tailscale` does without making a code. With `--json`, one object: `{ on, host, port }`,
 * as the engine's status then says them (`host` the name alone), or `{ on: false }`.
 */
export async function runTunnelOn(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false, true);
  const home = homeOf(values.home, options.personHome);
  const where = placeOf(home, values.home, options);
  const unavailable = (reason: string) =>
    reason === TUNNEL_NOT_AVAILABLE.refused ? new Refusal(reason, "tunnel") : undefined;
  const on = await ask(where, { request: "tunnel-on" }, unavailable);
  if (on.result !== "on") {
    const command = tunnelOf(await ask(where, { request: "status" }))?.command;
    const byHand = command === undefined ? "" : ` To serve the engine by hand: ${command}`;
    const reason = on.reason === "slow" ? "slow" : "tunnel";
    throw new Refusal(`${tunnelReason(on.reason)}${byHand}`, reason);
  }
  const shown = tunnelOf(await ask(where, { request: "status" }));
  const host = shown?.on === true ? shown.host : undefined;
  if (values.json === true) {
    const at = host?.lastIndexOf(":") ?? -1;
    const served =
      host === undefined
        ? { on: false }
        : at === -1
          ? { on: true, host, port: 443 }
          : { on: true, host: host.slice(0, at), port: Number(host.slice(at + 1)) };
    options.stdout.write(`${JSON.stringify(served)}\n`);
    return;
  }
  options.stdout.write(
    host === undefined
      ? `${tunnelReason("pending")}\n`
      : `Tailscale serves this engine at ${host}.\n`,
  );
}

/** Why `tunnel off` removed nothing; with `pending`, what the engine still does. */
const offFailed = (reason: unknown): string =>
  reason === "pending"
    ? "The entry the engine added does not show yet, so nothing was removed. The engine removes it if it shows within two minutes of the add."
    : `${tunnelReason(reason)}${reason === "slow" ? "" : " Nothing was removed."}`;

/** Removes the engine's own entry on Tailscale, and names what it leaves for a person to remove. */
export async function runTunnelOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = placeOf(home, values.home, options);
  const off = await ask(where, { request: "tunnel-off" });
  const lines =
    off.result === "failed"
      ? [offFailed(off.reason)]
      : off.removed === true
        ? ["The engine's entry on Tailscale is removed."]
        : off.entry === "not-ours"
          ? [
              `The entry serving this engine on Tailscale was not added by it; to remove it by hand: ${String(off.command)}`,
            ]
          : off.entry === "none"
            ? ["No entry on Tailscale serves this engine."]
            : ["The entry the engine added is no longer there as it was; nothing was removed."];
  const leftover = tunnelOf(await ask(where, { request: "status" }))?.leftover;
  if (leftover !== undefined) {
    lines.push(
      `An entry the engine added for an earlier port is still there; to remove it by hand: ${leftover.command}`,
    );
  }
  options.stdout.write(`${lines.join("\n")}\n`);
}

/**
 * Turns the engine's listener on the local network on, and says where it listens. `--port <n>`
 * listens on that port and keeps it in place of the kept one (4791 the first time). `--new-key`, as
 * for `pair`.
 */
export async function runLanOn(options: ControlCommandOptions): Promise<void> {
  const { values } = parseArgs({
    args: [...options.argv],
    options: { home: { type: "string" }, port: { type: "string" }, "new-key": { type: "boolean" } },
    strict: true,
    allowPositionals: false,
  });
  const home = homeOf(values.home, options.personHome);
  const given = parsePort(values.port);
  const where = placeOf(home, values.home, options);
  const request = { request: "lan-on" as const, ...(given === undefined ? {} : { port: given }) };
  const renewed = values["new-key"] === true ? { made: await renewKey(where) } : undefined;
  const on = await ask(where, request, (reason) => {
    const held = Number(/\d+/.exec(reason)?.[0]);
    // The command to run again is the one without `--new-key`.
    if (renewed !== undefined && reason === lanPortTaken(held)) {
      const flags = `${homeFlag(values.home)}${given === undefined ? "" : ` --port ${given}`}`;
      const again = `this: ${options.program ?? PROGRAM_NAME} lan on${flags}`;
      return new Refusal(portHeld(held, again, renewed.made), "lan");
    }
    return (
      noKey(`lan on${homeFlag(values.home)}`, reason, options.program) ?? new Refusal(reason, "lan")
    );
  });
  const port = Number(on.port);
  const first = Array.isArray(on.addresses) ? (on.addresses[0] as string | undefined) : undefined;
  options.stdout.write(
    first === undefined
      ? `The engine listens on the local network on port ${port}; this computer has no address there now.\n`
      : `The engine listens on the local network at ${first}:${port}.\nTo let a device in, run: ${options.program ?? PROGRAM_NAME} pair${homeFlag(values.home)}\n`,
  );
}

/** Turns the engine's listener on the local network off; its devices keep their sessions. */
export async function runLanOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = placeOf(home, values.home, options);
  await ask(where, { request: "lan-off" }, (reason) => new Refusal(reason, "lan"));
  options.stdout.write("The engine no longer listens on the local network.\n");
}

/**
 * `copied here` or `copied not-here`: whether the bots of an engine that was copied to this computer
 * work on it. For an engine with no window; the app asks the same.
 */
export async function runCopied(options: ControlCommandOptions, here: boolean): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = placeOf(home, values.home, options);
  await ask(where, { request: "copied", here }, (reason) => new Refusal(reason, "failed"));
  options.stdout.write(
    here
      ? "The bots work on this computer now. What came due before is shown as missed.\n"
      : `The bots don't work on this computer. To change that, run: ${options.program ?? PROGRAM_NAME} copied here${homeFlag(values.home)}\n`,
  );
}

/** Turns sharing off: every device is let go. */
export async function runSharingOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  await ask({ home, given: values.home, platform: options.platform }, { request: "sharing-off" });
  options.stdout.write("Sharing is off. Every device has to pair again.\n");
}
