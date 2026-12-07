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
}

/** Asks the program sessions start, the path `findClaude` gives, so both describe the same one. */
export async function readClaudeStatus(
  claudePath: string,
  run: RunClaudeCommand,
): Promise<ClaudeStatus> {
  const version = await run(claudePath, ["--version"]).catch(() => null);
  if (version === null || version.exitCode !== 0) return { installed: false, signedIn: false };
  const status = await run(claudePath, ["auth", "status", "--json"]).catch(() => null);
  const number = version.stdout.trim().split(/\s+/)[0];
  return {
    installed: true,
    ...(number ? { version: number } : {}),
    signedIn: status !== null && status.exitCode === 0 && loggedIn(status.stdout),
  };
}

function loggedIn(stdout: string): boolean {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return (
      typeof parsed === "object" && parsed !== null && Reflect.get(parsed, "loggedIn") === true
    );
  } catch {
    return false;
  }
}
