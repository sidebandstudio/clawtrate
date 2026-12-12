// The program an agent's own sign-in starts: the one its sessions start, found the same way.
import { findClaude } from "./claude/launch.ts";
import { findCodex } from "./codex/launch.ts";
import { THIS_HOST, type LaunchHost } from "./find.ts";

/** The `claude` or `codex` a session of `agent` would start on the PATH of `env`, if there is one. */
export async function sessionProgram(
  agent: "claude" | "codex",
  env: Readonly<Record<string, string>>,
  host: LaunchHost = THIS_HOST,
): Promise<string | undefined> {
  return agent === "claude"
    ? findClaude(env, undefined, host).catch(() => undefined)
    : findCodex(env, undefined, host);
}
