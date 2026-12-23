import { z } from "zod";
import type { Task } from "../types.ts";
import { startedWithTool } from "./record.ts";
import { READ_TASK_MESSAGES } from "./read-task.ts";
import { wordsMayUseProfile } from "../turns/speaker.ts";
import { defineTool, refuse } from "./tool.ts";

/** `list_tasks` lists at most this many tasks at a call, as many as `read_task` reads messages. */
export const LIST_TASKS = READ_TASK_MESSAGES;

const NOT_A_MARK =
  "That mark isn't one list_tasks gave. Call it again without before to start from the newest.";

/**
 * What a turn that isn't given every task is told beside its list: once a message came from Slack or
 * Discord, one with words that aren't known to be the owner's gets only the tasks it is in, started
 * or was linked. It narrows the list alone: `read_task` goes by its own rule.
 */
const NOT_ALL = "Only this task, those it started and those linked in it are listed here.";

/** A task's state as the bot reads it: the engine's own, with waiting named for the person. */
const stateOf = (task: Task): string =>
  task.status === "waiting" ? "waiting_for_person" : task.status;

export const listTasks = defineTool({
  name: "list_tasks",
  description:
    "Lists your own tasks that aren't archived, newest first by their last message: for each its " +
    "id, title, state, whether you started it with start_task, and when its last message was " +
    "sent in milliseconds since 1970. state is one of running, queued, waiting_for_person, done, " +
    `failed, stopped or idle. Gives at most ${LIST_TASKS}; left_out says how many more there ` +
    "are, and earlier is a mark: call again with it as before for the next " +
    `${LIST_TASKS}. read_task reads one; message_task sends to one you started.`,
  input: {
    before: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("The earlier mark a call returned, to list the tasks after those it gave."),
  },
  run({ before }, context) {
    const { botId, taskId, turnId } = context;
    const mark = before === undefined ? undefined : /^(\d+)\.(\d+)$/.exec(before);
    if (mark === null) return refuse(NOT_A_MARK);
    const after = mark && { at: Number(mark[1]), row: Number(mark[2]) };
    const listed = context.record.view((state) => {
      // Every task's title goes by the rule of the owner's accounts and profile.
      const every = !state.heardService() || wordsMayUseProfile(state, turnId);
      const { tasks, more } = state.ownTasks(botId, after, LIST_TASKS, every ? undefined : taskId);
      const shown = tasks.flatMap((each) => {
        const task = state.task(each.id);
        if (task === undefined) return [];
        return [
          {
            id: task.id,
            title: task.title,
            state: stateOf(task),
            ...(task.status === "waiting" && { waiting_for: task.waitingFor }),
            started: startedWithTool(state, task),
            last_message_at: each.lastMessageAt,
            ...(task.isMain && { main: true }),
            ...(task.id === taskId && { here: true }),
          },
        ];
      });
      const last = tasks.at(-1);
      return {
        tasks: shown,
        left_out: more,
        ...(!every && { note: NOT_ALL }),
        earlier: more > 0 && last !== undefined ? `${last.at}.${last.row}` : null,
      };
    });
    context.turnReads?.given(context, { names: listed.tasks.map(({ id }) => id) });
    return JSON.stringify(listed);
  },
});
