// The control channel on Windows (#2107). There a socket file can't keep other accounts out:
// `listen(path)` makes a named pipe, and Node can neither give it an access list nor refuse other
// computers. So `serve` listens on a port of 127.0.0.1 the system picks at each start, and writes
// that port with a key of 32 random bytes, also new at each start, to `control.json` in the home,
// which only this account can open (`home-windows.ts`). Any program on the computer can connect to
// the port, so the connection is TLS 1.2 with that key as its pre-shared key (RFC 4279 and 5489,
// done by Node's own TLS): each side proves it holds the key, the key itself is never sent, and
// every connection has keys of its own. Until its handshake ends, within the control socket's
// deadline, a connection is answered nothing and holds none of the owner's places. After the
// handshake the request and answer are the control socket's own (`control.ts`).
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { connect, createServer } from "node:tls";
import {
  askOn,
  controlFailure,
  NoEngineError,
  type ControlAnswer,
  type ControlRequest,
} from "./control-client.ts";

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

/**
 * Removes what an engine that ended without closing left: `control.json` only in the form an engine
 * writes it, and `control.json.new`, which a start cut short leaves part-written, as any file.
 * Anything else, or a file another program holds open, fails the start and stays. Both are looked
 * at before either goes, so a start refused for what is there leaves the home as it found it.
 */
function removeLeft(path: string, fresh: string): void {
  const left = [path, fresh].filter((each) => {
    const found = foundAt(each);
    if (found === undefined) return false;
    if (!found.isFile()) throw notOurs(each);
    if (each === fresh) return true;
    const text = found.size <= MAX_CONTROL_FILE_BYTES ? readFileSync(each, "utf8") : "";
    if (parseControlFile(text) === undefined) throw notOurs(each);
    return true;
  });
  for (const each of left) unlinkSync(each);
}

/** The connections to serve, and to cut when the channel closes (`controlConnections`). */
export interface ControlConnections {
  serve(socket: Socket): void;
  cut(): void;
}

/**
 * Listens on a port of 127.0.0.1 the system picks, and writes it with a new key to
 * `<home>/control.json`; each connection whose handshake proves the key goes to `connections`.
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
  removeLeft(path, fresh);
  const key = randomBytes(KEY_BYTES);
  /** Every connection, its handshake ended or not, to be cut when the channel closes. */
  const raw = new Set<Socket>();
  const server = createServer(
    {
      ...CONTROL_TLS,
      allowHalfOpen: true,
      handshakeTimeout: deadlineMs,
      pskCallback: (_socket, identity) => (identity === IDENTITY ? key : null),
    },
    (socket) => connections.serve(socket),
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

/** The port and key in `<home>/control.json`; with no file there, `NoEngineError`. */
function readControlFile(home: string): ControlEntry {
  const path = join(home, CONTROL_FILE);
  const found = foundAt(path);
  if (found === undefined) throw new NoEngineError(`${path} is not there.`);
  if (!found.isFile() || found.size > MAX_CONTROL_FILE_BYTES) throw notOurs(path);
  const entry = parseControlFile(readFileSync(path, "utf8"));
  if (entry === undefined) throw notOurs(path);
  return entry;
}

/**
 * Sends `request` to the engine serving `home` on Windows, whose home has been checked, and
 * resolves with its answer, waiting `waitMs` for it. The request is sent only once the handshake has
 * proved that what answers holds the key. With no control file there, nothing listening at its
 * port, or a program there that does not prove it holds the key within `deadlineMs`, it rejects
 * with `NoEngineError`, and nothing that program sent is read.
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
  const handshake = setTimeout(() => socket.destroy(notEngine()), deadlineMs);
  socket.once("secureConnect", () => {
    secured = true;
    clearTimeout(handshake);
  });
  socket.once("close", () => clearTimeout(handshake));
  return askOn(socket, "secureConnect", request, waitMs, (error, answerRead) => {
    const failed = controlFailure(error, answerRead);
    return secured || failed instanceof NoEngineError ? failed : notEngine();
  });
}
