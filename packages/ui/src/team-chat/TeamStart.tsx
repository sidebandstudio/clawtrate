// A bot team's chat where nothing is said yet, and the way on from a chat the team no longer talks
// in (#4322): one through the lead goes on as it began, once the team uses a Team chat.
import { type Bot, type BotTeam, teamChatRows, type TeamChat } from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { shallowEqual, useClawtrateSelector } from "../bridge.tsx";
import { OpenTaskContext } from "../cards/context.tsx";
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

export function TeamStart({ team, chat }: { team: BotTeam; chat: TeamChat }) {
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
      team: botTeams?.find((each) => each.id === chat.teamId),
    }),
    shallowEqual,
  );
  const { team, connection } = state;
  const shown =
    team?.route === "open" && chat.route !== "open" && !chat.atWork && team.leadBotId !== null;
  // Settings opened meanwhile cancels the open: its answer would close Settings and lose its words.
  const covered = useContext(ChatCovered);
  const { opening, open } = useOpenTeamChat(state, shown && !covered ? team : null, openTask);
  const [error, setError] = useState<string | null>(null);
  if (!shown || openTask === null) return null;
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
  return (
    <section className="team-list team-switched" aria-labelledby={id} data-testid="team-switched">
      <h2 id={id}>{SWITCHED_WORDS.title}</h2>
      <p>{SWITCHED_WORDS.body(lead.name, chatKey === null)}</p>
      {error !== null && <p role="alert">{error}</p>}
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="sm"
        disabled={opening || !mayOpen}
        onClick={() => void switchChat()}
      >
        {SWITCHED_WORDS.open}
      </button>
    </section>
  );
}
