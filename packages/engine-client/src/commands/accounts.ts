// The accounts a screen reads are the shell's subscriptions and agents: reading them again is a
// look at the agents' programs, whose answer reaches the screens with the next shell. A named
// subscription's label is its name, and disconnecting it removes it, its bots moved in the same
// write when the screen names where; the engine refuses a default one, and one a bot runs on with
// nowhere named. New bots of an agent start on the subscription the person chose. A folder that
// moved or changed is confirmed as still the person's. A named one is added in a folder the engine
// makes.
import {
  asRecord,
  CONNECTION_CHANGED,
  randomId,
  type FolderRemoval,
  type GatewayStamp,
} from "@clawtrate/core";
import { renamedMeanwhile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";
import { ACCOUNT_GONE, heldTo, heldToHello } from "./bots.ts";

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
 * How many added subscriptions' looks Providers' Refresh runs at once, and at most in one pass.
 * Each look starts the agent's program on the engine's computer, so two at a time keeps that
 * computer responsive while a long list still moves. Past 24, the passes take turns: each starts
 * with the subscriptions looked at least recently, never-looked-at first, so every one is reached.
 */
export const NAMED_LOOKS_AT_ONCE = 2;
export const NAMED_LOOKS_MAX = 24;

/** The connection as it is now: another engine, another target or another welcome is another. */
const connectionNow = (client: EngineClient) => {
  const { gatewayId, target, hello } = client.state.connection;
  return `${gatewayId}:${target}:${hello}`;
};

/** The engine as it is now, whatever connection reaches it. */
const engineNow = (client: EngineClient) => {
  const { gatewayId, target } = client.state.connection;
  return `${gatewayId}:${target}`;
};

/**
 * What a client remembers of its passes, in memory only, by engine: when each added subscription
 * was last sent a look (a count, not a time), and the pass running on each connection. It outlasts
 * a reconnect, so frequent reconnects never keep looking at the same first rows; nothing is kept
 * past the app's run, when each row says what the engine last found, or "Not checked yet".
 */
const passes = new WeakMap<
  EngineClient,
  Map<
    string,
    {
      sent: Map<string, number>;
      count: number;
      running: { on: string; pass: Promise<void> } | null;
    }
  >
>();

type LookOptions = { fresh?: true; keepRefusals?: true };

/**
 * Each added subscription looked at on its own folder, so its row on Providers says its own
 * sign-in: an agent's own is looked at with the agents. Only Providers, New bot and a Create that
 * waits ask (`named`), so no other screen starts a look of every folder.
 * - A pass takes `NAMED_LOOKS_MAX` at most, `NAMED_LOOKS_AT_ONCE` at a time, least recently sent
 *   first. A look counts once sent, refused or not: a refusal holds up none of the rest.
 * - A pass is bound to the connection it began on: once another welcome comes, nothing left is
 *   sent, and what wasn't sent stays first for the next pass.
 * - A second Refresh while a pass runs on the same connection starts none.
 * - A subscription no longer listed leaves the turns.
 * Nothing is written, and an answer changes nothing here: each row follows the engine's shell.
 */
function lookAtNamed(client: EngineClient, look: LookOptions): Promise<void> {
  let byEngine = passes.get(client);
  if (byEngine === undefined) passes.set(client, (byEngine = new Map()));
  const engine = engineNow(client);
  let known = byEngine.get(engine);
  if (known === undefined)
    byEngine.set(engine, (known = { sent: new Map(), count: 0, running: null }));
  const memory = known;
  const on = connectionNow(client);
  if (memory.running?.on === on) return memory.running.pass;
  const listed = client.state.accounts.accounts
    .filter(
      (account) =>
        account.kind === "subscription" &&
        account.subscription !== undefined &&
        account.subscription !== account.provider,
    )
    .map((account) => account.subscription!);
  for (const id of memory.sent.keys()) if (!listed.includes(id)) memory.sent.delete(id);
  const last = (id: string) => memory.sent.get(id) ?? -1;
  const left = listed
    .map((id, n) => ({ id, n }))
    .sort((a, b) => last(a.id) - last(b.id) || a.n - b.n)
    .slice(0, NAMED_LOOKS_MAX)
    .map(({ id }) => id);
  const lane = async (): Promise<void> => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) {
      if (connectionNow(client) !== on) return;
      memory.sent.set(next, ++memory.count);
      await client.call("agents.look", { subscription: next, ...look }).catch(() => undefined);
    }
  };
  const pass = Promise.all(Array.from({ length: NAMED_LOOKS_AT_ONCE }, lane)).then(() => {
    if (memory.running?.pass === pass) memory.running = null;
  });
  memory.running = { on, pass };
  return pass;
}

/** A fresh look can still return a cached answer while the program is updating. */
function namedAgent(client: EngineClient, subscription: string) {
  const { connection, accounts, engineAgents } = client.state;
  if (connection.status !== "connected" || !connection.scopes.includes("read"))
    throw new Error("This connection can't check subscriptions.");
  const plan = client.subscriptions()?.find((row) => row.id === subscription);
  if (
    !plan ||
    plan.isDefault !== false ||
    plan.agent === subscription ||
    plan.homeChanged ||
    !accounts.accounts.some(
      (row) =>
        row.kind === "subscription" &&
        row.id === `${plan.agent}:${subscription}` &&
        row.subscription === subscription &&
        row.provider === plan.agent,
    )
  )
    throw new Error(ACCOUNT_GONE);
  if (engineAgents?.some((row) => row.agent === plan.agent && row.updating))
    throw new Error("The program is updating.");
  return plan.agent;
}

/** Keep the answer on this connection. The shell can arrive before or after the answer. */
async function lookAtOne(
  client: EngineClient,
  subscription: string,
  stamp: GatewayStamp,
  look: LookOptions,
) {
  heldTo(client, stamp);
  const on = { ...stamp, hello: client.state.connection.hello };
  const agent = namedAgent(client, subscription);
  const answer = asRecord(await client.call("agents.look", { subscription, ...look }));
  heldToHello(client, on);
  if (
    namedAgent(client, subscription) !== agent ||
    answer === null ||
    answer.subscription !== subscription ||
    answer.agent !== agent ||
    answer.checkFailed !== undefined ||
    answer.signingIn === true ||
    answer.updating === true ||
    (answer.state !== "ready" &&
      answer.state !== "needs-plan" &&
      answer.state !== "not-signed-in" &&
      answer.state !== "not-found" &&
      answer.state !== "unknown")
  )
    throw new Error("The engine couldn't check this subscription.");
  return { subscription, agent, state: answer.state };
}

export const ACCOUNT_COMMANDS = {
  async refreshAccounts(command, { client }) {
    const look: LookOptions = command.fresh
      ? { fresh: true, ...(command.keepRefusals && { keepRefusals: true }) }
      : {};
    if ("subscription" in command || "stamp" in command) {
      const { subscription, stamp } = command;
      if (!subscription || !stamp || command.fresh !== true || command.named !== undefined)
        throw new Error(ACCOUNT_GONE);
      return lookAtOne(client, subscription, stamp, look);
    }
    await Promise.all([
      client.call("agents.look", look),
      command.named ? lookAtNamed(client, look) : null,
    ]);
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
    heldToHello(client, command.stamp, CONNECTION_CHANGED);
    const subscription = subscriptionOf(client, command.profileId);
    const agent = command.profileId.slice(0, -subscription.length - 1);
    await client.commandOnce("subscription.default.set", { agent, subscription }, randomId());
  },
  async confirmAccountHome(command, { client }) {
    heldToHello(client, command.stamp, CONNECTION_CHANGED);
    const subscriptionId = subscriptionOf(client, command.profileId);
    await client.commandOnce("subscription.home.confirm", { subscriptionId }, randomId());
  },
  // With no home, the engine makes the new subscription's own folder: the id it made is the one
  // the commit answers with.
  async addSubscription(command, { client }) {
    heldTo(client, command.stamp);
    const { made } = await client.command("subscription.add", {
      agent: command.agent,
      name: command.name,
    });
    const id = made[0];
    if (id === undefined) throw new Error("The engine didn't say which subscription it added.");
    return { profileId: `${command.agent}:${id}` };
  },
} satisfies Handlers;
