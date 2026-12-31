// A question card's answer so far and its last attempt, kept outside the card while the app runs
// (#57): leaving the chat and coming back finds what was chosen and typed, and what Try again
// sends. One for each question of each task, on each gateway the card was shown for, where the
// chat's draft is (`Drafts.place`), so a card of another gateway, with the same task and question
// ids, has its own. As drafts do, what was put together before the gateway named itself moves to
// that gateway once the same connection names it, and goes with a connection replaced; a press
// that waited there doesn't move, as a waiting Send doesn't once its draft moves. Read and changed
// at once, never from a render's copy, so a second tap in the same render sees the first. Only words
// typed for a non-secret engine question survive a launch. A settled question and a deleted
// task's entries go, and a late outcome of one of them doesn't bring it back.

import type { ConnectionState, LateChoice, QuestionAnswer, Transcript } from "@clawtrate/core";
import { pendingCards } from "../../../packages/ui/src/cards/placement.ts";
import {
  typedDraft,
  type Drafts as Choices,
} from "../../../packages/ui/src/cards/question-draft.ts";
import { transcriptInSync } from "../../../packages/ui/src/live-flags.ts";

// A stopped turn can leave its question open indefinitely. Only the turn
// waiting for this question can claim an empty composer without a press.
export function answerTarget(
  { questions, runs }: Pick<Transcript, "questions" | "runs">,
  draft: string | null | undefined,
  own: string | null,
  separateFor: string | null,
) {
  const waiting = runs.find((run) => run.state === "waiting");
  const live = questions.filter(
    (card) =>
      card.runId === waiting?.id &&
      waiting?.pendingCards.some((item) => item.kind === "question" && item.id === card.id),
  );
  const pending = pendingCards(
    { questions, runs, approvals: [] },
    { canAnswer: true, canApprove: false },
  );
  const selected =
    pending.find(({ id }) => id === (draft ?? own)) ??
    pending.find(({ id }) => live.some((card) => card.id === id)) ??
    pending[0];
  const card = questions.find((card) => card.id === selected?.id);
  if (!card?.ordinary || !card.questions[0]?.allowsOther) return null;
  // A message already in the box must never become a secret answer.
  if (draft === null && card.questions.some((item) => item.secret)) return null;
  const active =
    draft !== undefined
      ? draft === card.id
      : own === card.id || (separateFor !== card.id && live.includes(card));
  return { card, active };
}

/** Above the box once a secret's question closed with words still typed for it (#5923). */
export const CLOSED_SECRET = {
  title: "That question has closed.",
  text: "What you typed was only meant as its answer, so it won't be sent as a message.",
};

/** Edit and Add to Chat add nothing while words typed for a secret stand in the box (#5923). */
export const SECRET_IN_BOX = "Send or clear the answer in the box first.";

/** What a press sends, which Try again sends once more, as it was. */
export type QuestionAttempt =
  | { kind: "answer"; answers: Record<string, QuestionAnswer[]> }
  | { kind: "dismiss" }
  | { kind: "late"; choice: LateChoice };

export type QuestionEntry = {
  /** What is chosen and typed, for each question of the card. */
  choices: Choices;
  keepOwn?: boolean;
  /** The last press: what it sent, or sends once Send would go. */
  attempt: QuestionAttempt | null;
  /** The attempt waits until Send would go (`sendWait`), while its card is in the chat. */
  waiting: boolean;
  /** The attempt is with core: nothing else is taken until it settles. */
  sending: boolean;
  /**
   * Its send went through: the card still says Sending… until the task's record ends it, which
   * comes a moment after the send's answer (#3220).
   */
  sent: boolean;
  /** Why the attempt was refused, where core put no error on the card. */
  refused: string | null;
};

const EMPTY: QuestionEntry = {
  choices: {},
  attempt: null,
  waiting: false,
  sending: false,
  sent: false,
  refused: null,
};

/** Entries kept at most: past this, the oldest gives way. */
export const MAX_QUESTION_DRAFTS = 50;

/** An entry's key: where the chat's draft is kept (`Drafts.place`), and the question. */
export const questionKey = (place: string, question: string) => JSON.stringify([place, question]);

const parts = (key: string) => JSON.parse(key) as [string, string];

export type CardWords = [place: string, question: string, fields: Record<string, string>];

export type QuestionDrafts = {
  kept(): CardWords[];
  /** A card of the chat whose draft is at `place` has typed words, private ones too. */
  holds(place: string): boolean;
  restore(cards: CardWords[]): void;
  forget(): void;
  get(key: string): QuestionEntry;
  update(key: string, change: (entry: QuestionEntry) => QuestionEntry): void;
  clear(key: string): void;
  /** Every entry of a deleted task where its draft was (`place`) goes, and isn't made again. */
  drop(place: string): void;
  forgetGateway(gatewayId: string): void;
  subscribe(listener: () => void): () => void;
};

/** Who the gateway is, followed as the drafts follow it. */
export type QuestionDraftsState = {
  get(): {
    connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">;
    transcripts: Record<string, Transcript>;
  };
  subscribe(listener: () => void): () => void;
};

/** A draft's place before its gateway named itself (`draftKey`'s): `#<target>|<task>`. */
const UNNAMED = "#";

function fieldsOf(entry: QuestionEntry | undefined): [string, string][] {
  if (!entry?.keepOwn || entry.sent) return [];
  return Object.entries(entry.choices).flatMap(([id, { own }]) => (own ? [[id, own]] : []));
}

function withEarlier(now: Choices | undefined, fields: [string, string][]) {
  const choices = { ...now };
  for (const [id, own] of fields) {
    // A choice or a field emptied during the read supersedes its earlier words.
    const typed = Object.hasOwn(choices, id) ? choices[id] : undefined;
    if (!typed || typed.own) choices[id] = typedDraft(typed ? own + "\n" + typed.own : own);
  }
  return choices;
}

export function createQuestionDrafts(state?: QuestionDraftsState): QuestionDrafts {
  const entries = new Map<string, QuestionEntry>();
  // Entries of deleted tasks: an outcome that lands after the delete puts nothing back. A new
  // task's questions have ids of their own, so its entries are other keys.
  const dropped = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const discard = (place: string, question: string) => {
    const current = state?.get();
    if (!current?.connection.gatewayId) return false;
    const gateway = `${current.connection.gatewayId}|`;
    if (!place.startsWith(gateway)) return false;
    const transcript = current.transcripts[place.slice(gateway.length)];
    const card = transcript?.questions.find((card) => card.id === question);
    // A stale transcript can identify a secret, but can't tell us a question has gone.
    return (
      card?.questions.some((item) => item.secret) ||
      (transcriptInSync(current.connection, transcript) && card?.status !== "pending")
    );
  };
  const put = (key: string, entry: QuestionEntry) => {
    entries.delete(key);
    if (entry.keepOwn && discard(...parts(key))) return;
    entries.set(key, entry);
    while (entries.size > MAX_QUESTION_DRAFTS) entries.delete(entries.keys().next().value!);
  };

  const follow = () => {
    const { connection } = state!.get();
    const mine = `${UNNAMED}${connection.target}|`;
    const gateway = `${connection.gatewayId}|`;
    let changed = false;
    for (const [key, entry] of [...entries]) {
      const [place, question] = parts(key);
      if (!place.startsWith(UNNAMED)) {
        if (!entry.keepOwn || !discard(place, question)) continue;
        entries.delete(key);
        changed = true;
        continue;
      }
      if (place.startsWith(mine) && connection.gatewayId === null) continue;
      entries.delete(key);
      changed = true;
      if (!place.startsWith(mine)) continue;
      const named = questionKey(gateway + place.slice(mine.length), question);
      put(named, {
        ...EMPTY,
        choices: entry.keepOwn
          ? withEarlier(entry.choices, fieldsOf(entries.get(named)))
          : entry.choices,
        ...(entry.keepOwn && { keepOwn: true }),
      });
    }
    if (changed) notify();
  };
  if (state) {
    state.subscribe(follow);
    follow();
  }

  return {
    kept: () =>
      [...entries].flatMap(([key, entry]): CardWords[] => {
        const fields = fieldsOf(entry);
        if (!fields.length) return [];
        const [place, question] = parts(key);
        if (place.startsWith(UNNAMED) || discard(place, question)) return [];
        return [[place, question, Object.fromEntries(fields)]];
      }),
    holds: (place) =>
      [...entries].some(
        ([key, { choices, sent }]) =>
          !sent && parts(key)[0] === place && Object.values(choices).some(({ own }) => own.trim()),
      ),
    restore(cards) {
      if (!cards.length) return;
      const early = new Map(entries);
      entries.clear();
      for (const [place, question, fields] of cards) {
        const key = questionKey(place, question);
        const now = early.get(key);
        if (now && !now.keepOwn) continue;
        const choices = withEarlier(now?.choices, Object.entries(fields));
        if (now) early.set(key, { ...now, choices });
        else put(key, { ...EMPTY, choices, keepOwn: true });
      }
      for (const [key, entry] of early) put(key, entry);
      if (state) follow();
      notify();
    },
    forget: () => forget(() => true),
    get: (key) => entries.get(key) ?? EMPTY,
    update: (key, change) => {
      if (dropped.has(key)) return;
      put(key, change(entries.get(key) ?? EMPTY));
      notify();
    },
    clear: (key) => {
      if (entries.delete(key)) notify();
    },
    drop: (place) => forget((each) => each === place),
    forgetGateway: (gatewayId) => forget((place) => place.startsWith(`${gatewayId}|`)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  function forget(matches: (place: string) => boolean) {
    let changed = false;
    for (const key of [...entries.keys()]) {
      if (!matches(parts(key)[0])) continue;
      entries.delete(key);
      dropped.delete(key);
      dropped.add(key);
      changed = true;
    }
    while (dropped.size > MAX_QUESTION_DRAFTS) dropped.delete(dropped.values().next().value!);
    if (changed) notify();
  }
}
