// A bot team a bot proposed (`engineLine` `bot-team-proposed`, #4322), drawn as a card: who would be
// on it, who leads and what each does. Nothing is saved until the person opens Review, which is
// the bot teams' sheet filled in, and saves what they left in it. That save names this card,
// and the engine keeps its receipt on the card's line in the same write: what the card says after is
// that receipt. Only a chat's newest proposal can be saved, and not from another person's chat.
import type {
  BotTeam,
  BotTeamSettings,
  ClawtrateState,
  EngineLine,
  TranscriptItem,
} from "@clawtrate/core";
import { useContext, useId, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { ChatsIcon, CheckIcon } from "../icons.tsx";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { sheetKey } from "../kept-sheets.ts";
import { BotTeamSheet, teamToOpen } from "../settings/BotTeams.tsx";
import { OpenSettings } from "../settings-close.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import "./team-proposal.css";

type Proposed = Extract<EngineLine, { kind: "bot-team-proposed" }>;

export const TEAM_PROPOSAL_WORDS = {
  title: (line: Proposed) =>
    line.teamId === null ? `New bot team: ${line.team.name}` : `Bot team change: ${line.team.name}`,
  saved: ({ did, name }: NonNullable<Proposed["receipt"]>) =>
    `${did === "created" ? "Created" : "Updated"} the bot team ${name}.`,
  earlier: (bot: string, line: Proposed) =>
    line.teamId === null
      ? `${bot} proposed the bot team ${line.team.name}.`
      : `${bot} proposed a change to the bot team ${line.team.name}.`,
  by: (bot: string) => `Suggested by ${bot}`,
  leaves: "Leaves the bot team",
  notYours: "Only an Owner or a Manager can save a bot team.",
  update: "Update the engine to review this from chat.",
  reading: "Loading your bot teams…",
  gone: "This bot team was removed.",
  changed: (bot: string) => `This bot team changed since. Ask ${bot} for a new proposal.`,
  lost: (name: string, bot: string) => `${name} was removed since. Ask ${bot} for a new proposal.`,
} as const;
const W = TEAM_PROPOSAL_WORDS;

/** Whether a later proposal in the chat took this one's place: the engine saves only the newest. */
const isEarlier = (line: Proposed, items: readonly TranscriptItem[]): boolean => {
  const newest = items.findLast(
    (item) => item.engineLine?.kind === "bot-team-proposed",
  )?.engineLine;
  return newest?.kind === "bot-team-proposed" && newest.proposalId !== line.proposalId;
};

/** Why the proposal can't be reviewed now, as the engine would refuse its save; null when it can. */
function whyNot(
  line: Proposed,
  team: BotTeam | undefined,
  { botTeams, bots, connection }: ClawtrateState,
  bot: string,
): string | null {
  if (connection.botTeamProposals !== true) return W.update;
  if (botTeams === undefined) return W.reading;
  if (line.teamId !== null && team === undefined) return W.gone;
  if (team !== undefined && team.revision !== line.revision) return W.changed(bot);
  const lost = line.team.members.find(
    ({ botId }) =>
      !bots.some((each) => each.id === botId) &&
      !team?.members.some((member) => member.botId === botId),
  );
  if (lost !== undefined) return W.lost(lost.name, bot);
  if (connection.canManage) return null;
  return connection.onlyReads ? unmarkedChangeWords(connection) : W.notYours;
}

export function TeamProposal({
  line,
  bot,
  messageId,
}: {
  line: Proposed;
  bot: string;
  messageId: string | undefined;
}) {
  const env = useContext(CardEnvContext);
  if (!env) return null;
  const name = env.bots.find((each) => each.id === line.botId)?.name ?? bot;
  return <ProposalHere env={env} line={line} name={name} messageId={messageId} />;
}

function ProposalHere({
  env,
  line,
  name,
  messageId,
}: {
  env: CardEnv;
  line: Proposed;
  name: string;
  messageId: string | undefined;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  /** The team as it was when Review was pressed: the sheet stays about it, whatever happens to it. */
  const [reviewing, setReviewing] = useState<{ team: BotTeam | null; keptAs: string } | null>(null);
  const teams = state.botTeams ?? [];
  const team = teams.find((each) => each.id === line.teamId);

  const save = async (settings: BotTeamSettings) => {
    const stamp = await screenStamp(bridge, shownStamp(state.connection));
    const proposal = { messageId: messageId!, proposalId: line.proposalId };
    if (line.teamId === null)
      await env.invoke({ type: "createBotTeam", team: settings, proposal, stamp });
    else
      await env.invoke({
        type: "updateBotTeam",
        ...{ teamId: line.teamId, revision: line.revision!, team: settings, proposal, stamp },
      });
    setReviewing(null);
  };
  // The sheet has one place beside the card, whatever the card says meanwhile: what the person is
  // changing stays until they close it.
  return (
    <>
      <ProposalCard
        env={env}
        line={line}
        name={name}
        team={team}
        why={messageId === undefined ? W.update : whyNot(line, team, state, name)}
        onReview={() => {
          const engineId = state.connection.gatewayId ?? "";
          const keptAs = sheetKey(engineId, null, "review-team", line.proposalId);
          setReviewing({ team: teamToOpen(keptAs, team ?? null), keptAs });
        }}
      />
      {reviewing && (
        <BotTeamSheet
          {...reviewing}
          suggested={{
            team: line.team,
            by: W.by(name),
            bot: state.bots.find((each) => each.id === line.botId),
            gone: line.teamId !== null && state.botTeams && !team ? W.gone : null,
          }}
          step="roles"
          teams={teams}
          bots={state.bots}
          onClose={() => setReviewing(null)}
          onSave={save}
        />
      )}
    </>
  );
}

function ProposalCard({
  env,
  line,
  name,
  team,
  why,
  onReview,
}: {
  env: CardEnv;
  line: Proposed;
  name: string;
  team: BotTeam | undefined;
  why: string | null;
  onReview: () => void;
}) {
  const id = useId();
  const state = useClawtrateState();
  const openSettings = useContext(OpenSettings);
  const { receipt, team: proposed } = line;

  if (receipt !== null) {
    const kept = state.botTeams?.some((each) => each.id === receipt.teamId);
    return (
      <section className="card request team-card" data-state="saved" data-testid="team-proposal">
        <div className="team-card-saved">
          <CheckIcon />
          <p>{W.saved(receipt)}</p>
          {kept && openSettings && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-testid="open-team"
              aria-label={`Open the bot team ${receipt.name}`}
              onClick={() => openSettings("teams", false, receipt.teamId)}
            >
              Open
            </button>
          )}
        </div>
      </section>
    );
  }
  if (isEarlier(line, env.transcript.items))
    return (
      <p className="team-card-earlier" data-testid="team-proposal-earlier">
        {W.earlier(name, line)}
      </p>
    );

  const lead = proposed.members.filter((member) => member.botId === proposed.leadBotId);
  const others = proposed.members.filter((member) => member.botId !== proposed.leadBotId);
  // Whom a change would take off the team, while the team is the one the bot read.
  const leaving =
    team?.revision === line.revision
      ? team!.members.filter(
          ({ botId }) => !proposed.members.some((member) => member.botId === botId),
        )
      : [];
  const faceOf = (botId: string) => state.bots.find((each) => each.id === botId);
  const row = (botId: string, called: string, words: string, tag = false) => {
    const face = faceOf(botId);
    return (
      <li key={botId}>
        {face ? <Avatar bot={face} /> : <span className="sp-team-gone" />}
        <span>
          <b>{face?.name ?? called}</b>
          {tag && " "}
          {tag && <small className="sp-team-tag">Lead</small>}
          {words && <span className="team-card-role">{words}</span>}
        </span>
      </li>
    );
  };
  return (
    <section
      className="card request team-card"
      data-testid="team-proposal"
      aria-labelledby={`${id}-title`}
    >
      <div className="team-card-head">
        <ChatsIcon />
        <h3 className="request-title" id={`${id}-title`}>
          {W.title(line)}
        </h3>
      </div>
      {proposed.goal && <p className="team-card-goal">{proposed.goal}</p>}
      <ul className="team-card-bots">
        {lead.map((each) => row(each.botId, each.name, each.role, true))}
        {others.map((each) => row(each.botId, each.name, each.role))}
        {leaving.map((each) => row(each.botId, each.removed ?? each.botId, W.leaves))}
      </ul>
      {why === null ? (
        !env.othersChat && (
          <div className="request-actions">
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-testid="review-team"
              disabled={!env.connected}
              onClick={onReview}
            >
              Review
            </button>
          </div>
        )
      ) : (
        <p className="request-foot" data-testid="team-proposal-why">
          {why}
        </p>
      )}
    </section>
  );
}
