// The line a person runs to mark this device as theirs on another computer (`pair --mine` in the
// administrator's Terminal there). The app builds it whole, from one fixed pattern: the engine gives
// at most its program's path, checked here, and the name is the one this package dials.
import type { AdministratorStep } from "./administrator.ts";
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

/** The question `pair --mine` asks first (`MARK_WORDS.typeCode` of the engine). */
export const MARK_CODE_QUESTION = "Type the code Clawtrate shows: ";

/** What to mark, as the engine there said it to this device alone. */
export interface MarkAsked {
  program: string;
  code: string;
  deviceId: string;
  deviceName: string;
  /** The person was told that sending email turns off. */
  toldSends: boolean;
}

/** `unknown`: the yes went, and nothing came back. */
export type MarkAnswer = "marked" | "unknown";

/** The one value of a line that is `{ [key]: value }` and nothing else. */
function said(line: string): [string, unknown] | null {
  try {
    const read: unknown = JSON.parse(line);
    if (typeof read !== "object" || read === null || Array.isArray(read)) return null;
    const [entry, ...more] = Object.entries(read);
    return entry !== undefined && more.length === 0 ? entry : null;
  } catch {
    return null;
  }
}

/**
 * `pair --mine` as a step (`administrator.ts`): the code with the device it is for, then a yes only
 * when the engine names exactly that device. Null when the program isn't what the app takes.
 */
export function markStep(asked: MarkAsked): AdministratorStep<MarkAnswer> | null {
  if (!isEngineProgram(asked.program)) return null;
  /** Whether a line names exactly the device this is for, and nothing the person wasn't told. */
  const isAsked = ([key, value]: [string, unknown]) => {
    const device = (typeof value === "object" ? value : null) as Record<string, unknown> | null;
    return (
      key === "device" &&
      device?.id === asked.deviceId &&
      device.name === asked.deviceName &&
      (device.sends === false || asked.toldSends)
    );
  };
  const given = { code: asked.code, device: asked.deviceId };
  let gave = false;
  let sent = false;
  let answer: MarkAnswer | null = null;
  return {
    words: [asked.program, "pair", "--mine"],
    opens: MARK_CODE_QUESTION,
    hears(lines) {
      if (!gave) {
        gave = true;
        return { send: `${JSON.stringify(given)}\n` };
      }
      const [first, last] = lines.map(said).filter((each) => each !== null);
      if (!sent) {
        if (first === undefined) return {};
        if (!isAsked(first)) return { end: true };
        sent = true;
        answer = "unknown";
        return { send: `${JSON.stringify({ yes: true })}\n` };
      }
      if (last === undefined) return {};
      if (last[0] === "marked" && last[1] === true) answer = "marked";
      else if (last[0] === "end") answer = null;
      return { end: true };
    },
    get sent() {
      return sent;
    },
    answer: () => answer,
  };
}
