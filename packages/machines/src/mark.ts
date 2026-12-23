// The line a person runs to mark this device as theirs on another computer (`pair --mine` in the
// administrator's Terminal there). The app builds it whole, from one fixed pattern: the engine gives
// at most its program's path, checked here, and the name is the one this package dials.
import { isName, shellQuote } from "./checks.ts";
import { SSH_SAFE_OPTIONS } from "./transport.ts";

/** The longest path of the engine's program the app takes. */
export const MAX_PROGRAM_LENGTH = 512;

/**
 * The engine's program by its absolute path, as the engine said it: letters, digits, `/`, `.`, `_`,
 * `-` and spaces, ending in the program's own name.
 */
const PROGRAM_PATTERN = /^\/(?:[A-Za-z0-9/._ -]*\/)?clawtrate-engine$/;

export function isEngineProgram(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= MAX_PROGRAM_LENGTH && PROGRAM_PATTERN.test(value)
  );
}

/** Words as a POSIX shell reads them back, each quoted unless it is plain. */
export function shellLine(words: readonly string[]): string {
  return words
    .map((word) => (/^[A-Za-z0-9_@:./-][A-Za-z0-9_@:./=-]*$/.test(word) ? word : shellQuote(word)))
    .join(" ");
}

/**
 * What the shell there runs. `-k`: `sudo` asks for the password even when one was typed just before.
 */
const thereWords = (program: string) => ["sudo", "-k", program, "pair", "--mine"];

/** `there`, a line for the shell on `name`, as this computer's shell runs it over SSH. */
export const sshLine = (name: string, there: string): string =>
  // `-t`: `sudo` and the questions need a terminal there. The host's key is only ever checked, as on
  // the app's own connection, and the settings' own remote command never replaces this one.
  shellLine(["ssh", "-t", ...SSH_SAFE_OPTIONS, "-o", "RemoteCommand=none", "--", name, there]);

/**
 * The whole line: over SSH to `name`, or with null for the engine's own computer. Null when either
 * is anything but what the app takes, and then no command is offered at all. `windows`: for a shell
 * of Windows here, whose one quote is `"`; nothing the patterns let through needs more.
 */
export function markLine(
  program: unknown,
  name: string | null,
  windows: boolean = false,
): string | null {
  if (!isEngineProgram(program) || (name !== null && !isName(name))) return null;
  const there = shellLine(thereWords(program));
  if (name === null) return there;
  if (!windows) return sshLine(name, there);
  return `${sshLine(name, "").slice(0, -"''".length)}"${there}"`;
}
