// Which card goes where in a task's transcript. This is the one module that
// maps the engine's state to card positions; the transcript asks it, by item,
// what to draw, and draws nothing else for cards.
//
// The rule (conversation.md section 1): a run's cards follow the message that
// started it, before its reply, in the order things arrived: each message to
// another bot or to T3 Code where its call began, then approvals and
// questions in the order they were asked. A run whose start the transcript
// does not show yet, and a card whose run is not known, go at the end, before
// the streaming reply. An inter-session message that started a run here is
// drawn as a "Message from <bot>" card in its own place. On the engine
// (`inTime`), a card goes where it arrived among its run's rows instead, and
// one still waiting for the person at the end.

import {
  isTerminal,
  serviceWaitId,
  standsAt,
  takesAnswer,
  type BotMessageCard,
  type InterSessionMessage,
  type LateQuestion,
  type QuestionCard,
  type SelectedCards,
  type ServiceWaitCard,
  type StartedTaskCard,
  type T3CodeCard,
  type TaskActivity,
  type TranscriptItem,
  type Run,
} from "@clawtrate/core";

export type CardRef =
  | { kind: "approval"; id: string }
  | { kind: "question"; id: string }
  | { kind: "bot-message"; id: string }
  | { kind: "t3-code"; id: string }
  | { kind: "started-task"; id: string }
  | { kind: "late-question"; id: string }
  | { kind: "service"; id: string };

export type CardPlacement = {
  /** Every card of a run, in order, by run id: for a transcript that draws runs itself. */
  byRun: Map<string, CardRef[]>;
  /** Cards drawn right after a transcript item, by item id. */
  afterItem: Map<string, CardRef[]>;
  /** Cards drawn after every item, before the streaming reply. */
  trailing: CardRef[];
  /** Transcript items drawn as a "Message from <bot>" card instead of a bubble, by item id. */
  incoming: Map<string, InterSessionMessage>;
};

export type PlacementInput = Pick<TaskActivity, "runs" | "approvals" | "questions"> & {
  items: TranscriptItem[];
  interSession: InterSessionMessage[];
};

/**
 * Whether a late card is the gateway's question card of the same call: the gateway names its
 * record after the run and the call (`askUserQuestionId`), so one record is one call's.
 */
export function coversQuestion(
  late: Pick<LateQuestion, "gatewayIds">,
  card: Pick<QuestionCard, "id">,
): boolean {
  return late.gatewayIds.includes(card.id);
}

/** What waits from Slack and Discord, for its place; `seen`: it waited while the task was open. */
type PlacedWait = Pick<ServiceWaitCard, "seq" | "messageId" | "turnId"> & { seen: boolean };

/**
 * `inTime` (the desktop's conversation on the engine): a card still waiting for the person goes at
 * the end, as it did, until it is answered; any other goes where it arrived, after the last of its
 * run's rows that stood there by then (`standsAt`), never grouped under the message that started its run; one
 * whose time is not known stays after that message. Without it, a run's cards follow that message,
 * in order.
 *
 * `services`: what waits, or what became of it, from Slack and Discord. A reply goes under the
 * answer it is, and a late message's card under the message. With neither row loaded, only one the
 * person has to see is drawn, at the end.
 */
export function placeCards(
  input: PlacementInput,
  selected: SelectedCards,
  startedTasks: StartedTaskCard[] = [],
  lateQuestions: LateQuestion[] = [],
  { inTime = false, services = [] }: { inTime?: boolean; services?: readonly PlacedWait[] } = {},
): CardPlacement {
  const items = new Set(input.items.map((item) => item.id));
  const afterItem = new Map<string, CardRef[]>();
  const trailing: CardRef[] = [];
  const byRun = new Map<string, CardRef[]>();
  const add = (runId: string | null, ref: CardRef) => {
    if (runId && input.runs.some((run) => run.id === runId)) {
      const list = byRun.get(runId) ?? [];
      list.push(ref);
      byRun.set(runId, list);
    } else trailing.push(ref);
  };

  // Calls and requests in one order: when the gateway reports each began (a call's
  // start, a request's creation). At the same time a call comes before a request,
  // which is how an approval for a call arrives; otherwise the engine's own order
  // holds. A card the gateway gave no time sorts after those it did.
  type Arrival = { at: number; kind: 0 | 1; order: number; runId: string | null; ref: CardRef };
  const arrivals: Arrival[] = [];
  const stepOrder = new Map<string, number>();
  input.runs.forEach((run, r) =>
    run.steps.forEach((step, s) => stepOrder.set(step.id, r * 10_000 + s)),
  );
  const timeOf = (at: number | null) => at ?? Number.POSITIVE_INFINITY;
  const pushCall = (
    card: BotMessageCard | T3CodeCard | StartedTaskCard,
    kind: "bot-message" | "t3-code" | "started-task",
  ) =>
    arrivals.push({
      at: timeOf(card.requestedAt),
      kind: 0,
      order: stepOrder.get(card.stepId) ?? 0,
      runId: card.runId,
      ref: { kind, id: card.id },
    });
  for (const card of selected.botMessages) pushCall(card, "bot-message");
  for (const card of selected.mcpCalls) pushCall(card, "t3-code");
  for (const card of startedTasks) pushCall(card, "started-task");
  // A late card gives way to a pending gateway card of its own call; an ended one to the late card.
  const pending = input.questions.filter((card) => card.status === "pending");
  for (const card of lateQuestions) {
    if (pending.some((each) => coversQuestion(card, each))) continue;
    arrivals.push({
      at: timeOf(card.askedAt),
      kind: 0,
      order: stepOrder.get(card.stepId) ?? 0,
      runId: card.runId,
      ref: { kind: "late-question", id: card.id },
    });
  }

  input.approvals.forEach((card, order) =>
    arrivals.push({
      at: timeOf(card.createdAt),
      kind: 1,
      order,
      runId: card.runId,
      ref: { kind: "approval", id: card.id },
    }),
  );
  input.questions.forEach((card, order) => {
    if (card.status !== "pending" && lateQuestions.some((late) => coversQuestion(late, card)))
      return;
    arrivals.push({
      at: timeOf(card.createdAt),
      kind: 1,
      order: 1_000 + order,
      runId: card.runId,
      ref: { kind: "question", id: card.id },
    });
  });
  const byTime = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);
  arrivals.sort((a, b) => byTime(a.at, b.at) || a.kind - b.kind || a.order - b.order);
  for (const arrival of arrivals) add(arrival.runId, arrival.ref);

  const after = (itemId: string, ref: CardRef) =>
    afterItem.set(itemId, [...(afterItem.get(itemId) ?? []), ref]);
  const arrived = new Map(arrivals.map((arrival) => [refKey(arrival.ref), arrival.at]));
  // The cards that wait for the person: an open approval or question.
  const waiting = new Set([
    ...input.approvals.flatMap((card) =>
      card.status === "pending" ? [refKey({ kind: "approval", id: card.id })] : [],
    ),
    ...input.questions.flatMap((card) =>
      card.status === "pending" ? [refKey({ kind: "question", id: card.id })] : [],
    ),
  ]);
  const starts = new Set(input.runs.map((run) => run.anchorItemId));
  for (const run of input.runs) {
    const refs = byRun.get(run.id);
    if (!refs) continue;
    if (!run.anchorItemId || !items.has(run.anchorItemId)) {
      trailing.push(...refs);
      continue;
    }
    if (!inTime) {
      for (const ref of refs) after(run.anchorItemId, ref);
      continue;
    }
    // The run's rows: from its message to the next message that starts a run.
    const from = input.items.findIndex((item) => item.id === run.anchorItemId);
    const next = input.items.findIndex((item, at) => at > from && starts.has(item.id));
    const rows = input.items.slice(from, next === -1 ? undefined : next);
    for (const ref of refs) {
      if (waiting.has(refKey(ref))) {
        trailing.push(ref);
        continue;
      }
      // One whose time is not known keeps its place after the run's message.
      const at = arrived.get(refKey(ref)) ?? Number.POSITIVE_INFINITY;
      const row = Number.isFinite(at)
        ? rows.findLast((item) => item.timestamp !== null && standsAt(item)! <= at)
        : undefined;
      after(row?.id ?? run.anchorItemId, ref);
    }
  }

  for (const { messageId, seen, seq, turnId } of services) {
    const ref: CardRef = { kind: "service", id: serviceWaitId(seq) };
    const row =
      (turnId === null ? undefined : input.items.findLast((item) => item.runId === turnId)) ??
      input.items.find((item) => item.id === messageId);
    if (row) after(row.id, ref);
    else if (seen) trailing.push(ref);
  }

  const incoming = new Map<string, InterSessionMessage>();
  for (const message of input.interSession) {
    const itemId = itemOf(message, input.items);
    if (itemId) incoming.set(itemId, message);
  }
  return { byRun, afterItem, trailing, incoming };
}

/** A card's key: its kind and its id, as each card is placed once by. */
export const refKey = (ref: CardRef) => `${ref.kind}:${ref.id}`;

/** The transcript item an inter-session message is: the engine gives both the history row's id. */
function itemOf(message: InterSessionMessage, items: TranscriptItem[]): string | null {
  return items.some((item) => item.id === message.itemId) ? message.itemId : null;
}

/**
 * The oldest pending card this connection can act on, which "Review", ⌘J and "Needs you" go to:
 * an approval only with approval access, a question only with question access, and neither where the
 * engine says it takes no answer from the person here (`takesAnswer`). One a bot waits on comes
 * before a question an earlier run left open.
 */
export function oldestPending(
  input: PendingInput,
  may: { canApprove: boolean; canAnswer: boolean },
): CardRef | null {
  return pendingCards(input, may)[0] ?? null;
}

/**
 * A question marked secret whose run is over: only that run could take its answer, so it stays to be
 * read and dismissed, and nothing sends the person to it.
 */
export const secretOver = (
  card: Pick<QuestionCard, "questions">,
  asker: Pick<Run, "state"> | undefined,
): boolean =>
  asker !== undefined && isTerminal(asker.state) && card.questions.some((item) => item.secret);

/**
 * Whether the run that asked an engine's question is known to be over: its answer is a new message
 * then. A run that isn't loaded may still wait for it.
 */
export const runOver = (
  card: Pick<QuestionCard, "raw">,
  asker: Pick<Run, "state"> | undefined,
): boolean =>
  asker !== undefined &&
  isTerminal(asker.state) &&
  (card.raw as { kind?: unknown } | null)?.kind === "question";

type PendingInput = Pick<TaskActivity, "approvals" | "questions"> & {
  /**
   * The task's runs, which say whether a secret question still takes an answer (`secretOver`) and
   * which questions an earlier run left open (`runOver`).
   */
  runs?: readonly Run[];
  /** What waits from Slack and Discord: the engine tells of it only to who may answer it. */
  services?: readonly { id: string; at: number }[];
};

/**
 * The pending cards this connection can act on, as `oldestPending` picks from: the oldest first,
 * then the questions earlier runs left open, which no bot waits on.
 */
export const pendingCards = (
  { approvals, questions, runs = [], ...rest }: PendingInput,
  may: { canApprove: boolean; canAnswer: boolean },
): CardRef[] => {
  const askerOf = (card: QuestionCard) => runs.find(({ id }) => id === card.runId);
  const earlier = new Set(
    questions.filter((card) => runOver(card, askerOf(card))).map(({ id }) => id),
  );
  const isEarlier = ({ kind, id }: CardRef) => kind === "question" && earlier.has(id);
  const open = openCards({
    ...rest,
    approvals: may.canApprove ? approvals.filter(takesAnswer) : [],
    questions: may.canAnswer
      ? questions.filter((card) => takesAnswer(card) && !secretOver(card, askerOf(card)))
      : [],
  });
  return [...open.filter((ref) => !isEarlier(ref)), ...open.filter(isEarlier)];
};

/** Every pending card, the oldest first, also one that is someone else's to answer. */
export function openCards(input: PendingInput): CardRef[] {
  return [
    ...input.approvals
      .filter((card) => card.status === "pending")
      .map((card) => ({
        at: card.createdAt ?? 0,
        ref: { kind: "approval", id: card.id } as CardRef,
      })),
    ...input.questions
      // A form Clawtrate can't answer stays readable in the transcript, but is no place to send anyone.
      .filter((card) => card.status === "pending" && card.ordinary)
      .map((card) => ({
        at: card.createdAt ?? 0,
        ref: { kind: "question", id: card.id } as CardRef,
      })),
    ...(input.services ?? []).map(({ at, id }) => ({
      at,
      ref: { kind: "service", id } as CardRef,
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .map((each) => each.ref);
}

/** The DOM id a card is drawn under, so a control elsewhere can bring it into view. */
export function cardDomId(ref: CardRef): string {
  return `card-${ref.kind}-${ref.id.replace(/[^\w-]/g, "_")}`;
}
