// Which question the words in a message box answer (#6328). Only what was begun in an empty box
// while a question stood open answers it. All else is a message: words that stood there as the
// question came, and words that came back. It is kept beside the draft until the box is empty, so
// it holds after the chat was left and after a restart: in one value with the words, as
// `kept-drafts.ts` writes them (`writeWords`). With nothing kept, the words are a message.
// The answer to a question that asks for a secret isn't kept here but in `secret-draft.ts`.
import { useCallback, useSyncExternalStore } from "react";
import {
  carry,
  drawnFor,
  drawnNoMore,
  drawnWith,
  keepAnswers,
  keptEntry,
  onCarried,
  onDropped,
  typedHere,
} from "./kept-drafts.ts";
import type { ShownStamp } from "./stamp.ts";

/** Over words that are a message while a question could take them as its answer. */
export const MEANT_WORDS = {
  line: "This goes as a message, not as the answer.",
  answer: "Send as the answer",
} as const;

// A press belongs to the connection it went out on. Null means the answer outlived that connection.
type Press = ShownStamp | null | undefined;
const here = new Map<string, { question: string | null; press: Press }>();
export const answerPress = (key: string): Press => here.get(key)?.press;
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

onCarried((from, to) => {
  carry(here, from, to);
  for (const key of [from, to]) empty.delete(key);
});

/** The question the draft of `key` answers, by id; null for a message. */
export function draftAnswers(key: string): string | null {
  const known = empty.has(key) ? empty.get(key) : here.get(key)?.question;
  return known !== undefined ? known : keptAnswers(key);
}
/** The same of the words the browser keeps for `key`, another window's too. */
export const keptAnswers = (key: string): string | null => keptEntry(key).answers;
/** The same, followed as it changes. */
export function useDraftAnswers(key: string) {
  const read = () => here.get(key) ?? draftAnswers(key);
  const follow = useCallback((changed: () => void) => {
    readers.add(changed);
    return () => void readers.delete(changed);
  }, []);
  const value = useSyncExternalStore(follow, read, read);
  return value && typeof value === "object" ? value : { question: value, press: undefined };
}

/** Words are written for the draft of `key`, in one with what they are for: `question`, or a message. */
export function wroteAnswers(key: string, question: string | null, press?: Press): void {
  empty.delete(key);
  here.set(key, { question, press });
  tell();
}
/** The draft of `key` answers `question`, or is a message, with its words as they were. */
export function setDraftAnswers(key: string, question: string | null, press?: Press): void {
  keepAnswers(key, question, press !== undefined);
  wroteAnswers(key, question, press);
}
// The wait follows the draft across chats. A late reply still belongs to this press until an edit or retry.
export function beginAnswer(key: string, question: string, stamp: ShownStamp) {
  setDraftAnswers(key, question, stamp);
  let sent = here.get(key);
  const timer = setTimeout(() => {
    if (here.get(key) !== sent) return;
    wroteAnswers(key, question, null);
    sent = here.get(key);
  }, 30_000);
  return () => {
    clearTimeout(timer);
    return here.get(key) === sent;
  };
}
/** Keeps it once more, as the storage has room again. */
export function storeDraftAnswers(key: string): void {
  const known = here.get(key);
  if (known !== undefined) keepAnswers(key, known.question, known.press !== undefined);
}

/**
 * The box of `key` is drawn empty while `question` could be answered from it. `blank`: the spaces it
 * may hold. They are this window's, and go as other words take their place.
 */
export function boxEmptied(key: string, question: string | null, blank = ""): void {
  drawnWith(key, blank);
  if (here.get(key)?.question) keepAnswers(key, null);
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
  else if (question !== undefined || !here.has(key)) {
    const kept = drawnFor(key, words);
    wroteAnswers(key, kept.answers, kept.sent ? null : undefined);
  }
}
/** The box of `key` is no longer drawn. Words not written here are read again, and this with them. */
export function boxLeft(key: string): void {
  drawnNoMore(key);
  empty.delete(key);
  if (!typedHere(key) && !answerPress(key)) here.delete(key);
}

/** What words put together are for: an answer only where each is, to the same question. */
export const together = (first: string | null, ...others: (string | null)[]): string | null =>
  others.every((each) => each === first) ? first : null;
