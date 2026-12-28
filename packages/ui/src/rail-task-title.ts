// What the rail calls a task, wherever the rail names one.

import type { Bot, BotTeam, Task, TeamChat } from "@clawtrate/core";
import { joinNames } from "./format.ts";

/** The bot's own conversation reads "Main", whatever the engine or gateway titled it. */
export const railTaskTitle = (task: Pick<Task, "isMain" | "title">): string =>
  task.isMain ? "Main" : task.title;

const ROUTES = { lead: "Through the lead", open: "Team chat" } as const;

/** The bots of `botIds` as a person lists them; those the app has no name for are counted. */
export function teamBotNames(
  botIds: readonly string[],
  bots: readonly Bot[],
  team?: BotTeam,
): string {
  const names = botIds.flatMap(
    (id) =>
      bots.find((bot) => bot.id === id)?.name ??
      team?.members.find((member) => member.botId === id)?.removed ??
      [],
  );
  const others = botIds.length - names.length;
  if (others > 0) names.push(others === 1 ? "another bot" : `${others} other bots`);
  return joinNames(names);
}

/**
 * The titles of one bot's `tasks`. A team's chat is called by the bots it began with, as the team
 * may have others by now, unless a person gave it a name of its own.
 */
export function railTaskTitles(
  tasks: readonly Task[],
  bots: readonly Bot[],
  teams: readonly BotTeam[] | undefined,
) {
  type Named = { task: Task; chat: TeamChat; team: BotTeam | undefined };
  const chats = tasks.flatMap((task): Named[] =>
    task.teamChat && !task.isMain
      ? [
          {
            ...{ task, chat: task.teamChat },
            team: teams?.find((each) => each.id === task.teamChat!.teamId),
          },
        ]
      : [],
  );
  const named = chats.map(({ task, chat, team }) => {
    const beside = chats.filter((each) => each.task !== task && each.chat.teamId === chat.teamId);
    const given =
      task.title !== team?.name && !beside.some((each) => each.task.title === task.title);
    // After the lead, the bots another chat of the team hasn't: a full row cuts a name's end.
    const [lead, ...rest] = chat.botIds;
    const everywhere = (id: string) => beside.every((each) => each.chat.botIds.includes(id));
    const botIds = [
      ...(lead === undefined ? [] : [lead]),
      ...rest.toSorted((a, b) => Number(everywhere(a)) - Number(everywhere(b))),
    ];
    return { task, chat, team, name: given ? task.title : teamBotNames(botIds, bots, team) };
  });
  const titles = new Map(
    named.map(({ task, chat, team, name }) => {
      const alike = named.filter((each) => each.task !== task && each.name === name);
      const here = alike.filter((each) => each.chat.teamId === chat.teamId);
      const parts = [
        alike.length > here.length && team && team.name !== name && team.name,
        here.some((each) => each.chat.route !== chat.route) && ROUTES[chat.route],
        name,
      ];
      return [task, parts.filter(Boolean).join(" · ")];
    }),
  );
  return (task: Task): string => titles.get(task) ?? railTaskTitle(task);
}
