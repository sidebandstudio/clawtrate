// The owner's Google accounts from the engine's shell, as Settings shows them: each account, the
// abilities its sign-in holds Google's permission for, and each bot's abilities set to Allow.
import {
  GOOGLE_ABILITIES,
  MAX_BOTS,
  MAX_GOOGLE_ACCOUNTS,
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

const isAbility = (value: string): value is GoogleAbility =>
  (GOOGLE_ABILITIES as readonly string[]).includes(value);

/**
 * The accounts, for the owner alone: undefined for anyone else, or before an engine that sends
 * none. Ask counts as off: a bot is never asked at use. A stale Allow, set before the bot last
 * changed, is off too, kept apart so Settings can ask for a fresh one. The same accounts keep
 * their object.
 */
export function connectionsOf(state: ClawtrateState, shell: Shell): ConnectionsState | undefined {
  if (!state.connection.scopes.includes("owner") || !shell.connections) return undefined;
  const accounts = shell.connections.slice(0, MAX_GOOGLE_ACCOUNTS).map((row): GoogleAccount => {
    const offered =
      row.state === "connected"
        ? GOOGLE_ABILITIES.filter((a) => row.scopes.includes(NEEDS[a]))
        : [];
    const allowed: GoogleAccount["allowed"] = [];
    const renew: GoogleAccount["renew"] = [];
    const stored: GoogleAccount["stored"] = [];
    for (const { botId, capability, mode, stale } of row.grants) {
      if (mode === "allow" && isAbility(capability) && offered.includes(capability))
        (stale ? renew : allowed).push({ botId, ability: capability });
      if (isAbility(capability)) stored.push({ botId, ability: capability });
    }
    return {
      id: row.id,
      address: row.address,
      state: row.state,
      // An engine from before the identity check sends no `confirmed`: its accounts are confirmed.
      confirmed: row.confirmed !== false,
      offered,
      allowed: allowed.slice(0, 3 * MAX_BOTS),
      renew: renew.slice(0, 3 * MAX_BOTS),
      stored: stored.slice(0, 3 * MAX_BOTS),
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
