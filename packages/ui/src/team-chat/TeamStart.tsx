// A bot team's chat where nothing is said yet, and the way on from a chat the team no longer talks
// in (#4322): one through the lead goes on as it began, once the team uses a Team chat.
import { type Bot, type BotTeam, teamChatRows, type TeamChat } from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { OpenTaskContext } from "../cards/context.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import "./open-chat.css";

export const SWITCHED_WORDS = {
  title: "The team now uses a Team chat.",
  /** `empty`: there is none yet, so the one opened from here has nothing in it. */
  body: (lead: string, empty: boolean) =>
    [
      `This chat goes on as before: the others get only what ${lead} sends them.`,
      "In the Team chat everyone reads along.",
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
  const bridge = useBridge();
  const openTask = useContext(OpenTaskContext);
  const team = useClawtrateSelector((state) =>
    state.botTeams?.find((each) => each.id === chat.teamId),
  );
  const mayOpen = useClawtrateSelector(
    ({ connection }) =>
      connection.status === "connected" && connection.canOperate && !connection.onlyReads,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (team?.route !== "open" || chat.route === "open" || chat.atWork || openTask === null)
    return null;
  const { chatKey, leadBotId } = team;
  if (leadBotId === null) return null;
  const open = async () => {
    if (chatKey !== null) return openTask(leadBotId, chatKey);
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await bridge.invoke({
        ...{ type: "openBotTeamChat", teamId: team.id },
        stamp: await screenStamp(bridge, shownStamp(bridge.getState().connection)),
      });
      openTask(made.botId, made.key);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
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
        disabled={busy || (chatKey === null && !mayOpen)}
        onClick={() => void open()}
      >
        {SWITCHED_WORDS.open}
      </button>
    </section>
  );
}
