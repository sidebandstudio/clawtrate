// Whether Claude Code is installed and signed in, read from Claude Code's own commands. Nothing
// here signs in or reads a credential: `claude auth status --json` says only whether it is.
// Signed out on macOS, `security list-keychains` says only which keychains this session searches.

import { isRefusedFile } from "../name.ts";

export interface ClaudeCommandResult {
  readonly exitCode: number;
  /** What ended it, when a signal did. */
  readonly signal?: NodeJS.Signals;
  readonly stdout: string;
}

/**
 * Runs the program at `path` with these arguments to its end, or for `waitMs` when given, after
 * which it is ended. Rejects when it cannot be started or did not end in that time.
 */
export type RunClaudeCommand = (
  path: string,
  args: readonly string[],
  waitMs?: number,
) => Promise<ClaudeCommandResult>;

export interface ClaudeStatus {
  readonly installed: boolean;
  /**
   * It is there and doesn't start: the system doesn't start its file (`refused`), or it started
   * and ended with an error where it only had to say its version (`ended`).
   */
  readonly doesntStart?: "refused" | "ended";
  /** What `claude --version` printed first, such as `2.1.111`. */
  readonly version?: string;
  /**
   * Null when it could not be looked at: it did not start, ended badly with no answer, or answered
   * nothing usable. False only when it says it is signed out.
   */
  readonly signedIn: boolean | null;
  /** The plan's short name, one of `CLAUDE_PLANS`, when signed in to one. */
  readonly plan?: string;
  /**
   * Signed in with a Claude account, for which it named no paid plan. Not there for an API key, for a
   * plan this build doesn't know, nor from a version that says nothing of plans.
   */
  readonly noPlanNamed?: true;
  /** Signed in with the key that `apiKeyHelper` in its settings gives. */
  readonly byKeyHelper?: true;
  /**
   * With `signedIn` false, only on macOS: this session's keychain list has no login keychain, so
   * the program cannot reach the sign-in it keeps there, and the person may be signed in at the
   * screen.
   */
  readonly signedOutBecause?: "unreachable";
}

/** Prints this session's keychain search list. It reads no item and never asks a person anything. */
const KEYCHAIN_LIST_COMMAND = "/usr/bin/security";
const KEYCHAIN_LIST_ARGS: readonly string[] = ["list-keychains"];
/** How long the keychain list is waited for: a slow one says nothing and never costs the look. */
export const KEYCHAIN_LIST_WAIT_MS = 3000;
/** The longest keychain list read as a whole one; a longer answer says nothing. */
export const KEYCHAIN_LIST_MAX_CHARS = 4096;

/** The plans' short names Claude Code is known to report; any other is not passed on. */
export const CLAUDE_PLANS: readonly string[] = ["pro", "max", "team", "enterprise"];

/** What it says in place of a paid plan. Any other word is a plan this build doesn't know. */
const NO_PLAN: readonly unknown[] = [null, "free"];

/** The version in what `claude --version` printed: its first word. */
export const versionIn = (printed: string): string | undefined =>
  printed.trim().split(/\s+/)[0] || undefined;

/** The signals a program ends with by itself. Any other was sent to it, and says nothing of it. */
const CRASHES = ["SIGABRT", "SIGBUS", "SIGFPE", "SIGILL", "SIGSEGV", "SIGSYS", "SIGTRAP"];

/** Whether it ended with an error of its own. macOS kills one whose signature is broken. */
const brokeDown = ({ exitCode, signal }: ClaudeCommandResult, platform: NodeJS.Platform): boolean =>
  signal === undefined
    ? exitCode !== 0
    : CRASHES.includes(signal) || (signal === "SIGKILL" && platform === "darwin");

/** Asks the program sessions start, the path `findClaude` gives, so both describe the same one. */
export async function readClaudeStatus(
  claudePath: string,
  run: RunClaudeCommand,
  platform: NodeJS.Platform = process.platform,
): Promise<ClaudeStatus> {
  let doesntStart: ClaudeStatus["doesntStart"];
  const version = await run(claudePath, ["--version"]).catch((error: unknown) => {
    if (isRefusedFile(error, platform)) doesntStart = "refused";
    return null;
  });
  if (version !== null && brokeDown(version, platform)) doesntStart = "ended";
  if (version === null || version.exitCode !== 0)
    return { installed: false, ...(doesntStart && { doesntStart }), signedIn: null };
  const status = await run(claudePath, ["auth", "status", "--json"]).catch(() => null);
  const number = versionIn(version.stdout);
  const answer = status === null ? null : signedInAs(status);
  const list =
    answer === false && platform === "darwin"
      ? await run(KEYCHAIN_LIST_COMMAND, KEYCHAIN_LIST_ARGS, KEYCHAIN_LIST_WAIT_MS).catch(
          () => null,
        )
      : null;
  return {
    installed: true,
    ...(number ? { version: number } : {}),
    signedIn: answer === null ? null : answer !== false,
    ...(answer || {}),
    ...(list !== null && loginKeychainUnreachable(list) ? { signedOutBecause: "unreachable" } : {}),
  };
}

/**
 * True only when `security list-keychains` ended well, its whole answer is at most
 * `KEYCHAIN_LIST_MAX_CHARS` long and is one quoted path a line, and no path's last part starts
 * with `login.keychain`, in any case of letters. Anything else says nothing.
 */
export function loginKeychainUnreachable(list: ClaudeCommandResult): boolean {
  if (list.exitCode !== 0 || list.stdout.length > KEYCHAIN_LIST_MAX_CHARS) return false;
  const lines = list.stdout.split("\n").map((line) => line.trim());
  const paths = lines.filter((line) => line !== "").map((line) => /^"(\/[^"]*)"$/.exec(line)?.[1]);
  if (paths.length === 0) return false;
  return paths.every(
    (path) =>
      path !== undefined &&
      !path
        .slice(path.lastIndexOf("/") + 1)
        .toLowerCase()
        .startsWith("login.keychain"),
  );
}

/**
 * Signed in, with a known plan, or that it named no paid one, when through claude.ai, or by the
 * `apiKeyHelper` of its settings; false when the program says it is signed out, whatever its exit;
 * null for any other answer. Nothing else is read. What `authMethod` can be is in
 * https://code.claude.com/docs/en/cli-reference.
 */
function signedInAs(
  status: ClaudeCommandResult,
): Pick<ClaudeStatus, "plan" | "noPlanNamed" | "byKeyHelper"> | false | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(status.stdout);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const loggedIn: unknown = Reflect.get(parsed, "loggedIn");
  if (loggedIn === false) return false;
  if (loggedIn !== true || status.exitCode !== 0) return null;
  const plan: unknown = Reflect.get(parsed, "subscriptionType");
  const method: unknown = Reflect.get(parsed, "authMethod");
  if (method === "api_key_helper") return { byKeyHelper: true };
  if (method !== "claude.ai") return {};
  if (NO_PLAN.includes(plan)) return { noPlanNamed: true };
  return typeof plan === "string" && CLAUDE_PLANS.includes(plan) ? { plan } : {};
}
