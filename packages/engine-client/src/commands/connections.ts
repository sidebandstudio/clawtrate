// The owner's choices on a Google account: a bot's abilities set to Allow or Off, a disconnect,
// and the account's recent attempts. Each is held to the connection the window drew them on.
import {
  GOOGLE_ABILITIES,
  type GoogleAbility,
  type GoogleAccount,
  type GoogleActivity,
  type HelloStamp,
} from "@clawtrate/core";
import type { ConnectionAccess, ConnectionCapability } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldToHello } from "./bots.ts";

/** Who would lose access changed after the owner was shown it: they are asked again. */
export const ACCESS_CHANGED = "Who has access changed. Check again before you disconnect.";

/** Every capability a grant can hold: what Remove turns off on an engine without `grant.remove`. */
const CAPABILITIES: readonly ConnectionCapability[] = [
  "read",
  "draft",
  "send",
  "calendar-read",
  "calendar-change",
];

/** Pages of 100 read at most: the engine keeps 1,000 attempts across its accounts. */
const MAX_PAGES = 10;

/** The account as the owner's state has it now, on the connection the window drew. */
function ownAccount(client: EngineClient, stamp: HelloStamp, connectionId: string) {
  heldToHello(client, stamp);
  const account = client.state.connections?.accounts.find((each) => each.id === connectionId);
  if (!client.state.connection.scopes.includes("owner") || !account) throw new NotAvailable();
  return account;
}

/** Each bot with any ability allowed on the account, once, in order. */
export const botsWithAccess = (bots: GoogleAccount["bots"]): string[] =>
  bots
    .filter((each) => each.allowed.length > 0)
    .map((each) => each.botId)
    .sort();

const isAbility = (value: string): value is GoogleAbility =>
  (GOOGLE_ABILITIES as readonly string[]).includes(value);

export const CONNECTION_COMMANDS = {
  async setGoogleAccess({ stamp, connectionId, botId, abilities, mode, reviewed }, { client }) {
    const account = ownAccount(client, stamp, connectionId);
    // Only a confirmed, connected account offers access, and only what its sign-in holds.
    if (
      mode === "allow" &&
      (!account.confirmed ||
        account.state !== "connected" ||
        !abilities.every((each) => account.offered.includes(each)))
    )
      throw new NotAvailable();
    // The first change is held to what the owner saw; each next one to the change before it.
    let seen = reviewed;
    for (const capability of abilities) {
      const { sequence } = await client.command("grant.set", {
        connectionId,
        botId,
        capability,
        mode,
        reviewed: seen,
      });
      seen = sequence;
    }
  },
  // Every grant the bot holds on the account goes, whatever its value: the engine finds them, so
  // nothing this window lists or leaves out decides what is taken.
  async removeGoogleAccess({ stamp, connectionId, botId, reviewed }, { client }) {
    ownAccount(client, stamp, connectionId);
    try {
      await client.command("grant.remove", { connectionId, botId, reviewed });
    } catch (error) {
      if (!(error instanceof EngineRefusal && error.reason === "unknown command")) throw error;
      // An engine from before takes it as an Off of every capability, each held to the one before.
      let seen = reviewed;
      for (const capability of CAPABILITIES) {
        ({ sequence: seen } = await client.command("grant.set", {
          connectionId,
          botId,
          capability,
          mode: "off",
          reviewed: seen,
        }));
      }
    }
  },
  async disconnectGoogle({ stamp, connectionId, losing }, { client }) {
    const account = ownAccount(client, stamp, connectionId);
    if (account.state === "disconnected") throw new NotAvailable();
    if (botsWithAccess(account.bots).join("\n") !== [...losing].sort().join("\n"))
      throw new Error(ACCESS_CHANGED);
    await client.call("connection.disconnect", { connectionId, confirmed: true });
  },
  async readGoogleActivity({ stamp, connectionId, since }, { client, signal }) {
    const found: GoogleActivity[] = [];
    let before: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      ownAccount(client, stamp, connectionId);
      const answer = (await client.read("connection.log", {
        connectionId,
        ...(before !== undefined && { before }),
      })) as { entries: ConnectionAccess[]; before?: number };
      if (signal.aborted) break;
      ownAccount(client, stamp, connectionId);
      for (const entry of answer.entries) {
        if (entry.at < since || !isAbility(entry.capability)) continue;
        // A name only for the bot that tried: a later bot can take its id.
        const bot = client.bot(entry.botId);
        found.push({
          id: entry.id,
          at: entry.at,
          botId: entry.botId,
          botName: bot && bot.botSequence === entry.botSequence ? bot.name : null,
          ability: entry.capability,
          outcome: entry.outcome,
        });
      }
      const last = answer.entries.at(-1);
      if (answer.before === undefined || last === undefined || last.at < since) break;
      before = answer.before;
    }
    return found;
  },
} satisfies Handlers;
