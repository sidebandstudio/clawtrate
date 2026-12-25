// The control channel on Windows (#2107): a port of 127.0.0.1 the system picks, and a key, both new
// at each start and written to `control.json` in the home, which only this account can open
// (`home-windows.ts`). Any program on the computer can connect to the port, so the connection is TLS
// with that key as its pre-shared key, and is told nothing until its handshake has proved the key
// and it has made a file in the home (`controlProof`): a program in a sandbox may read the key but
// write nothing there. The engine makes one too, or is asked nothing: such a program may have taken
// an ended engine's port. After that the request and answer are the control socket's own
// (`control.ts`). Why not a named pipe, and what this keeps out, is in `docs/decisions.md`.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { connect, createServer, type TLSSocket } from "node:tls";
import {
  askOn,
  controlFailure,
  NoAnswerError,
  NoEngineError,
  type ControlAnswer,
  type ControlRequest,
} from "./control-client.ts";
import { Refusal } from "./refusal.ts";

/** The file in the home that names the engine's port and holds the key. */
export const CONTROL_FILE = "control.json";
/** Where that file is written first, so no client ever reads half of it. */
export const CONTROL_FILE_NEW = "control.json.new";
/** A control file longer than this is not the engine's. */
const MAX_CONTROL_FILE_BYTES = 256;
const VERSION = 1;
const KEY_BYTES = 32;
/** Who the client says it is: the same for every engine, as only the key proves anything. */
const IDENTITY = "clawtrate-engine control 1";
/**
 * TLS 1.2 with the key alone: an ephemeral key exchange, so each connection has keys of its own,
 * and an AEAD cipher. There is no certificate on either side.
 */
export const CONTROL_TLS = {
  minVersion: "TLSv1.2",
  maxVersion: "TLSv1.2",
  ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
} as const;

/** A proof file's name: `controlProof`. */
const PROOF = /^control\.proof-[0-9a-f]{64}$/;
/**
 * The empty file each side of a connection makes in `home` to show the other that it can write
 * there: the engine serves no connection without the command's, and a command sends no request
 * without the engine's. Each removes the other's once seen. Both sides take the two names from the
 * connection's own TLS keys (RFC 5705), so they are never sent, no other connection has the same
 * ones, and nothing in between can have a side make another's. Directly in the home, which no bot
 * works in.
 */
export const controlProof = (home: string, socket: TLSSocket, by: "command" | "engine"): string => {
  const said = socket.exportKeyingMaterial(32, "EXPERIMENTAL clawtrate-engine", Buffer.from(by));
  return join(home, `control.proof-${said.toString("hex")}`);
};

/** Makes the proof file at `path`, never in the place of anything there. */
const makeProof = (path: string): void => closeSync(openSync(path, "wx", 0o600));

/** Whether the proof file at `path` is there; it is removed if so. */
function takeProof(path: string): boolean {
  try {
    if (foundAt(path)?.isFile() !== true) return false;
  } catch {
    return false;
  }
  removeProof(path);
  return true;
}

/** One that can't go now, held open by another program, goes later, at the next start at the latest. */
function removeProof(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Gone already, or left: it holds nothing, and proves nothing for another connection.
  }
}

/** At most this many that couldn't go are remembered; any more go at the next start. */
const MAX_KEPT_PROOFS = 1000;

/** What the control file holds. */
export interface ControlEntry {
  port: number;
  key: Buffer;
}

export const controlFileText = ({ port, key }: ControlEntry): string =>
  `${JSON.stringify({ v: VERSION, port, key: key.toString("base64url") })}\n`;

/** The entry in a control file's text, written as `controlFileText` writes it; else undefined. */
export function parseControlFile(text: string): ControlEntry | undefined {
  if (!text.endsWith("\n")) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(0, -1));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { v, port, key } = value as Record<string, unknown>;
  if (Object.keys(value).join() !== "v,port,key") return undefined;
  if (v !== VERSION || typeof port !== "number" || typeof key !== "string") return undefined;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  const bytes = Buffer.from(key, "base64url");
  return bytes.length === KEY_BYTES && bytes.toString("base64url") === key
    ? { port, key: bytes }
    : undefined;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** What is at `path`, without following a link; undefined for nothing. */
function foundAt(path: string) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

const notOurs = (path: string) =>
  new Error(
    `${path} is not the engine's control file. It is left as it is; remove it, then start again.`,
  );

/** Reads or removes what an ended engine left at `path`, or says why the engine can't start. */
function fromLeft<T>(path: string, take: (path: string) => T): T {
  try {
    return take(path);
  } catch (cause) {
    throw new Error(
      `An engine that ended left ${path}, and it can't be removed, so the engine did not start. Another program may have it open, such as one a bot left running. End that program or restart this computer, then start again.`,
      { cause },
    );
  }
}

/**
 * Removes what an engine that ended without closing left: `control.json` only in the form an engine
 * writes it, and `control.json.new`, which a start cut short leaves part-written, as any file.
 * Anything else, or a file another program holds open, fails the start and stays. Both are looked
 * at before either goes, so a start refused for what is there leaves the home as it found it. Proof
 * files left by an engine and a client that both ended go too.
 */
function removeLeft(home: string, path: string, fresh: string): void {
  const left = [path, fresh].filter((each) => {
    const found = foundAt(each);
    if (found === undefined) return false;
    if (!found.isFile()) throw notOurs(each);
    if (each === fresh) return true;
    const text =
      found.size <= MAX_CONTROL_FILE_BYTES ? fromLeft(each, (at) => readFileSync(at, "utf8")) : "";
    if (parseControlFile(text) === undefined) throw notOurs(each);
    return true;
  });
  for (const each of left) fromLeft(each, unlinkSync);
  for (const name of readdirSync(home)) if (PROOF.test(name)) removeProof(join(home, name));
}

/** The connections to serve, and to cut when the channel closes (`controlConnections`). */
export interface ControlConnections {
  serve(socket: Socket): void;
  cut(): void;
}

/**
 * Listens on a port of 127.0.0.1 the system picks, and writes it with a new key to
 * `<home>/control.json`; each connection whose handshake proves the key, and whose client has made
 * its proof file by the time it sends anything, goes to `connections`. Any other is cut unanswered.
 * Called only once the home's lock is held, so a control file there is no running engine's. The
 * file is written as `control.json.new`, then given its name with a hard link, which never replaces
 * a file put there meanwhile. On close it is removed first, while it is still the file this start
 * made: one found there instead stays, whatever it holds.
 */
export async function startWindowsControl(
  home: string,
  connections: ControlConnections,
  deadlineMs: number,
): Promise<{ close(): Promise<void> }> {
  const path = join(home, CONTROL_FILE);
  const fresh = join(home, CONTROL_FILE_NEW);
  removeLeft(home, path, fresh);
  const key = randomBytes(KEY_BYTES);
  /** Every connection, its handshake ended or not, to be cut when the channel closes. */
  const raw = new Set<Socket>();
  /** Both proof files of each connection still open. */
  const proofs = new Set<string>();
  /** Those another program held open as their connection ended, to try again. */
  const kept = new Set<string>();
  const server = createServer(
    {
      ...CONTROL_TLS,
      allowHalfOpen: true,
      handshakeTimeout: deadlineMs,
      pskCallback: (_socket, identity) => (identity === IDENTITY ? key : null),
    },
    (socket) => {
      const proof = controlProof(home, socket, "command");
      const own = controlProof(home, socket, "engine");
      // Before this returns, and so before the last of the handshake goes out: it is there once the
      // command's side is over, and stays while the connection does.
      let shown = false;
      proofs.add(proof).add(own);
      try {
        makeProof(own);
        shown = true;
      } catch {
        // A full disk, say. The command finds no file, and says so.
      }
      socket.on("error", () => socket.destroy());
      const late = setTimeout(() => socket.destroy(), deadlineMs);
      socket.once("readable", () => {
        clearTimeout(late);
        if (shown && takeProof(proof)) connections.serve(socket);
        else socket.destroy();
      });
      // One whose client ended before it asked leaves no file either.
      socket.once("close", () => {
        clearTimeout(late);
        for (const each of [proof, own]) {
          takeProof(each);
          proofs.delete(each);
          if (kept.size < MAX_KEPT_PROOFS && existsSync(each)) kept.add(each);
        }
        // Up to the first still held, so however many there are, a connection costs one try.
        for (const each of kept) {
          removeProof(each);
          kept.delete(each);
          if (!existsSync(each)) continue;
          // Last in line, so one held for good keeps no other waiting.
          kept.add(each);
          break;
        }
      });
    },
  );
  server.on("connection", (socket: Socket) => {
    raw.add(socket);
    socket.once("close", () => raw.delete(socket));
  });
  // A failed or late handshake is the client's affair: nothing is said, and the connection is gone.
  server.on("tlsClientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const text = controlFileText({ port: (server.address() as AddressInfo).port, key });
  /** The file this start made, by its disk's and its own numbers; undefined until written. */
  let made: { dev: bigint; ino: bigint } | undefined;
  let named = false;
  /** Removes `at` while it is the file this start made, holding `text`; else leaves it. */
  const removeOurs = (at: string): void => {
    try {
      const found = foundAt(at);
      const same = made !== undefined && found?.dev === made.dev && found.ino === made.ino;
      if (same && found.isFile() && readFileSync(at, "utf8") === text) unlinkSync(at);
    } catch {
      // Left as a crash leaves it: the next start removes it.
    }
  };
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      // First, so no client is sent to an engine that is going.
      if (named) removeOurs(path);
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      connections.cut();
      for (const socket of raw) socket.destroy();
      // Now, as the process may end before each connection says it is closed.
      for (const each of [...proofs, ...kept]) takeProof(each);
      await stopped;
    })());
  try {
    // Made new in the home, the file takes the home's access list.
    const fd = openSync(fresh, "wx", 0o600);
    try {
      writeFileSync(fd, text);
      const { dev, ino } = fstatSync(fd, { bigint: true });
      made = { dev, ino };
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(fresh, path);
    } catch (error) {
      throw codeOf(error) === "EEXIST" ? notOurs(path) : error;
    }
    named = true;
    unlinkSync(fresh);
  } catch (error) {
    // Nothing is left listening, or written, by a start that failed.
    removeOurs(fresh);
    await close();
    throw error;
  }
  return { close };
}

/** Why a command could not make its proof file: a sandbox, or what the system says. */
const cannotWrite = (home: string, error: unknown) =>
  ["EPERM", "EACCES"].includes(codeOf(error) ?? "")
    ? `The engine takes requests only from a program that can write in ${home}, and this one can't. Run the command in a terminal of your own, outside any sandbox.`
    : `The engine takes requests only from a program that can make a file in ${home}, and this one couldn't: ${(error as Error).message.split(", open")[0]}. Put that right, then try again.`;

/**
 * What answers holds the key and made no proof file: a program that took the port, or an engine that
 * can't. Never `NoEngineError`, as the second is running.
 */
const notShown = (home: string) =>
  `What answers at the engine's port has not shown that it can write in ${home}, as the engine can, so it was asked nothing. If the engine is running, stop it and see that the disk isn't full. Then start it again.`;

/** The port and key in `<home>/control.json`; with no file there, `NoEngineError`. */
function readControlFile(home: string): ControlEntry {
  const path = join(home, CONTROL_FILE);
  const gone = () => new NoEngineError(`${path} is not there.`);
  const found = foundAt(path);
  if (found === undefined) throw gone();
  if (!found.isFile() || found.size > MAX_CONTROL_FILE_BYTES) throw notOurs(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    // Removed since it was found, by an engine that stopped.
    if (codeOf(cause) === "ENOENT") throw gone();
    throw new Refusal(
      `${path} can't be read, so the engine was asked nothing. Another program may have it open, such as one a bot left running. End that program or restart this computer, then try again.`,
      "failed",
      { cause },
    );
  }
  const entry = parseControlFile(text);
  if (entry === undefined) throw notOurs(path);
  return entry;
}

/**
 * Sends `request` to the engine serving `home` on Windows, whose home has been checked, and
 * resolves with its answer, waiting `waitMs` for it. The request is sent only once the handshake has
 * proved that what answers holds the key, and once this has made its proof file in the home and
 * found the engine's; without either it is refused here. Nothing the engine sends before that is
 * read. With no control file there, nothing listening at its port, or a program there that ends the
 * handshake without the key, it rejects with `NoEngineError`. A handshake not over within
 * `deadlineMs` is `NoAnswerError`: the engine may only be slow, and nothing there said it isn't the
 * engine.
 */
export function askWindowsControl(
  home: string,
  request: ControlRequest,
  waitMs: number,
  deadlineMs: number,
): Promise<ControlAnswer> {
  let entry: ControlEntry;
  try {
    entry = readControlFile(home);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  const { port, key } = entry;
  const notEngine = () => new NoEngineError(`What answers on port ${port} is not the engine.`);
  const socket = connect({
    ...CONTROL_TLS,
    host: "127.0.0.1",
    port,
    pskCallback: () => ({ psk: key, identity: IDENTITY }),
    // No certificate: the handshake itself proves the key.
    checkServerIdentity: () => undefined,
  });
  let secured = false;
  let proof: string | undefined;
  const asked = performance.now();
  const handshake = setTimeout(() => socket.destroy(new NoAnswerError()), deadlineMs);
  socket.once("secureConnect", () => {
    secured = true;
    clearTimeout(handshake);
    // Before `askOn` sends the request, whose listener comes after this one.
    const shown = takeProof(controlProof(home, socket, "engine"));
    // An engine keeps its file for `deadlineMs`. A command held up for longer can't tell.
    const late = performance.now() - asked >= deadlineMs;
    const path = controlProof(home, socket, "command");
    try {
      makeProof(path);
      proof = path;
    } catch (error) {
      return void socket.destroy(new Refusal(cannotWrite(home, error), "home", { cause: error }));
    }
    if (!shown) socket.destroy(late ? new NoAnswerError() : new Refusal(notShown(home), "failed"));
  });
  socket.once("close", () => {
    clearTimeout(handshake);
    if (proof !== undefined) removeProof(proof);
  });
  return askOn(socket, "secureConnect", request, waitMs, (error, answerRead) => {
    const failed = controlFailure(error, answerRead);
    const said = failed instanceof NoEngineError || failed instanceof NoAnswerError;
    return secured || said ? failed : notEngine();
  });
}
