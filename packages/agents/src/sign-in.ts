// The program an agent's own sign-in starts: the one its sessions start.
import { win32 } from "node:path";
import { findClaude } from "./claude/launch.ts";
import { findCodex } from "./codex/launch.ts";
import { THIS_HOST, type LaunchHost } from "./find.ts";

/**
 * The `claude` or `codex` a session of `agent` would start, found the same way; on Windows only a
 * program that starts without a shell (`.exe`, `.com`), never a launcher. Undefined when none is.
 */
export async function signInProgram(
  agent: "claude" | "codex",
  env: Readonly<Record<string, string>>,
  host: LaunchHost = THIS_HOST,
): Promise<string | undefined> {
  const found =
    agent === "claude"
      ? await findClaude(env, undefined, host).catch(() => undefined)
      : await findCodex(env, undefined, host);
  if (found === undefined || host.platform !== "win32") return found;
  return /\.(exe|com)$/i.test(win32.extname(found)) ? found : undefined;
}

/** Whether two paths name the same program, as `platform` compares paths: on Windows, whatever their case or separators. */
export function sameProgram(a: string, b: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") return a === b;
  return win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
}
