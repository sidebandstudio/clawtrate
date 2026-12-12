// A bot's question that outlives the gateway's wait. The gateway keeps an `ask_user` question for
// an hour at most, then tells the bot to go on. Clawtrate's guide asks the bot to mark the kind in
// the question's `id`, which the gateway keeps as written:
// - `needs_…`: it can't go on without the answer. With none, the bot stops and says it is waiting;
//   the card stays open, with its options and field, for as long as it takes.
// - `default_…`: it goes ahead with its first option after the wait, and the card says so.
// - anything else: a question that ran out says how long it waited.
// All of it rests on the bot following the guide: stock OpenClaw enforces none of it.
//
// A card's state is read from the order of the conversation's own record and nothing else: it is
// open while no message of the person's follows its call, and closed for good once one does,
// whatever that message says. Nothing here reads a message's words or compares times with it. A
// press sends one ordinary message whose id (the gateway's `idempotencyKey`) is fixed by the call,
// from opaque ids the gateway made, so every press of the same card is the same message.
//
// A call is late only on positive evidence that its wait ran out: the gateway's own question record
// for that call said `expired`, or, where this client never saw how it ended, the call lasted at
// least its wait (a dismissal ends it sooner, with the same `no_answer`). The gateway names its
// question record after the run and the call (`askUserQuestionId`), so a record pairs with exactly
// one call.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { asRecord, isPersonsOwn, type RawRecord } from "./mapping.ts";
import {
  isTerminal,
  type OutgoingMessage,
  type OutgoingStatus,
  type QuestionCard,
  type Run,
  type Step,
} from "./runs.ts";
import type { Transcript, TranscriptItem } from "./types.ts";

/**
 * The id the gateway gives the question an `ask_user` call asks: `ask_` and
 * the first 32 hex characters of SHA-256 over its run id (else its session
 * key), a NUL, and the call's id (OpenClaw 2026.10.6 `buildAskUserQuestionId`); in this file, beside
 * what pairs a record with its call, so it loads before the actions it never needs.
 * It is computed before the call's input is checked, and the question is
 * registered only when the input is valid: a call that failed first has no
 * question, and a question is matched to its call by this id, never by order.
 */
export function askUserQuestionId(runIdOrSessionKey: string, toolCallId: string): string {
  return `ask_${sha256Hex(utf8Bytes(`${runIdOrSessionKey.trim()}\0${toolCallId}`)).slice(0, 32)}`;
}

export type QuestionKind = "needs" | "default" | "plain";

/** A question's kind, from its `id`'s prefix and nothing else of what the bot wrote. */
export function questionKind(id: string | null | undefined): QuestionKind {
  return id?.startsWith("needs_") ? "needs" : id?.startsWith("default_") ? "default" : "plain";
}

/** The free text the X answers a live `needs_` question with: a skip, in the person's own words. */
export const SKIP_ANSWER = "Skipped. Don't do anything that needed my answer.";
const SKIPPED = "skipped. Don't do anything that needed my answer.";

/** The gateway's own wait limits for `ask_user` (all pinned versions): 30 s to an hour, 15 min. */
const MIN_WAIT_S = 30;
const MAX_WAIT_S = 3600;
const DEFAULT_WAIT_S = 900;
/** A timer fires at its time or after it; this much is allowed for the call's own timestamps. */
const WAIT_SLACK_MS = 1_000;

/** What an `ask_user` call keeps of its arguments (`projectAskUser`), as the card reads them. */
export type LateQuestionItem = { id: string; question: string; options: string[] };

export type LateQuestionState =
  /** A `needs_` question with no message of the person's after it: open, options and field. */
  | "open"
  /** A `default_` one: the bot said it would go with its first option. It still takes an answer. */
  | "went-default"
  /** Any other: the bot was free to carry on. It still takes an answer. */
  | "carried-on"
  /** A message of the person's follows it: one line, nothing offered. */
  | "closed";

export type LateQuestion = {
  /** `late:<run>:<call>`; one card per call. */
  id: string;
  runId: string;
  toolCallId: string;
  stepId: string;
  kind: QuestionKind;
  questions: LateQuestionItem[];
  /** How long the gateway waited, from the call's own `timeoutSeconds` as the gateway takes it. */
  waitMs: number;
  state: LateQuestionState;
  askedAt: number | null;
  /** The ids the gateway's question record of this call can have (`askUserQuestionId`). */
  gatewayIds: string[];
};

const str = (value: unknown) => (typeof value === "string" ? value : null);

/** The call's questions, as kept: ids, sentences and options' labels. */
function itemsOf(args: RawRecord | null | undefined): LateQuestionItem[] {
  const list = Array.isArray(args?.questions) ? args.questions : [];
  return list.flatMap((raw) => {
    const item = asRecord(raw);
    const question = str(item?.question)?.trim();
    if (!item || !question) return [];
    const options = (Array.isArray(item.options) ? item.options : [])
      .map((option) => str(option)?.trim())
      .filter((label): label is string => !!label);
    return [{ id: str(item.id)?.trim() ?? "", question, options }];
  });
}

/** What the gateway's result says: its details' `status`, or the JSON object its text ends with. */
function outcomeOf(step: Step): string | null {
  const status = str(step.details?.status);
  if (status) return status;
  const text = step.result?.text ?? "";
  const start = text.lastIndexOf("\n\n{");
  if (start === -1) return null;
  try {
    return str(asRecord(JSON.parse(text.slice(start + 2)))?.status);
  } catch {
    return null;
  }
}

/** A message of the person's still on its way: it follows everything history holds. */
const ON_ITS_WAY: ReadonlySet<OutgoingStatus> = new Set<OutgoingStatus>([
  "awaiting-access",
  "held",
  "queued",
  "sending",
  "sent",
  "checking",
  "unconfirmed",
  "unknown",
]);

/** Whether a message in the outbox is still on its way: it follows everything history holds. */
export const onItsWay = (status: OutgoingStatus) => ON_ITS_WAY.has(status);

/** The wait the gateway took for a call: its `timeoutSeconds`, clamped as the gateway clamps it. */
function waitOf(args: RawRecord | null | undefined): number {
  const given = Number(args?.timeoutSeconds);
  const seconds = Number.isInteger(given)
    ? Math.min(MAX_WAIT_S, Math.max(MIN_WAIT_S, given))
    : DEFAULT_WAIT_S;
  return seconds * 1000;
}

/**
 * The questions of a conversation whose wait ran out, as cards. One pass over the record: where
 * each call sits among the items, and where the person's last message does.
 */
export function selectLateQuestions(input: {
  sessionKey: string;
  runs: Run[];
  items: TranscriptItem[];
  /** Messages from another session: never the person's last message. */
  interSession: Transcript["interSession"];
  outbox: OutgoingMessage[];
  questions: QuestionCard[];
}): LateQuestion[] {
  // Where each call is in the record: by its run and call, or by the call alone for a row that
  // names no run. The first place a call is seen is its place.
  const callAt = new Map<string, number>();
  const itemAt = new Map<string, number>();
  let lastPerson = -1;
  input.items.forEach((item, index) => {
    itemAt.set(item.id, index);
    if (isPersonsOwn(item, input.interSession)) lastPerson = index;
    if (item.role !== "assistant") return;
    for (const block of item.blocks) {
      if (block.kind !== "tool-call") continue;
      const at = item.runId ? `${item.runId}\0${block.callId}` : block.callId;
      if (!callAt.has(at)) callAt.set(at, index);
    }
  });
  // A message still on its way follows every call history holds.
  const sending = input.outbox.some((message) => ON_ITS_WAY.has(message.status));
  const records = new Map(input.questions.map((card) => [card.id, card]));
  const out: LateQuestion[] = [];
  for (const run of input.runs)
    for (const step of run.steps) {
      if (step.toolName !== "ask_user" || !step.toolCallId) continue;
      const items = itemsOf(step.args);
      // Fewer than two answers to choose from: never a question the gateway asked.
      if (items.length === 0 || items.some((item) => item.options.length < 2)) continue;
      const callId = step.toolCallId;
      const gatewayIds = [
        askUserQuestionId(run.id, callId),
        askUserQuestionId(input.sessionKey, callId),
      ];
      const record = gatewayIds.map((id) => records.get(id)).find((card) => card !== undefined);
      const kind = questionKind(items[0]!.id);
      const waitMs = waitOf(step.args);
      const ended = step.status !== "running" && step.status !== "waiting";
      let late: boolean;
      if (record && record.status !== "closed") late = record.status === "expired";
      else if (ended)
        late =
          outcomeOf(step) === "no_answer" &&
          step.startedAt !== null &&
          step.endedAt !== null &&
          step.endedAt - step.startedAt >= waitMs - WAIT_SLACK_MS;
      // No result, in a run that ended without the person stopping it (a gateway restart).
      else late = kind === "needs" && isTerminal(run.state) && run.state !== "stopped";
      if (!late) continue;
      const at =
        callAt.get(`${run.id}\0${callId}`) ??
        callAt.get(callId) ??
        (run.anchorItemId !== null ? itemAt.get(run.anchorItemId) : undefined);
      const followed = sending || (at !== undefined && lastPerson > at);
      out.push({
        id: `late:${run.id}:${callId}`,
        runId: run.id,
        toolCallId: callId,
        stepId: step.id,
        kind,
        questions: items,
        waitMs,
        state: followed
          ? "closed"
          : kind === "needs"
            ? "open"
            : kind === "default"
              ? "went-default"
              : "carried-on",
        askedAt: step.startedAt,
        gatewayIds,
      });
    }
  return out;
}

/**
 * The id every press of a late card sends its message with, as the gateway's `idempotencyKey`:
 * from the session's own id, the run and the call, all opaque ids the gateway made, hashed to a
 * fixed length under every method's bound.
 */
export function lateAnswerId(sessionId: string, runId: string, toolCallId: string): string {
  return `late-${sha256Hex(utf8Bytes(`${sessionId}\0${runId}\0${toolCallId}`)).slice(0, 32)}`;
}

/** A press: every question's answer, a shown option by its place or typed text; or the skip. */
export type LateChoice = { answers: Array<{ option: number } | { text: string }> } | "skip";

/**
 * The one message a press sends, the bot's words through `scrub`, the client's held-credential
 * scrub. One question: `About your question "‹question›": ‹answer›`. Several: one line each under
 * `About your questions:`. The skip says what it means.
 */
export function lateQuestionMessage(
  card: Pick<LateQuestion, "questions">,
  choice: LateChoice,
  scrub: (text: string) => string,
): string {
  const answers = card.questions.map((item, index) => {
    if (choice === "skip") return SKIPPED;
    const given = choice.answers[index];
    if (!given) throw new Error("Choose or type an answer to each question.");
    if ("option" in given) {
      const label = item.options[given.option];
      if (label === undefined) throw new Error("The card shows no such option.");
      return scrub(label);
    }
    const own = given.text.trim();
    if (!own) throw new Error("Choose or type an answer to each question.");
    return own;
  });
  if (choice !== "skip" && choice.answers.length !== card.questions.length)
    throw new Error("Choose or type an answer to each question.");
  const quoted = (index: number) => `"${scrub(card.questions[index]!.question)}"`;
  if (card.questions.length === 1) return `About your question ${quoted(0)}: ${answers[0]}`;
  return [
    "About your questions:",
    ...answers.map((answer, index) => `${quoted(index)}: ${answer}`),
  ].join("\n");
}

/** A question's wait as a person says it: "40 seconds", "a minute", "15 minutes", "an hour". */
export function waitWords(ms: number): string {
  const count = (n: number, unit: string, one: string) => (n === 1 ? one : `${n} ${unit}s`);
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return count(seconds, "second", "a second");
  if (seconds < 3600) return count(Math.round(seconds / 60), "minute", "a minute");
  return count(Math.round(seconds / 3600), "hour", "an hour");
}

/** The grey line under a card whose bot went on; null for one that waits or is closed. */
export function lateQuestionLine(card: LateQuestion, botName: string): string | null {
  const wait = waitWords(card.waitMs);
  if (card.state === "went-default")
    return `No answer in ${wait}. ${botName} said it would go with "${card.questions[0]!.options[0]}".`;
  if (card.state === "carried-on")
    return `No answer in ${wait}, so ${botName} was free to carry on without one.`;
  return null;
}

/** The one line a closed card folds to: who asked, then the question. */
export function lateQuestionAsked(
  card: LateQuestion,
  botName: string,
): {
  who: string;
  question: string;
} {
  return { who: `${botName} asked`, question: card.questions[0]!.question };
}
