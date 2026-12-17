// `clawtrate-engine serve`, `pair`, `status` and `sharing off`: the engine on a computer nobody
// sits at. `serve` runs it in the foreground; the others reach it through its control socket, or
// on Windows its control channel, once its home has been checked (`home-windows.ts`).
// `status` and `pair` take `--json`: one JSON object on standard output in place of the sentences.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { AgentAdapter } from "@clawtrate/agents";
import type { AgentSetUp } from "./agents/setup.ts";
import { askControl, NoEngineError, type ControlAnswer, type ControlRequest } from "./control.ts";
import { askWindowsControl } from "./control-windows.ts";
import { checkWindowsHome } from "./home-windows.ts";
import { hostName } from "./devices/devices.ts";
import { Refusal } from "./refusal.ts";
import {
  openServiceLog,
  rootRefused,
  rotateServiceLog,
  SERVICE_ENV,
  type ServiceState,
} from "./service.ts";
import type { ImportFrom } from "./import/work.ts";
import type { TrashPlace } from "./bots/trash.ts";
import type { Computer } from "./situation.ts";
import type { LanSetUp } from "./lan/lan.ts";
import { logTo, startEngine, type Engine } from "./start.ts";
import type { StartUpdate } from "./update-calls.ts";
import { addArgs, removeArgs } from "./tunnel/tailscale.ts";
import { TUNNEL_NOT_AVAILABLE, type TunnelStarter } from "./tunnel/tunnel.ts";

/** The port `serve` listens on when none was given and none was kept. */
export const DEFAULT_SERVE_PORT = 4790;
/** What `pair` keeps in the home: the address a device is given. The port is in the record. */
export const SERVE_FILE = "serve.json";

/** `serve`'s home when none is given: a folder of its own, apart from the app's engine. */
export const defaultServeHome = (personHome: string): string =>
  join(personHome, ".clawtrate-engine");

/** The link a phone opens to pair; with `pin`, the engine's key a phone pins on the local network. */
export const pairLink = (host: string, code: string, pin?: string): string =>
  `clawtrate://pair?${new URLSearchParams({ host, code, ...(pin === undefined ? {} : { pin }) }).toString()}`;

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
  computer?: Computer;
  /** The notifications' sender; none sends nothing. */
  pushUrl?: string;
  /** `CLAWTRATE_ENGINE_PUSH_URL` is set but can't be used: said once, at the start. */
  pushUnusable?: true;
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
}

export interface Serving {
  engine: Engine;
  /** Resolves once the engine has closed. */
  closed: Promise<void>;
}

/** Starts the engine in its home and keeps it running until `stop` aborts. */
export async function runServe(options: RunServeOptions): Promise<Serving> {
  if (options.euid === 0) throw rootRefused();
  const { values } = parseArgs({
    args: [...options.argv],
    options: { home: { type: "string" }, port: { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const asked = homeOf(values.home, options.personHome);
  const port = parsePort(values.port);
  // On Windows, the home is made private when missing, and refused when another account could
  // open or replace it, before anything in it is read; from then on it is the full path checked.
  const home = options.platform === "win32" ? (await checkWindowsHome(asked, "serve")).home : asked;
  // A settings file that can't be read or understood fails the start before anything else.
  const kept = readKept(home);
  const underService = options.env[SERVICE_ENV] === "1";
  // Under the service on Windows, where a task gives no output of its own, the engine writes its
  // log to the home's `service.log` itself, with why a start failed.
  const log = options.platform === "win32" && underService ? openServiceLog(home) : undefined;
  if (log === undefined) rotateServiceLog(home, underService);
  const stdout = log ?? options.stdout;
  const { agents, env, setUp, importFrom, computer, pushUrl, makeSecret = runSecret } = options;
  // The port is the engine's to keep, in its record: the one given, else the last one, else the
  // default. A taken one fails the start with the engine's own line, never moving to another.
  const engine = await startEngine({
    home,
    ownerSecret: makeSecret(),
    // Its own unit's variable: the one thing that says no app holds this engine up.
    runsOnItsOwn: underService,
    ...(port === undefined ? {} : { port }),
    fixedPort: { fallback: DEFAULT_SERVE_PORT, free: portFree },
    agents,
    env,
    setUp,
    control: { platform: options.platform },
    ...(options.tunnel === undefined ? {} : { tunnel: announced(options.tunnel, stdout) }),
    ...(options.lan === undefined ? {} : { lan: options.lan }),
    ...(importFrom === undefined ? {} : { importFrom }),
    ...(computer && { computer }),
    ...(pushUrl === undefined ? {} : { pushUrl }),
    ...(options.pushUnusable && { pushUnusable: true }),
    ...(options.trash && { trash: options.trash }),
    ...(options.update && { update: options.update }),
    stop: options.stop,
    ...(options.programRoot === undefined ? {} : { programRoot: options.programRoot }),
    // A line its output can't take, as once that output's reader has closed, ends nothing.
    log: logTo(stdout),
  }).catch((error: unknown) => {
    log?.write(`${error instanceof Error ? error.message : String(error)}\n`);
    log?.destroy();
    throw error;
  });
  const closed = new Promise<void>((resolve, reject) => {
    const close = (): void =>
      void engine.close().then(() => {
        log?.destroy();
        resolve();
      }, reject);
    if (options.stop.aborted) return close();
    options.stop.addEventListener("abort", close, { once: true });
  });
  const flag = homeFlag({ home, given: values.home, platform: options.platform });
  // On Windows the engine has no tunnel of its own: with no host kept, a code needs the address
  // one serves it at.
  const pair = `clawtrate-engine pair${flag}`;
  const letIn =
    options.platform === "win32" && kept.host === undefined
      ? `To let a device in, give the address a tunnel serves port ${engine.port} at, with: ${pair} --host <name>`
      : `To let a device in, run: ${pair}`;
  stdout.write(
    engine.held !== undefined
      ? // Held closed: it listens nowhere, and no device can be let in.
        `The engine in ${home} is not open to apps. To see why, run \`clawtrate-engine status${flag}\`.\n`
      : [
          `The engine is running in ${home}.`,
          `It listens on 127.0.0.1:${engine.port}.`,
          letIn,
          "",
        ].join("\n"),
  );
  return { engine, closed };
}

export interface ControlCommandOptions {
  /** The arguments after the command. */
  argv: readonly string[];
  personHome: string;
  /** This computer's system: the control socket's path is measured for it. */
  platform: NodeJS.Platform;
  stdout: Writable;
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

/**
 * On Windows, where the engine does not use Tailscale, the refusal of `tunnel on`, `tunnel off`
 * and `pair --tailscale`: said before the home is checked or the engine asked, with nothing to run.
 */
const noTailscale = (platform: NodeJS.Platform): Refusal | undefined =>
  platform === "win32" ? new Refusal(tunnelReason("not-supported"), "tunnel") : undefined;

/** The tunnel as `status` shows it; undefined for an engine without one. */
const tunnelOf = (status: Record<string, unknown>) =>
  (status.tunnel ?? undefined) as
    | { on: boolean; host?: string; command: string; leftover?: { command: string } }
    | undefined;

/** The home a command reaches the engine in, as given and as used. */
interface Where {
  home: string;
  given: string | undefined;
  platform: NodeJS.Platform;
  /** On Windows, the home checked is not there: no engine runs in it. */
  missing?: boolean;
}

/**
 * `--home`, in a command a person runs again; nothing for the default home. Elsewhere it is as
 * given. On Windows it is the full path checked, which names the same home from any folder, quoted
 * for PowerShell: in single quotes, with each mark PowerShell ends such a word at, the curly ones
 * too, written twice.
 */
const homeFlag = ({ home, given, platform }: Where): string =>
  given === undefined
    ? ""
    : platform === "win32"
      ? ` --home '${home.replace(/['\u2018-\u201b]/g, "$&$&")}'`
      : ` --home ${given}`;

const noEngine = (where: Where, cause?: unknown) =>
  new Refusal(
    `No engine is running in ${where.home}; start one with: clawtrate-engine serve${homeFlag(where)}`,
    "no-engine",
    cause === undefined ? undefined : { cause },
  );

/**
 * On Windows, the home checked once before a command reads anything in it: refused when another
 * account could open its files or replace a folder on the way to them. Gives where the command
 * reaches the engine from then on: on Windows the full path checked, marked missing when it is not
 * there, since no engine runs in it.
 */
async function checkReach(where: Where): Promise<Where> {
  if (where.platform !== "win32") return where;
  const { home, found } = await checkWindowsHome(where.home, "reach");
  return { ...where, home, ...(found === "missing" && { missing: true }) };
}

/** The engine's answer as it gives it, a refusal too; with no engine there, `NoEngineError`. */
const answerOf = ({ home, platform }: Where, request: ControlRequest): Promise<ControlAnswer> =>
  platform === "win32" ? askWindowsControl(home, request) : askControl(home, request, platform);

async function ask(
  where: Where,
  request: ControlRequest,
  refused: (reason: string) => Error | undefined = () => undefined,
): Promise<ControlAnswer & { ok: true }> {
  return okOf(await answerFrom(where, request), refused);
}

/** As `answerOf`, but with no engine there the `no-engine` refusal. */
async function answerFrom(where: Where, request: ControlRequest): Promise<ControlAnswer> {
  if (where.missing === true) throw noEngine(where);
  try {
    return await answerOf(where, request);
  } catch (error) {
    if (error instanceof NoEngineError) throw noEngine(where, error);
    throw error;
  }
}

/** The answer when it is `ok`; else the engine's refusal, as `refused` says it or plainly. */
function okOf(
  answer: ControlAnswer,
  refused: (reason: string) => Error | undefined = () => undefined,
): ControlAnswer & { ok: true } {
  if (!answer.ok && answer.reason === "busy") {
    throw new Refusal("The engine is busy; try again in a moment.", "busy");
  }
  if (!answer.ok)
    throw refused(answer.reason) ?? new Error(`The engine refused: ${answer.reason}.`);
  return answer;
}

/**
 * Makes a code and prints it with the address and the link a phone opens; with `--json`, one
 * object: `{ code, codeId, host, expiresAt }`, `host` null for a code for this computer itself, and
 * `pin` for a code for the local network. With no `--host`, `--tailscale` or kept host, the code
 * carries the host the engine's tunnel serves it at, else it is for the local network while the
 * engine listens there; `--lan` asks for one for the local network on purpose. Its link carries the
 * engine's pin. `--here` makes a code for this computer itself: for a client that reaches the
 * engine on its own loopback (through a forward from another computer, say). It prints only the
 * code and when it ends, with `--json` `{ code, codeId, expiresAt, port, engineId }` (the port and
 * id of the engine that made the code, from the same answer), and writes nothing to the engine's
 * settings.
 */
export async function runPair(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, true, true);
  const home = homeOf(values.home, options.personHome);
  const { platform } = options;
  if (values.tailscale === true && values.host !== undefined) {
    throw new Refusal("--tailscale and --host can't be given together.", "usage");
  }
  if (values.lan === true) {
    if (values.host !== undefined || values.tailscale === true || values.here === true) {
      throw new Refusal("--lan can't be given with --host, --tailscale or --here.", "usage");
    }
    return pairLan(home, values, options);
  }
  if (values.here === true) {
    if (values.host !== undefined || values.tailscale === true) {
      throw new Refusal("--here can't be given with --host or --tailscale.", "usage");
    }
    return pairHere(home, values, options);
  }
  const refused = values.tailscale === true ? noTailscale(platform) : undefined;
  if (refused !== undefined) throw refused;
  let given: string | undefined;
  if (values.host !== undefined) {
    given = hostName(values.host);
    if (given === undefined)
      throw new Refusal("--host takes a name, with a port when it is not 443.", "usage");
  }
  const where = await checkReach({ home, given: values.home, platform });
  const status = await ask(where, { request: "status" });
  const port = status.port as number;
  let host = given ?? (values.tailscale === true ? undefined : readKept(where.home).host);
  if (values.tailscale === true) {
    const on = await ask(where, { request: "tunnel-on" });
    if (on.result !== "on") {
      const again = await ask(where, { request: "status" });
      const command = tunnelOf(again)?.command;
      const byHand = command === undefined ? "" : ` To serve the engine by hand: ${command}`;
      throw new Refusal(`${tunnelReason(on.reason)}${byHand}`, "tunnel");
    }
    host = on.host as string;
  }
  if (given !== undefined) keep(where.home, { host: given });
  // With no host, the engine gives the one its tunnel serves it at, and makes no code without one.
  const pair = `clawtrate-engine pair${homeFlag(where)}`;
  const orTailscale =
    noTailscale(platform) === undefined
      ? `; or let the engine add one on Tailscale, with: ${pair} --tailscale`
      : "";
  const noAddress = (reason: string) =>
    reason === "no-address"
      ? new Refusal(
          `This engine can only be reached from this computer. Give the address a tunnel serves port ${port} at, with: ${pair} --host <name>${orTailscale}`,
          "no-address",
        )
      : reason === "slow"
        ? new Refusal(`${tunnelReason(reason)} No code was made.`, "slow")
        : undefined;
  const answer = await ask(
    where,
    host === undefined ? { request: "code" } : { request: "code", host },
    noAddress,
  );
  printCode(answer, values.json === true, options.stdout);
}

/** A code made, as `pair` prints it: the code, when it ends, the address and the link. */
function printCode(answer: ControlAnswer & { ok: true }, json: boolean, stdout: Writable): void {
  const code = answer.code as string;
  const pin = typeof answer.pin === "string" ? answer.pin : undefined;
  if (json) {
    const expiresAt = new Date(answer.expiresAt as number).toISOString();
    const { codeId } = answer;
    const made = { code, codeId, host: answer.host ?? null, expiresAt, ...(pin && { pin }) };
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
      `Address: ${host}`,
      `Link: ${pairLink(host, code, pin)}`,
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
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  const answer = await ask(
    where,
    { request: "code", lan: true },
    (reason) => new Refusal(reason, "lan"),
  );
  printCode(answer, values.json === true, options.stdout);
}

/**
 * `pair --here`: a code for this computer itself, and when it ends; nothing kept. With `--json`,
 * also the port and id of the engine that made it, from the same answer of its control socket.
 */
async function pairHere(
  home: string,
  values: { home?: string; json?: boolean },
  options: ControlCommandOptions,
): Promise<void> {
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  const answer = await ask(where, { request: "code", host: null });
  const code = answer.code as string;
  const expiresAt = new Date(answer.expiresAt as number);
  if (values.json === true) {
    const { codeId, port, engineId } = answer;
    const made = { code, codeId, expiresAt: expiresAt.toISOString(), port, engineId };
    options.stdout.write(`${JSON.stringify(made)}\n`);
    return;
  }
  const expires = expiresAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  options.stdout.write(`Code: ${code}\nGood once, until ${expires}, from this computer only.\n`);
}

/**
 * Prints the engine's port and id, and whether sharing is on. With `--json`, one object: `running`
 * and `home`, and for a running engine its port, id, version, sharing, devices and tunnel; with
 * none running, `{ running: false, home }` and the exit code 1, as the sentence has. Gives the
 * exit code.
 */
export async function runStatus(
  options: ControlCommandOptions & {
    /** How the service that runs a home is, when no engine answers there (`serviceStateOf`). */
    serviceState?: (home: string) => Promise<ServiceState | undefined>;
  },
): Promise<number> {
  const values = parseControlArgs(options.argv, false, true);
  const home = homeOf(values.home, options.personHome);
  const json = values.json === true;
  let where: Where = { home, given: values.home, platform: options.platform };
  let status: ControlAnswer & { ok: true };
  try {
    where = await checkReach(where);
    // One request: an engine not open to apps answers its status with why (`ClosedControl`),
    // never `ok`, so a program that never answers is waited on once.
    const said = await answerFrom(where, { request: "status" });
    if (!said.ok && (said.reason === "settling" || said.reason === "held")) {
      options.stdout.write(
        json ? `${JSON.stringify(closedStatus(where.home, said))}\n` : closedLine(said),
      );
      return 1;
    }
    status = okOf(said);
  } catch (error) {
    if (!(error instanceof Refusal) || error.reason !== "no-engine") throw error;
    // No engine answers: its service may be installed and not loaded, as one an update from
    // before stopped and never started again. That is said, with what starts it.
    const service = await options.serviceState?.(where.home).catch(() => undefined);
    const down = service === "unloaded" || service === "stopped" ? service : undefined;
    if (json) {
      options.stdout.write(
        `${JSON.stringify({ running: false, home: where.home, ...(down && { service: down }) })}\n`,
      );
      return 1;
    }
    if (down === undefined) throw error;
    // On Windows the service is a task, which is turned off rather than not loaded.
    const unloaded = where.platform === "win32" ? "turned off" : "not loaded";
    options.stdout.write(
      `No engine is running in ${where.home}: its service is installed but ${down === "unloaded" ? unloaded : "stopped"}. To start it, run \`clawtrate-engine service install${homeFlag(where)}\`.\n`,
    );
    return 1;
  }
  if (json) {
    const { port, engineId, version, sharing, devices, tunnel, lan } = status;
    const shown = {
      running: true,
      home: where.home,
      port,
      engineId,
      version,
      sharing,
      devices,
      tunnel,
      lan,
    };
    options.stdout.write(`${JSON.stringify(shown)}\n`);
    return 0;
  }
  const devices = status.devices as number;
  const sharing =
    status.sharing === true
      ? `Sharing is on, with ${devices} ${devices === 1 ? "device" : "devices"}.`
      : "Sharing is off.";
  options.stdout.write(
    `The engine ${String(status.engineId)} listens on 127.0.0.1:${String(status.port)}.\n${sharing}\n`,
  );
  return 0;
}

/** `status --json` for an engine not open to apps. */
function closedStatus(home: string, said: ControlAnswer & { ok: false }): object {
  const { version, schema } = said;
  if (said.reason === "settling") return { running: false, home, starting: true, version, schema };
  const { why, failures, reads, detail, service } = said;
  return {
    running: false,
    home,
    held: { why, version, failures, schema, reads, detail, service: service === true },
  };
}

/** What `status` says of an engine not open to apps. */
function closedLine(said: ControlAnswer & { ok: false }): string {
  const { version, failures, detail, service } = said as Record<string, unknown>;
  if (said.reason === "settling") {
    return `The engine ${String(version)} is starting. It has changed its record for the new version and opens to apps in a few seconds.\n`;
  }
  const told = typeof detail === "string" && detail !== "" ? detail : "it ended before it said why";
  const why = /[.!?]$/.test(told) ? told : `${told}.`;
  // A start after a hold tries again: for an engine its service runs, `service install` restarts
  // it. One started any other way has no command that does, so none is said.
  const again =
    service === true
      ? " To try again once the cause is fixed, run `clawtrate-engine service install`."
      : "";
  const back = " To go back to the version before, run `clawtrate-engine update --back`.";
  if (said.why === "no-copy") {
    return `The engine ${String(version)} is not open to apps. It could not keep a copy of its record before changing it (${told}), so it is staying closed and has changed nothing.${again}${back}\n`;
  }
  return `The engine ${String(version)} is not open to apps. It failed to start ${String(failures)} times in a row, so it is staying closed and has left its record as it was before the update. The last failure: ${why}${again}${back}\n`;
}

/**
 * Turns the engine's own entry on Tailscale on and says the host it serves the engine at, as
 * `pair --tailscale` does without making a code. With `--json`, one object: `{ on, host, port }`,
 * as the engine's status then says them (`host` the name alone), or `{ on: false }`.
 */
export async function runTunnelOn(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false, true);
  const home = homeOf(values.home, options.personHome);
  const unavailable = (reason: string) =>
    reason === TUNNEL_NOT_AVAILABLE.refused ? new Refusal(reason, "tunnel") : undefined;
  const refused = noTailscale(options.platform);
  if (refused !== undefined) throw refused;
  const where = await checkReach({ home, given: values.home, platform: options.platform });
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

/** Removes the engine's own entry on Tailscale, and names what it leaves for a person to remove. */
export async function runTunnelOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const refused = noTailscale(options.platform);
  if (refused !== undefined) throw refused;
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  const off = await ask(where, { request: "tunnel-off" });
  const lines =
    off.result === "failed"
      ? [`${tunnelReason(off.reason)}${off.reason === "slow" ? "" : " Nothing was removed."}`]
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
 * Turns the engine's listener on the local network on, making its key and certificate the first
 * time, and says where it listens. `--port <n>` listens on that port and keeps it in place of the
 * kept one (4791 the first time).
 */
export async function runLanOn(options: ControlCommandOptions): Promise<void> {
  const { values } = parseArgs({
    args: [...options.argv],
    options: { home: { type: "string" }, port: { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const home = homeOf(values.home, options.personHome);
  const given = parsePort(values.port);
  const request = { request: "lan-on" as const, ...(given === undefined ? {} : { port: given }) };
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  const on = await ask(where, request, (reason) => new Refusal(reason, "lan"));
  const port = Number(on.port);
  const first = Array.isArray(on.addresses) ? (on.addresses[0] as string | undefined) : undefined;
  options.stdout.write(
    first === undefined
      ? `The engine listens on the local network on port ${port}; this computer has no address there now.\n`
      : `The engine listens on the local network at ${first}:${port}.\nTo let a device in, run: clawtrate-engine pair${homeFlag(where)}\n`,
  );
}

/** Turns the engine's listener on the local network off; its devices keep their sessions. */
export async function runLanOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  await ask(where, { request: "lan-off" }, (reason) => new Refusal(reason, "lan"));
  options.stdout.write("The engine no longer listens on the local network.\n");
}

/** Turns sharing off: every device is let go. */
export async function runSharingOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = await checkReach({ home, given: values.home, platform: options.platform });
  await ask(where, { request: "sharing-off" });
  options.stdout.write("Sharing is off. Every device has to pair again.\n");
}
