// The History tab: every routine's runs on the engine, or one bot's, newest first and grouped by
// day, a page at a time. A run shows how it went and, once its bot replied, the opening of that
// reply; it opens on its routine's page. The first page is read again as routines run.

import { SignInButton } from "../setup/SignInButton.tsx";
import {
  CLOCK_HOURS,
  withOlderRuns,
  type Bot,
  type ClawtrateState,
  type RoutineHistory,
  type RoutineHistoryRun,
  type RoutineRun,
  type WorkMachine,
} from "@clawtrate/core";
import { useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { awayLine } from "../background-engine.ts";
import type { RunModels } from "../bots/words.ts";
import { awayWait } from "../bots/works-on-words.ts";
import { shallowEqual, useBridge, useClawtrateSelector } from "../bridge.tsx";
import { ChevronIcon, ClockIcon } from "../icons.tsx";
import type { EngineConnection } from "../live.ts";
import { useKeyedRead } from "./read.ts";
import { runTime } from "./runHistory.ts";
import { runKey, runOutcome, ENGINE_RUN, viewerZone, when } from "./schedule.ts";
import { dayHeading } from "./Schedule.tsx";
import { runFailure } from "./run-reason.ts";

const clock = (ms: number) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: viewerZone(),
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  }).format(ms);

/** Where a run is named: that a person's Run now started it, or tried to. */
export const STARTED_BY_HAND = "Started by hand";

const awayOf = ({ connection }: ClawtrateState) => ({
  asleep: awayLine(connection, "asleep"),
  closed: awayLine(connection, "closed"),
  unknown: awayLine(connection),
});
/**
 * Why nothing ran on the computer in use, by what is known of it. Its words alone: the connection can
 * be a new object each time a bot writes, and nothing is drawn again for that.
 */
export const useAway = () => useClawtrateSelector(awayOf, shallowEqual);

const hereOf = ({ connection: { engine, computer } }: ClawtrateState) => ({ engine, computer });
/** The engine and its computer, for why a run failed on it. Drawn again as seldom as `useAway`. */
export const useHere = () => useClawtrateSelector(hereOf, shallowEqual);

/** How a run went, in a few words, and the tone it takes; once it went well, `reply` if given. */
export function outcomeOf(
  run: RoutineRun,
  wait: string | undefined,
  reply: string | null,
  /** The engine's computer, for one that failed (`runFailure`). */
  here: EngineConnection,
  machines: readonly WorkMachine[] | undefined,
  models?: RunModels,
  /** Why nothing ran, for a missed one (`awayLine`). */
  away?: string,
): { text: string; tone?: "warn" | "danger" } {
  if (run.waiting) return { text: "Waiting for you", tone: "warn" };
  if (run.status !== "ok") {
    const why = runFailure(run, here, machines, models)?.reason;
    const { text, mark } = runOutcome(run, true, wait, away, why);
    return { text, ...(mark === "failed" ? { tone: "danger" as const } : {}) };
  }
  if (run.turn === "running") return { text: wait ?? ENGINE_RUN.running };
  // Its reply may say otherwise, so what was recorded comes first.
  if (run.turn === "no-brief" || run.turn === "stopped" || run.turn === "time-limit")
    return { text: [ENGINE_RUN[run.turn], reply].filter(Boolean).join(" · ") };
  return { text: reply ?? ENGINE_RUN[run.turn ?? "started"] };
}

export function History({
  gateway,
  target,
  bot,
  revision,
  now,
  ownerOf,
  onOpen,
}: {
  /** The engine the runs are from: a read for another is never shown. */
  gateway: string;
  target: number;
  /** One bot's runs only. */
  bot: string | null;
  /** Changes as any routine runs: the first page is read again. */
  revision: string;
  now: number;
  ownerOf: (botId: string) => Bot;
  onOpen: (run: RoutineHistoryRun) => void;
}) {
  const bridge = useBridge();
  const here = useHere();
  const accounts = useClawtrateSelector((state) => state.accounts);
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const away = useAway();
  const readKey = `${gateway}:${target}:${bot ?? ""}:${revision}`;
  const [first, retry] = useKeyedRead(readKey, () =>
    bridge.invoke({ type: "readRoutineHistory", botId: bot, offset: 0 }),
  );
  // Older pages hold only under the first page they were read after.
  const [older, setOlder] = useState<{
    after: RoutineHistory;
    shown: RoutineHistory;
    reading: boolean;
    error: string | null;
  } | null>(null);
  const after = first.status === "ready" ? first.value : null;
  const current = older !== null && older.after === after ? older : null;
  const shown = current?.shown ?? after;
  const load = () => {
    if (after === null || shown === null || shown.nextOffset === null || current?.reading) return;
    setOlder({ after, shown, reading: true, error: null });
    const settle = (next: Partial<NonNullable<typeof older>>) =>
      setOlder((each) => (each?.after === after ? { ...each, reading: false, ...next } : each));
    bridge.invoke({ type: "readRoutineHistory", botId: bot, offset: shown.nextOffset }).then(
      (page) =>
        settle({
          shown: withOlderRuns(shown, page) as RoutineHistory,
          error: null,
        }),
      (error: unknown) => settle({ error: error instanceof Error ? error.message : String(error) }),
    );
  };

  if (shown === null)
    return first.status === "error" ? (
      <p className="r-hint" data-testid="history-error">
        Couldn&apos;t load runs. {first.error}{" "}
        <button type="button" className="button" data-size="sm" onClick={retry}>
          Try again
        </button>
      </p>
    ) : (
      <div className="r-loading" aria-busy="true" aria-label="Loading runs">
        <span className="skeleton r-skeleton" />
        <span className="skeleton r-skeleton" />
        <span className="skeleton r-skeleton" />
      </div>
    );
  if (shown.runs.length === 0)
    return (
      <div className="work-empty r-empty" data-testid="history-empty">
        <span className="work-empty-mark">
          <ClockIcon />
        </span>
        <p className="work-empty-title">No runs yet</p>
        <p className="work-empty-text">
          {bot === null
            ? "Each time a routine runs, it appears here."
            : `Each time one of ${ownerOf(bot).name}'s routines runs, it appears here.`}
        </p>
      </div>
    );

  const groups = new Map<string, RoutineHistoryRun[]>();
  for (const run of shown.runs) {
    const heading = dayHeading(run.runAt, now);
    const day = groups.get(heading);
    if (day) day.push(run as RoutineHistoryRun);
    else groups.set(heading, [run as RoutineHistoryRun]);
  }
  return (
    <div className="r-history" data-testid="history">
      {[...groups].map(([heading, runs]) => (
        <section key={heading} className="r-day" aria-label={heading}>
          <div className="r-day-head">
            <h2>{heading}</h2>
          </div>
          <ul className="r-rows" aria-label={`Runs, ${heading}`}>
            {runs.map((run) => {
              const owner = ownerOf(run.botId);
              const wait = awayWait(workMachines, run);
              // A run's reply, as its bot began it; else how its turn ended.
              const outcome = outcomeOf(
                run,
                wait,
                run.summary,
                here,
                workMachines,
                { accounts, botId: run.botId, workMachines },
                away[run.missed ?? "unknown"],
              );
              // Pages follow the time recorded. A miss may have been due on an earlier day.
              const earlier =
                run.skip === "missed" &&
                run.dueAt !== undefined &&
                dayHeading(run.dueAt, now) !== heading;
              const { at, text } = runTime(
                run,
                earlier ? (ms) => when(ms, now, viewerZone()) : clock,
              );
              const time = text[0]!.toUpperCase() + text.slice(1);
              const label = earlier ? time : `${heading} ${time}`;
              return (
                <li key={runKey(run.jobId, run.runId, run.runAt)}>
                  <button
                    type="button"
                    className="r-log"
                    data-testid="history-row"
                    aria-label={`${run.name}, ${owner.name}, ${label}${run.manual ? `, ${STARTED_BY_HAND}` : ""}, ${outcome.text}`}
                    onClick={() => onOpen(run)}
                  >
                    <Avatar bot={owner} />
                    <span className="r-row-text">
                      <span className="r-row-name">
                        {run.waiting && (
                          <span className="glyph" data-state="waiting" aria-hidden="true" />
                        )}
                        {run.turn === "running" && !run.waiting && (
                          <span
                            className="glyph"
                            data-state={wait ? "queued" : "working"}
                            aria-hidden="true"
                          />
                        )}
                        {run.name}
                      </span>
                      <span
                        className="r-row-line"
                        data-waits={(run.turn === "running" && wait !== undefined) || undefined}
                      >
                        {owner.name} · {run.manual && `${STARTED_BY_HAND} · `}
                        <span data-tone={outcome.tone}>{outcome.text}</span>
                      </span>
                    </span>
                    <time dateTime={new Date(at).toISOString()}>{time}</time>
                    <ChevronIcon className="icon r-chevron" />
                  </button>
                  {run.signIn && <SignInButton subscription={run.signIn} />}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {current?.error ? (
        <p className="r-hint" data-testid="history-older-error">
          Couldn&apos;t load older runs. {current.error}{" "}
          <button type="button" className="button" data-size="sm" onClick={load}>
            Try again
          </button>
        </p>
      ) : (
        shown.nextOffset !== null && (
          <button
            type="button"
            className="button r-older"
            data-size="sm"
            aria-busy={current?.reading || undefined}
            aria-disabled={current?.reading || undefined}
            onClick={load}
          >
            {current?.reading ? "Loading older runs…" : "Load older runs"}
          </button>
        )
      )}
    </div>
  );
}
