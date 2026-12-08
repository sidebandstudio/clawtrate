// An HTTPS address for the engine on the person's own tailnet: a look at Tailscale on this
// computer, one entry added that serves the engine's port, and that entry removed again. The engine
// adds only on a port that serves nothing, remembers exactly what it added, and removes only that.
import { spawn } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DirectCall } from "../server.ts";
import type { TurnClock } from "../turns/runner.ts";
import type { ShellTunnel, TunnelReason } from "../wire/frames.ts";
import {
  addArgs,
  addCommand,
  readServed,
  readStatus,
  removeArgs,
  SERVE_STATUS_ARGS,
  STATUS_ARGS,
  supportedVersion,
  VERSION_ARGS,
  type Served,
} from "./tailscale.ts";

/** How long each of Tailscale's commands has; one that runs longer is taken as failed. */
export const TUNNEL_COMMAND_MS = 10_000;
/** How recent a look must be for a client that follows the shell to get it without another. */
export const TUNNEL_FOLLOW_LOOK_MS = 60_000;
/** The HTTPS ports an entry may be added on, in order: the first that serves nothing. */
export const TUNNEL_PORTS = [443, 8443, 10_000] as const;
/** The file in the engine's home that holds what the engine added. */
export const TUNNEL_RECORD = "tunnel.json";
/** Standard output past this is not read, and the command is taken as failed. */
const MAX_PRINTED = 1024 * 1024;

/** How one of Tailscale's commands ended: `found` false when there is no such program. */
export type TunnelRun = { found: false } | { found: true; code: number | null; stdout: string };

/**
 * What lets an engine look at Tailscale and add or remove its entry: given only by a person's own
 * launch of the engine. `run` starts Tailscale's command line with `args`, never through a shell;
 * tests give a stand-in.
 */
export interface TunnelStarter {
  run(args: readonly string[], signal: AbortSignal): Promise<TunnelRun>;
  /** This computer's system; Tailscale is looked for on macOS and Linux only. */
  platform?: NodeJS.Platform;
}

/** Where the macOS app keeps its command line, when `tailscale` is not on the PATH. */
const MAC_APP_PROGRAM = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** Runs `program` with `args`, its standard output read and nothing else of it. */
function runProgram(
  program: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<TunnelRun> {
  return new Promise((resolve) => {
    const child = spawn(program, [...args], {
      env: { ...env },
      stdio: ["ignore", "pipe", "ignore"],
      shell: false,
      signal,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_PRINTED) child.kill();
      else chunks.push(chunk);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") resolve({ found: false });
      else resolve({ found: true, code: null, stdout: "" });
    });
    child.once("close", (code) => {
      const stdout = size > MAX_PRINTED ? "" : Buffer.concat(chunks).toString("utf8");
      resolve({ found: true, code: size > MAX_PRINTED ? null : code, stdout });
    });
  });
}

/** The real starter: `tailscale` on `env`'s PATH, else the macOS app's own. Tests never call it. */
export const tailscaleStarter = (
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
): TunnelStarter => ({
  platform,
  async run(args, signal) {
    const ran = await runProgram("tailscale", args, env, signal);
    if (ran.found || platform !== "darwin") return ran;
    return runProgram(MAC_APP_PROGRAM, args, env, signal);
  },
});

/** What the engine added: written before the entry is made, `confirmed` once it is seen. */
interface Added {
  httpsPort: number;
  target: string;
  confirmed: boolean;
}

type Looked =
  { available: false; reason: TunnelReason } | { available: true; name: string; served: Served };

export type TunnelOnAnswer = { result: "on"; host: string } | { result: "failed"; reason: string };
export type TunnelOffAnswer =
  | { result: "off"; removed: true }
  /** `none`: the engine had added nothing; `gone`, `changed`: what it added is not there as it was. */
  | { result: "off"; removed: false; entry: "none" | "gone" | "changed" }
  | { result: "failed"; reason: string };

export interface TunnelOptions {
  starter: TunnelStarter;
  /** The engine's home, where what it added is kept. */
  home: string;
  clock: TurnClock;
  /** Once the engine has added an entry: its port is kept for the next start. */
  added(): void;
}

export interface Tunnel {
  /** The engine listens on `port`: the entry serves it. */
  listening(port: number): void;
  shell(): ShellTunnel;
  /** `listener` is called when what `shell` shows has changed. */
  subscribe(listener: () => void): () => void;
  /** A client follows the shell: a look, unless one ended in the last `TUNNEL_FOLLOW_LOOK_MS`. */
  followed(): void;
  /** The host the engine's entry answers on, while the last look saw it. */
  host(): string | undefined;
  /** Whether the engine has an entry on record. */
  holds(): boolean;
  readonly callers: Readonly<Record<string, DirectCall>>;
  close(): void;
}

const CLOSING = { refused: "The engine is closing." };
export const TUNNEL_NOT_AVAILABLE = { refused: "This engine does not set up a tunnel." };

/** The host a device dials: the name, with the port unless it is HTTPS's own. */
const hostOf = (name: string, httpsPort: number): string =>
  httpsPort === 443 ? name : `${name}:${httpsPort}`;

export function createTunnel(options: TunnelOptions): Tunnel {
  const { starter, home, clock, added } = options;
  const platform = starter.platform ?? process.platform;
  const recordPath = join(home, TUNNEL_RECORD);
  const closing = new AbortController();
  const listeners = new Set<() => void>();
  let port: number | undefined;
  let last: { looked: Looked; at: number } | undefined;
  let lookInHand: Promise<Looked> | undefined;
  /** One look, add or remove at a time. */
  let queue: Promise<unknown> = Promise.resolve();

  const target = (): string => `http://127.0.0.1:${port ?? 0}`;

  const readAdded = (): Added | undefined => {
    try {
      const value = JSON.parse(readFileSync(recordPath, "utf8")) as Partial<Added>;
      const { httpsPort, target: to, confirmed } = value;
      if (typeof httpsPort !== "number" || typeof to !== "string" || typeof confirmed !== "boolean")
        return undefined;
      return { httpsPort, target: to, confirmed };
    } catch {
      return undefined;
    }
  };
  /** Written whole or not at all. */
  const writeAdded = (value: Added): void => {
    const temporary = `${recordPath}.new`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, recordPath);
  };
  const forget = (): void => rmSync(recordPath, { force: true });

  /** The port an entry of this engine is on: the one on record first, else one made by hand. */
  const ownPort = (looked: Looked): number | undefined => {
    if (!looked.available) return undefined;
    const mine = readAdded();
    const exact = (httpsPort: number) => looked.served.get(httpsPort)?.exact === target();
    if (mine !== undefined && exact(mine.httpsPort)) return mine.httpsPort;
    return [...looked.served.keys()].sort((a, b) => a - b).find(exact);
  };
  const freePort = (looked: Looked): number | undefined =>
    looked.available ? TUNNEL_PORTS.find((each) => !looked.served.has(each)) : undefined;

  const shell = (): ShellTunnel => {
    const looked = last?.looked;
    if (looked === undefined || !looked.available) {
      const command = addCommand(443, target());
      return looked === undefined
        ? { available: false, on: false, command }
        : { available: false, reason: looked.reason, on: false, command };
    }
    const own = ownPort(looked);
    const command = addCommand(own ?? freePort(looked) ?? 443, target());
    return own === undefined
      ? { available: true, on: false, command }
      : { available: true, on: true, host: hostOf(looked.name, own), command };
  };
  let lastShown = JSON.stringify(shell());
  const changed = (): void => {
    const now = JSON.stringify(shell());
    if (now === lastShown || closing.signal.aborted) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  /** One command, with its deadline; a command cut short is taken as failed. */
  const run = async (args: readonly string[]): Promise<TunnelRun> => {
    const cut = new AbortController();
    const stop = (): void => cut.abort();
    closing.signal.addEventListener("abort", stop, { once: true });
    const cancel = clock.after(TUNNEL_COMMAND_MS, stop);
    const cutShort = new Promise<TunnelRun>((resolve) =>
      cut.signal.addEventListener("abort", () => resolve({ found: true, code: null, stdout: "" }), {
        once: true,
      }),
    );
    try {
      const ran = starter
        .run(args, cut.signal)
        .catch((): TunnelRun => ({ found: true, code: null, stdout: "" }));
      return await Promise.race([ran, cutShort]);
    } finally {
      cancel();
      cut.abort();
      closing.signal.removeEventListener("abort", stop);
    }
  };

  /** Asks Tailscale for its version, its state and what it serves; nothing of what it prints is kept. */
  const query = async (): Promise<Looked> => {
    const no = (reason: TunnelReason): Looked => ({ available: false, reason });
    if (platform !== "darwin" && platform !== "linux") return no("not-supported");
    const version = await run(VERSION_ARGS);
    if (!version.found) return no("not-found");
    if (version.code !== 0) return no("failed");
    const supported = supportedVersion(version.stdout);
    if (supported !== true) return no("version");
    const statusRun = await run(STATUS_ARGS);
    if (!statusRun.found) return no("not-found");
    // `status` exits with a code of its own when Tailscale's service is not running; a command cut
    // short by its time or a signal has none.
    if (statusRun.code === null) return no("failed");
    if (statusRun.code !== 0) return no("not-running");
    const status = readStatus(statusRun.stdout);
    if (status === undefined) return no("failed");
    if (status.state !== "running") return no(status.state);
    if (status.name === undefined || !status.https) return no("no-https");
    const serveRun = await run(SERVE_STATUS_ARGS);
    if (!serveRun.found) return no("not-found");
    const served = serveRun.code === 0 ? readServed(serveRun.stdout, status.name) : undefined;
    if (served === undefined) return no("failed");
    return { available: true, name: status.name, served };
  };

  /**
   * Puts the record right by what is there: an entry added and seen is confirmed; a record whose
   * entry is not there exactly as it was is forgotten. Only the record changes, nothing of Tailscale's.
   */
  const settle = (looked: Looked): void => {
    if (!looked.available) return;
    const mine = readAdded();
    if (mine === undefined) return;
    if (looked.served.get(mine.httpsPort)?.exact !== mine.target) return forget();
    if (!mine.confirmed) writeAdded({ ...mine, confirmed: true });
  };

  /** A look, then the record put right and the shell told. */
  const look = async (): Promise<Looked> => {
    const looked = await query();
    if (closing.signal.aborted) return looked;
    try {
      settle(looked);
    } catch {
      // The record could not be written: it stays as it was, and the next look tries again.
    }
    last = { looked, at: clock.now() };
    changed();
    return looked;
  };

  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const turnOn = async (): Promise<TunnelOnAnswer> => {
    const before = await look();
    if (!before.available) return { result: "failed", reason: before.reason };
    const already = ownPort(before);
    if (already !== undefined) {
      added();
      return { result: "on", host: hostOf(before.name, already) };
    }
    const httpsPort = freePort(before);
    if (httpsPort === undefined) return { result: "failed", reason: "no-port" };
    const to = target();
    writeAdded({ httpsPort, target: to, confirmed: false });
    await run(addArgs(httpsPort, to));
    if (closing.signal.aborted) return { result: "failed", reason: "failed" };
    const after = await look();
    if (!after.available || after.served.get(httpsPort)?.exact !== to)
      return { result: "failed", reason: after.available ? "failed" : after.reason };
    added();
    return { result: "on", host: hostOf(after.name, httpsPort) };
  };

  const turnOff = async (): Promise<TunnelOffAnswer> => {
    // What is there is compared with the record before the record is put right.
    const before = await query();
    if (!before.available) {
      if (!closing.signal.aborted) {
        last = { looked: before, at: clock.now() };
        changed();
      }
      return { result: "failed", reason: before.reason };
    }
    const mine = readAdded();
    if (mine === undefined) {
      await look();
      return { result: "off", removed: false, entry: "none" };
    }
    const now = before.served.get(mine.httpsPort);
    if (now?.exact !== mine.target) {
      forget();
      await look();
      return { result: "off", removed: false, entry: now === undefined ? "gone" : "changed" };
    }
    await run(removeArgs(mine.httpsPort));
    if (closing.signal.aborted) return { result: "failed", reason: "failed" };
    const after = await look();
    if (!after.available) return { result: "failed", reason: after.reason };
    if (after.served.has(mine.httpsPort)) return { result: "failed", reason: "failed" };
    return { result: "off", removed: true };
  };

  const call =
    (work: () => Promise<TunnelOnAnswer | TunnelOffAnswer>): DirectCall =>
    async () => {
      if (closing.signal.aborted || port === undefined) return CLOSING;
      try {
        const answer = await inTurn(work);
        return closing.signal.aborted ? CLOSING : { value: answer };
      } catch {
        return closing.signal.aborted ? CLOSING : { value: { result: "failed", reason: "failed" } };
      }
    };

  return {
    listening(given) {
      port = given;
      changed();
    },
    shell,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    followed() {
      if (closing.signal.aborted || port === undefined || lookInHand !== undefined) return;
      if (last !== undefined && clock.now() - last.at < TUNNEL_FOLLOW_LOOK_MS) return;
      lookInHand = inTurn(look);
      void lookInHand.finally(() => (lookInHand = undefined)).catch(() => {});
    },
    host() {
      const looked = last?.looked;
      const own = looked === undefined ? undefined : ownPort(looked);
      return looked?.available && own !== undefined ? hostOf(looked.name, own) : undefined;
    },
    holds: () => readAdded() !== undefined,
    callers: { "tunnel.on": call(turnOn), "tunnel.off": call(turnOff) },
    close() {
      closing.abort();
    },
  };
}

/** The calls without a starter: both refused, and nothing in the shell. */
export const TUNNEL_UNAVAILABLE_CALLERS: Readonly<Record<string, DirectCall>> = {
  "tunnel.on": async () => TUNNEL_NOT_AVAILABLE,
  "tunnel.off": async () => TUNNEL_NOT_AVAILABLE,
};
