// A bot's main conversation when the bot has no job (#1444): one quiet line above the composer,
// with one button that opens the job's field in its Settings, where the person can set it (#1647):
// with admin rights, connected, on a host that isn't read-only. Nothing is asked and sending isn't
// held. It goes once a job is saved, or when it is closed, for as long as the app runs.
// Once a first job is saved in Settings, the same place offers to ask the bot to set itself up
// (#1743), whatever the conversation already holds, until the person asks or says not now. It is
// the offer's one place: Settings saves the job and shows no offer of its own.

import type { Bot, ConnectionState, GatewayStamp } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { recall, remember } from "./memory.ts";
import { requestBotSettings } from "./settings-request.ts";
import {
  askWords,
  canAsk,
  canChangeJob,
  jobLineShows,
  noJobWords,
  notAskedWords,
  QUIET_SETUP_ASK,
  readBotJob,
  requestSetupAsk,
  SET_JOB,
  setupAskFor,
  useSavedJob,
} from "./setup-ask.ts";
import {
  declineSetup,
  NOT_NOW,
  notSentWords,
  offerScope,
  useSetupOffer,
  type OfferState,
} from "./setup-offers.ts";

/** The bots whose line was closed, the latest last: a few, until the app quits. */
const CLOSED = "job-lines-closed";
const MAX_CLOSED = 64;

export function JobLine({
  bot,
  connection,
  firstConversation,
}: {
  bot: Bot;
  connection: ConnectionState;
  /** The first bot, just made: no line says it has no job, but the offer still shows. */
  firstConversation: boolean;
}) {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const at = connection.connectedAt;
  const [read, setRead] = useState<{
    botId: string;
    at: number | null;
    job: string | null;
    stamp: GatewayStamp;
    /** The saves made here before it was asked for (`jobSaves`). */
    since: number;
  }>();
  const [closed, setClosed] = useState(() => recall<string[]>(CLOSED) ?? []);
  // Read again when its job changes, by the bot or on any device (`instructionsRev`).
  const instructionsRev = bot.instructionsRev ?? 0;
  useEffect(() => {
    if (!online) return;
    return readBotJob(bridge, bot.id, ({ job, stamp, since }) =>
      setRead({ botId: bot.id, at, job, stamp, since }),
    );
  }, [bridge, bot.id, at, online, instructionsRev]);
  const shown = read?.botId === bot.id && read.at === at ? read : undefined;
  const job = shown?.job;
  const scope = offerScope(shown?.stamp);
  const savedJob = useSavedJob(bot.id, scope, shown?.since ?? 0);
  // The job as it stands: the one saved last here, unless read since; else the one read.
  const current = savedJob ?? job;
  const offer = useSetupOffer(scope, bot, current);
  if (offer && scope && shown && current) {
    return (
      <div className="c-composer-notes">
        <section
          className="c-composer-note name-line"
          data-tone="neutral"
          aria-label={`Setting ${bot.name} up`}
          data-testid="setup-line"
        >
          {/* Refused, the line is titled by that, which its note would only repeat (rule 16). */}
          <p className="name-line-words" role={offer === "failed" ? "status" : undefined}>
            {offer === "failed" ? notSentWords(bot.name) : notAskedWords(bot.name)}
          </p>
          <div className="name-line-actions">
            <SetupOffer
              bot={bot}
              state={offer}
              canAsk={canAsk(connection)}
              onAsk={() => {
                const made = setupAskFor(bot.id, current, shown.stamp);
                if (made)
                  requestSetupAsk({
                    ...made,
                    text: QUIET_SETUP_ASK,
                    offer: { scope, job: current },
                  });
              }}
              onDecline={() => declineSetup(scope, bot.id)}
            />
          </div>
        </section>
      </div>
    );
  }
  if (firstConversation || closed.includes(bot.id)) return null;
  if (!jobLineShows(job, savedJob)) return null;
  return (
    <div className="c-composer-notes">
      <section
        className="c-composer-note name-line"
        data-standing=""
        data-tone="neutral"
        aria-label={`What ${bot.name} is for`}
        data-testid="job-line"
      >
        <p className="name-line-words">{noJobWords(bot.name)}</p>
        <div className="name-line-actions">
          {/* Only where the job's field can open: the same rights the Settings row asks. */}
          {canChangeJob(connection) && (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => requestBotSettings(bot.id, "job")}
            >
              {SET_JOB}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            onClick={() => {
              const next = [...closed.filter((id) => id !== bot.id), bot.id].slice(-MAX_CLOSED);
              remember(CLOSED, next);
              setClosed(next);
            }}
          >
            <CloseIcon />
          </button>
        </div>
      </section>
    </div>
  );
}

/**
 * The offer's controls: Ask where it can be sent, and a quiet "Not now". While the ask goes,
 * neither. A refusal titles the line they sit in, so they don't say it again (rule 16).
 */
export function SetupOffer({
  bot,
  state,
  canAsk,
  onAsk,
  onDecline,
}: {
  bot: Pick<Bot, "name">;
  state: OfferState;
  canAsk: boolean;
  onAsk: () => void;
  onDecline: () => void;
}) {
  return (
    <span className="b-job-offer" data-testid="setup-offer">
      {canAsk && (
        <button
          type="button"
          className="button b-job-ask"
          data-size="sm"
          disabled={state === "sending"}
          onClick={onAsk}
        >
          {askWords(bot.name)}
        </button>
      )}
      {state !== "sending" && (
        <button
          type="button"
          className="button b-job-not-now"
          data-size="sm"
          data-variant="quiet"
          onClick={onDecline}
        >
          {NOT_NOW}
        </button>
      )}
    </span>
  );
}
