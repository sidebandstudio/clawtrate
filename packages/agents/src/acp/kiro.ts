// Kiro through ACP: `kiro-cli acp`, on its V3 engine, as Kiro's own documentation describes it
// (kiro.dev/docs/cli/acp, kiro.dev/docs/cli/v3/acp-migration, kiro.dev/docs/reference/cli-commands)
// and as a real run of Kiro 3.8 on a signed-in account showed it. The one reading no run could
// settle is marked UNVERIFIED.
//
// - Started as `kiro-cli acp --agent-engine=v3`, so a setting of the person's can't put it on its
//   older engine, whose methods differ.
// - Its models are a setting of the session it opens (`configId` "model", category "model"), set
//   with `session/set_config_option`; it has no model list of its own a look could read. A session
//   can open before that list has loaded, and the setting then follows in an update.
// - It reads the `AGENTS.md` of the folder it works in itself.
// - It asks only for permission, with `session/request_permission`; it has no question tool.
// - It keeps every conversation, an empty one too, in its own list, and deletes one with
//   `session/delete`; its command line's `--list-sessions` and `--delete-session` don't see them.
// - `kiro-cli whoami` prints "Logged in with …" first when signed in. UNVERIFIED: signed out,
//   every request after `initialize` is refused with the protocol's auth-required error, as its
//   documentation says; no run signed out.
// - `kiro-cli login --use-device-flow` prints "Code: …" and "Open this URL: …", then waits.
// - Nothing it offers holds "asks first" in a way the folder it works in can't undo, so it is
//   given no permission mode and asks as its own settings say.
// - Its Windows installer puts it at `%LOCALAPPDATA%\Kiro-Cli\kiro-cli.exe` and adds that folder to
//   the person's PATH. The script it comes with (cli.kiro.dev/install.ps1) prints another folder,
//   in Program Files, but Kiro's own diagnostics name this one (kirodotdev/Kiro#12776).

import { win32 } from "node:path";
import type { AgentModel } from "../adapter.ts";
import { isQualified } from "../find.ts";
import type { AcpAgent } from "./launch.ts";

/** A terminal's escape sequence, taken out whole. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

/**
 * `kiro-cli whoami`, read: signed in when its first line says it is logged in. Nothing else of
 * the output, which names the account, is read or kept. Undefined for anything else: signed out
 * it fails, which says nothing more than any other failure.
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

/**
 * Where Kiro's Windows installer puts its program: `Kiro-Cli\kiro-cli.exe` in the person's local
 * app data, or in the profile's own when `env` names none. Undefined when that isn't a path with its
 * drive or share, since any other could lead to a bot's folder.
 */
export function kiroWindowsInstall(env: Readonly<Record<string, string>>): string | undefined {
  const variable = (name: string) =>
    Object.entries(env)
      .findLast(([key]) => key.toUpperCase() === name)?.[1]
      .trim() || undefined;
  const profile = variable("USERPROFILE");
  const local =
    variable("LOCALAPPDATA") ?? (profile && win32.join(profile, "AppData", "Local")) ?? "";
  return isQualified(local) ? win32.join(local, "Kiro-Cli", "kiro-cli.exe") : undefined;
}

export const KIRO: AcpAgent = {
  kind: "kiro",
  name: "Kiro",
  program: "kiro-cli",
  windowsInstall: kiroWindowsInstall,
  ownCommands: "words",
  // Its V3 engine whatever the person's `acp.agentEngine` says; a Kiro older than 2.36, which has
  // no such flag, does not start.
  args: ["acp", "--agent-engine=v3"],
  // It advertises `session/load`; a session still uses only what the program says when it starts.
  canResumeAfterRestart: true,
  // Its handshake carries no `agentInfo`, so it gives no version to check: any Kiro that takes
  // `--agent-engine=v3` runs.
  // Its model setting gives the category; the id its documentation names is read as well.
  settingIds: { model: "model" },
  // A session opened before its model list has loaded gets the model setting a moment later.
  modelSettingWaitMs: 8_000,
  // It offers "Allow", "Always allow", "Deny" and "Always deny". An always choice would be kept
  // in the person's own Kiro settings, past the bot and past Clawtrate: only the one-time ones
  // are offered.
  permissionKinds: ["allow_once", "reject_once"],
  // Its plain `login` prints neither its page nor a code. This one prints both and waits; seen on
  // 3.14.0 up to there, on the same host for each kind of account. It isn't known that the page
  // lets a person choose another kind, so the program is told which.
  deviceSignIn: {
    args: ["login", "--use-device-flow"],
    accounts: {
      google: ["--social", "google"],
      github: ["--social", "github"],
      "builder-id": ["--license", "free"],
    },
    host: "view.awsapps.com",
  },
  signInList: { args: ["whoami"], read: kiroSignedIn },
  sessionModels: kiroModels,
};
