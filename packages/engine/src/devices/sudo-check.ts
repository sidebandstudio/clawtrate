// Whether the administrator's Terminal can confirm who owns this computer: only where `sudo` asks
// for a password. It is asked without ever asking for one: `-n` never prompts, `-k` takes no
// password remembered from before, standard input is closed at once, and the wait is short.
import { execFile } from "node:child_process";
import type { TerminalWay } from "./mark.ts";

/** How long `sudo` has to say whether it needs a password. */
export const SUDO_CHECK_MS = 5000;

/** An answer is kept this long for the devices that ask next. */
export const SUDO_KEEP_MS = 30_000;

/** Runs `file` with `args`; `execFile` but for tests, which never run the real `sudo`. */
export type RunFile = (
  file: string,
  args: readonly string[],
  done: (error: (Error & { code?: unknown }) | null) => void,
) => { stdin?: { end(): void } | null };

const realRun: RunFile = (file, args, done) =>
  execFile(
    file,
    [...args],
    { timeout: SUDO_CHECK_MS, env: { PATH: "/usr/bin:/bin" }, windowsHide: true },
    (error) => done(error),
  );

/**
 * `yes` where `sudo` would ask this user for a password; `unconfirmable` where it would run without
 * one, where it can't be run, or where it doesn't answer in time.
 */
export function sudoTerminal(run: RunFile = realRun): () => Promise<TerminalWay> {
  return () =>
    new Promise((resolve) => {
      const child = run("/usr/bin/sudo", ["-n", "-k", "/usr/bin/true"], (error) => {
        // Exit 0: it ran with no password. No `sudo` at all, or one that was stopped: nobody can tell.
        const asks = error !== null && typeof error.code === "number" && error.code !== 0;
        resolve(asks ? "yes" : "unconfirmable");
      });
      child.stdin?.end();
    });
}

/**
 * `check` for all the devices that ask: one runs at a time, whoever asks meanwhile is given its
 * answer, and so is who asks within `SUDO_KEEP_MS` of it. One that failed isn't kept.
 */
export function sharedCheck(
  check: () => Promise<TerminalWay>,
  now: () => number,
): () => Promise<TerminalWay> {
  let running: Promise<TerminalWay> | undefined;
  let kept: { way: TerminalWay; until: number } | undefined;
  return () => {
    if (kept !== undefined && now() < kept.until) return Promise.resolve(kept.way);
    running ??= check()
      .then((way) => {
        kept = { way, until: now() + SUDO_KEEP_MS };
        return way;
      })
      .finally(() => (running = undefined));
    return running;
  };
}
