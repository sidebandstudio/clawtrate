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
import type { ConnectionScope, Shell, ShellConnection } from "@clawtrate/engine/wire";

/** The Google permission each ability needs, as the engine checks it. */
const NEEDS: Record<GoogleAbility, ConnectionScope> = {
  read: "gmail.readonly",
  draft: "gmail.compose",
  "calendar-read": "calendar.events.readonly",
};

/**
 * The Ask on drafts the engine sets beside a bot's Ask to send, and keeps once sending is off. It
 * allows nothing and nobody chose it, so on its own it is no access.
 */
const leftBySend = ({ capability, mode }: ShellConnection["grants"][number]) =>
  capability === "draft" && mode === "ask";

/**
 * The accounts, for the owner alone: undefined for anyone else, or before an engine that sends
 * none. Each holds one entry for each of `bots`, the listed bots, with any grant on it, so one
 * bot's grants never push out another's. Ask counts as off: a bot is never asked at use. A stale
 * Allow, set before the bot last changed, is off too, kept apart so Settings can ask for a fresh
 * one. Sending is apart from these: Ask or a stale Ask, as recorded, on a connected, confirmed
 * account whose sign-in may send, and anything else is off. An account that isn't connected offers
 * nothing and says what its kept sign-in had (`held`). An account says when its removal waits
 * (`revokePending`), a bot's entry when its access is paused (`paused`) and, for each ability its sign-in doesn't hold, whether its permission was
 * removed or not granted. The same accounts keep their object.
 */
export function connectionsOf(
  state: ClawtrateState,
  shell: Shell,
  bots: readonly Bot[],
): ConnectionsState | undefined {
  if (!state.connection.scopes.includes("owner") || !shell.connections) return undefined;
  const accounts = shell.connections.slice(0, MAX_GOOGLE_ACCOUNTS).map((row): GoogleAccount => {
    const permitted = GOOGLE_ABILITIES.filter((a) => row.scopes.includes(NEEDS[a]));
    const offered = row.state === "connected" ? permitted : [];
    const maySend =
      row.state === "connected" && row.confirmed === true && row.scopes.includes("gmail.compose");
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
      const send = maySend
        ? grants.find((grant) => grant.capability === "send" && grant.mode === "ask")
        : undefined;
      return [
        {
          botId: bot.id,
          allowed: allowedAs(false),
          renew: allowedAs(true),
          ...(send && { send: send.stale === true ? ("stale" as const) : ("ask" as const) }),
          stored: grants.some((grant) => !leftBySend(grant)),
          ...(row.heldBots?.includes(bot.id) && { paused: true as const }),
        },
      ];
    });
    // Each ability its sign-in doesn't hold, by the reason the engine recorded for its permission.
    const scopeLoss = GOOGLE_ABILITIES.flatMap((ability) => {
      const loss = row.scopes.includes(NEEDS[ability])
        ? undefined
        : row.scopeLoss?.find((each) => each.scope === NEEDS[ability]);
      return loss && (loss.reason === "removed" || loss.reason === "not-granted")
        ? [{ ability, reason: loss.reason }]
        : [];
    });
    return {
      id: row.id,
      address: row.address,
      state: row.state,
      // Confirmed only when the engine says so: one from before says nothing of it.
      confirmed: row.confirmed === true,
      offered,
      ...(row.state !== "connected" && permitted.length > 0 && { held: permitted }),
      // An engine that says whether each grant still works sends `confirmed` either way: decided
      // from what it sends, never by trying a command.
      grantsKnown: row.confirmed !== undefined,
      bots: access,
      ...(row.revokePending === true && { revokePending: true as const }),
      ...(row.readsAsk === true && { readsAsk: true as const }),
      ...(scopeLoss.length > 0 && { scopeLoss }),
    };
  });
  // An older engine with a team can't say whether the owner is alone again.
  const readsAsk = accounts.length === 0 && (shell.connectionReadsAsk ?? shell.you !== undefined);
  const held = state.connections;
  if (
    held?.reviewed === shell.sequence &&
    (held.readsAsk === true) === readsAsk &&
    JSON.stringify(held.accounts) === JSON.stringify(accounts)
  )
    return held;
  return { reviewed: shell.sequence, accounts, ...(readsAsk && { readsAsk: true as const }) };
}
