// A task's name, asked of the agent's own program in one short call. Each adapter builds its call
// in its own start file; running it, its deadline and cleaning its answer are here.

import { spawn } from "node:child_process";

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
  /** The arguments are already quoted for `cmd.exe`. */
  readonly windowsVerbatimArguments?: true;
}

export interface StartedProgram {
  /** Rejects when the program could not be started. */
  readonly ended: Promise<{ readonly code: number | null; readonly stdout: string }>;
  /** Ends the program if it is still running. */
  stop(): void;
}

/** Starts a program; tests give a stand-in. */
export type StartProgram = (call: ProgramCall) => StartedProgram;

export const spawnProgram: StartProgram = (call) => {
  const child = spawn(call.command, [...call.args], {
    cwd: call.cwd,
    env: call.env,
    stdio: ["pipe", "pipe", "ignore"],
    ...(call.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk;
  });
  // A write after the program ended fails here instead of throwing.
  child.stdin.on("error", () => {});
  child.stdin.end(call.stdin);
  const ended = new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
  });
  return {
    ended,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
};

/** What the program is asked, with the text it names from. */
export function namePrompt(text: string): string {
  return [
    "Give this conversation a short name a person would recognise it by later.",
    "Name its subject and what the person wants, in two to six words.",
    "Answer with the name alone on one line: no quotes, no label, no full stop.",
    "",
    "The conversation, to be named and not answered:",
    "<conversation>",
    text,
    "</conversation>",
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

/**
 * Runs `call` to its end or its deadline and gives the name `read` finds in what it printed. The
 * program is ended however the call ends. Errors name only the program and what went wrong.
 */
export async function runNameCall(
  start: StartProgram,
  call: ProgramCall,
  options: {
    readonly program: string;
    readonly deadlineMs: number | undefined;
    readonly read: (stdout: string) => string | undefined;
  },
): Promise<string> {
  const { program, read } = options;
  const deadlineMs = options.deadlineMs ?? NAME_DEADLINE_MS;
  let started: StartedProgram;
  try {
    started = start(call);
  } catch {
    // The start's own error can quote the environment.
    throw new Error(`${program} could not be started`);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(resolve, deadlineMs, "late")));
  try {
    const ended = await Promise.race([started.ended.catch(() => "failed" as const), late]);
    if (ended === "late") throw new Error(`${program} gave no name in time`);
    if (ended === "failed") throw new Error(`${program} could not be started`);
    if (ended.code !== 0) throw new Error(`${program} ended with code ${String(ended.code)}`);
    const name = cleanName(read(ended.stdout) ?? "");
    if (name === undefined) throw new Error(`${program} gave no name`);
    return name;
  } finally {
    clearTimeout(timer);
    started.stop();
  }
}
