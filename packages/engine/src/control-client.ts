// Asking a running engine something through its control socket (`control.ts`): where the socket is,
// what may be asked and how its answer reads. It loads nothing else of the engine, so the app's
// main process can ask without loading one.
import { lstatSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

/** `serve`'s home when none is given: a folder of its own, apart from the app's engine. */
export const defaultServeHome = (personHome: string): string =>
  join(personHome, ".clawtrate-engine");

/** The launch agent's label: apart from the desktop app's bundle identifier, `dev.clawtrate.desktop`. */
export const SERVICE_LABEL = "dev.clawtrate.engine";

/** Where `service install` keeps its launch agent on macOS. */
export const macUnitFolder = (personHome: string): string =>
  join(personHome, "Library", "LaunchAgents");

/** That launch agent's file. */
export const macServiceFile = (personHome: string): string =>
  join(macUnitFolder(personHome), `${SERVICE_LABEL}.plist`);

/**
 * The link to the engine's program that an install keeps on the person's `PATH` (the install script
 * in `@clawtrate/machines`): `~/.local/bin/clawtrate-engine`.
 */
export const launcherFile = (personHome: string): string =>
  join(personHome, ".local", "bin", "clawtrate-engine");

/** The socket's file in the home. */
export const CONTROL_SOCKET = "control.sock";

/** The longest socket path the system takes, its closing zero byte included. */
const SOCKET_PATH_LIMIT: Partial<Record<NodeJS.Platform, number>> = { darwin: 104, linux: 108 };

export const controlPath = (home: string): string => join(home, CONTROL_SOCKET);

export class ControlPathTooLongError extends Error {
  constructor() {
    super("The home's path is too long for its control socket; use a shorter --home.");
    this.name = "ControlPathTooLongError";
  }
}

/** Throws when `path` is longer than a socket's path may be on `platform`. */
export function checkControlPath(path: string, platform: NodeJS.Platform): void {
  const limit = SOCKET_PATH_LIMIT[platform] ?? 104;
  if (Buffer.byteLength(path) >= limit) throw new ControlPathTooLongError();
}

/** What a code is asked for; `link`: for a link of its own, so it is refused without the engine's key. */
export type CodeFor = { host?: string | null; lan?: true; link?: true };

export type ControlRequest =
  /** With `host` null, a code for this computer itself, which `pair --here` asks for. */
  /** With `lan` true, a code for the local network, refused when the engine does not listen there. */
  | ({ request: "code" } & CodeFor)
  /**
   * A code that never waits for a yes, written with all about it to the socket `pair`, run as root,
   * opened for `challenge`, and there alone: the answer says only yes or no (`administrator.ts`).
   */
  | ({ request: "administrator-code"; challenge: string } & CodeFor)
  /** A challenge for that, good once for `CHALLENGE_MS`. */
  | { request: "administrator-challenge" }
  /**
   * `pair --mine`: the engine connects to the socket `pair`, run as root, opened for `challenge`,
   * and talks there alone about which device the administrator says is theirs (`devices/mark.ts`).
   */
  | { request: "administrator-mark"; challenge: string }
  /** With `waiting`, from an update as it waits for turns before its restart (`update.ts`). */
  | { request: "status"; waiting?: true }
  | { request: "sharing-off" }
  | { request: "tunnel-on" }
  | { request: "tunnel-off" }
  /** `port`, a port to listen on and keep, in place of the kept one. */
  | { request: "lan-on"; port?: number }
  | { request: "lan-off" }
  /** A new key for the engine, where its last one is gone or can't be read. */
  | { request: "key-renew"; engineId?: string }
  /** Whether the bots of a copied engine work on this computer. */
  | { request: "copied"; here: boolean };

export type ControlAnswer =
  | ({ ok: true } & Record<string, unknown>)
  /** A refusal; an engine closed to apps says more with it (`ClosedControl`). */
  | ({ ok: false; reason: string } & Record<string, unknown>);

/** With `busy`: the engine is held closed, and `why` is a reason its older readers don't know. */
const HELD_TOO = "held";

/**
 * `answer` as the engine sends it. A reader from before `blocked` takes a held engine whose reason it
 * doesn't know for one that put its record back, and offers the version before. It is told that the
 * engine is busy instead, which each of them knows and offers nothing for; the rest says it to one
 * that knows more (`answerRead`).
 */
export const answerSent = (answer: ControlAnswer): ControlAnswer =>
  !answer.ok && answer.reason === "held" && answer.why === "blocked"
    ? { ...answer, reason: "busy", closed: HELD_TOO }
    : answer;

/** An answer as it was before `answerSent`. */
function answerRead(answer: ControlAnswer): ControlAnswer {
  if (answer?.ok !== false || answer.reason !== "busy" || answer.closed !== HELD_TOO) return answer;
  const { closed: _, ...said } = answer;
  return { ...said, reason: "held" };
}

/** What is at a socket's path, never through a link; undefined when nothing is. */
export const socketAt = (path: string) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

export class NoEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoEngineError";
  }
}

/** No answer came from the engine within the request's wait. */
export class NoAnswerError extends Error {
  constructor() {
    super("No answer came.");
    this.name = "NoAnswerError";
  }
}

/** What came back isn't JSON. */
export class UnreadableAnswerError extends Error {
  constructor() {
    super("The engine's answer could not be read.");
    this.name = "UnreadableAnswerError";
  }
}

/**
 * What a client's socket error means: no engine, the engine's busy answer (a reset or a broken
 * pipe before any answer was read is a connection refused at the limit), or the error itself.
 */
export function controlFailure(
  error: NodeJS.ErrnoException,
  answerRead: boolean,
): ControlAnswer | Error {
  const code = error.code ?? "";
  if (["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(code))
    return new NoEngineError(error.message);
  if (!answerRead && (code === "ECONNRESET" || code === "EPIPE")) {
    return { ok: false, reason: "busy" };
  }
  return error;
}

/**
 * Sends `request` to the engine serving `home` and resolves with its answer, which it waits `waitMs`
 * for. With no socket there, or nothing listening on it, it rejects with `NoEngineError`.
 */
export function askControlWithin(
  home: string,
  request: ControlRequest,
  platform: NodeJS.Platform,
  waitMs: number,
): Promise<ControlAnswer> {
  const path = controlPath(home);
  try {
    checkControlPath(path, platform);
    if (socketAt(path)?.isSocket() !== true) throw new NoEngineError(`${path} is not a socket.`);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const chunks: Buffer[] = [];
    const wait = setTimeout(() => socket.destroy(new NoAnswerError()), waitMs);
    socket.once("close", () => clearTimeout(wait));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const failure = controlFailure(error, chunks.length > 0);
      if (failure instanceof Error) reject(failure);
      else resolve(failure);
    });
    socket.on("end", () => {
      try {
        resolve(answerRead(JSON.parse(Buffer.concat(chunks).toString("utf8")) as ControlAnswer));
      } catch {
        reject(new UnreadableAnswerError());
      }
    });
  });
}
