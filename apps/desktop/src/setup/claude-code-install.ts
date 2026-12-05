// Set up installs Claude Code (#1657): Anthropic's published installer, fetched from Anthropic and
// run unchanged, under a kernel file lock that every copy of Clawtrate shares. This file holds the
// parts that touch the system: the fetch, the attempt's own folder and script, the start record,
// the lock, and the start itself with the check that lets only it through. What a press does, and
// when, is `main/claude-code-set-up.ts`.
//
// - The fetch is exactly `INSTALLER_URL`. Redirects are followed by hand, only to `claude.ai` and
//   `downloads.claude.ai`, over HTTPS on the default port, with no credentials; one deadline runs
//   across every redirect and every byte, and the body is capped at `INSTALLER_MAX_BYTES`. Only a
//   complete 200 is written, to a file created by this attempt alone in a new 0700 folder.
// - The start is `/usr/bin/lockf -k -s -t 0 <lock file> /bin/bash <this attempt's script>`, as a
//   plain child of the app with all three streams ignored: `lockf` takes the lock itself, without
//   waiting, and holds it while bash runs the script in its foreground; when it can't take the
//   lock it starts nothing and exits 75. The lock file is one fixed path under the person's home,
//   the same for every build and channel of the app, and kept between runs (`-k`).
// - The app never ends the install: there is nothing here that signals it.

import { spawn as nodeSpawn } from "node:child_process";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { access, mkdir, mkdtemp } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { basename, dirname, isAbsolute, join } from "node:path";

/** Anthropic's installer, and the only hosts a redirect may lead to. */
export const INSTALLER_URL = "https://claude.ai/install.sh";
const INSTALLER_HOSTS: readonly string[] = ["claude.ai", "downloads.claude.ai"];
/** The most the installer may be, and how long the whole fetch may take, redirects included. */
export const INSTALLER_MAX_BYTES = 64 * 1024;
export const INSTALLER_FETCH_MS = 60_000;
const MAX_REDIRECTS = 5;

/** The lock, the shell, and the start's fixed arguments. */
export const LOCKF = "/usr/bin/lockf";
export const BASH = "/bin/bash";
const LOCKF_FLAGS: readonly string[] = ["-k", "-s", "-t", "0"];
/** `lockf`'s answer when another holds the lock: the script was never run. */
export const LOCK_BUSY = 75;
/** `lockf`'s answer when its command did not exit normally (a signal, say). */
export const NOT_NORMAL = 70;

/**
 * The one lock file every copy of Clawtrate shares, under the person's home: not in an app's own
 * data folder, which differs by build and channel, so every copy that would write the same
 * install destination takes the same lock.
 */
export const installLockFile = (home: string): string =>
  join(home, "Library", "Application Support", "Clawtrate", "claude-code-install.lock");

/** An attempt's folder in the app's own `root`, and its script. */
const ATTEMPT = /^attempt-[A-Za-z0-9]{6}$/;
const SCRIPT = "install.sh";

/** The installer as the network answered, before it is trusted with anything. */
export type InstallerResponse = {
  status: number;
  location: string | null;
  body: AsyncIterable<Uint8Array>;
  /** Lets go of the answer's connection. */
  close(): void;
};
export type InstallerGet = (url: URL, signal: AbortSignal) => Promise<InstallerResponse>;

/** Why the installer wasn't fetched: said in plain words on the card. */
export class InstallerFetchError extends Error {
  constructor(why: string) {
    super(why);
    this.name = "InstallerFetchError";
  }
}

/** Only HTTPS, on the default port, to one of the installer's hosts, with no credentials. */
function allowed(url: URL): void {
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !INSTALLER_HOSTS.includes(url.hostname)
  )
    throw new InstallerFetchError(`refusing to fetch the installer from ${url.origin}`);
}

/**
 * Anthropic's installer, fetched with `get` (by default Node's own HTTPS, with nothing of the
 * app's: no cookie, no credential): its bytes, only from a complete 200 within one deadline.
 */
export async function fetchInstaller(
  get: InstallerGet = httpsGet,
  deadlineMs = INSTALLER_FETCH_MS,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new InstallerFetchError("the installer took too long to download")),
    deadlineMs,
  );
  try {
    let url = new URL(INSTALLER_URL);
    for (let hop = 0; ; hop++) {
      allowed(url);
      const answer = await get(url, controller.signal);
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
      for await (const part of answer.body) {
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
    clearTimeout(timer);
  }
}

/** One GET with Node's own HTTPS: no agent kept, no cookie, nothing of the app's. */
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
 * A new 0700 folder of the app's own in `root`, holding the installer, created by this attempt and
 * written whole; on any failure the folder goes and nothing is returned.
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

/** A reservation of the start record: the very file this attempt created. */
export type Reservation = { readonly dev: number; readonly ino: number };

/**
 * The start record, one for every copy of the app: in `folder`, beside the shared lock. It holds
 * the start time and nothing else. Reserved exclusively (`wx`): while one is there, no other
 * attempt of any copy can reserve it. Only "no such file" reads as absent; anything else that
 * can't be read is `malformed`, which fails closed. An attempt removes it only while it is still
 * the file that attempt created (`release`); the check finding Claude Code removes whatever is
 * there (`remove`).
 */
export const startRecord = (folder: string) => {
  const path = join(folder, "claude-code-install-started");
  return {
    read(): { at: number } | "malformed" | null {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "malformed";
      }
      const at = Date.parse(text.trim());
      return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(text.trim()) && Number.isFinite(at)
        ? { at }
        : "malformed";
    },
    /** Created here with `at`, or null when a record is already there. */
    reserve(at: number, write: WriteSome = writeSync): Reservation | null {
      let fd: number;
      try {
        fd = openSync(path, "wx", 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
        throw error;
      }
      try {
        writeAll(fd, new TextEncoder().encode(new Date(at).toISOString()), write);
        const { dev, ino } = fstatSync(fd);
        return { dev, ino };
      } finally {
        closeSync(fd);
      }
    },
    /** Removed only while it is still `mine`: an older attempt never clears a newer one. */
    release(mine: Reservation): void {
      try {
        const { dev, ino } = statSync(path);
        if (dev === mine.dev && ino === mine.ino) rmSync(path);
      } catch {
        // Gone already, or unreadable: left as it is, which fails closed.
      }
    },
    remove(): void {
      rmSync(path, { force: true });
    },
  };
};

/** The start record beside the shared lock: the same for every copy of the app. */
export const sharedStartRecord = (lockFile: string) => startRecord(dirname(lockFile));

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

/**
 * Whether Set up may start at all: `/usr/bin/lockf` and `/bin/bash` there and runnable, and the
 * shared lock's folder and file this person's own, not links, and writable by no one else. The
 * folder is made 0700 and the file 0600 when they are absent. Anything else: no usable lock,
 * which keeps today's words and never starts an install.
 */
export async function lockUsable(lockFile: string): Promise<boolean> {
  try {
    await access(LOCKF, constants.X_OK);
    await access(BASH, constants.X_OK);
    const folder = dirname(lockFile);
    await mkdir(folder, { recursive: true, mode: 0o700 });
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

/** What Set up starts: `lockf` with the lock file and this attempt's script, in its folder. */
export type ClaudeCodeInstallRequest = {
  program: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
};

/** The variables the installer runs with, named in full. */
const ENV_KEYS = new Set(["HOME", "LANG", "PATH"]);
const control = (text: string) =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** The start of an attempt's script in the app's `root`, under `lockFile`, as it must be. */
export const installRequest = (
  lockFile: string,
  script: string,
  home: string,
  lang: string,
): ClaudeCodeInstallRequest => ({
  program: LOCKF,
  args: [...LOCKF_FLAGS, lockFile, BASH, script],
  env: { HOME: home, LANG: lang, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  cwd: dirname(script),
});

/**
 * The check of Set up's start: exactly `lockf -k -s -t 0 <lockFile> /bin/bash <script>`, the script
 * an attempt's own in `root`, run in its folder, with only its variables. It throws before
 * anything starts.
 */
export const claudeCodeInstallCheck =
  (lockFile: string, root: string) =>
  (request: ClaudeCodeInstallRequest): void => {
    const script = request.args[6];
    const fine =
      request.program === LOCKF &&
      request.args.length === 7 &&
      same(request.args.slice(0, 4), LOCKF_FLAGS) &&
      request.args[4] === lockFile &&
      request.args[5] === BASH &&
      script !== undefined &&
      isAbsolute(script) &&
      !script.split("/").includes("..") &&
      basename(script) === SCRIPT &&
      ATTEMPT.test(basename(dirname(script))) &&
      dirname(dirname(script)) === root;
    if (!fine) throw new Error("refusing a command Set up doesn't start");
    for (const [key, value] of Object.entries(request.env))
      if (!ENV_KEYS.has(key) || value.length > 4096 || control(value))
        throw new Error("refusing an environment variable Set up doesn't pass");
    if (request.cwd !== dirname(script))
      throw new Error("refusing a program outside its attempt's own folder");
  };

/**
 * How an install's start ended, as its own handle said: an exit code, or a signal; or, when it
 * never started, the system's code for why (`ENOENT`, `EACCES`, …).
 */
export type InstallEnd = {
  code: number | null;
  signal: string | null;
  started: boolean;
  error?: string;
};

/** An install started: its end, and nothing to end it with. */
export type ClaudeCodeInstallChild = { readonly exited: Promise<InstallEnd>; running(): boolean };

/** One attempt this installer prepared: started at most once, removed by the run that saw it end. */
export type PreparedAttempt = { readonly script: string };

/**
 * Set up's installer: it prepares an attempt (the installer, written whole, in a new folder of the
 * app's own) and starts only an attempt it prepared itself, once. The command and the environment
 * are its own: `lockf` with the shared lock, `/bin/bash` and that attempt's script, in that
 * attempt's folder, with the person's home, the language and the fixed `PATH`. Nothing a caller
 * passes can change the program, an argument, the script or a variable. It starts the program as
 * a plain child of the app: no shell, in the app's own process group, all three streams ignored,
 * never signalled: the install is the one thing allowed to outlive its card, its page and the app.
 */
export function claudeCodeInstaller(options: {
  lockFile: string;
  root: string;
  home: string;
  lang: string;
  spawn?: typeof nodeSpawn;
  write?: WriteSome;
}) {
  const { lockFile, root, home, lang } = options;
  const spawn = options.spawn ?? nodeSpawn;
  const check = claudeCodeInstallCheck(lockFile, root);
  /** The attempts this installer prepared and hasn't started. */
  const prepared = new WeakSet<PreparedAttempt>();
  return {
    async prepare(bytes: Uint8Array): Promise<PreparedAttempt> {
      const attempt: PreparedAttempt = Object.freeze({
        script: await prepareAttempt(root, bytes, options.write),
      });
      prepared.add(attempt);
      return attempt;
    },
    start(attempt: PreparedAttempt): ClaudeCodeInstallChild {
      if (!prepared.has(attempt))
        throw new Error("refusing an attempt this installer didn't prepare");
      prepared.delete(attempt);
      const request = installRequest(lockFile, attempt.script, home, lang);
      check(request);
      const child = spawn(request.program, [...request.args], {
        cwd: request.cwd,
        env: { ...request.env },
        stdio: ["ignore", "ignore", "ignore"],
        detached: false,
        shell: false,
      });
      let done = false;
      const exited = new Promise<InstallEnd>((resolve) => {
        child.once("exit", (code, signal) => {
          done = true;
          resolve({ code, signal, started: true });
        });
        // Only one that never started ends by an error: why, as the system said.
        child.on("error", (error: NodeJS.ErrnoException) => {
          if (child.pid === undefined) {
            done = true;
            resolve({ code: null, signal: null, started: false, error: error.code ?? "" });
          }
        });
      });
      return { exited, running: () => !done };
    },
    remove(attempt: PreparedAttempt): void {
      prepared.delete(attempt);
      removeAttempt(attempt.script);
    },
  };
}

export type ClaudeCodeInstaller = ReturnType<typeof claudeCodeInstaller>;
