// What only the engine's tools commit. None of these kinds is in the scope table, so no client
// can send one; the tool endpoint commits them for the bot its token stands for.
import { titleFrom } from "../tasks/commands.ts";
import { sendToTask } from "../turns/commands.ts";
import type { Decider, NewEvent, Projector } from "../types.ts";

const words = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

export const TOOL_DECIDERS: Record<string, Decider> = {
  /**
   * A new task of a ready bot with its first message, which starts a turn, all in one commit. The
   * task keeps which bot and task started it. Its name is the one given, else made from the
   * message.
   */
  "task.start"(state, command, newId) {
    const { botId, text, title, startedBy } = command.payload;
    if (typeof botId !== "string" || state.bot(botId)?.status !== "ready") {
      return { refused: "That bot is not ready." };
    }
    const body = words(text);
    if (body === undefined) return { refused: "A message needs text." };
    const by = (startedBy ?? {}) as { botId?: unknown; taskId?: unknown };
    if (typeof by.botId !== "string" || typeof by.taskId !== "string") {
      return { refused: "A started task names who started it." };
    }
    const taskId = newId();
    const named = words(title);
    const sent = sendToTask(state, taskId, body, newId);
    const events: NewEvent[] = [
      { kind: "task.created", taskId, payload: { botId, title: "" } },
      { kind: "task.origin", taskId, payload: { botId: by.botId, taskId: by.taskId } },
      ...sent.events,
      {
        kind: "task.titled",
        taskId,
        payload:
          named === undefined
            ? { title: titleFrom(body), source: "first-message" }
            : { title: named, source: "agent" },
      },
    ];
    return { events, effects: sent.effects };
  },
};

export const TOOL_PROJECTORS: Record<string, Projector> = {
  "task.origin"(db, event) {
    const changed = db
      .prepare(
        `UPDATE tasks SET started_by_bot = ?, started_by_task = ?, updated_at = ?,
           last_sequence = ? WHERE id = ?`,
      )
      .run(
        String(event.payload.botId),
        String(event.payload.taskId),
        event.occurredAt,
        event.sequence,
        event.taskId,
      );
    if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
  },
};
