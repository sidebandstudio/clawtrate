// What an add and a removal of a computer share (#3873): the owner's own card, and the app's work,
// which goes on once it has begun, with a line in the task for how it ended.
import { randomUUID } from "node:crypto";
import { DECLINE, ENGINE_CARD } from "../chat/tables.ts";
import { COMPUTER_ADD_WORDS } from "../computer-adds.ts";
import { COMPUTER_REMOVE_WORDS } from "../computer-removals.ts";
import { COMPUTER_NAME_WORDS } from "../computer-renames.ts";
import type { ComputerOutcome } from "../computer-requests.ts";
import type { AskedFile } from "../wire/frames.ts";
import { answerOf, COMPUTERS_WORDS, computersRefusal, whileAsked } from "./computers.ts";
import {
  DECLINED,
  NOT_ANSWERED,
  STOPPED,
  goesOn,
  refuse,
  runningTurn,
  type ToolContext,
} from "./tool.ts";

const ALLOW = "allow_once";
/** Never Always allow: a yes is for this one computer. */
const OPTIONS = [
  { id: ALLOW, label: "Allow" },
  { id: DECLINE, label: "Decline" },
] as const;

/** The running turn's words, newest first, when they may ask the app now; else a refusal. */
export function mayAskApp(context: ToolContext): readonly string[] {
  const may = computersRefusal(context);
  return "refused" in may ? refuse(may.refused) : may.words;
}

/**
 * Puts the card up and returns once the owner allowed it, before `until`; else refuses, with nothing
 * done. `address` stands beside its words, never in them (`AgentRequest.address`).
 */
export async function ownersYes(
  context: ToolContext,
  card: { prompt: string; address?: string; files?: readonly AskedFile[]; unanswered?: true },
  until?: AbortSignal,
): Promise<void> {
  const { record } = context;
  const turnId = runningTurn(context);
  const request = {
    turnId,
    requestId: `${ENGINE_CARD}${randomUUID()}`,
    kind: "approval",
    ...card,
    options: [...OPTIONS],
    status: "open",
    ownerOnly: true,
    ...(context.itemId !== undefined && { itemId: context.itemId }),
  };
  const answer = await context.awaitAnswer(
    turnId,
    request.requestId,
    () => context.commit("turn.request", request).events.length > 0,
    until,
  );
  if (answer === undefined) {
    if (record.view((state) => state.request(turnId, request.requestId))?.status === "open")
      context.commit("turn.request", { ...request, status: "dismissed" });
    return refuse(goesOn(context) ? NOT_ANSWERED : STOPPED);
  }
  if (!("optionId" in answer) || answer.optionId !== ALLOW) return refuse(DECLINED);
  if (context.signal.aborted || !goesOn(context)) return refuse(STOPPED);
}

/** The same for a change the owner's app carries out. */
export async function askOwner(
  context: ToolContext,
  card: { prompt: string; address?: string },
): Promise<void> {
  await ownersYes(context, card);
  // Someone else's words can have joined the turn while the card was up.
  mayAskApp(context);
}

/** Resolves with nothing once `signal` aborts. */
const aborted = (signal: AbortSignal) =>
  new Promise<undefined>((resolve) => {
    const go = () => resolve(undefined);
    signal.addEventListener("abort", go, { once: true });
    if (signal.aborted) go();
  });

/**
 * Has the owner's app on another computer add or remove the computer `named` (an id of the engine's
 * own, or a name) once they allow it there: that app asks them, so no card is shown here. It says
 * only whether it was done, declined or didn't work. A call that ends first takes the question away;
 * once it was allowed, a line says how it ended, whichever way.
 */
export async function askThere(
  context: ToolContext,
  change: "add" | "remove",
  named: string,
  words: readonly string[],
): Promise<string> {
  const { botId, taskId, record } = context;
  const computers = context.computers!;
  const name = computers.nameOf(named) ?? named;
  const W = change === "add" ? COMPUTER_ADD_WORDS : COMPUTER_REMOVE_WORDS;
  /** What an answer to a question that was allowed says on its line; undefined for any other end. */
  const ended = (outcome: ComputerOutcome): string | undefined => {
    if (outcome.kind !== "answered" || !("asked" in outcome.answer)) return undefined;
    const { asked } = outcome.answer;
    if (asked === "declined") return undefined;
    return asked === "done"
      ? W.saidThere(record.view((state) => state.bot(botId))?.name ?? "", name)
      : W.notDoneThere(name, outcome.mac);
  };
  const line = (text: string | undefined) => {
    if (text !== undefined) context.commit(`computer.${change}.ended.bot`, { botId, taskId, text });
  };
  const { signal, release } = whileAsked(context);
  const sent = computers.askThere(`ask-${change}`, named, words, signal);
  const outcome = await context.waitsFor(Promise.race([sent, aborted(signal)]));
  release();
  if (outcome === undefined) {
    void sent
      .then((last) => line(last.kind === "gone" ? W.notKnown(name, last.mac) : ended(last)))
      .catch(() => {});
    return refuse(COMPUTERS_WORDS.ended);
  }
  line(ended(outcome));
  if (outcome.kind === "no-app")
    return refuse(
      outcome.older
        ? COMPUTER_NAME_WORDS.olderApp(outcome.mac)
        : COMPUTER_NAME_WORDS.noApp(outcome.mac),
    );
  if (outcome.kind === "answered" && "refused" in outcome.answer) {
    const { refused } = outcome.answer;
    if (refused === "not-found")
      return refuse(
        change === "add"
          ? COMPUTERS_WORDS.nothingToAdd(name, outcome.mac)
          : COMPUTERS_WORDS.nothingToRemove(name, outcome.mac),
      );
    if (refused === "too-soon") return refuse(COMPUTERS_WORDS.oneAMinute(outcome.mac));
  }
  const { answer, mac } = answerOf(outcome, COMPUTERS_WORDS.gone);
  if (!("asked" in answer)) return refuse(COMPUTERS_WORDS.gone(mac));
  if (answer.asked === "declined") return refuse(COMPUTERS_WORDS.notAllowedThere);
  if (answer.asked === "not-done") return refuse(W.notDoneThere(name, mac));
  const said = ended(outcome)!;
  return change === "add" ? COMPUTERS_WORDS.added(said) : COMPUTERS_WORDS.removed(said);
}

/**
 * Waits until the app has done what it was `sent` for the computer `name`, and returns that with
 * what writes its line. A call that ends first is refused, and the app goes on, as with one the
 * person pressed: a line says so at once, and how it ended (`ended`) takes its place, whichever
 * way. An engine that closes before that says it at its next start.
 */
export async function carriedThrough(
  context: ToolContext,
  kind: "computer.add" | "computer.remove",
  name: string,
  sent: Promise<ComputerOutcome>,
  ended: (outcome: ComputerOutcome) => string,
): Promise<{ outcome: ComputerOutcome; line: (text: string) => void }> {
  const { botId, taskId } = context;
  const line = (text: string, goesOnLine?: string) => {
    context.commit(`${kind}.ended.bot`, {
      ...{ botId, taskId, text },
      ...(goesOnLine !== undefined && { goesOn: goesOnLine }),
    });
  };
  const { signal, release } = whileAsked(context);
  const outcome = await context.waitsFor(Promise.race([sent, aborted(signal)]));
  release();
  if (outcome !== undefined) return { outcome, line: (text) => line(text) };
  const { events } = context.commit(`${kind}.goes-on.bot`, { botId, taskId, name });
  const said = events[0]?.payload.messageId;
  void sent
    .then((last) => line(ended(last), typeof said === "string" ? said : undefined))
    .catch(() => {});
  return refuse(COMPUTERS_WORDS.ended);
}
