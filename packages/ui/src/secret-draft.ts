// Words typed in the message box as the answer to a question that asks for a secret (#4124), by
// draft key. They are that question's alone: nothing sends them anywhere else, whatever becomes of
// it, and they are for this page alone (`isSecretDraft`), until the box is empty. A message begun
// before the question came is none of it: it is set aside, kept as it stood, until nothing asks for
// a secret any more or the box is cleared.
import { trimTyped } from "@clawtrate/core";
import {
  both,
  carry,
  isSecretDraft,
  keptBeside,
  keptDraft,
  onCarried,
  onDropped,
  readDraft,
  writeEntry,
} from "./kept-drafts.ts";
import { draftAnswers, wroteAnswers } from "./draft-answers.ts";
import type { SendMode } from "./live.ts";

/** Over words typed as a secret answer that can't go to their question: it closed, or stands open. */
export const SECRET_WORDS = {
  closed: {
    title: "That question has closed.",
    text: "What you typed was only meant as its answer, so it won't be sent as a message.",
  },
  open: {
    title: "That question is still open.",
    text: "To answer it, remove what you added beside your answer. What you typed won't be sent as a message.",
  },
  /** Several questions are open, and one of them asks for a secret (`mustChoose`). */
  choose: { title: "Choose which question this answers.", text: "" },
  clear: "Clear",
};

interface Secret {
  /** The question it answers. */
  to: string;
  /** Of each character in the box, whether it is of the message that stood there before. */
  stood: boolean[];
  /** Typed as the run that asks was being stopped (`Written.passing`). */
  passing?: true;
}
const secrets = new Map<string, Secret>();
/** The message set aside from the box of `key`, as it stood, until it is put back. */
const aside = new Map<string, string>();
onDropped((which) => {
  for (const key of [...aside.keys()]) if (which(key)) aside.delete(key);
});
onCarried((from, to) => {
  carry(secrets, from, to);
  carry(aside, from, to);
});
const secretAt = (key: string) => (isSecretDraft(key) ? secrets.get(key) : undefined);

/** What is known of the words a draft is written with. */
export interface Written {
  /** The question that what is new in them answers with a secret; null for none. */
  answers: string | null;
  /** What is new in them is a message that came back, whatever the box holds: set aside with `at`. */
  message?: true;
  /** Not all of them is its answer: that is held back until the box is empty. */
  mixed?: true;
  /**
   * The run that asks is being stopped: what is new may be its answer still. Once the question has
   * closed it is the person's to send or to clear (`letPass`).
   */
  passing?: true | undefined;
  /** Where what is new stands, when known: around it all is as it was. */
  at?: { from: number; to: number } | undefined;
  /** The words of the message that has just gone out of them. */
  sent?: string;
  /**
   * The question that all of them but a secret answer are for, null for a message. Left out, they are
   * for what the draft was for before.
   */
  meant?: string | null;
}

/** Where `now` is new against `was`: as `at` says (`sure`), where that fits, else between what both share. */
function changed(was: string, now: string, at: Written["at"]) {
  if (at) {
    const until = was.length - (now.length - at.to);
    const around = was.slice(0, at.from) + was.slice(until);
    if (until >= at.from && around === now.slice(0, at.from) + now.slice(at.to))
      return { ...at, sure: true };
  }
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from += 1;
  let tail = 0;
  while (tail < most - from && was.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
  return { from, to: now.length - tail, sure: false };
}

/** Writes the words of `key`. A secret answer stays one until they are empty. */
export function writeWords(key: string, words: string, how: Written): void {
  const { answers, message, mixed, sent, meant = draftAnswers(key) } = how;
  const held = secretAt(key);
  const was = readDraft(key);
  const to = held?.to ?? answers;
  if (sent !== undefined) wentOut(key, sent);
  // Where a secret is asked for, a message in the box is set aside as that is changed or emptied.
  else if (to !== null && !held && words !== was && was.trim()) setAside(key, was);
  if (words === "" || to === null || (!held && words === was)) {
    secrets.delete(key);
    writeEntry(key, words, false, earlierWords(key), meant);
    if (words !== "") wroteAnswers(key, meant);
    return;
  }
  const { from, to: until, sure } = changed(was, words, how.at);
  const stood = held?.stood ?? Array.from({ length: was.length }, () => true);
  const rest = was.length - (words.length - until);
  // Where some of the message was changed and nothing says to what, it may still be there.
  const unsure = !sure && stood.slice(from, rest).includes(true);
  // Only where its place is told: else nothing says which of these words are the message.
  if (message && sure) setAside(key, trimTyped(words.slice(from, until)), true);
  // A message, or the answer to another question, holds the answer back.
  const other = message === true || (answers !== null && answers !== to);
  secrets.set(key, {
    to,
    ...(how.passing && (!held || held.passing) && { passing: true as const }),
    stood:
      mixed || (message && !sure)
        ? Array.from({ length: words.length }, () => true)
        : [
            ...stood.slice(0, from),
            ...Array.from({ length: until - from }, () => other || unsure),
            ...stood.slice(rest),
          ],
  });
  writeEntry(key, words, true, earlierWords(key), meant);
  wroteAnswers(key, meant);
}

/** The question the words of `key` are the secret answer to; null for any other words. */
export const secretAnswerTo = (key: string): string | null => secretAt(key)?.to ?? null;

/** Whether the words of `key` wait only for a run to have stopped. */
export const isPassing = (key: string): boolean => secretAt(key)?.passing === true;
/**
 * That run has stopped, and its question closed: the words of `key` go where the person sends them,
 * and are for this page alone until the box is empty. False where they weren't waiting for that.
 */
export function letPass(key: string): boolean {
  const held = secretAt(key);
  if (!held?.passing) return false;
  // What stood there before is among them still.
  if (held.stood.includes(true)) aside.delete(key);
  secrets.delete(key);
  return true;
}

/** The message set aside from the box of `key`; "" for none. */
export const earlierWords = (key: string): string => aside.get(key) ?? "";
function setAside(key: string, words: string, first = false): void {
  const there = earlierWords(key);
  const all = first ? both(words, there) : both(there, words);
  if (all) aside.set(key, all);
}
/** Ends what is set aside for `key`, to be put in a box in the same step: the browser still keeps it. */
export function takeEarlier(key: string): string {
  const words = earlierWords(key);
  aside.delete(key);
  return words;
}
/** `words` were sent: they are set aside no longer, and anything else is. */
function wentOut(key: string, words: string): void {
  const there = takeEarlier(key);
  if (there.trim() === words.trim()) return;
  setAside(key, there.endsWith(`\n${words}`) ? there.slice(0, -words.length - 1) : there);
}

/** Whether the message `words`, which began the draft of `key`, is there still: in its box, or set aside. */
export function stillHolds(key: string, words: string): boolean {
  if (words === "") return true;
  const beside = `\n${earlierWords(key)}\n`;
  if ([words, trimTyped(words)].some((each) => beside.includes(`\n${each}\n`))) return true;
  return !secretAt(key) && readDraft(key).startsWith(words);
}
/** The box of `key` without the message `words` at its start. A secret answer there stays whole. */
export function withoutSent(key: string, words: string): string {
  const box = readDraft(key);
  if (!box.startsWith(words)) return box;
  const rest = box.slice(words.length);
  const stood = secretAt(key)?.stood;
  // Beside one, only what is the message for certain is taken out.
  if (stood && (stood.slice(0, words.length).includes(false) || /^\S/.test(rest))) return box;
  const next = trimTyped(rest);
  // Its last space stays: the person may be typing on.
  return next && next + rest.slice(rest.trimEnd().length);
}

/** Whether the browser keeps this page's own words for `key`: not another window's, nor older ones. */
export const keepsOwn = (key: string): boolean =>
  keptDraft(key) === both(earlierWords(key), isSecretDraft(key) ? "" : readDraft(key));
/** What the browser keeps for `key` that isn't this page's own: another window's words. */
export const othersWords = (key: string): string => (keepsOwn(key) ? "" : keptBeside(key));
/** Whether the secret answer in the box of `key` stands beside something else. */
export const isMixed = (key: string): boolean => secretAt(key)?.stood.includes(true) === true;
/** `words` are never put in with the secret answer of `key`: they are set aside for its box. */
export function putAside(key: string, words: string): void {
  if (words.trim()) setAside(key, words);
}
/** What is set aside for `from` is set aside for `to`: its draft goes there. */
export function moveEarlier(from: string, to: string): void {
  setAside(to, takeEarlier(from));
}

/**
 * Whether the words of `key` may go out as `how`: a secret answer only as one, to its own question,
 * and with nothing of an earlier message in it.
 */
export function mayGo(
  key: string,
  how: SendMode | "new-task",
  answered: { id: string } | null,
): boolean {
  const secret = secretAt(key);
  if (!secret) return true;
  const words = readDraft(key);
  return (
    how === "hold" &&
    answered?.id === secret.to &&
    !secret.stood.some((stood, at) => stood && words[at]?.trim())
  );
}
