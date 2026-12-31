// A bot's question cards in a task's chat (conversation.md section 13): where each goes among
// the rows, what a settled one says, how VoiceOver reads it, and which one opening the task
// brings into view. A card goes where the desktop draws it: in place of the ask-user call's line
// when history shows that call, so the question shows once; otherwise after the message that
// started its run (`placeCards`), or, while its run isn't placed, at the end, before what the run
// writes and the line that says what it does. On the engine a card goes where it arrived among its
// run's rows, one waiting for the person at the end, and private answers stay on their cards. The
// words and the rules for an answer are the desktop's (packages/ui/src/cards/model.ts,
// question-draft.ts). A connection the gateway sends no
// questions (it lacks `operator.questions`, as a read-only one does) sees only the run's ask-user
// call: while it is open, its line takes the card's place, with the question from the call's
// arguments and why it can't be answered here (conversation.md 7.10). Pure, so the unit tests
// cover it.

import {
  activeRun,
  askUserQuestionId,
  callFromStep,
  gatewayStamp,
  isTerminal,
  lineOf,
  readingContextOf,
  selectLateQuestions,
  serviceWaitId,
  type ActionCall,
  type ApprovalCard,
  type ConnectionState,
  type GatewayStamp,
  type LateQuestion,
  type QuestionCard,
  type QuestionOption,
  type Run,
  type SelectedCards,
  type Transcript,
} from "@clawtrate/core";
import {
  answeredRows,
  closedWithAccounts,
  questionNote,
  type AnsweredRow,
} from "../../../../packages/ui/src/cards/model.ts";
import {
  coversQuestion,
  oldestPending,
  placeCards,
} from "../../../../packages/ui/src/cards/placement.ts";
import type { ShownWait } from "../../../../packages/ui/src/cards/service-waits.ts";
import { itemTitle, privateAnswerWords } from "../../../../packages/ui/src/cards/question-draft.ts";
import { clockTime } from "../../../../packages/ui/src/format.ts";
import { shelfMessages, withOpenQuestions } from "../../../../packages/ui/src/live.ts";
import { elsewhere } from "./composer.ts";
import type { ShownRow } from "./outbox.ts";

/** A question card among the chat's rows. */
export type QuestionRow = { kind: "question"; id: string; card: QuestionCard };
export type LateQuestionRow = { kind: "late-question"; id: string; card: LateQuestion };

/** An open ask-user call whose question the gateway doesn't send this connection (7.10). */
export type AskedRow = {
  kind: "asked";
  /** The call's id. */
  id: string;
  /** The call's line: "Asking you a question". */
  title: string;
  /** The question, from the call's arguments; "" when they hold none. */
  question: string;
};

type ApprovalRow = { kind: "approval-card"; id: string; card: ApprovalCard };
type ServiceRow = { kind: "service"; id: string; wait: ShownWait };
type RequestRow = ApprovalRow | QuestionRow | LateQuestionRow | AskedRow | ServiceRow;
export type ChatShownRow = ShownRow | RequestRow;

export const ASKED_WORDS = {
  /** The design's note for a question on the read tier (conversation.md 7.10). */
  readOnly: "This device can't answer it on a read-only connection.",
} as const;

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

/**
 * Whether two runs named are one, through a queued turn's rename (`queueAliases`): another run can
 * use the same call id. Where either names none, the call id alone decides.
 */
function sameRun(
  transcript: Pick<Transcript, "queueAliases">,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const canonical = (id: string) => transcript.queueAliases[id] ?? id;
  return !a || !b || canonical(a) === canonical(b);
}

/**
 * The card an action line's call asked, matched by the gateway's id for it, never by order, and by
 * its run where both name one.
 */
function askedBy(
  cards: readonly QuestionCard[],
  call: Pick<ActionCall, "id" | "runId">,
  transcript: Pick<Transcript, "sessionKey" | "queueAliases">,
): QuestionCard | undefined {
  return cards.find(
    (card) =>
      sameRun(transcript, card.runId, call.runId) &&
      [card.runId, transcript.sessionKey].some(
        (identity) => identity && card.id === questionIdOf(identity, call.id),
      ),
  );
}

/**
 * The open ask-user calls of the run going on that no card here answers, on a connection the
 * gateway sends no questions: each as its line and the question it asks.
 */
export function askedRows(
  transcript: Transcript,
  connection: Pick<ConnectionState, "canAnswer">,
): AskedRow[] {
  const run = activeRun(transcript);
  if (connection.canAnswer || !run) return [];
  const ctx = readingContextOf(transcript);
  return run.steps.flatMap((step) => {
    if (step.status !== "running" && step.status !== "waiting") return [];
    const call = callFromStep(step, run);
    const line = lineOf(call, ctx);
    if (line.kind !== "question" || askedBy(transcript.questions, call, transcript)) return [];
    return [
      { kind: "asked", id: call.id, title: `${line.verb} ${line.object}`, question: line.detail },
    ];
  });
}

/** The chat's rows with the task's question cards, and the calls no card answers, in place. */
export function withQuestions(
  rows: readonly ShownRow[],
  given: Transcript,
  connection: Pick<ConnectionState, "canAnswer" | "engine">,
  services: readonly ShownWait[] = [],
): ChatShownRow[] {
  const transcript = withOpenQuestions(given, connection.engine === true, true);
  const approvals = connection.engine ? transcript.approvals : [];
  const lateQuestions = selectLateQuestions(transcript);
  const pending = transcript.questions.filter((card) => card.status === "pending");
  const lateCards = lateQuestions.filter(
    (late) => !pending.some((card) => coversQuestion(late, card)),
  );
  const cards = transcript.questions.filter(
    (card) => card.status === "pending" || !lateCards.some((late) => coversQuestion(late, card)),
  );
  const live = activeRun(transcript)?.id;
  // An asked line is a call of the run going on (`askedRows`).
  const asks = askedRows(transcript, connection).filter(
    (ask) =>
      !lateCards.some(
        (late) => late.toolCallId === ask.id && sameRun(transcript, late.runId, live),
      ),
  );
  if (
    services.length === 0 &&
    approvals.length === 0 &&
    cards.length === 0 &&
    asks.length === 0 &&
    lateCards.length === 0
  )
    return [...rows];
  const row = (card: QuestionCard): QuestionRow => ({ kind: "question", id: card.id, card });
  const lateRow = (card: LateQuestion): LateQuestionRow => ({
    kind: "late-question",
    id: card.id,
    card,
  });

  // In place of the ask-user call's line, where history shows it.
  const inLine = new Map<number, RequestRow>();
  const placed = new Set<string>();
  rows.forEach((each, index) => {
    if (each.kind !== "action") return;
    const call = each.calls[0]!;
    const left = cards.filter((card) => !placed.has(card.id));
    const card = askedBy(left, call, transcript);
    const late = lateCards.find(
      (late) =>
        late.toolCallId === call.id &&
        sameRun(transcript, late.runId, call.runId) &&
        !placed.has(late.id),
    );
    const ask = asks.find((asked) => asked.id === call.id && sameRun(transcript, live, call.runId));
    const request = card ? row(card) : late ? lateRow(late) : ask;
    if (request) {
      placed.add(request.id);
      inLine.set(index, request);
    }
  });
  const rest = cards.filter((card) => !placed.has(card.id));
  const lateRest = lateCards.filter((card) => !placed.has(card.id));
  const placement = placeCards(
    {
      runs: transcript.runs,
      approvals,
      questions: rest,
      items: transcript.items,
      interSession: [],
    },
    NO_CALLS,
    [],
    lateRest,
    { inTime: connection.engine === true, services },
  );
  const byId = new Map<string, RequestRow>([
    ...services.map((wait) => {
      const id = serviceWaitId(wait.seq);
      return [id, { kind: "service", id, wait }] as const;
    }),
    ...approvals.map((card) => [card.id, { kind: "approval-card", id: card.id, card }] as const),
    ...rest.map((card) => [card.id, row(card)] as const),
    ...lateRest.map((card) => [card.id, lateRow(card)] as const),
  ]);
  const rowsOf = (refs: ReadonlyArray<{ id: string }>): RequestRow[] =>
    refs.flatMap((ref) => {
      const request = byId.get(ref.id);
      return request ? [request] : [];
    });

  // After the row it follows (on the engine, the last that came before it; otherwise the message
  // that started the run): its bubble and the files under it, or the note under it.
  const after = new Map<number, RequestRow[]>();
  const trailing: RequestRow[] = [];
  for (const [itemId, refs] of placement.afterItem) {
    let at = -1;
    rows.forEach((each, index) => {
      if (
        each.id === itemId ||
        each.id === `shortened:${itemId}` ||
        (each.kind === "bot" && each.id.startsWith(`${itemId}:`)) ||
        (each.kind === "files" && each.id.startsWith(`files:${itemId}:`))
      )
        at = index;
    });
    if (at < 0) trailing.push(...rowsOf(refs));
    else after.set(at, [...(after.get(at) ?? []), ...rowsOf(refs)]);
  }
  trailing.push(...rowsOf(placement.trailing));
  trailing.push(...asks.filter((ask) => !placed.has(ask.id)));

  // The rest at the end, before what the run writes, how a stopped run ended, the running line
  // and the messages that wait. With no run going on, what an ended run wrote is drawn live until
  // history holds it (`chatRows`): before that.
  const shelf = new Set(shelfMessages(transcript).map((message) => message.id));
  const waitsAt = (each: ShownRow) =>
    each.kind === "running" || (each.kind === "outgoing" && shelf.has(each.id));
  let end = rows.findIndex(
    (each) =>
      (each.kind === "bot" &&
        (live === undefined ? each.id.startsWith("live:") : each.id === `live:${live}`)) ||
      each.kind === "ending" ||
      waitsAt(each),
  );
  if (end < 0) end = rows.length;
  let wait = rows.findIndex(waitsAt);
  if (wait < 0) wait = rows.length;
  // On the engine an open card waits after what its run wrote, before the running line and the
  // messages that wait, or before its own run's ending: never above an earlier run's (#6442).
  const before = new Map<number, RequestRow[]>();
  for (const request of trailing) {
    let at = request.kind === "service" ? wait : end;
    if (
      connection.engine &&
      (request.kind === "question" || request.kind === "approval-card") &&
      request.card.status === "pending"
    ) {
      const own = rows.findIndex(
        (each) => each.kind === "ending" && each.id === `ending:${request.card.runId}`,
      );
      at = own >= 0 && own < wait ? own : wait;
    }
    before.set(at, [...(before.get(at) ?? []), request]);
  }

  const out: ChatShownRow[] = [];
  rows.forEach((each, index) => {
    out.push(...(before.get(index) ?? []));
    out.push(inLine.get(index) ?? each);
    out.push(...(after.get(index) ?? []));
  });
  out.push(...(before.get(rows.length) ?? []));
  return out;
}

/**
 * A question this connection can answer is drawn in the chat: a message held meanwhile says to
 * answer it there. Not while another gateway is named than the one the chat was opened on, whose
 * card isn't drawn.
 */
export function answersHere(
  transcript: Transcript | undefined,
  connection: Pick<ConnectionState, "canAnswer" | "gatewayId" | "target">,
  opened: GatewayStamp,
): boolean {
  return (
    connection.canAnswer &&
    !elsewhere(opened, gatewayStamp(connection)) &&
    transcript !== undefined &&
    cardToShow(transcript) !== null
  );
}

/**
 * The card opening the task brings into view: the oldest pending one it can be answered from.
 * It shows in full whether or not this connection can answer it; where it can't, its access line
 * is the way. A record this app can't answer is no place to send anyone.
 */
export function cardToShow(transcript: Pick<Transcript, "questions" | "runs">): string | null {
  const ref = oldestPending(
    { approvals: [], questions: transcript.questions, runs: transcript.runs },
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
  /** What the card says in place of an answer. */
  note: string | null;
};

/** A question no longer open whose end this client didn't see (a lost reply, an answer elsewhere while offline). */
export const CLOSED_UNKNOWN = "Closed: how it ended isn't known";

/**
 * How a settled question that wasn't answered ended, in the desktop's words. A closed one says
 * its run ended only when the gateway established that end; otherwise how it ended isn't known.
 */
export function settledNote(
  card: QuestionCard,
  run: Pick<Run, "state" | "outcomeKnown"> | undefined,
): string {
  if (closedWithAccounts(card)) return questionNote(card, run);
  if (
    card.status === "expired" ||
    (card.status === "closed" && !(run && isTerminal(run.state) && run.outcomeKnown))
  )
    return CLOSED_UNKNOWN;
  return questionNote(card, run);
}

/**
 * Each question's line, read from the card as the gateway sent it: an answer is matched to its
 * option first, and only what is shown is then scrubbed (`redact`), so scrubbing can never make
 * two options the same.
 */
export function settledLines(
  card: QuestionCard,
  run: Pick<Run, "state" | "outcomeKnown"> | undefined,
  redact: (text: string) => string = (text) => text,
): SettledLine[] {
  let note = card.status === "answered" ? null : settledNote(card, run);
  if (card.status === "answered" && card.delivery !== undefined) {
    note = redact(privateAnswerWords(card));
    if (card.delivery === "given" && card.answeredAt !== undefined)
      note += ` ${clockTime(card.answeredAt)}`;
  }
  return card.questions.map((item) => ({
    id: item.id,
    title: redact(itemTitle(item)),
    answers:
      note === null
        ? answeredRows(item, card.answers?.[item.id]).map((row) => ({
            ...row,
            text: redact(row.text),
          }))
        : [],
    note,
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
 * answer is still sent by them. A settled card's answers are matched before scrubbing
 * (`settledLines`), never on this.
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
