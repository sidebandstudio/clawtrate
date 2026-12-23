// Whether the administrator's Terminal can confirm who owns this computer: only where `sudo` asks
// for a password. It is asked without ever asking for one: `-n` never prompts, `-k` takes no
// password remembered from before, standard input is closed at once, and the wait is short.
import { execFile } from "node:child_process";
import type { TerminalWay, ToldWay } from "./mark.ts";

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

/** What `dseditgroup` ends with for a user it found, who isn't in the group. */
const NOT_A_MEMBER = 67;

/**
 * Whether `user` is one of this Mac's administrators, by their group: `false` only where the system
 * says it isn't, and `undefined` where it can't tell.
 */
export function administratorsGroup(
  user: string,
  run: RunFile = realRun,
): () => Promise<boolean | undefined> {
  return () =>
    new Promise((resolve) => {
      const args = ["-o", "checkmember", "-m", user, "admin"];
      const child = run("/usr/sbin/dseditgroup", args, (error) =>
        resolve(error === null ? true : error.code === NOT_A_MEMBER ? false : undefined),
      );
      child.stdin?.end();
    });
}

/** What a device that asks is told: `terminal`'s answer, and whether the account is known not to be an administrator. */
export const toldWay =
  (
    terminal: () => Promise<TerminalWay>,
    administrator: () => Promise<boolean | undefined>,
  ): (() => Promise<ToldWay>) =>
  async () => {
    const way = await terminal();
    return way === "yes" && (await administrator()) === false ? "not-administrator" : way;
  };

/**
 * `check` for all the devices that ask: one runs at a time, whoever asks meanwhile is given its
 * answer, and so is who asks within `SUDO_KEEP_MS` of it. One that failed isn't kept.
 */
export function sharedCheck(
  check: () => Promise<ToldWay>,
  now: () => number,
): () => Promise<ToldWay> {
  let running: Promise<ToldWay> | undefined;
  let kept: { way: ToldWay; until: number } | undefined;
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
