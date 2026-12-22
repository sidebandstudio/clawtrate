// Settings › Computers on the engine in use: the computers that joined it to run its bots, a code
// for another to join, and Remove. Read when the screen asks; nothing here is kept in the state.

/**
 * A computer that runs the engine's bots, as `machines.list` gives it: each bot that works there,
 * with the subscription it would run on at home if the computer went now (null: none chosen).
 */
export type WorkMachine = {
  id: string;
  name: string;
  lastSeenAt: number;
  connected: boolean;
  bots: { id: string; subscription: string | null }[];
};

export type WorkMachinesRead = { kind: "listed"; machines: WorkMachine[] } | { kind: "failed" };

/**
 * A work code as `machine.code.create` made it, good once until `expiresAt`, with what the joining
 * computer needs to reach the engine: its host (null when it named none), the pin for one on the
 * local network, and the engine's id.
 */
export type WorkCode =
  | {
      kind: "made";
      code: string;
      expiresAt: number;
      host: string | null;
      pin?: string;
      engineId: string;
    }
  | { kind: "failed" };

export type WorkMachineRemoval = { kind: "removed" } | { kind: "failed" };
