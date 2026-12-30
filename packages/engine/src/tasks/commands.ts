import { graphemes } from "@clawtrate/agents";
import { unsaidApps } from "../bots/unsaid-apps.ts";
import { BotError } from "../bots/files.ts";
import { chatPerson, writesIn } from "../devices/writes.ts";
import { checkFast, checkSetting } from "../bots/bot.ts";
import { googleChoiceRefused } from "../connections/google-models.ts";
import { closedUnanswered, goneHandoffs, setAside, stopTurn } from "../turns/commands.ts";
import { cancelled } from "../turns/retry.ts";
import { senderOf } from "../turns/sender.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { MAX_TASKS_AT_ONCE } from "./at-rest.ts";
import { MAIN_TASK_STAYS } from "./main.ts";
import { marksOf } from "./marks.ts";
import { unseenMessages } from "./new-messages.ts";
import type {
  Command,
  Decider,
  Decision,
  Message,
  NewEffect,
  NewEvent,
  StateView,
  Task,
} from "../types.ts";

/** A title made from a message is cut to this many characters. */
export const TITLE_MAX_CHARS = 60;
/** The title of a task whose first message has no words. */
export const UNTITLED = "New task";

export { graphemes };

const isSpace = (grapheme: string | undefined): boolean =>
  grapheme !== undefined && /^\s+$/u.test(grapheme);

/**
 * Cuts `text` to `max` characters, the mark included, between whole characters. At the last word
 * boundary when that keeps at least half of `max`; in the word otherwise.
 */
export function cutAtWord(text: string, max: number): string {
  // One more than fits says that it is cut: a long text isn't read to its end for that.
  const chars = graphemes(text, max + 1);
  if (chars.length <= max) return text;
  let end = max - 1;
  if (!isSpace(chars[end])) {
    let space = end - 1;
    while (space > 0 && !isSpace(chars[space])) space--;
    if (space >= max / 2) end = space;
  }
  return `${chars.slice(0, end).join("").trimEnd()}…`;
}

/** A task's name from its first message: its first line with words, trimmed and cut. */
export function titleFrom(text: string): string {
  const line = text
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /[\p{L}\p{N}]/u.test(each));
  return line === undefined ? UNTITLED : cutAtWord(line, TITLE_MAX_CHARS);
}

/**
 * The person's messages a task is named from: the first this many. While the task keeps its
 * first-message name, its bot's agent is asked again at each of them.
 */
export const NAME_FROM_MESSAGES = 3;

/**
 * In a task holding a conversation brought over, only what came after its last `fresh-start` line
 * counts; every other line is passed over, as the engine's and never the person's or the bot's.
 */
export function ownMessages(all: readonly Message[]): readonly Message[] {
  return all.slice(all.findLastIndex((message) => message.line?.kind === "fresh-start") + 1);
}

/** Named from the message being sent, when it has no name yet. */
export function titleEvents(
  task: Pick<Task, "id" | "titleSource"> | undefined,
  text: string,
): NewEvent[] {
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

function notifySender(
  state: StateView,
  taskId: string,
  targetState: "open" | "archived" | "gone",
): NewEvent[] {
  const handoff = state.handoffOf(taskId);
  return handoff?.tool === "message_bot" || handoff?.tool === "person"
    ? [{ kind: "handoff.target", taskId: handoff.sourceTaskId, payload: { taskId, targetState } }]
    : [];
}

/**
 * Stops what the task has running or queued, each as `turn.stop` does, but an answer about to run:
 * that is set aside, its question kept answered, never taken back (`setAside`).
 */
function stopTurns(state: StateView, taskId: string): { events: NewEvent[]; effects: NewEffect[] } {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const turn of state.activeTurns(taskId)) {
    const answer =
      turn.status === "queued" &&
      turn.retryOf === undefined &&
      state.message(turn.messageId)?.answers !== undefined;
    const stopped = answer ? { events: [setAside(turn)], effects: [] } : stopTurn(turn);
    events.push(...stopped.events);
    effects.push(...stopped.effects);
  }
  return { events, effects };
}

/**
 * Why a chat isn't settled while `count` of the person's own messages wait in it. In words of its
 * own, not as a running turn: an app that doesn't ask about them first shows them as they are.
 */
export const messagesWait = (count: number): string =>
  count === 1
    ? "You have a message waiting in this chat. Edit or cancel it first."
    : "You have messages waiting in this chat. Edit or cancel them first.";

/** Only the chat writer's own messages go back in their box. */
export function waitingToSettle(state: StateView, taskId: string): string[] {
  const ids = state.queuedForSettle(taskId);
  if (!ids.length || !state.team()) return ids;
  const person = chatPerson(state, taskId);
  const writers = state.writersOf(ids);
  return ids.filter((id) => {
    const writer = writers.get(id);
    return person === null ? writer?.owners : writer?.person === person;
  });
}

const archivedNow = (state: StateView, taskId: string): NewEvent[] => [
  { kind: "task.archived", taskId, payload: {} },
  ...notifySender(state, taskId, "archived"),
];

const restoredNow = (state: StateView, taskId: string): NewEvent[] => [
  { kind: "task.restored", taskId, payload: {} },
  ...notifySender(state, taskId, "open"),
];

/** The tasks a command names, each once; undefined for anything but a list of at most the most. */
function tasksOf({ taskIds }: Command["payload"]): string[] | undefined {
  if (!Array.isArray(taskIds) || taskIds.length > MAX_TASKS_AT_ONCE) return undefined;
  return taskIds.every((id) => typeof id === "string") ? [...new Set(taskIds)] : undefined;
}

/** What a person does to a task. Each is in the scope table. */
export const TASK_DECIDERS: Record<string, Decider> = {
  "task.rename"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const title = typeof command.payload.title === "string" ? command.payload.title.trim() : "";
    if (title === "") return { refused: "A name needs text." };
    // Compare the name shown on the row, including the placeholder for an unnamed chat.
    const seen = command.payload.seen;
    if (seen !== undefined && seen !== (task.title || "New task") && title !== task.title)
      return { refused: "The chat name changed elsewhere. Check the new name before renaming it." };
    const payload = { title, source: "person" };
    return { events: [{ kind: "task.titled", taskId: task.id, payload }], effects: [] };
  },

  /** The bot's agent's name for it. The engine sends this; it is not in the scope table. */
  "task.named"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const title = typeof command.payload.title === "string" ? command.payload.title.trim() : "";
    if (title === "") return { refused: "A name needs text." };
    // A name the person typed since the agent was asked wins.
    if (flag(command, "overPerson") !== true && task.titleSource === "person") return NOTHING;
    const payload = { title, source: "agent" };
    return { events: [{ kind: "task.titled", taskId: task.id, payload }], effects: [] };
  },

  /**
   * What the task's turns run on, from its next turn; a turn running keeps its own. Each field
   * given is set, null putting the bot's back. Nothing is checked against the agent's list of
   * models: the list can be old or empty, and the agent's program is the judge.
   */
  "task.model.set"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    const { payload } = command;
    const change: Record<string, string | boolean | null> = {};
    try {
      if ("model" in payload) change.model = checkSetting(payload.model, "model");
      if ("effort" in payload) change.effort = checkSetting(payload.effort, "effort");
      if ("fast" in payload) change.fast = payload.fast === null ? null : checkFast(payload.fast);
    } catch (error) {
      if (error instanceof BotError)
        return { refused: "A model or an effort is one short line; fast is true or false." };
      throw error;
    }
    if (Object.keys(change).length === 0) return { refused: "Name a model, an effort or fast." };
    if (Object.entries(change).every(([key, value]) => task[key as keyof Task] === value)) {
      return NOTHING;
    }
    const bot = "model" in change ? state.bot(task.botId) : undefined;
    if (bot !== undefined) {
      const chosen = { ...bot, model: (change.model as string | null) ?? bot.model };
      const held = googleChoiceRefused(state, command, bot, chosen, {
        ...bot,
        model: task.model ?? bot.model,
      });
      if (held !== undefined) return { refused: held };
    }
    return { events: [{ kind: "task.model.set", taskId: task.id, payload: change }], effects: [] };
  },

  "task.suggestions.dismiss"(state, command) {
    const task = taskOf(state, command);
    const answer = state.firstSuggestions();
    if (!answer) return NOTHING;
    if (!task || task.id !== answer.taskId || command.payload.messageId !== answer.messageId)
      return { refused: "These suggestions belong to a different answer." };
    return {
      events: [{ kind: "task.suggestions.dismissed", taskId: task.id, payload: {} }],
      effects: [],
    };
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
    // The engine's own mark is for the person whose chat it is.
    const team = state.team();
    const person =
      command.from === undefined ? chatPerson(state, task.id) : marksOf(team, senderOf(command));
    if (person === undefined) return NOTHING;
    const marks = person === null ? null : state.unreadOf(person);
    const was = marks === null ? task.unread : marks.has(task.id);
    // A person can mark an unread task again. Only a repeated report keeps the old mark.
    const byPerson = unread && !command.id.startsWith(REPORT_ID_PREFIX);
    if (unread === was && !byPerson) return NOTHING;
    // A second device may have marked it unread while an automatic read was in flight.
    if (!unread && command.payload.ifMarkedAt !== undefined) {
      const at = marks === null ? (task.markedUnreadAt ?? null) : marks.get(task.id);
      if (at !== command.payload.ifMarkedAt) return NOTHING;
      const { readThrough } = command.payload;
      if (readThrough !== undefined) {
        if (
          typeof readThrough !== "number" ||
          !Number.isSafeInteger(readThrough) ||
          readThrough < 0
        )
          return NOTHING;
        if (readThrough < task.lastSequence && state.newsAfter(task.id, readThrough))
          return NOTHING;
      }
    }
    if (unread && task.archivedAt !== null) return { refused: "That task is archived." };
    const speaker = person === null ? { owner: true } : { person };
    const payload = { unread, ...(byPerson ? { byPerson } : {}), ...(team && { speaker }) };
    return { events: [{ kind: "task.marked", taskId: task.id, payload }], effects: [] };
  },

  "task.archive"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.isMain) return { refused: MAIN_TASK_STAYS };
    if (task.archivedAt !== null) return NOTHING;
    const choice = state.serviceChoices?.().get(task.id);
    if (choice === "post")
      return { refused: "Open this chat and choose Post or Don’t post for the waiting answer." };
    if (choice === "start")
      return {
        refused: "Open this chat and choose Answer or Don’t answer for the waiting message.",
      };
    const open = state.openRequests(task.id);
    if (flag(command, "stop") !== true) {
      if (state.activeTurns(task.id).length > 0)
        return { refused: "That task has a turn running.", refusedKind: "active-run" };
      if (open.length > 0)
        return { refused: "That task has a question open.", refusedKind: "active-run" };
    } else if (command.from === undefined || writesIn(state, command.from, task.id)) {
      // A message may have arrived since the last take-back. Stop nothing until it is safe.
      const waiting = waitingToSettle(state, task.id).length;
      if (waiting > 0) return { refused: messagesWait(waiting) };
    }
    // Its turns stop and what it asked is closed, so nothing waits on the person in a hidden task.
    const stopped = stopTurns(state, task.id);
    // A retry still waiting for its time has no turn to stop: it is cancelled too, so a restore
    // never runs it. One already queued was cancelled with its turn just now.
    const retries = state
      .pendingRetries({ taskId: task.id })
      .filter((retry) => retry.state === "scheduled")
      .map((retry) => cancelled(retry, "stop"));
    const closed = open.map(
      (request): NewEvent =>
        closedUnanswered(request) ?? {
          kind: "request.closed",
          taskId: task.id,
          payload: { turnId: request.turnId, requestId: request.id },
        },
    );
    return {
      events: [...stopped.events, ...retries, ...closed, ...archivedNow(state, task.id)],
      effects: stopped.effects,
    };
  },

  "task.restore"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt === null) return NOTHING;
    return { events: restoredNow(state, task.id), effects: [] };
  },

  /**
   * Archives those of the tasks that are at rest now (`at-rest.ts`), whatever an app counted
   * before, and leaves the others, stopping nothing. The receipt's `made` are the ids archived, for
   * an Undo of exactly those with the time it was taken.
   */
  "tasks.archive"(state, command) {
    const named = tasksOf(command.payload);
    if (named === undefined) return { refused: "Name the tasks." };
    const choices = state.serviceChoices?.();
    const made = state.atRest(named, command.at).filter((id) => !choices?.has(id));
    return { events: made.flatMap((id) => archivedNow(state, id)), effects: [], made };
  },

  /**
   * Restores those of the tasks archived at `archivedAt`, when `tasks.archive` took them: not one
   * restored since, nor one archived again. `made` are their ids.
   */
  "tasks.restore"(state, command) {
    const named = tasksOf(command.payload);
    const { archivedAt } = command.payload;
    if (named === undefined || !Number.isSafeInteger(archivedAt))
      return { refused: "Name the tasks and when they were archived." };
    const made = named.filter((id) => state.task(id)?.archivedAt === archivedAt);
    return { events: made.flatMap((id) => restoredNow(state, id)), effects: [], made };
  },

  "task.delete"(state, command) {
    const task = taskOf(state, command);
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.isMain) return { refused: MAIN_TASK_STAYS };
    const unseen = unseenMessages(state, command, { taskId: task.id });
    if (unseen !== undefined) return unseen;
    const refused = unsaidApps(state, command, "chat", state.unsavedApps(task.id));
    if (refused !== undefined) return { refused };
    const { events, effects } = stopTurns(state, task.id);
    // Its bot, for what the engine keeps of the task outside the record: its notes.
    const deleted: NewEvent = {
      kind: "task.deleted",
      taskId: task.id,
      payload: { botId: task.botId },
    };
    const gone = goneHandoffs(state, [state.handoffOf(task.id)]);
    const moved = state.hasWidgetInTask(task.id)
      ? [
          {
            kind: "widget.moved",
            payload: { from: task.id, taskId: state.mainTask(task.botId)!.id },
          },
        ]
      : [];
    return {
      events: [...events, ...gone, ...moved, deleted, ...notifySender(state, task.id, "gone")],
      effects,
    };
  },
};
