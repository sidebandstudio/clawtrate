// A bot's job in its Settings (#1444): what it is for, read now from its instructions, as plain
// text a person can change in place. Saved by the writer New bot uses, held to where it was read.
// Shown for a bot that has one (every bot New bot makes): nothing until the read says so.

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

/** The row's name. */
export const JOB_ROW = "What it's for";

type Read = { botId: string; at: number | null; job: string | null; stamp: GatewayStamp };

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
  const canEdit = connection.canAdmin && online && !info.readOnly && shown !== null;
  const value = shown?.job ?? null;
  if (value === null) return null;
  return (
    <dl className="facts b-job-fact" data-testid="bot-job">
      <div>
        <dt>{JOB_ROW}</dt>
        <dd>
          {editing && shown ? (
            <InPlaceField
              value={value}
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
                setRead({ ...shown, job });
                announce("Saved");
              }}
              onDone={() => setEditing(false)}
            />
          ) : canEdit ? (
            <button
              type="button"
              className="b-job-text"
              aria-label={`${JOB_ROW}: ${value}. Change`}
              onClick={() => setEditing(true)}
            >
              {value}
            </button>
          ) : (
            <span className="b-job-text">{value}</span>
          )}
        </dd>
      </div>
    </dl>
  );
}
