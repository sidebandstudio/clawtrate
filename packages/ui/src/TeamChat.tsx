// The heading of a bot team's chat (#4322) and the sheet its press opens. The team's name, its
// bots' faces with the lead first, and who leads, from what the engine says of the chat
// (`Task.teamChat`): the bots it began with, never the team's of now.
import { teamChatRows, type Bot, type BotTeam, type TeamChat } from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { useClawtrateSelector } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { ChevronIcon, CloseIcon } from "./icons.tsx";
import { OTHER_WORDS } from "./OtherComputer.tsx";
import { OpenSettings } from "./settings-close.ts";
import { whoMaySee } from "./team-chat/at-team.tsx";
import { TitleHome } from "./TitleHome.tsx";
import "./team-chat.css";

/** The faces a heading has room for, more where it doesn't say who leads. The sheet has every bot. */
const FACES = { lead: 3, open: 5 } as const;

export const TEAM_CHAT_WORDS = {
  who: "Who can see this?",
  leads: (lead: string) => `${lead} leads`,
  /**
   * Who reads what a person writes. In a chat through the lead, what the other bots see is true for
   * every bot in it, one asked by another helper too. `who` may see an open one (`whoMaySee`).
   */
  sees: (lead: string, goal: boolean, route: TeamChat["route"], who = "Any bot on the team") =>
    [
      `Your messages go to ${lead}, or to the bot you name with @.`,
      route === "lead"
        ? `From this chat, each other bot sees only what it's asked${goal ? ", the goal" : ""} and its own part.`
        : `${who} may see messages here, including details from your accounts. Helpers may get only part of the chat.`,
      "Joining shares no logins, accounts or other chats. Bots here also get the notes shared with this team.",
    ]
      .filter(Boolean)
      .join(" "),
  stop: (team: string) => `Stop everyone in ${team}`,
  stopping: "Stopping everyone…",
  stoppingSaid: (team: string) => `Stopping everyone in ${team}`,
  notStopped: (team: string) => `Couldn't stop everyone in ${team}.`,
} as const;

export function TeamHeading({
  team,
  name = team.name,
  chat,
  lead,
  machine,
  savedAt,
}: {
  team: BotTeam;
  name?: string;
  chat: TeamChat;
  /** The chat's own bot. */
  lead: Bot;
  /** The computer it is on, where the app shows more than one. */
  machine: string | undefined;
  savedAt: number | null;
}) {
  const [open, setOpen] = useState(false);
  const bots = useClawtrateSelector((state) => state.bots);
  const rows = teamChatRows(team, chat, bots);
  const leads = TEAM_CHAT_WORDS.leads(lead.name);
  const words = [name, leads, machine].filter((each) => each !== undefined);
  return (
    <>
      <button
        type="button"
        className="title-pill"
        data-team=""
        data-testid="team-heading"
        aria-haspopup="dialog"
        aria-label={`${words.join(", ")}. ${TEAM_CHAT_WORDS.who}`}
        aria-description={
          savedAt === null ? undefined : `${OTHER_WORDS.syncing} ${OTHER_WORDS.lastSynced(savedAt)}`
        }
        title={words.join(" · ")}
        onClick={() => setOpen(true)}
      >
        <span className="title-pill-faces" aria-hidden="true">
          {rows
            .flatMap((row) => row.bot ?? [])
            .slice(0, FACES[chat.route])
            .map((bot) => (
              <Avatar key={bot.id} bot={bot} />
            ))}
        </span>
        {machine === undefined ? (
          <bdi className="title-pill-name">{name}</bdi>
        ) : (
          <TitleHome name={name} home={machine} />
        )}
        {/* In an open chat every answer has its bot's name over it. */}
        {chat.route === "lead" && <span className="title-pill-task">{leads}</span>}
        {savedAt !== null && (
          <span className="title-pill-sync" title={OTHER_WORDS.lastSynced(savedAt)}>
            {OTHER_WORDS.syncing}
          </span>
        )}
        <ChevronIcon />
      </button>
      {open && (
        <WhoCanSee team={team} chat={chat} rows={rows} lead={lead} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function WhoCanSee({
  team,
  chat,
  rows,
  lead,
  onClose,
}: {
  team: BotTeam;
  chat: TeamChat;
  rows: ReturnType<typeof teamChatRows>;
  lead: Bot;
  onClose: () => void;
}) {
  const id = useId();
  const canManage = useClawtrateSelector((state) => state.connection.canManage);
  const members = team.members.map((member) => member.botId);
  const openSettings = useContext(OpenSettings);
  return (
    <Dialog
      kind="copy"
      labelledBy={id}
      describedBy={`${id}-sees`}
      onClose={onClose}
      testId="who-can-see"
    >
      <div className="b-sheet team-who">
        <header className="b-head">
          <h2 id={id} tabIndex={-1}>
            {TEAM_CHAT_WORDS.who}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">
          <p className="b-hint" id={`${id}-sees`}>
            {TEAM_CHAT_WORDS.sees(
              lead.name,
              team.goal !== null,
              chat.route,
              whoMaySee(chat.botIds, members),
            )}
          </p>
          <p className="b-group" aria-hidden="true" style={{ overflowWrap: "anywhere" }}>
            Bots in <bdi>{team.name}</bdi>
          </p>
          <ul className="team-who-bots" aria-label={`Bots in ${team.name}`}>
            {rows.map((row) => (
              <li key={row.botId}>
                {row.bot ? <Avatar bot={row.bot} /> : <span className="team-who-gone" />}
                <span className="team-who-words">
                  <bdi>{row.name}</bdi>
                  {row.role !== "" && <span>{row.role}</span>}
                </span>
                {(row.lead || row.bot === null) && (
                  <span className="team-who-state">{row.lead ? "Lead" : "Removed"}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
        <footer className="b-foot">
          <div className="b-create-pair">
            {canManage && openSettings && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  onClose();
                  openSettings("teams", false, team.id);
                }}
              >
                Bot teams
              </button>
            )}
            <button type="button" className="button" data-variant="primary" onClick={onClose}>
              Done
            </button>
          </div>
        </footer>
      </div>
    </Dialog>
  );
}
