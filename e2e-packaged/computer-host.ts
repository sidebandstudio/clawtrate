// #2880: how the Windows launch check tells that the installed app's engine has no computer host.
// The window asks its engine to stop computer use in a task that doesn't exist. No bot uses the
// computer there, so nothing stops, nothing is captured and no input is sent. An engine with any
// computer host answers false. One without has no such call: it refuses it as unknown, and the
// client says the command isn't available.
//
// The desktop's command handler refuses in the same words, before the engine is asked, when the
// page's connection is out of date. So the page reads the engine's devices right before and right
// after, in one go. The handler puts each of the three through the same guard, in order. Its count
// of connections only grows, so two reads on one connection leave the refusal between them to the
// engine. packages/engine-client/test/windows-computer-host.test.ts runs this against an engine on
// win32, with and without a host.
import type { PairedDevicesRead } from "../packages/core/src/index.ts";
import type { GatewayStamp } from "../packages/core/src/types.ts";
import { NOT_AVAILABLE } from "../packages/engine-client/src/errors.ts";

/** The bridge commands the page sends, in this order and without waiting between them. */
export const hostCheck = (stamp: GatewayStamp) =>
  [
    { type: "pairedDevices" },
    { type: "stopMac", key: "no-such-task", stamp },
    { type: "pairedDevices" },
  ] as const;

/** What became of one command: the value it gave, or the words it was refused in. */
export type Answer = { value: unknown } | { refused: string };

/** The refusal, as `name: message`, or as the window's bridge wraps that. */
const NO_COMPUTER_HOST = new RegExp(
  `(?:^|: )NotAvailable: ${NOT_AVAILABLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
);

/** The connection a device list was read on, or null when it wasn't read. */
function readOn(answer: Answer | undefined): string | null {
  if (!answer || !("value" in answer)) return null;
  const read = answer.value as PairedDevicesRead | undefined;
  if (read?.kind !== "listed") return null;
  const { gatewayId, target, hello } = read.stamp;
  return JSON.stringify([gatewayId, target, hello]);
}

/** Why the answers to `hostCheck` don't show an engine without a computer host; null when they do. */
export function hostCheckProblem(answers: readonly Answer[]): string | null {
  const [before, stop, after] = answers;
  const said = `: ${JSON.stringify(answers)}`;
  const connection = readOn(before);
  if (connection === null || readOn(after) === null) return `a device list wasn't read${said}`;
  if (connection !== readOn(after)) return `the connection changed${said}`;
  if (!stop || "value" in stop) return `the engine has a computer host${said}`;
  return NO_COMPUTER_HOST.test(stop.refused) ? null : `another refusal${said}`;
}
