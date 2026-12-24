// The one place the engine starts T3 Code's command (#49): fixed arguments, no shell, a small
// clean environment, a time limit and a limit on what is read back. A message goes on standard
// input, never as an argument.
import { spawn } from "node:child_process";
import type { T3Found } from "./find.ts";

/** What one run of the command gave back. */
export interface T3Run {
  /** Its exit code; null when it was stopped (`timedOut`, `cut` or the call's end). */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** It ran past its time limit and was stopped. */
  readonly timedOut?: true;
  /** Its call ended first, as when the run is stopped, and it was stopped. */
  readonly aborted?: true;
  /** It wrote more than the engine reads and was stopped. */
  readonly cut?: true;
  /** It could not be started at all. */
  readonly notStarted?: true;
}

/** How long one run may take, at most. */
export const T3_RUN_MS = 60_000;
/** The most of its output the engine reads; past it, the run is stopped. */
export const T3_OUTPUT_BYTES = 2 * 1024 * 1024;
/** The most of its error output the engine reads: T3 Code writes one line there. */
const T3_ERROR_BYTES = 16 * 1024;
/** How long a run asked to stop has before it is killed. */
const KILL_AFTER_MS = 2_000;

/**
 * The environment the command runs with: only what it needs to find the person's running T3 Code
 * and to run. The app's copy runs as Node, as the app's own launcher runs it.
 */
export function t3Env(
  found: T3Found,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const kept: Record<string, string> = { NO_COLOR: "1" };
  for (const key of ["HOME", "PATH", "TMPDIR", "LANG"]) {
    const value = env[key];
    if (value !== undefined && value !== "") kept[key] = value;
  }
  if (found.kind === "app") kept.ELECTRON_RUN_AS_NODE = "1";
  return kept;
}

/** The program and its first arguments: the command, or the app's executable with its entry. */
const programOf = (found: T3Found): [string, string[]] =>
  found.kind === "command" ? [found.file, []] : [found.executable, [found.entry]];

/**
 * Runs the command once with `args`, `stdin` written to it and closed. Never through a shell.
 * Stopped at `ms`, when its output passes `T3_OUTPUT_BYTES`, or when `signal` aborts.
 */
export function runT3(
  found: T3Found,
  args: readonly string[],
  options: {
    readonly env: Readonly<Record<string, string | undefined>>;
    /** Where it runs: the person's home, so nothing it reads is the engine's own folder. */
    readonly cwd?: string;
    readonly stdin?: string;
    readonly signal?: AbortSignal;
    readonly ms?: number;
  },
): Promise<T3Run> {
  const [file, first] = programOf(found);
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...first, ...args], {
        env: t3Env(found, options.env),
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
    } catch {
      return resolve({ code: null, stdout: "", stderr: "", notStarted: true });
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let timedOut = false;
    let cut = false;
    let killer: NodeJS.Timeout | undefined;
    const stop = () => {
      child.kill("SIGTERM");
      killer ??= setTimeout(() => child.kill("SIGKILL"), KILL_AFTER_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.ms ?? T3_RUN_MS);
    const aborted = () => stop();
    options.signal?.addEventListener("abort", aborted, { once: true });
    if (options.signal?.aborted) stop();
    child.stdout!.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > T3_OUTPUT_BYTES) {
        cut = true;
        return stop();
      }
      out.push(chunk);
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      if (errBytes >= T3_ERROR_BYTES) return;
      errBytes += chunk.length;
      err.push(chunk);
    });
    // A command that exits before it reads its input closes the pipe under the write.
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(options.stdin ?? "");
    let started = true;
    child.on("error", () => {
      started = false;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killer) clearTimeout(killer);
      options.signal?.removeEventListener("abort", aborted);
      const stderr = Buffer.concat(err).toString("utf8").slice(0, T3_ERROR_BYTES);
      resolve({
        code: timedOut || cut ? null : code,
        stdout: cut ? "" : Buffer.concat(out).toString("utf8"),
        stderr,
        ...(timedOut && { timedOut: true as const }),
        ...(code !== 0 && options.signal?.aborted === true && { aborted: true as const }),
        ...(cut && { cut: true as const }),
        ...(!started && { notStarted: true as const }),
      });
    });
  });
}
