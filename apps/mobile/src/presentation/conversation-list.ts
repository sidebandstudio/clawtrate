import {
  actionWords,
  taskWithoutQuietLines,
  updateNoticeScope,
  visibleTasks,
  type Bot,
  type ClawtrateState,
} from "@clawtrate/core";
import type { RunState } from "../../../../packages/ui/src/run-state.ts";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { taskRows, tasksForBotList, unreadSeenOnPhone } from "../lists.ts";
import { tasksCurrent, tasksToCome } from "./access.ts";

export type ConversationRow = {
  key: string;
  bot: Bot;
  nested: boolean;
  pinned: boolean;
  title: string;
  preview: string | null;
  time: string;
  unread: boolean;
  state: RunState | null;
  spoken: string;
  selected: boolean;
  /** A bot's row with tasks under it: whether they are shown. Null for a task, or a bot with none. */
  fold: "open" | "folded" | null;
};

/** The tasks a bot shows under it before "Show all", as the desktop's list shows in one pane. */
export const TASKS_SHOWN = 3;

/** Under a bot with more than `TASKS_SHOWN` tasks: "Show all N", or "Show fewer" once shown. */
export type MoreRow = {
  key: string;
  bot: Bot;
  count: number;
  all: boolean;
  /** There are more than `count`, still to come. */
  loading: boolean;
};

export type ListRow = ConversationRow | MoreRow;

/**
 * The bot is its own main conversation. Only its other listed tasks are nested beneath it: the
 * first `TASKS_SHOWN`, always with the open one, unless the bot is in `showAll`. A bot in `folded`
 * keeps only the open one.
 */
export function conversationRows(
  state: ClawtrateState,
  bots: readonly Bot[],
  seen: SeenMap,
  now: number,
  selectedKey: string | null,
  showAll: ReadonlySet<string> = new Set(),
  folded: ReadonlySet<string> = new Set(),
): ListRow[] {
  const current = tasksCurrent(state);
  const unreadSeen = unreadSeenOnPhone(state, seen);
  const scope = updateNoticeScope(state);
  return bots.flatMap((bot) => {
    const [main, ...tasks] = taskRows(
      tasksForBotList(bot, state.tasksByBot[bot.id] ?? [], true),
      seen,
      now,
      current,
      unreadSeen,
      state.connection.engine,
    ).map(({ task, ...row }, index): ConversationRow => ({
      ...row,
      key: task.key,
      bot,
      nested: index !== 0,
      pinned: task.pinned === true,
      preview:
        row.state === "waiting"
          ? actionWords.PHRASES.waitingForYou
          : taskWithoutQuietLines(
              task,
              state.transcripts[task.key],
              scope,
              state.quietTails?.[task.key],
            ).preview,
      selected: task.key === selectedKey,
      fold: null,
    }));
    if (tasks.length === 0) return [main!];
    if (folded.has(bot.id))
      return [{ ...main!, fold: "folded" }, ...tasks.filter((row) => row.selected)];
    const all = showAll.has(bot.id);
    return [
      { ...main!, fold: "open" },
      ...visibleTasks(tasks, selectedKey, all, TASKS_SHOWN),
      ...(tasks.length > TASKS_SHOWN
        ? [
            {
              ...{ key: `more:${bot.id}`, bot, count: tasks.length, all },
              loading: tasksToCome(state),
            },
          ]
        : []),
    ];
  });
}

/** Keep both the row and, when nothing changed, the list identity across gateway events. */
export function createConversationRows() {
  let rows: ListRow[] = [];
  let byKey = new Map<string, ListRow>();
  return (...args: Parameters<typeof conversationRows>): ListRow[] => {
    const next = conversationRows(...args).map((row) => {
      // A key is a task's or `more:` and a bot's, so the row before is the same kind as this one.
      const before = byKey.get(row.key) as typeof row | undefined;
      return before &&
        (Object.keys(row) as Array<keyof typeof row>).every((key) => before[key] === row[key])
        ? before
        : row;
    });
    if (next.length === rows.length && next.every((row, index) => row === rows[index])) return rows;
    rows = next;
    byKey = new Map(next.map((row) => [row.key, row]));
    return rows;
  };
}
