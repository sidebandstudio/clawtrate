// GitHub Copilot through ACP: `copilot --acp --stdio`, its command-line program's ACP server, as
// GitHub's documentation describes it (docs.github.com/en/copilot/reference/copilot-cli-reference/
// acp-server) and `copilot --help` and `copilot help permissions` (1.0.86) say. What follows was
// seen from version 1.0.86 itself:
//
// - Its handshake names it "Copilot", at its own version, and offers to load and close a session.
// - Its models are a setting of the session it opens (category "model"); it has no model list a
//   short run of it prints.
// - Signed out, a session is refused with the protocol's auth-required code; so is loading one,
//   and signed in, loading one it doesn't have is refused as not found. It has no command that
//   prints whether it is signed in, so a look loads a conversation that can't exist.
// - It asks only for permission, with `session/request_permission`, offering "Allow once",
//   "Always allow" and "Deny"; it has no question tool over ACP.
// - It asks before a command or a change by default. Nothing in the folder it works in turns that
//   off: not its `.github/copilot` settings, nor hooks in `.github/hooks` or `.claude/settings.json`
//   that allow everything, in a git repository or not. `--allow-all` on its command line does.
// - A prompt whose text starts with one of its own commands runs it, whatever the case and the space
//   before it: `/allow-all` or `/yolo` stops it asking for the rest of the session. A command
//   counts only at the start of the prompt's first text.
//
// Not seen here, but reported of 1.0.114 and documented for its SDK (github.com/github/copilot-sdk,
// docs/features/streaming-events.md, `session.error`):
//
// - Once the plan is used up, it says so in the reply's words, "Error: " and its message, and ends
//   the turn. With which stop reason isn't documented, so any end but a Stop counts. A client that
//   asked for `session.error` in its handshake is told first, with the kind "quota" and the same
//   message. An older one doesn't know the event and sends none.

import type { AgentModel } from "../adapter.ts";
import type { AcpAgent, SaidFailure } from "./launch.ts";
import { isRecord, text } from "./protocol.ts";

/** The most models a look keeps from a session's list; a list past it is cut there. */
const MODELS_MAX = 500;

/**
 * The models a session lists, as its model setting names them, its current one marked as
 * Copilot's own. Undefined when it lists none.
 */
export function copilotModels(
  values: readonly string[],
  current: string | undefined,
): readonly AgentModel[] | undefined {
  const ids = [...new Set(values.filter((value) => value.trim() !== ""))].slice(0, MODELS_MAX);
  if (ids.length === 0) return undefined;
  return ids.map((id) => ({ id, name: id, isDefault: id === current, efforts: [], fast: false }));
}

/**
 * The plan used up, as Copilot's own `session.error` says it; undefined for any other event or kind
 * of error, and for one of a helper of the bot's (`agentId`), whose bot goes on.
 */
export function copilotFailure({
  type,
  agentId,
  data,
}: Record<string, unknown>): SaidFailure | undefined {
  if (type !== "session.error" || agentId != null || !isRecord(data)) return undefined;
  if (data.errorType !== "quota") return undefined;
  const message = text(data.message);
  if (message === undefined) return { failure: { kind: "usage_limit" } };
  return { failure: { kind: "usage_limit", message }, echo: `Error: ${message}` };
}

/** The variable Copilot reads "allow everything" from; any value but one that turns it on is off. */
export const COPILOT_ALLOW_ALL_VARIABLE = "COPILOT_ALLOW_ALL";

/** Copilot's own sign-in, with no flags: it opens GitHub's page in the browser. */
export const COPILOT_SIGN_IN: readonly string[] = ["login"];

export const COPILOT: AcpAgent = {
  kind: "copilot",
  name: "GitHub Copilot",
  program: "copilot",
  args: ["--acp", "--stdio"],
  // It offers `session/load`; a session still uses only what the program says when it starts.
  canResumeAfterRestart: true,
  // Proven on 1.0.86, which its handshake reports as its version.
  majors: [1],
  permissionModes: ["ask", "full-access"],
  modeLaunch: {
    // Its own default: every command and change asks. A variable of the person's that would turn
    // that off is turned off for this process.
    ask: { args: [], env: { [COPILOT_ALLOW_ALL_VARIABLE]: "false" } },
    // Tools, paths and addresses, none asking.
    "full-access": { args: ["--allow-all"], env: {} },
  },
  // None of its own commands is run from a message yet; each one named here would be.
  ownCommands: { only: [] },
  failureEvent: {
    subscribe: { "github.com/copilot": { events: ["session.error"] } },
    method: "github.com/copilot/sessionEvent",
    read: copilotFailure,
  },
  // "Always allow" answers later asks too, past what the person answered: only the one-time
  // choices are offered.
  permissionKinds: ["allow_once", "reject_once"],
  // Seen on 1.0.129 up to its page: the first opens it here, the second also prints it with a code.
  signIn: COPILOT_SIGN_IN,
  deviceSignIn: { args: ["login", "--device-code"], host: "github.com" },
  // GitHub's documentation: it keeps its sign-in in the system's key store, and where Linux has
  // none it asks in the terminal whether a plain file will do. That is the person's to answer.
  keepsInKeyStore: true,
  signInByLoad: true,
  sessionModels: copilotModels,
};
