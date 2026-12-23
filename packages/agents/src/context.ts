import type { SteerInput, TurnFile, TurnInput } from "./adapter.ts";
import { withFiles } from "./files.ts";
import { withLinks } from "./links.ts";

/**
 * A turn's text as the agent's program gets it: the conversation so far, when it is given, then
 * the application's note, when there is one, then the words.
 */
export const withContext = (input: Pick<TurnInput, "text" | "context" | "history">): string => {
  const ahead = [input.history, input.context].filter((part) => part).join("\n\n");
  return ahead ? `${ahead}\n\n${input.text}` : input.text;
};

/** A turn as a session gives it: without the conversation so far when its own went on (`resumed`). */
export const forConversation = <T extends Pick<TurnInput, "history">>(
  input: T,
  resumed: boolean,
): T => {
  if (!resumed || input.history === undefined) return input;
  const { history: _history, ...rest } = input;
  return rest as T;
};

/**
 * A turn's or a steer's text: the conversation so far and the note first, then `files` (those the
 * agent reads with its own tools) named in a marked line, then the tasks the person linked in
 * another, then the person's words. A command's words come first, as written, and those lines
 * after them: a program runs a command only from the start of the text, and takes what follows its
 * name as the command's own. `named` names the files, for a session that can open none.
 */
export function turnText(
  input: SteerInput & Pick<TurnInput, "context" | "history" | "command">,
  files: readonly TurnFile[],
  named: (text: string, files: readonly TurnFile[]) => string = withFiles,
): string {
  const text =
    input.command === true
      ? withLinks(withFiles(input.text, files, true), input.links, true)
      : named(withLinks(input.text, input.links), files);
  return withContext({ ...input, text });
}
