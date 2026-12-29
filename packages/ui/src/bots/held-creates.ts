// The Creates that no open dialog holds (#3931): New bot, or first setup, closed while one waited,
// or the window moved to another engine. Each goes again by itself once the window is on its
// engine, under its own id, so the engine answers with the bot it made, never a second one.

import {
  gatewayStamp,
  HostReplyLost,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { useEffect, useSyncExternalStore } from "react";
import { sameShown } from "../stamp.ts";
import {
  COST_CHANGED,
  costChanged,
  createCommand,
  createOutcome,
  requestGiven,
  requestText,
  type CreateAttempt,
} from "./first-request.ts";
import {
  answeredAway,
  attemptAfter,
  canFinish,
  choiceGoneAway,
  comesDue,
  connectionKey,
  createBecame,
  createGoing,
  createHeld,
  createsAway,
  formIsBack,
  createsVersion,
  goAgain,
  keptAttempt,
  madeAlready,
  onCreates,
} from "./first-request-window.ts";
import { requestFound, requestIdOf } from "./request-kept.ts";
import { askedAlone, endForm, freeForm, pressedForms } from "./bot-forms.ts";
import { awaitsLook } from "./words.ts";

/** The engine refuses a name with nothing in it. */
const NO_NAME = " ";

type PressedForm = ReturnType<typeof pressedForms>[number];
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
  accounts.accounts.every(
    (each) =>
      each.id !== choices.account ||
      (each.status !== "unchecked" && !awaitsLook(each, connection.computer ?? "this computer")),
  );

async function finish(bridge: Bridge): Promise<void> {
  const state = bridge.getState();
  const due = dueAway(state);
  if (!due || !accountsRead(state, due.attempt)) return;
  const { attempt, first } = due;
  const { choices } = attempt;
  const computer = state.connection.computer ?? "this computer";
  if (attempt.made === undefined && costChanged(choices, state.accounts))
    return askWhatBecame(bridge, state, attempt, first);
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
  const now = bridge.getState();
  answeredAway(tried, first, answer, now.connection, true, costChanged(choices, now.accounts));
}

/** One whose model costs other than its press showed never goes again: the engine only says if it made the bot. */
async function askWhatBecame(
  bridge: Bridge,
  state: ClawtrateState,
  attempt: CreateAttempt,
  first: boolean,
): Promise<void> {
  const bots = state.bots.map((bot) => bot.id);
  const asked = goAgain(attempt, bots, connectionKey(state.connection), first);
  const became = await createBecame(bridge, asked);
  // Asked again once a bot is listed, or on the next connection.
  if (became === "later" || became === "never") {
    const waits = attemptAfter(asked, new HostReplyLost(), first);
    if (became === "never" && waits) choiceGoneAway(waits, first);
    return;
  }
  const answer = became === "not-made" ? { error: new Error(COST_CHANGED) } : became;
  answeredAway(asked, first, answer, bridge.getState().connection, true, true);
}

/** The forms an earlier start left whose Create is asked about now, by their ids. */
const asking = new Set<string>();
/**
 * Asks the engine which bot the Create of `form` made (#6638), by its id: with a name no bot can have,
 * so an engine that never had it makes none, now or when it still comes.
 */
async function findMade(bridge: Bridge, on: string, form: PressedForm): Promise<void> {
  const { id, create } = form;
  if (asking.has(id)) return;
  asking.add(id);
  try {
    const { botId, createdAt: made } = await bridge.invoke({
      ...{ type: "createBot", name: NO_NAME, avatar: null, account: null },
      ...{ provider: create.provider, model: "default", effort: null, permissions: "ask" },
      ...{ stamp: gatewayStamp(bridge.getState().connection), commandId: create.id },
    });
    // As it was last written, also since its press.
    const words = [form.request, create.request].map(requestText).find(requestGiven);
    // With no room to keep it for its bot, the form stands, and is asked about at the next start.
    if (!words || requestFound({ on, botId, made }, form.send ?? requestIdOf(id), words))
      endForm(on, id);
  } catch (error) {
    // Not said yet: asked again on the next connection. Else it made none that is there.
    if (createOutcome(error) === "refused") {
      freeForm(on, id);
      formIsBack();
    }
  } finally {
    asking.delete(id);
  }
}

export function useHeldCreates(bridge: Bridge, state: ClawtrateState): void {
  useSyncExternalStore(onCreates, createsVersion, createsVersion);
  const engine = state.connection.gatewayId;
  useEffect(() => {
    if (engine !== null) createsAway(engine);
  }, [engine]);
  const { connection, discovery } = state;
  const asks =
    connection.engine === true &&
    connection.status === "connected" &&
    connection.saved === undefined &&
    connection.canManage &&
    connection.canOperate &&
    discovery.botsRead?.gatewayId === engine
      ? connectionKey(connection)
      : null;
  useEffect(() => {
    if (asks === null || engine === null) return;
    for (const form of pressedForms(engine))
      void askedAlone(form.id, () => findMade(bridge, engine, form)).catch(() => {});
  }, [bridge, engine, asks]);
  const due = dueAway(state)?.attempt ?? null;
  const ready = due !== null && accountsRead(state, due);
  const looks = due !== null && !ready ? connectionKey(state.connection) : null;
  useEffect(() => {
    if (looks !== null) void bridge.send({ type: "refreshAccounts", named: true }).catch(() => {});
  }, [bridge, looks]);
  useEffect(() => {
    if (ready) void finish(bridge);
  }, [bridge, ready, due]);
}
