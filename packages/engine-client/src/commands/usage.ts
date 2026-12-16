// The subscriptions' limits, read from the engine's latest shell.
import type { ShellSubscription } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { limitsOf, type SubscriptionLimits } from "../fold/usage.ts";
import { NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/**
 * The subscriptions once the engine's first shell has come. Only while connected: the shell is
 * then on its way; in any other status, or when the connection leaves it, the read fails at once.
 */
function subscriptionsOf(client: EngineClient): Promise<readonly ShellSubscription[]> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      unshell();
      unstate();
    };
    const check = () => {
      const held = client.subscriptions();
      if (client.state.connection.status !== "connected") {
        stop();
        reject(new Error(NOT_CONNECTED));
      } else if (held !== null) {
        stop();
        resolve(held);
      }
    };
    const unshell = client.onShell(check);
    const unstate = client.store.subscribe(check);
    check();
  });
}

export const USAGE_COMMANDS = {
  async readUsageLimits(command, { client }): Promise<SubscriptionLimits> {
    heldTo(client, command.stamp);
    const subscriptions = await subscriptionsOf(client);
    // What came may be another engine's: the screen's stamp is checked again.
    heldTo(client, command.stamp);
    return limitsOf(subscriptions, (agent) => client.offers(agent));
  },
} satisfies Handlers;
