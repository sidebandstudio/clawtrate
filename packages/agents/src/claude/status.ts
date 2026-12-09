// Whether Claude Code is installed and signed in, read from Claude Code's own commands. Nothing
// here signs in or reads a credential: `claude auth status --json` says only whether it is.

export interface ClaudeCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
}

/** Runs the program at `path` with these arguments to its end. Rejects when it cannot be started. */
export type RunClaudeCommand = (
  path: string,
  args: readonly string[],
) => Promise<ClaudeCommandResult>;

export interface ClaudeStatus {
  readonly installed: boolean;
  /** What `claude --version` printed first, such as `2.1.111`. */
  readonly version?: string;
  /**
   * Null when it could not be looked at: it did not start, ended badly with no answer, or answered
   * nothing usable. False only when it says it is signed out.
   */
  readonly signedIn: boolean | null;
  /** The plan's short name, one of `CLAUDE_PLANS`, when signed in to one. */
  readonly plan?: string;
}

/** The plans' short names Claude Code is known to report; any other is not passed on. */
export const CLAUDE_PLANS: readonly string[] = ["pro", "max", "team", "enterprise"];

/** Asks the program sessions start, the path `findClaude` gives, so both describe the same one. */
export async function readClaudeStatus(
  claudePath: string,
  run: RunClaudeCommand,
): Promise<ClaudeStatus> {
  const version = await run(claudePath, ["--version"]).catch(() => null);
  if (version === null || version.exitCode !== 0) return { installed: false, signedIn: null };
  const status = await run(claudePath, ["auth", "status", "--json"]).catch(() => null);
  const number = version.stdout.trim().split(/\s+/)[0];
  const answer = status === null ? null : signedInAs(status);
  return {
    installed: true,
    ...(number ? { version: number } : {}),
    signedIn: answer === null ? null : answer !== false,
    ...(answer || {}),
  };
}

/**
 * Signed in, with a known plan when through claude.ai; false when the program says it is signed
 * out, whatever its exit; null for any other answer. Nothing else is read.
 */
function signedInAs(status: ClaudeCommandResult): { plan?: string } | false | null {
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
  return Reflect.get(parsed, "authMethod") === "claude.ai" &&
    typeof plan === "string" &&
    CLAUDE_PLANS.includes(plan)
    ? { plan }
    : {};
}
