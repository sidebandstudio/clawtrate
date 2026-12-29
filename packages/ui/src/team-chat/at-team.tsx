// The message box in a bot team's open chat (#4322): whom "@" can name there, and what the box says
// before a message goes. Nobody named, its lead answers; one bot named, only that bot does.
import type { Bot, MenuRow } from "@clawtrate/core";
import { Avatar } from "../Avatar.tsx";
import type { SendMode } from "../live.ts";
import "./open-chat.css";

/** The bots of the open chat, its lead first, and whether anything was said there yet. */
export type OpenChatBox = { botIds: readonly string[]; empty: boolean };

const ON_TEAM = "Any bot on the team";
/**
 * Who may see what is said in a Team chat that began with `botIds`: once those aren't the bots on
 * the team (`members`), the chat's own, a former helper among them and not the one in its place (#6676).
 */
export const whoMaySee = (botIds: readonly string[], members: readonly string[]): string =>
  botIds.length === members.length && botIds.every((botId) => members.includes(botId))
    ? ON_TEAM
    : "Any bot in this chat";

export const TEAM_BOX_WORDS = {
  leads: "Leads, and answers when nobody is named",
  stillLeads: "Still leads here, and answers when nobody is named",
  only: (bot: string) => `Only ${bot} answers`,
  goesTo: (bot: string, who = ON_TEAM) => `Only ${bot} answers. ${who} may see messages here.`,
  first: (lead: string) =>
    `${lead} answers, or the bot you name with @. Any bot on the team may see messages here.`,
  answers: (bot: string) => `${bot} answers.`,
  message: (bot: string) => `Message ${bot}`,
  sendTo: (bot: string) => `Send to ${bot}`,
  outside: "Not in this team",
  outsideLine: (bot: string) => `${bot} isn't in this team.`,
  stopAll: "Stop all",
} as const;

/**
 * "@" there: the chat's own bots, whatever the bot at hand may message; then, once typed, tasks. One
 * no longer on the team (`members`) still leads or answers in this chat, and is marked.
 */
export function teamAtRows(
  rows: readonly MenuRow[],
  botIds: readonly string[],
  members: readonly string[],
  bots: readonly Bot[],
  query: string,
): MenuRow[] {
  const team = botIds.flatMap((botId, at): MenuRow[] => {
    const bot = bots.find((each) => each.id === botId);
    if (!bot) return [];
    const { name } = bot;
    const { leads, stillLeads, only, outside } = TEAM_BOX_WORDS;
    const description = members.includes(botId)
      ? at === 0
        ? leads
        : only(name)
      : `${outside}. ${at === 0 ? stillLeads : only(name)}`;
    return [{ kind: "bot", name, description, insert: `@${name}`, botId }];
  });
  return [...team, ...(query === "" ? [] : rows.filter((row) => row.kind !== "bot"))];
}

/** Send's name in a team's chat, both ways it shares: who the message goes to, and when. */
export function teamSendName(bot: string, mode: SendMode, answers: boolean): string {
  switch (mode) {
    case "send":
      return TEAM_BOX_WORDS.sendTo(bot);
    case "steer":
      return `Tell ${bot} now`;
    case "queue":
      return `Send to ${bot} when it's done`;
    case "hold":
      return answers ? `Send answer to ${bot}` : `Wait, then send to ${bot}`;
  }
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
