import type { EngineClient } from "@clawtrate/engine-client";
import type { MachinesRuntime } from "./machines.ts";

/**
 * Runs `attach` on the client of each engine the app is connected to, for as long as that client is
 * held. What it returns stops all of them.
 */
export function onEachHome(
  runtime: Pick<MachinesRuntime, "homeClients" | "client">,
  attach: (client: EngineClient, homeId: string) => () => void,
): () => void {
  const attached = new Map<EngineClient, () => void>();
  const look = () => {
    const homes = runtime.homeClients();
    const clients = new Set(homes.values());
    for (const [client, stop] of attached)
      if (!clients.has(client)) {
        stop();
        attached.delete(client);
      }
    for (const [id, client] of homes)
      if (!attached.has(client)) attached.set(client, attach(client, id));
  };
  const unsubscribe = runtime.client.store.subscribe(look);
  look();
  return () => {
    unsubscribe();
    for (const stop of attached.values()) stop();
    attached.clear();
  };
}
