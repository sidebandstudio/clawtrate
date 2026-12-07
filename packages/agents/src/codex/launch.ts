// How Codex is started. Nothing else in the adapter decides it.

import type { OpenSessionInput } from "../adapter.ts";

/** The variable that carries the tool server's token to Codex, so it never sits on a command line. */
export const TOOL_SERVER_TOKEN_VARIABLE = "CLAWTRATE_TOOL_SERVER_TOKEN";

export interface CodexLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * `codex app-server` from the person's PATH (or `codexPath`), in the session's folder, with the
 * session's environment. Codex's home is never set: it runs on the person's own settings.
 */
export function codexLaunch(input: OpenSessionInput, codexPath?: string): CodexLaunch {
  const args = ["app-server"];
  const env: Record<string, string> = { ...input.env };
  if (input.toolServer) {
    // `-c` values are TOML; a JSON string is a valid TOML string.
    args.push(
      "-c",
      `mcp_servers.clawtrate.url=${JSON.stringify(input.toolServer.url)}`,
      "-c",
      `mcp_servers.clawtrate.bearer_token_env_var=${JSON.stringify(TOOL_SERVER_TOKEN_VARIABLE)}`,
    );
    env[TOOL_SERVER_TOKEN_VARIABLE] = input.toolServer.bearerToken;
  }
  return { command: codexPath ?? "codex", args, cwd: input.cwd, env };
}
