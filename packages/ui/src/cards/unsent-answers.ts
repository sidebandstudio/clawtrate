// The answers typed here for questions that can take them no more: closed ones, also where the page
// of the chat that is loaded leaves them out, and those of a deleted chat.
import { trimTyped, type QuestionCard } from "@clawtrate/core";
import { draftKeys, keptDraft, letGoTyped, readDraft, unkeptDrafts } from "../kept-drafts.ts";
import { keptAnswers, recordOf } from "./kept-answers.ts";
import { hasAnswer, type Draft, type Drafts } from "./question-draft.ts";

const isDraft = (value: unknown): value is Draft => {
  const { picked, own } = (value ?? {}) as Partial<Draft>;
  return typeof own === "string" && Array.isArray(picked) && picked.every(Number.isInteger);
};
export const keptDrafts = keptAnswers<Drafts>(
  "question",
  (drafts) => Object.values(drafts).some(hasAnswer),
  (value) => recordOf(value, isDraft),
);
// The record can arrive before the reply to a press here. A refused press leaves the
// draft in place, even when another device answered while the press was on its way.
export const presses = new Map<string, Promise<string | null>>();

const at = (key: string) => `kept/${key}|question`;
/** The questions under `prefix` that hold an answer typed here. */
export const answerKeys = (prefix: string) =>
  draftKeys("kept/" + prefix)
    .filter((key) => key.endsWith("|question"))
    .map((key) => key.slice("kept/".length, -"|question".length));

export type LeftAnswer = { key: string; words: string; version: string };

export function discardAnswer({ key, version }: LeftAnswer) {
  if (readDraft(at(key)) !== version || presses.has(key)) return;
  keptDrafts.delete(key);
  // If the other window edited it since, that copy can now be read in this one.
  const latest = keptDraft(at(key));
  if (latest && latest !== version) letGoTyped(at(key));
}

/**
 * The words typed for the question `key`, which is known to take no answer any more. With its
 * `card` they are told from the answer the record holds. Never those of a hidden answer.
 */
export function leftAnswer(key: string, card?: QuestionCard): LeftAnswer | null {
  if (presses.has(key) || keptDrafts.isSecret(key)) return null;
  // Another window sent or discarded what storage had.
  if (!card && !keptDraft(at(key)) && !unkeptDrafts().has(at(key))) return null;
  const drafts = keptDrafts.get(key);
  if (!drafts) return null;
  const version = readDraft(at(key));
  if (card && (card.delivery !== undefined || card.questions.some((item) => item.secret))) {
    keptDrafts.delete(key);
    return null;
  }
  // A reply can be lost after the engine recorded the typed text. An option's
  // label alone never proves that the words in this field went.
  const given = (card?.raw as { answer?: { text?: string } | null } | null | undefined)?.answer
    ?.text;
  const typed = card
    ? card.questions.map(({ id }) => drafts[id]?.own ?? "")
    : Object.values(drafts).map(({ own }) => own);
  const words = typed.filter((text) => text.trim() !== "" && trimTyped(text) !== given);
  if (words.length > 0) return { key, version, words: words.join("\n\n") };
  if (card) discardAnswer({ key, version, words: "" });
  return null;
}

/** Those of the deleted chat `home`. */
export const deletedAnswers = (home: string) =>
  answerKeys(home + "|").flatMap((key) => leftAnswer(key) ?? []);
