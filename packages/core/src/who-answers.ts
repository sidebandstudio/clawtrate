// Whom an open card waits for, as the engine says on it (`you`, `canAnswer`). It may be someone else
// only where several people use the engine (`you.team`). With one person it waits for them on each of
// their devices, also one that can't answer it.
import { PHRASES } from "./action-words.ts";
import type { ApprovalCard } from "./approvals.ts";
import type { Run, TaskActivity } from "./runs.ts";

type Asked = {
  you?: ApprovalCard["you"] | undefined;
  canAnswer?: ApprovalCard["canAnswer"] | undefined;
};

/**
 * Whether the card waits for a yes, or an answer, from the person here: with several people, not from
 * who may only say no.
 */
export const takesAnswer = ({ you }: Asked): boolean => you?.team !== true || you.answer;

/**
 * Whom the card waits for, in words: the first who can answer it. The owner's own other device is
 * told "you", as only another of their computers takes it. Undefined with one person.
 */
export function waitsForWords({ you, canAnswer }: Asked): string | undefined {
  if (you?.team !== true) return undefined;
  const who = canAnswer?.[0];
  if (you.answer || who?.you) return PHRASES.waitingForYou;
  return who === undefined ? PHRASES.waitingForAnswer : `Waiting for ${who.name ?? "the owner"}`;
}

/** Of several such words: the person here before anyone else, then whom the first waits for. */
export function firstWaits(words: readonly (string | undefined)[]): string | undefined {
  if (words.includes(undefined)) return undefined;
  return words.includes(PHRASES.waitingForYou) ? PHRASES.waitingForYou : words[0];
}

/** The cards the run waits on, in its own order; one that isn't here says nothing of anyone. */
export const asksOf = (
  run: Pick<Run, "pendingCards">,
  { approvals, questions }: Pick<TaskActivity, "approvals" | "questions">,
): Asked[] =>
  run.pendingCards.map(
    ({ id }) => [...approvals, ...questions].find((card) => card.id === id) ?? {},
  );

/** Whether all the run waits on is for someone else to answer. */
export function onlyOthers(
  run: Pick<Run, "pendingCards">,
  cards: Pick<TaskActivity, "approvals" | "questions">,
): boolean {
  const asks = asksOf(run, cards);
  return asks.length > 0 && !asks.some(takesAnswer);
}

/** Whom the run waits for, in words; undefined with one person, or where it waits for none. */
export const runWaits = (
  run: Pick<Run, "pendingCards">,
  cards: Pick<TaskActivity, "approvals" | "questions">,
): string | undefined => firstWaits(asksOf(run, cards).map(waitsForWords));

/** "Otto is waiting for Robin", where the card waits for someone else; else undefined. */
export const waitsForAnother = (bot: string, words: string | undefined): string | undefined =>
  words === undefined || words === PHRASES.waitingForYou
    ? undefined
    : `${bot} is ${insideWords(words)}`;

/** Such words inside a sentence: the name in them keeps its capital. */
export const insideWords = (words: string): string =>
  words.charAt(0).toLowerCase() + words.slice(1);
