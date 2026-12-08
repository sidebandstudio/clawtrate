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
  readonly signedIn: boolean;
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
  if (version === null || version.exitCode !== 0) return { installed: false, signedIn: false };
  const status = await run(claudePath, ["auth", "status", "--json"]).catch(() => null);
  const number = version.stdout.trim().split(/\s+/)[0];
  const signedIn = status !== null && status.exitCode === 0 ? signedInAs(status.stdout) : null;
  return {
    installed: true,
    ...(number ? { version: number } : {}),
    signedIn: signedIn !== null,
    ...(signedIn?.plan === undefined ? {} : { plan: signedIn.plan }),
  };
}

/** Signed in, with a known plan when through claude.ai; null when not. Nothing else is read. */
function signedInAs(stdout: string): { plan?: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Reflect.get(parsed, "loggedIn") !== true)
    return null;
  const plan: unknown = Reflect.get(parsed, "subscriptionType");
  return Reflect.get(parsed, "authMethod") === "claude.ai" &&
    typeof plan === "string" &&
    CLAUDE_PLANS.includes(plan)
    ? { plan }
    : {};
}
