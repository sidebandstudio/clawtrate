// Which question the words in a message box answer (#6328). Only what was begun in an empty box
// while a question stood open answers it. All else is a message: words that stood there as the
// question came, and words that came back. It is kept beside the draft until the box is empty, so
// it holds after the chat was left and after a restart. With nothing kept, the words are a message.
// The answer to a question that asks for a secret isn't kept here but in `secret-draft.ts`.
import { useCallback, useSyncExternalStore } from "react";
import { onDropped, storage, typedHere } from "./kept-drafts.ts";
import { keepsOwn } from "./secret-draft.ts";

/** Over words that are a message while a question could take them as its answer. */
export const MEANT_WORDS = {
  line: "This goes as a message, not as the answer.",
  answer: "Send as the answer",
} as const;

// Named as a draft's parts are, so it goes with its chat, its bot or its computer (`dropDrafts`).
const keptAt = (key: string) => `clawtrate.draft-answers.${key}`;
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
export function keptAnswers(key: string): string | null {
  try {
    return storage().getItem(keptAt(key));
  } catch {
    return null;
  }
}
/** The same, followed as it changes. */
export function useDraftAnswers(key: string): string | null {
  const read = () => draftAnswers(key);
  const follow = useCallback((changed: () => void) => {
    readers.add(changed);
    return () => void readers.delete(changed);
  }, []);
  return useSyncExternalStore(follow, read, read);
}

function store(key: string, question: string | null): void {
  // Only beside the words it is for: with these refused, what is kept there is for the words there.
  if (!keepsOwn(key)) return;
  try {
    if (storage().getItem(keptAt(key)) === question) return;
    // Taken away first: refused, it leaves none for words it wasn't for.
    storage().removeItem(keptAt(key));
    if (question !== null) storage().setItem(keptAt(key), question);
  } catch {
    // Storage may be full or unavailable: it holds in this window, and after a restart the words
    // are a message.
  }
}
/** The draft of `key`, written already, answers `question`, or is a message. */
export function setDraftAnswers(key: string, question: string | null): void {
  empty.delete(key);
  here.set(key, question);
  store(key, question);
  tell();
}
/**
 * Keeps it once more: as the words are written, since another window may have kept its own there
 * meanwhile, and as the storage has room again.
 */
export function storeDraftAnswers(key: string): void {
  const known = here.get(key);
  if (known !== undefined) store(key, known);
}

/** The box of `key` is drawn empty while `question` could be answered from it. */
export function boxEmptied(key: string, question: string | null): void {
  if (here.get(key)) store(key, null);
  here.delete(key);
  if (empty.has(key) && empty.get(key) === question) return;
  empty.set(key, question);
  tell();
}
/**
 * Something is in the box of `key`: it is for what the box was for while it was empty. Of words the
 * box was drawn with, what is kept with them then holds, whatever another window keeps later.
 */
export function boxBegun(key: string): void {
  const question = empty.get(key);
  if (question !== undefined) setDraftAnswers(key, question);
  else if (!here.has(key)) here.set(key, draftAnswers(key));
}
/** The box of `key` is no longer drawn. Words not written here are read again, and this with them. */
export function boxLeft(key: string): void {
  empty.delete(key);
  if (!typedHere(key)) here.delete(key);
}

/**
 * The draft of `from` was written at `to` (`followDraft`), put in with what else is for the
 * questions `beside`: together they are an answer only where each is, to the same one.
 */
export function moveDraftAnswers(
  from: string,
  to: string,
  beside: readonly (string | null)[],
): void {
  const question = draftAnswers(from);
  const same = beside.every((each) => each === question);
  setDraftAnswers(from, null);
  setDraftAnswers(to, same ? question : null);
}
