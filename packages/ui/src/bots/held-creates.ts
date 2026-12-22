// The Creates that no open dialog holds (#3931): New bot, or first setup, closed while one waited,
// or the window moved to another engine. Each goes again by itself once the window is on its
// engine, under its own id, so the engine answers with the bot it made, never a second one.

import { gatewayStamp, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { useEffect, useSyncExternalStore } from "react";
import { sameShown } from "../stamp.ts";
import {
  answeredAway,
  canFinish,
  choiceGoneAway,
  comesDue,
  connectionKey,
  createCommand,
  createGoing,
  createHeld,
  createsAway,
  createsVersion,
  goAgain,
  keptAttempt,
  madeAlready,
  onCreates,
  type CreateAttempt,
} from "./first-request.ts";

type Bridge = Pick<ClawtrateBridge, "getState" | "invoke" | "send">;

/** The Create to finish on this engine now, if this connection may make bots there. */
function dueAway(state: ClawtrateState): { attempt: CreateAttempt; first: boolean } | null {
  const { connection } = state;
  if (connection.status !== "connected" || connection.saved) return null;
  if (!connection.canManage || !connection.canOperate) return null;
  for (const first of [false, true]) {
    const attempt = keptAttempt(connection.gatewayId, first);
    if (attempt?.unconfirmed !== true || attempt.told) continue;
    if (createGoing(attempt) || createHeld(attempt)) continue;
    if (comesDue(attempt, state.bots, connection)) return { attempt, first };
  }
  return null;
}

/** The subscriptions as this connection read them, that Create's looked at. */
const accountsRead = ({ accounts, connection }: ClawtrateState, { choices }: CreateAttempt) =>
  accounts.status === "ready" &&
  accounts.modelsStatus === "ready" &&
  accounts.readOn !== null &&
  sameShown(accounts.readOn, connection) &&
  accounts.accounts.find((each) => each.id === choices.account)?.status !== "unchecked";

async function finish(bridge: Bridge): Promise<void> {
  const state = bridge.getState();
  const due = dueAway(state);
  if (!due || !accountsRead(state, due.attempt)) return;
  const { attempt, first } = due;
  const { choices } = attempt;
  const computer = state.connection.computer ?? "this computer";
  // Never a bot that can't answer: that is said, and what was typed is kept.
  if (!canFinish(attempt, state.accounts, computer)) return void choiceGoneAway(attempt, first);
  const already = madeAlready(attempt, state.accounts, computer);
  const tried = goAgain(
    attempt,
    state.bots.map((bot) => bot.id),
    connectionKey(state.connection),
    first,
  );
  const answer = already
    ? { made: already }
    : await bridge.invoke(createCommand(choices, gatewayStamp(state.connection), tried.id)).then(
        (made) => ({ made }),
        (error: unknown) => ({ error }),
      );
  answeredAway(tried, first, answer, bridge.getState().connection, true);
}

export function useHeldCreates(bridge: Bridge, state: ClawtrateState): void {
  useSyncExternalStore(onCreates, createsVersion, createsVersion);
  const engine = state.connection.gatewayId;
  useEffect(() => {
    if (engine !== null) createsAway(engine);
  }, [engine]);
  const due = dueAway(state)?.attempt ?? null;
  const ready = due !== null && accountsRead(state, due);
  const looks = due !== null && !ready ? connectionKey(state.connection) : null;
  useEffect(() => {
    if (looks !== null) void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [bridge, looks]);
  useEffect(() => {
    if (ready) void finish(bridge);
  }, [bridge, ready, due]);
}
