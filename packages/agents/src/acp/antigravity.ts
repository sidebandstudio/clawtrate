// Antigravity through ACP: `agy acp`, the ACP server of Antigravity's command-line program, as
// Google's own documentation describes it (antigravity.google/docs: ide/extensions/acp,
// cli/reference, permissions, customization-discovery and the changelog). No run of the real
// program was made: each reading below is the documentation's, and what it leaves open is marked
// UNVERIFIED.
//
// - The name `agy` has been another program's: its installer clears older shell aliases of that
//   name. So `agy --version` runs before anything else of it, in each look and before each start,
//   and only a program that prints its version on one line alone runs; an editor's launcher prints
//   its version, its commit and its machine on three. That line alone lets a look run `agy login
//   --status`, which comes before any handshake. Then its handshake must name it "Antigravity
//   ACP Server". UNVERIFIED: the line it prints.
// - Started as `agy acp`, one process a session as the engine starts every ACP agent. Its
//   `--process-per-session` would add a worker under that one for each session, which nothing here
//   needs; since 1.5.26 the single process takes HTTP tool servers too.
// - Its settings are the session's options `model`, `thought_level` and `mode`.
// - Signed out, its requests are refused with the protocol's auth-required code. `agy login
//   --status` ends with 0 signed in and 1 signed out, from 1.5.28; `agy login` is the person's own.
// - 1.6.4 is the first that runs. 1.5.30 is the first whose `agy acp` keeps the person's saved
//   permission rules (`allow`, `deny` and `ask`). In 1.6.1 signing in again in one place could sign
//   out the others on a Mac, and a resumed session could run its commands in its old folder. Until
//   1.6.2 a permission prompt showed the call as it was asked, not as a hook changed it to run.
//   Until 1.6.4 `agy acp` asked nothing for its `ask_question` steps, and a question could hang
//   after a permission check. A version with anything after a dash comes before its release.
// - It asks with `session/request_permission`, offering Allow and Deny. UNVERIFIED: their kinds.
// - A session starts in the mode the person's own settings give (`agentMode`, "auto" where it is
//   offered). A bot that asks first is held to "default", which asks before edits and commands as
//   the person's permission settings say: their allow rules, its terminal sandbox and their hooks
//   can let a call through unasked, so it isn't offered until a run of the real program shows
//   what holds. Full access leaves the mode as the program has it: "auto" is offered only with
//   Auto mode and the system's terminal sandbox, and `--dangerously-skip-permissions` is never
//   passed.
// - A prompt that starts with one of its slash commands, such as `/usage`, runs it.
// - It reads the `AGENTS.md` and `GEMINI.md` of the folder it works in, and its `.agents/`, itself.
// - Its Windows installer puts it at `%LOCALAPPDATA%\agy\bin\agy.exe`.
// - UNVERIFIED: whether its handshake gives a version, so no version but `--version`'s is held; and
//   whether a session a look opens to read its models stays in its list, as it deletes none.

import { win32 } from "node:path";
import type { AgentModel } from "../adapter.ts";
import { isQualified } from "../find.ts";
import type { AcpAgent } from "./launch.ts";

/** A terminal's escape sequence, taken out whole. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

/**
 * The one line `agy --version` prints: its version, with its own name and "version" before it or
 * not, and anything after a space.
 */
const VERSION_LINE =
  /^(?:google\s+)?(?:(?:agy|antigravity)(?:[\s-]+cli)?\s+)?(?:version:?\s+)?v?(\d{1,9}\.\d{1,9}\.\d{1,9})([-+.][\w.-]*)?(?:\s.*)?$/iu;

/**
 * `agy --version`, read: its version alone ("1.6.4", or "1.6.4-rc.1" with what follows a dash)
 * when it printed one line that holds a version, and nothing else. Undefined for anything else,
 * such as the three lines of an editor's launcher.
 */
export function antigravityVersion(stdout: string): string | undefined {
  const lines = stdout
    .replace(ESCAPE, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const match = lines.length === 1 ? VERSION_LINE.exec(lines[0]!) : null;
  if (match === null) return undefined;
  // What follows a dash is kept, so it comes before its release (`isFrom`).
  return match[1]! + (match[2]?.match(/^-[\w.-]+/u)?.[0] ?? "");
}

/** The most models a look keeps from a session's list; a list past it is cut there. */
const MODELS_MAX = 500;

/**
 * The models a session lists, as its model setting names them, its current one marked as
 * Antigravity's own. Undefined when it lists none.
 */
export function antigravityModels(
  values: readonly string[],
  current: string | undefined,
): readonly AgentModel[] | undefined {
  const ids = [...new Set(values.filter((value) => value.trim() !== ""))].slice(0, MODELS_MAX);
  if (ids.length === 0) return undefined;
  return ids.map((id) => ({ id, name: id, isDefault: id === current, efforts: [], fast: false }));
}

/**
 * Where Antigravity's Windows installer puts its program: `agy\bin\agy.exe` in the person's local
 * app data, or in the profile's own when `env` names none. Undefined when that isn't a path with its
 * drive or share, since any other could lead to a bot's folder.
 */
export function antigravityWindowsInstall(
  env: Readonly<Record<string, string>>,
): string | undefined {
  const variable = (name: string) =>
    Object.entries(env)
      .findLast(([key]) => key.toUpperCase() === name)?.[1]
      .trim() || undefined;
  const profile = variable("USERPROFILE");
  const local =
    variable("LOCALAPPDATA") ?? (profile && win32.join(profile, "AppData", "Local")) ?? "";
  return isQualified(local) ? win32.join(local, "agy", "bin", "agy.exe") : undefined;
}

export const ANTIGRAVITY: AcpAgent = {
  kind: "antigravity",
  name: "Antigravity",
  program: "agy",
  args: ["acp"],
  windowsInstall: antigravityWindowsInstall,
  ownVersion: antigravityVersion,
  handshakeName: "Antigravity ACP Server",
  // The first whose `agy acp` asks for its questions, and shows the call a hook changed as it runs.
  from: { runs: "1.6.4", asks: "1.6.4" },
  // It loads and resumes a conversation; a session still uses only what the program says when it
  // starts.
  canResumeAfterRestart: true,
  // Its options' ids, read as well when it gives them no category.
  settingIds: { model: "model", effort: "thought_level", mode: "mode" },
  permissionModes: ["ask", "full-access"],
  sessionModes: { ask: "default" },
  // None of its own commands is run from a message yet; each one named here would be.
  ownCommands: { only: [] },
  // Only the one-time choices are offered: one kept in the person's own settings would answer
  // later asks too, past the bot and past Clawtrate.
  permissionKinds: ["allow_once", "reject_once"],
  signInList: { args: ["login", "--status"], exits: { signedIn: 0, signedOut: 1 } },
  sessionModels: antigravityModels,
};
