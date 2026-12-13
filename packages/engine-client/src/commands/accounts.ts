// The accounts a screen reads are the shell's subscriptions and agents: reading them again is a
// look at the agents' programs, whose answer reaches the screens with the next shell. A named
// subscription's label is its name, and disconnecting it removes it, its bots moved in the same
// write when the screen names where; the engine refuses a default one, and one a bot runs on with
// nowhere named. New bots of an agent start on the subscription the person chose. A folder that
// moved or changed is confirmed as still the person's.
import type { FolderRemoval } from "@clawtrate/core";
import { renamedMeanwhile } from "@clawtrate/engine/wire";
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

/**
 * How many added subscriptions' looks Providers' Refresh runs at once, and at most in all. Each
 * look starts the agent's program on the engine's computer, so two at a time keeps that computer
 * responsive while a long list still moves; past the first 24, a row keeps what it last said until
 * the next Refresh.
 */
export const NAMED_LOOKS_AT_ONCE = 2;
export const NAMED_LOOKS_MAX = 24;

/** The connection as it is now: another engine, another target or a new hello is another one. */
const connectionNow = (client: EngineClient) => {
  const { gatewayId, target, connectedAt } = client.state.connection;
  return `${gatewayId}:${target}:${connectedAt}`;
};

/**
 * Each added subscription looked at on its own folder, so its row on Providers says its own
 * sign-in: an agent's own is looked at with the agents. Only Providers asks (`named`), so no other
 * screen starts a look of every folder. Bound by `NAMED_LOOKS_AT_ONCE` and `NAMED_LOOKS_MAX`, and
 * to the connection it began on: once that is replaced, no look left is sent on the new one. One
 * refused, as one whose folder moved is, holds up none of the others. Nothing is written, and an
 * answer changes nothing here: each row follows the engine's shell.
 */
async function lookAtNamed(client: EngineClient): Promise<void> {
  const began = connectionNow(client);
  const left = client.state.accounts.accounts
    .filter(
      (account) =>
        account.kind === "subscription" &&
        account.subscription !== undefined &&
        account.subscription !== account.provider,
    )
    .slice(0, NAMED_LOOKS_MAX)
    .map((account) => account.subscription!);
  const lane = async (): Promise<void> => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) {
      if (connectionNow(client) !== began) return;
      await client.call("agents.look", { subscription: next }).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: NAMED_LOOKS_AT_ONCE }, lane));
}

export const ACCOUNT_COMMANDS = {
  async refreshAccounts(command, { client }) {
    await Promise.all([client.call("agents.look", {}), command.named ? lookAtNamed(client) : null]);
  },
  async findAccounts(_command, { client }) {
    await client.call("agents.look", {});
  },
  async setAccountLabel(command, { client }) {
    if (command.stamp !== undefined) heldTo(client, command.stamp);
    const subscriptionId = subscriptionOf(client, command.profileId);
    const { was } = command;
    // Refused here too, as last read: an engine from before `was` renames whatever the name is now.
    const now = client.state.accounts.accounts.find((each) => each.id === command.profileId)?.label;
    if (was !== undefined && now !== was) throw new Error(renamedMeanwhile(now ?? ""));
    await client.command("subscription.rename", {
      subscriptionId,
      name: command.label,
      ...(was === undefined ? {} : { was }),
    });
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
