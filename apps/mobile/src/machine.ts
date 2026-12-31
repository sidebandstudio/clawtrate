// On the engine, the machine its bots live on, by the name the screens say where the gateway was.

import { useSyncExternalStore } from "react";
import { engineMachine } from "../../../packages/ui/src/format.ts";
import { watchMachine } from "./engine.ts";
import { phoneMachine } from "./presentation/gateway-state.ts";
import { useRuntime, type Runtime } from "./runtime.ts";

const unchanging = () => () => {};

/** The machine's name on the engine (`engineMachine`); undefined on a gateway. */
export function useMachine(): string | undefined {
  const runtime = useRuntime();
  const { client, engine } = runtime;
  const name = useSyncExternalStore(engine ? watchMachine(client.store) : unchanging, () =>
    engine ? engineMachine(client.store.get().connection) : undefined,
  );
  return sharedMachineLabel(runtime) ?? name;
}

const none: readonly Runtime[] = [];
const empty = () => none;

export function useMachines(runtime: Runtime) {
  return useSyncExternalStore(
    runtime.machines?.subscribe ?? unchanging,
    runtime.machines?.get ?? empty,
  );
}

export function machineLabel(runtime: Runtime): string {
  const name = (each: Runtime) => {
    const session = each.engineSession!;
    return session.named
      ? each.redact(phoneMachine(each.client.state.connection, session))
      : "Machine";
  };
  const label = name(runtime);
  // The Keychain keeps pairing order across launches, even as focus or reachability changes.
  const same = runtime.machines!.get().filter((each) => name(each) === label);
  return same.length > 1 ? `${label} ${same.indexOf(runtime) + 1}` : label;
}

export function sharedMachineLabel(runtime: Runtime) {
  return (runtime.machines?.get().length ?? 0) > 1 ? machineLabel(runtime) : undefined;
}
