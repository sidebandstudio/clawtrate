// Kiro through ACP: `kiro-cli acp`, on its V3 engine, as Kiro's own documentation describes it
// (kiro.dev/docs/cli/acp, kiro.dev/docs/cli/v3/acp-migration, kiro.dev/docs/reference/cli-commands).
// Nothing here was run against a real Kiro: each reading below that its documentation does not
// settle is the conservative one, and is marked UNVERIFIED.
//
// - Started as `kiro-cli acp --agent-engine=v3`, so a setting of the person's can't put it on its
//   older engine, whose methods differ.
// - Its models are a setting of the session it opens (`configId` "model"), set with
//   `session/set_config_option`; it has no model list of its own a look could read.
// - It asks only for permission, with `session/request_permission`; it has no question tool.
// - Signed out, every request after `initialize` is refused with the protocol's auth-required
//   error; `kiro-cli whoami` prints "Logged in with …" when signed in.
// - Nothing it offers holds "asks first" in a way the folder it works in can't undo, so it is
//   given no permission mode and asks as its own settings say.

import type { AgentModel } from "../adapter.ts";
import type { AcpAgent } from "./launch.ts";

/** A terminal's escape sequence, taken out whole. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

/**
 * `kiro-cli whoami`, read: signed in when its first line says it is logged in. Nothing else of
 * the output, which names the account, is read or kept. Undefined for anything else: signed out
 * it fails, which says nothing more than any other failure.
 *
 * UNVERIFIED: the first line is as its documentation's examples show it ("Logged in with Builder
 * ID", "Logged in with IAM Identity Center (…)"), never seen from a real run.
 */
export function kiroSignedIn(stdout: string): boolean | undefined {
  const first = stdout
    .replace(ESCAPE, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return first !== undefined && /^Logged in with\b/u.test(first) ? true : undefined;
}

/** The most models a look keeps from a session's list; a list past it is cut there. */
const MODELS_MAX = 500;

/**
 * The models a session lists, as its model setting names them, its current one marked as Kiro's
 * own. Undefined when it lists none.
 */
export function kiroModels(
  values: readonly string[],
  current: string | undefined,
): readonly AgentModel[] | undefined {
  const ids = [...new Set(values.filter((value) => value.trim() !== ""))].slice(0, MODELS_MAX);
  if (ids.length === 0) return undefined;
  return ids.map((id) => ({ id, name: id, isDefault: id === current, efforts: [], fast: false }));
}

export const KIRO: AcpAgent = {
  kind: "kiro",
  name: "Kiro",
  program: "kiro-cli",
  // Its V3 engine whatever the person's `acp.agentEngine` says; a Kiro older than 2.36, which has
  // no such flag, does not start.
  args: ["acp", "--agent-engine=v3"],
  // It advertises `session/load`; a session still uses only what the program says when it starts.
  canResumeAfterRestart: true,
  // UNVERIFIED: that its handshake's `agentInfo.version` is the program's own (3.x for the engine
  // asked for). A program reporting another major is not run.
  majors: [3],
  // UNVERIFIED: whether its settings carry a `category`; its documentation names only the id.
  settingIds: { model: "model" },
  // Its persistent choices ("Always allow", "Always deny") want a consent of their own sent back,
  // which its documentation shows only in part: only the one-time choices are offered.
  permissionKinds: ["allow_once", "reject_once"],
  signInList: { args: ["whoami"], read: kiroSignedIn },
  sessionModels: kiroModels,
};
