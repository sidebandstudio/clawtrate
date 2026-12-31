// The app's side of `@clawtrate/machines`' transport: the system's own `ssh`, `ssh-keygen` and
// `tailscale`, started with an argument array and never a shell, with the person's own settings,
// environment and agent. It stores nothing and logs nothing: every answer goes back to the caller
// and nowhere else, since a pairing step's output holds a one-time code.

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { glob, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";

import {
  ANSWER_LIMIT_BYTES,
  CHECK_WAIT_MS,
  FORWARD_HOST,
  isSocketPath,
  PEERS_LIMIT_BYTES,
  SSH_CHECK_OPTIONS,
  SSH_FAILED,
  SSH_FORWARD_OPTIONS,
  SSH_KEYS_OPTIONS,
  SSH_NEW_KEY_OPTIONS,
  SSH_QUIET_OPTIONS,
  SSH_RUN_OPTIONS,
  SSH_SAFE_OPTIONS,
  SSH_STREAM_OPTIONS,
  type Answer,
  type CallOptions,
  type Forward,
  type ForwardFailed,
  type RunOptions,
  type SettingsFile,
  type ShownText,
  type StopSignal,
  type Transport,
} from "@clawtrate/machines";
import { streamForward } from "./stream-forward.ts";
import { tailscaleCheck } from "./tailscale-check.ts";

export interface MachineTransportOptions {
  /** The environment the app was started with: its `PATH` finds the programs, and `ssh` gets all of it. */
  readonly env: NodeJS.ProcessEnv;
  /** Where `ssh` reads `~`: the account's home as the system has it (`os.userInfo().homedir`). */
  readonly home: string;
  /**
   * This computer's account name (`os.userInfo().username`): the user `ssh` signs in as when the
   * settings name none. Without it, the transport gives no `localUser`.
   */
  readonly localUser?: string;
  /** Tailscale's own command-line program, tried when `tailscale` is not on the `PATH` or fails. */
  readonly tailscaleApp?: string | null;
  /** How long a call Tailscale holds for a check waits, from the first one; `CHECK_WAIT_MS` when not given. */
  readonly checkWaitMs?: number;
  /** The system it runs on; a test gives another. */
  readonly platform?: NodeJS.Platform;
}

/** What a program is started with: the environment, and the system, whose way of starting it is. */
export interface Here {
  readonly env: NodeJS.ProcessEnv;
  readonly windows: boolean;
  /** The account's home. */
  readonly home: string;
}

/** Where the Mac app keeps its command-line program. */
export const MAC_TAILSCALE_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** How deep `Include` is followed, and how many settings files are read, as `ssh` bounds them. */
export const SETTINGS_DEPTH_LIMIT = 16;
export const SETTINGS_FILES_LIMIT = 64;
/** The most bytes read of one settings file; a longer one is cut at a line's end and marked. */
export const SETTINGS_FILE_LIMIT_BYTES = 64 * 1024;
export const SETTINGS_CUT_MARK = "# (cut: longer than 64 KiB)\n";
/** The most known-hosts files looked in. */
export const KNOWN_FILES_LIMIT = 16;
/** The start of a path in the folder Windows keeps for every account's programs, as `ssh` writes it. */
const PROGRAM_DATA = "__PROGRAMDATA__";
/** How long an ended process has after TERM before it is killed. */
const END_GRACE_MS = 2000;

/** Read only a small, regular public companion. Never follow a link to another file. */
async function publicFile(path: string): Promise<string> {
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1 || before.size > 16_384) return "";
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const after = await file.stat();
      if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) return "";
      const buffer = Buffer.alloc(before.size + 1);
      const { bytesRead } = await file.read(buffer);
      return bytesRead === before.size ? buffer.toString("utf8", 0, bytesRead) : "";
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

/** No options, certificates, comments or second line go on the clipboard. */
function matchingKey(text: string, fingerprint: string): string | null {
  const match =
    /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)[ \t]+([A-Za-z0-9+/]{32,16384}={0,2})(?:[ \t]+[^\r\n]*)?(?:\r?\n)?$/.exec(
      text,
    );
  if (!match?.[2]) return null;
  const bytes = Buffer.from(match[2], "base64");
  const algorithm = match[1]!;
  if (
    bytes.toString("base64") !== match[2] ||
    bytes.readUInt32BE(0) !== algorithm.length ||
    bytes.toString("utf8", 4, 4 + algorithm.length) !== algorithm
  )
    return null;
  const hash = createHash("sha256").update(bytes).digest("base64").slice(0, -1);
  return fingerprint === "SHA256:" + hash ? algorithm + " " + match[2] : null;
}

/** Have the system parse the public line, never a path to a key. */
async function verified(line: string, fingerprint: string, here: Here, call: CallOptions) {
  const print = await callProgram(
    "ssh-keygen",
    ["-l", "-E", "sha256", "-f", "-"],
    here,
    call,
    line + "\n",
  );
  return (
    print.code === 0 &&
    !print.cut &&
    !print.timedOut &&
    /^\d+ (SHA256:\S+) [^\r\n]+$/.exec(print.stdout.trimEnd())?.[1] === fingerprint
  );
}

export function machineTransport(options: MachineTransportOptions): Transport {
  const { env, home, platform = process.platform } = options;
  const here: Here = { env, home, windows: platform === "win32" };
  const checkWaitMs = options.checkWaitMs ?? CHECK_WAIT_MS;
  const tailscaleApp =
    options.tailscaleApp === undefined
      ? platform === "darwin"
        ? MAC_TAILSCALE_APP
        : null
      : options.tailscaleApp;
  const sshDir = join(home, ".ssh");
  const tilde = (path: string) => {
    if (path === "~") return home;
    if (path.startsWith("~/")) return join(home, path.slice(2));
    // Windows' `ssh` names its own folder for every account so.
    if (here.windows && path.startsWith(PROGRAM_DATA))
      return join(windowsValue(env, "ProgramData"), path.slice(PROGRAM_DATA.length));
    return path;
  };

  /** `run`, with `first` before the rest of its options. */
  const runWith =
    (first: (call: RunOptions) => readonly string[]): Transport["run"] =>
    async (name, command, call) => {
      throwIfAborted(call.signal);
      if (badName(name)) return notStarted();
      const args = [
        ...first(call),
        ...SSH_SAFE_OPTIONS,
        ...SSH_QUIET_OPTIONS,
        ...SSH_RUN_OPTIONS,
        "--",
        name,
        command,
      ];
      return answerOf(
        await callProgram("ssh", args, here, call, call.input, ANSWER_LIMIT_BYTES, checkWaitMs),
      );
    };

  return {
    ...(options.localUser === undefined ? {} : { localUser: options.localUser }),
    localHome: home,
    run: runWith((call) => (call.onCheck ? SSH_CHECK_OPTIONS : [])),
    ...((here.windows || platform === "darwin") && { triedKeys: runWith(() => SSH_KEYS_OPTIONS) }),

    async publicIdentity(settings, fingerprint, call, agent) {
      throwIfAborted(call.signal);
      const deadline = Date.now() + call.timeoutMs;
      const remaining = () => ({ ...call, timeoutMs: Math.max(0, deadline - Date.now()) });
      // Only the local settings can name a file. A path or comment from a diagnostic
      // or banner is never read, sent to a program or shown in the window.
      const root = await realpath(home).catch(() => null);
      const files = settings.split("\n").filter((line) => line.startsWith("identityfile "));
      for (const entry of files.slice(0, 32)) {
        throwIfAborted(call.signal);
        if (Date.now() >= deadline) return null;
        const identity = entry.slice("identityfile ".length).trimEnd();
        if (!identity || identity.length > 1024 || /[%$]/.test(identity)) continue;
        const path = normalize(tilde(identity.endsWith(".pub") ? identity : identity + ".pub"));
        if (
          !isAbsolute(path) ||
          !path.startsWith(home + sep) ||
          (here.windows && path.slice(home.length).includes(":"))
        )
          continue;
        const directory = await realpath(dirname(path)).catch(() => null);
        if (!root || directory !== join(root, dirname(path).slice(home.length))) continue;
        const line = matchingKey(await publicFile(path), fingerprint);
        if (!line) continue;
        const file = basename(path);
        if (!(await verified(line, fingerprint, here, remaining()))) return null;
        return { line, ...(/^[A-Za-z0-9_. -]{1,120}$/.test(file) && { file }) };
      }
      // An agent can offer an identity with no file on this computer. Ask only for
      // public lines, and only accept the very same fingerprint.
      if (!agent || Date.now() >= deadline) return null;
      // ssh-add inherits the default socket but doesn't read the host's IdentityAgent.
      // Only use the local settings, never an agent name from the remote diagnostic.
      const configured = /^identityagent (.+)$/m.exec(settings)?.[1];
      let source = here;
      if (configured && configured !== "SSH_AUTH_SOCK" && configured !== "$SSH_AUTH_SOCK") {
        const socket = tilde(configured);
        if (!isAbsolute(socket) || /[%$]/.test(socket) || socket.includes("\0")) return null;
        source = { ...here, env: { ...env, SSH_AUTH_SOCK: socket } };
      }
      const listed = await callProgram("ssh-add", ["-L"], source, remaining());
      if (listed.code !== 0 || listed.cut || listed.timedOut) return null;
      for (const entry of listed.stdout.split("\n")) {
        const line = matchingKey(entry.trimEnd(), fingerprint);
        if (line && (await verified(line, fingerprint, here, remaining()))) return { line };
      }
      return null;
    },

    async resolve(name, call) {
      if (badName(name)) return notStarted();
      return answerOf(await callProgram("ssh", ["-G", "--", name], here, call));
    },

    async known(hostName, port, files, call) {
      const host = port === 22 ? hostName : `[${hostName}]:${port}`;
      const deadline = Date.now() + call.timeoutMs;
      let unread: Answer | null = null;
      for (const file of files.slice(0, KNOWN_FILES_LIMIT)) {
        const path = tilde(file);
        const args = ["-F", host, "-f", path];
        const timeoutMs = Math.max(0, deadline - Date.now());
        const found = answerOf(await callProgram("ssh-keygen", args, here, { ...call, timeoutMs }));
        if (found.code === 0) return found;
        // 1 is no line for the host; 255 is a file that couldn't be opened: one that is not there
        // holds none either, and one that is may hold it.
        if (found.code === 255) unread ??= (await isMissing(path)) ? null : found;
        else if (found.code !== 1) return found;
      }
      return unread ?? { code: 1, stdout: "", stderr: "", timedOut: false, cut: false };
    },

    async newKey(name, host, call) {
      throwIfAborted(call.signal);
      return badName(name) || badName(host) ? null : readShownKey(name, host, here, call);
    },

    async keepKey(file, line) {
      const path = tilde(file);
      try {
        // As `ssh` does it: its own folder only, and closed to others.
        if (normalize(dirname(path)) === sshDir)
          await mkdir(sshDir, { mode: 0o700, recursive: true });
        return await appendLine(path, line);
      } catch {
        return false;
      }
    },

    async forward(name, remotePort, call) {
      throwIfAborted(call.signal);
      if (badName(name) || !isPort(remotePort))
        return { state: "forward-failed", answer: notStarted() };
      return here.windows
        ? dialledForward(name, remotePort, here, call, checkWaitMs)
        : holdForward(name, remotePort, here, call, checkWaitMs);
    },

    async settingsText(call) {
      throwIfAborted(call.signal);
      const deadline = Date.now() + call.timeoutMs;
      const files: SettingsFile[] = [];
      // `chain` holds the files that include this one. A file is not followed inside itself (`ssh`
      // refuses such settings); one included from two places is read at each.
      const follow = async (
        path: string,
        chain: readonly string[],
        from?: SettingsFile["from"],
      ): Promise<void> => {
        throwIfAborted(call.signal);
        if (files.length >= SETTINGS_FILES_LIMIT || chain.includes(path) || Date.now() > deadline)
          return;
        const text = await readSettings(path);
        if (text === null) return;
        const file = files.push(from === undefined ? { path, text } : { path, text, from }) - 1;
        if (chain.length >= SETTINGS_DEPTH_LIMIT) return;
        for (const { line, pattern } of includes(text)) {
          // As `ssh` reads the person's own file: `~` is the home, a relative path is under `~/.ssh`.
          const expanded = tilde(pattern);
          const full = isAbsolute(expanded) ? expanded : join(sshDir, expanded);
          for (const match of await globbed(full))
            await follow(match, [...chain, path], { file, line });
        }
      };
      await follow(join(sshDir, "config"), []);
      return files;
    },

    async peersText(call) {
      const args = ["status", "--json"];
      let ran = await callProgram("tailscale", args, here, call, undefined, PEERS_LIMIT_BYTES);
      // Missing, or there but failing (a CLI without its own daemon, beside the app): the app's own
      // program is asked. One that answered too much or too late is not asked again.
      const failed = ran.code !== 0 && !ran.cut && !ran.timedOut;
      if (tailscaleApp !== null && failed) {
        ran = await callProgram(tailscaleApp, args, here, call, undefined, PEERS_LIMIT_BYTES);
      }
      return ran.code === 0 && !ran.cut && !ran.timedOut ? ran.stdout : null;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Programs.

interface Outcome extends Answer {
  /** The call's signal aborted it. */
  readonly aborted: boolean;
}

interface Started {
  /** Resolves once, with the process's end or with its failure to start. */
  readonly ended: Promise<Outcome>;
  /** Whether it has ended. */
  readonly done: () => boolean;
  /** Ends this process only, by its own handle: TERM, then KILL. Resolves when it has ended. */
  end(why?: "timedOut" | "aborted"): Promise<void>;
  /** From now on keeps nothing more it prints, so a long-lived process is never cut. */
  drain(): void;
}

const badName = (name: string) => name.startsWith("-");
const isPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;

function notStarted(): Outcome {
  return {
    code: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    cut: false,
    aborted: false,
  };
}

const answerOf = ({ code, stdout, stderr, timedOut, cut, missing }: Answer): Answer => ({
  code,
  stdout,
  stderr,
  timedOut,
  cut,
  ...(missing && { missing }),
});

function abortReason(signal: StopSignal | undefined): unknown {
  return (signal as { reason?: unknown } | undefined)?.reason ?? new Error("The call was stopped.");
}

function throwIfAborted(signal: StopSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

/** A variable of the environment, whose names Windows reads in any case. */
function windowsValue(env: NodeJS.ProcessEnv, name: string): string {
  const found = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase());
  return (found !== undefined && env[found]) || "";
}

/**
 * `name`'s program on Windows: in the `PATH`'s folders, as a terminal finds it, else where Windows
 * keeps its own OpenSSH. Null when it is in none. Windows itself would look in the folder the app
 * was started from first, and run whatever lies there.
 */
function windowsProgram(name: string, env: NodeJS.ProcessEnv): string | null {
  const folders = windowsValue(env, "PATH")
    .split(";")
    .map((folder) => folder.replace(/^"(.*)"$/, "$1"));
  folders.push(join(windowsValue(env, "SystemRoot"), "System32", "OpenSSH"));
  const files = folders.filter(isAbsolute).map((folder) => join(folder, `${name}.exe`));
  return files.find((file) => existsSync(file)) ?? null;
}

/** Starts `file` with `args` as they are, no shell; null when it isn't there or can't be started. */
function spawned(file: string, args: readonly string[], here: Here): ChildProcess | null {
  const { env, windows } = here;
  const program = !windows || isAbsolute(file) ? file : windowsProgram(file, env);
  if (program === null) return null;
  try {
    return spawn(program, args, {
      env,
      shell: false,
      windowsHide: true,
      // The kind Windows' own `ssh` was tried with (`docs/decisions.md`, "The way to another
      // computer from Windows").
      stdio: windows && file === "ssh" ? "overlapped" : ["pipe", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

/**
 * Ends `child`, by its own handle: TERM, then KILL. On Windows with every program it started, such
 * as the `ssh` of a computer on the way: ending one there leaves those running. Nothing once it has
 * exited, as its number may be another program's by then.
 */
export function endProgram(child: ChildProcess, here: Here): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const kill = (signal: NodeJS.Signals) => void child.kill(signal);
  const hard = setTimeout(kill, END_GRACE_MS, "SIGKILL");
  child.once("exit", () => clearTimeout(hard));
  if (!here.windows || child.pid === undefined) return kill("SIGTERM");
  const taskkill = join(windowsValue(here.env, "SystemRoot"), "System32", "taskkill.exe");
  const args = ["/PID", String(child.pid), "/T", "/F"];
  const ending = isAbsolute(taskkill) ? spawned(taskkill, args, here) : null;
  if (ending === null) return kill("SIGTERM");
  ending.once("error", () => kill("SIGTERM"));
  ending.once("exit", (code) => code !== 0 && kill("SIGTERM"));
  ending.stdout?.resume();
  ending.stderr?.resume();
  ending.stdin?.on("error", () => {}).end();
}

/**
 * Starts `file` with `args` as they are, no shell; keeps `limit` bytes of each stream. `onCheck`
 * hears each new link Tailscale SSH's check banner gives on its `stderr`.
 */
function start(
  file: string,
  args: readonly string[],
  here: Here,
  input: string | undefined,
  limit: number,
  onCheck?: (link: string) => void,
): Started {
  const child = spawned(file, args, here);
  if (child === null) {
    // One that is there and can't be started isn't missing.
    const missing = here.windows && !isAbsolute(file) && windowsProgram(file, here.env) === null;
    const failed = Promise.resolve({ ...notStarted(), ...(missing && { missing }) });
    return { ended: failed, done: () => true, end: async () => {}, drain: () => {} };
  }
  let closed = false;
  let timedOut = false;
  let cut = false;
  let aborted = false;
  let draining = false;
  let ending = false;
  const end = async (why?: "timedOut" | "aborted") => {
    if (why === "timedOut") timedOut = true;
    if (why === "aborted") aborted = true;
    if (closed) return;
    ending = true;
    if (child.exitCode !== null || child.signalCode !== null) letGo();
    endProgram(child, here);
    await ended;
  };
  // Once it is gone, a program it started, as a proxy command, may still hold these: the end doesn't
  // wait for that one.
  const letGo = () => {
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  child.once("exit", () => {
    if (ending) letGo();
  });
  const kept = (stream: NodeJS.ReadableStream | null, heard?: () => void) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    // One that broke isn't whole.
    stream?.on("error", () => {
      cut = true;
      void end();
    });
    stream?.on("data", (chunk: Buffer) => {
      if (cut || draining) return;
      const room = limit - bytes;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        bytes = limit;
        cut = true;
        void end();
        return;
      }
      chunks.push(chunk);
      bytes += chunk.length;
      heard?.();
    });
    return () => Buffer.concat(chunks).toString("utf8");
  };
  let asked: string | null = null;
  const stdout = kept(child.stdout);
  const stderr = kept(
    child.stderr,
    onCheck &&
      (() => {
        const link = tailscaleCheck(stderr());
        if (link === null || link === asked) return;
        asked = link;
        onCheck(link);
      }),
  );
  const ended = new Promise<Outcome>((resolve) => {
    child.once("error", () => {
      // A program that never started may never close.
      if (child.pid !== undefined) return;
      closed = true;
      resolve(notStarted());
    });
    child.once("close", (code) => {
      closed = true;
      const stopped = timedOut || cut || aborted;
      // Windows OpenSSH can report its own failure as -1 read as an unsigned exit code.
      const sshFailed = here.windows && file === "ssh" && code === 0xffff_ffff;
      resolve({
        code: stopped ? null : sshFailed ? SSH_FAILED : code,
        stdout: stdout(),
        stderr: stderr(),
        timedOut,
        cut,
        aborted,
      });
    });
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end(input ?? "");
  return { ended, done: () => closed, end, drain: () => void (draining = true) };
}

/** One call: started, ended at its time limit or abort, answered once it has exited. */
async function callProgram(
  file: string,
  args: readonly string[],
  here: Here,
  call: CallOptions,
  input?: string,
  limit = ANSWER_LIMIT_BYTES,
  checkWaitMs = CHECK_WAIT_MS,
): Promise<Outcome> {
  const { signal, onCheck } = call;
  throwIfAborted(signal);
  const timedOut = () => void run.end("timedOut");
  // The check's own wait, once, from the first check: a server that prints link after link never
  // holds the call longer.
  let extended = false;
  const checked =
    onCheck &&
    ((link: string) => {
      if (!extended) {
        extended = true;
        clearTimeout(timer);
        timer = setTimeout(timedOut, checkWaitMs);
      }
      onCheck(link);
    });
  const run = start(file, args, here, input, limit, checked);
  let timer = setTimeout(timedOut, call.timeoutMs);
  const abort = () => void run.end("aborted");
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const outcome = await run.ended;
    if (outcome.aborted) throw abortReason(signal);
    return outcome;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

// ---------------------------------------------------------------------------------------------
// A new computer's key.

const KEY_FOLDER_PREFIX = "ctk-";
/** The most read of what `ssh` wrote of one key: past it, it isn't one. */
const KEY_LIMIT_BYTES = 32 * 1024;

/** `newKey`: the key goes to a file of its own that nothing else reads, and is gone with it. */
async function readShownKey(
  name: string,
  host: string,
  here: Here,
  call: CallOptions,
): Promise<ShownText | null> {
  const { signal } = call;
  const deadline = Date.now() + call.timeoutMs;
  const parent = here.windows ? await windowsTemp(here.home) : tmpdir();
  // `ssh` splits the option at a space and fills in a `%`.
  const plain = here.windows ? /^[^"%$]+$/ : /^[A-Za-z0-9/._+-]+$/;
  if (parent === null || !plain.test(parent)) return null;
  if (!here.windows && !(await isPrivateFolder(parent))) return null;
  const dir = await mkdtemp(join(parent, KEY_FOLDER_PREFIX)).catch(() => null);
  if (dir === null) return null;
  try {
    const file = join(dir, "key");
    const args = [
      ...SSH_NEW_KEY_OPTIONS,
      "-o",
      // A Windows account's name may hold a space, and `ssh` reads a `\` as an escape.
      `UserKnownHostsFile=${here.windows ? `"${file.replaceAll("\\", "/")}"` : file}`,
      ...SSH_SAFE_OPTIONS,
      ...SSH_QUIET_OPTIONS,
      ...SSH_RUN_OPTIONS,
      "--",
      name,
    ];
    const run = start("ssh", args, here, undefined, ANSWER_LIMIT_BYTES);
    let line: string | null = null;
    for (;;) {
      const over = run.done() || Date.now() >= deadline || signal?.aborted === true;
      line = await writtenLine(file);
      if (line !== null || over) break;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    await run.end(signal?.aborted ? "aborted" : undefined);
    throwIfAborted(signal);
    if (line === null) return null;
    const keygen = (...args: string[]) => {
      const timeoutMs = Math.max(1000, deadline - Date.now());
      return callProgram("ssh-keygen", [...args, "-f", file], here, { ...call, timeoutMs });
    };
    // For that host, which a hashed name doesn't show.
    if ((await keygen("-F", host)).code !== 0) return null;
    const print = await keygen("-l", "-E", "sha256");
    // All of the same bytes: nothing was added to the file in between.
    if (print.code !== 0 || (await writtenLine(file)) !== line) return null;
    return { line, print: print.stdout };
  } finally {
    await removeFolder(dir);
  }
}

/**
 * The temporary folder of the account on Windows, by its long name; null when it isn't in the
 * account's own profile, which Windows keeps other accounts out of.
 */
async function windowsTemp(home: string): Promise<string | null> {
  try {
    const [temp, profile] = await Promise.all([realpath(tmpdir()), realpath(home)]);
    return temp.toLowerCase().startsWith(`${profile}${sep}`.toLowerCase()) ? temp : null;
  } catch {
    return null;
  }
}

/** Whether nothing is at `path`; false when that can't be told. */
const isMissing = (path: string) =>
  stat(path).then(
    () => false,
    ({ code }: NodeJS.ErrnoException) => code === "ENOENT" || code === "ENOTDIR",
  );

/** The one whole line of the file; null while there is none, and for more than one. */
async function writtenLine(path: string): Promise<string | null> {
  const text = await readFile(path, "utf8").catch(() => "");
  const line = text.slice(0, -1);
  return text.endsWith("\n") && line !== "" && !line.includes("\n") && text.length < KEY_LIMIT_BYTES
    ? line
    : null;
}

/** Adds `line` to the file, in one write at its end, after a last line that no newline ended. */
async function appendLine(path: string, line: string): Promise<boolean> {
  const file = await open(path, "a+", 0o600);
  try {
    const found = await file.stat();
    if (!found.isFile()) return false;
    const last = Buffer.alloc(1);
    if (found.size > 0) await file.read(last, 0, 1, found.size - 1);
    const text = `${found.size > 0 && last[0] !== 0x0a ? "\n" : ""}${line}\n`;
    const { bytesWritten } = await file.write(text);
    return bytesWritten === Buffer.byteLength(text);
  } finally {
    await file.close();
  }
}

// ---------------------------------------------------------------------------------------------
// The forward.

const POLL_MS = 100;
/** The forward's folder, `mkdtemp`'s six characters after it, and its socket: short, for the path's limit. */
const FORWARD_FOLDER_PREFIX = "ctf-";
const SOCKET_NAME = "f.sock";

/**
 * Windows' forward: an `ssh -W` for each dial. One goes first, with a request that changes nothing
 * there: a dial's `ssh` that started says neither that it signed in nor that the engine is there. An
 * engine answers it that it has no such page, and ends the connection.
 */
async function dialledForward(
  name: string,
  remotePort: number,
  here: Here,
  call: CallOptions,
  checkWaitMs: number,
): Promise<Forward | ForwardFailed> {
  const { timeoutMs, onCheck } = call;
  const engine = `${FORWARD_HOST}:${remotePort}`;
  const args = [
    ...(onCheck ? SSH_CHECK_OPTIONS : []),
    ...SSH_SAFE_OPTIONS,
    ...SSH_QUIET_OPTIONS,
    ...SSH_STREAM_OPTIONS,
    "-W",
    engine,
    "--",
    name,
  ];
  const asked = `HEAD / HTTP/1.1\r\nHost: ${engine}\r\nConnection: close\r\n\r\n`;
  const answer = answerOf(
    await callProgram("ssh", args, here, call, asked, ANSWER_LIMIT_BYTES, checkWaitMs),
  );
  if (answer.code !== 0 || !/^HTTP\/1\.1 404 [^]*\r\n\r\n$/.test(answer.stdout))
    return { state: "forward-failed", answer };
  return streamForward({
    ssh: () => spawned("ssh", args, here),
    end: (child) => endProgram(child, here),
    ...{ timeoutMs, checkWaitMs, onCheck },
  });
}

async function holdForward(
  name: string,
  remotePort: number,
  here: Here,
  call: CallOptions,
  checkWaitMs: number,
): Promise<Forward | ForwardFailed> {
  const { signal, onCheck } = call;
  let deadline = Date.now() + call.timeoutMs;
  let handed = false;
  // As a call's: the check's wait once, from the first; and nothing heard once the forward is held.
  let extended = false;
  const checked =
    onCheck &&
    ((link: string) => {
      if (handed) return;
      if (!extended) {
        extended = true;
        deadline = Date.now() + checkWaitMs;
      }
      onCheck(link);
    });
  const failed = (answer: Answer = notStarted()): ForwardFailed => ({
    state: "forward-failed",
    answer: answerOf(answer),
  });
  // The app user's own temporary folder (on a Mac the per-user `/var/folders/…/T`): never one other
  // users can write in, where a folder removed early could be made again by someone else.
  const parent = tmpdir();
  if (!isSocketPath(join(parent, `${FORWARD_FOLDER_PREFIX}XXXXXX`, SOCKET_NAME))) return failed();
  if (!(await isPrivateFolder(parent))) return failed();
  let dir: string;
  try {
    // `mkdtemp` makes the folder 0700 at once, fresh and empty.
    dir = await mkdtemp(join(parent, FORWARD_FOLDER_PREFIX));
  } catch {
    return failed();
  }
  const socketPath = join(dir, SOCKET_NAME);
  try {
    const args = [
      ...(onCheck ? SSH_CHECK_OPTIONS : []),
      ...SSH_SAFE_OPTIONS,
      ...SSH_QUIET_OPTIONS,
      ...SSH_FORWARD_OPTIONS,
      "-L",
      `${socketPath}:${FORWARD_HOST}:${remotePort}`,
      "--",
      name,
    ];
    const run = start("ssh", args, here, undefined, ANSWER_LIMIT_BYTES, checked);
    for (;;) {
      if (signal?.aborted) {
        await run.end("aborted");
        throw abortReason(signal);
      }
      if (Date.now() >= deadline) await run.end("timedOut");
      if (run.done()) return failed(await run.ended);
      if ((await isOwnSocket(socketPath)) && !run.done()) {
        handed = true;
        // What `ssh` prints over a long session, at INFO, never cuts a working forward.
        run.drain();
        let closing = false;
        return {
          state: "forwarded",
          socketPath,
          // The app's own close answers `code: null`, as any process the transport ended, whatever
          // `ssh` exited with (it exits 0). A drop answers `ssh`'s own code, 255 for an outside signal.
          // The folder stays when `ssh` ends by itself: its path is in the process list, and only
          // `close` removes it.
          ended: run.ended.then((end) =>
            closing
              ? { ...answerOf(end), code: null }
              : { ...answerOf(end), code: end.code ?? (end.timedOut || end.cut ? null : 255) },
          ),
          close: async () => {
            closing = true;
            await run.end();
            await removeFolder(dir);
          },
        };
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  } finally {
    if (!handed) await removeFolder(dir);
  }
}

/** A real folder, not a link, that only the app's own user can write in. */
async function isPrivateFolder(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    return found.isDirectory() && found.uid === process.getuid?.() && (found.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/** `ssh`'s socket: a socket at that path, not a link or a file, owned by the app's own user. */
async function isOwnSocket(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    return found.isSocket() && found.uid === process.getuid?.();
  } catch {
    return false;
  }
}

/** Removes the forward's own folder, by its exact path. */
const removeFolder = (dir: string) => rm(dir, { recursive: true, force: true }).catch(() => {});

// ---------------------------------------------------------------------------------------------
// The person's settings files.

/**
 * The paths on each `Include` line, in order, quotes taken off, as `ssh` splits them, each with its
 * line counted from 0.
 */
export function includes(text: string): { line: number; pattern: string }[] {
  const paths: { line: number; pattern: string }[] = [];
  for (const [at, raw] of text.split("\n").entries()) {
    const line = /^\s*include(?:\s*=\s*|\s+)(.*)$/i.exec(raw.trimEnd());
    if (line === null) continue;
    for (const [word, quoted, plain] of (line[1] ?? "").matchAll(/"([^"]*)"|(\S+)/g)) {
      if (word.startsWith("#")) break;
      const pattern = quoted ?? plain ?? "";
      if (pattern !== "") paths.push({ line: at, pattern });
    }
  }
  return paths;
}

/** A pattern's files, sorted, as `glob(3)` gives them to `ssh`; a plain path as it is. */
async function globbed(pattern: string): Promise<string[]> {
  if (!/[*?[]/.test(pattern)) return [pattern];
  const found: string[] = [];
  try {
    for await (const path of glob(pattern)) {
      found.push(path);
      if (found.length >= SETTINGS_FILES_LIMIT) break;
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** A regular file's text, up to `SETTINGS_FILE_LIMIT_BYTES`; null when it is not there or can't be read. */
async function readSettings(path: string): Promise<string | null> {
  try {
    if (!(await stat(path)).isFile()) return null;
    const file = await open(path, "r");
    try {
      const buffer = Buffer.alloc(SETTINGS_FILE_LIMIT_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length <= SETTINGS_FILE_LIMIT_BYTES) return buffer.toString("utf8", 0, length);
      // Cut at the last whole line, so no half a name is read as one.
      const lastLine = buffer.lastIndexOf(0x0a, SETTINGS_FILE_LIMIT_BYTES - 1);
      return buffer.toString("utf8", 0, lastLine + 1) + SETTINGS_CUT_MARK;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
