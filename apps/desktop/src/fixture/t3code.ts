// T3 Code in Settings › Connections (`t3code=<scene>`): on the engine's computer with its switch
// off (`found`) or on (`on`), gone from it while the switch is on (`gone`), not there with the
// switch off (`missing`), or on a device that may not turn it (`elsewhere`). Without a scene the
// engine can't say, as an older one can't. No T3 Code is looked for.
import type { BridgeCommand, ClawtrateState, T3CodeLook } from "@clawtrate/core";

const SCENES = ["found", "on", "gone", "missing", "elsewhere"] as const;
type T3CodeScene = (typeof SCENES)[number];

export const isT3CodeScene = (name: string | null): name is T3CodeScene =>
  (SCENES as readonly (string | null)[]).includes(name);

let look: T3CodeLook = null;

export function t3CodeScene(scene: T3CodeScene, state: ClawtrateState): ClawtrateState {
  look = {
    found: scene !== "missing" && scene !== "gone",
    ...(scene === "elsewhere" && {
      why: "Only the owner can turn this on or off.",
    }),
  };
  return {
    ...state,
    connection: { ...state.connection, engine: true, computer: "studio" },
    t3Code: scene !== "found" && scene !== "missing",
  };
}

export function t3CodeCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  if (command.type === "lookT3Code") return Promise.resolve(look);
  if (command.type !== "setT3Code") return undefined;
  set({ ...get(), t3Code: command.on });
  return Promise.resolve();
}
