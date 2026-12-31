// A bot team's chat where nothing is said yet, and the way on from a chat the team no longer talks
// in (#4322): it goes on with the bots, the lead and the way they talk that it began with.
import {
  botTeamRows,
  teamChatRows,
  type Bot,
  type BotTeam,
  type BotTeamRow,
  type TeamChat,
} from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { shallowEqual, useClawtrateSelector } from "../bridge.tsx";
import { OpenTaskContext } from "../cards/context.tsx";
import { joinNames } from "../format.ts";
import { ChatCovered } from "../settings-close.ts";
import { startsChats } from "../whose.ts";
import { useOpenTeamChat } from "./useOpenTeamChat.ts";
import "./open-chat.css";

export const SWITCHED_WORDS = {
  title: "The team now uses a Team chat.",
  /** `empty`: there is none yet, so the one opened from here has nothing in it. */
  body: (lead: string, empty: boolean) =>
    [
      `In this chat, your messages still go to ${lead} by default.`,
      "Start a message with @ to send just that message to another bot.",
      "Any bot on the team may see messages in the Team chat.",
      empty && "It starts empty.",
    ]
      .filter(Boolean)
      .join(" "),
  open: "Open Team chat",
} as const;

export const EARLIER_WORDS = {
  title: "The team changed.",
  bots: (here: string, now: string) => `This chat still has ${here}. The team now has ${now}.`,
  lead: (here: string, now: string) => `${now} leads the team now, and ${here} still leads here.`,
  shares: {
    title: "The team now works through the lead.",
    body: "Any bot in this chat may still see messages here. In the current chat, each other bot sees only what it's asked.",
  },
  empty: "The current chat starts empty.",
  open: "Open current chat",
  /** By the message box: who gets what is written in the earlier chat. */
  receives: (lead: string, others: string, route: TeamChat["route"]) => {
    if (route === "open")
      return `Messages here go to ${lead}, or the bot you name with @.${others && ` ${others} may still see them.`}`;
    return `Messages here go to ${lead}${others && `, who may still ask ${others}`}.`;
  },
} as const;

/** The bots of `rows` that are still there: a deleted one gets nothing in any chat. */
const present = (rows: readonly BotTeamRow[]) => rows.flatMap((row) => row.bot ?? []);

/** Who is in `chat` and in its team now, each lead first, and what changed since it began, if anything. */
function changedSince(team: BotTeam, chat: TeamChat, bots: readonly Bot[]) {
  const here = present(teamChatRows(team, chat, bots));
  const now = present(botTeamRows(team, bots));
  const changed = {
    bots: here.length !== now.length || !now.every((bot) => here.includes(bot)),
    lead: team.leadBotId !== chat.botIds[0],
    route: team.route !== chat.route,
  };
  const names = (each: readonly Bot[]) => joinNames(each.map((bot) => bot.name));
  return changed.bots || changed.lead || changed.route
    ? { ...changed, here: names(here), others: names(here.slice(1)), now: names(now) }
    : null;
}

/** Who gets what is written in `chat`, once the team has changed since it began; else null. */
export function teamReceives(team: BotTeam, chat: TeamChat, bots: readonly Bot[]): string | null {
  const changed = changedSince(team, chat, bots);
  const lead = bots.find((bot) => bot.id === chat.botIds[0]);
  const earlier =
    changed && lead ? EARLIER_WORDS.receives(lead.name, changed.others, chat.route) : null;
  const paused = teamChatRows(team, chat, bots)
    .filter((row) => row.paused && !row.lead)
    .map((row) => row.name);
  if (!paused.length) return earlier;
  const waiting = `${joinNames(paused)} ${paused.length === 1 ? "is" : "are"} paused. New work for ${paused.length === 1 ? "this bot" : "these bots"} waits until resumed.`;
  if (earlier) return `${earlier} ${waiting}`;
  return chat.route === "open" ? `${waiting} Any bot on the team may see messages here.` : waiting;
}

export function TeamStart({ team, chat, lead }: { team: BotTeam; chat: TeamChat; lead: Bot }) {
  const bots = useClawtrateSelector((state) => state.bots);
  return (
    <div className="empty team-start">
      <div>
        <span className="team-start-faces" aria-hidden="true">
          {teamChatRows(team, chat, bots).map(
            (row) => row.bot && <Avatar key={row.botId} bot={row.bot} />,
          )}
        </span>
        <h2 className="empty-title">{team.name}</h2>
        {team.goal !== null && <p>{team.goal}</p>}
        <TeamSwitched chat={chat} lead={lead} />
      </div>
    </div>
  );
}

export function TeamSwitched({ chat, lead }: { chat: TeamChat; lead: Bot }) {
  const id = useId();
  const openTask = useContext(OpenTaskContext);
  const state = useClawtrateSelector(
    ({ bots, botHomeId, connection, botTeams }) => ({
      bots,
      botHomeId,
      connection,
      team: botTeams?.find((each) => each.id === chat.teamId) ?? null,
    }),
    shallowEqual,
  );
  const { team, connection } = state;
  const changed = team ? changedSince(team, chat, state.bots) : null;
  const shown = changed !== null && !chat.atWork && team?.leadBotId !== null;
  // Settings opened meanwhile cancels the open: its answer would close Settings and lose its words.
  const covered = useContext(ChatCovered);
  const { opening, open } = useOpenTeamChat(
    state,
    shown && !covered ? team : null,
    openTask && ((botId, key) => openTask(botId, key)),
  );
  const [error, setError] = useState<string | null>(null);
  if (!shown || !team || openTask === null) return null;
  const { chatKey } = team;
  const currentLead = state.bots.find((bot) => bot.id === team.leadBotId);
  const mayOpen =
    connection.status === "connected" &&
    connection.canOperate &&
    currentLead &&
    (chatKey !== null || startsChats(connection, currentLead));
  const switchChat = async () => {
    if (!mayOpen || opening) return;
    setError(null);
    try {
      await open(chatKey === null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const members = changed.bots || changed.lead;
  const opensTeamChat = changed.route && team.route === "open";
  const title = members
    ? EARLIER_WORDS.title
    : opensTeamChat
      ? SWITCHED_WORDS.title
      : EARLIER_WORDS.shares.title;
  const body = [
    changed.bots
      ? EARLIER_WORDS.bots(changed.here, changed.now)
      : changed.lead && currentLead && EARLIER_WORDS.lead(lead.name, currentLead.name),
    changed.route &&
      (opensTeamChat
        ? SWITCHED_WORDS.body(lead.name, chatKey === null)
        : EARLIER_WORDS.shares.body),
    chatKey === null && !opensTeamChat && EARLIER_WORDS.empty,
  ];
  return (
    <section className="team-list team-switched" aria-labelledby={id} data-testid="team-switched">
      <h2 id={id}>{title}</h2>
      <p>{body.filter(Boolean).join(" ")}</p>
      {error !== null && <p role="alert">{error}</p>}
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="sm"
        disabled={opening || !mayOpen}
        onClick={() => void switchChat()}
      >
        {opensTeamChat ? SWITCHED_WORDS.open : EARLIER_WORDS.open}
      </button>
    </section>
  );
}
