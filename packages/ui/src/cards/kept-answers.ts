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
  unkeptParts,
} from "../kept-drafts.ts";

/** Those of one kind of card. `holds`: whether any were given; `is`: whether a card wrote them. */
export function keptAnswers<T extends object>(
  kind: string,
  holds: (answers: T) => boolean,
  is: (value: unknown) => value is T,
) {
  const at = (key: string) => `${key}|${kind}`;
  const clear = (key: string) =>
    kind === "question" ? discardShownWords(at(key)) : keepWords(at(key), "");
  const read = (key: string, stored: boolean) => {
    try {
      const words = kind === "question" ? shownWords(at(key), stored) : keptWords(at(key));
      const value: unknown = JSON.parse(words || "null");
      return is(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    /**
     * With `shared` given, as a card opens, what storage has now: another window may have typed
     * since. True keeps the parts only this window holds. Left out, what this window last showed.
     */
    get(key: string, shared?: boolean): T | undefined {
      const latest = read(key, shared !== undefined);
      const pending = shared && unkeptParts(at(key));
      if (!pending) return latest;
      const here = Object.entries(read(key, false) ?? {}).filter(([id]) => pending.has(id));
      const merged = { ...latest, ...Object.fromEntries(here) };
      return is(merged) ? merged : latest;
    },
    /** `secret`: kept while the app runs alone, never in the browser's storage. */
    set: (key: string, answers: T, secret = false, part?: string) =>
      holds(answers) ? keepWords(at(key), JSON.stringify(answers), secret, part) : clear(key),
    isSecret: (key: string) => isSecretWords(at(key)),
    /** A receipt can come back to a different editor of this same question. */
    clearOnReceipt(key: string) {
      const shown = shownWords(at(key));
      return () => {
        if (shownWords(at(key)) === shown) clear(key);
      };
    },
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
