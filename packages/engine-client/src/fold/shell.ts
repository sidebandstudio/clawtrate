// The engine's shell (its bots and its task list) as the state's bots, tasks and discovery. A bot
// or task that did not change keeps its object, and so does a list none of whose rows changed.
import type {
  Bot,
  ClawtrateState,
  DiscoveryState,
  ReadStamp,
  Task,
  TaskStatus,
} from "@clawtrate/core";
import type { Shell, ShellBot, ShellTask } from "@clawtrate/engine/wire";

const TASK_STATUS: Record<string, TaskStatus> = {
  idle: "idle",
  queued: "queued",
  running: "running",
  waiting: "waiting",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

export function botOf(bot: ShellBot): Bot {
  return {
    id: bot.id,
    name: bot.name,
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: bot.model,
    isDefault: false,
  };
}

/** What the list calls a task with no title yet, as it does a task made empty on a gateway. */
export const UNTITLED = "New task";

export const titleOf = (title: string): string => (title === "" ? UNTITLED : title);

export function taskOf(task: ShellTask): Task {
  const waitingFor = task.waitingFor === "approval" || task.waitingFor === "question";
  return {
    key: task.id,
    botId: task.botId,
    sessionId: task.id,
    title: titleOf(task.title),
    preview: task.preview === "" ? null : task.preview,
    // The list goes by a task's last message, as the engine orders it.
    updatedAt: task.lastMessageAt ?? task.updatedAt,
    status: TASK_STATUS[task.status] ?? "idle",
    unread: task.unread,
    ...(task.pinned ? { pinned: true } : {}),
    ...(task.isMain ? { isMain: true } : {}),
    ...(waitingFor ? { waitingFor: task.waitingFor as "approval" | "question" } : {}),
    ...(task.filesRev === undefined ? {} : { filesRev: task.filesRev }),
  };
}

/** Whether two flat objects hold the same values. */
function same(a: object, b: object): boolean {
  const left = Object.entries(a);
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => Object.is((b as Record<string, unknown>)[key], value))
  );
}

/** `next`, with each row equal to one of `held` replaced by it; `held` itself when all are. */
function keep<T extends object>(held: readonly T[] | undefined, next: T[], id: (row: T) => string) {
  const byId = new Map((held ?? []).map((row) => [id(row), row]));
  const rows = next.map((row) => {
    const old = byId.get(id(row));
    return old !== undefined && same(old, row) ? old : row;
  });
  const unchanged =
    held !== undefined && held.length === rows.length && rows.every((row, i) => row === held[i]);
  return unchanged ? (held as T[]) : rows;
}

/** A bot is shown once its folder is made, and until it is removed. */
export const shownBots = (shell: Shell): ShellBot[] =>
  shell.bots.filter((bot) => bot.status === "ready" || bot.status === "failed");

export function foldShell(state: ClawtrateState, shell: Shell, read: ReadStamp): ClawtrateState {
  const bots = keep(state.bots, shownBots(shell).map(botOf), (bot) => bot.id);
  const grouped: Record<string, Task[]> = {};
  for (const bot of bots) grouped[bot.id] = [];
  for (const task of shell.tasks) grouped[task.botId]?.push(taskOf(task));
  const tasksByBot: Record<string, Task[]> = {};
  for (const [botId, tasks] of Object.entries(grouped)) {
    tasksByBot[botId] = keep(state.tasksByBot[botId], tasks, (task) => task.key);
  }
  const sameTasks =
    Object.keys(tasksByBot).length === Object.keys(state.tasksByBot).length &&
    Object.entries(tasksByBot).every(([botId, tasks]) => state.tasksByBot[botId] === tasks);
  const discovery: DiscoveryState = {
    status: "ready",
    error: null,
    detail: null,
    partial: false,
    tasksRead: read,
    botsRead: read,
  };
  const held = state.discovery;
  const sameDiscovery =
    same(
      { ...held, tasksRead: null, botsRead: null },
      { ...discovery, tasksRead: null, botsRead: null },
    ) &&
    held.tasksRead !== null &&
    same(held.tasksRead, read) &&
    held.botsRead != null &&
    same(held.botsRead, read);
  if (bots === state.bots && sameTasks && sameDiscovery) return state;
  return {
    ...state,
    bots,
    tasksByBot: sameTasks ? state.tasksByBot : tasksByBot,
    discovery: sameDiscovery ? held : discovery,
  };
}
