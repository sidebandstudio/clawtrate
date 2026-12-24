// What of a routine's words a change gives anew: a change of only its time or place gives none.
import type { Payload } from "../wire/frames.ts";
import type { CheckIn } from "./state.ts";

const WORDS = ["name", "text", "purpose", "reads"];

/** A value as it is compared: the order of what a brief reads changes nothing. */
const plain = (value: unknown): string =>
  JSON.stringify(
    Array.isArray(value) ? value.map((each) => JSON.stringify(each)).sort() : (value ?? null),
  );

/** Which of the routine's words `given` changes. Words sent along as they are aren't among them. */
export const reworded = (checkIn: CheckIn, given: Payload): string[] =>
  WORDS.filter(
    (key) => key in given && plain(given[key]) !== plain((checkIn as unknown as Payload)[key]),
  );
