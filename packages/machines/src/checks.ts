// The patterns every value from a person or a box is checked against before the package keeps
// it, and the one function that quotes a checked value for the shell.
import type { Answer, CallOptions, StopSignal } from "./transport.ts";

/**
 * A host as a person writes it in an SSH name or a `Host` line: a letter, digit or `_` first, then
 * letters, digits, `_`, `.` and `-`; at most 253 characters, a DNS name's longest. Never a `-`
 * first, so it is never read as an option, and never digits alone, which `ssh` reads as an address.
 */
export const HOST_PATTERN = /^(?!\d+$)[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}$/;

/** A user name: a letter or `_` first, then letters, digits, `_`, `.` and `-`; at most 32. */
export const USER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;

/** The host name the SSH settings dial: a host as above, or an IPv6 address's hex and colons. */
export const HOST_NAME_PATTERN = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}|[0-9A-Fa-f:]{2,39})$/;

/** A port: 1 to 65535, written without a leading zero. */
export const PORT_PATTERN = /^[1-9][0-9]{0,4}$/;
export const MAX_PORT = 65535;

/**
 * A home folder on a box: an absolute path of one to 32 parts, each of letters, digits, `_`, `.`
 * and `-`, never `.` or `..`; at most 255 characters. No space, quote, `$`, backslash or newline.
 */
export const HOME_PATTERN = /^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9_.-]{1,64}){1,32}$/;
export const MAX_HOME_LENGTH = 255;

/** An engine release's version: three numbers with dots, then an optional `-` or `+` part; at most 64. */
export const VERSION_PATTERN = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.+-]{1,40})?$/;

export function isHost(value: string): boolean {
  return HOST_PATTERN.test(value);
}

/** A name the person gave for a box: a plain alias, or `user@host`; at most 286 characters. */
export function isName(value: string): boolean {
  const at = value.indexOf("@");
  if (at === -1) return isHost(value);
  return USER_PATTERN.test(value.slice(0, at)) && isHost(value.slice(at + 1));
}

/** A port's text as a number, or null. */
export function portOf(value: string): number | null {
  if (!PORT_PATTERN.test(value)) return null;
  const port = Number(value);
  return port <= MAX_PORT ? port : null;
}

export function isHome(value: string): boolean {
  return value.length <= MAX_HOME_LENGTH && HOME_PATTERN.test(value);
}

export function isVersion(value: string): boolean {
  return value.length <= 64 && VERSION_PATTERN.test(value);
}

/**
 * `value` as one word for a POSIX shell: inside single quotes, each `'` written as `'\''`. The
 * only way a value reaches a command, and only once it has passed its pattern.
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A transport call's options, with the signal and `onCheck` only when there are. */
export function callOptions(
  timeoutMs: number,
  signal: StopSignal | undefined,
  onCheck?: (link: string) => void,
): CallOptions {
  return {
    timeoutMs,
    ...(signal === undefined ? {} : { signal }),
    ...(onCheck === undefined ? {} : { onCheck }),
  };
}

/** An answer that ended by itself, whole: never one that timed out, was cut or never started. */
export function isWhole(answer: Answer): answer is Answer & { code: number } {
  return answer.code !== null && !answer.timedOut && !answer.cut;
}

/**
 * Clears a Tailscale SSH check once the call that asked came back whole with a code of the box's:
 * the check was answered, whatever the command said. An answer that timed out, was cut or is
 * ssh's own failure leaves it standing.
 */
export function answered(answer: Answer, onCheck: ((link: string | null) => void) | undefined) {
  if (isWhole(answer) && answer.code !== 255) onCheck?.(null);
}

/** `sh`'s exit code when the program it is told to run is not there. */
export const NO_PROGRAM = 127;

/**
 * The answer of a script that runs the engine's program on a box that has none: `sh` (or the
 * person's login shell) found no program to run, and said so by its code alone.
 */
export function noProgram(answer: Answer): boolean {
  return isWhole(answer) && answer.code === NO_PROGRAM;
}
