// The program an agent's own sign-in starts: the one its sessions start, found the same way.
import type { ProgramLaunch } from "./adapter.ts";
import { findClaude } from "./claude/launch.ts";
import { codexProgramEnv, findCodexProgram } from "./codex/launch.ts";
import { THIS_HOST, type LaunchHost } from "./find.ts";

/**
 * What a session of `agent` would start on the PATH of `env`, if there is one: its program, and
 * `env` as that program is started with it. For Codex that a launcher led to on Windows, that is
 * what the launcher's script would hand it (`codexProgramEnv`); otherwise `env` as it is.
 */
export async function sessionStart(
  agent: "claude" | "codex",
  env: Readonly<Record<string, string>>,
  host: LaunchHost = THIS_HOST,
): Promise<Pick<ProgramLaunch, "command" | "env"> | undefined> {
  if (agent === "claude") {
    const command = await findClaude(env, undefined, host).catch(() => undefined);
    return command === undefined ? undefined : { command, env: { ...env } };
  }
  const codex = await findCodexProgram(env, undefined, host);
  return codex === undefined
    ? undefined
    : { command: codex.command, env: codexProgramEnv(env, codex) };
}

/** The `claude` or `codex` a session of `agent` would start on the PATH of `env`, if there is one. */
export async function sessionProgram(
  agent: "claude" | "codex",
  env: Readonly<Record<string, string>>,
  host: LaunchHost = THIS_HOST,
): Promise<string | undefined> {
  return (await sessionStart(agent, env, host))?.command;
}
