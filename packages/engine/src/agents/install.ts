// An agent's installer, fetched and run the way the desktop app's Set up runs Claude Code's
// (`apps/desktop/src/setup/claude-code-install.ts`), moved to where the agents run and given an
// entry for each agent. This file holds the parts that touch the system: the fetch, the attempt's
// own folder and script, the start record, the lock, and the start's check that lets only the
// built command through. When each happens is `setup.ts`.
//
// - The fetch is exactly the agent's `url`. Redirects are followed by hand, only to the agent's
//   own addresses, over HTTPS on the default port, with no credentials; one deadline runs across
//   every redirect and every byte, and the body is capped at `INSTALLER_MAX_BYTES`. Only a complete
//   200 is written, to a file created by this attempt alone in a new 0700 folder.
// - The start is the system's own lock tool (`INSTALL_LOCKS`), which runs `/bin/bash <this
//   attempt's script>`: `/usr/bin/lockf -k -s -t 0 <lock file>` on macOS, `/usr/bin/flock -n -E 75
//   <lock file>` on Linux. It gets only `HOME`, `LANG`, a fixed `PATH` (the system's folders, then
//   the person's `~/.local/bin`) and the agent's own variables. The tool takes the lock itself,
//   without waiting, and holds it while bash runs the script; when another holds it, it starts
//   nothing and exits 75. On Linux `systemd-run --user --scope` comes before it where the person's
//   service manager answers: it becomes the lock tool, in a scope of its own beside the engine's
//   service, so an engine that is stopped or started again leaves the installer running. The lock
//   file is one fixed path under the person's home for each agent, on macOS Claude Code's the very
//   one the desktop app takes, so the app and an engine, or two engines, never install the same
//   agent at once.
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
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
} from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import type { BotAgent, InstallStep } from "../wire/frames.ts";
import { COPILOT_VERSION, KIRO_VERSION, OPENCODE_VERSION } from "./installers.ts";

/** Where an agent's installer is fetched from, and the variables and arguments its script needs
 *  besides the fixed ones. */
export interface InstallerSpec {
  readonly url: string;
  /**
   * The only addresses it is taken from, `url`'s own and each a redirect may lead to: a host, or a
   * host and the path everything taken from it begins with, a `/` at its end.
   */
  readonly hosts: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
  /** The lock file's and the start records' names, in the folder every copy of the app shares. */
  readonly lock: string;
  readonly starts: string;
  /** How a line it prints as it begins a step starts; none for one that names no step. */
  readonly says?: readonly (readonly [line: string, step: InstallStep])[];
}

/** The installers the engine runs: a kind with none here is offered no install. */
export const INSTALLERS: Readonly<Partial<Record<BotAgent, InstallerSpec>>> = {
  claude: {
    url: "https://claude.ai/install.sh",
    hosts: ["claude.ai", "downloads.claude.ai"],
    env: {},
    // The desktop app's own names: it and the engine share one lock.
    lock: "claude-code-install.lock",
    starts: "claude-code-install-starts",
    // It says nothing while it downloads.
    says: [["Setting up Claude Code...", "place"]],
  },
  codex: {
    url: "https://chatgpt.com/codex/install.sh",
    // The address's own host, and the one it redirects to, which serves the script.
    hosts: ["chatgpt.com", "releases.openai.com"],
    // Skips the script's question at its end.
    env: { CODEX_NON_INTERACTIVE: "1" },
    lock: "codex-install.lock",
    starts: "codex-install-starts",
    says: [
      ["==> Downloading Codex CLI", "download"],
      ["==> Installing standalone package", "place"],
    ],
  },
  opencode: {
    url: "https://opencode.ai/install",
    // The address's own host, and the branches of OpenCode's own repository, one of which serves
    // the script.
    hosts: ["opencode.ai", "raw.githubusercontent.com/anomalyco/opencode/refs/heads/"],
    env: {},
    // Its folder is on the agents' PATH (`installerFolders`), never added to a shell profile.
    args: ["--version", OPENCODE_VERSION, "--no-modify-path"],
    lock: "opencode-install.lock",
    starts: "opencode-install-starts",
  },
  kiro: {
    url: "https://cli.kiro.dev/install",
    hosts: ["cli.kiro.dev"],
    env: {},
    args: ["--version", KIRO_VERSION, "--no-modify-path"],
    lock: "kiro-install.lock",
    starts: "kiro-install-starts",
    says: [
      ["Downloading package...", "download"],
      ["✓ Downloaded and extracted", "place"],
    ],
  },
  copilot: {
    url: "https://gh.io/copilot-install",
    // The short address's own host, and the branches of GitHub's own repository for Copilot, one
    // of which serves the script.
    hosts: ["gh.io", "raw.githubusercontent.com/github/copilot-cli/refs/heads/"],
    env: { VERSION: COPILOT_VERSION },
    lock: "copilot-install.lock",
    starts: "copilot-install-starts",
    says: [
      ["Downloading from: ", "download"],
      ["✓ Checksum validated", "place"],
    ],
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

/** The shell an installer runs in. */
export const BASH = "/bin/bash";

/** A lock tool's answer when another holds the lock: the script was never run. */
export const LOCK_BUSY = 75;

/** The tool that holds an install's lock on one system, and what its ends say. */
export interface InstallLock {
  readonly tool: string;
  /** Its fixed arguments, before the lock file. */
  readonly flags: readonly string[];
  /** The folder of the lock files and the start records, under the person's home. */
  readonly folder: readonly string[];
  /** Ends after which an installer may still run, or one of another's does: its record stays. */
  readonly unsure: readonly number[];
  /** Ends that say the tool started nothing. */
  readonly neverStarted: readonly number[];
  /** Whether the lock stays held for as long as the installer runs: a free one says that none does. */
  readonly tellsRunning: boolean;
  /** What, before the lock tool, starts it apart from the engine's own service. */
  readonly scope?: { readonly tool: string; readonly flags: readonly string[] };
}

/**
 * The systems the engine installs on, each with its own lock tool.
 *
 * - macOS: `lockf`. Its own ends: 70, its command did not exit normally (a signal, say); 71, a
 *   system call failed, before the start (`fork`) or after it (`waitpid`); 73, it couldn't create
 *   the lock file.
 * - Linux: util-linux's `flock`, with `-E` for `lockf`'s answer when the lock is held. The
 *   installer itself keeps the lock open, so it is held until that has ended, even when `flock`
 *   was ended first, and any other end needs no record. Its own ends: 65, the
 *   folder's file system has no locks; 66 and 73, it couldn't open the lock file; 69, it couldn't
 *   start bash; 71, a system call failed before the start. A script ended by a signal is 128 and
 *   the signal's number. The folder is where a program keeps its state for one person, always
 *   under the home: `XDG_STATE_HOME` can differ between two engines, which would then take two
 *   locks. In a scope, `systemd-run` is replaced by `flock`, so each end is still `flock`'s; one
 *   that can't make the scope ends with 1, which is why the same start tries the lock first.
 */
export const INSTALL_LOCKS: Readonly<Partial<Record<NodeJS.Platform, InstallLock>>> = {
  darwin: {
    tool: "/usr/bin/lockf",
    flags: ["-k", "-s", "-t", "0"],
    folder: ["Library", "Application Support", "Clawtrate"],
    unsure: [70, 71, LOCK_BUSY],
    neverStarted: [73],
    tellsRunning: false,
  },
  linux: {
    tool: "/usr/bin/flock",
    flags: ["-n", "-E", String(LOCK_BUSY)],
    folder: [".local", "state", "clawtrate"],
    unsure: [LOCK_BUSY],
    neverStarted: [65, 66, 69, 71, 73],
    tellsRunning: true,
    scope: {
      tool: "/usr/bin/systemd-run",
      flags: ["--user", "--scope", "--collect", "--quiet", "--"],
    },
  },
};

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

/**
 * An agent's lock file, under the person's home: not in an engine's or an app's own folder, which
 * differ, so every copy that would write the same install destination takes the same lock.
 */
export const installLockFile = (lock: InstallLock, home: string, spec: InstallerSpec): string =>
  join(home, ...lock.folder, spec.lock);

/** An attempt's folder in the engine's own `root`, with its agent in its name, and its script. */
export const ATTEMPT = /^attempt-([a-z]+)-[A-Za-z0-9]{6}$/;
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

/** Where an installer is fetched from, and the only hosts a redirect may lead to. */
type InstallerSource = Pick<InstallerSpec, "url" | "hosts">;

/**
 * Whether the parsed `url` is at `host`, an entry of `hosts`. One with a path takes only paths
 * that begin with it, letter for letter, and hold no `%` or `\`.
 */
const isAt = (url: URL, host: string): boolean =>
  host.includes("/")
    ? `${url.hostname}${url.pathname}`.startsWith(host) && !/[%\\]/u.test(url.pathname)
    : url.hostname === host;

/** Only HTTPS, on the default port, to one of the installer's addresses, with no credentials. */
function allowed(url: URL, spec: InstallerSource): void {
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !spec.hosts.some((host) => isAt(url, host))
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
  spec: InstallerSource,
  after: (ms: number, fn: () => void) => () => void,
  get: InstallerGet = httpsGet,
  deadlineMs = INSTALLER_FETCH_MS,
  /** Ends the fetch at once: the engine is closing. */
  stopped?: AbortSignal,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const stop = (): void => controller.abort(new InstallerFetchError("the fetch was stopped"));
  if (stopped?.aborted === true) stop();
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
 * A new 0700 folder of the engine's own in `root`, named for `agent`, holding the installer,
 * created by this attempt and written whole; on any failure the folder goes and nothing is
 * returned. `name` is the script's file name. On Windows, where a mode says nothing, `close` closes
 * the empty folder to others before the file is made, and `zone` is the mark a browser gives a
 * download, written to the file's `Zone.Identifier` before a byte of the script.
 */
export async function prepareAttempt(
  root: string,
  agent: BotAgent,
  script: Uint8Array,
  write: WriteSome = writeSync,
  {
    name = SCRIPT,
    zone,
    close,
  }: { name?: string; zone?: string; close?: (folder: string) => Promise<void> } = {},
): Promise<string> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const folder = await mkdtemp(join(root, `attempt-${agent}-`));
  const path = join(folder, name);
  try {
    await close?.(folder);
    // `wx`: created here, never one that was there.
    const fd = openSync(path, "wx", 0o600);
    try {
      // Marked while still empty, so it is never a script without its mark.
      if (zone !== undefined) writeFileSync(`${path}:Zone.Identifier`, zone, { flag: "wx" });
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

/**
 * A new file for what `script` prints, open and with its name already gone: nothing is left of it
 * once the installer and the engine have let go of it. Never a pipe, which would end an installer
 * that prints after its engine has stopped. Undefined when it can't be made: the install goes on
 * and names no step.
 */
export function outputOf(script: string): number | undefined {
  const path = join(dirname(script), "output");
  try {
    const fd = openSync(path, "ax+", 0o600);
    unlinkSync(path);
    return fd;
  } catch {
    return undefined;
  }
}

/** How much of what an installer prints is looked at for its steps. */
export const INSTALL_OUTPUT_MAX_BYTES = 64 * 1024;

/** A size as an installer words it, on the line that says it downloads. */
const SIZE = /(?<![\w.])\d{1,5}(?:\.\d{1,2})? ?[KMG]i?B\b/;

/**
 * The last step the installer has named in what it printed to `fd`, and the size it gave with it.
 * Only that leaves here: nothing else it printed is kept or handed on.
 */
export function stepSaid(
  fd: number,
  { says = [] }: InstallerSpec,
): { step: InstallStep; size?: string } | undefined {
  const bytes = Buffer.alloc(INSTALL_OUTPUT_MAX_BYTES);
  const text = bytes.toString("utf8", 0, readSync(fd, bytes, 0, bytes.length, 0));
  // The piece after the last line break is a line still being printed.
  for (const line of text.split("\n").slice(0, -1).reverse()) {
    const step = says.find(([start]) => line.startsWith(start))?.[1];
    if (step === undefined) continue;
    const size = step === "download" ? SIZE.exec(line)?.[0] : undefined;
    return { step, ...(size !== undefined && { size }) };
  }
  return undefined;
}

/** An attempt's folder, removed by the run that saw that attempt end. */
export const removeAttempt = (script: string): void =>
  rmSync(dirname(script), { recursive: true, force: true });

/** The folders in `root` named as an attempt's of `agent`; a link by such a name is none. */
export const attemptsOf = (root: string, agent: BotAgent): string[] =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && ATTEMPT.exec(entry.name)?.[1] === agent)
    .map((entry) => join(root, entry.name));

/**
 * An attempt's folder whose installer has ended, removed only as `prepareAttempt` makes it: with
 * nothing in it but plain files of `names`, its script first. With anything else in it, it stays.
 */
export function removeEnded(folder: string, names: readonly string[] = [SCRIPT]): void {
  const inside = readdirSync(folder, { withFileTypes: true });
  if (inside.some((entry) => !names.includes(entry.name) || !entry.isFile())) return;
  for (const { name } of inside) unlinkSync(join(folder, name));
  rmdirSync(folder);
}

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

/** Where `systemd-run` reaches this person's service manager: by their own number, and nowhere else. */
const runtimeFolder = (): string => `/run/user/${process.getuid?.()}`;

/** Whether that folder is there and this person's own; tests give one of theirs. */
export const ownRuntime = (folder = runtimeFolder()): boolean => {
  try {
    return ownedPrivately(folder, "directory");
  } catch {
    return false;
  }
};

/** Whether a program is there and may be run. */
export const canRun = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Whether the lock tool and bash are there and may be run. */
export const lockRunnable = (
  lock: InstallLock,
  runnable: (path: string) => boolean = canRun,
): boolean => runnable(lock.tool) && runnable(BASH);

/**
 * Whether an install may start at all: the lock tool and `/bin/bash` there and runnable, and the
 * shared lock's folder and file this person's own, not links, and writable by no one else.
 * The folder is made 0700 and the file 0600 when they are absent. Anything else: no usable lock,
 * which never starts an install. It never waits, so it can be asked again right before the start.
 */
export function lockUsable(
  lock: InstallLock,
  lockFile: string,
  runnable: (path: string) => boolean = canRun,
): boolean {
  if (!lockRunnable(lock, runnable)) return false;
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

/** `launch` in a scope of its own when `scoped`, with the one variable `systemd-run` needs. */
export const inScope = (
  { scope }: InstallLock,
  scoped: boolean,
  { command, args, env, ...rest }: ProgramLaunch,
): ProgramLaunch =>
  !scoped || scope === undefined
    ? { command, args, env, ...rest }
    : {
        command: scope.tool,
        args: [...scope.flags, command, ...args],
        env: { ...env, XDG_RUNTIME_DIR: runtimeFolder() },
        ...rest,
      };

/**
 * The start of an attempt's script under `lockFile`, as it must be: the person's home, the
 * language, the fixed `PATH` and the agent's own variables, and nothing of the engine's. `scoped`,
 * it runs in a scope of its own.
 */
export const installLaunch = (
  lock: InstallLock,
  spec: InstallerSpec,
  lockFile: string,
  script: string,
  home: string,
  lang: string,
  scoped = false,
): ProgramLaunch =>
  inScope(lock, scoped, {
    command: lock.tool,
    args: [...lock.flags, lockFile, BASH, script, ...(spec.args ?? [])],
    env: { HOME: home, LANG: lang, PATH: installPath(home), ...spec.env },
    cwd: dirname(script),
  });

/**
 * A try of the lock alone: it takes a free one for as long as bash needs to end with 0, and runs
 * nothing of an installer's. A held one ends it with `LOCK_BUSY`. `scoped`, it is made as such an
 * install starts, so any other end says that none can start that way here.
 */
export const lockTry = (
  lock: InstallLock,
  lockFile: string,
  home: string,
  lang: string,
  scoped = false,
): ProgramLaunch =>
  inScope(lock, scoped, {
    command: lock.tool,
    args: [...lock.flags, lockFile, BASH, "-c", "exit 0"],
    env: { HOME: home, LANG: lang, PATH: SYSTEM_PATH },
    cwd: dirname(lockFile),
  });

/** Linux's lock tried and waited for: it ends with 0 once it is free, `LOCK_BUSY` after `seconds`. */
export const lockWait = (
  lock: InstallLock,
  lockFile: string,
  home: string,
  lang: string,
  seconds: number,
): ProgramLaunch => ({
  ...lockTry(lock, lockFile, home, lang),
  args: ["-w", String(seconds), "-E", String(LOCK_BUSY), lockFile, BASH, "-c", "exit 0"],
});

/**
 * The check of an install's start: exactly `<lock tool> <its flags> <lockFile> /bin/bash <script>`
 * and the installer's own arguments, the script an attempt's own in `root`, run in its folder,
 * with only its variables, `HOME` the person's `home` and `PATH` the one `installPath` makes of it.
 * `scoped`, exactly the scope's own command before all that, and `XDG_RUNTIME_DIR` this person's.
 * It throws before anything starts.
 */
export const installCheck =
  (
    lock: InstallLock,
    spec: InstallerSpec,
    lockFile: string,
    root: string,
    home: string,
    scoped = false,
  ) =>
  (launch: ProgramLaunch): void => {
    const scope = scoped ? lock.scope : undefined;
    const [command, ...fixed] = [
      ...(scope === undefined ? [] : [scope.tool, ...scope.flags]),
      ...[lock.tool, ...lock.flags, lockFile, BASH],
    ];
    const script = launch.args[fixed.length];
    const fine =
      launch.command === command &&
      same(launch.args.slice(fixed.length + 1), spec.args ?? []) &&
      same(launch.args.slice(0, fixed.length), fixed) &&
      script !== undefined &&
      isAbsolute(script) &&
      !script.split("/").includes("..") &&
      basename(script) === SCRIPT &&
      ATTEMPT.test(basename(dirname(script))) &&
      dirname(dirname(script)) === root &&
      launch.windowsVerbatimArguments === undefined;
    if (!fine) throw new Error("refusing a command the install doesn't start");
    const own = { ...spec.env, ...(scope && { XDG_RUNTIME_DIR: runtimeFolder() }) };
    const keys = [...FIXED_KEYS, ...Object.keys(own)];
    for (const [key, value] of Object.entries(launch.env))
      if (!keys.includes(key) || value.length > 4096 || control(value))
        throw new Error("refusing an environment variable the install doesn't pass");
    if (launch.env.HOME !== home || launch.env.PATH !== installPath(home))
      throw new Error("refusing an environment variable the install doesn't pass");
    for (const [key, value] of Object.entries(own))
      if (launch.env[key] !== value)
        throw new Error("refusing an environment variable the install doesn't pass");
    if (launch.cwd !== dirname(script))
      throw new Error("refusing a program outside its attempt's own folder");
  };
