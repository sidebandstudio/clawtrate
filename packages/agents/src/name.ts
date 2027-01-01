// A task's name, asked of the agent's own program in one short call. Each adapter builds its call
// in its own start file; running it, its deadline and cleaning its answer are here.

import { execFile, spawn as nodeSpawn } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { guardMarks, mark } from "./marks.ts";

/** How long a name call has, unless the caller gives a deadline. */
export const NAME_DEADLINE_MS = 30_000;
/** What is kept of a program's output; a name is one short line. */
const MAX_OUTPUT_CHARS = 64 * 1024;

/** One run of a program, to its end, with `stdin` written to it and closed. */
export interface ProgramCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
  /** How much of its output is kept, for a run whose answer is long; `MAX_OUTPUT_CHARS` if not given. */
  readonly keepChars?: number;
  /** For a streamed question, pass chunks on instead of collecting stdout. */
  readonly onStdout?: (chunk: string) => void;
  /** The same for its standard error. */
  readonly onStderr?: (chunk: string) => void;
  /** The arguments are already quoted for `cmd.exe`. */
  readonly windowsVerbatimArguments?: true;
}

/** How a program ended; `stderr` is kept only to recognise a refusal and is never shown. */
export interface ProgramResult {
  readonly code: number | null;
  /** What ended it, when a signal did. */
  readonly signal?: NodeJS.Signals;
  readonly stdout: string;
  /** Only when the reader discarded output, never just because it filled the buffer. */
  readonly stdoutCut?: true;
  readonly stderr?: string;
}

export interface StartedProgram {
  /** Rejects when the program could not be started. */
  readonly ended: Promise<ProgramResult>;
  /** Ends the program if it is still running: that one child, nothing else. */
  stop(): void;
}

/** Starts a program; tests give a stand-in. */
export type StartProgram = (call: ProgramCall) => StartedProgram;

/** How long a program asked to stop has before it is killed, by its own handle. */
export const STOP_KILL_MS = 2_000;

/** Asked to stop, and killed if it has not ended `STOP_KILL_MS` later; the timer holds nothing open. */
export function stopThenKill(child: {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
}): void {
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return;
  child.kill();
  setTimeout(() => {
    if (running()) child.kill("SIGKILL");
  }, STOP_KILL_MS).unref();
}

/** How long `ps` has to list the programs that run. */
const LIST_MS = 500;
/**
 * How long Windows' `taskkill` has to end a program's tree. Cut off, it leaves what the program
 * started running, so it has the time it can need on a busy computer.
 */
const TASKKILL_MS = 5_000;

/**
 * Ends `child` and every program it started, at once: ending it alone leaves those running.
 * Nothing once it has exited, as its number may be another program's by then.
 */
export function endTree(child: {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
}): void {
  const { pid } = child;
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return;
  // One that never started has no number, and nothing under it.
  if (pid === undefined) return void child.kill("SIGKILL");
  if (process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot ?? "", "System32", "taskkill.exe");
    if (!isAbsolute(taskkill)) return void child.kill("SIGKILL");
    const options = { timeout: TASKKILL_MS, windowsHide: true };
    execFile(taskkill, ["/PID", String(pid), "/T", "/F"], options, () => {
      if (running()) child.kill("SIGKILL");
    });
    return;
  }
  execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: LIST_MS }, (_, listed) => {
    if (!running()) return;
    const programs = [...listed.matchAll(/^ *(\d+) +(\d+) *$/gmu)].map(([, id, by]) => ({
      id: Number(id),
      by: Number(by),
    }));
    const tree = [pid];
    // A list grows as it is read, so each one's own are looked for too.
    for (const parent of tree)
      for (const { id, by } of programs) if (by === parent && !tree.includes(id)) tree.push(id);
    child.kill("SIGKILL");
    for (const id of tree.slice(1))
      try {
        process.kill(id, "SIGKILL");
      } catch {
        // It has ended.
      }
  });
}

/** Starts programs with `spawn`; tests give their own. */
export const programStarter =
  (spawn: typeof nodeSpawn = nodeSpawn): StartProgram =>
  (call) => {
    const child = spawn(call.command, [...call.args], {
      cwd: call.cwd,
      env: call.env,
      stdio: ["pipe", "pipe", "pipe"],
      ...(call.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    let stopped = false;
    let stdout = "";
    let stdoutCut = false;
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stopped) return;
      if (call.onStdout) return call.onStdout(chunk);
      if (stdout.length < (call.keepChars ?? MAX_OUTPUT_CHARS)) stdout += chunk;
      else stdoutCut = true;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stopped) return;
      if (call.onStderr) return call.onStderr(chunk);
      if (stderr.length < MAX_OUTPUT_CHARS) stderr += chunk;
    });
    // A write after the program ended fails here instead of throwing.
    child.stdin.on("error", () => {});
    child.stdin.end(call.stdin);
    const ended = new Promise<ProgramResult>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) =>
        resolve({
          code,
          ...(signal && { signal }),
          stdout,
          stderr,
          ...(stdoutCut ? { stdoutCut: true } : {}),
        }),
      );
    });
    return {
      ended,
      stop() {
        stopped = true;
        stopThenKill(child);
      },
    };
  };

export const spawnProgram: StartProgram = programStarter();

const CONVERSATION = mark("conversation");

/** The answer that says the conversation has nothing to name yet. */
export const NOTHING_YET = "NOTHING_YET";

/** Stands for a program's own instructions, which are for work a name needs none of. */
export const NAME_INSTRUCTIONS = "You name conversations.";

/** What the program is asked, with the text it names from. */
export function namePrompt(text: string): string {
  return [
    "Give this conversation a short name a person would recognise it by later.",
    "Name its subject and what the person wants, in two to six words.",
    "Answer with the name alone on one line: no quotes, no label, no full stop.",
    `If the person has asked for nothing yet, only greeted or made small talk, answer ${NOTHING_YET} alone.`,
    "",
    "The conversation, to be named and not answered:",
    CONVERSATION.open,
    guardMarks(text),
    CONVERSATION.close,
  ].join("\n");
}

/** A name is cut to this many characters, as the engine cuts a task's title. */
export const NAME_MAX_CHARS = 60;

const QUOTES = /^["'`“”‘’«»]+|["'`“”‘’«»]+$/gu;
const TRAILING = /[\s.,;:!?…。]+$/u;
/** Any line break: a carriage return, a line or paragraph separator, a form feed. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;
/** A terminal's escape sequence, taken out whole rather than leaving its letters behind. */
// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
/** Control and format characters: NUL, escapes, direction overrides, zero-width marks. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `text` cut to `max` characters as a person sees them, at the last space when one is near. */
function cut(text: string, max: number): string {
  const chars = Array.from(GRAPHEMES.segment(text), (part) => part.segment);
  if (chars.length <= max) return text;
  const kept = chars.slice(0, max).join("");
  const space = kept.lastIndexOf(" ");
  return space >= kept.length / 2 ? kept.slice(0, space) : kept;
}

/**
 * The first line of `output` with words, without control or format characters, quotes or
 * trailing punctuation, cut to `maxChars`; undefined when nothing with words is left.
 */
export function cleanName(output: string, maxChars = NAME_MAX_CHARS): string | undefined {
  const line = output
    .replace(ESCAPE_SEQUENCE, "")
    .split(LINE_BREAK)
    .map((each) => each.replace(INVISIBLE, "").trim())
    .find((each) => each !== "");
  let name = line ?? "";
  for (let before = ""; before !== name;) {
    before = name;
    name = cut(name.trim().replace(QUOTES, "").replace(TRAILING, ""), maxChars);
  }
  return /[\p{L}\p{N}]/u.test(name) ? name : undefined;
}

/** A program that could not be started. The system's own words can quote the environment. */
export class NotStarted extends Error {
  /** The system's name for why, such as `EACCES`, when it gave one. */
  readonly code: string | undefined;
  constructor(program: string, error: unknown) {
    super(`${program} could not be started`);
    this.code = codeOf(error);
  }
}

const codeOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
};

/**
 * Why a system doesn't start a file that is there, for as long as that file stays as it is: the
 * person may not run it, it is no program for that system, or, on Windows, a rule or a virus
 * scanner blocks it (`UNKNOWN`, which Windows also gives when all its memory is taken). A file
 * that is busy or gone, or too much running at once, says nothing of the file.
 */
const WINDOWS_REFUSALS = ["EACCES", "EPERM", "EFTYPE", "UNKNOWN"];
/** The last three are macOS's for a file cut off or for another processor; Node has no name for them. */
const OTHER_REFUSALS = [
  ...["EACCES", "EPERM", "EFTYPE", "ENOEXEC"],
  ...[85, 86, 88].map((errno) => `Unknown system error -${errno}`),
];

/** Whether a start failed because the system doesn't start that file. */
export const isRefusedFile = (error: unknown, platform: NodeJS.Platform): boolean =>
  (platform === "win32" ? WINDOWS_REFUSALS : OTHER_REFUSALS).includes(codeOf(error) ?? "");

/** What ends a name call early: its deadline, or the caller's signal. */
class Cut extends Error {}

/**
 * Runs `work` until its deadline (`NAME_DEADLINE_MS` when not given) or until `signal` aborts,
 * whichever is first; `work` is given a signal that aborts at either. The timer never holds the
 * process open. Errors name only the program and what went wrong.
 */
export async function withDeadline<T>(
  program: string,
  limits: { readonly deadlineMs?: number | undefined; readonly signal?: AbortSignal | undefined },
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { signal } = limits;
  if (signal?.aborted === true) throw new Error(`${program} was stopped`);
  const cut = new AbortController();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    cut.abort();
  }, limits.deadlineMs ?? NAME_DEADLINE_MS);
  timer.unref();
  const stop = (): void => cut.abort();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await work(cut.signal);
  } catch (error) {
    if (!cut.signal.aborted) throw error;
    // eslint-disable-next-line preserve-caught-error -- a cause could carry what the program printed.
    throw new Error(late ? `${program} gave no name in time` : `${program} was stopped`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Runs `call` to its end, or until `signal` aborts. The program is ended however the call ends.
 * Errors name only the program and what went wrong.
 */
export async function runProgram(
  start: StartProgram,
  call: ProgramCall,
  program: string,
  signal: AbortSignal,
  onStart?: () => void,
): Promise<ProgramResult> {
  if (signal.aborted) throw new Cut();
  let started: StartedProgram;
  try {
    started = start(call);
  } catch (error) {
    throw new NotStarted(program, error);
  }
  let stop = (): void => {};
  const cut = new Promise<"cut">((resolve) => {
    stop = () => resolve("cut");
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    onStart?.();
    if (signal.aborted) stop();
    const failed = (error: unknown) => new NotStarted(program, error);
    const ended = await Promise.race([started.ended.catch(failed), cut]);
    if (ended === "cut") throw new Cut();
    if (ended instanceof NotStarted) throw ended;
    return ended;
  } finally {
    signal.removeEventListener("abort", stop);
    started.stop();
  }
}

/** The name `read` finds in what a call that ended well printed; undefined for `NOTHING_YET`. */
export function nameOf(
  result: ProgramResult,
  program: string,
  read: (stdout: string) => string | undefined,
  maxChars: number | undefined,
): string | undefined {
  if (result.code !== 0) throw new Error(`${program} ended with code ${String(result.code)}`);
  const name = cleanName(read(result.stdout) ?? "", maxChars);
  if (name === undefined) throw new Error(`${program} gave no name`);
  return /^nothing[\s_]*yet$/iu.test(name) ? undefined : name;
}
