// The subscriptions' limits, read from the engine's latest shell, and the runs it counts.
import type { WorkCounts, WorkUse } from "@clawtrate/core";
import type {
  ShellSubscription,
  WorkCountRow,
  WorkCounts as EngineWorkCounts,
  WorkUseRow,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { accountIdOf } from "../fold/accounts.ts";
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

/** A row's use; undefined from an engine that ignores `use`, which answers the plain counts. */
function usedOf(
  row: WorkCountRow & Partial<WorkUseRow>,
  subscriptions: readonly ShellSubscription[],
): WorkUse | undefined {
  const { taskId, taskTitle = "", subscriptionId = null, worksOn, used } = row;
  if (taskId === undefined || used === undefined) return undefined;
  const subscription = subscriptions.find((each) => each.id === subscriptionId);
  return {
    taskKey: taskId,
    taskTitle,
    account: subscription === undefined ? subscriptionId : accountIdOf(subscription),
    ...(worksOn !== undefined && { worksOn }),
    counted: row.counted ?? 0,
    partly: row.partly ?? 0,
    unreported: row.unreported ?? 0,
    ...used,
  };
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
    const subscriptions = await subscriptionsOf(client);
    const counts = (await client.read("work.counts", {
      since: command.since,
      use: true,
    })) as EngineWorkCounts<WorkCountRow & Partial<WorkUseRow>>;
    heldTo(client, command.stamp);
    const sources: readonly WorkCounts["rows"][number]["source"][] = [
      "person",
      "routine",
      "bot",
      "other",
    ];
    return {
      since: counts.since,
      ...(counts.countedFrom !== undefined && { countedFrom: counts.countedFrom }),
      rows: counts.rows.map((row) => {
        const use = usedOf(row, subscriptions);
        return {
          botId: row.botId,
          routineId: row.checkInId,
          source: sources.find((each) => each === row.source) ?? "other",
          runs: row.runs,
          ...(use && { use }),
        };
      }),
    };
  },
} satisfies Handlers;
