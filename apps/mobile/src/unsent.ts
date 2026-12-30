// What a chat holds unsent on this phone: its message box, the box's files and quotes, and what is
// typed in its question cards. An answer that may be private counts, and is never given out here:
// one no question vouches for, as once its chat is gone, may be.

import { withThreadLinks, type QuestionCard } from "@clawtrate/core";
import { dropQuotes, quoted, quotesAt } from "../../../packages/ui/src/quotes.ts";
import { forgetDeletedTask } from "./deleted-task.ts";
import { bodyOf, draftKey } from "./drafts.ts";
import type { Runtime } from "./runtime.ts";
import { putEditBack } from "./take-out.ts";

export type Place = { gatewayId: string; taskKey: string };
type Kept = Pick<Runtime, "drafts" | "attached">;
const boxOf = ({ gatewayId, taskKey }: Place) => draftKey({ gatewayId, target: 0 }, taskKey);

export function holdsUnsent({ drafts, attached }: Kept, place: Place): boolean {
  const key = boxOf(place);
  return (
    drafts.get(key).trim() !== "" ||
    drafts.aside(key) !== "" ||
    drafts.chip(key) !== null ||
    drafts.taskKeys(key).length > 0 ||
    drafts.hasOtherAnswers(key) ||
    drafts.lostEdits(key).length > 0 ||
    attached.get(key).some((file) => !file.gone) ||
    quotesAt(place).length > 0 ||
    drafts.questions.holds(key)
  );
}

/**
 * The chat is no more: its box holds a message alone. A private answer is let go. The others join
 * the message only by the `cards` they were typed for, as this phone last read them.
 */
export function leaveMessage(
  { drafts, attached }: Kept,
  place: Place,
  cards: readonly QuestionCard[] | undefined,
): void {
  const key = boxOf(place);
  if (drafts.secret(key)) drafts.set(key, "");
  const answers = drafts.questionId(key);
  if (cards && (answers === null || cards.some((card) => card.id === answers)))
    drafts.switchAnswer(
      key,
      cards.map((card) => ({ ...card, status: "cancelled" })),
      null,
    );
  for (const { id } of drafts.lostEdits(key)) putEditBack({ drafts, attached }, key, place, id);
}

export type Unsent = {
  text: string;
  files: readonly string[];
  /** There is an answer too, which may be private: it is only said to be there. */
  answer: boolean;
  /** Anything at all, also what can't be shown: a link whose own chat is gone. */
  held: boolean;
};

/** `titleOf` names a chat the list holds: a link to any other is left out, as Send leaves it out. */
export function unsentAt(
  { drafts, attached }: Kept,
  place: Place,
  titleOf: (taskKey: string) => string | undefined,
): Unsent {
  const key = boxOf(place);
  const answers = drafts.questionId(key) !== null;
  const words = answers ? drafts.aside(key) : drafts.get(key) || drafts.aside(key);
  const links = drafts.taskKeys(key).flatMap((task) => {
    const title = titleOf(task);
    return title === undefined ? [] : [{ link: { gateway: place.gatewayId, key: task }, title }];
  });
  const typed = drafts.questions
    .kept()
    .flatMap(([at, , fields]) => (at === key ? Object.values(fields) : []));
  return {
    text: [
      ...quotesAt(place).map(quoted),
      bodyOf(answers ? null : drafts.chip(key), withThreadLinks(words, links)),
      ...typed,
    ]
      .filter((part) => part.trim())
      .join("\n\n"),
    files: attached.get(key).flatMap((file) => (file.gone ? [] : [file.name])),
    answer: answers || drafts.hasOtherAnswers(key),
    held: holdsUnsent({ drafts, attached }, place),
  };
}

/** Discard. What the phone's storage doesn't let go of is offered again when the app next opens. */
export function discardUnsent(kept: Kept, place: Place): void {
  dropQuotes(place.gatewayId, place.taskKey);
  void forgetDeletedTask({ ...kept, questions: kept.drafts.questions }, boxOf(place)).catch(
    () => {},
  );
}
