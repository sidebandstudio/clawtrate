import { z } from "zod";
import type { StateView } from "../types.ts";
import {
  askedIn,
  askId,
  defineTool,
  madeAlready,
  madeBefore,
  MAX_TASKS_PER_TURN,
  NO_TURN,
  refuse,
  runningTurn,
  startsLeft,
  type ToolContext,
} from "./tool.ts";
import { WRITE_TOOL, writeAsk } from "./written.ts";

/** What `task.write` is asked with, from the call's running turn `turnId`. */
const writeOf = (context: ToolContext, turnId: string, taskId: string, text: string) => ({
  botId: context.botId,
  taskId,
  text,
  from: { taskId: context.taskId, turnId },
});

/**
 * The messages the turn `earlier` sent to the task `taskId` in exactly these words, oldest first.
 * One taken back before its run began went with that run, and one whose run stopped on a usage
 * limit itself is run again by nothing: neither is given, so a retry sends it again.
 */
const sentAs =
  (taskId: string, text: string) =>
  (state: StateView, earlier: string): { id: string }[] =>
    askedIn(state, WRITE_TOOL, earlier, writeAsk(taskId)).made.flatMap(([id]) => {
      const message = state.message(id!);
      const run = state.turnOfMessage(id!);
      const limited = run?.status === "failed" && run.failureKind === "usage-limit";
      return message?.text === text.trim() && !limited ? [{ id: id! }] : [];
    });

const sentTo = (taskId: string) => `Sent to task ${taskId}.`;

export const messageTask = defineTool({
  name: WRITE_TOOL,
  description:
    "Sends a message from you to a task you started with start_task. It runs there as a turn of " +
    "its own, after any turn already running or queued in it, and what it does stays in that " +
    "task: read it with read_task. It counts toward the same limit as start_task: one turn may " +
    `start tasks and send to them ${MAX_TASKS_PER_TURN} times in all. It never comes from the ` +
    "person.",
  input: {
    task_id: z.string().min(1).max(256).describe("The id of the task to send to."),
    message: z.string().min(1).max(20_000).describe("The message."),
  },
  doneBefore: ({ task_id, message }, context) =>
    madeAlready(context, sentAs(task_id, message)) !== undefined,
  refusal({ task_id, message }, context) {
    const turnId = context.record
      .snapshot(context.taskId, 1)
      .turns.find((turn) => turn.status === "running")?.id;
    if (turnId === undefined) return NO_TURN;
    // One that finds the message an earlier attempt sent sends none, so nothing refuses it.
    if (madeAlready(context, sentAs(task_id, message)) !== undefined) return undefined;
    return (
      startsLeft(context, turnId) ??
      context.refusal("task.write", writeOf(context, turnId, task_id, message))
    );
  },
  run({ task_id, message }, context) {
    const turnId = runningTurn(context);
    // A turn that retries one stopped on a usage limit sends nothing an earlier attempt sent.
    if (madeBefore(context, sentAs(task_id, message)) !== undefined)
      return { text: sentTo(task_id), existed: true };
    const full = startsLeft(context, turnId);
    if (full !== undefined) return refuse(full);
    // Its receipt names the turn that sent it, which the record finds the message's chain by.
    const same = writeAsk(task_id);
    const { asks } = context.record.view((state) => askedIn(state, WRITE_TOOL, turnId, same));
    const id = askId(WRITE_TOOL, turnId, same, asks + 1);
    const result = context.commit("task.write", writeOf(context, turnId, task_id, message), id);
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    context.startedThisTurn(turnId).count += 1;
    const title = context.record.view((state) => state.task(task_id))?.title ?? "";
    return { text: sentTo(task_id), title };
  },
});
