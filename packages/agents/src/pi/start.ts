// What one start of pi is given of its own, in a folder only this account opens, gone once that
// start ends: the bot's instructions, which pi adds to its own, and the extension that gives it the
// engine's tools for that start alone.
//
// pi takes a tool server for one run only from an extension given on its command line, which
// registers it (`pi.registerMcpServer`, in pi's extensions and MCP documentation): its `mcp.json`
// files are settings of the person's or of the folder's, and the folder's are off (`--no-approve`).
// pi gives every extension each registered server, headers included (`pi.getMcpServers()`), so a
// start with it loads none of the person's own extensions (`--no-extensions`, in `piSessionArgs`).
// A server of the person's own under the same name comes before it. UNVERIFIED, as no run of a real
// pi settled it: that the registration connects as pi's documentation says, and that a command pi
// runs no longer has the two variables once the extension has taken them out of pi's environment.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolServer } from "../adapter.ts";
import { TOOL_SERVER_TOKEN_VARIABLE } from "../codex/launch.ts";
import { TOOL_CALL_LIMIT_MS, TOOL_SERVER_NAME } from "../engine-tools.ts";

/** The variable the extension reads the engine's tool server's address from. */
export const PI_TOOL_SERVER_URL_VARIABLE = "CLAWTRATE_TOOL_SERVER_URL";
/** The variable it reads the key from, as Codex is given it. */
export const PI_TOOL_SERVER_TOKEN_VARIABLE = TOOL_SERVER_TOKEN_VARIABLE;

/**
 * What the extension throws when it could not register the engine's tool server, in pi's
 * `session_start`, so pi reports it as an error of the extension (`extension_error`) and goes on.
 * Thrown while it loads, pi would not start at all.
 */
export const PI_TOOLS_NOT_ADDED = "the engine's tool server could not be added";

/**
 * The extension, whole: the same words for every start, and nothing of the start in them. It
 * registers the engine's tool server under the engine's name for this run, its tools declared to
 * the model as pi's own are (`direct`), each call given a day, as a person's answer can take that
 * long. The address and the key are taken out of pi's environment as it loads, before pi runs any
 * command, so none inherits them. The environment pi started with still holds them, for this
 * account to read (`/proc` on Linux), as Codex's does.
 */
export const PI_TOOLS_EXTENSION = `// Clawtrate's tools for one run of pi. Written by Clawtrate for this run, and removed when it ends.
export default function clawtrateTools(pi) {
  const url = process.env.${PI_TOOL_SERVER_URL_VARIABLE};
  const token = process.env.${PI_TOOL_SERVER_TOKEN_VARIABLE};
  delete process.env.${PI_TOOL_SERVER_URL_VARIABLE};
  delete process.env.${PI_TOOL_SERVER_TOKEN_VARIABLE};
  let added = false;
  try {
    if (url && token && typeof pi.registerMcpServer === "function") {
      pi.registerMcpServer(${JSON.stringify(TOOL_SERVER_NAME)}, {
        url,
        headers: { Authorization: "Bearer " + token },
        exposure: "direct",
        timeout: ${TOOL_CALL_LIMIT_MS / 1000},
      });
      added = true;
    }
  } catch {
    added = false;
  }
  if (!added && typeof pi.on === "function") {
    pi.on("session_start", () => {
      throw new Error(${JSON.stringify(PI_TOOLS_NOT_ADDED)});
    });
  }
}
`;

/** The variables the extension reads, for a start given `server`. */
export const toolServerEnv = (server: ToolServer): Readonly<Record<string, string>> => ({
  [PI_TOOL_SERVER_URL_VARIABLE]: server.url,
  [PI_TOOL_SERVER_TOKEN_VARIABLE]: server.bearerToken,
});

/** A start's own files, by their paths, and the end of them. */
export interface StartFiles {
  readonly instructions?: string;
  readonly tools?: string;
  drop(): void;
}

/**
 * The files a start needs: `instructions` when there are any, and the extension when `tools`.
 * Each is readable by this account alone, in a folder of its own. Throws when they can't be made.
 */
export function startFiles(instructions: string, tools: boolean): StartFiles {
  if (instructions === "" && !tools) return { drop: () => {} };
  const folder = mkdtempSync(join(tmpdir(), "clawtrate-pi-"));
  const drop = () => rmSync(folder, { recursive: true, force: true });
  try {
    const written = (name: string, words: string) => {
      const path = join(folder, name);
      writeFileSync(path, words, { mode: 0o600, flag: "wx" });
      return path;
    };
    return {
      ...(instructions === "" ? {} : { instructions: written("instructions.md", instructions) }),
      ...(tools ? { tools: written("clawtrate-tools.ts", PI_TOOLS_EXTENSION) } : {}),
      drop,
    };
  } catch (error) {
    drop();
    throw error;
  }
}
