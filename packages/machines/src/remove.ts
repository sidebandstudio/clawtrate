// Remove: the engine's service, its entry on Tailscale, its program folder and the link to it, from
// the box. Everything else under `~/.clawtrate-engine`, the bots included, is left.
import { boxNamed } from "./box.ts";
import { callOptions, isWhole } from "./checks.ts";
import { readLines } from "./look.ts";
import {
  lastJsonObject,
  REMOVE_SCRIPT,
  scriptCommand,
  SERVICE_UNINSTALL_SCRIPT,
  STATUS_SCRIPT,
  TUNNEL_OFF_SCRIPT,
} from "./scripts.ts";
import type { RemoveResult, RemoveStep, StopSignal, Transport } from "./transport.ts";

export const REMOVE_TIMEOUT_MS = 2 * 60_000;

const REMOVE_STEPS: readonly RemoveStep[] = ["root", "home", "link", "program"];

export async function remove(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<RemoveResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const call = callOptions(REMOVE_TIMEOUT_MS, options.signal);
  // First, while the engine still runs to take its entry off Tailscale. Its answer is not read: an
  // engine with no entry, or none running, is fine.
  await box.run(scriptCommand(TUNNEL_OFF_SCRIPT, []), call);
  const uninstalled = await box.run(scriptCommand(SERVICE_UNINSTALL_SCRIPT, []), call);
  // 127: `sh` found no program to run, so there is none whose service could be installed.
  const gone = isWhole(uninstalled) && uninstalled.code === 127;
  const said = isWhole(uninstalled) ? lastJsonObject(uninstalled.stdout) : null;
  if (!gone && (said?.installed !== false || said.refused !== undefined)) {
    return { state: "remove-failed", at: "service" };
  }
  // An engine a person started by hand runs on from `program/` once its service is gone: nothing is
  // removed while one answers. A program that is not there (127) runs no engine.
  const status = await box.run(scriptCommand(STATUS_SCRIPT, []), call);
  if (!isWhole(status)) return { state: "remove-failed", at: "no-answer" };
  if (status.code !== 127) {
    const running = lastJsonObject(status.stdout)?.running;
    if (running === true) return { state: "remove-failed", at: "running" };
    if (running !== false) return { state: "remove-failed", at: "no-answer" };
  }
  const removed = await box.run(scriptCommand(REMOVE_SCRIPT, []), call);
  if (!isWhole(removed) || removed.code === 255) return { state: "remove-failed", at: "no-answer" };
  const lines = readLines(removed.stdout);
  if (lines?.get("result") === "removed") return { state: "removed" };
  const at = lines?.get("at");
  if (lines?.get("result") === "remove-failed" && REMOVE_STEPS.includes(at as RemoveStep)) {
    return { state: "remove-failed", at: at as RemoveStep };
  }
  return { state: "remove-failed", at: "no-answer" };
}
