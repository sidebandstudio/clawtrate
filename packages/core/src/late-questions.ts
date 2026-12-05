// A bot's question that outlives the gateway's wait. The gateway keeps an `ask_user` question for
// an hour at most, then tells the bot to go on. Clawtrate's guide asks the bot to mark the kind in
// the question's `id`, which the gateway keeps as written:
// - `needs_…`: it can't go on without the answer. With none, the bot stops and says it is waiting;
//   the card stays open, with its options and field, for as long as it takes.
// - `default_…`: it goes ahead with its first option after the hour, and the card says so.
// - anything else: a question that ran out says how long it waited and that the bot went on.
// All of it rests on the bot following the guide: stock OpenClaw enforces none of it.
//
// A question whose wait is over is answered with an ordinary message in fixed words, naming the
// question and the answer (or the skip): one press, one message. The card is drawn from the
// conversation's own record of the call, so it survives a restart of the app or the gateway, and
// it counts as answered when the conversation holds such a message after the question. Nothing is
// stored beside it. The question's text in that message is the bot's, sent through the client's
// held-credential scrub, so a credential in it reads `[credential]`; the match allows for that.

import { asRecord, type RawRecord } from "./mapping.ts";
import { isTerminal, type OutgoingMessage, type Run, type Step } from "./runs.ts";
import type { TranscriptItem } from "./types.ts";

export type QuestionKind = "needs" | "default" | "plain";

/** A question's kind, from its `id`'s prefix and nothing else of what the bot wrote. */
export function questionKind(id: string | null | undefined): QuestionKind {
  return id?.startsWith("needs_") ? "needs" : id?.startsWith("default_") ? "default" : "plain";
}

/** The free text the X answers a live question with: a skip, in the person's own words. */
export const SKIP_ANSWER = "Skipped. Don't do anything that needed my answer.";
const LATE_OPENING = "About your question ";

/** The late answer, as the person's own message. */
export function lateAnswerText(question: string, answer: string): string {
  return `${LATE_OPENING}"${question}": ${answer}`;
}

/** The late skip, as the person's own message. */
export function lateSkipText(question: string): string {
  return lateAnswerText(question, "skipped. Don't do anything that needed my answer.");
}

/**
 * The one message a press on a late card sends: the question as the bot wrote it and the answer (a
 * shown option by its place, typed text, or the skip), the bot's words through `scrub`, the
 * client's held-credential scrub.
 */
export function lateQuestionMessage(
  card: LateQuestion,
  questionIndex: number,
  choice: { option: number } | { text: string } | "skip",
  scrub: (text: string) => string,
): string {
  const item = card.questions[questionIndex];
  if (!item) throw new Error("That question is no longer here.");
  if (card.answers[questionIndex] !== null) throw new Error("That question has an answer.");
  const question = scrub(item.question);
  if (choice === "skip") return lateSkipText(question);
  if ("option" in choice) {
    const label = item.options[choice.option];
    if (label === undefined) throw new Error("The card shows no such option.");
    return lateAnswerText(question, scrub(label));
  }
  const own = choice.text.trim();
  if (!own) throw new Error("Choose or type an answer.");
  return lateAnswerText(question, own);
}

/** Whether a live question was answered with the skip, every question of it. */
export function isSkipAnswer(answers: Record<string, string[]> | null | undefined): boolean {
  const values = Object.values(answers ?? {});
  return values.length > 0 && values.every((each) => each.length === 1 && each[0] === SKIP_ANSWER);
}

/** The gateway's own wait limits for `ask_user` (all pinned versions): 30 s to an hour, 15 min. */
const MIN_WAIT_S = 30;
const MAX_WAIT_S = 3600;
const DEFAULT_WAIT_S = 900;

export type LateQuestionItem = { id: string; question: string; options: string[] };

export type LateQuestionState =
  /** A `needs_` question nobody answered: open, with its options and field. */
  | "open"
  /** A `default_` question nobody answered: the bot went with its first option. */
  | "went-default"
  /** Any other question nobody answered: the bot carried on without one. */
  | "carried-on"
  /** Answered late, in a message after it. */
  | "answered"
  /** Skipped late, in a message after it. */
  | "skipped";

export type LateQuestion = {
  /** `late:<step id>`; one card per call. */
  id: string;
  stepId: string;
  toolCallId: string | null;
  runId: string;
  kind: QuestionKind;
  questions: LateQuestionItem[];
  /** How long the gateway waited, from the call's own `timeoutSeconds` as the gateway takes it. */
  waitMs: number;
  /** Per question, in order: its late answer's words, `skipped`, or null while it has none. */
  answers: Array<string | "skipped" | null>;
  state: LateQuestionState;
  askedAt: number | null;
};

const str = (value: unknown) => (typeof value === "string" ? value : null);

/** The call's questions, as the bot wrote them: only their ids, sentences and options' labels. */
function itemsOf(args: RawRecord | null | undefined): LateQuestionItem[] {
  const list = Array.isArray(args?.questions) ? args.questions : [];
  return list.flatMap((raw) => {
    const item = asRecord(raw);
    const question = str(item?.question)?.trim();
    if (!item || !question) return [];
    const options = (Array.isArray(item.options) ? item.options : [])
      // As the bot wrote them, `{label}`, or as the step keeps them, the label alone.
      .map((option) => (str(option) ?? str(asRecord(option)?.label))?.trim())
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

/** Whether a sent question's text, scrubbed, can be this question's: each `[credential]` a gap. */
function sameQuestion(sent: string, question: string): boolean {
  if (sent === question) return true;
  const parts = sent.split("[credential]");
  if (parts.length === 1) return false;
  let at = 0;
  for (const [index, part] of parts.entries()) {
    const found = index === 0 ? (question.startsWith(part) ? 0 : -1) : question.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return question.endsWith(parts.at(-1)!);
}

type LaterMessage = { at: number; text: string };

/** The person's messages, history's and those still on their way, with when each was written. */
function personMessages(items: TranscriptItem[], outbox: OutgoingMessage[]): LaterMessage[] {
  const sent = items
    .filter((item) => item.role === "user")
    .map((item) => ({
      at: item.timestamp ?? Number.POSITIVE_INFINITY,
      text: item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join(""),
    }));
  return [...sent, ...outbox.map((message) => ({ at: message.createdAt, text: message.text }))];
}

/** A late reply's sentence and answer, when a message is one. */
function lateReply(text: string): { question: string; answer: string } | null {
  if (!text.startsWith(`${LATE_OPENING}"`)) return null;
  const end = text.indexOf('": ', LATE_OPENING.length + 1);
  if (end === -1) return null;
  return { question: text.slice(LATE_OPENING.length + 1, end), answer: text.slice(end + 3) };
}

/**
 * The questions of a conversation whose wait is over with no answer from the gateway, as cards: an
 * `ask_user` call the gateway answered `no_answer`, or that has no result in a run that ended. A
 * call still waiting is the gateway's question card, not this. Each late reply answers the newest
 * question with its sentence asked before it, once.
 */
export function selectLateQuestions(input: {
  runs: Run[];
  items: TranscriptItem[];
  outbox: OutgoingMessage[];
}): LateQuestion[] {
  const asked: Array<{ step: Step; run: Run; items: LateQuestionItem[] }> = [];
  for (const run of input.runs)
    for (const step of run.steps) {
      if (step.toolName !== "ask_user") continue;
      const ended = step.status !== "running" && step.status !== "waiting";
      const outcome = outcomeOf(step);
      // Ended: only the gateway's own "no answer" (a refused call was never asked). Open: only in
      // a run that ended, as a gateway restart leaves it.
      const unanswered = ended ? outcome === "no_answer" : isTerminal(run.state);
      if (!unanswered) continue;
      const items = itemsOf(step.args);
      if (items.length > 0) asked.push({ step, run, items });
    }
  // Newest question first, so a reply goes to the newest one asked before it.
  const order = [...asked].sort((a, b) => (b.step.startedAt ?? 0) - (a.step.startedAt ?? 0));
  const replies = personMessages(input.items, input.outbox)
    .map((message) => ({ ...message, reply: lateReply(message.text) }))
    .filter((message) => message.reply !== null);
  const used = new Set<number>();
  const answersOf = new Map<Step, Array<string | "skipped" | null>>();
  for (const { step, items } of order) {
    const answers = items.map((item) => {
      const index = replies.findIndex(
        (message, i) =>
          !used.has(i) &&
          message.at >= (step.startedAt ?? 0) &&
          sameQuestion(message.reply!.question, item.question),
      );
      if (index === -1) return null;
      used.add(index);
      const answer = replies[index]!.reply!.answer;
      return answer === "skipped. Don't do anything that needed my answer." ? "skipped" : answer;
    });
    answersOf.set(step, answers);
  }
  return asked.map(({ step, run, items }) => {
    const kind = questionKind(items[0]!.id);
    const answers = answersOf.get(step)!;
    const given = Number(step.args?.timeoutSeconds);
    const waitS = Number.isInteger(given)
      ? Math.min(MAX_WAIT_S, Math.max(MIN_WAIT_S, given))
      : DEFAULT_WAIT_S;
    const state: LateQuestionState = answers.every((each) => each !== null)
      ? answers.every((each) => each === "skipped")
        ? "skipped"
        : "answered"
      : kind === "needs"
        ? "open"
        : kind === "default"
          ? "went-default"
          : "carried-on";
    return {
      id: `late:${step.id}`,
      stepId: step.id,
      toolCallId: step.toolCallId,
      runId: run.id,
      kind,
      questions: items,
      waitMs: waitS * 1000,
      answers,
      state,
      askedAt: step.startedAt,
    };
  });
}

/**
 * A question's wait as a person says it: "40 seconds", "1 minute", "15 minutes", "1 hour".
 */
export function waitWords(ms: number): string {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return count(seconds, "second");
  if (seconds < 3600) return count(Math.round(seconds / 60), "minute");
  return count(Math.round(seconds / 3600), "hour");
}

/** The line under a late card whose bot went on; null for one that waits or was answered. */
export function lateQuestionLine(card: LateQuestion, botName: string): string | null {
  const wait = waitWords(card.waitMs);
  if (card.state === "went-default") {
    const first = card.questions[0]?.options[0];
    return first
      ? `No answer in ${wait === "1 hour" ? "an hour" : wait}, so ${botName} went with ${first}.`
      : `No answer in ${wait}, so ${botName} carried on without one.`;
  }
  if (card.state === "carried-on")
    return `No answer in ${wait}, so ${botName} carried on without one.`;
  return null;
}
