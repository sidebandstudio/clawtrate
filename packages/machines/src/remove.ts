// Remove: the engine's service, its entry on Tailscale, its program folder and the link to it, from
// the box. Everything else under `~/.clawtrate-engine`, the bots included, is left.
import { boxNamed } from "./box.ts";
import { callOptions, isWhole, noProgram, USER_PATTERN } from "./checks.ts";
import { ENGINE_ID_PATTERN } from "./connect.ts";
import { readLines } from "./look.ts";
import { SSH_FAILED } from "./reach.ts";
import {
  lastJsonObject,
  CHECKED_REMOVE,
  scriptCommand,
  CHECKED_UNINSTALL,
  STATUS_SCRIPT,
  CHECKED_TUNNEL_OFF,
  UNVERIFIED,
  TUNNEL_RECORD_LIMIT,
} from "./scripts.ts";
import type { Lingering, RemoveResult, RemoveStep, StopSignal, Transport } from "./transport.ts";

export const REMOVE_TIMEOUT_MS = 2 * 60_000;

const REMOVE_STEPS: readonly RemoveStep[] = ["root", "home", "link", "program"];

/** The line an administrator may run on the box to turn lingering off for `user`. */
export const lingerOffCommandFor = (user: string): string => `loginctl disable-linger ${user}`;

export async function remove(
  transport: Transport,
  name: string,
  options: { engineId: string; running: boolean; signal?: StopSignal },
): Promise<RemoveResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const unverified = { state: "installation-unverified" } as const;
  if (!ENGINE_ID_PATTERN.test(options.engineId)) return unverified;
  const args = [options.engineId, options.running ? "running" : "stopped"];
  const call = callOptions(REMOVE_TIMEOUT_MS, options.signal);
  // First, while the engine still runs to take its entry off Tailscale. What the engine says is not
  // read: what it could not remove, and an add Tailscale may still finish, stay in its record, which
  // the last script reads once the engine is stopped. `ssh`'s own failure means the box wasn't
  // reached: nothing more is tried.
  const first = await box.run(scriptCommand(CHECKED_TUNNEL_OFF, args), call);
  if (!isWhole(first)) return { state: "remove-failed", at: "no-answer" };
  if (first.code === UNVERIFIED || noProgram(first)) return unverified;
  if (first.code === SSH_FAILED) return { state: "remove-failed", at: "reach" };
  const uninstalled = await box.run(scriptCommand(CHECKED_UNINSTALL, args), call);
  if (uninstalled.code === UNVERIFIED || noProgram(uninstalled)) return unverified;
  if (!isWhole(uninstalled) || uninstalled.code === SSH_FAILED)
    return { state: "remove-failed", at: "no-answer" };
  const said = lastJsonObject(uninstalled.stdout);
  if (said?.installed !== false || said.refused !== undefined) {
    return { state: "remove-failed", at: "service" };
  }
  // An engine a person started by hand runs on from `program/` once its service is gone: nothing is
  // removed while one answers.
  const status = await box.run(scriptCommand(STATUS_SCRIPT, []), call);
  if (!isWhole(status) || status.code === SSH_FAILED)
    return { state: "remove-failed", at: "no-answer" };
  // The service was taken off. A last check that fails leaves the program in place.
  const partial = { state: "remove-failed", at: "program" } as const;
  if (noProgram(status)) return partial;
  const running = lastJsonObject(status.stdout)?.running;
  if (running === true) return { state: "remove-failed", at: "running" };
  if (running !== false) return { state: "remove-failed", at: "no-answer" };
  const removed = await box.run(scriptCommand(CHECKED_REMOVE, [options.engineId, "stopped"]), call);
  if (removed.code === UNVERIFIED || noProgram(removed)) return partial;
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
 * The commands that remove, by hand, each entry the engine's record holds once it is stopped: what
 * `tunnel off` could not remove, or an add Tailscale may still finish. A record read as the engine
 * reads it (`readTunnelRecord`): one that is too long or can't be understood holds nothing, and so
 * does an entry that isn't whole. Each port once, in the record's order.
 */
export function tailscaleOffCommands(record: string | undefined): string[] {
  if (record === undefined || record.length > TUNNEL_RECORD_LIMIT) return [];
  let added: unknown;
  try {
    added = (JSON.parse(record) as { added?: unknown } | null)?.added;
  } catch {
    return [];
  }
  if (!Array.isArray(added)) return [];
  const ports = added.filter(isAdded).map((each) => each.httpsPort);
  return [...new Set(ports)].map(tailscaleOffCommandFor);
}

/** The engine's `removeCommand`: removes the entry at the root of `httpsPort`, and nothing else. */
export const tailscaleOffCommandFor = (httpsPort: number): string =>
  `tailscale serve --https=${httpsPort} --set-path=/ off`;

/** An entry of the engine's record, as the engine's `isAdded` takes one. */
function isAdded(value: unknown): value is { httpsPort: number } {
  const { httpsPort, target, confirmed, writtenAt } = (value ?? {}) as Record<string, unknown>;
  return (
    Number.isInteger(httpsPort) &&
    (httpsPort as number) > 0 &&
    (httpsPort as number) <= 65_535 &&
    typeof target === "string" &&
    target.length <= 200 &&
    typeof confirmed === "boolean" &&
    typeof writtenAt === "number"
  );
}

/**
 * `removed`, with lingering as the script read it: null where it read none (a Mac). An answer other
 * than its three words is `unknown`, and so is `on` with a user that fails the user pattern, since
 * no line can be built for it: `on` is said only with its `lingerOffCommand`.
 */
function removedWith(lines: Map<string, string>): RemoveResult {
  const commands = tailscaleOffCommands(lines.get("tunnel"));
  const left = commands.length === 0 ? {} : { tailscaleOffCommands: commands };
  const said = lines.get("linger");
  if (said === undefined)
    return { state: "removed", lingering: null, lingerOffCommand: null, ...left };
  const user = lines.get("user") ?? "";
  const lingering: Lingering =
    said === "off" ? "off" : said === "on" && USER_PATTERN.test(user) ? "on" : "unknown";
  return {
    state: "removed",
    lingering,
    lingerOffCommand: lingering === "on" ? lingerOffCommandFor(user) : null,
    ...left,
  };
}
