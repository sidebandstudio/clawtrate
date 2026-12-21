// The subscriptions' limits, read from the engine's latest shell, and the runs it counts.
import type { WorkCounts } from "@clawtrate/core";
import type { ShellSubscription, WorkCounts as EngineWorkCounts } from "@clawtrate/engine/wire";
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
  async readWorkCounts(command, { client }): Promise<WorkCounts> {
    heldTo(client, command.stamp);
    const counts = (await client.read("work.counts", { since: command.since })) as EngineWorkCounts;
    heldTo(client, command.stamp);
    const sources: readonly WorkCounts["rows"][number]["source"][] = [
      "person",
      "routine",
      "bot",
      "other",
    ];
    return {
      since: counts.since,
      rows: counts.rows.map((row) => ({
        botId: row.botId,
        routineId: row.checkInId,
        source: sources.find((each) => each === row.source) ?? "other",
        runs: row.runs,
      })),
    };
  },
} satisfies Handlers;
