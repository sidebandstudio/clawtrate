// #2880: how the Windows launch check tells that the installed app's engine has no computer host.
// The window asks its engine to stop computer use in a task that doesn't exist. No bot uses the
// computer there, so nothing stops, nothing is captured and no input is sent. An engine with any
// computer host answers false. One without has no such call: it refuses it as unknown, and the
// client says the command isn't available. packages/engine-client/test/windows-computer-host.test.ts
// sends the same request to an engine on win32, with and without a host.
import type { GatewayStamp } from "../packages/core/src/types.ts";
import { NOT_AVAILABLE } from "../packages/engine-client/src/errors.ts";

/** The bridge command the check sends. */
export const stopNoComputer = (stamp: GatewayStamp) =>
  ({ type: "stopMac", key: "no-such-task", stamp }) as const;

/** The refusal, as `name: message`, or as the window's bridge wraps that. */
export const NO_COMPUTER_HOST = new RegExp(
  `(?:^|: )NotAvailable: ${NOT_AVAILABLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
);
