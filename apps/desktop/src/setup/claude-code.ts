// Claude Code on this Mac (#1657): whether the person's own Claude Code is installed and signed in
// to a Claude plan, for a bot on the gateway this Mac runs. The program is looked for only where it
// is installed (Anthropic's native installer, Homebrew, a user npm folder), and only whether a file
// is there and may be run is asked of the file system: Claude Code's own files, its sign-in and the
// Keychain are never read. It is asked two things through a program runner of its own, whose check
// (`claudeCodeRequestCheck`) lets it run those two and nothing else, as this account, in an empty
// folder the app owns, with an environment named in full: its version, and `auth status --json`.
// Its error output is dropped by the runner; of its answers only `ClaudeCodeCheck` is kept.
//
// A place on the list may be a link (the native installer's `~/.local/bin/claude` points at a file
// named for its version). The link is resolved, and its target runs only when it is where one of
// Claude Code's own installers puts it (`trustedClaudeCode`); it is that target that is run, never
// the link. A link to anything else is no install.

import {
  readClaudeAuthStatus,
  readClaudeVersion,
  type ClaudeCodeCheck,
  type ClaudeCodeStatus,
} from "@clawtrate/core";
import type { spawn as nodeSpawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Identify } from "../../../../tools/dev-gateway/src/state-guard.ts";
import {
  ProgramRunner,
  type ProgramRequest,
  type ProgramResult,
  type RunProgram,
} from "./programs.ts";

/** Where Claude Code is installed, in the order it is looked for. */
export const claudeCodeCandidates = (home: string): string[] => [
  join(home, ".local/bin/claude"),
  "/opt/homebrew/bin/claude",
  "/usr/local/bin/claude",
  join(home, ".npm-global/bin/claude"),
];

/** Claude Code's two questions: its version, and whether it is signed in. */
const QUESTIONS: ReadonlyArray<readonly string[]> = [["--version"], ["auth", "status", "--json"]];
/** The variables the two questions are run with: named in full, never the app's own. */
const ENV_KEYS = new Set(["HOME", "LANG", "NO_COLOR", "PATH"]);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** A control character, which a process environment or a file name can't carry well. */
const control = (char: string) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;

/** Whether a request is one of Claude Code's two questions, by its arguments. */
export const isClaudeCodeQuestion = (args: readonly string[]): boolean =>
  QUESTIONS.some((question) => same(args, question));

/** A version folder's or file's name, as the installers write it. */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;
const PREFIXES = ["/opt/homebrew", "/usr/local"];
/** Homebrew's two casks of Claude Code: the stable channel and `@latest`, each in its own folder. */
const CASKS = ["claude-code", "claude-code@latest"];
/** npm's package: its native binary since 2.1.113, its script before. */
const NPM_TARGETS = ["bin/claude.exe", "cli.js"];

/**
 * Whether `target`, a place on the list resolved through its links, is a Claude Code its own
 * installers put there: a file named `claude` at one of the places (`places`, resolved) itself; the
 * native installer's `~/.local/share/claude/versions/<version>`; Homebrew's casks,
 * `<prefix>/Caskroom/claude-code/<version>/claude` and `<prefix>/Caskroom/claude-code@latest/
 * <version>/claude`; or npm's global package, `<prefix>/lib/node_modules/@anthropic-ai/claude-code/`
 * `bin/claude.exe` (2.1.113 on) or `cli.js` (before), with Homebrew's prefixes or `~/.npm-global`.
 * `home` is resolved too.
 */
export function trustedClaudeCode(
  home: string,
  target: string,
  places: readonly string[] = claudeCodeCandidates(home),
): boolean {
  if (!isAbsolute(target) || target.split("/").includes("..")) return false;
  if (places.includes(target)) return basename(target) === "claude";
  const native = join(home, ".local/share/claude/versions");
  if (dirname(target) === native) return VERSION.test(basename(target));
  for (const prefix of PREFIXES)
    for (const cask of CASKS)
      if (
        dirname(dirname(target)) === join(prefix, "Caskroom", cask) &&
        basename(target) === "claude" &&
        VERSION.test(basename(dirname(target)))
      )
        return true;
  return [...PREFIXES, join(home, ".npm-global")].some((prefix) =>
    NPM_TARGETS.some(
      (file) => target === join(prefix, "lib/node_modules/@anthropic-ai/claude-code", file),
    ),
  );
}

/**
 * The check of Claude Code's own runner, for the person whose home is `home` and the questions run
 * in `folder`: a Claude Code its own installers put where it is (`trustedClaudeCode`), asked one of
 * its two questions, with only the variables above, in exactly that folder, which is the app's own
 * and empty, never the person's home or a project. Nothing else of it is ever run: never a sign-in,
 * a prompt or an update. It throws before anything starts.
 */
export const claudeCodeRequestCheck =
  (folder: string, home: string, places: readonly string[] = claudeCodeCandidates(home)) =>
  (request: ProgramRequest): void => {
    if (!isClaudeCodeQuestion(request.args) || !trustedClaudeCode(home, request.program, places))
      throw new Error("refusing a command Claude Code's check doesn't run");
    for (const [key, value] of Object.entries(request.env))
      if (!ENV_KEYS.has(key) || value.length > 4096 || [...value].some(control))
        throw new Error("refusing an environment variable Claude Code's check doesn't pass");
    if (!isAbsolute(folder) || request.cwd !== folder)
      throw new Error("refusing a program outside Claude Code's check's own folder");
  };

/** The system's own folders: what every question's `PATH` has. */
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/** Homebrew's folders, Apple silicon's and Intel's: where an npm install's `node` usually is. */
const HOMEBREW_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * The `PATH` Claude Code at `place`, resolved to `target`, is asked with: the folder of the place on
 * the list and the folder of the file it resolves to, then Homebrew's, then the system's own. A
 * Claude Code installed with npm starts with `env node`, which finds the `node` installed beside it,
 * or Homebrew's when the install is under another prefix (`~/.npm-global`); nothing else of the
 * app's own `PATH` is passed.
 */
export const pathFor = (place: string, target: string): string =>
  [...new Set([dirname(place), dirname(target), ...HOMEBREW_PATH, ...SYSTEM_PATH])].join(":");

/** A path resolved through its links, or null when it doesn't resolve. */
async function resolved(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** A place as its folder resolves: where the place itself is, whatever it links to. */
async function placeAt(place: string): Promise<string> {
  const folder = await resolved(dirname(place));
  return folder === null ? place : join(folder, basename(place));
}

/** How long each question may take, and the most it may answer. */
export const CLAUDE_CODE_TIMEOUT_MS = 10_000;
export const CLAUDE_CODE_MAX_BYTES = 16_384;

/** Which of two installs' answers says more, when neither is signed in to a plan. */
const RANK: Record<ClaudeCodeStatus, number> = {
  plan: 5,
  other: 4,
  "signed-out": 3,
  unknown: 2,
  "not-found": 1,
  unavailable: 0,
};

const whole = (result: ProgramResult) =>
  !result.timedOut && !result.tooLarge && !result.failed && !result.cut;

/**
 * Asks each installed Claude Code in turn, and answers for the first signed in to a plan; when
 * none is, for the install whose answer says most. `runnable` says whether a path is a file this
 * account may run, following its links.
 */
export async function checkClaudeCode(options: {
  home: string;
  /** The empty folder the app owns that the questions run in; made when it is missing. */
  folder: string;
  run: RunProgram;
  runnable: (path: string) => Promise<boolean>;
  lang?: string | undefined;
  /** The places looked at, in order; by default where Claude Code's installers put it. */
  places?: readonly string[];
}): Promise<ClaudeCodeCheck> {
  const { home, folder, run } = options;
  const places = options.places ?? claudeCodeCandidates(home);
  // The home and the places as their folders resolve, so a target is compared with where it is.
  const realHome = (await resolved(home)) ?? home;
  const realPlaces = await Promise.all(places.map(placeAt));
  let best: ClaudeCodeCheck = { status: "not-found", version: null, plan: null };
  for (const place of places) {
    // The file the place resolves to is the one run, and only one an installer put there.
    const program = await resolved(place);
    if (program === null || !trustedClaudeCode(realHome, program, realPlaces)) continue;
    if (!(await options.runnable(program))) continue;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    // Named in full: no variable of this process's (a key, a config folder) reaches it.
    const env = {
      HOME: home,
      LANG: options.lang ?? "en_US.UTF-8",
      NO_COLOR: "1",
      PATH: pathFor(place, program),
    };
    const ask = (args: string[]) =>
      run({
        program,
        args,
        env,
        cwd: folder,
        timeoutMs: CLAUDE_CODE_TIMEOUT_MS,
        maxBytes: CLAUDE_CODE_MAX_BYTES,
      });
    const version = await ask(["--version"]);
    const auth = await ask(["auth", "status", "--json"]);
    // Signed out, it exits with an error: its answer is read whatever the code, if it ended whole.
    const read = whole(auth)
      ? readClaudeAuthStatus(auth.stdout)
      : { status: "unknown" as const, plan: null };
    const check: ClaudeCodeCheck = {
      status: read.status,
      version: whole(version) && version.exitCode === 0 ? readClaudeVersion(version.stdout) : null,
      plan: read.plan,
    };
    if (check.status === "plan") return check;
    if (RANK[check.status] > RANK[best.status]) best = check;
  }
  return best;
}

/**
 * How Claude Code's runner tells a program it started is still its own, without starting anything
 * to ask (setup's runner asks `ps`): the runner keeps a group only until its leader's own handle
 * reports the exit, which is when the leader is reaped, so a group still kept can't have had its id
 * reused, and only the two questions ever start.
 */
export const byChildHandle: Identify = () => ({ state: "alive", identity: "spawned" });

/** What a question asked once Claude Code's questions were stopped is refused with. */
export const QUESTIONS_STOPPED = "Claude Code's questions were stopped, so this one wasn't asked.";

/**
 * Claude Code's questions on their own runner, stopped as a whole at quit: once stopped, no
 * question starts (a check between its two goes no further), and the stop resolves only once every
 * program the runner started, and its group, has ended.
 */
export class ClaudeCodeQuestions {
  private stopped = false;
  private readonly runner: Pick<ProgramRunner, "run" | "stopAllAndWait" | "running" | "groupsLeft">;

  constructor(runner: Pick<ProgramRunner, "run" | "stopAllAndWait" | "running" | "groupsLeft">) {
    this.runner = runner;
  }

  run: RunProgram = (request) =>
    this.stopped ? Promise.reject(new Error(QUESTIONS_STOPPED)) : this.runner.run(request);

  /** Programs it started that are still running, or whose groups still have members. */
  left(): number {
    return this.runner.running().length + this.runner.groupsLeft();
  }

  /** From now on no question starts. */
  stop(): void {
    this.stopped = true;
  }

  /** Stops them all: none starts after, and it resolves once every one started has ended. */
  stopAndWait(): Promise<void> {
    this.stop();
    return this.runner.stopAllAndWait();
  }
}

/**
 * Claude Code's questions on a runner of their own, which lets only them run (`claudeCodeRequestCheck`),
 * in `folder`, and starts nothing else: no `ps` after each (`byChildHandle`).
 */
export const claudeCodeQuestions = (
  folder: string,
  home: string,
  spawn?: typeof nodeSpawn,
): ClaudeCodeQuestions =>
  new ClaudeCodeQuestions(
    new ProgramRunner({
      check: claudeCodeRequestCheck(folder, home),
      identify: byChildHandle,
      ...(spawn ? { spawn } : {}),
    }),
  );

/** A file this account may run, following its links: only that is asked, nothing of it is read. */
export async function runnableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
