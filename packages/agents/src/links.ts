import type { TurnLink } from "./adapter.ts";
import { guardMarks, mark } from "./marks.ts";

const LINKED = mark("linked-tasks");

/** A JSON string that no line or paragraph separator in it can break. */
const quoted = (text: string): string =>
  JSON.stringify(text).replace(/[\u2028\u2029]/g, (char) =>
    char === "\u2028" ? "\\u2028" : "\\u2029",
  );

/**
 * The person's words with the tasks they linked named ahead of them (or `after` them), in one
 * marked line: each task's name and id as JSON strings, so no name can end the line or the
 * sentence. The words alone when there are none.
 */
export function withLinks(text: string, links: readonly TurnLink[] = [], after = false): string {
  if (links.length === 0) return text;
  const named = links
    .map((link) => `${quoted(guardMarks(link.name))} with task_id ${quoted(link.taskId)}`)
    .join("; ");
  const line = `${LINKED.open}The person linked tasks you may read with read_task: ${named}${LINKED.close}`;
  return text === "" ? line : after ? `${text}\n\n${line}` : `${line}\n\n${text}`;
}
