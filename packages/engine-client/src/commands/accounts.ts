// The accounts a screen reads are the shell's subscriptions and agents: reading them again is a
// look at the agents' programs, whose answer reaches the screens with the next shell. A named
// subscription's label is its name, and disconnecting it removes it, its bots moved in the same
// write when the screen names where; the engine refuses a default one, and one a bot runs on with
// nowhere named. New bots of an agent start on the subscription the person chose. A folder that
// moved or changed is confirmed as still the person's.
import type { FolderRemoval } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";
import { ACCOUNT_GONE, heldTo } from "./bots.ts";

/** The subscription an account id names (`<agent>:<subscription id>`), as last folded. */
function subscriptionOf(client: EngineClient, profileId: string): string {
  const found = client.state.accounts.accounts.find((each) => each.id === profileId);
  if (found === undefined) throw new Error(ACCOUNT_GONE);
  return profileId.slice(found.provider.length + 1);
}

/** How many times, and how far apart, a removal's folder is read while it is still pending. */
export const FOLDER_READS = 6;
export const FOLDER_READ_GAP_MS = 500;

const ENDS = new Set(["deleted", "gone", "kept", "given", "unchecked"]);

/**
 * What became of a removed subscription's folder, read from the engine as it records it: read
 * again a few times while its cleanup is pending, then `unknown`. A read that fails is `unknown`
 * too: nothing is taken as removed that the engine didn't say was.
 */
async function folderAfter(client: EngineClient, subscriptionId: string): Promise<FolderRemoval> {
  for (let read = 1; ; read++) {
    let answer: { outcome?: unknown; home?: unknown } | undefined;
    try {
      answer = (await client.read("subscription.removal", { subscriptionId })) as typeof answer;
    } catch {
      return { outcome: "unknown" };
    }
    const home = typeof answer?.home === "string" ? { home: answer.home } : {};
    const outcome = answer?.outcome;
    if (typeof outcome === "string" && ENDS.has(outcome)) {
      return { outcome: outcome as FolderRemoval["outcome"], ...home };
    }
    if (outcome !== "pending" || read >= FOLDER_READS) return { outcome: "unknown", ...home };
    await new Promise<void>((resolve) => setTimeout(resolve, FOLDER_READ_GAP_MS));
  }
}

export const ACCOUNT_COMMANDS = {
  // A person's Check again names one agent: its default subscription is looked at now, even one
  // looked at a moment ago. Without it, the engine answers a look a few seconds old as it was. With
  // a stamp, it goes to that engine alone, again or not. Either goes on the connection open now or
  // not at all, as every call does.
  async refreshAccounts({ again, stamp }, { client }) {
    if (stamp !== undefined) heldTo(client, stamp);
    if (again === undefined) await client.call("agents.look", {});
    else await client.call("agents.look", { subscription: again, again: true });
  },
  async findAccounts(_command, { client }) {
    await client.call("agents.look", {});
  },
  async setAccountLabel(command, { client }) {
    const subscriptionId = subscriptionOf(client, command.profileId);
    await client.command("subscription.rename", { subscriptionId, name: command.label });
  },
  async disconnectAccount(command, { client }) {
    heldTo(client, command.stamp);
    const subscriptionId = subscriptionOf(client, command.profileId);
    const moveBotsTo =
      command.moveBotsTo === undefined
        ? {}
        : { moveBotsTo: subscriptionOf(client, command.moveBotsTo) };
    await client.command("subscription.remove", { subscriptionId, ...moveBotsTo });
    return { folder: await folderAfter(client, subscriptionId) };
  },
  async setNewBotsStart(command, { client }) {
    const subscription = subscriptionOf(client, command.profileId);
    const agent = command.profileId.slice(0, -subscription.length - 1);
    await client.command("subscription.default.set", { agent, subscription });
  },
  async confirmAccountHome(command, { client }) {
    const subscriptionId = subscriptionOf(client, command.profileId);
    await client.command("subscription.home.confirm", { subscriptionId });
  },
} satisfies Handlers;
