// Settings › Computers on the engine in use: a code for another computer to join it and run its
// bots, and Remove. The computers themselves are the shell's (`ClawtrateState.workMachines`).

import type { KeyMissing } from "./phone-wifi.ts";

/**
 * A work code as `machine.code.create` made it, good once until `expiresAt`, with what the joining
 * computer needs to reach the engine: its host (null when it named none), the pin for one on the
 * local network, the engine's key, and the engine's id.
 */
export type WorkCode =
  | {
      kind: "made";
      code: string;
      expiresAt: number;
      host: string | null;
      pin?: string;
      key?: string;
      engineId: string;
    }
  | KeyMissing
  | { kind: "failed" };

export type WorkMachineRemoval = { kind: "removed" } | { kind: "failed" };
