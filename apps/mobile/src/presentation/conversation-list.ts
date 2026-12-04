import { taskWithoutQuietLines, updateNoticeScope, type ClawtrateState } from "@clawtrate/core";
import type { SeenMap } from "../../../../packages/ui/src/unread.ts";
import { taskRows, tasksForBotList, unreadSeenOnPhone, type BotRow } from "../lists.ts";

/** The bot is its own main conversation. Only its other listed tasks are nested beneath it. */
export function conversationRows(
  state: ClawtrateState,
  bots: readonly BotRow[],
  seen: SeenMap,
  now: number,
  selectedKey: string | null,
) {
  const current = state.connection.status === "connected" && state.discovery.status === "ready";
  const unreadSeen = unreadSeenOnPhone(state, seen);
  const scope = updateNoticeScope(state);
  return bots.flatMap((row) => {
    const [main, ...tasks] = tasksForBotList(row.bot, state.tasksByBot[row.bot.id] ?? [], true);
    const mainRow = {
      key: main!.key,
      bot: row.bot,
      nested: false,
      title: row.name,
      preview: row.preview,
      time: row.time,
      unread: row.unread,
      state: row.state,
      spoken: row.spoken,
      selected: main!.key === selectedKey,
    };
    return [
      mainRow,
      ...taskRows(tasks, seen, now, current, unreadSeen).map((entry) => ({
        ...entry,
        key: entry.task.key,
        bot: row.bot,
        nested: true,
        preview: taskWithoutQuietLines(
          entry.task,
          state.transcripts[entry.task.key],
          scope,
          state.quietTails?.[entry.task.key],
        ).preview,
        selected: entry.task.key === selectedKey,
      })),
    ];
  });
}
