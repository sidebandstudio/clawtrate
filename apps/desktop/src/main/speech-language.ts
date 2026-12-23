// The language Dictate and calls listen for: the Mac's own, or one the person chose in Settings among
// those the helper recognizes on the device. Kept and checked here, never taken from the page.
import type { SpeechLanguages } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { keep, printed, type StartHelper } from "./dictate.ts";

/** A language's tag as the helper names it and takes it: "de-DE", "es-419". */
const isTag = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i.test(value);

/** The kept choice, or null for the Mac's own language, also when the file holds anything else. */
function readChoice(file: string): string | null {
  try {
    const kept = readFileSync(file, "utf8");
    return isTag(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** `changed` is called after each new choice. */
export function speechLanguage(start: StartHelper, file: string, changed: () => void) {
  let chosen = readChoice(file);
  /** What the helper said last: only a language in it can be chosen. */
  let found: Omit<SpeechLanguages, "chosen"> = { own: null, here: null };
  return {
    chosen: () => chosen,
    /** Read anew from the helper, which asks the system for nothing. */
    async read(): Promise<SpeechLanguages> {
      try {
        const line = JSON.parse(await printed(() => start("--languages"), 8_192));
        const { own, languages } = line as { own: unknown; languages: unknown };
        if ((own !== null && !isTag(own)) || !Array.isArray(languages) || !languages.every(isTag))
          throw new Error("The languages couldn’t be read.");
        found = { own, here: languages };
      } catch {
        found = { own: null, here: null };
      }
      return { chosen, ...found };
    },
    choose(next: unknown): SpeechLanguages {
      const offered = next === null || (isTag(next) && !!found.here?.includes(next));
      if (offered && next !== chosen && keep(file, next)) {
        chosen = next;
        changed();
      }
      return { chosen, ...found };
    },
  };
}
export type SpeechLanguage = ReturnType<typeof speechLanguage>;
