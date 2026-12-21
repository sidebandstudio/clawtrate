// The owner's Google accounts from the engine's shell, as Settings shows them: each account, the
// abilities its sign-in holds Google's permission for, and each bot's abilities set to Allow.
import {
  GOOGLE_ABILITIES,
  MAX_GOOGLE_ACCOUNTS,
  type Bot,
  type ClawtrateState,
  type ConnectionsState,
  type GoogleAbility,
  type GoogleAccount,
} from "@clawtrate/core";
import type { ConnectionScope, Shell } from "@clawtrate/engine/wire";

/** The Google permission each ability needs, as the engine checks it. */
const NEEDS: Record<GoogleAbility, ConnectionScope> = {
  read: "gmail.readonly",
  draft: "gmail.compose",
  "calendar-read": "calendar.events.readonly",
};

/**
 * The accounts, for the owner alone: undefined for anyone else, or before an engine that sends
 * none. Each holds one entry for each of `bots`, the listed bots, with any grant on it, so one
 * bot's grants never push out another's. Ask counts as off: a bot is never asked at use. A stale
 * Allow, set before the bot last changed, is off too, kept apart so Settings can ask for a fresh
 * one. The same accounts keep their object.
 */
export function connectionsOf(
  state: ClawtrateState,
  shell: Shell,
  bots: readonly Bot[],
): ConnectionsState | undefined {
  if (!state.connection.scopes.includes("owner") || !shell.connections) return undefined;
  const accounts = shell.connections.slice(0, MAX_GOOGLE_ACCOUNTS).map((row): GoogleAccount => {
    const offered =
      row.state === "connected"
        ? GOOGLE_ABILITIES.filter((a) => row.scopes.includes(NEEDS[a]))
        : [];
    const access = bots.flatMap((bot): GoogleAccount["bots"] => {
      const grants = row.grants.filter((grant) => grant.botId === bot.id);
      if (grants.length === 0) return [];
      const allowedAs = (stale: boolean) =>
        GOOGLE_ABILITIES.filter((ability) =>
          grants.some(
            (grant) =>
              grant.capability === ability &&
              grant.mode === "allow" &&
              (grant.stale === true) === stale &&
              offered.includes(ability),
          ),
        );
      return [{ botId: bot.id, allowed: allowedAs(false), renew: allowedAs(true), stored: true }];
    });
    return {
      id: row.id,
      address: row.address,
      state: row.state,
      // An engine from before the identity check sends no `confirmed`: its accounts are confirmed.
      confirmed: row.confirmed !== false,
      offered,
      // An engine that says whether each grant still works sends `confirmed` either way: decided
      // from what it sends, never by trying a command.
      grantsKnown: row.confirmed !== undefined,
      bots: access,
    };
  });
  const held = state.connections;
  if (
    held?.reviewed === shell.sequence &&
    JSON.stringify(held.accounts) === JSON.stringify(accounts)
  )
    return held;
  return { reviewed: shell.sequence, accounts };
}
