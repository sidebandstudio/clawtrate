// A question's unsent answers, by connection, task and question, kept while its card is away
// (another bot, Settings) and across a restart (`keepWords`). They go once the question is answered
// or dismissed from here, or with its task, bot or computer. An unsent answer can still be copied
// when another device answers. A secret stays in memory only while its question waits.
import {
  discardShownWords,
  isSecretWords,
  keepWords,
  keptWords,
  shownWords,
} from "../kept-drafts.ts";

/** Those of one kind of card. `holds`: whether any were given; `is`: whether a card wrote them. */
export function keptAnswers<T>(
  kind: string,
  holds: (answers: T) => boolean,
  is: (value: unknown) => value is T,
) {
  const at = (key: string) => `${key}|${kind}`;
  const read = kind === "question" ? shownWords : keptWords;
  const clear = (key: string) =>
    kind === "question" ? discardShownWords(at(key)) : keepWords(at(key), "");
  return {
    get(key: string): T | undefined {
      try {
        const value: unknown = JSON.parse(read(at(key)) || "null");
        return is(value) ? value : undefined;
      } catch {
        return undefined;
      }
    },
    /** `secret`: kept while the app runs alone, never in the browser's storage. */
    set: (key: string, answers: T, secret = false) =>
      holds(answers) ? keepWords(at(key), JSON.stringify(answers), secret) : clear(key),
    isSecret: (key: string) => isSecretWords(at(key)),
    delete: clear,
  };
}

/** Whether `value` is an object whose every value is as `is` says. */
export const recordOf = <V>(
  value: unknown,
  is: (each: unknown) => each is V,
): value is Record<string, V> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(is);
