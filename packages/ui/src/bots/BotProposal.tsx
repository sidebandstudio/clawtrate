// A new bot a bot suggested (`engineLine` `bot-proposed`), drawn as a card in the bot team
// proposal's look: its name and its job. Nothing is made until the person opens New bot from it,
// filled in, and presses Create. That Create names this card, and the engine keeps its receipt on
// the card's line in the same write: what the card says after is that receipt. Only a chat's newest
// suggestion can be used, and not from another person's chat.
import { botMainConversationKey, type EngineLine, type TranscriptItem } from "@clawtrate/core";
import { createContext, useContext, useId } from "react";
import { useClawtrateState } from "../bridge.tsx";
import { CardEnvContext, type CardEnv } from "../cards/context.tsx";
import { suggestedBotWords } from "../engine-lines.ts";
import { BotIcon, CheckIcon } from "../icons.tsx";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { makesBots } from "../whose.ts";
import type { SuggestedBot } from "./first-request.ts";
import { OPEN } from "./line-words.ts";
import "./team-proposal.css";

type Proposed = Extract<EngineLine, { kind: "bot-proposed" }>;

export const BOT_PROPOSAL_WORDS = {
  title: (name: string) => `New bot: ${name}`,
  setUp: "Set it up",
  ready: (name: string) => `${name} is ready`,
  earlier: (bot: string, name: string) => `${bot} suggested a bot called ${name}.`,
  notYours: "Only an Owner or a Manager can make a bot.",
} as const;
const W = BOT_PROPOSAL_WORDS;

/** Opens New bot filled in with a suggestion. The shell supplies it. */
export const SetUpSuggested = createContext<((suggested: SuggestedBot) => void) | null>(null);

/** Whether a later suggestion in the chat took this one's place: the engine takes only the newest. */
const isEarlier = (line: Proposed, items: readonly TranscriptItem[]): boolean => {
  const newest = items.findLast((item) => item.engineLine?.kind === "bot-proposed")?.engineLine;
  return newest?.kind === "bot-proposed" && newest.proposalId !== line.proposalId;
};

export function BotProposal({
  line,
  bot,
  messageId,
}: {
  line: Proposed;
  bot: string;
  messageId: string | undefined;
}) {
  const env = useContext(CardEnvContext);
  return env && <ProposalCard env={env} line={line} bot={bot} messageId={messageId} />;
}

function ProposalCard({
  env,
  line,
  bot,
  messageId,
}: {
  env: CardEnv;
  line: Proposed;
  bot: string;
  messageId: string | undefined;
}) {
  const id = useId();
  const state = useClawtrateState();
  const setUp = useContext(SetUpSuggested);
  const { connection } = state;
  const { receipt } = line;

  if (receipt !== null) {
    const made = state.bots.find((each) => each.id === receipt.botId);
    return (
      <section className="card request team-card" data-state="saved" data-testid="bot-proposal">
        <div className="team-card-saved">
          <CheckIcon />
          {/* Removed since, or still being made: only that it was made is known. */}
          <p>{made ? W.ready(made.name) : suggestedBotWords(line)}</p>
          {made && env.openTask && (
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={`Open ${made.name}`}
              onClick={() =>
                env.openTask!(made.id, botMainConversationKey(made.id, state.tasksByBot[made.id]))
              }
            >
              {OPEN}
            </button>
          )}
        </div>
      </section>
    );
  }
  if (isEarlier(line, env.transcript.items))
    return (
      <p className="team-card-earlier" data-testid="bot-proposal-earlier">
        {W.earlier(bot, line.name)}
      </p>
    );
  const may = connection.canManage && makesBots(state);
  return (
    <section
      className="card request team-card"
      data-testid="bot-proposal"
      aria-labelledby={`${id}-title`}
    >
      <div className="team-card-head">
        <BotIcon />
        <h3 className="request-title" id={`${id}-title`}>
          {W.title(line.name)}
        </h3>
      </div>
      <p className="team-card-goal bot-card-job">{line.job}</p>
      {!may ? (
        <p className="request-foot">
          {connection.onlyReads ? unmarkedChangeWords(connection) : W.notYours}
        </p>
      ) : (
        !env.othersChat &&
        setUp &&
        messageId !== undefined && (
          <div className="request-actions">
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={!env.connected}
              onClick={() =>
                setUp({
                  ...{ name: line.name, job: line.job },
                  proposal: { messageId, proposalId: line.proposalId },
                  on: connection.gatewayId,
                })
              }
            >
              {W.setUp}
            </button>
          </div>
        )
      )}
    </section>
  );
}
