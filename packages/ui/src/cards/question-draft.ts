// A pending question card's answer as the person puts it together, and the words around it
// (conversation.md section 13), apart from any drawing: the desktop's card and the iPhone's
// share them. An option is named by its place in the card, and sent as the engine names it
// (`{ option: index }`). Pure.

import {
  MAX_MARKDOWN_NESTING,
  trimTyped,
  type PersonShown,
  type QuestionAnswer,
  type QuestionCard,
  type QuestionItem,
} from "@clawtrate/core";
import { questionWords } from "@clawtrate/engine/question-words";
import { nestingOf } from "../work/markdown-nesting.ts";

/** One question's answer so far: the options chosen, by their place in the card, or typed text. */
export type Draft = { picked: number[]; own: string };

/** The drafts of a card's questions, by question id. */
export type Drafts = Record<string, Draft>;

/** A question's draft, read as the drafts' own: an id such as "constructor" names no draft. */
export function draftOf(drafts: Drafts, id: string): Draft {
  return (Object.hasOwn(drafts, id) ? drafts[id] : undefined) ?? { picked: [], own: "" };
}

/** One question that takes one answer: choosing an option, or sending a typed answer, answers the card. */
export function answersAtOnce(items: readonly QuestionItem[]): boolean {
  return items.length === 1 && items[0] !== undefined && !items[0].multiSelect;
}

/** Choosing an option: several answers toggle, one answer replaces; either clears the typed answer. */
export function chooseOption(item: QuestionItem, draft: Draft, index: number): Draft {
  const picked = item.multiSelect
    ? draft.picked.includes(index)
      ? draft.picked.filter((each) => each !== index)
      : [...draft.picked, index].sort((a, b) => a - b)
    : [index];
  return { picked, own: "" };
}

/** Typing an answer clears that question's chosen options. */
export function typedDraft(own: string): Draft {
  return { picked: [], own };
}

/**
 * The answer that words in the message box give to a card with one question: the option whose letter on
 * the card is all they are ("b", "B." or "b)"), else the words as typed. A letter never allows
 * anything (`asksApproval`), and a secret stays as it was typed.
 */
export function wordsAnswer(card: Pick<QuestionCard, "raw" | "questions">, words: string): Draft {
  const item = card.questions[0];
  const letter = /^\s*([a-z])[.)]?\s*$/iu.exec(words)?.[1];
  if (!item || letter === undefined || item.secret || asksApproval(card)) return typedDraft(words);
  const index = letter.toUpperCase().charCodeAt(0) - 65;
  return index < item.options.length ? { picked: [index], own: "" } : typedDraft(words);
}

/** Something is chosen, or typed. */
export function hasAnswer(draft: Draft): boolean {
  return draft.picked.length > 0 || draft.own.trim() !== "";
}

/** How many of the card's questions have an answer. */
export function answeredCount(items: readonly QuestionItem[], drafts: Drafts): number {
  return items.filter((item) => hasAnswer(draftOf(drafts, item.id))).length;
}

/** Every question has an answer: the card can be sent. */
export function readyToSend(items: readonly QuestionItem[], drafts: Drafts): boolean {
  return answeredCount(items, drafts) === items.length;
}

/** What `answerQuestion` sends: a typed answer as typed, else each chosen option by its place. */
export function answersOf(
  items: readonly QuestionItem[],
  drafts: Drafts,
): Record<string, QuestionAnswer[]> {
  return Object.fromEntries(
    items.map((item) => {
      const draft = draftOf(drafts, item.id);
      const typed = trimTyped(draft.own);
      return [
        item.id,
        typed !== ""
          ? [item.secret ? draft.own.replace(/[\r\n]+$/u, "") : typed]
          : draft.picked.map((index) => ({ option: item.options[index]!.index })),
      ];
    }),
  );
}

/** A card this connection shows but can't answer: connected, without question access. */
export function readsOnly(connected: boolean, canAnswer: boolean): boolean {
  return connected && !canAnswer;
}

export const QUESTION_WORDS = {
  chooseAll: "Choose all that apply.",
  ownAnswer: "Type your own answer",
  sendOwn: "Send this answer",
  dismiss: "Dismiss",
  readOnly: "You can read this question but not answer it from this device.",
  couldNotSend: "Couldn't send.",
  /** `who`: the name of whoever answered, null for the person here. */
  answered: (who: string | null) => `${who ?? "You"} answered`,
  sending: (who: string | null) => (who ? `${who} is answering…` : "Sending your answer…"),
  mayNotHaveArrived: (who: string | null) =>
    `${who ? `${who}’s` : "Your"} answer may not have arrived.`,
  /** A private answer never reached the bot, which waits for one still. */
  notGiven: (bot: string) => `The answer didn't reach ${bot}. Answer again.`,
  /** The run that waited for a private answer is over: only another question takes one. */
  asksAgain: (bot: string, lost: boolean) =>
    `${lost ? `The answer didn't reach ${bot}.` : "This run ended."} ${bot} has to ask again before you can answer.`,
  /** An earlier run's question: `busy` while another run goes, which the message waits for. */
  runOver: (busy: boolean) =>
    `This run ended. Your answer goes as a new message${busy ? " and waits until the current run is done" : ""}.`,
  sendNew: "Send as new message",
  nothingSent: "State: pending. Nothing is sent for it from here.",
} as const;

export function privateAnswerWords(card: QuestionCard): string {
  const by = (card.raw as { answeredBy?: PersonShown } | null)?.answeredBy;
  const who = !by || by.you ? null : (by.name ?? (by.owner ? "The owner" : "Someone else"));
  if (card.delivery === "given") return QUESTION_WORDS.answered(who);
  if (card.delivery === "sending") return QUESTION_WORDS.sending(who);
  return QUESTION_WORDS.mayNotHaveArrived(who);
}

/** A pending card's title: its question, or how many it asks. */
export function pendingTitle(items: readonly QuestionItem[], botName: string): string {
  return items.length > 1
    ? `${botName} has ${items.length} questions`
    : items[0]?.question || items[0]?.header || "";
}

/** A question's own title in its block. */
export function itemTitle(item: QuestionItem): string {
  return item.question || item.header;
}

/**
 * Whether a card asks for an approval: one whose options its approval card doesn't know is drawn
 * as a question (`drawnAs`). Its text is shown as written, as an approval's is, with no Markdown
 * read: a link's words could stand for another address.
 */
export function asksApproval(card: Pick<QuestionCard, "raw">): boolean {
  return (card.raw as { kind?: unknown } | null)?.kind === "approval";
}

/** A question's words as its card draws them (`QuestionText`): nested too deep, as it was written. */
export const wordsShown = (question: string): string =>
  nestingOf(question) > MAX_MARKDOWN_NESTING ? question : questionWords(question);

/** A question's title where only text can stand: its words, or an approval's text as written. */
export function titleWords(card: Pick<QuestionCard, "raw">, item: QuestionItem): string {
  return asksApproval(card) ? itemTitle(item) : wordsShown(itemTitle(item));
}

/** The count that leads each title when a card asks several: "1 of 3". */
export function itemCount(number: number, total: number): string {
  return `${number + 1} of ${total}`;
}

export function dismissName(botName: string, several: boolean): string {
  return `Dismiss ${botName}'s question${several ? "s" : ""}`;
}

/** The own-answer field's name: which question it answers, when there are several. */
export function ownAnswerName(several: boolean, number: number): string {
  return `${QUESTION_WORDS.ownAnswer}${several ? ` to question ${number + 1}` : ""}`;
}

export function sendWords(busy: boolean, several: boolean): string {
  return busy ? "Sending…" : several ? "Send answers" : "Send answer";
}

/** Beside the send button: how far the answers are. */
export function progressWords(items: readonly QuestionItem[], drafts: Drafts): string {
  if (items.length > 1) return `${answeredCount(items, drafts)} of ${items.length} answered`;
  const draft = draftOf(drafts, items[0]!.id);
  return draft.picked.length > 0
    ? `${draft.picked.length} chosen`
    : draft.own.trim() !== ""
      ? "Your own answer"
      : "Nothing chosen yet";
}

/** The settled card's accessible name. */
export function settledName(card: QuestionCard): string {
  const first = card.questions[0];
  return `Question, ${card.status}: ${first ? titleWords(card, first) : ""}`;
}

/** The title of a question record this app shows but can't answer. */
export function unanswerableTitle(botName: string): string {
  return `${botName} asked something this app can't answer yet`;
}

/** Such a record's options as plain text, with how many were left out; null when it has none. */
export function optionsLine(item: QuestionItem): string | null {
  if (item.options.length === 0) return null;
  const more = item.optionsOmitted > 0 ? ` and ${item.optionsOmitted} more` : "";
  return `Options: ${item.options.map((option) => option.label).join(" · ")}${more}`;
}
