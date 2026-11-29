// A question card's answer so far and its last attempt, kept outside the card while the app runs
// (#57): leaving the chat and coming back finds what was chosen and typed, and what Try again
// sends. One for each question of each task, on each gateway the card was shown for
// (`Drafts.shown`), so a card of another gateway, with the same task and question ids, has its
// own. Read and changed at once, never from a render's copy, so a second tap in the same render
// sees the first. Not kept across launches. Cleared once the question has settled.

import type { QuestionAnswer } from "@clawtrate/core";
import type { Drafts as Choices } from "../../../packages/ui/src/cards/question-draft.ts";

/** What a press sends, which Try again sends once more, as it was. */
export type QuestionAttempt =
  { kind: "answer"; answers: Record<string, QuestionAnswer[]> } | { kind: "dismiss" };

export type QuestionEntry = {
  /** What is chosen and typed, for each question of the card. */
  choices: Choices;
  /** The last press: what it sent, or sends once the gateway it was shown for is back. */
  attempt: QuestionAttempt | null;
  /** The attempt waits for that gateway to be connected and to say who it is. */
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

/** An entry's key: the gateway shown (or the connection's target before it named itself), the task, the question. */
export const questionKey = (gateway: string, task: string, question: string) =>
  JSON.stringify([gateway, task, question]);

export type QuestionDrafts = {
  get(key: string): QuestionEntry;
  update(key: string, change: (entry: QuestionEntry) => QuestionEntry): void;
  clear(key: string): void;
  subscribe(listener: () => void): () => void;
};

export function createQuestionDrafts(): QuestionDrafts {
  const entries = new Map<string, QuestionEntry>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (key) => entries.get(key) ?? EMPTY,
    update: (key, change) => {
      const next = change(entries.get(key) ?? EMPTY);
      entries.delete(key);
      entries.set(key, next);
      while (entries.size > MAX_QUESTION_DRAFTS) entries.delete(entries.keys().next().value!);
      notify();
    },
    clear: (key) => {
      if (entries.delete(key)) notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
