// What an add and a removal of a computer share (#3873): the owner's own card, and the app's work,
// which goes on once it has begun, with a line in the task for how it ended.
import { randomUUID } from "node:crypto";
import { ENGINE_CARD } from "../chat/tables.ts";
import type { ComputerOutcome } from "../computer-requests.ts";
import { DECLINE } from "../turns/commands.ts";
import { DECLINED, NOT_ANSWERED, STOPPED } from "./asking.ts";
import { COMPUTERS_WORDS, computersRefusal, whileAsked } from "./computers.ts";
import { goesOn, refuse, runningTurn, type ToolContext } from "./tool.ts";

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
 * Puts the card up and returns once the owner allowed it; else refuses, with nothing done.
 * `address` stands beside its words, never in them (`AgentRequest.address`).
 */
export async function askOwner(
  context: ToolContext,
  card: { prompt: string; address?: string },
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
  );
  if (answer === undefined) {
    if (record.view((state) => state.request(turnId, request.requestId))?.status === "open")
      context.commit("turn.request", { ...request, status: "dismissed" });
    return refuse(goesOn(context) ? NOT_ANSWERED : STOPPED);
  }
  if (!("optionId" in answer) || answer.optionId !== ALLOW) return refuse(DECLINED);
  if (context.signal.aborted || !goesOn(context)) return refuse(STOPPED);
  // Someone else's words can have joined the turn while the card was up.
  mayAskApp(context);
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
  const left = new Promise<undefined>((resolve) => {
    const go = () => resolve(undefined);
    signal.addEventListener("abort", go, { once: true });
    if (signal.aborted) go();
  });
  const outcome = await context.waitsFor(Promise.race([sent, left]));
  release();
  if (outcome !== undefined) return { outcome, line: (text) => line(text) };
  const { events } = context.commit(`${kind}.goes-on.bot`, { botId, taskId, name });
  const said = events[0]?.payload.messageId;
  void sent
    .then((last) => line(ended(last), typeof said === "string" ? said : undefined))
    .catch(() => {});
  return refuse(COMPUTERS_WORDS.ended);
}
