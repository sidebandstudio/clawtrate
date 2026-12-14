// `clawtrate-engine work`: this computer as a machine another engine's bots work on. That engine is
// the home. This computer's rules are kept here and checked here, and the home can't change them:
// its switch, "Let ‹home› run bots here", checked before every session; the most a bot may do here,
// which starts at no limit; the folder each bot works in, under this computer's own bots folder and
// named by the bot's id; and this computer's own environment and sign-ins. It dials out to the home,
// so it needs no open port.
import { chmodSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { WebSocket } from "ws";
import type { AgentAdapter, AgentSession, PermissionMode } from "@clawtrate/agents";
import { BOT_FOLDER } from "./bots/bot.ts";
import { isDeviceName as isWindowsDevice, walk } from "./bots/files.ts";
import { prepareHome } from "./home.ts";
import { Refusal } from "./refusal.ts";
import { PING_INTERVAL_MS } from "./server.ts";
import { ENGINE_PROTOCOL, isDeviceName, type ServerFrame } from "./wire/frames.ts";

/** What this computer keeps of its place, in its home. */
export const WORK_FILE = "work.json";
/** A dial that has not been answered by then is given up. */
export const DIAL_MS = 10_000;
/** A link that has heard nothing from the home this long, its pings included, is cut and dialled again. */
export const LINK_QUIET_MS = 2 * PING_INTERVAL_MS + DIAL_MS;
/** The wait before dialling again doubles from this, while the home can't be reached... */
export const RECONNECT_FIRST_MS = 1000;
/** ...to this at most. */
export const RECONNECT_MAX_MS = 60_000;

/** The engine's permission modes, the strictest first. */
const MODES: readonly PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];

export const SWITCH_OFF = "This computer doesn't let another engine run bots here now.";

export interface WorkState {
  /** "Let ‹home› run bots here". */
  on: boolean;
  /** "Most a bot may do here": null is no limit. */
  limit: PermissionMode | null;
  /** The home this computer joined: where it dials, and the session the home gave it. */
  home?: { address: string; id: string; token: string };
}

/** This computer's own home for this work when none is given: apart from `serve`'s. */
export const defaultWorkHome = (personHome: string): string => join(personHome, ".clawtrate-work");

const isMode = (value: unknown): value is PermissionMode => MODES.includes(value as PermissionMode);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** What this computer keeps; switched off, at no limit and joined to nothing when it keeps nothing. */
export function readWork(home: string): WorkState {
  const path = join(home, WORK_FILE);
  let text: string;
  try {
    if (!lstatSync(path).isFile()) throw new Error("not a file");
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { on: false, limit: null };
    throw new Refusal(`${path} cannot be read.`, "settings", { cause: error });
  }
  // Anything else stops every session: nothing here is ever guessed at.
  const garbled = new Refusal(`${path} cannot be understood; it is left as it is.`, "settings");
  let kept: Record<string, unknown>;
  try {
    kept = JSON.parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new Refusal(garbled.message, "settings", { cause: error });
  }
  const { on, limit, home: joined } = kept ?? {};
  const linked = joined as Record<string, unknown> | undefined;
  const fits =
    typeof on === "boolean" &&
    (limit === null || isMode(limit)) &&
    (linked === undefined ||
      (isText(linked?.address) && isText(linked.id) && isText(linked.token)));
  if (!fits) throw garbled;
  return linked === undefined
    ? { on, limit }
    : { on, limit, home: linked as NonNullable<WorkState["home"]> };
}

function writeWork(home: string, state: WorkState): void {
  prepareHome(home);
  const path = join(home, WORK_FILE);
  writeFileSync(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Turns the switch on or off, or sets the limit: here, at once, whatever the home asks. */
export function setWork(home: string, change: Partial<Pick<WorkState, "on" | "limit">>): void {
  writeWork(home, { ...readWork(home), ...change });
}

/** The stricter of a bot's own setting and this computer's limit; none is no limit. */
export function stricter(
  asked: PermissionMode | undefined,
  limit: PermissionMode | null,
): PermissionMode | undefined {
  if (limit === null) return asked;
  if (asked === undefined) return limit;
  return MODES[Math.min(MODES.indexOf(asked), MODES.indexOf(limit))];
}

/** What the home asks a session for. Nothing in it names a folder, an environment or a sign-in. */
export interface WorkSessionAsked {
  botId: string;
  agent: string;
  instructions: string;
  /** The bot's own setting; none runs as the agent's program does by default. */
  permissionMode?: PermissionMode;
}

export interface WorkMachine {
  home: string;
  /** This computer's own agents' programs. */
  agents: ReadonlyMap<string, AgentAdapter>;
  /** This computer's own environment for them. */
  env: Readonly<Record<string, string>>;
}

/**
 * A session for one of the home's bots, by this computer's rules alone: refused while the switch is
 * off, in the bot's own folder here, with this computer's environment and sign-in, and at the
 * stricter of the bot's setting and the limit. `limited` says the limit lowered it.
 */
export async function openWorkSession(
  machine: WorkMachine,
  asked: WorkSessionAsked,
): Promise<{ session: AgentSession; permissionMode?: PermissionMode; limited: boolean }> {
  const { on, limit } = readWork(machine.home);
  if (!on) throw new Error(SWITCH_OFF);
  if (!BOT_FOLDER.test(asked.botId) || isWindowsDevice(asked.botId)) {
    throw new Error("That is not a bot's id.");
  }
  const adapter = machine.agents.get(asked.agent);
  if (adapter === undefined) throw new Error(`No agent "${asked.agent}" is set up here.`);
  const { botsRoot } = prepareHome(machine.home);
  const cwd = walk(botsRoot, [asked.botId], true)!.at(-1)!.path;
  const permissionMode = stricter(asked.permissionMode, limit);
  const session = await adapter.openSession({
    cwd,
    instructions: asked.instructions,
    env: { ...machine.env },
    ...(permissionMode && { permissionMode }),
  });
  const limited = permissionMode !== asked.permissionMode;
  return { session, ...(permissionMode && { permissionMode }), limited };
}

/** The engine's socket at a home's address, which a person gives as `ws://` or `wss://`. */
function socketUrl(address: string): string {
  let url: URL | undefined;
  try {
    url = new URL(address);
  } catch {
    url = undefined;
  }
  if (url?.protocol !== "ws:" && url?.protocol !== "wss:") {
    throw new Refusal("The home's address is ws://<host>:<port> or wss://<host>.", "usage");
  }
  return new URL("/ws", url).href;
}

/** Dials the home and says `hello`; resolves with the open socket and the home's first answer. */
function dial(
  address: string,
  hello: Record<string, unknown>,
): Promise<{ socket: WebSocket; answer: ServerFrame }> {
  const socket = new WebSocket(socketUrl(address), { handshakeTimeout: DIAL_MS });
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => socket.terminate(), DIAL_MS);
    socket.once("open", () => socket.send(JSON.stringify(hello)));
    socket.once("message", (data) => {
      clearTimeout(late);
      try {
        resolve({ socket, answer: JSON.parse(String(data)) as ServerFrame });
      } catch (error) {
        socket.terminate();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.once("error", (error) => reject(error));
    socket.once("close", () => {
      clearTimeout(late);
      reject(new Error(`The home at ${address} didn't answer.`));
    });
  });
}

/**
 * Joins the home at `address` with a work code its person made, once this computer's switch is on:
 * both are needed. A computer works for one home at a time.
 */
export async function joinHome(
  home: string,
  address: string,
  code: string,
  name: string,
): Promise<void> {
  socketUrl(address);
  const state = readWork(home);
  if (!state.on) throw new Error(`${SWITCH_OFF} Turn it on first: clawtrate-engine work on`);
  if (state.home !== undefined) {
    throw new Error("This computer works for another engine already. Leave it first.");
  }
  const { socket, answer } = await dial(address, {
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    join: { code, name },
  });
  try {
    if (answer.t !== "welcome" || answer.machine === undefined) {
      throw new Error("The home didn't take that code. A work code is good once, for 5 minutes.");
    }
    const { id, token } = answer.machine;
    writeWork(home, { ...readWork(home), home: { address, id, token } });
    // Said once the token is kept: a session nothing is said on after its welcome ends in 10 minutes.
    await new Promise<void>((resolve) => {
      const late = setTimeout(() => socket.terminate(), DIAL_MS);
      const done = (): void => {
        clearTimeout(late);
        resolve();
      };
      socket.once("message", done);
      socket.once("close", done);
      socket.send(JSON.stringify({ t: "ping" }));
    });
  } finally {
    // Until it has closed, the home still counts this computer as connected.
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.close();
    if (socket.readyState !== WebSocket.CLOSED) await closed;
  }
}

/**
 * Leaves the home: forgotten here at once, then the home is told when it can be reached, which ends
 * this computer's session there. Resolves with whether it was told.
 */
export async function leaveHome(home: string): Promise<boolean> {
  const { home: joined, ...rest } = readWork(home);
  if (joined === undefined) throw new Error("This computer hasn't joined another engine.");
  writeWork(home, rest);
  try {
    const hello = { t: "hello", protocol: ENGINE_PROTOCOL, credential: joined.token };
    const { socket, answer } = await dial(joined.address, hello);
    if (answer.t !== "welcome") {
      socket.close();
      return false;
    }
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.send(JSON.stringify({ t: "leave" }));
    const late = setTimeout(() => socket.terminate(), DIAL_MS);
    await closed;
    clearTimeout(late);
    return true;
  } catch {
    return false;
  }
}

/** The timers the link waits with; tests pass one they move by hand. */
export interface WorkClock {
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: WorkClock = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * One link to the home: `ended` when the home ended this computer's session (removed, or sharing
 * turned off), `lost` for any other close.
 */
function link(
  joined: NonNullable<WorkState["home"]>,
  clock: WorkClock,
  signal: AbortSignal,
  welcomed: () => void,
): Promise<"ended" | "lost"> {
  return new Promise((resolve) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl(joined.address), { handshakeTimeout: DIAL_MS });
    } catch {
      return resolve("lost");
    }
    let ended = false;
    let cancel = (): void => {};
    // Anything from the home, its pings included, shows the link is alive.
    const heard = (): void => {
      cancel();
      cancel = clock.after(LINK_QUIET_MS, () => socket.terminate());
    };
    const stop = (): void => socket.terminate();
    signal.addEventListener("abort", stop, { once: true });
    heard();
    socket.on("open", () => {
      const hello = { t: "hello", protocol: ENGINE_PROTOCOL, credential: joined.token };
      socket.send(JSON.stringify(hello));
    });
    socket.on("ping", heard);
    socket.on("message", (data) => {
      heard();
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(data)) as ServerFrame;
      } catch {
        return socket.terminate();
      }
      if (frame.t === "welcome") welcomed();
      if (frame.t === "refused")
        ended = frame.reason === "revoked" || frame.reason === "credential";
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      cancel();
      signal.removeEventListener("abort", stop);
      resolve(ended ? "ended" : "lost");
    });
  });
}

export interface RunWorkOptions {
  home: string;
  /** The link closes once it aborts. */
  signal: AbortSignal;
  clock?: WorkClock;
  log?: (line: string) => void;
}

/**
 * Keeps this computer linked to the home it joined, dialling again by itself whenever the link is
 * lost, until `signal` aborts or the home ends this computer's session, which forgets the home here.
 */
export async function runWork(options: RunWorkOptions): Promise<void> {
  const { home, signal, clock = SYSTEM_CLOCK, log } = options;
  let wait = RECONNECT_FIRST_MS;
  while (!signal.aborted) {
    // Read again before each dial: a Leave meanwhile forgot the home.
    const joined = readWork(home).home;
    if (joined === undefined) return;
    const how = await link(joined, clock, signal, () => {
      wait = RECONNECT_FIRST_MS;
      log?.(`Connected to the engine at ${joined.address}.`);
    });
    if (how === "ended") {
      const { home: _gone, ...rest } = readWork(home);
      writeWork(home, rest);
      return log?.(`The engine at ${joined.address} ended this computer's place there.`);
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const cancel = clock.after(wait, resolve);
      signal.addEventListener(
        "abort",
        () => {
          cancel();
          resolve();
        },
        { once: true },
      );
    });
    wait = Math.min(wait * 2, RECONNECT_MAX_MS);
  }
}

/** The first line of `stdin`, where a work code is given: never an argument, which others may see. */
async function firstLine(stdin: Readable): Promise<string> {
  let text = "";
  for await (const chunk of stdin) {
    text += String(chunk);
    if (text.includes("\n")) break;
  }
  return text.split("\n")[0]!.trim();
}

export interface WorkCommandOptions {
  /** The arguments after `work`. */
  argv: readonly string[];
  personHome: string;
  stdin: Readable;
  stdout: Writable;
  /** `work` itself runs until it aborts. */
  signal: AbortSignal;
}

const USAGE =
  "Use: clawtrate-engine work [on|off|limit <mode|none>|join --address <url> [--name <name>]|leave] [--home <folder>]";

/**
 * `work`: keeps this computer linked to its home. `work on` and `work off`: its switch. `work limit`:
 * the most a bot may do here, one of the engine's permission modes, or `none`. `work join`: joins
 * the home at `--address` with the work code on standard input. `work leave`: leaves it.
 */
export async function runWorkCommand(options: WorkCommandOptions): Promise<void> {
  const { personHome, stdout } = options;
  const [first] = options.argv;
  const named = first !== undefined && !first.startsWith("--");
  const verb = named ? first : "";
  const rest = named ? options.argv.slice(1) : options.argv;
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      home: { type: "string" },
      ...(verb === "join" && { address: { type: "string" }, name: { type: "string" } }),
    },
    strict: true,
    allowPositionals: verb === "limit",
  });
  if (values.home === "") throw new Refusal("--home takes a folder.", "usage");
  const home = values.home ?? defaultWorkHome(personHome);
  const say = (line: string): void => void stdout.write(`${line}\n`);
  if (verb === "") {
    const joined = readWork(home).home;
    if (joined === undefined) {
      throw new Error(
        "This computer hasn't joined another engine. Join one with: clawtrate-engine work join --address <url>",
      );
    }
    return runWork({ home, signal: options.signal, log: say });
  }
  if (verb === "on" || verb === "off") {
    setWork(home, { on: verb === "on" });
    return say(
      verb === "on"
        ? "The engine this computer joins may run bots here."
        : "No other engine runs bots here now. This computer keeps its place: turn it on again with clawtrate-engine work on",
    );
  }
  if (verb === "limit" && positionals.length === 1) {
    const [mode] = positionals as [string];
    if (mode !== "none" && !isMode(mode)) throw new Refusal(USAGE, "usage");
    setWork(home, { limit: mode === "none" ? null : mode });
    return say(
      mode === "none"
        ? "A bot here may do as its own setting says."
        : `The most a bot may do here: ${mode}.`,
    );
  }
  if (verb === "join") {
    const { address, name = hostname() } = values as { address?: string; name?: string };
    if (address === undefined) throw new Refusal(USAGE, "usage");
    if (!isDeviceName(name)) throw new Refusal("Give this computer a name with --name.", "usage");
    const code = await firstLine(options.stdin);
    if (code === "") throw new Refusal("Give the work code on standard input.", "usage");
    await joinHome(home, address, code, name);
    return say(
      `This computer joined the engine at ${address}. Keep it connected with: clawtrate-engine work`,
    );
  }
  if (verb === "leave") {
    const told = await leaveHome(home);
    return say(
      told
        ? "This computer left the engine it worked for."
        : "This computer forgot the engine it worked for, which couldn't be reached; it lists this computer until it's removed there.",
    );
  }
  throw new Refusal(USAGE, "usage");
}
