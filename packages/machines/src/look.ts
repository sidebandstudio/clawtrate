// Looking at a reached machine: one fixed script, run by `sh` so the person's own shell does not
// matter, that prints what the package needs one `key=length:value` a line. Only the home folder,
// the user's name and the engine's version are kept, each checked against its pattern.
import { boxNamed } from "./box.ts";
import {
  answered,
  callOptions,
  isHome,
  isVersion,
  isWhole,
  shellQuote,
  USER_PATTERN,
} from "./checks.ts";
import type { EngineFound, LookResult, StopSignal, Transport } from "./transport.ts";

/** Where the engine's program is, under the box's home. */
export const ENGINE_PROGRAM = ".clawtrate-engine/program/current/bin/clawtrate-engine";

/**
 * The look's script. One line, with no `'`, so `shellQuote` leaves it whole and every shell a
 * person signs in with (sh, bash, zsh, fish, csh) hands it to `sh` unchanged. Each value is
 * printed after its length, so a value holding a newline cannot pass for a line of its own.
 * - `system`, `machine`: `uname -s`, `uname -m`: the kernel's.
 * - `bits`: `getconf LONG_BIT`, the programs' own word size. A 64-bit kernel can run 32-bit
 *   programs and still say `aarch64`; the engine's program needs `64`.
 * - `uid`, `user`, `home`: `id -u`, `id -un`, `$HOME`.
 * - `glibc`, on Linux only: `getconf GNU_LIBC_VERSION`, a standard tool, which prints `glibc`
 *   and its version where the C library is GNU's and fails or prints nothing elsewhere (musl).
 *   Nothing the box holds beyond its standard tools is run to tell.
 * - `macos`, on a Mac only: `sw_vers -productVersion`, the system's own version (`15.4`).
 * - `engine`: `yes` when the engine's program is there and can be run, else `no`; then its
 *   `--version --json` and `status --json` answers, the first line of each.
 */
export const LOOK_SCRIPT = [
  `put() { printf "%s=%s:%s\\n" "$1" "\${#2}" "$2"; }`,
  `put system "$(uname -s)"`,
  `put machine "$(uname -m)"`,
  `put bits "$(getconf LONG_BIT 2>/dev/null)"`,
  `put uid "$(id -u)"`,
  `put user "$(id -un)"`,
  `put home "$HOME"`,
  `if [ "$(uname -s)" = Linux ]; then put glibc "$(getconf GNU_LIBC_VERSION 2>/dev/null)"; fi`,
  `if [ "$(uname -s)" = Darwin ]; then put macos "$(sw_vers -productVersion 2>/dev/null)"; fi`,
  `e="$HOME/${ENGINE_PROGRAM}"`,
  `if [ -x "$e" ]; then put engine yes; put engine-version "$("$e" --version --json 2>/dev/null | head -n 1)"; put engine-status "$("$e" status --json 2>/dev/null | head -n 1)"; else put engine no; fi`,
].join("; ");

/** The command the transport runs: the script, handed to `sh -c` as one quoted word. */
export const LOOK_COMMAND = `sh -c ${shellQuote(LOOK_SCRIPT)}`;

/**
 * The second probe, run only when the first answer has no `system` line at all: a box with no
 * `sh`. `cmd /c ver` runs in Windows' own shells, cmd and PowerShell alike, and prints
 * `Microsoft Windows [Version …]`; elsewhere it is not found.
 */
export const WINDOWS_PROBE = "cmd /c ver";
const WINDOWS_ANSWER = /^Microsoft Windows \[Version /m;
/** `uname -s` on Windows' POSIX layers (Git's, MSYS2's, Cygwin's). */
const WINDOWS_SYSTEM = /^(?:MINGW|MSYS|CYGWIN|Windows_NT)/;

export const LOOK_TIMEOUT_MS = 30_000;

/** The oldest GNU C library the engine's packaged Node.js runs on: 2.28. */
export const GLIBC_OLDEST = { major: 2, minor: 28 } as const;

/**
 * The oldest macOS the engine's packaged Node.js runs on: 13.5, the `minos` of its build. The
 * release's packager holds the package to it.
 */
export const MACOS_OLDEST = { major: 13, minor: 5 } as const;

/** The most characters of an engine's JSON answer the package parses. */
const ENGINE_ANSWER_LIMIT = 4096;

const SYSTEMS: Readonly<Record<string, "darwin" | "linux">> = { Darwin: "darwin", Linux: "linux" };
const MACHINES: Readonly<Record<string, "arm64" | "x64">> = {
  arm64: "arm64",
  aarch64: "arm64",
  x86_64: "x64",
  amd64: "x64",
};

export async function look(
  transport: Transport<unknown>,
  name: string,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<LookResult> {
  const { onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const call = callOptions(LOOK_TIMEOUT_MS, options.signal, onCheck);
  const answer = await box.run(LOOK_COMMAND, call);
  answered(answer, onCheck);
  if (!isWhole(answer) || answer.code === 255) return { state: "look-failed" };
  const lines = readLines(answer.stdout);
  if (lines === null) return { state: "look-failed" };
  const system = lines.get("system");
  if (system === undefined) {
    if (lines.size > 0 || answer.code === 0) return { state: "look-failed" };
    const probe = await box.run(WINDOWS_PROBE, call);
    answered(probe, onCheck);
    const windows = isWhole(probe) && probe.code === 0 && WINDOWS_ANSWER.test(probe.stdout);
    return { state: windows ? "windows" : "look-failed" };
  }
  if (WINDOWS_SYSTEM.test(system)) return { state: "windows" };

  const uid = lines.get("uid");
  if (uid === undefined || !/^\d{1,10}$/.test(uid)) return { state: "look-failed" };
  if (Number(uid) === 0) return { state: "root" };

  const os = SYSTEMS[system];
  const arch = MACHINES[lines.get("machine") ?? ""];
  const bits = lines.get("bits");
  if (lines.get("machine") === undefined || bits === undefined) return { state: "look-failed" };
  if (os === undefined || arch === undefined || bits !== "64")
    return { state: "unsupported-system" };
  if (os === "linux") {
    const glibc = lines.get("glibc");
    if (glibc === undefined) return { state: "look-failed" };
    if (!glibcRuns(glibc)) return { state: "unsupported-system" };
  }
  if (os === "darwin") {
    const macos = lines.get("macos");
    if (macos === undefined) return { state: "look-failed" };
    if (!macosRuns(macos)) return { state: "unsupported-system" };
  }

  const user = lines.get("user") ?? "";
  const home = lines.get("home") ?? "";
  const engineThere = lines.get("engine");
  if (!USER_PATTERN.test(user) || !isHome(home)) return { state: "look-failed" };
  if (engineThere !== "yes" && engineThere !== "no") return { state: "look-failed" };
  const engine = engineThere === "yes" ? engineFound(lines) : null;
  return {
    state: engine === null ? "ready-to-install" : "installed",
    system: os,
    arch,
    user,
    home,
    engine,
  };
}

/**
 * The script's `key=length:value` lines. Other lines are ignored; a line for a key whose value is
 * not its length long gives no value. null when a key starts two lines: a value holding a newline
 * and a key of its own cannot pass for that key.
 */
export function readLines(text: string): Map<string, string> | null {
  const values = new Map<string, string>();
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const key = /^([a-z][a-z-]{0,31})=/.exec(line)?.[1];
    if (key === undefined) continue;
    if (seen.has(key)) return null;
    seen.add(key);
    const pair = /^[a-z-]+=(\d{1,6}):(.*)$/.exec(line);
    if (pair?.[1] !== undefined && pair[2] !== undefined && pair[2].length === Number(pair[1])) {
      values.set(key, pair[2]);
    }
  }
  return values;
}

/** `getconf GNU_LIBC_VERSION`'s answer names GNU's C library at `GLIBC_OLDEST` or newer. */
export function glibcRuns(answer: string): boolean {
  const version = /^glibc (\d{1,4})\.(\d{1,4})(?:\.\d{1,4})?$/.exec(answer);
  if (version === null) return false;
  const major = Number(version[1]);
  const minor = Number(version[2]);
  return (
    major > GLIBC_OLDEST.major || (major === GLIBC_OLDEST.major && minor >= GLIBC_OLDEST.minor)
  );
}

/**
 * `sw_vers -productVersion`'s answer, `major.minor` or `major.minor.patch` of digits only, names
 * `MACOS_OLDEST` or newer, compared as numbers.
 */
export function macosRuns(answer: string): boolean {
  const version = /^(\d{1,4})\.(\d{1,4})(?:\.\d{1,4})?$/.exec(answer);
  if (version === null) return false;
  const major = Number(version[1]);
  const minor = Number(version[2]);
  return (
    major > MACOS_OLDEST.major || (major === MACOS_OLDEST.major && minor >= MACOS_OLDEST.minor)
  );
}

/**
 * The engine whose program is there, from its two answers: a version not one line of its JSON or
 * not matching the version pattern is null, and so is a status with no `running` true or false.
 */
function engineFound(lines: Map<string, string>): EngineFound {
  const version = jsonObject(lines.get("engine-version"))?.version;
  const running = jsonObject(lines.get("engine-status"))?.running;
  return {
    version: typeof version === "string" && isVersion(version) ? version : null,
    running: typeof running === "boolean" ? running : null,
  };
}

function jsonObject(text: string | undefined): Record<string, unknown> | null {
  if (text === undefined || text.length > ENGINE_ANSWER_LIMIT) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
