// On the engine, the machine its bots live on, by the name the screens say where the gateway was.

import { useSyncExternalStore } from "react";
import { engineMachine } from "../../../packages/ui/src/format.ts";
import { useRuntime } from "./runtime.ts";

const unchanging = () => () => {};

/** The machine's name on the engine (`engineMachine`); undefined on a gateway. */
export function useMachine(): string | undefined {
  const { client, engine } = useRuntime();
  return useSyncExternalStore(engine ? client.store.subscribe : unchanging, () =>
    engine ? engineMachine(client.store.get().connection) : undefined,
  );
}
