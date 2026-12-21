// The tasks another bot asked this one from, all the way down (#3871): a task started from a
// message another bot sent, or any task started under it, carries that bot's tasks as ones it was
// asked from. Only the message that bot sent travels: none of them is read here, and no brief
// that gathers their work is started.
import type { StateView } from "../types.ts";

/**
 * The tasks of other bots above `taskId` in its chain of starts, by id, from that task's own
 * record alone: none for a task the person started, or one `botId` started from its own tasks.
 * `unknown`: the record can't tell all that is above, so any other bot's task may be one.
 */
export function askedFrom(
  state: StateView,
  botId: string,
  taskId: string,
): { asked: Set<string>; unknown: boolean } {
  const { links, unknown } = state.chain(taskId);
  const asked = new Set(links.filter((link) => link.botId !== botId).map((link) => link.taskId));
  return { asked, unknown };
}
