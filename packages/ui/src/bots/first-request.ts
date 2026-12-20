// New bot's optional first request (#3734): something for the new bot to do now, apart from its
// job (what it does over time, kept as its instructions) and from the subscription it runs on.
// Create makes the bot and sends nothing; Create and ask makes it and sends the request, exactly
// as written, once, in its main conversation. A Create whose answer was lost is tried again under
// the same id, so the engine answers it with the bot it made, never a second one.

import {
  CHANGED_WHILE_CHOOSING,
  HostReplyLost,
  MAX_MESSAGE_CHARS,
  randomId,
  type GatewayStamp,
} from "@clawtrate/core";
import { recall, remember } from "./memory.ts";
import type { SetupAsk } from "./setup-ask.ts";

export const FIRST_REQUEST = "First request";
export const FILL_EXAMPLE = "Fill in an example";
/** The one example a press fills in: useful whatever the bot's job is, and safe to send as is. */
export const FIRST_REQUEST_EXAMPLE =
  "Tell me what you'll do first, and what you need from me to start.";
export const CREATE = "Create";
export const CREATE_AND_ASK = "Create and ask";
/** As long as a message the composer sends. */
export const MAX_FIRST_REQUEST_CHARS = MAX_MESSAGE_CHARS;

export const requestPlaceholder = (bot: string) => `Something for ${bot} to do now`;

/** The line under the field: what each button sends. */
export const requestLine = (bot: string, request: string) =>
  requestGiven(request)
    ? `${CREATE_AND_ASK} sends exactly this to ${bot}, once. ${CREATE} sends nothing.`
    : `Optional. With nothing here, ${CREATE} opens ${bot}'s chat and sends nothing.`;

/** Said above Create when the last Create's answer never came. */
export const unconfirmedWords = (bot: string) =>
  `Clawtrate couldn't confirm that ${bot} was made. Try again: if it was, it opens, and no second one is made.`;

/** The new bot's chat, when its first request couldn't be sent: the request is kept, to send. */
export const requestNotSentWords = (bot: string) => `Your first request to ${bot} wasn't sent.`;
export const sendRequestWords = (bot: string) => `Ask ${bot}`;

/** What is sent: the request as the field shows it, without the blank lines around it. */
export const requestText = (request: string) => request.trim();
export const requestGiven = (request: string) => requestText(request) !== "";

/**
 * What a failed Create says of the bot. `unconfirmed`: it may have been made (the answer was
 * lost, or the first Create still waits). `not-sent`: this Create never reached the engine.
 * `refused`: the engine answered, and made nothing by it. Electron passes only an error's words,
 * after its own prefix, so the words decide too.
 */
export function createOutcome(error: unknown): "unconfirmed" | "not-sent" | "refused" {
  const name = error instanceof Error ? error.name : "";
  const words = error instanceof Error ? error.message : String(error);
  if (
    error instanceof HostReplyLost ||
    name === "OutcomeUnknownError" ||
    name === "HostReplyLost" ||
    /didn't confirm|already waiting for the engine's answer|Lost the preview host/.test(words)
  )
    return "unconfirmed";
  if (
    /Not connected to the (engine|preview host)/.test(words) ||
    words.includes(CHANGED_WHILE_CHOOSING)
  )
    return "not-sent";
  return "refused";
}

/**
 * One Create, from its first press until the engine's answer is known: its id, which every try
 * sends, and whether an answer was lost (`unconfirmed`). Kept until the app quits, as the draft
 * is, so a dialog closed while it waits tries the same Create when it opens again.
 */
export type CreateAttempt = { id: string; unconfirmed: boolean };

const KEPT = "new-bot-create";

export const keptAttempt = () => recall<CreateAttempt>(KEPT);

/** The attempt a press sends under: the one standing, or a new one. */
export function attemptFor(standing: CreateAttempt | null): CreateAttempt {
  const attempt = standing ?? { id: randomId(), unconfirmed: false };
  remember(KEPT, attempt);
  return attempt;
}

/**
 * What stands after a Create failed: nothing once the engine refused it, so the next press is a
 * new Create; the same attempt when this try never went; marked unconfirmed when the answer was
 * lost, until a later try is answered.
 */
export function attemptAfter(attempt: CreateAttempt, error: unknown): CreateAttempt | null {
  const outcome = createOutcome(error);
  const next =
    outcome === "refused"
      ? null
      : outcome === "unconfirmed"
        ? { ...attempt, unconfirmed: true }
        : attempt;
  remember(KEPT, next);
  return next;
}

/** The bot was made: the next New bot is a new Create. */
export const attemptDone = () => remember(KEPT, null);

/**
 * The first request of a bot made with Create and ask, sent once in its main conversation as soon
 * as it opens, on the connection New bot was read on (`setup-ask.ts`). On the engine its message
 * id comes from the Create's (`attempt`), so the same Create never sends it twice. None for a
 * blank request.
 */
export function firstRequestAsk(
  botId: string,
  request: string,
  stamp: GatewayStamp,
  attempt: Pick<CreateAttempt, "id"> | null,
): SetupAsk | undefined {
  const text = requestText(request);
  if (text === "") return undefined;
  const id = attempt ? `${attempt.id}:ask` : randomId();
  return { botId, text, stamp, state: "send", id, request: true };
}
