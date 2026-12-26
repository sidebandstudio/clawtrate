// An HTTPS address for the engine on the person's own tailnet: a look at Tailscale on this
// computer, one entry added that serves the engine's port, and that entry removed again. The engine
// adds only on a port that serves nothing, remembers exactly what it added, and removes only that.
import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join, win32 } from "node:path";
import type { DirectCall } from "../server.ts";
import type { TurnClock } from "../turns/runner.ts";
import type { DeviceTunnel, ShellTunnel, TunnelReason } from "../wire/frames.ts";
import {
  addArgs,
  addCommand,
  readServed,
  readStatus,
  removeArgs,
  removeCommand,
  SERVE_STATUS_ARGS,
  STATUS_ARGS,
  supportedVersion,
  VERSION_ARGS,
  type Served,
} from "./tailscale.ts";

/** How long each of Tailscale's commands has; one that runs longer is taken as failed. */
export const TUNNEL_COMMAND_MS = 10_000;
/**
 * How long a turn on or off has as a whole, from the call, its wait for its turn included. Past it,
 * the command running is cut, no other starts, and it is answered `slow` (`pending` once its add
 * has run).
 */
export const TUNNEL_REQUEST_MS = 60_000;
/** How recent a look must be for a client that follows the shell to get it without another. */
export const TUNNEL_FOLLOW_LOOK_MS = 60_000;
/** How recent a look must be for `tunnel.look` to answer it again without another. */
export const TUNNEL_LOOK_AGAIN_MS = 5_000;
/** How recent a look must be for a code to carry the tunnel's host without another. */
export const TUNNEL_HOST_FRESH_MS = 10_000;
/**
 * How long an add whose entry is not seen yet stays on record: confirmed if the entry shows by then,
 * forgotten after (an add cut by its deadline may still finish).
 */
export const TUNNEL_ADD_WAIT_MS = 2 * 60_000;
/**
 * While an add turned off before it was seen stays on record, how often the engine looks again by
 * itself: it removes the entry if it shows, until `TUNNEL_ADD_WAIT_MS` after the add.
 */
export const TUNNEL_OFF_LOOK_MS = 5_000;
/** The HTTPS ports an entry may be added on, in order: the first that serves nothing. */
export const TUNNEL_PORTS = [443, 8443, 10_000] as const;
/** The file in the engine's home that holds what the engine added, and any entry left from before. */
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
  /** This computer's system; Tailscale is looked for on macOS, Linux and Windows only. */
  platform?: NodeJS.Platform;
}

/** Where the macOS app keeps its command line, when `tailscale` is not on the PATH. */
const MAC_APP_PROGRAM = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/**
 * Tailscale's command line on Windows, by its full path: where Tailscale's installer puts it, in
 * the 64-bit Program Files folder the environment names (`ProgramW6432`, else `ProgramFiles`).
 * Never a folder on the PATH, nor the working folder, which Windows searches first for a bare name.
 * Undefined when that folder is not a full path on a drive, or when the program, or any folder on
 * the way to it, is not there or is a link or a junction.
 */
export function windowsTailscale(env: Readonly<Record<string, string>>): string | undefined {
  const named = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const folder = named("PROGRAMW6432") || named("PROGRAMFILES");
  if (folder === undefined || !/^[a-z]:\\/i.test(folder)) return undefined;
  const program = win32.join(win32.normalize(folder), "Tailscale", "tailscale.exe");
  const parts = program.split("\\");
  try {
    // From the first folder under the drive to the program itself; Node says a junction is a link.
    for (let end = 2; end <= parts.length; end++) {
      const entry = lstatSync(parts.slice(0, end).join("\\"));
      if (entry.isSymbolicLink() || (end < parts.length ? !entry.isDirectory() : !entry.isFile()))
        return undefined;
    }
  } catch {
    return undefined;
  }
  return program;
}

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
      // No console window flashes up from the app, which has none of its own.
      windowsHide: true,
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

/**
 * The real starter: on Windows, `windowsTailscale` alone, looked for again at each command; else
 * `tailscale` on `env`'s PATH, else the macOS app's own. Tests give it a made-up environment.
 */
export const tailscaleStarter = (
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
): TunnelStarter => ({
  platform,
  async run(args, signal) {
    if (platform === "win32") {
      const program = windowsTailscale(env);
      return program === undefined ? { found: false } : runProgram(program, args, env, signal);
    }
    const ran = await runProgram("tailscale", args, env, signal);
    if (ran.found || platform !== "darwin") return ran;
    return runProgram(MAC_APP_PROGRAM, args, env, signal);
  },
});

/**
 * An entry the engine added, written before the add and `confirmed` once it is seen. It is the
 * engine's own only while its port is one of `TUNNEL_PORTS` and its target is this engine's now;
 * any other is a leftover, never removed or replaced by the engine.
 */
interface Added {
  httpsPort: number;
  target: string;
  confirmed: boolean;
  writtenAt: number;
  /** Turned off before it was seen: removed if it shows exactly, and never taken for on. */
  off?: true;
}

type Looked =
  | { available: false; reason: TunnelReason }
  | { available: true; name: string; served: Served };

export type TunnelOnAnswer =
  | { result: "on"; host: string }
  /**
   * A look's reason; `no-port`: every port of the list serves something; `pending`: an add the
   * engine made is not seen yet; `failed`: the entry was not there exactly after the add; `slow`:
   * `TUNNEL_REQUEST_MS` passed before the add.
   */
  | { result: "failed"; reason: TunnelReason | "no-port" | "pending" | "slow" };
export type TunnelOffAnswer =
  | { result: "off"; removed: true }
  /** `none`: nothing serves the engine; `gone`, `changed`: what it added is not there as it was. */
  | { result: "off"; removed: false; entry: "none" | "gone" | "changed" }
  /** An entry serves the engine that it did not add: it is removed only by hand, with `command`. */
  | { result: "off"; removed: false; entry: "not-ours"; command: string }
  /**
   * `slow`: `TUNNEL_REQUEST_MS` passed; a remove under way then may still be done. `pending`: an
   * add the engine made is not seen yet, so nothing is removed now. It stays on record as turned
   * off, and the engine removes it if it shows by `TUNNEL_ADD_WAIT_MS` after the add.
   */
  | { result: "failed"; reason: TunnelReason | "slow" | "pending" };

export interface TunnelOptions {
  starter: TunnelStarter;
  /** The engine's home, where what it added is kept. */
  home: string;
  clock: TurnClock;
  /** Keeps the engine's port for the next start, before an add; throws when it can't. */
  keepPort(): void;
  /** What the engine holds on record has gone down: its port may no longer be needed. */
  released(): void;
}

export interface Tunnel {
  /** The engine listens on `port`: the entry serves it. */
  listening(port: number): void;
  /** What the owner is shown. */
  shell(): ShellTunnel;
  /** What a device is shown. */
  deviceShell(): DeviceTunnel;
  /** `listener` is called when what `shell` shows has changed. */
  subscribe(listener: () => void): () => void;
  /** A client follows the shell: a look, unless one ended in the last `TUNNEL_FOLLOW_LOOK_MS`. */
  followed(): void;
  /** The host an entry serving the engine answers on, while the last look saw it. */
  host(): string | undefined;
  /** The same, after a look when the last is older than `TUNNEL_HOST_FRESH_MS`. */
  freshHost(): Promise<string | undefined>;
  readonly callers: Readonly<Record<string, DirectCall>>;
  /** From its first moment no command starts and nothing is written; one running is ended. */
  close(): void;
}

const CLOSING = { refused: "The engine is closing." };
const GONE = { refused: "The caller has gone." };
export const TUNNEL_NOT_AVAILABLE = { refused: "This engine does not set up a tunnel." };

/** The host a device dials: the name, with the port unless it is HTTPS's own. */
const hostOf = (name: string, httpsPort: number): string =>
  httpsPort === 443 ? name : `${name}:${httpsPort}`;

const isAdded = (value: unknown): value is Added => {
  const { httpsPort, target, confirmed, writtenAt, off } = (value ?? {}) as Partial<Added>;
  return (
    Number.isInteger(httpsPort) &&
    httpsPort! > 0 &&
    httpsPort! <= 65_535 &&
    typeof target === "string" &&
    target.length <= 200 &&
    typeof confirmed === "boolean" &&
    typeof writtenAt === "number" &&
    (off === undefined || off === true)
  );
};

/**
 * What the record at `path` holds. A path that is a link or not a plain file, or what can't be
 * read, holds nothing. Windows has no `O_NOFOLLOW`: there a link is refused before the open, and
 * a file opened that is not the one seen there is refused after it.
 */
export function readTunnelRecord(path: string): Added[] {
  let fd: number | undefined;
  try {
    const seen = lstatSync(path, { bigint: true });
    if (!seen.isFile()) return [];
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) return [];
    const value = JSON.parse(readFileSync(fd, "utf8")) as { added?: unknown };
    return Array.isArray(value.added) ? value.added.filter(isAdded) : [];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whether the engine in `home` holds an entry or a leftover on record. */
export const tunnelHolds = (home: string): boolean =>
  readTunnelRecord(join(home, TUNNEL_RECORD)).length > 0;

export function createTunnel(options: TunnelOptions): Tunnel {
  const { starter, home, clock, keepPort, released } = options;
  const platform = starter.platform ?? process.platform;
  const recordPath = join(home, TUNNEL_RECORD);
  const closing = new AbortController();
  const closed = (): boolean => closing.signal.aborted;
  const listeners = new Set<() => void>();
  let port: number | undefined;
  let last: { looked: Looked; at: number } | undefined;
  /** A look a client asked for, under way: the shell shows `looking`. */
  let asked: Promise<Looked | typeof CLOSING> | undefined;
  let working = false;
  /** The limit of the turn on or off under way: once it passes, its commands are cut. */
  let limit: AbortSignal | undefined;
  /** The close has begun, or the limit of the turn under way has passed. */
  const stopped = (): boolean => closed() || limit?.aborted === true;
  /** One look, add or remove at a time. */
  let queue: Promise<unknown> = Promise.resolve();
  /** The engine's next look of its own, while an add turned off waits on record. */
  let following: (() => void) | undefined;
  /** How many adds turned off before they were seen have been removed since the start. */
  let withdrawn = 0;

  const target = (): string => `http://127.0.0.1:${port ?? 0}`;
  const ours = (added: Added): boolean =>
    (TUNNEL_PORTS as readonly number[]).includes(added.httpsPort) && added.target === target();
  const read = (): Added[] => readTunnelRecord(recordPath);
  const ownRecord = (): Added | undefined => read().find(ours);
  const leftovers = (): Added[] => read().filter((added) => !ours(added));
  /**
   * Whether an add is inside its wait: `TUNNEL_ADD_WAIT_MS` from its write, by this engine's clock.
   * One written ahead of that clock (a clock set back) has no age that can be told, and is not.
   */
  const inWait = (added: Added): boolean => {
    const age = clock.now() - added.writtenAt;
    return age >= 0 && age < TUNNEL_ADD_WAIT_MS;
  };
  /**
   * Turn off counts on an add not seen yet only inside its wait, whatever happened since: the engine
   * stopped, Tailscale unable to answer, a record it couldn't write, or an older engine in between.
   */
  const offAsked = (): boolean => {
    const own = ownRecord();
    return own?.off === true && inWait(own);
  };

  /**
   * Writes the record whole: a new file made only where nothing is (a stale temporary file is
   * removed first, so no link is followed), then put in place; none left when it holds nothing.
   */
  const write = (all: readonly Added[]): void => {
    if (closed()) return;
    if (all.length === 0) {
      rmSync(recordPath, { force: true });
      return released();
    }
    const temporary = `${recordPath}.new`;
    rmSync(temporary, { force: true });
    const fd = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      writeSync(fd, `${JSON.stringify({ added: all })}\n`);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, recordPath);
  };

  const exactAt = (looked: Looked, added: Added): boolean =>
    looked.available && looked.served.get(added.httpsPort)?.exact === added.target;

  /** The entry serving this engine: its own on record first, else one it did not add. */
  const serving = (looked: Looked): { httpsPort: number; ours: boolean } | undefined => {
    if (!looked.available) return undefined;
    const own = ownRecord();
    if (own !== undefined && exactAt(looked, own)) return { httpsPort: own.httpsPort, ours: true };
    const found = [...looked.served.keys()]
      .sort((a, b) => a - b)
      .find((httpsPort) => looked.served.get(httpsPort)?.exact === target());
    return found === undefined ? undefined : { httpsPort: found, ours: false };
  };
  /** The first port of the list that serves nothing and holds no leftover. */
  const freePort = (served: Served): number | undefined => {
    const held = new Set(leftovers().map((added) => added.httpsPort));
    return TUNNEL_PORTS.find((each) => !served.has(each) && !held.has(each));
  };

  const shell = (): ShellTunnel => {
    const looked = last?.looked;
    const flags = {
      looking: last === undefined || asked !== undefined,
      working,
      ...(offAsked() && { offPending: true as const }),
    };
    const leftover = leftovers()[0];
    const left =
      leftover === undefined
        ? {}
        : {
            leftover: {
              httpsPort: leftover.httpsPort,
              command: removeCommand(leftover.httpsPort),
            },
          };
    if (looked === undefined || !looked.available) {
      const command = addCommand(443, target());
      const reason = looked === undefined ? {} : { reason: looked.reason };
      return { ...flags, available: false, ...reason, on: false, command, ...left };
    }
    const entry = serving(looked);
    const command = addCommand(entry?.httpsPort ?? freePort(looked.served) ?? 443, target());
    return entry === undefined
      ? { ...flags, available: true, on: false, command, ...left }
      : {
          ...flags,
          available: true,
          on: true,
          host: hostOf(looked.name, entry.httpsPort),
          ours: entry.ours,
          command,
          ...left,
        };
  };
  const deviceShell = (): DeviceTunnel => {
    const { on, available, reason } = shell();
    const known = reason !== undefined && reason !== "failed";
    return { on, available, ...(known && { reason: "unavailable" as const }) };
  };
  let lastShown = JSON.stringify(shell());
  const changed = (): void => {
    if (closed()) return;
    const now = JSON.stringify(shell());
    if (now === lastShown) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  const cutShort: TunnelRun = { found: true, code: null, stdout: "" };
  /** One command, with its deadline; none starts once the close has begun or the limit passed. */
  const run = async (args: readonly string[]): Promise<TunnelRun> => {
    if (stopped()) return cutShort;
    const cut = new AbortController();
    const stop = (): void => cut.abort();
    const ends = limit === undefined ? closing.signal : AbortSignal.any([closing.signal, limit]);
    ends.addEventListener("abort", stop, { once: true });
    const cancel = clock.after(TUNNEL_COMMAND_MS, stop);
    const ended = new Promise<TunnelRun>((resolve) =>
      cut.signal.addEventListener("abort", () => resolve(cutShort), { once: true }),
    );
    try {
      const ran = starter.run(args, cut.signal).catch((): TunnelRun => cutShort);
      return await Promise.race([ran, ended]);
    } finally {
      cancel();
      cut.abort();
      ends.removeEventListener("abort", stop);
    }
  };

  const no = (reason: TunnelReason): Looked => ({ available: false, reason });

  /** What is served now, under `name`; undefined when it can't be told. */
  const servedNow = async (name: string): Promise<Served | undefined> => {
    const ran = await run(SERVE_STATUS_ARGS);
    return ran.found && ran.code === 0 ? readServed(ran.stdout, name) : undefined;
  };

  /** Asks Tailscale for its version, its state and what it serves; nothing of what it prints is kept. */
  const query = async (): Promise<Looked> => {
    if (platform !== "darwin" && platform !== "linux" && platform !== "win32")
      return no("not-supported");
    const version = await run(VERSION_ARGS);
    if (!version.found) return no("not-found");
    if (version.code !== 0) return no("failed");
    if (supportedVersion(version.stdout) !== true) return no("version");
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
    const served = await servedNow(status.name);
    if (served === undefined) return no("failed");
    return { available: true, name: status.name, served };
  };

  /**
   * Puts the record right by what is there, changing nothing of Tailscale's: an entry seen exactly
   * is kept (confirmed, when it is the engine's own); one not seen is kept while it is an add not
   * yet confirmed and younger than `TUNNEL_ADD_WAIT_MS`, and forgotten otherwise.
   */
  const settle = (looked: Looked): void => {
    if (!looked.available) return;
    const before = read();
    const now = clock.now();
    const after = before.flatMap((each): Added[] => {
      // A Turn off past its add's wait counts for nothing.
      const { off: _asked, ...unmarked } = each;
      const added = each.off === true && !inWait(each) ? unmarked : each;
      if (exactAt(looked, added)) return [ours(added) ? { ...added, confirmed: true } : added];
      const waiting = !added.confirmed && now - added.writtenAt < TUNNEL_ADD_WAIT_MS;
      return waiting ? [added] : [];
    });
    if (JSON.stringify(after) !== JSON.stringify(before)) write(after);
  };

  /**
   * An add turned off before it was seen, seen now exactly as it was added: removed, then looked at
   * again. Either way it stays on record without `off`: forgotten once it is not seen, and shown on
   * while its remove failed. An entry at its port that differs in any way is left as it is.
   */
  const withdraw = async (looked: Looked): Promise<Looked> => {
    const own = ownRecord();
    // The wait is checked again here, after the look's commands.
    if (own === undefined || !offAsked() || !exactAt(looked, own)) return looked;
    await run(removeArgs(own.httpsPort));
    if (stopped()) return looked;
    const after = await query();
    if (stopped()) return looked;
    if (after.available && !after.served.has(own.httpsPort)) withdrawn += 1;
    const { off: _asked, ...kept } = own;
    write([...read().filter((each) => !ours(each)), kept]);
    settle(after);
    return after;
  };

  /** A look, then the record put right and the shell told. */
  const look = async (): Promise<Looked> => {
    let looked = await query();
    // A look cut short is not taken for what is there.
    if (stopped()) return looked;
    try {
      settle(looked);
      looked = await withdraw(looked);
    } catch {
      // The record could not be written: it stays as it was, and the next look tries again.
    }
    if (stopped()) return looked;
    last = { looked, at: clock.now() };
    changed();
    return looked;
  };

  /** Runs `work` after what is under way; work whose turn comes once the close has begun starts nothing. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T | typeof CLOSING> => {
    const turn = (): Promise<T | typeof CLOSING> => (closed() ? Promise.resolve(CLOSING) : work());
    const next = queue.then(turn, turn);
    queue = next.catch(() => {});
    return next;
  };

  /** While an add turned off waits on record, a look of the engine's own every `TUNNEL_OFF_LOOK_MS`. */
  const followOff = (): void => {
    if (following !== undefined || closed() || port === undefined) return;
    // Its wait may have run out since the last look told the shell.
    if (!offAsked()) return changed();
    following = clock.after(TUNNEL_OFF_LOOK_MS, () => {
      following = undefined;
      // Past the add's wait nothing more is looked at, and the shell drops `offPending`.
      if (offAsked()) void inTurn(look).then(followOff, followOff);
      else changed();
    });
  };

  const askedLook = (): Promise<Looked | typeof CLOSING> => {
    if (asked !== undefined) return asked;
    const done = <T>(value: T): T => {
      asked = undefined;
      changed();
      return value;
    };
    const looking = inTurn(look).then(done, (error: unknown) => done(Promise.reject(error)));
    asked = looking;
    changed();
    return looking;
  };

  const turnOn = async (): Promise<TunnelOnAnswer> => {
    // The newer wish wins: an add turned off before it was seen is the person's own again.
    const asked = ownRecord();
    if (asked?.off === true) {
      const { off: _asked, ...kept } = asked;
      write([...read().filter((each) => !ours(each)), kept]);
    }
    const before = await look();
    if (!before.available) return { result: "failed", reason: before.reason };
    const already = serving(before);
    if (already !== undefined)
      return { result: "on", host: hostOf(before.name, already.httpsPort) };
    const own = ownRecord();
    if (own !== undefined && !own.confirmed) return { result: "failed", reason: "pending" };
    if (stopped()) return { result: "failed", reason: "failed" };
    // The port is kept before anything is written or added, so a close from here on starts the
    // engine on it again and the entry still serves it.
    keepPort();
    // What is served is read again with nothing but the record's write between it and the add.
    // Tailscale's add takes no condition: a program that sets an entry on the chosen port in that
    // moment, between the engine's read and its add, has its root replaced. The check after the
    // add can't tell that apart from the engine's own entry; nothing on this side can prevent it.
    const served = await servedNow(before.name);
    if (served === undefined) return { result: "failed", reason: "failed" };
    const httpsPort = freePort(served);
    if (httpsPort === undefined) {
      released();
      return { result: "failed", reason: "no-port" };
    }
    if (stopped()) return { result: "failed", reason: "failed" };
    const to = target();
    const added: Added = { httpsPort, target: to, confirmed: false, writtenAt: clock.now() };
    write([...read().filter((each) => !ours(each)), added]);
    await run(addArgs(httpsPort, to));
    if (closed()) return { result: "failed", reason: "failed" };
    const after = await look();
    // Past the limit the add may still show: it stays on record, and a later look settles it.
    if (limit?.aborted === true) return { result: "failed", reason: "pending" };
    if (!after.available) return { result: "failed", reason: after.reason };
    // On the port, exactly the engine's one entry and nothing else.
    if (!exactAt(after, added)) return { result: "failed", reason: "failed" };
    return { result: "on", host: hostOf(after.name, httpsPort) };
  };

  const turnOff = async (): Promise<TunnelOffAnswer> => {
    // What is there is compared with the record before the record is put right.
    const before = await query();
    if (stopped()) return { result: "failed", reason: "failed" };
    if (!before.available) {
      last = { looked: before, at: clock.now() };
      changed();
      return { result: "failed", reason: before.reason };
    }
    const own = ownRecord();
    if (own === undefined || !exactAt(before, own)) {
      const now = own === undefined ? undefined : before.served.get(own.httpsPort);
      const waiting = own !== undefined && !own.confirmed && inWait(own);
      // An add not seen yet stays on record, turned off, for a later look to remove if it shows;
      // any other is forgotten.
      if (own !== undefined) {
        const others = read().filter((each) => !ours(each));
        write(waiting ? [...others, { ...own, off: true }] : others);
      }
      if (waiting) followOff();
      const removedBefore = withdrawn;
      const looked = await look();
      if (stopped()) return { result: "failed", reason: "failed" };
      const entry = serving(looked);
      if (entry !== undefined && !entry.ours) {
        return {
          result: "off",
          removed: false,
          entry: "not-ours",
          command: removeCommand(entry.httpsPort),
        };
      }
      if (own === undefined) return { result: "off", removed: false, entry: "none" };
      if (waiting) {
        // Not off while the add may still show: the shell says it is pending until it is settled.
        if (offAsked()) return { result: "failed", reason: "pending" };
        if (withdrawn > removedBefore) return { result: "off", removed: true };
        // It showed, and is still there after its remove.
        if (ownRecord() !== undefined) return { result: "failed", reason: "failed" };
      }
      return { result: "off", removed: false, entry: now === undefined ? "gone" : "changed" };
    }
    await run(removeArgs(own.httpsPort));
    if (stopped()) return { result: "failed", reason: "failed" };
    const after = await look();
    if (!after.available) return { result: "failed", reason: after.reason };
    if (after.served.has(own.httpsPort)) return { result: "failed", reason: "failed" };
    return { result: "off", removed: true };
  };

  const call =
    (work: () => Promise<TunnelOnAnswer | TunnelOffAnswer>): DirectCall =>
    async (_payload, signal) => {
      if (closed() || port === undefined) return CLOSING;
      const slow = { result: "failed", reason: "slow" } as const;
      const given = new AbortController();
      const cancel = clock.after(TUNNEL_REQUEST_MS, () => given.abort());
      let started = false;
      // Still waiting for its turn when its time is up: answered now, and the turn starts nothing.
      const late = new Promise<typeof slow>((resolve) =>
        given.signal.addEventListener("abort", () => !started && resolve(slow), { once: true }),
      );
      const pressed = async () => {
        // Work whose caller has gone before its turn came is not done.
        if (signal.aborted) return GONE;
        if (given.signal.aborted) return slow;
        started = true;
        limit = given.signal;
        working = true;
        changed();
        try {
          const answer = await work();
          const cut = given.signal.aborted && answer.result === "failed";
          return cut && answer.reason !== "pending" ? slow : answer;
        } finally {
          limit = undefined;
          working = false;
          changed();
        }
      };
      try {
        const answer = await Promise.race([inTurn(pressed), late]);
        if (closed()) return CLOSING;
        return "refused" in answer ? answer : { value: answer };
      } catch {
        return closed() ? CLOSING : { value: { result: "failed", reason: "failed" } };
      } finally {
        cancel();
      }
    };

  const host = (): string | undefined => {
    const looked = last?.looked;
    const entry = looked === undefined ? undefined : serving(looked);
    return looked?.available && entry !== undefined
      ? hostOf(looked.name, entry.httpsPort)
      : undefined;
  };

  return {
    listening(given) {
      port = given;
      changed();
      // An add turned off before an earlier close is still looked for.
      followOff();
    },
    shell,
    deviceShell,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    followed() {
      if (closed() || port === undefined) return;
      if (last !== undefined && clock.now() - last.at < TUNNEL_FOLLOW_LOOK_MS) return;
      void askedLook();
    },
    host,
    async freshHost() {
      if (closed() || port === undefined) return undefined;
      if (last === undefined || clock.now() - last.at >= TUNNEL_HOST_FRESH_MS) await inTurn(look);
      return closed() ? undefined : host();
    },
    callers: {
      "tunnel.on": call(turnOn),
      "tunnel.off": call(turnOff),
      async "tunnel.look"(_payload, _signal, caller) {
        if (closed() || port === undefined) return CLOSING;
        // A look a moment ago is answered as it is, with nothing started.
        if (last === undefined || clock.now() - last.at >= TUNNEL_LOOK_AGAIN_MS) {
          await askedLook();
        }
        if (closed()) return CLOSING;
        const tunnel = caller?.deviceId === undefined ? shell() : deviceShell();
        return { value: { tunnel } };
      },
    },
    close() {
      closing.abort();
      following?.();
      following = undefined;
    },
  };
}

/** The calls without a starter: all refused, and nothing in the shell. */
export const TUNNEL_UNAVAILABLE_CALLERS: Readonly<Record<string, DirectCall>> = {
  "tunnel.on": async () => TUNNEL_NOT_AVAILABLE,
  "tunnel.off": async () => TUNNEL_NOT_AVAILABLE,
  "tunnel.look": async () => TUNNEL_NOT_AVAILABLE,
};
