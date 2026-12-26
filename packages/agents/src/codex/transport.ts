// One JSON object a line over a child process's standard input and output.

import { type ChildProcessByStdio, spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { endTree, stopThenKill } from "../name.ts";
import type { AgentTransport, ProgramExit } from "../transport.ts";
import type { CodexLaunch } from "./launch.ts";

/** The running program: its frames, and a way to end it. */
export interface CodexProcess {
  readonly transport: AgentTransport;
  stop(): void;
  /**
   * Lets it end by itself: its input closes once `done` settles, as a program that ends at that
   * could leave what it is still ending. It has `LEAVE_MS` in all, and `INPUT_CLOSED_MS` after its
   * input closed; then it is ended with every program it started.
   */
  leave?(done?: Promise<unknown>): void;
  /** Each JSON line of its error output, for a launch that has it read (`CodexLaunch.traces`). */
  onTrace?(listener: (line: unknown) => void): void;
}

/**
 * Whether an exit `spawnCodex` reported is the child's own end, seen as its `exit` event (a
 * success, a stop, or a code or signal), and not a failure only of the transport (its `error`
 * event, as a kill or a start that failed, reported with the message alone): after that, the
 * child may still be running.
 */
export const childEnded = (exit: ProgramExit): boolean =>
  exit.status !== "error" || (typeof exit.error === "object" && exit.error !== null);

/**
 * Resolves once `process` itself has ended, whenever that is. A failure only of its transport (a
 * kill that failed) proves no end: then this never resolves, and the wait's bound decides.
 */
export function exitOf(process: CodexProcess): Promise<true> {
  return new Promise((resolve) => {
    let heard = false;
    const off = process.transport.onExit((exit) => {
      if (!childEnded(exit)) return;
      heard = true;
      resolve(true);
    });
    // Heard at once (it had already ended): nothing more to hear.
    if (heard) off();
  });
}

/**
 * The longest line read from the program, in characters; past it, the program is ended. A line is
 * one frame, and a frame carries whole pictures: one tool's result with a dozen screenshots in it
 * runs to about 30 MB. This is more than eight times that, and half the longest string Node can
 * hold, so joining a line never fails.
 */
export const MAX_LINE_CHARS = 256 * 1024 * 1024;

/** The longest line of the program's error output read, in characters. */
const MAX_TRACE_CHARS = 64 * 1024;

/**
 * How long the end of a program that ended by itself waits, after its exit, for its output to
 * close. Its output is read within a millisecond of its exit: only a program it started that holds
 * the pipe open, which may never close it, keeps it open longer.
 */
export const OUTPUT_CLOSE_WAIT_MS = 2_000;

/** How long a program that is let go has to end by itself (`CodexProcess.leave`). */
export const LEAVE_MS = 2_000;
/** How long of that it has at most once its input has closed. */
const INPUT_CLOSED_MS = 1_000;

export function spawnCodex(launch: CodexLaunch, spawn: typeof nodeSpawn = nodeSpawn): CodexProcess {
  const child = spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    env: launch.env,
    stdio: ["pipe", "pipe", launch.traces ? "pipe" : "ignore"],
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  }) as ChildProcessByStdio<Writable, Readable, Readable | null>;
  const frameListeners = new Set<(frame: unknown) => void>();
  const traceListeners = new Set<(line: unknown) => void>();
  const exitListeners = new Set<(exit: ProgramExit) => void>();
  let exited: ProgramExit | null = null;
  let stopped = false;
  /** The program sent a line past `MAX_LINE_CHARS`, and is being ended for it. */
  let tooLong = false;
  /** The child's own exit, once it has come; its end is reported when its output has been read. */
  let ended: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let closeWait: ReturnType<typeof setTimeout> | undefined;

  const exit = (result: ProgramExit) => {
    if (exited) return;
    exited = result;
    for (const listener of [...exitListeners]) guarded(() => listener(result));
  };
  const reportEnd = () => {
    if (!ended || exited) return;
    clearTimeout(closeWait);
    const { code, signal } = ended;
    if (stopped) exit({ status: "cancelled" });
    else if (tooLong) exit({ status: "error", error: { code, signal }, lineTooLong: true });
    else if (code === 0) exit({ status: "success" });
    else exit({ status: "error", error: { code, signal } });
  };
  child.on("error", (error) => exit({ status: "error", error: error.message }));
  child.on("exit", (code, signal) => {
    ended = { code, signal };
    // Nothing more it wrote is wanted after a stop, or after a line too long.
    if (stopped || tooLong) return reportEnd();
    // Its own end is reported once everything it wrote has been read, when its output closes
    // ("close"); a program it started may hold that open, so not for longer than the wait.
    closeWait = setTimeout(
      // After a busy spell this can run before the output waiting to be read: that is read first.
      () =>
        setImmediate(() => {
          if (exited) return;
          console.warn(
            `${launch.command} exited, but its output was still open ${OUTPUT_CLOSE_WAIT_MS} ms later, probably held by a program it started: its end is reported without waiting longer`,
          );
          child.stdout.destroy();
          reportEnd();
        }),
      OUTPUT_CLOSE_WAIT_MS,
    );
  });
  child.on("close", reportEnd);
  // A write after the program ended fails here instead of throwing.
  child.stdin.on("error", () => {});

  const lineTooLong = () => {
    tooLong = true;
    pieces = [];
    held = 0;
    console.warn(
      `${launch.command} sent a line longer than ${MAX_LINE_CHARS} characters, more than the engine reads in one line: it is being ended`,
    );
    child.stdout.destroy();
    if (ended) reportEnd();
    else if (!stopped) stopThenKill(child);
  };
  const deliver = (text: string) => {
    const line = text.trim();
    if (line === "") return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    for (const listener of [...frameListeners]) guarded(() => listener(frame));
  };
  // The line being read, in pieces: a long line is joined once, when its end has come.
  let pieces: string[] = [];
  let held = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (tooLong) return;
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      if (held + end - start > MAX_LINE_CHARS) return lineTooLong();
      pieces.push(chunk.slice(start, end));
      const line = pieces.join("");
      pieces = [];
      held = 0;
      start = end + 1;
      deliver(line);
    }
    if (start === chunk.length) return;
    held += chunk.length - start;
    if (held > MAX_LINE_CHARS) return lineTooLong();
    pieces.push(chunk.slice(start));
  });

  // Codex's own lines are short: a longer one is let go, whatever it says.
  let trace = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (trace + chunk).split("\n");
    trace = lines.pop()!.slice(0, MAX_TRACE_CHARS);
    for (const line of lines) {
      if (!line.startsWith("{") || line.length > MAX_TRACE_CHARS) continue;
      guarded(() => {
        const said: unknown = JSON.parse(line);
        for (const listener of traceListeners) listener(said);
      });
    }
  });

  return {
    onTrace: (listener) => void traceListeners.add(listener),
    transport: {
      send(frame) {
        if (!exited) child.stdin.write(`${JSON.stringify(frame)}\n`);
      },
      onFrame(listener) {
        frameListeners.add(listener);
        return () => frameListeners.delete(listener);
      },
      onExit(listener) {
        exitListeners.add(listener);
        if (exited) guarded(() => listener(exited!));
        return () => exitListeners.delete(listener);
      },
    },
    leave(done = Promise.resolve()) {
      if (exited || stopped) return;
      if (ended) return reportEnd();
      stopped = true;
      const endWithin = (ms: number) => void setTimeout(() => endTree(child), ms).unref();
      endWithin(LEAVE_MS);
      const closeInput = () => {
        child.stdin.end();
        endWithin(INPUT_CLOSED_MS);
      };
      done.then(closeInput, closeInput);
    },
    stop() {
      if (exited || stopped) return;
      // Exited by itself, its output still being read: its own end is told now, as it would have
      // been at its exit, and nothing more it wrote is wanted.
      if (ended) return reportEnd();
      stopped = true;
      if (!tooLong) stopThenKill(child);
    },
  };
}

/** Nothing the program sends may throw out into the host. */
function guarded(deliver: () => void) {
  try {
    deliver();
  } catch {
    // The listener's own guard reports what it could not handle.
  }
}
