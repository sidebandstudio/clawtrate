// A bot's job in its Settings (#1444): what it is for, read now from its instructions, as plain
// text a person can change in place. Saved by the writer New bot uses, held to where it was read.
// Every bot has the row: one with no job says "Not set yet", and setting it there for the first
// time offers to ask the bot to set itself up. Saving alone sends nothing.

import {
  MAX_BOT_JOB_CHARS,
  NEEDS_A_JOB,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
} from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { InPlaceField } from "./InPlace.tsx";
import {
  askWords,
  canChangeJob,
  JOB_ROW,
  noteJobSaved,
  NOT_SET_YET,
  requestSetupAsk,
  setupAskFor,
} from "./setup-ask.ts";

type Read = { botId: string; at: number | null; job: string | null; stamp: GatewayStamp };

export { JOB_ROW } from "./setup-ask.ts";

export function JobRow({
  bot,
  connection,
  info,
  visible,
  announce,
}: {
  bot: Bot;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const [read, setRead] = useState<Read | null>(null);
  const [editing, setEditing] = useState(false);
  // A first job saved here, for this bot on this read: the row offers to ask the bot once.
  const [firstJob, setFirstJob] = useState<{ botId: string; job: string } | null>(null);
  const at = connection.connectedAt;
  useEffect(() => {
    if (!visible || !online) return;
    let live = true;
    bridge.invoke({ type: "readBotJob", botId: bot.id }).then(
      ({ job, stamp }) => {
        if (!live) return;
        setRead({ botId: bot.id, at, job, stamp });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, bot.id, at, visible, online]);
  // A read counts for the bot and the connection it was made on.
  const shown = read?.botId === bot.id && read.at === at ? read : null;
  const canEdit = canChangeJob(connection, info.readOnly) && shown !== null;
  const value = shown?.job ?? null;
  const ask = firstJob?.botId === bot.id && shown ? firstJob : null;
  return (
    <dl className="facts b-job-fact" data-testid="bot-job">
      <div>
        <dt>{JOB_ROW}</dt>
        <dd>
          {editing && shown ? (
            <InPlaceField
              value={value ?? ""}
              label={`What ${bot.name} is for`}
              maxLength={MAX_BOT_JOB_CHARS}
              emptyWords={NEEDS_A_JOB}
              className="b-job-field"
              testId="bot-job-field"
              onSave={async (text) => {
                const { job } = await bridge.invoke({
                  type: "setBotJob",
                  botId: bot.id,
                  job: text,
                  stamp: shown.stamp,
                });
                if (shown.job === null) setFirstJob({ botId: bot.id, job });
                setRead({ ...shown, job });
                noteJobSaved(bot.id, job);
                announce("Saved");
              }}
              onDone={() => setEditing(false)}
            />
          ) : canEdit ? (
            <button
              type="button"
              className="b-job-text"
              data-bs-job=""
              data-empty={value === null || undefined}
              aria-label={`${JOB_ROW}: ${value ?? NOT_SET_YET}. Change`}
              onClick={() => setEditing(true)}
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
          {ask && !editing && (
            <button
              type="button"
              className="button b-job-ask"
              data-size="sm"
              disabled={!connection.canWrite}
              onClick={() => {
                const made = setupAskFor(bot.id, ask.job, shown!.stamp);
                if (made && requestSetupAsk(made)) setFirstJob(null);
              }}
            >
              {askWords(bot.name)}
            </button>
          )}
        </dd>
      </div>
    </dl>
  );
}
