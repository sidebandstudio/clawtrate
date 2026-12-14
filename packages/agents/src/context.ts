import type { SteerInput, TurnFile, TurnInput } from "./adapter.ts";
import { withFiles } from "./files.ts";
import { withLinks } from "./links.ts";

/** A turn's text as the agent's program gets it: the application's note, when there is one, first. */
export const withContext = (input: Pick<TurnInput, "text" | "context">): string =>
  input.context ? `${input.context}\n\n${input.text}` : input.text;

/**
 * A turn's or a steer's text: the note first, then `files` (those the agent reads with its own
 * tools) named in a marked line, then the tasks the person linked in another, then the person's
 * words. A command's words come first, as written, and those lines after them: a program runs a
 * command only from the start of the text, and takes what follows its name as the command's own.
 */
export function turnText(
  input: SteerInput & Pick<TurnInput, "context" | "command">,
  files: readonly TurnFile[],
): string {
  const text =
    input.command === true
      ? withLinks(withFiles(input.text, files, true), input.links, true)
      : withFiles(withLinks(input.text, input.links), files);
  return withContext({ ...input, text });
}
