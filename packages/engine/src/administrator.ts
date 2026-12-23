// How the administrator's code and its address go straight to their Terminal. `pair`, run with
// `sudo`, asks the engine for a challenge and, in /tmp, makes a folder named after it with its
// socket inside. The engine makes a code only once it is connected to that socket, in a folder root
// owns that nobody else may write in, and writes the code there alone, in one line with its address
// and what was asked. Node.js can't say who opened the control socket, but a name the engine takes
// needs a folder only root can make, and only root can put the socket inside it or take it away.
// `pair` removes both at once; nothing is written in the person's home. `pair --mine` opens the
// same kind of folder to say, there alone, which device the administrator says is theirs.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, statSync, type Stats } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CodeFor } from "./control-client.ts";
import { hostName } from "./devices/devices.ts";
import { PIN_PATTERN } from "./lan/key.ts";

/** Where `pair` makes its folder, and who must own it: root's in /tmp, but for tests. */
export interface TerminalPlace {
  folder: string;
  owner: number;
}

export const ROOT_TERMINAL: TerminalPlace = { folder: "/tmp", owner: 0 };

/** A challenge is good this long, and once; `pair`'s folder is there no longer. */
export const CHALLENGE_MS = 30_000;
/** At most this many are good at once; another drops the oldest. */
const MAX_CHALLENGES = 4;
/** `pair` has this long to read its code. */
const TAKE_MS = 5000;
/** `pair --mine`'s socket is open this long at most: the administrator reads and answers there. */
export const MARK_TERMINAL_MS = 5 * 60_000;

/** A challenge as the engine makes one. */
const CHALLENGE = /^[0-9a-f]{32}$/;
/** A code as the engine makes one. */
const CODE = /^[A-Z2-7]{20}$/;
/** The code's id and the engine's. */
const ID = /^[\w-]{1,64}$/;
/** The longest line `pair` takes, its end included. */
const LINE_CHARS = 2048;
/** The last moment a `Date` holds. */
const LAST_MS = 8.64e15;
/** The socket inside `pair`'s folder. */
const SOCKET = "s";

type Clock = { after(ms: number, fn: () => void): () => void };

const freshName = (): string => randomBytes(16).toString("hex");
/** The folder `pair` makes for a challenge, holding the socket. */
const terminalDir = (folder: string, name: string): string =>
  join(folder, `clawtrate-pair-${name}`);

/** A code and all about it, as the engine writes it to the administrator's Terminal. */
export interface MadeCode {
  code: string;
  codeId: string;
  expiresAt: number;
  /** Null for a code for this computer itself. */
  host: string | null;
  port: number;
  engineId: string;
  pin?: string;
  /** The engine's own key, as a device checks it. */
  key?: string;
}

/** The code in `line`; undefined unless it has exactly the engine's form and is for what was `asked`. */
function madeCode(line: string, asked: CodeFor): MadeCode | undefined {
  if (line.indexOf("\n") !== line.length - 1) return undefined;
  let read: unknown;
  try {
    read = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof read !== "object" || read === null) return undefined;
  const { asked: heard, ...made } = read as Record<string, unknown>;
  const { code, codeId, expiresAt, host, port, engineId, pin, key, ...more } = made;
  const whole = (value: unknown, most: number) =>
    Number.isInteger(value) && (value as number) >= 1 && (value as number) <= most;
  const right =
    isDeepStrictEqual(heard, asked) &&
    Object.keys(more).length === 0 &&
    typeof code === "string" &&
    CODE.test(code) &&
    typeof codeId === "string" &&
    ID.test(codeId) &&
    whole(expiresAt, LAST_MS) &&
    // The address asked for, when one was; else the engine's own, as a device can dial it.
    (asked.host === undefined
      ? typeof host === "string" && hostName(host) === host
      : host === asked.host) &&
    whole(port, 65_535) &&
    typeof engineId === "string" &&
    ID.test(engineId) &&
    (!("pin" in made) || (typeof pin === "string" && PIN_PATTERN.test(pin))) &&
    (!("key" in made) || (typeof key === "string" && PIN_PATTERN.test(key)));
  return right ? (made as unknown as MadeCode) : undefined;
}

/** The engine's connection to the administrator's Terminal. */
export interface Terminal {
  /** Aborts once `pair` has closed it. */
  gone: AbortSignal;
  /** Writes `made` there with what was `asked`, and says whether `pair` read it. */
  give(made: MadeCode, asked: object): Promise<boolean>;
  /** One line from the engine to `pair --mine`. */
  say(said: object): void;
  /** The next line `pair --mine` sent; undefined once it closed, sent too long a line, or `ms` passed. */
  hear(ms: number): Promise<string | undefined>;
  close(): void;
  /** Ends the talk once what was said has gone, and cuts it if `pair` hasn't closed soon after. */
  done(): void;
}

/** One side of the talk between the engine and `pair --mine`, a line of JSON at a time. */
export interface Talk {
  /** False when it had closed already, and nothing was sent. */
  say(said: object): boolean;
  hear(ms: number): Promise<string | undefined>;
}

/**
 * The lines `socket` sends, each shorter than `LINE_CHARS`: a longer one cuts it. What it said is
 * kept in order until it is heard, also once it has closed; a line it never ended is dropped.
 */
function talkOn(socket: Socket, clock: Clock): Talk {
  socket.setEncoding("utf8");
  let partial = "";
  const lines: string[] = [];
  let wake = (): void => {};
  let closed = false;
  socket.on("data", (chunk: string) => {
    partial += chunk;
    for (let end = partial.indexOf("\n"); end !== -1; end = partial.indexOf("\n")) {
      lines.push(partial.slice(0, end));
      partial = partial.slice(end + 1);
    }
    if (partial.length >= LINE_CHARS || lines.some((line) => line.length >= LINE_CHARS))
      socket.destroy();
    wake();
  });
  socket.once("close", () => {
    closed = true;
    wake();
  });
  return {
    say(said) {
      if (!closed) socket.write(`${JSON.stringify(said)}\n`);
      return !closed;
    },
    async hear(ms) {
      if (lines.length === 0 && !closed) {
        await new Promise<void>((resolve) => {
          const cancel = clock.after(ms, () => resolve());
          wake = () => {
            cancel();
            resolve();
          };
        });
        wake = () => {};
      }
      const line = lines.shift();
      return line === undefined || line.length >= LINE_CHARS ? undefined : line;
    },
  };
}

/** How the engine looks at `pair`'s folder; the real `node:fs`, but for tests. */
export interface TerminalFs {
  lstatSync: (path: string) => Stats;
  statSync: (path: string) => Stats;
}

const REAL_FS: TerminalFs = { lstatSync, statSync };

/** The engine's side: challenges made, and the connection to the socket opened for one. */
export function administratorTerminals(
  clock: Clock,
  place: TerminalPlace = ROOT_TERMINAL,
  io: TerminalFs = REAL_FS,
) {
  const live = new Set<string>();
  /**
   * The challenge's folder and the socket in it, as the administrator made them: a folder root owns
   * that nobody else may write in, never a link, with a socket root owns inside, both on the same
   * disk as `place.folder` itself. Undefined for any other, so a name the person's own program could
   * make is never taken — including one on a file system that person mounted, which can report any
   * owner and mode it likes but sits on its own device. Only root can mount over `place.folder`
   * itself, so the device the kernel fills in there is trusted.
   */
  const theirs = (challenge: string): { dir: Stats; socket: Stats } | undefined => {
    const dir = terminalDir(place.folder, challenge);
    try {
      const onDisk = io.statSync(place.folder).dev;
      const folder = io.lstatSync(dir);
      const ours =
        folder.isDirectory() &&
        folder.uid === place.owner &&
        (folder.mode & 0o022) === 0 &&
        folder.dev === onDisk;
      if (!ours) return undefined;
      const socket = io.lstatSync(join(dir, SOCKET));
      if (!(socket.isSocket() && socket.uid === place.owner && socket.dev === onDisk))
        return undefined;
      return { dir: folder, socket };
    } catch {
      return undefined;
    }
  };
  const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
  return {
    challenge(): string {
      const challenge = freshName();
      live.add(challenge);
      if (live.size > MAX_CHALLENGES) live.delete(live.values().next().value!);
      clock.after(CHALLENGE_MS, () => live.delete(challenge));
      return challenge;
    },
    /** Uses the challenge up, then connects to its socket; undefined when that isn't theirs. */
    async reach(challenge: unknown): Promise<Terminal | undefined> {
      if (typeof challenge !== "string" || !live.delete(challenge)) return undefined;
      const before = theirs(challenge);
      if (before === undefined) return undefined;
      const socket = connect(join(terminalDir(place.folder, challenge), SOCKET));
      const gone = new AbortController();
      const closed = new Promise<void>((resolve) => {
        socket.once("close", () => {
          gone.abort();
          resolve();
        });
      });
      const connected = await new Promise<boolean>((resolve) => {
        socket.once("connect", () => resolve(true));
        socket.on("error", () => resolve(false));
      });
      // The same folder and socket still there: in a folder only root can write in, so it is what
      // was connected to, and nobody else could have put it there meanwhile.
      const after = connected ? theirs(challenge) : undefined;
      if (
        after === undefined ||
        !same(after.dir, before.dir) ||
        !same(after.socket, before.socket)
      ) {
        socket.destroy();
        return undefined;
      }
      // Read, though `pair` sends nothing but for `--mine`, to see it close.
      const talk = talkOn(socket, clock);
      return {
        ...talk,
        gone: gone.signal,
        async give(made, asked) {
          let written = false;
          const cancel = clock.after(TAKE_MS, () => socket.destroy());
          socket.end(
            `${JSON.stringify({ ...made, asked })}\n`,
            (error?: Error | null) => (written = !error),
          );
          // `pair` closes its end once it has read the code.
          await closed;
          cancel();
          return written && socket.readableEnded;
        },
        close: () => void socket.destroy(),
        done() {
          socket.end();
          clock.after(TAKE_MS, () => socket.destroy());
        },
      };
    },
  };
}

/** `pair`'s socket, open for one code. */
export interface CodeSocket {
  /**
   * The code that came for what was `asked`, once the engine has said it gave it; undefined when
   * none did, or when more than one connection sent something or one sent anything else. Any
   * program can connect, so what is wrong or doubtful is no code.
   */
  take(asked: CodeFor): MadeCode | undefined;
  /** Removes the socket and its folder, and cuts who is connected. Safe to call again. */
  close(): void;
}

/**
 * Makes `pair`'s folder for `challenge` and opens its socket in it, for `ms` at most; `close`, safe
 * to call again, removes both and cuts who is connected. The challenge names the folder, which is
 * made new: none is opened for one that isn't as the engine makes it, nor where anything has that
 * name, a link included. Undefined then.
 */
function rootSocket(
  challenge: unknown,
  clock: Clock,
  folder: string,
  ms: number,
  connected: (socket: Socket) => void,
): { close: () => void } | undefined {
  if (typeof challenge !== "string" || !CHALLENGE.test(challenge)) return undefined;
  const dir = terminalDir(folder, challenge);
  const path = join(dir, SOCKET);
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    connected(socket);
  });
  server.on("error", () => {});
  let made = false;
  let cancel = (): void => {};
  let open = true;
  const close = (): void => {
    // Once: afterwards the name may be anyone's.
    if (!open) return;
    open = false;
    cancel();
    for (const socket of sockets) socket.destroy();
    server.close();
    if (made) rmSync(dir, { recursive: true, force: true });
  };
  try {
    // A folder only root can write in: `mkdir` fails if anything has the name, a link included, so
    // the socket inside is never put through a link, and nobody else can place one there. The mode
    // is set as it is made, so no loose umask leaves it writable before the `chmod` below.
    mkdirSync(dir, { mode: 0o755 });
    made = true;
    chmodSync(dir, 0o755);
    // It is there once this returns, so what stops `pair` finds all of this done or none.
    server.listen(path);
    // The engine's user can connect whatever root's umask is.
    chmodSync(path, 0o666);
  } catch {
    close();
    return undefined;
  }
  cancel = clock.after(ms, close);
  return { close };
}

/**
 * Makes `pair`'s folder for `challenge` and opens its socket, for `CHALLENGE_MS` at most. Undefined
 * where `rootSocket` makes none.
 */
export function openCodeSocket(
  challenge: unknown,
  clock: Clock,
  folder = ROOT_TERMINAL.folder,
): CodeSocket | undefined {
  /** What each connection has sent, up to one character more than a line may have. */
  const sent = new Map<Socket, string>();
  const opened = rootSocket(challenge, clock, folder, CHALLENGE_MS, (socket) => {
    sent.set(socket, "");
    socket.on("data", (chunk: Buffer) => {
      const text = (sent.get(socket)! + chunk.toString("latin1")).slice(0, LINE_CHARS + 1);
      sent.set(socket, text);
      if (text.length > LINE_CHARS) socket.destroy();
    });
    socket.once("close", () => {
      if (sent.get(socket) === "") sent.delete(socket);
    });
  });
  if (opened === undefined) return undefined;
  return {
    take(asked) {
      const [line, ...more] = [...sent.values()].filter((text) => text !== "");
      if (line === undefined || line.length > LINE_CHARS || more.length > 0) return undefined;
      return madeCode(line, asked);
    },
    close: opened.close,
  };
}

/** `pair --mine`'s socket, open for one talk with the engine. */
export interface MarkSocket {
  /**
   * The one connection there, once the engine said it is connected, waiting up to `ms` for it to
   * show; undefined when none came, or once a second has. Any program can connect, so a second ends
   * the talk for both.
   */
  one(ms: number): Promise<Talk | undefined>;
  close(): void;
}

/** Makes `pair --mine`'s folder for `challenge` and opens its socket, for `MARK_TERMINAL_MS` at most. */
export function openMarkSocket(
  challenge: unknown,
  clock: Clock,
  folder = ROOT_TERMINAL.folder,
): MarkSocket | undefined {
  const talks: Talk[] = [];
  const sockets: Socket[] = [];
  let spoiled = false;
  let came = (): void => {};
  const opened = rootSocket(challenge, clock, folder, MARK_TERMINAL_MS, (socket) => {
    sockets.push(socket);
    talks.push(talkOn(socket, clock));
    came();
    if (sockets.length < 2) return;
    spoiled = true;
    for (const each of sockets) each.destroy();
  });
  if (opened === undefined) return undefined;
  return {
    async one(ms) {
      if (talks.length === 0)
        await new Promise<void>((resolve) => {
          const cancel = clock.after(ms, resolve);
          came = () => {
            cancel();
            resolve();
          };
        });
      return spoiled || talks.length !== 1 ? undefined : talks[0];
    },
    close: opened.close,
  };
}
