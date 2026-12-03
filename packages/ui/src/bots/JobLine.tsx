// A bot's main conversation when the bot has no job (#1444): one quiet line above the composer,
// with one button that opens the job's field in its Settings, where the person can set it (#1647):
// with admin rights, connected, on a host that isn't read-only. Nothing is asked and sending isn't
// held. It goes once a job is saved, or when it is closed, for as long as the app runs.

import type { Bot, ConnectionState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { recall, remember } from "./memory.ts";
import { requestBotSettings } from "./settings-request.ts";
import { canChangeJob, jobLineShows, noJobWords, SET_JOB, useSavedJob } from "./setup-ask.ts";

/** The bots whose line was closed, the latest last: a few, until the app quits. */
const CLOSED = "job-lines-closed";
const MAX_CLOSED = 64;

export function JobLine({
  bot,
  connection,
  readOnly,
}: {
  bot: Bot;
  connection: ConnectionState;
  /** The host shows the gateway without changing it. */
  readOnly: boolean | undefined;
}) {
  const bridge = useBridge();
  const online = connection.status === "connected";
  const at = connection.connectedAt;
  const [read, setRead] = useState<{ botId: string; at: number | null; job: string | null }>();
  const [closed, setClosed] = useState(() => recall<string[]>(CLOSED) ?? []);
  useEffect(() => {
    if (!online) return;
    let live = true;
    bridge.invoke({ type: "readBotJob", botId: bot.id }).then(
      ({ job }) => live && setRead({ botId: bot.id, at, job }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, bot.id, at, online]);
  const saved = useSavedJob();
  const job = read?.botId === bot.id && read.at === at ? read.job : undefined;
  if (closed.includes(bot.id)) return null;
  if (!jobLineShows(job, saved?.botId === bot.id ? saved.job : null)) return null;
  return (
    <div className="c-composer-notes">
      <section
        className="c-composer-note name-line"
        data-tone="neutral"
        aria-label={`What ${bot.name} is for`}
        data-testid="job-line"
      >
        <p className="name-line-words">{noJobWords(bot.name)}</p>
        <div className="name-line-actions">
          {/* Only where the job's field can open: the same rights the Settings row asks. */}
          {canChangeJob(connection, readOnly) && (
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
