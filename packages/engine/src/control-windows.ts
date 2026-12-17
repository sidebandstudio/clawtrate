// The control channel on Windows (#2107), where no socket file in the home keeps other accounts
// out. `serve` listens on a port of 127.0.0.1 the system picks at each start, and writes that port
// with a key of 32 random bytes, also new at each start, to `control.json` in the home, which only
// this user can open (`home-windows.ts`). Any program on the computer can connect to the port, so
// the key is never sent: each side proves it holds it. On a connection the engine first sends a
// challenge of 32 random bytes. The request comes back sealed with AES-256-GCM, under a key derived
// from the home's key for requests alone and bound to that challenge; the answer goes back sealed
// under the key for answers, bound to the challenge and to the request's exact line. A line that
// does not open is never acted on, shown or answered. The rest is the control socket's own:
// one request, one answer, its limits, its deadline and its busy answer. Only a request that opens
// takes one of the owner's places; until then a connection waits in a bound of its own.
import { execFile, execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import {
  answerControl,
  CONTROL_DEADLINE_MS,
  CONTROL_WAIT_MS,
  finishWith,
  MAX_CONTROL_CONNECTIONS,
  MAX_CONTROL_REQUEST_BYTES,
  NoEngineError,
  type ControlAnswer,
  type ControlEngine,
  type ControlOptions,
  type ControlRequest,
  type ControlSocket,
} from "./control.ts";

/** The file in the home that names the engine's port and holds the key. */
export const CONTROL_FILE = "control.json";
/** Where that file is written first, so no client ever reads half of it. */
export const CONTROL_FILE_NEW = "control.json.new";
/** A control file longer than this is not the engine's. */
const MAX_CONTROL_FILE_BYTES = 256;
/** A sealed request's line past this is cut: one of `MAX_CONTROL_REQUEST_BYTES`, sealed, is shorter. */
export const MAX_SEALED_REQUEST_BYTES = 2048;
/** An answer's line past this is not the engine's. */
export const MAX_SEALED_ANSWER_BYTES = 64 * 1024;
/** The challenge's line past this is not the engine's. */
const MAX_HELLO_BYTES = 128;
/**
 * At most this many connections at once whose request has not opened yet. Any program on the
 * computer can make them, so past it the oldest is cut: holding connections open keeps neither the
 * owner's places nor the owner's next connection.
 */
export const MAX_CONTROL_HANDSHAKES = 16;

/** The protocol's version: in each line, and bound into each seal. */
const VERSION = 1;
const KEY_BYTES = 32;
const CHALLENGE_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Each direction's key is derived with its own label, which each seal is bound to as well. */
const LABEL = {
  request: "clawtrate-engine control 1 request",
  answer: "clawtrate-engine control 1 answer",
} as const;

/** The key for requests and the key for answers, both derived from the home's key. */
export interface ControlKeys {
  request: Buffer;
  answer: Buffer;
}

export const controlKeys = (key: Buffer): ControlKeys => ({
  request: Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), LABEL.request, KEY_BYTES)),
  answer: Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), LABEL.answer, KEY_BYTES)),
});

/** What a seal is bound to: its direction, the connection's challenge and, for an answer, its request. */
const boundTo = (direction: keyof typeof LABEL, challenge: Buffer, requestLine?: string) =>
  Buffer.concat([
    Buffer.from(`${LABEL[direction]}\n`),
    challenge,
    ...(requestLine === undefined ? [] : [createHash("sha256").update(requestLine).digest()]),
  ]);

/** Bytes as base64url writes them; any other spelling is not. */
const bytesOf = (text: unknown): Buffer | undefined => {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
};

/** The fields of a JSON object holding exactly `names`, or undefined. */
function fieldsOf(line: string, names: readonly string[]): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const exact = keys.length === names.length && names.every((name) => keys.includes(name));
  return exact && (value as Record<string, unknown>).v === VERSION
    ? (value as Record<string, unknown>)
    : undefined;
}

function seal(key: Buffer, bound: Buffer, plain: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(bound);
  const box = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({
    v: VERSION,
    iv: iv.toString("base64url"),
    box: box.toString("base64url"),
  });
}

/** What `line` seals, once its tag proves it was sealed with `key` and bound to `bound`. */
function open(key: Buffer, bound: Buffer, line: string): Buffer | undefined {
  const sealed = fieldsOf(line, ["v", "iv", "box"]);
  const iv = bytesOf(sealed?.iv);
  const box = bytesOf(sealed?.box);
  if (iv?.length !== IV_BYTES || box === undefined || box.length < TAG_BYTES) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(bound);
    decipher.setAuthTag(box.subarray(box.length - TAG_BYTES));
    const text = decipher.update(box.subarray(0, box.length - TAG_BYTES));
    // Nothing of it is used before `final` has checked the tag.
    return Buffer.concat([text, decipher.final()]);
  } catch {
    return undefined;
  }
}

export const sealRequest = (keys: ControlKeys, challenge: Buffer, request: string): string =>
  seal(keys.request, boundTo("request", challenge), Buffer.from(request));

export const openRequest = (keys: ControlKeys, challenge: Buffer, line: string) =>
  open(keys.request, boundTo("request", challenge), line);

export const sealAnswer = (
  keys: ControlKeys,
  challenge: Buffer,
  requestLine: string,
  answer: string,
): string => seal(keys.answer, boundTo("answer", challenge, requestLine), Buffer.from(answer));

export const openAnswer = (
  keys: ControlKeys,
  challenge: Buffer,
  requestLine: string,
  line: string,
) => open(keys.answer, boundTo("answer", challenge, requestLine), line);

/** The engine's first line on a connection: the challenge, which it never uses again. */
export const helloLine = (challenge: Buffer): string =>
  JSON.stringify({ v: VERSION, challenge: challenge.toString("base64url") });

export const challengeOf = (line: string): Buffer | undefined => {
  const challenge = bytesOf(fieldsOf(line, ["v", "challenge"])?.challenge);
  return challenge?.length === CHALLENGE_BYTES ? challenge : undefined;
};

/** What the control file holds. */
export interface ControlEntry {
  port: number;
  key: Buffer;
}

export const controlFileText = ({ port, key }: ControlEntry): string =>
  `${JSON.stringify({ v: VERSION, port, key: key.toString("base64url") })}\n`;

export function parseControlFile(text: string): ControlEntry | undefined {
  if (!text.endsWith("\n")) return undefined;
  const entry = fieldsOf(text.slice(0, -1), ["v", "port", "key"]);
  const port = entry?.port;
  const key = bytesOf(entry?.key);
  const valid = typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535;
  return valid && key?.length === KEY_BYTES ? { port, key } : undefined;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/**
 * How long a Windows PowerShell run may take. The first Windows PowerShell start on a machine
 * usually takes a few seconds, and sometimes ten times that.
 */
export const POWERSHELL_MS = 60_000;

/** The Windows that is running's own folder, from the kernel's name for it, never the environment. */
const SYSTEM_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";

/**
 * Runs `script` in Windows PowerShell, from the system folder Windows itself names, and gives what
 * it printed. Its values come from `values`, never from its text. Node adds the few variables
 * Windows needs from this process. PSModulePath is not one of them, so a PowerShell 7 that started
 * this one can't hand Windows PowerShell its modules: the scripts use .NET calls alone. Nor is the
 * path of the cache that lists each module's commands, so a cmdlet could make Windows PowerShell
 * look through every module installed, which takes tens of seconds where many are. Loading a
 * module is turned off, so a script that needs one fails at once.
 */
function powershell(script: string, values: Readonly<Record<string, string>>) {
  const root = realpathSync.native(SYSTEM_ROOT);
  const shell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const guarded = `$PSModuleAutoLoadingPreference = 'None'\n${script}`;
  const encoded = Buffer.from(guarded, "utf16le").toString("base64");
  return [
    shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      env: { SystemRoot: root, ...values },
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: POWERSHELL_MS,
      windowsHide: true,
    },
  ] as const;
}
export async function runWindowsPowerShell(
  script: string,
  values: Readonly<Record<string, string>>,
): Promise<string> {
  const { stdout } = await promisify(execFile)(...powershell(script, values));
  return stdout;
}

/** Upload completion is synchronous. Keep the same shell, environment and time limit. */
export function runWindowsPowerShellSync(
  script: string,
  values: Readonly<Record<string, string>>,
): void {
  const [shell, args, options] = powershell(script, values);
  execFileSync(shell, args, { ...options, stdio: "pipe" });
}

/** Puts the file at `from` at `to`, whole, and fails when anything is at `to` as it does. */
export type Publish = (from: string, to: string) => Promise<void>;

/**
 * Windows' own move, which fails when anything is at `to` at that moment, a link included: Node's
 * rename would replace it. Windows PowerShell is given the two paths alone, never what the file
 * holds. Exported for the tests on Windows alone.
 */
export const moveWithoutReplacing: Publish = async (from, to) => {
  await runWindowsPowerShell(
    "$ErrorActionPreference = 'Stop'\n[IO.File]::Move($env:CLAWTRATE_MOVE_FROM, $env:CLAWTRATE_MOVE_TO)",
    { CLAWTRATE_MOVE_FROM: from, CLAWTRATE_MOVE_TO: to },
  );
};

const notOurs = (path: string) =>
  new Error(`${path} is not the engine's control file; it is left as it is.`);

const inUse = (path: string) =>
  new Error(`Another program has ${path} open; the engine leaves it as it is and does not start.`);

/** A look, then a rename: on other systems, where this channel runs only in the tests. */
const renameWhereFree: Publish = async (from, to) => {
  if (foundAt(to) !== undefined) throw notOurs(to);
  renameSync(from, to);
};

/** How a start puts its new control file in place. Exported for the tests. */
export const publishControlFile: Publish =
  process.platform === "win32" ? moveWithoutReplacing : renameWhereFree;

/** What is at `path`, without following a link; undefined for nothing. */
function foundAt(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** A program holding `path` open without sharing it is said as such; any other error as it is. */
const heldOr = (path: string, error: unknown): unknown =>
  codeOf(error) === "EPERM" || codeOf(error) === "EBUSY" ? inUse(path) : error;

/**
 * Whether an engine that ended without closing left a file at `path` to remove: the control file
 * only in the form an engine writes it, with no other name, and `control.json.new`, which a start
 * cut short leaves part-written, as any file. Anything else is refused and left as it is.
 */
function leftBehind(path: string, partial: boolean): boolean {
  const found = foundAt(path);
  if (found === undefined) return false;
  if (!found.isFile()) throw notOurs(path);
  if (partial) return true;
  if (found.nlink !== 1 || found.size > MAX_CONTROL_FILE_BYTES) throw notOurs(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw heldOr(path, error);
  }
  if (parseControlFile(text) === undefined) throw notOurs(path);
  return true;
}

/**
 * Removes what `leftBehind` found, in one try. A program that has it open without sharing it fails
 * the start, and the file stays: a later try could remove a file put there since.
 */
function removeLeft(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw heldOr(path, error);
  }
}

/** Which file this start made: its disk's and its own numbers, in full, as bigints. */
interface MadeFile {
  dev: bigint;
  ino: bigint;
}

/**
 * Removes `path` while it is the file this start made, `made`, holding `text` as written, in one
 * try; else, or when it can't, leaves it as a crash leaves it: the next start removes it, and a
 * client finds no engine behind it. A file put there since stays, even one of the same bytes, and
 * a later try could remove one.
 */
function removeOurs(path: string, text: string, made: MadeFile | undefined): void {
  try {
    if (made === undefined) return;
    const found = lstatSync(path, { bigint: true });
    const same = found.isFile() && found.dev === made.dev && found.ino === made.ino;
    if (same && readFileSync(path, "utf8") === text) unlinkSync(path);
  } catch {
    // Left for the next start.
  }
}

/** Writes `text` to a file made new at `path`, and gives which file it made. */
function writeNew(path: string, text: string): MadeFile {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, text);
    const { dev, ino } = fstatSync(fd, { bigint: true });
    return { dev, ino };
  } finally {
    closeSync(fd);
  }
}

/**
 * Listens on a port of 127.0.0.1 the system picks, and writes it with a new key to
 * `<home>/control.json`. Called only once the home's lock is held: a control file an engine that
 * ended without closing left, in the engine's form, is removed then, as is any `control.json.new`
 * file; anything else at either path is refused, and both are left as they are, and so is one
 * another program has open. The file is written as `control.json.new`, then moved in place only
 * while nothing is there (`publish`, which tests may replace). It is removed first when it closes,
 * once this start has put it in place: a file found there instead stays, whatever it holds.
 */
export async function startWindowsControl(
  home: string,
  engine: ControlEngine,
  { clock, publish = publishControlFile }: Pick<ControlOptions, "clock"> & { publish?: Publish },
): Promise<ControlSocket> {
  const path = join(home, CONTROL_FILE);
  const fresh = join(home, CONTROL_FILE_NEW);
  // Both are looked at before either goes: a start refused for what is there leaves the home as it
  // found it.
  const left = [path, fresh].filter((each) => leftBehind(each, each === fresh));
  for (const each of left) removeLeft(each);
  const key = randomBytes(KEY_BYTES);
  const keys = controlKeys(key);

  /** Every connection, to be cut when the channel closes. */
  const open = new Set<Socket>();
  /** The connections whose request has not opened yet, oldest first: none holds a place. */
  const waiting = new Set<Socket>();
  /** The owner's connections that hold a place, as on the control socket. */
  const placed = new Set<Socket>();
  const serve = (socket: Socket): void => {
    const [oldest] = waiting;
    if (oldest !== undefined && waiting.size >= MAX_CONTROL_HANDSHAKES) {
      waiting.delete(oldest);
      oldest.destroy();
    }
    open.add(socket);
    waiting.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      open.delete(socket);
      waiting.delete(socket);
    });
    const release = (): void => void placed.delete(socket);
    const challenge = randomBytes(CHALLENGE_BYTES);
    const chunks: Buffer[] = [];
    let size = 0;
    let asked = false;
    const gone = new AbortController();
    // A connection that has not sent its request in time.
    const cancelDeadline = clock.after(CONTROL_DEADLINE_MS, () => socket.destroy());
    socket.once("close", () => {
      cancelDeadline();
      gone.abort();
    });
    const take = (line: string): void => {
      const request = openRequest(keys, challenge, line);
      // Not sealed for this connection with the key: cut, with nothing done and nothing said.
      if (request === undefined) return void socket.destroy();
      asked = true;
      waiting.delete(socket);
      cancelDeadline();
      // Past the limit the owner's connection holds no place: it is answered that the engine is
      // busy, and nothing is done.
      const busy = placed.size >= MAX_CONTROL_CONNECTIONS;
      if (!busy) placed.add(socket);
      const given: Promise<ControlAnswer> = busy
        ? Promise.resolve({ ok: false, reason: "busy" })
        : answerControl(engine, request.toString("utf8"), gone.signal, clock);
      void given
        .catch((): ControlAnswer => ({ ok: false, reason: "failed" }))
        .then((made) => {
          if (gone.signal.aborted) return release();
          const sealed = sealAnswer(keys, challenge, line, JSON.stringify(made));
          finishWith(socket, `${sealed}\n`, clock, release);
        });
    };
    socket.on("data", (chunk: Buffer) => {
      if (asked) return;
      const end = chunk.indexOf(0x0a);
      const part = end === -1 ? chunk : chunk.subarray(0, end);
      chunks.push(part);
      size += part.length;
      if (size > MAX_SEALED_REQUEST_BYTES) return void socket.destroy();
      if (end !== -1) take(Buffer.concat(chunks).toString("utf8"));
    });
    // A client that stops sending before its line has ended has asked nothing.
    socket.once("end", () => {
      if (!asked) socket.destroy();
    });
    socket.write(`${helloLine(challenge)}\n`);
  };

  const server: Server = createServer({ allowHalfOpen: true }, serve);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const text = controlFileText({ port: (server.address() as AddressInfo).port, key });
  /** The file this start made, which a move keeps; undefined until it is written. */
  let made: MadeFile | undefined;
  /** Whether this start put its file at `path`: only then is the file there its own. */
  let published = false;
  let closing: Promise<void> | undefined;
  const shutDown = async (): Promise<void> => {
    // First, so no client is sent to an engine that is going. A file that took the place before
    // this start's could, or after, is another program's, even holding the same bytes, and stays.
    if (published) removeOurs(path, text, made);
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const socket of open) socket.destroy();
    await stopped;
  };
  const close = () => (closing ??= shutDown());
  try {
    // Made new in the home, the file takes the home's access list.
    made = writeNew(fresh, text);
    // Never over a file put there since the look above: only one this start checked was removed.
    try {
      await publish(fresh, path);
      published = true;
    } catch (error) {
      if (foundAt(path) !== undefined) throw notOurs(path);
      throw error;
    }
  } catch (error) {
    // Nothing is left listening, or written, by a start that failed.
    removeOurs(fresh, text, made);
    await close();
    throw error;
  }
  return { close };
}

/** The port and key in `<home>/control.json`; with no file there, `NoEngineError`. */
function readControlFile(home: string): ControlEntry {
  const path = join(home, CONTROL_FILE);
  let text: string;
  try {
    const found = lstatSync(path);
    if (!found.isFile() || found.nlink !== 1 || found.size > MAX_CONTROL_FILE_BYTES)
      throw notOurs(path);
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") throw new NoEngineError(`${path} is not there.`);
    throw error;
  }
  const entry = parseControlFile(text);
  if (entry === undefined) throw notOurs(path);
  return entry;
}

/** An answer as the engine makes one; anything else is undefined. */
const answerOf = (plain: Buffer): ControlAnswer | undefined => {
  try {
    const answer = JSON.parse(plain.toString("utf8")) as unknown;
    const { ok, reason } = (answer ?? {}) as Record<string, unknown>;
    const made = ok === true || (ok === false && typeof reason === "string");
    return made && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as ControlAnswer)
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Sends `request` to the engine serving `home` on Windows and resolves with its answer. With no
 * control file there, nothing listening at its port, or a program there that does not prove it
 * holds the key, it rejects with `NoEngineError`, and nothing that program sent is shown. Only an
 * answer that opens proves the key, so a program that says nothing until the request's wait is
 * over has proved nothing either.
 */
export function askWindowsControl(home: string, request: ControlRequest): Promise<ControlAnswer> {
  let entry: ControlEntry;
  try {
    entry = readControlFile(home);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  const text = JSON.stringify(request);
  if (Buffer.byteLength(text) > MAX_CONTROL_REQUEST_BYTES) {
    return Promise.reject(new Error("The request is too large."));
  }
  const keys = controlKeys(entry.key);
  const { port } = entry;
  const notEngine = () => new NoEngineError(`What answers on port ${port} is not the engine.`);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    let settled = false;
    const settle = (outcome: ControlAnswer | Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(wait);
      clearTimeout(hello);
      socket.destroy();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const wait = setTimeout(() => settle(notEngine()), CONTROL_WAIT_MS[request.request]);
    // The engine sends its challenge as the connection comes.
    const hello = setTimeout(() => settle(notEngine()), CONTROL_DEADLINE_MS);
    let challenge: Buffer | undefined;
    let requestLine = "";
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const limit = challenge === undefined ? MAX_HELLO_BYTES : MAX_SEALED_ANSWER_BYTES;
      const end = pending.indexOf(0x0a);
      if (end === -1 ? pending.length > limit : end > limit) return settle(notEngine());
      if (end === -1) return;
      const line = pending.subarray(0, end).toString("utf8");
      pending = pending.subarray(end + 1);
      if (challenge !== undefined) {
        const plain = openAnswer(keys, challenge, requestLine, line);
        return settle((plain && answerOf(plain)) ?? notEngine());
      }
      challenge = challengeOf(line);
      // The engine says nothing more until it has the request.
      if (challenge === undefined || pending.length > 0) return settle(notEngine());
      clearTimeout(hello);
      requestLine = sealRequest(keys, challenge, text);
      socket.write(`${requestLine}\n`);
    });
    socket.on("error", (error: NodeJS.ErrnoException) =>
      settle(error.code === "ECONNREFUSED" ? new NoEngineError(error.message) : notEngine()),
    );
    socket.on("close", () => settle(notEngine()));
  });
}
