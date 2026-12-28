// The message box in a bot team's open chat (#4322): whom "@" can name there, and what the box says
// before a message goes. Nobody named, its lead answers; one bot named, only that bot does.
import type { Bot, MenuRow } from "@clawtrate/core";
import { Avatar } from "../Avatar.tsx";
import "./open-chat.css";

/** The bots of the open chat, its lead first, and whether anything was said there yet. */
export type OpenChatBox = { botIds: readonly string[]; empty: boolean };

export const TEAM_BOX_WORDS = {
  leads: "Leads, and answers when nobody is named",
  only: (bot: string) => `Only ${bot} answers`,
  goesTo: (bot: string) => `Only ${bot} answers. Any bot on the team may see messages here.`,
  first: (lead: string) =>
    `${lead} answers, or the bot you name with @. Any bot on the team may see messages here.`,
  answers: (bot: string) => `${bot} answers.`,
  message: (bot: string) => `Message ${bot}`,
  sendTo: (bot: string) => `Send to ${bot}`,
  stopAll: "Stop all",
} as const;

/** "@" there: the chat's own bots, whatever the bot at hand may message; then, once typed, tasks. */
export function teamAtRows(
  rows: readonly MenuRow[],
  botIds: readonly string[],
  bots: readonly Bot[],
  query: string,
): MenuRow[] {
  const team = botIds.flatMap((botId, at): MenuRow[] => {
    const bot = bots.find((each) => each.id === botId);
    if (!bot) return [];
    const { name } = bot;
    const description = at === 0 ? TEAM_BOX_WORDS.leads : TEAM_BOX_WORDS.only(name);
    return [{ kind: "bot", name, description, insert: `@${name}`, botId }];
  });
  return [...team, ...(query === "" ? [] : rows.filter((row) => row.kind !== "bot"))];
}

/** Who answers, beside Send. Send says it in words. */
export function AnswersNext({ bot, named }: { bot: Bot; named: boolean }) {
  return (
    <span
      className="composer-answers"
      data-named={named ? "" : undefined}
      data-testid="composer-answers"
      aria-hidden="true"
    >
      <Avatar key={bot.id} bot={bot} />
    </span>
  );
}
