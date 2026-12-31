import type { Message } from "../types.ts";

/**
 * What a bot is told of the files of another bot's request (#6632), next to its brief: whether any
 * came, and that an earlier copy never stands in for one that didn't. A bot can call a file attached
 * and not send it, and the bot it asks may have one of that name from before. Only from what came
 * with the message: never what the asking bot's chat holds. It is guidance, which nothing enforces.
 */
export function requestFilesText({ file, files }: Pick<Message, "file" | "files">): string {
  const came =
    file === null && files.length === 0
      ? "no file came with this request."
      : "only the files listed with this request came with it, at the paths given there.";
  return (
    `From Clawtrate: ${came} When it speaks of a file as attached or sent with it, only one that ` +
    "came counts. If you need one that is missing, or can't tell which is meant, say so and ask " +
    "for it. Never use an earlier copy in its place, even one with the same name, unless the " +
    "request asks for the earlier file."
  );
}
