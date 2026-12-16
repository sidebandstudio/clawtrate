// An agent's installer, fetched and run the way the desktop app's Set up runs Claude Code's
// (`apps/desktop/src/setup/claude-code-install.ts`), moved to where the agents run and given an
// entry for each agent. This file holds the parts that touch the system: the fetch, the attempt's
// own folder and script, the start record, the lock, and the start's check that lets only the
// built command through. When each happens is `setup.ts`.
//
// - The fetch is exactly the agent's `url`. Redirects are followed by hand, only to the agent's
//   own hosts, over HTTPS on the default port, with no credentials; one deadline runs across every
//   redirect and every byte, and the body is capped at `INSTALLER_MAX_BYTES`. Only a complete 200
//   is written, to a file created by this attempt alone in a new 0700 folder.
// - The start is `/usr/bin/lockf -k -s -t 0 <lock file> /bin/bash <this attempt's script>`, with
//   only `HOME`, `LANG`, a fixed `PATH` (the system's folders, then the person's `~/.local/bin`)
//   and the agent's own variables: `lockf` takes the lock itself, without waiting, and holds it
//   while bash runs the script; when it can't take the lock it starts nothing and exits 75. The
//   lock file is one fixed path under the person's home for each agent, Claude Code's the very one
//   the desktop app takes, so the app and an engine, or two engines, never install the same agent
//   at once.
import { randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
  type Stats,
} from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import type { BotAgent } from "../wire/frames.ts";

/** Where an agent's installer is fetched from, the only hosts a redirect may lead to, and the
 *  variables its script needs besides the fixed ones. */
export interface InstallerSpec {
  readonly url: string;
  readonly hosts: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** The lock file's and the start records' names, in the folder every copy of the app shares. */
  readonly lock: string;
  readonly starts: string;
}

/** The installers the engine runs: only a kind whose line is the engine's (`installedBy`) has one. */
export const INSTALLERS: Readonly<Partial<Record<BotAgent, InstallerSpec>>> = {
  claude: {
    url: "https://claude.ai/install.sh",
    hosts: ["claude.ai", "downloads.claude.ai"],
    env: {},
    // The desktop app's own names: it and the engine share one lock.
    lock: "claude-code-install.lock",
    starts: "claude-code-install-starts",
  },
  codex: {
    url: "https://chatgpt.com/codex/install.sh",
    // The address's own host, and the one it redirects to, which serves the script.
    hosts: ["chatgpt.com", "releases.openai.com"],
    // Skips the script's question at its end.
    env: { CODEX_NON_INTERACTIVE: "1" },
    lock: "codex-install.lock",
    starts: "codex-install-starts",
  },
};

/**
 * The most an installer may be: 256 KiB, room past the largest seen (Codex's, about 45,000 bytes)
 * so that its growth never fails every install. How long the whole fetch may take, redirects
 * included.
 */
export const INSTALLER_MAX_BYTES = 256 * 1024;
export const INSTALLER_FETCH_MS = 60_000;
const MAX_REDIRECTS = 5;

/** The lock, the shell, and the start's fixed arguments. */
export const LOCKF = "/usr/bin/lockf";
export const BASH = "/bin/bash";
const LOCKF_FLAGS: readonly string[] = ["-k", "-s", "-t", "0"];
/** The system's folders, first on an installer's `PATH`. */
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * The `PATH` an installer runs with, and nothing else of the engine's: the system's folders, then
 * the person's own `~/.local/bin`, last. An installer that finds the folder it installs into
 * already on `PATH` leaves the person's shell profiles alone; without it, Codex's adds a block to
 * one, and can make a `~/.bash_profile` that stops a login shell reading `~/.profile`. What this
 * gives up: a tool the installer runs that is found only in that folder is the one used. Whoever
 * can write that folder can already replace the agent's program itself, which is put there.
 */
export const installPath = (home: string): string =>
  `${SYSTEM_PATH}:${join(home, ".local", "bin")}`;

/** Why `home` can't be put on an installer's `PATH`, as a line; undefined when it can. */
export const installHomeRefused = (home: string): string | undefined =>
  isAbsolute(home) && !home.includes(":")
    ? undefined
    : `The home folder ${JSON.stringify(home)} can't be put on an installer's PATH: it must be absolute and hold no ":".`;
/** `lockf`'s answer when another holds the lock: the script was never run. */
export const LOCK_BUSY = 75;
/** `lockf`'s answer when its command did not exit normally (a signal, say). */
export const NOT_NORMAL = 70;
/** `lockf`'s answer when a system call failed: before the start (`fork`) or after it (`waitpid`). */
export const LOCK_SYSTEM = 71;
/** `lockf`'s answer when it couldn't create the lock file: it started nothing. */
export const LOCK_CANT_CREATE = 73;

/**
 * An agent's lock file, under the person's home: not in an engine's or an app's own folder, which
 * differ, so every copy that would write the same install destination takes the same lock.
 */
export const installLockFile = (home: string, spec: InstallerSpec): string =>
  join(home, "Library", "Application Support", "Clawtrate", spec.lock);

/** An attempt's folder in the engine's own `root`, and its script. */
const ATTEMPT = /^attempt-[A-Za-z0-9]{6}$/;
const SCRIPT = "install.sh";

/** The installer as the network answered, before it is trusted with anything. */
export interface InstallerResponse {
  status: number;
  location: string | null;
  body: AsyncIterable<Uint8Array>;
  /** Lets go of the answer's connection. */
  close(): void;
}
export type InstallerGet = (url: URL, signal: AbortSignal) => Promise<InstallerResponse>;

/** Why the installer wasn't fetched. */
export class InstallerFetchError extends Error {
  override readonly name = "InstallerFetchError";
}

/** Only HTTPS, on the default port, to one of the installer's hosts, with no credentials. */
function allowed(url: URL, spec: InstallerSpec): void {
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !spec.hosts.includes(url.hostname)
  )
    throw new InstallerFetchError(`refusing to fetch the installer from ${url.origin}`);
}

/**
 * The agent's installer, fetched with `get` (by default Node's own HTTPS, with nothing of the
 * engine's: no cookie, no credential): its bytes, only from a complete 200 within one deadline.
 * `after` times the deadline: it calls its function after the milliseconds, and what it returns
 * cancels that.
 */
export async function fetchInstaller(
  spec: InstallerSpec,
  after: (ms: number, fn: () => void) => () => void,
  get: InstallerGet = httpsGet,
  deadlineMs = INSTALLER_FETCH_MS,
  /** Ends the fetch at once: the engine is closing. */
  stopped?: AbortSignal,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const stop = (): void => controller.abort(new InstallerFetchError("the fetch was stopped"));
  if (stopped?.aborted === true) throw new InstallerFetchError("the fetch was stopped");
  stopped?.addEventListener("abort", stop, { once: true });
  const cancel = after(deadlineMs, () =>
    controller.abort(new InstallerFetchError("the installer took too long to download")),
  );
  // A deadline that passes ends the fetch even while `get` itself waits.
  const late = new Promise<never>((_, reject) =>
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
      once: true,
    }),
  );
  late.catch(() => {});
  try {
    let url = new URL(spec.url);
    for (let hop = 0; ; hop++) {
      allowed(url, spec);
      const answer = await Promise.race([get(url, controller.signal), late]);
      if ([301, 302, 303, 307, 308].includes(answer.status)) {
        answer.close();
        if (hop >= MAX_REDIRECTS || !answer.location)
          throw new InstallerFetchError("the installer's address led nowhere");
        url = new URL(answer.location, url);
        continue;
      }
      if (answer.status !== 200) {
        answer.close();
        throw new InstallerFetchError(`the installer's address answered ${answer.status}`);
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      const iterator = answer.body[Symbol.asyncIterator]();
      for (;;) {
        const next = await Promise.race([iterator.next(), late]);
        if (next.done === true) break;
        const part = next.value;
        size += part.byteLength;
        if (size > INSTALLER_MAX_BYTES) {
          answer.close();
          throw new InstallerFetchError("the installer was larger than expected");
        }
        parts.push(part);
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      const whole = new Uint8Array(size);
      let at = 0;
      for (const part of parts) {
        whole.set(part, at);
        at += part.byteLength;
      }
      return whole;
    }
  } catch (error) {
    if (error instanceof InstallerFetchError) throw error;
    if (controller.signal.aborted && controller.signal.reason instanceof InstallerFetchError)
      throw controller.signal.reason;
    throw new InstallerFetchError("the installer couldn't be downloaded");
  } finally {
    cancel();
    stopped?.removeEventListener("abort", stop);
    controller.abort();
  }
}

/** One GET with Node's own HTTPS: no agent kept, no cookie, nothing of the engine's. */
export const httpsGet: InstallerGet = (url, signal) =>
  new Promise((resolve, reject) => {
    const request = httpsRequest(
      url,
      { method: "GET", agent: false, signal, headers: { "user-agent": "Clawtrate" } },
      (response) => {
        const location = response.headers.location;
        resolve({
          status: response.statusCode ?? 0,
          location: typeof location === "string" ? location : null,
          body: response,
          close: () => response.destroy(),
        });
      },
    );
    request.once("error", reject);
    request.end();
  });

/** How a descriptor is written: `writeSync`'s own shape, so a test can give a short write. */
export type WriteSome = (fd: number, bytes: Uint8Array, offset: number, length: number) => number;

/** Every byte of `bytes` written to `fd`, or a throw: a write that takes none is a failure. */
function writeAll(fd: number, bytes: Uint8Array, write: WriteSome): void {
  for (let at = 0; at < bytes.length;) {
    const wrote = write(fd, bytes, at, bytes.length - at);
    if (!(wrote > 0)) throw new Error("the installer couldn't be written whole");
    at += wrote;
  }
}

/**
 * A new 0700 folder of the engine's own in `root`, holding the installer, created by this attempt
 * and written whole; on any failure the folder goes and nothing is returned.
 */
export async function prepareAttempt(
  root: string,
  script: Uint8Array,
  write: WriteSome = writeSync,
): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(root, "attempt-"));
  const path = join(folder, SCRIPT);
  try {
    // `wx`: created here, never one that was there.
    const fd = openSync(path, "wx", 0o600);
    try {
      writeAll(fd, script, write);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return path;
}

/** An attempt's folder, removed by the run that saw that attempt end. */
export const removeAttempt = (script: string): void =>
  rmSync(dirname(script), { recursive: true, force: true });

/** A reservation of the start record: the name of the one file this attempt published. */
export type Reservation = { readonly name: string };

/** The most a record may hold: a time, as written, with room to spare. */
const RECORD_MAX_BYTES = 64;

/**
 * A record file's text, read only where that is safe: `lstat` must say a regular file (not a
 * link, a pipe or a device) before anything opens it; the open neither follows a link nor waits
 * (`O_NOFOLLOW | O_NONBLOCK`); `fstat` on that descriptor must say the same regular file, no larger
 * than `RECORD_MAX_BYTES`; and at most that is read. Gone, null. Anything else, `malformed`,
 * which fails closed. Nothing here waits.
 */
function readRecordFile(path: string): string | null | "malformed" {
  const gone = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
  let before: Stats;
  try {
    before = lstatSync(path);
  } catch (error) {
    return gone(error) ? null : "malformed";
  }
  if (!before.isFile()) return "malformed";
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    return gone(error) ? null : "malformed";
  }
  try {
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size > RECORD_MAX_BYTES
    )
      return "malformed";
    const bytes = Buffer.alloc(RECORD_MAX_BYTES);
    return bytes.subarray(0, readSync(fd, bytes, 0, RECORD_MAX_BYTES, 0)).toString("utf8");
  } catch {
    return "malformed";
  } finally {
    closeSync(fd);
  }
}

/** A record's own name: unguessable, and never used twice. */
const RECORD = /^[0-9a-f]{32}\.start$/;

/**
 * The start record, one for every copy of the app and every engine: in `folder` (beside the
 * shared lock), the folder `starts`, where each attempt's record is a file under its own
 * unguessable name, holding the start time and nothing else. A record is there when that folder
 * holds one. Only "no such folder" reads as absent; anything else that can't be read is
 * `malformed`, which fails closed.
 *
 * Reserving publishes a record whole or not at all: written fully under a private temporary name,
 * then renamed to its own name, which no other record has. If another record is there then, this
 * one is withdrawn and the reservation fails: at most one attempt holds the record (two at once
 * both withdraw, and neither starts). Removal is only ever by a name: `release` removes this
 * attempt's own, `remove` (a look found the program) the ones it listed. As no name is ever
 * reused, neither can remove a record another copy put there meanwhile.
 */
export const startRecord = (folder: string, starts: string) => {
  const records = join(folder, starts);
  const unlink = (path: string) => rmSync(path, { force: true });
  /** The records there, by name; throws when the folder can't be read (absent: none). */
  const names = (): string[] | null => {
    try {
      return readdirSync(records).filter((name) => RECORD.test(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  return {
    read(): { at: number } | "malformed" | null {
      let found: string[] | null;
      try {
        found = names();
      } catch {
        return "malformed";
      }
      if (!found?.length) return null;
      let latest: number | null = null;
      for (const name of found) {
        const read = readRecordFile(join(records, name));
        // Withdrawn or released between the list and the read: not a record any more.
        if (read === null) continue;
        if (read === "malformed") return "malformed";
        const text = read.trim();
        const at = Date.parse(text);
        if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(text) || !Number.isFinite(at)) return "malformed";
        latest = latest === null ? at : Math.max(latest, at);
      }
      return latest === null ? null : { at: latest };
    },
    /** Published whole for this attempt with `at`, or null when another record is there. */
    reserve(at: number): Reservation | null {
      if (names()?.length) return null;
      mkdirSync(records, { recursive: true, mode: 0o700 });
      const id = randomBytes(16).toString("hex");
      const draft = join(records, `.${id}.draft`);
      const name = `${id}.start`;
      const fd = openSync(draft, "wx", 0o600);
      try {
        try {
          writeAll(fd, new TextEncoder().encode(new Date(at).toISOString()), writeSync);
        } finally {
          closeSync(fd);
        }
        // Its own name: no record is ever replaced by it.
        renameSync(draft, join(records, name));
      } catch (error) {
        // Never published: nothing of it stays.
        rmSync(draft, { force: true });
        throw error;
      }
      // Granted only when the records there are exactly this attempt's own. Anything else grants
      // nothing, and this attempt's own name goes, a removal that fails stopping nothing.
      const withdraw = () => {
        try {
          unlink(join(records, name));
        } catch {
          // Left as it is, which fails closed.
        }
      };
      let after: string[] | null;
      try {
        after = names();
      } catch (error) {
        withdraw();
        throw error;
      }
      if (after?.length !== 1 || after[0] !== name) {
        withdraw();
        return null;
      }
      return { name };
    },
    /** This attempt's own record removed, by its own name. */
    release(mine: Reservation): void {
      if (RECORD.test(mine.name)) unlink(join(records, mine.name));
    },
    /** The records' names there now; none when the folder is absent. Throws when it can't be read. */
    names(): readonly string[] {
      return names() ?? [];
    },
    /** The records of `before` removed, each by its own name; a record published since stays. */
    remove(before: readonly string[]): void {
      for (const name of before) if (RECORD.test(name)) unlink(join(records, name));
    },
  };
};

export type StartRecord = ReturnType<typeof startRecord>;

/** A path that is this person's own, not a link, and not writable by group or others. */
function ownedPrivately(path: string, kind: "directory" | "file"): boolean {
  const at = lstatSync(path);
  const uid = process.getuid?.();
  return (
    !at.isSymbolicLink() &&
    (kind === "directory" ? at.isDirectory() : at.isFile()) &&
    uid !== undefined &&
    at.uid === uid &&
    (at.mode & 0o022) === 0
  );
}

/** Whether a program is there and may be run. */
export const canRun = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether an install may start at all: `/usr/bin/lockf` and `/bin/bash` there and runnable, and
 * the shared lock's folder and file this person's own, not links, and writable by no one else.
 * The folder is made 0700 and the file 0600 when they are absent. Anything else: no usable lock,
 * which never starts an install. It never waits, so it can be asked again right before the start.
 */
export function lockUsable(
  lockFile: string,
  runnable: (path: string) => boolean = canRun,
): boolean {
  if (!runnable(LOCKF) || !runnable(BASH)) return false;
  try {
    const folder = dirname(lockFile);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!ownedPrivately(folder, "directory")) return false;
    try {
      closeSync(openSync(lockFile, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }
    return ownedPrivately(lockFile, "file");
  } catch {
    return false;
  }
}

/** The variables an installer runs with, named in full: these and the agent's own. */
const FIXED_KEYS: readonly string[] = ["HOME", "LANG", "PATH"];
const control = (text: string) =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * The start of an attempt's script under `lockFile`, as it must be: the person's home, the
 * language, the fixed `PATH` and the agent's own variables, and nothing of the engine's.
 */
export const installLaunch = (
  spec: InstallerSpec,
  lockFile: string,
  script: string,
  home: string,
  lang: string,
): ProgramLaunch => ({
  command: LOCKF,
  args: [...LOCKF_FLAGS, lockFile, BASH, script],
  env: { HOME: home, LANG: lang, PATH: installPath(home), ...spec.env },
  cwd: dirname(script),
});

/**
 * The check of an install's start: exactly `lockf -k -s -t 0 <lockFile> /bin/bash <script>`, the
 * script an attempt's own in `root`, run in its folder, with only its variables, `HOME` the
 * person's `home` and `PATH` the one `installPath` makes of it. It throws before anything starts.
 */
export const installCheck =
  (spec: InstallerSpec, lockFile: string, root: string, home: string) =>
  (launch: ProgramLaunch): void => {
    const script = launch.args[6];
    const fine =
      launch.command === LOCKF &&
      launch.args.length === 7 &&
      same(launch.args.slice(0, 4), LOCKF_FLAGS) &&
      launch.args[4] === lockFile &&
      launch.args[5] === BASH &&
      script !== undefined &&
      isAbsolute(script) &&
      !script.split("/").includes("..") &&
      basename(script) === SCRIPT &&
      ATTEMPT.test(basename(dirname(script))) &&
      dirname(dirname(script)) === root &&
      launch.windowsVerbatimArguments === undefined;
    if (!fine) throw new Error("refusing a command the install doesn't start");
    const keys = [...FIXED_KEYS, ...Object.keys(spec.env)];
    for (const [key, value] of Object.entries(launch.env))
      if (!keys.includes(key) || value.length > 4096 || control(value))
        throw new Error("refusing an environment variable the install doesn't pass");
    if (launch.env.HOME !== home || launch.env.PATH !== installPath(home))
      throw new Error("refusing an environment variable the install doesn't pass");
    for (const [key, value] of Object.entries(spec.env))
      if (launch.env[key] !== value)
        throw new Error("refusing an environment variable the install doesn't pass");
    if (launch.cwd !== dirname(script))
      throw new Error("refusing a program outside its attempt's own folder");
  };
