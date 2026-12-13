// A question card's answer so far and its last attempt, kept outside the card while the app runs
// (#57): leaving the chat and coming back finds what was chosen and typed, and what Try again
// sends. One for each question of each task, on each gateway the card was shown for, where the
// chat's draft is (`Drafts.place`), so a card of another gateway, with the same task and question
// ids, has its own. As drafts do, what was put together before the gateway named itself moves to
// that gateway once the same connection names it, and goes with a connection replaced; a press
// that waited there doesn't move, as a waiting Send doesn't once its draft moves. Read and changed
// at once, never from a render's copy, so a second tap in the same render sees the first. Not kept
// across launches. Cleared once the question has settled, and a deleted task's all at once
// (`drop`), which a late outcome of one of them doesn't bring back.

import type { ConnectionState, LateChoice, QuestionAnswer, QuestionCard } from "@clawtrate/core";
import { oldestPending } from "../../../packages/ui/src/cards/placement.ts";
import type { Drafts as Choices } from "../../../packages/ui/src/cards/question-draft.ts";
import { draftKey, gatewayOf } from "./drafts.ts";

// Only an empty composer defaults to the oldest question. A draft for a settled
// question must never become an answer to the next one.
export function answerTarget(
  cards: QuestionCard[],
  draft: string | null | undefined,
  choice: { id: string; active: boolean } | null,
) {
  const selected = cards.find(
    (card) => card.id === (draft ?? choice?.id) && card.status === "pending",
  );
  const oldest = oldestPending(
    { questions: cards, approvals: [] },
    { canAnswer: true, canApprove: false },
  );
  const card = selected ?? cards.find((card) => card.id === oldest?.id);
  if (!card?.ordinary || !card.questions[0]?.allowsOther) return null;
  const active = draft !== undefined ? draft === card.id : choice?.id !== card.id || choice.active;
  return { card, active };
}

/** What a press sends, which Try again sends once more, as it was. */
export type QuestionAttempt =
  | { kind: "answer"; answers: Record<string, QuestionAnswer[]> }
  | { kind: "dismiss" }
  | { kind: "late"; choice: LateChoice };

export type QuestionEntry = {
  /** What is chosen and typed, for each question of the card. */
  choices: Choices;
  /** The last press: what it sent, or sends once Send would go. */
  attempt: QuestionAttempt | null;
  /** The attempt waits until Send would go (`sendWait`), while its card is in the chat. */
  waiting: boolean;
  /** The attempt is with core: nothing else is taken until it settles. */
  sending: boolean;
  /** Why the attempt was refused, where core put no error on the card. */
  refused: string | null;
};

const EMPTY: QuestionEntry = {
  choices: {},
  attempt: null,
  waiting: false,
  sending: false,
  refused: null,
};

/** Entries kept at most: past this, the oldest gives way. */
export const MAX_QUESTION_DRAFTS = 50;

/** An entry's key: where the chat's draft is kept (`Drafts.place`), and the question. */
export const questionKey = (place: string, question: string) => JSON.stringify([place, question]);

export type QuestionDrafts = {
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
  get(): { connection: Pick<ConnectionState, "gatewayId" | "target"> };
  subscribe(listener: () => void): () => void;
};

/** A draft's place before its gateway named itself (`draftKey`'s): `#<target>|<task>`. */
const UNNAMED = "#";

export function createQuestionDrafts(state?: QuestionDraftsState): QuestionDrafts {
  const entries = new Map<string, QuestionEntry>();
  // Entries of deleted tasks: an outcome that lands after the delete puts nothing back. A new
  // task's questions have ids of their own, so its entries are other keys.
  const dropped = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const put = (key: string, entry: QuestionEntry) => {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > MAX_QUESTION_DRAFTS) entries.delete(entries.keys().next().value!);
  };

  const follow = () => {
    const { connection } = state!.get();
    const mine = `${UNNAMED}${connection.target}|`;
    let changed = false;
    for (const [key, entry] of [...entries]) {
      const [place, question] = JSON.parse(key) as [string, string];
      if (!place.startsWith(UNNAMED)) continue;
      if (place.startsWith(mine) && connection.gatewayId === null) continue;
      entries.delete(key);
      changed = true;
      if (!place.startsWith(mine)) continue;
      const named = draftKey(connection, place.slice(mine.length));
      put(questionKey(named, question), { ...EMPTY, choices: entry.choices });
    }
    if (changed) notify();
  };
  if (state) {
    state.subscribe(follow);
    follow();
  }

  return {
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
    forgetGateway: (gatewayId) => forget((place) => gatewayOf(place) === gatewayId),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  function forget(matches: (place: string) => boolean) {
    let changed = false;
    for (const key of [...entries.keys()]) {
      if (!matches((JSON.parse(key) as [string, string])[0])) continue;
      entries.delete(key);
      dropped.delete(key);
      dropped.add(key);
      changed = true;
    }
    while (dropped.size > MAX_QUESTION_DRAFTS) dropped.delete(dropped.values().next().value!);
    if (changed) notify();
  }
}
