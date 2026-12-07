import type { HomeSummary, OpenClawHome } from "../types.ts";

/** How much a read of a home found, for each bot, and how many items stayed behind for each reason. */
export function summarizeHermesHome(home: OpenClawHome): HomeSummary {
  const skipped: Record<string, number> = {};
  for (const each of home.skipped) skipped[each.why] = (skipped[each.why] ?? 0) + 1;
  return {
    bots: home.bots.map((bot) => ({
      id: bot.id,
      files: bot.files.length,
      skills: bot.skills.length,
      schedules: home.schedules.filter((schedule) => schedule.agentId === bot.id).length,
      chats: bot.chats.length,
    })),
    skipped,
  };
}
