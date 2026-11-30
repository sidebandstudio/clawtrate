// When one of the check's own commands fails and nothing turns that into an outcome, the step
// ends with `unexpected-error`. The error then carries which command failed and how, as fixed
// ids and an exit status. Its own words stay on the runner.

/** The check's own commands, by id. */
export const COMMANDS = [
  "screencapture",
  "osascript",
  "launchctl",
  "label-reader",
  "save-command",
  "other",
] as const;
export type CommandId = (typeof COMMANDS)[number];

/** How a command failed. */
export const COMMAND_FAILURES = [
  "timed-out",
  "exit-status",
  "signal",
  "not-started",
  "other",
] as const;
export type CommandHow = (typeof COMMAND_FAILURES)[number];

export type FailedCommand = { command: CommandId; how: CommandHow; status: number | null };

/** A failed command of the check's own, with its error as the cause. */
export class CommandFailure extends Error {
  readonly failed: FailedCommand;
  constructor(failed: FailedCommand, cause: unknown) {
    super(`${failed.command} failed (${failed.how})`, { cause });
    this.failed = failed;
  }
}

/** How an `execFile` error says its command ended. */
export function howItFailed(error: unknown): { how: CommandHow; status: number | null } {
  const e = error as {
    killed?: unknown;
    signal?: unknown;
    code?: unknown;
    status?: unknown;
  } | null;
  if (!e || typeof e !== "object") return { how: "other", status: null };
  // execFile kills a command that runs past its `timeout` and marks it killed; execFileSync
  // says ETIMEDOUT.
  if (e.killed === true || e.code === "ETIMEDOUT") return { how: "timed-out", status: null };
  if (typeof e.code === "number") return { how: "exit-status", status: e.code };
  if (typeof e.status === "number") return { how: "exit-status", status: e.status };
  if (typeof e.signal === "string" && e.signal) return { how: "signal", status: null };
  // A command that could not start fails with a system code such as ENOENT or EACCES.
  if (typeof e.code === "string" && /^E[A-Z]+$/.test(e.code)) {
    return { how: "not-started", status: null };
  }
  return { how: "other", status: null };
}

/** Runs `work`; a failure comes back as a `CommandFailure` naming `command`. */
export async function tagged<T>(command: CommandId, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CommandFailure) throw error;
    throw new CommandFailure({ command, ...howItFailed(error) }, error);
  }
}

/** `tagged` for a command run synchronously. */
export function taggedSync<T>(command: CommandId, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new CommandFailure({ command, ...howItFailed(error) }, error);
  }
}

/** The failed command an error carries, through its causes; `other` when none. */
export function failedCommandOf(error: unknown): FailedCommand {
  for (let e = error, depth = 0; e && depth < 8; depth += 1) {
    if (e instanceof CommandFailure) return e.failed;
    e = (e as { cause?: unknown }).cause;
  }
  return { command: "other", how: "other", status: null };
}

/**
 * Reads the rail's label from a frame of the window. A frame that could not be taken, or a label
 * that could not be read, is no label this round, each noted once by a fixed id: the wait goes on
 * to its own deadline and its own outcome.
 */
export function connectionFrameReader(io: {
  capture: (bounds: string) => Promise<unknown>;
  read: () => Promise<string>;
  note: (id: "frame-capture-failed-once" | "label-reader-failed-once") => void;
  privately: (error: unknown) => void;
}) {
  let captureNoted = false;
  let readerNoted = false;
  return async (bounds: string): Promise<string> => {
    try {
      await io.capture(bounds);
    } catch (error) {
      io.privately(error);
      if (!captureNoted) io.note("frame-capture-failed-once");
      captureNoted = true;
      return "";
    }
    try {
      return await io.read();
    } catch {
      if (!readerNoted) io.note("label-reader-failed-once");
      readerNoted = true;
      return "";
    }
  };
}
