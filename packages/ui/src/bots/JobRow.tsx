// A bot's job in its Settings (#1444): what it is for, read now from its instructions, as plain
// text a person can change in place. Saved by the writer New bot uses, held to where it was read.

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

/** The row's name, and what it says with no job. */
export const JOB_ROW = "What it's for";
export const NO_JOB = "Not said yet";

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
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const at = connection.connectedAt;
  useEffect(() => {
    if (!visible || !online) return;
    let live = true;
    bridge.invoke({ type: "readBotJob", botId: bot.id }).then(
      ({ job, stamp }) => {
        if (!live) return;
        setRead({ botId: bot.id, at, job, stamp });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [bridge, bot.id, at, visible, online]);
  // A read counts for the bot and the connection it was made on.
  const shown = read?.botId === bot.id && read.at === at ? read : null;
  const canEdit = connection.canAdmin && online && !info.readOnly && shown !== null;
  const value = shown?.job ?? null;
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
                setRead({ ...shown, job });
                announce("Saved");
              }}
              onDone={() => setEditing(false)}
            />
          ) : canEdit ? (
            <button
              type="button"
              className="b-job-text"
              data-empty={value === null || undefined}
              aria-label={`${JOB_ROW}: ${value ?? NO_JOB}. Change`}
              onClick={() => setEditing(true)}
            >
              {value ?? NO_JOB}
            </button>
          ) : (
            <span className="b-job-text" data-empty={value === null || undefined}>
              {shown ? (value ?? NO_JOB) : failed ? "Couldn't read it" : "…"}
            </span>
          )}
        </dd>
      </div>
    </dl>
  );
}
