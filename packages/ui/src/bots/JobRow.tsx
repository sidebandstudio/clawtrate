// A bot's job in its Settings (#1444): what it is for, read now from its instructions, as plain
// text a person can change in place. Saved by the writer New bot uses, held to where it was read.
// Every bot has the row: one with no job says "Not set yet", and setting it there for the first
// time offers to ask the bot to set itself up, above its main conversation's composer
// (`JobLine.tsx`), until asked or declined (`setup-offers.ts`). Saving alone sends nothing.

import {
  gatewayStamp,
  JOB_CHANGED,
  jobDigest,
  jobProblem,
  isJobDocument,
  NEEDS_A_JOB,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { sentence } from "../format.ts";
import { personalityExcerpt } from "./Personality.tsx";
import { mouseWasLast } from "../kept-focus.ts";
import { keptSheet, sheetKey } from "../kept-sheets.ts";
import { InPlaceField, type KeptText } from "./InPlace.tsx";
import {
  canChangeJob,
  JOB_EXAMPLE,
  JOB_ROW,
  noteJobSaved,
  NOT_SET_YET,
  readBotJob,
} from "./setup-ask.ts";
import { offeredAfterSave, offerScope, offerSetup, useSetupOffer } from "./setup-offers.ts";

type Read = { botId: string; at: number | null; job: string | null; stamp: GatewayStamp };

export { JOB_ROW } from "./setup-ask.ts";

export function JobRow({
  bot,
  connection,
  visible,
  announce,
  changed = null,
  onPersonality,
}: {
  bot: Bot;
  connection: ConnectionState;
  visible: boolean;
  announce: (text: string) => void;
  /** Who last changed it, under it. */
  changed?: string | null;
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
  // Read again when its job changes, by the bot or on any device (`instructionsRev`); a
  // field open stays on the read it opened on.
  const instructionsRev = bot.instructionsRev ?? 0;
  useEffect(() => {
    if (!visible || !online) return;
    return readBotJob(bridge, bot.id, ({ job, stamp }) =>
      setRead({ botId: bot.id, at, job, stamp }),
    );
  }, [bridge, bot.id, at, visible, online, stale, instructionsRev]);
  // A read counts for the bot and the connection it was made on.
  const shown = read?.botId === bot.id && read.at === at ? read : null;
  // An open field keeps its text while the connection or the person's access is gone, and after it
  // is back on the same engine. Its save is still held to the job it opened on.
  const open =
    editing?.botId === bot.id &&
    (editing.at === at ||
      (editing.stamp.gatewayId !== null && editing.stamp.gatewayId === connection.gatewayId))
      ? editing
      : null;
  // Left for another bot or engine, the field closed with its text: it doesn't open again by itself.
  const left = editing !== null && open === null;
  useEffect(() => {
    if (left) setEditing(null);
  }, [left]);
  // Saved or left, the field takes the keyboard with it: back to the row's button.
  const row = useRef<HTMLDListElement>(null);
  const leftOn = useRef<string | null>(null);
  useEffect(() => {
    if (open) leftOn.current = bot.id;
    if (open || leftOn.current === null) return;
    // After a reconnect the row is no button until the job is read again: it waits for that.
    const button = row.current?.querySelector<HTMLElement>("[data-bs-job]");
    if (!button) return;
    const page = window.document;
    if (leftOn.current === bot.id && !mouseWasLast() && page.activeElement === page.body)
      button.focus({ preventScroll: true });
    leftOn.current = null;
  });
  // What was typed and couldn't be saved stays for this engine's bot. The field opens on it, held to
  // the job it was typed over: one changed elsewhere since is never written over unseen.
  const engineId = (open ?? shown)?.stamp.gatewayId ?? null;
  const keptAs = engineId === null ? null : sheetKey(engineId, bot.id, "bot-job", bot.id);
  const edit = () => {
    const kept = keptAs === null ? null : keptSheet<KeptText>(keptAs);
    setEditing(shown && kept ? { ...shown, job: kept.over || null } : shown);
  };
  const mayChange = canChangeJob(connection);
  const canEdit = mayChange && shown !== null && shown !== stale;
  const value = shown?.job ?? null;
  // A new read after a refused save may be a full personality. Leave the field
  // and its draft in place until the person dismisses the conflict.
  const document = !open && connection.engine && isJobDocument(value);
  const excerpt = useMemo(
    () => (document && value ? personalityExcerpt(value) : null),
    [document, value],
  );
  const scope = offerScope((shown ?? open)?.stamp);
  const offer = useSetupOffer(scope, bot, value);
  return (
    <dl ref={row} className="facts b-job-fact" data-testid="bot-job">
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
                  data-bs-job="personality"
                  data-size="sm"
                  onClick={onPersonality}
                >
                  View personality
                </button>
              )}
            </div>
          ) : open ? (
            <InPlaceField
              value={open.job ?? ""}
              label={`What ${bot.name} is for`}
              tooLong={jobProblem}
              emptyWords={NEEDS_A_JOB}
              placeholder={JOB_EXAMPLE}
              multiline
              className="b-job-field"
              testId="bot-job-field"
              saves={mayChange}
              keptAs={keptAs}
              onSave={async (text) => {
                // The same engine as it is connected now: a new connection has a target of its own.
                const stamp = { ...gatewayStamp(connection), gatewayId: open.stamp.gatewayId };
                const { job } = await bridge
                  .invoke({
                    type: "setBotJob",
                    botId: bot.id,
                    job: text,
                    stamp,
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
                setRead({ botId: bot.id, at, job, stamp });
                noteJobSaved(scope, bot.id, job);
                announce("Saved");
              }}
              onDone={(_, from) => {
                // The earlier field's Save updated its own row. Read what landed for this one.
                if (from === "reopened") setStale(shown);
                setEditing(null);
              }}
            />
          ) : canEdit ? (
            <button
              type="button"
              className="b-job-text"
              data-bs-job=""
              data-empty={value === null || undefined}
              aria-label={`${JOB_ROW}: ${sentence(value ?? NOT_SET_YET)} Change`}
              onClick={edit}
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
          {changed && !open && <small className="b-job-changed">{changed}</small>}
        </dd>
      </div>
    </dl>
  );
}
