// A bot's question cards in a task's chat (conversation.md section 13): where each goes among
// the rows, what a settled one says, how VoiceOver reads it, and which one opening the task
// brings into view. A card goes where the desktop draws it: in place of the ask-user call's line
// when history shows that call, so the question shows once; otherwise after the message that
// started its run (`placeCards`), or, while its run isn't placed, at the end, before what the run
// writes and the line that says what it does. The words and the rules for an answer are the
// desktop's (packages/ui/src/cards/model.ts, question-draft.ts). Pure, so the unit tests cover it.

import {
  activeRun,
  askUserQuestionId,
  type QuestionCard,
  type QuestionOption,
  type Run,
  type SelectedCards,
  type Transcript,
} from "@clawtrate/core";
import {
  answeredRows,
  questionNote,
  type AnsweredRow,
} from "../../../../packages/ui/src/cards/model.ts";
import { oldestPending, placeCards } from "../../../../packages/ui/src/cards/placement.ts";
import { itemTitle } from "../../../../packages/ui/src/cards/question-draft.ts";
import { shelfMessages } from "../../../../packages/ui/src/live.ts";
import type { ShownRow } from "./outbox.ts";

/** A question card among the chat's rows. */
export type QuestionRow = { kind: "question"; id: string; card: QuestionCard };

export type ChatShownRow = ShownRow | QuestionRow;

const NO_CALLS: SelectedCards = { botMessages: [], mcpCalls: [], incoming: [] };

/** The gateway's question id for an ask-user call, by run (or task) and call; kept, it is the same each time. */
const asked = new Map<string, string>();
const ASKED_KEPT = 512;

function questionIdOf(identity: string, callId: string): string {
  const key = `${identity}\u0000${callId}`;
  let id = asked.get(key);
  if (id === undefined) {
    if (asked.size >= ASKED_KEPT) asked.clear();
    id = askUserQuestionId(identity, callId);
    asked.set(key, id);
  }
  return id;
}

/** The card an action line's call asked, matched by the gateway's id for it, never by order. */
function askedBy(
  cards: readonly QuestionCard[],
  callId: string,
  sessionKey: string,
): QuestionCard | undefined {
  return cards.find((card) =>
    [card.runId, sessionKey].some(
      (identity) => identity && card.id === questionIdOf(identity, callId),
    ),
  );
}

/** The chat's rows with the task's question cards in place. */
export function withQuestions(rows: readonly ShownRow[], transcript: Transcript): ChatShownRow[] {
  const cards = transcript.questions;
  if (cards.length === 0) return [...rows];
  const row = (card: QuestionCard): QuestionRow => ({ kind: "question", id: card.id, card });

  // In place of the ask-user call's line, where history shows it.
  const inLine = new Map<number, QuestionRow>();
  rows.forEach((each, index) => {
    if (each.kind !== "action") return;
    const left = cards.filter((card) => ![...inLine.values()].some((r) => r.id === card.id));
    const card = askedBy(left, each.id, transcript.sessionKey);
    if (card) inLine.set(index, row(card));
  });
  const placed = new Set([...inLine.values()].map((each) => each.id));
  const rest = cards.filter((card) => !placed.has(card.id));
  const placement = placeCards(
    {
      runs: transcript.runs,
      approvals: [],
      questions: rest,
      items: transcript.items,
      interSession: [],
    },
    NO_CALLS,
  );
  const byId = new Map(rest.map((card) => [card.id, card]));
  const rowsOf = (refs: ReadonlyArray<{ id: string }>) =>
    refs.flatMap((ref) => {
      const card = byId.get(ref.id);
      return card ? [row(card)] : [];
    });

  // After the message that started the run: its bubble, or the note under it.
  const after = new Map<number, QuestionRow[]>();
  const trailing: QuestionRow[] = [];
  for (const [itemId, refs] of placement.afterItem) {
    let at = -1;
    rows.forEach((each, index) => {
      if (
        each.id === itemId ||
        each.id === `shortened:${itemId}` ||
        (each.kind === "bot" && each.id.startsWith(`${itemId}:`))
      )
        at = index;
    });
    if (at < 0) trailing.push(...rowsOf(refs));
    else after.set(at, [...(after.get(at) ?? []), ...rowsOf(refs)]);
  }
  trailing.push(...rowsOf(placement.trailing));

  // The rest at the end, before what the run writes, how a stopped run ended, the running line
  // and the messages that wait.
  const shelf = new Set(shelfMessages(transcript).map((message) => message.id));
  const live = activeRun(transcript)?.id;
  let end = rows.findIndex(
    (each) =>
      (each.kind === "bot" && live !== undefined && each.id === `live:${live}`) ||
      each.kind === "ending" ||
      each.kind === "running" ||
      (each.kind === "outgoing" && shelf.has(each.id)),
  );
  if (end < 0) end = rows.length;

  const out: ChatShownRow[] = [];
  rows.forEach((each, index) => {
    if (index === end) out.push(...trailing);
    out.push(inLine.get(index) ?? each);
    out.push(...(after.get(index) ?? []));
  });
  if (end === rows.length) out.push(...trailing);
  return out;
}

/**
 * The card opening the task brings into view: the oldest pending one it can be answered from.
 * It shows in full whether or not this connection can answer it; where it can't, its access line
 * is the way. A record this app can't answer is no place to send anyone.
 */
export function cardToShow(transcript: Pick<Transcript, "questions">): string | null {
  const ref = oldestPending(
    { approvals: [], questions: transcript.questions },
    { canApprove: false, canAnswer: true },
  );
  return ref?.id ?? null;
}

/** A settled card's line for one question: its title, and what was answered or how it ended. */
export type SettledLine = {
  id: string;
  title: string;
  /** One row per answer: the option's letter and words, or a typed answer as typed. */
  answers: AnsweredRow[];
  /** How it ended, when it wasn't answered: "Dismissed", "Closed: the run ended". */
  note: string | null;
};

export function settledLines(
  card: QuestionCard,
  run: Pick<Run, "state"> | undefined,
): SettledLine[] {
  return card.questions.map((item) => ({
    id: item.id,
    title: itemTitle(item),
    answers: card.status === "answered" ? answeredRows(item, card.answers?.[item.id]) : [],
    note: card.status === "answered" ? null : questionNote(card, run),
  }));
}

/** A sentence's end after a title, unless the title already ends one. */
const closed = (text: string) => (/[.?!:…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** The settled card as VoiceOver reads it: one sentence for each question. */
export function settledSpoken(lines: readonly SettledLine[]): string {
  return lines
    .map((line) => {
      const said =
        line.note ??
        `Answered ${line.answers
          .map((each) => (each.letter ? `${each.letter}, ${each.text}` : each.text))
          .join("; ")}`;
      return `${closed(line.title)} ${closed(said)}`;
    })
    .join(" ");
}

/** An option as VoiceOver reads it: its letter, its words and its second line. */
export function optionSpoken(
  letter: string,
  option: Pick<QuestionOption, "label" | "description">,
) {
  return [letter, option.label, option.description].filter((part) => part).join(", ");
}

/**
 * The card with every word the gateway sent scrubbed of credentials this host holds: the
 * questions, options and answers, and why an answer failed. Ids and places are kept, so an
 * answer is still sent by them, and an answer still matches its option.
 */
export function redactCard(card: QuestionCard, redact: (text: string) => string): QuestionCard {
  return {
    ...card,
    questions: card.questions.map((item) => ({
      ...item,
      header: redact(item.header),
      question: redact(item.question),
      options: item.options.map((option) => ({
        ...option,
        label: redact(option.label),
        description: option.description === null ? null : redact(option.description),
        value: option.value === null ? null : redact(option.value),
      })),
    })),
    answers:
      card.answers === null
        ? null
        : Object.fromEntries(
            Object.entries(card.answers).map(([id, values]) => [id, values.map(redact)]),
          ),
    error: card.error === null ? null : redact(card.error),
  };
}
