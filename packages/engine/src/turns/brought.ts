// What a bot is given of a chat brought over from another app (`import/`), handed to it with a new
// conversation (`handoff.ts`) or read by itself (`tools/read-task.ts`).
import { writerTold } from "../moved-writer.ts";
import type { EngineRecord } from "../record.ts";
import type { Message } from "../types.ts";

/** Who said the person's own words, and the bot's, as the bot is told. */
export const PERSON = "The person";
export const BOT = "You";

/** On a message of the person's own there that the bot never answered. */
export const NEVER_ANSWERED = "never answered";

/** In place of a message that isn't given, where the bot reads the chat itself. */
export const NOT_GIVEN_TEXT =
  "(Not given to you: it was never answered there, and it isn't known that the person wrote it. " +
  "The person can see it in the chat.)";

/** What is said once of the `count` messages that weren't given. */
export const notGivenLine = (count: number): string =>
  count === 1
    ? "1 message there was never answered and isn't given to you, as it isn't known that the " +
      "person wrote it. The person can see it in the chat. If they ask you to go on with it, say " +
      "so and ask what they want done."
    : `${count} messages there were never answered and aren't given to you, as it isn't known that ` +
      "the person wrote them. The person can see them in the chat. If they ask you to go on with " +
      "one, say so and ask what they want done.";

/**
 * Those of `said`, oldest first, that the bot never answered: someone else wrote next, or nobody
 * did, before a word of its own.
 */
export function unanswered<T extends { readonly who: string }>(said: readonly T[]): ReadonlySet<T> {
  const never = new Set<T>();
  let next: string | undefined;
  let answered = false;
  for (const each of said.toReversed()) {
    answered = each.who === BOT || next === BOT || (answered && next === each.who);
    if (!answered) never.add(each);
    next = each.who;
  }
  return never;
}

/**
 * The ids of those among `brought`, what came over in its order and up to its end, that the bot never
 * answered there: the person's own, which it is given as that, and the others, which it isn't given.
 */
export function neverAnswered(
  record: EngineRecord,
  brought: readonly Message[],
): { persons: ReadonlySet<string>; others: ReadonlySet<string> } {
  const said = record.view((state) =>
    brought
      .filter(({ text, files, file }) => text.trim() !== "" || files.length > 0 || file !== null)
      .map((message) => ({
        id: message.id,
        who: message.role === "bot" ? BOT : (writerTold(state, message) ?? PERSON),
      })),
  );
  const never = [...unanswered(said)];
  const idsOf = (persons: boolean) =>
    new Set(never.filter(({ who }) => (who === PERSON) === persons).map(({ id }) => id));
  return { persons: idsOf(true), others: idsOf(false) };
}
