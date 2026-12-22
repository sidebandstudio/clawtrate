// Remove: the engine's service, its entry on Tailscale, its program folder and the link to it, from
// the box. Everything else under `~/.clawtrate-engine`, the bots included, is left.
import { boxNamed } from "./box.ts";
import { callOptions, isWhole, noProgram, USER_PATTERN } from "./checks.ts";
import { readLines } from "./look.ts";
import { SSH_FAILED } from "./reach.ts";
import {
  lastJsonObject,
  REMOVE_SCRIPT,
  scriptCommand,
  SERVICE_UNINSTALL_SCRIPT,
  STATUS_SCRIPT,
  TUNNEL_OFF_SCRIPT,
} from "./scripts.ts";
import type { Lingering, RemoveResult, RemoveStep, StopSignal, Transport } from "./transport.ts";

export const REMOVE_TIMEOUT_MS = 2 * 60_000;

const REMOVE_STEPS: readonly RemoveStep[] = ["root", "home", "link", "program"];

/** The line an administrator may run on the box to turn lingering off for `user`. */
export const lingerOffCommandFor = (user: string): string => `loginctl disable-linger ${user}`;

export async function remove(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<RemoveResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const call = callOptions(REMOVE_TIMEOUT_MS, options.signal);
  // First, while the engine still runs to take its entry off Tailscale. What the engine says is not
  // read: one with no entry, or none running, is fine. `ssh`'s own failure means the box wasn't
  // reached: nothing more is tried.
  const first = await box.run(scriptCommand(TUNNEL_OFF_SCRIPT, []), call);
  if (isWhole(first) && first.code === SSH_FAILED) return { state: "remove-failed", at: "reach" };
  const uninstalled = await box.run(scriptCommand(SERVICE_UNINSTALL_SCRIPT, []), call);
  // `sh` found no program to run, so there is none whose service could be installed.
  const gone = noProgram(uninstalled);
  if (!isWhole(uninstalled) || uninstalled.code === SSH_FAILED)
    return { state: "remove-failed", at: "no-answer" };
  const said = lastJsonObject(uninstalled.stdout);
  if (!gone && (said?.installed !== false || said.refused !== undefined)) {
    return { state: "remove-failed", at: "service" };
  }
  // An engine a person started by hand runs on from `program/` once its service is gone: nothing is
  // removed while one answers. A program that is not there (127) runs no engine.
  const status = await box.run(scriptCommand(STATUS_SCRIPT, []), call);
  if (!isWhole(status)) return { state: "remove-failed", at: "no-answer" };
  if (!noProgram(status)) {
    const running = lastJsonObject(status.stdout)?.running;
    if (running === true) return { state: "remove-failed", at: "running" };
    if (running !== false) return { state: "remove-failed", at: "no-answer" };
  }
  const removed = await box.run(scriptCommand(REMOVE_SCRIPT, []), call);
  if (!isWhole(removed) || removed.code === SSH_FAILED)
    return { state: "remove-failed", at: "no-answer" };
  const lines = readLines(removed.stdout);
  if (lines?.get("result") === "removed") return removedWith(lines);
  const at = lines?.get("at");
  if (lines?.get("result") === "remove-failed" && REMOVE_STEPS.includes(at as RemoveStep)) {
    return { state: "remove-failed", at: at as RemoveStep };
  }
  return { state: "remove-failed", at: "no-answer" };
}

/**
 * `removed`, with lingering as the script read it: null where it read none (a Mac). An answer other
 * than its three words is `unknown`, and so is `on` with a user that fails the user pattern, since
 * no line can be built for it: `on` is said only with its `lingerOffCommand`.
 */
function removedWith(lines: Map<string, string>): RemoveResult {
  const said = lines.get("linger");
  if (said === undefined) return { state: "removed", lingering: null, lingerOffCommand: null };
  const user = lines.get("user") ?? "";
  const lingering: Lingering =
    said === "off" ? "off" : said === "on" && USER_PATTERN.test(user) ? "on" : "unknown";
  return {
    state: "removed",
    lingering,
    lingerOffCommand: lingering === "on" ? lingerOffCommandFor(user) : null,
  };
}
