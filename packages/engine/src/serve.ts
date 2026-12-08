// `clawtrate-engine serve`, `pair`, `status` and `sharing off`: the engine on a computer nobody
// sits at. `serve` runs it in the foreground; the others reach it through its control socket.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { AgentAdapter } from "@clawtrate/agents";
import type { AgentSetUp } from "./agents/setup.ts";
import { askControl, NoEngineError, type ControlAnswer, type ControlRequest } from "./control.ts";
import { hostName } from "./devices/devices.ts";
import { HomeInUseError } from "./home.ts";
import type { ImportFrom } from "./import/work.ts";
import type { Computer } from "./situation.ts";
import { startEngine, type Engine } from "./start.ts";
import type { TunnelStarter } from "./tunnel/tunnel.ts";

/** The port `serve` listens on when none was given and none was kept. */
export const DEFAULT_SERVE_PORT = 4790;
/** What `serve` and `pair` keep in the home: the port in use and the address a device is given. */
export const SERVE_FILE = "serve.json";

/** `serve`'s home when none is given: a folder of its own, apart from the app's engine. */
export const defaultServeHome = (personHome: string): string =>
  join(personHome, ".clawtrate-engine");

/** The link a phone opens to pair. */
export const pairLink = (host: string, code: string): string =>
  `clawtrate://pair?${new URLSearchParams({ host, code }).toString()}`;

interface Kept {
  port?: number;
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
    throw new Error(`The engine's settings file ${path} cannot be read.`, { cause: error });
  }
  // A port the person's tunnel may point at is never dropped for a file that cannot be read.
  const garbled = new Error(
    `The engine's settings file ${path} cannot be understood; it is left as it is.`,
  );
  let kept: unknown;
  try {
    kept = JSON.parse(text);
  } catch (error) {
    throw new Error(garbled.message, { cause: error });
  }
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) throw garbled;
  const { port, host } = kept as Record<string, unknown>;
  if (port !== undefined && !validPort(port)) throw garbled;
  const named = host === undefined ? undefined : hostName(host);
  if (host !== undefined && named === undefined) throw garbled;
  return { ...(port !== undefined && { port }), ...(named !== undefined && { host: named }) };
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
  if (!validPort(port)) throw new Error("--port takes a number from 1 to 65535.");
  return port;
};

const homeOf = (given: string | undefined, personHome: string): string => {
  if (given === "") throw new Error("--home takes a folder.");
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
  /** What lets the engine look at the tunnel program and add or remove its own entry. */
  tunnel?: TunnelStarter;
  importFrom?: ImportFrom;
  computer?: Computer;
  stdout: Writable;
  /** The engine closes once it aborts. */
  stop: AbortSignal;
  /** Makes the run's owner's secret; tests pass one they can look for. */
  makeSecret?: () => string;
}

export interface Serving {
  engine: Engine;
  /** Resolves once the engine has closed. */
  closed: Promise<void>;
}

/** Starts the engine in its home and keeps it running until `stop` aborts. */
export async function runServe(options: RunServeOptions): Promise<Serving> {
  const { values } = parseArgs({
    args: [...options.argv],
    options: { home: { type: "string" }, port: { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const home = homeOf(values.home, options.personHome);
  const port = parsePort(values.port) ?? readKept(home).port ?? DEFAULT_SERVE_PORT;
  const { agents, env, setUp, importFrom, computer, makeSecret = runSecret } = options;
  const portInUse = (cause?: unknown) =>
    new Error(`Port ${port} is in use; stop what uses it or give another with --port.`, { cause });
  // A program listening on every address does not stop a bind to loopback alone, and a tunnel
  // pointed at `localhost` could reach it: anything that answers on loopback holds the port.
  const taken = await Promise.all([answers("127.0.0.1", port), answers("::1", port)]);
  if (taken.includes(true)) {
    // The engine of this home itself: its own line.
    const running = await askControl(home, { request: "status" }, options.platform).catch(
      () => undefined,
    );
    throw running?.ok === true ? new HomeInUseError(home) : portInUse();
  }
  let engine: Engine;
  try {
    engine = await startEngine({
      home,
      ownerSecret: makeSecret(),
      port,
      agents,
      env,
      setUp,
      control: { platform: options.platform },
      ...(options.tunnel === undefined ? {} : { tunnel: options.tunnel }),
      ...(importFrom === undefined ? {} : { importFrom }),
      ...(computer && { computer }),
    });
  } catch (error) {
    // A person's tunnel points at one port: another is never picked in its place.
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      throw portInUse(error);
    }
    throw error;
  }
  const closed = new Promise<void>((resolve, reject) => {
    const close = (): void => void engine.close().then(resolve, reject);
    if (options.stop.aborted) return close();
    options.stop.addEventListener("abort", close, { once: true });
  });
  try {
    keep(home, { port: engine.port });
  } catch (error) {
    await engine.close();
    throw error;
  }
  options.stdout.write(
    [
      `The engine is running in ${home}.`,
      `It listens on 127.0.0.1:${engine.port}.`,
      `To let a device in, run: clawtrate-engine pair${values.home === undefined ? "" : ` --home ${values.home}`}`,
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

/** Reads what the tunnel serves; resolves with its status as JSON text. */
export type TunnelStatus = () => Promise<string>;

export interface ControlCommandOptions {
  /** The arguments after the command. */
  argv: readonly string[];
  personHome: string;
  /** This computer's system: the control socket's path is measured for it. */
  platform: NodeJS.Platform;
  stdout: Writable;
}

export interface RunPairOptions extends ControlCommandOptions {
  /** Asks the person's tunnel program what it serves; it never changes the tunnel. */
  tunnelStatus: TunnelStatus;
}

const parseControlArgs = (argv: readonly string[], forPair: boolean) =>
  parseArgs({
    args: [...argv],
    options: {
      home: { type: "string" },
      ...(forPair && { host: { type: "string" }, tailscale: { type: "boolean" } }),
    },
    strict: true,
    allowPositionals: false,
  }).values as { home?: string; host?: string; tailscale?: boolean };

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
};
const tunnelReason = (reason: unknown): string =>
  TUNNEL_REASONS[String(reason)] ?? TUNNEL_REASONS.failed!;

/** The tunnel as `status` shows it; undefined for an engine without one. */
const tunnelOf = (status: Record<string, unknown>) =>
  (status.tunnel ?? undefined) as { command: string; leftover?: { command: string } } | undefined;

const homeFlag = (given: string | undefined): string =>
  given === undefined ? "" : ` --home ${given}`;

async function ask(
  { home, given, platform }: { home: string; given: string | undefined; platform: NodeJS.Platform },
  request: ControlRequest,
): Promise<ControlAnswer & { ok: true }> {
  let answer: ControlAnswer;
  try {
    answer = await askControl(home, request, platform);
  } catch (error) {
    if (error instanceof NoEngineError) {
      throw new Error(
        `No engine is running in ${home}; start one with: clawtrate-engine serve${homeFlag(given)}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (!answer.ok && answer.reason === "busy") {
    throw new Error("The engine is busy; try again in a moment.");
  }
  if (!answer.ok) throw new Error(`The engine refused: ${answer.reason}.`);
  return answer;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The address the person's tunnel serves `port` at over HTTPS, from its status: a site whose
 * root is passed to this computer's `port`. Undefined when it serves none.
 */
export function tunnelHost(status: string, port: number): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(status);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const local = new Set(
    ["127.0.0.1", "localhost"].flatMap((name) => [`http://${name}:${port}`, `${name}:${port}`]),
  );
  const configs = [
    parsed,
    ...(isRecord(parsed.Foreground) ? Object.values(parsed.Foreground) : []),
  ];
  for (const config of configs) {
    if (!isRecord(config) || !isRecord(config.Web)) continue;
    const tcp = isRecord(config.TCP) ? config.TCP : {};
    for (const [site, web] of Object.entries(config.Web)) {
      const root = isRecord(web) && isRecord(web.Handlers) ? web.Handlers["/"] : undefined;
      if (!isRecord(root) || typeof root.Proxy !== "string") continue;
      if (!local.has(root.Proxy.replace(/\/$/, ""))) continue;
      const sitePort = /:(\d+)$/.exec(site)?.[1];
      const served = sitePort === undefined ? undefined : tcp[sitePort];
      if (!isRecord(served) || served.HTTPS !== true) continue;
      const host = hostName(site);
      if (host !== undefined) return host;
    }
  }
  return undefined;
}

/** Makes a code and prints it with the address and the link a phone opens. */
export async function runPair(options: RunPairOptions): Promise<void> {
  const values = parseControlArgs(options.argv, true);
  const home = homeOf(values.home, options.personHome);
  const { platform } = options;
  if (values.tailscale === true && values.host !== undefined) {
    throw new Error("--tailscale and --host can't be given together.");
  }
  let given: string | undefined;
  if (values.host !== undefined) {
    given = hostName(values.host);
    if (given === undefined)
      throw new Error("--host takes a name, with a port when it is not 443.");
  }
  const status = await ask(
    { home, given: values.home, platform: options.platform },
    { request: "status" },
  );
  const port = status.port as number;
  let host = given ?? (values.tailscale === true ? undefined : readKept(home).host);
  if (values.tailscale === true) {
    const on = await ask({ home, given: values.home, platform }, { request: "tunnel-on" });
    if (on.result !== "on") {
      const again = await ask({ home, given: values.home, platform }, { request: "status" });
      const command = tunnelOf(again)?.command;
      const byHand = command === undefined ? "" : ` To serve the engine by hand: ${command}`;
      throw new Error(`${tunnelReason(on.reason)}${byHand}`);
    }
    host = on.host as string;
  } else if (host === undefined) {
    const read = await options.tunnelStatus().catch(() => undefined);
    host = read === undefined ? undefined : tunnelHost(read, port);
  }
  if (host === undefined) {
    throw new Error(
      `This engine can only be reached from this computer. Give the address a tunnel serves port ${port} at: clawtrate-engine pair${homeFlag(values.home)} --host <name>`,
    );
  }
  if (given !== undefined) keep(home, { host: given });
  const answer = await ask(
    { home, given: values.home, platform: options.platform },
    { request: "code", host },
  );
  const code = answer.code as string;
  const expires = new Date(answer.expiresAt as number).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  options.stdout.write(
    [
      `Code: ${code}`,
      `Good once, until ${expires}.`,
      `Address: ${host}`,
      `Link: ${pairLink(host, code)}`,
      "",
    ].join("\n"),
  );
}

/** Prints the engine's port and id, and whether sharing is on. */
export async function runStatus(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const status = await ask(
    { home, given: values.home, platform: options.platform },
    { request: "status" },
  );
  const devices = status.devices as number;
  const sharing =
    status.sharing === true
      ? `Sharing is on, with ${devices} ${devices === 1 ? "device" : "devices"}.`
      : "Sharing is off.";
  options.stdout.write(
    `The engine ${String(status.engineId)} listens on 127.0.0.1:${String(status.port)}.\n${sharing}\n`,
  );
}

/** Removes the engine's own entry on Tailscale, and names what it leaves for a person to remove. */
export async function runTunnelOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  const where = { home, given: values.home, platform: options.platform };
  const off = await ask(where, { request: "tunnel-off" });
  const lines =
    off.result === "failed"
      ? [`${tunnelReason(off.reason)} Nothing was removed.`]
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

/** Turns sharing off: every device is let go. */
export async function runSharingOff(options: ControlCommandOptions): Promise<void> {
  const values = parseControlArgs(options.argv, false);
  const home = homeOf(values.home, options.personHome);
  await ask({ home, given: values.home, platform: options.platform }, { request: "sharing-off" });
  options.stdout.write("Sharing is off. Every device has to pair again.\n");
}
