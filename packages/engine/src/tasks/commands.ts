import type { Command, Decider, Decision, NewEffect, NewEvent, StateView, Task } from "../types.ts";

/** A title made from a message is cut to this many characters. */
export const TITLE_MAX_CHARS = 60;
/** The title of a task whose first message has no words. */
export const UNTITLED = "New task";

/** Cuts `text` to `max` characters at a word boundary, marking the cut. */
export function cutAtWord(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const head = chars.slice(0, max - 1).join("");
  const lastSpace = head.search(/\s\S*$/);
  return `${(lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()}…`;
}

/** A task's name from its first message: its first line with words, trimmed and cut. */
export function titleFrom(text: string): string {
  const line = text
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /[\p{L}\p{N}]/u.test(each));
  return line === undefined ? UNTITLED : cutAtWord(line, TITLE_MAX_CHARS);
}

/** Named from the message being sent, when it has no name yet. */
export function titleEvents(task: Task | undefined, text: string): NewEvent[] {
  if (task === undefined || task.titleSource !== null) return [];
  const payload = { title: titleFrom(text), source: "first-message" };
  return [{ kind: "task.titled", taskId: task.id, payload }];
}

const NOTHING: Decision = { events: [], effects: [] };

const taskOf = (state: StateView, command: Command): Task | undefined => {
  const taskId = command.payload.taskId;
  return typeof taskId === "string" ? state.task(taskId) : undefined;
};

const flag = (command: Command, key: string): boolean | undefined => {
  const value = command.payload[key];
  return typeof value === "boolean" ? value : undefined;
};

/** Stops what the task has running or queued. */
function stopTurns(state: StateView, taskId: string): { events: NewEvent[]; effects: NewEffect[] } {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const turn of state.activeTurns(taskId)) {
    const turnId = turn.id;
    // A turn not started ends here, its message kept; its start then finds it ended.
    if (turn.status === "queued") {
      events.push({ kind: "turn.ended", taskId, payload: { turnId, status: "stopped" } });
      continue;
    }
    if (!turn.stopRequested) events.push({ kind: "turn.stopping", taskId, payload: { turnId } });
    effects.push({ kind: "turn.interrupt", payload: { taskId, turnId } });
  }
  return { events, effects };
}

/** What a person does to a task. Each is in the scope table. */
export const TASK_DECIDERS: Record<string, Decider> = {
  "task.rename"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const title = typeof command.payload.title === "string" ? command.payload.title.trim() : "";
    if (title === "") return { refused: "A name needs text." };
    const payload = { title, source: "person" };
    return { events: [{ kind: "task.titled", taskId: task.id, payload }], effects: [] };
  },

  "task.pin"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const pinned = flag(command, "pinned");
    if (pinned === undefined) return { refused: "Say whether it is pinned." };
    if (pinned === task.pinned) return NOTHING;
    return { events: [{ kind: "task.pinned", taskId: task.id, payload: { pinned } }], effects: [] };
  },

  "task.mark"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const unread = flag(command, "unread");
    if (unread === undefined) return { refused: "Say whether it is unread." };
    if (unread === task.unread) return NOTHING;
    return { events: [{ kind: "task.marked", taskId: task.id, payload: { unread } }], effects: [] };
  },

  "task.archive"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt !== null) return NOTHING;
    if (state.activeTurns(task.id).length > 0 && flag(command, "stop") !== true) {
      return { refused: "That task has a turn running." };
    }
    const stopped = stopTurns(state, task.id);
    const archived: NewEvent = { kind: "task.archived", taskId: task.id, payload: {} };
    return { events: [...stopped.events, archived], effects: stopped.effects };
  },

  "task.restore"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt === null) return NOTHING;
    return { events: [{ kind: "task.restored", taskId: task.id, payload: {} }], effects: [] };
  },

  "task.delete"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const { events, effects } = stopTurns(state, task.id);
    const deleted: NewEvent = { kind: "task.deleted", taskId: task.id, payload: {} };
    return { events: [...events, deleted], effects };
  },
};
