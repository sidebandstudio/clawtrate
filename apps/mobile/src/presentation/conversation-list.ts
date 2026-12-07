import {
  actionWords,
  taskWithoutQuietLines,
  updateNoticeScope,
  type Bot,
  type ClawtrateState,
} from "@clawtrate/core";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { taskRows, tasksForBotList, unreadSeenOnPhone } from "../lists.ts";
import type { RunState } from "./summary.ts";

export type ConversationRow = {
  key: string;
  bot: Bot;
  nested: boolean;
  title: string;
  preview: string | null;
  time: string;
  unread: boolean;
  state: RunState | null;
  spoken: string;
  selected: boolean;
};

/** The bot is its own main conversation. Only its other listed tasks are nested beneath it. */
export function conversationRows(
  state: ClawtrateState,
  bots: readonly Bot[],
  seen: SeenMap,
  now: number,
  selectedKey: string | null,
): ConversationRow[] {
  const current = state.connection.status === "connected" && state.discovery.status === "ready";
  const unreadSeen = unreadSeenOnPhone(state, seen);
  const scope = updateNoticeScope(state);
  return bots.flatMap((bot) =>
    taskRows(
      tasksForBotList(bot, state.tasksByBot[bot.id] ?? [], true),
      seen,
      now,
      current,
      unreadSeen,
    ).map(({ task, ...row }, index) => ({
      ...row,
      key: task.key,
      bot,
      nested: index !== 0,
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
    })),
  );
}

/** Keep both the row and, when nothing changed, the list identity across gateway events. */
export function createConversationRows() {
  let rows: ConversationRow[] = [];
  let byKey = new Map<string, ConversationRow>();
  return (...args: Parameters<typeof conversationRows>): ConversationRow[] => {
    const next = conversationRows(...args).map((row) => {
      const before = byKey.get(row.key);
      return before &&
        (Object.keys(row) as Array<keyof ConversationRow>).every((key) => before[key] === row[key])
        ? before
        : row;
    });
    if (next.length === rows.length && next.every((row, index) => row === rows[index])) return rows;
    rows = next;
    byKey = new Map(next.map((row) => [row.key, row]));
    return rows;
  };
}
