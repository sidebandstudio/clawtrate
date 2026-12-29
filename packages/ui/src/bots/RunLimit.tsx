// A bot's daily run limit, on the engine: its card in Permissions, and the line in its chat that
// says today's runs are used. The words are the shared ones (`run-limit-words.ts`).
import { isRunsADay, type BotRuns } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useClawtrateState } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { useNewestChange } from "../newest-change.ts";
import { canChangeBots } from "./line-words.ts";
import {
  CHANGE_LIMIT,
  FIRST_RUN_LIMIT,
  RUN_LIMIT_LABEL,
  runLimitLine,
  runLimitNote,
  RUNS_A_DAY_LABEL,
  RUNS_A_DAY_REFUSED,
  runsUsedWords,
} from "./run-limit-words.ts";
import { requestBotSettings } from "./settings-request.ts";

/**
 * The switch, and under it, while it is on, how many runs a day and how many are used. The number is
 * saved as the person leaves its field. `ranKey` changes when a run of the bot's may have started or
 * the app has connected again, and `now` is the page's clock: each has the count read again, and so
 * does a new day.
 */
export function RunLimit({
  botId,
  name,
  runsADay,
  admin,
  ranKey,
  now,
  read,
  save,
}: {
  botId: string;
  name: string;
  /** As the bot's record has it; null for no limit. */
  runsADay: number | null;
  admin: boolean;
  ranKey: string;
  now: number;
  read: () => Promise<BotRuns>;
  save: (runsADay: number | null) => Promise<void>;
}) {
  // While a change goes, what was chosen last shows; then what the record has. Nothing is held back
  // meanwhile: a number typed and then the switch pressed are two changes, saved in that order.
  const [going, setGoing] = useState<{ to: number | null } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const newest = useNewestChange(`run-limit ${botId}`, `change ${name}'s daily run limit`);
  const { error, setError } = newest;
  const [runs, setRuns] = useState<BotRuns | null>(null);
  // What it was before it was turned off here, so turning it on again puts that back.
  const before = useRef(FIRST_RUN_LIMIT);
  const limit = going === null ? runsADay : going.to;
  const on = limit !== null;
  // Each tick until the engine's own day has turned: its clock may be behind this one.
  const newDay = runs !== null && now >= runs.resetsAt ? now : null;
  const latestRead = useRef(read);
  useEffect(() => {
    latestRead.current = read;
  });
  useEffect(() => {
    if (!on) return;
    let live = true;
    latestRead.current().then(
      (next) => live && setRuns(next),
      // Not known: no count shows.
      () => live && setRuns(null),
    );
    return () => {
      live = false;
    };
  }, [on, ranKey, newDay]);

  /** `typed`: the number as it stands in its field, which stays there with the error of one that fails. */
  const change = (to: number | null, typed: string | null = null) => {
    setError(null);
    setDraft(null);
    if (to === limit) return;
    const mine = { to };
    setGoing(mine);
    newest.change(
      () => save(to),
      () => setGoing((held) => (held === mine ? null : held)),
      () => setDraft((since) => since ?? typed),
    );
  };
  const commit = () => {
    if (draft === null) return;
    const next = Number(draft);
    if (isRunsADay(next)) change(next, draft);
    else setError(RUNS_A_DAY_REFUSED);
  };
  const used = runs === null || limit === null ? null : runsUsedWords(runs, limit);
  return (
    <>
      <div className="facts b-solo b-run-limit" data-testid="bot-run-limit">
        <div className="b-row">
          <span className="b-row-main">
            <span className="b-notify-name">
              <span id="bot-run-limit-label">{RUN_LIMIT_LABEL}</span>
              <InfoTip id="bot-run-limit-note" about={RUN_LIMIT_LABEL} />
            </span>
            <small id="bot-run-limit-line">{runLimitLine(name, on)}</small>
          </span>
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={on}
            aria-labelledby="bot-run-limit-label"
            aria-describedby="bot-run-limit-line bot-run-limit-note"
            disabled={!admin}
            data-bs="run-limit"
            onClick={() => {
              if (limit !== null) before.current = limit;
              change(limit === null ? before.current : null);
            }}
          />
        </div>
        <InfoCard id="bot-run-limit-note">{runLimitNote(name)}</InfoCard>
        {limit !== null && (
          <div className="b-row">
            <span className="b-row-main">
              <label htmlFor="bot-runs-a-day">{RUNS_A_DAY_LABEL}</label>
              <small
                id="bot-runs-used"
                data-tone={used?.full ? "warn" : undefined}
                data-testid="bot-runs-used"
              >
                {used?.text ?? "\u00a0"}
              </small>
            </span>
            <input
              id="bot-runs-a-day"
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft ?? String(limit)}
              disabled={!admin}
              data-bs="runs-a-day"
              aria-describedby="bot-runs-used"
              aria-invalid={error ? true : undefined}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
                // Escape drops the edit and puts the saved number back. In a narrow window, where the
                // pane is a drawer, it closes that too.
                if (event.key === "Escape" && draft !== null) {
                  event.preventDefault();
                  setDraft(null);
                  setError(null);
                }
              }}
            />
          </div>
        )}
      </div>
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * The engine's line that a bot has used its runs for the day, in the engine's words, with the way to
 * its limit while this connection may change bots.
 */
export function RunsUsedLine({ botId, text }: { botId: string; text: string }) {
  const { connection } = useClawtrateState();
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={RUN_LIMIT_LABEL}
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {text}
      </p>
      {canChangeBots(connection) && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => requestBotSettings(botId, "run-limit")}
          >
            <span>{CHANGE_LIMIT}</span>
          </button>
        </div>
      )}
    </section>
  );
}
