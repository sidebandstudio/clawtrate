import type { TurnInput } from "./adapter.ts";

/** A turn's text as the agent's program gets it: the application's note, when there is one, first. */
export const withContext = (input: TurnInput): string =>
  input.context ? `${input.context}\n\n${input.text}` : input.text;
