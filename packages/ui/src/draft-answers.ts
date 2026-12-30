// Which question the words in a message box answer (#6328). Only what was begun in an empty box
// while a question stood open answers it. All else is a message: words that stood there as the
// question came, and words that came back. It is kept beside the draft until the box is empty, so
// it holds after the chat was left and after a restart: in one value with the words, as
// `kept-drafts.ts` writes them (`writeWords`). With nothing kept, the words are a message.
// The answer to a question that asks for a secret isn't kept here but in `secret-draft.ts`.
import { useCallback, useSyncExternalStore } from "react";
import {
  drawnFor,
  drawnNoMore,
  drawnWith,
  keepAnswers,
  keptEntry,
  onDropped,
  typedHere,
} from "./kept-drafts.ts";

/** Over words that are a message while a question could take them as its answer. */
export const MEANT_WORDS = {
  line: "This goes as a message, not as the answer.",
  answer: "Send as the answer",
} as const;

/** What this window knows of the drafts it holds; null for a message. */
const here = new Map<string, string | null>();
/** Of each empty box drawn here, the question that what is put in it next answers. */
const empty = new Map<string, string | null>();
const readers = new Set<() => void>();
const tell = () => {
  for (const read of [...readers]) read();
};
onDropped((which) => {
  for (const held of [here, empty])
    for (const key of [...held.keys()]) if (which(key)) held.delete(key);
});

/** The question the draft of `key` answers, by id; null for a message. */
export function draftAnswers(key: string): string | null {
  const known = empty.has(key) ? empty.get(key) : here.get(key);
  return known !== undefined ? known : keptAnswers(key);
}
/** The same of the words the browser keeps for `key`, another window's too. */
export const keptAnswers = (key: string): string | null => keptEntry(key).answers;
/** The same, followed as it changes. */
export function useDraftAnswers(key: string): string | null {
  const read = () => draftAnswers(key);
  const follow = useCallback((changed: () => void) => {
    readers.add(changed);
    return () => void readers.delete(changed);
  }, []);
  return useSyncExternalStore(follow, read, read);
}

/** Words are written for the draft of `key`, in one with what they are for: `question`, or a message. */
export function wroteAnswers(key: string, question: string | null): void {
  empty.delete(key);
  here.set(key, question);
  tell();
}
/** The draft of `key` answers `question`, or is a message, with its words as they were. */
export function setDraftAnswers(key: string, question: string | null): void {
  keepAnswers(key, question);
  wroteAnswers(key, question);
}
/** Keeps it once more, as the storage has room again. */
export function storeDraftAnswers(key: string): void {
  const known = here.get(key);
  if (known !== undefined) keepAnswers(key, known);
}

/** The box of `key` is drawn empty while `question` could be answered from it. */
export function boxEmptied(key: string, question: string | null): void {
  drawnWith(key, "");
  if (here.get(key)) keepAnswers(key, null);
  here.delete(key);
  if (empty.has(key) && empty.get(key) === question) return;
  empty.set(key, question);
  tell();
}
/**
 * Something is in the box of `key`, and `words` in its field. What was put there is for what the box
 * was for while it was empty. Of words the box was drawn with, what is kept with those very words
 * holds, whatever another window keeps later.
 */
export function boxBegun(key: string, words: string): void {
  drawnWith(key, words);
  const question = empty.get(key);
  if (question !== undefined && (words === "" || typedHere(key))) setDraftAnswers(key, question);
  else if (question !== undefined || !here.has(key)) wroteAnswers(key, drawnFor(key, words));
}
/** The box of `key` is no longer drawn. Words not written here are read again, and this with them. */
export function boxLeft(key: string): void {
  drawnNoMore(key);
  empty.delete(key);
  if (!typedHere(key)) here.delete(key);
}

/** What words put together are for: an answer only where each is, to the same question. */
export const together = (first: string | null, ...others: (string | null)[]): string | null =>
  others.every((each) => each === first) ? first : null;
