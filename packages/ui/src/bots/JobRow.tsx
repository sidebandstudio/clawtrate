// A bot's job in its Settings (#1444): what it is for, read now from its instructions, as plain
// text a person can change in place. Saved by the writer New bot uses, held to where it was read.
// Every bot has the row: one with no job says "Not set yet", and setting it there for the first
// time offers to ask the bot to set itself up, until asked or declined (`setup-offers.ts`).
// Saving alone sends nothing.

import {
  JOB_CHANGED,
  jobDigest,
  MAX_BOT_JOB_CHARS,
  isJobDocument,
  NEEDS_A_JOB,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
} from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { personalityExcerpt } from "./Personality.tsx";
import { InPlaceField } from "./InPlace.tsx";
import {
  askWords,
  canAsk,
  canChangeJob,
  JOB_EXAMPLE,
  JOB_ROW,
  noteJobSaved,
  NOT_SET_YET,
  readBotJob,
  requestSetupAsk,
  setupAskFor,
} from "./setup-ask.ts";
import {
  declineSetup,
  NOT_NOW,
  notSentWords,
  offeredAfterSave,
  offerScope,
  offerSetup,
  useSetupOffer,
  type OfferState,
} from "./setup-offers.ts";

type Read = { botId: string; at: number | null; job: string | null; stamp: GatewayStamp };

export { JOB_ROW } from "./setup-ask.ts";

export function JobRow({
  bot,
  connection,
  info,
  visible,
  announce,
  onPersonality,
}: {
  bot: Bot;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
  onPersonality?: () => void;
}) {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const [read, setRead] = useState<Read | null>(null);
  // The read the field opened on: its save is held to that job, never to one read since.
  const [editing, setEditing] = useState<Read | null>(null);
  // The read a save was refused over: the row opens no field on it, and reads the job again.
  const [stale, setStale] = useState<Read | null>(null);
  const at = connection.connectedAt;
  useEffect(() => {
    if (!visible || !online) return;
    return readBotJob(bridge, bot.id, ({ job, stamp }) =>
      setRead({ botId: bot.id, at, job, stamp }),
    );
  }, [bridge, bot.id, at, visible, online, stale]);
  // A read counts for the bot and the connection it was made on.
  const shown = read?.botId === bot.id && read.at === at ? read : null;
  const open = editing?.botId === bot.id && editing.at === at ? editing : null;
  const canEdit = canChangeJob(connection, info.readOnly) && shown !== null && shown !== stale;
  const value = shown?.job ?? null;
  // A new read after a refused save may be a full personality. Leave the field
  // and its draft in place until the person dismisses the conflict.
  const document = !open && connection.engine && isJobDocument(value);
  const excerpt = useMemo(
    () => (document && value ? personalityExcerpt(value) : null),
    [document, value],
  );
  const scope = offerScope(shown?.stamp);
  const offer = useSetupOffer(scope, bot, value);
  return (
    <dl className="facts b-job-fact" data-testid="bot-job">
      <div>
        <dt>{JOB_ROW}</dt>
        {/* A job longer than the row goes under its name, left-aligned (rule 6). */}
        <dd className="b-wrap-value">
          {document ? (
            <div className="b-job-document">
              {excerpt && <span className="b-job-text">{excerpt}</span>}
              {onPersonality && (
                <button
                  type="button"
                  className="button"
                  data-bs-job=""
                  data-size="sm"
                  onClick={onPersonality}
                >
                  View personality
                </button>
              )}
            </div>
          ) : open && shown ? (
            <InPlaceField
              value={open.job ?? ""}
              label={`What ${bot.name} is for`}
              maxLength={MAX_BOT_JOB_CHARS}
              emptyWords={NEEDS_A_JOB}
              placeholder={JOB_EXAMPLE}
              multiline
              className="b-job-field"
              testId="bot-job-field"
              onSave={async (text) => {
                const { job } = await bridge
                  .invoke({
                    type: "setBotJob",
                    botId: bot.id,
                    job: text,
                    stamp: open.stamp,
                    expected: jobDigest(open.job),
                  })
                  .catch((error: unknown) => {
                    // The desktop's IPC puts its own words before the host's.
                    if (!(error instanceof Error && error.message.endsWith(JOB_CHANGED)))
                      throw error;
                    // The other edit stays: read it, so the field opens on it next time.
                    setStale(shown);
                    throw new Error(JOB_CHANGED);
                  });
                // A first job is offered; an offer still standing follows the job's new text.
                if (scope && offeredAfterSave(open.job, offer)) offerSetup(scope, bot, job);
                setRead({ ...shown, job });
                noteJobSaved(scope, bot.id, job);
                announce("Saved");
              }}
              onDone={() => setEditing(null)}
            />
          ) : canEdit ? (
            <button
              type="button"
              className="b-job-text"
              data-bs-job=""
              data-empty={value === null || undefined}
              aria-label={`${JOB_ROW}: ${value ?? NOT_SET_YET}. Change`}
              onClick={() => setEditing(shown)}
            >
              {value ?? NOT_SET_YET}
            </button>
          ) : (
            // Where a request from the conversation's line lands only once the row is read: before
            // that, the button that replaces it would take the focus away again.
            <span
              className="b-job-text"
              data-bs-job={shown ? "" : undefined}
              tabIndex={-1}
              data-empty={(shown !== null && value === null) || undefined}
            >
              {shown ? (value ?? NOT_SET_YET) : ""}
            </span>
          )}
        </dd>
        {/* Its own line under the job, so Ask and Not now sit side by side. */}
        {offer && scope && shown && value !== null && !open && (
          <dd className="b-job-offer-row">
            <SetupOffer
              bot={bot}
              state={offer}
              canAsk={canAsk(connection, info.readOnly)}
              onAsk={() => {
                const made = setupAskFor(bot.id, value, shown.stamp);
                if (made) requestSetupAsk({ ...made, offer: { scope, job: value } });
              }}
              onDecline={() => declineSetup(scope, bot.id)}
            />
          </dd>
        )}
      </div>
    </dl>
  );
}

/**
 * The offer's controls, the same under the job and in the conversation's line: Ask where it can
 * be sent, and a quiet "Not now". While the ask goes, neither; once refused, it says so.
 */
export function SetupOffer({
  bot,
  state,
  canAsk,
  onAsk,
  onDecline,
  noted = true,
}: {
  bot: Pick<Bot, "name">;
  state: OfferState;
  canAsk: boolean;
  onAsk: () => void;
  onDecline: () => void;
  /** Whether it says a refusal itself: false where its place is already titled by it. */
  noted?: boolean;
}) {
  return (
    <span className="b-job-offer" data-testid="setup-offer">
      {state === "failed" && noted && (
        <span className="b-job-offer-note" role="status">
          {notSentWords(bot.name)}
        </span>
      )}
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
