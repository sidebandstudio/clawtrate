// On the engine, the machine its bots live on, by the name the screens say where the gateway was.

import { useSyncExternalStore } from "react";
import { engineMachine } from "../../../packages/ui/src/format.ts";
import { watchMachine } from "./engine.ts";
import { sharedMachineInside } from "./machine-name.ts";
import { useRuntime, type Runtime } from "./runtime.ts";

export {
  computerName,
  endedMachineInside,
  machineInside,
  machineLabel,
  sharedMachineInside,
  sharedMachineLabel,
} from "./machine-name.ts";

const unchanging = () => () => {};

/** The machine's name on the engine, for a sentence (`engineMachine`); undefined on a gateway. */
export function useMachine(): string | undefined {
  const runtime = useRuntime();
  const { client, engine } = runtime;
  const name = useSyncExternalStore(engine ? watchMachine(client.store) : unchanging, () =>
    engine ? engineMachine(client.store.get().connection) : undefined,
  );
  return sharedMachineInside(runtime) ?? name;
}

const none: readonly Runtime[] = [];
const empty = () => none;

export function useMachines(runtime: Runtime) {
  return useSyncExternalStore(
    runtime.machines?.subscribe ?? unchanging,
    runtime.machines?.get ?? empty,
  );
}
