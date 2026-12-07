// #532: a bot the gateway doesn't give its tool for starting a task (`sessions_spawn`) can't
// move work into a task when asked, so its settings say so, in a row with the gateway's
// reason when it gives one. Nothing here changes the bot's tools.

import { botStartTasks, type Transcript } from "@clawtrate/core";

/** The row's grey line, or null while the bot can start tasks or none of its tools has been read. */
export function startTasksLine(
  botId: string,
  transcripts: Readonly<Record<string, Transcript>>,
): string | null {
  const start = botStartTasks(botId, transcripts);
  if (!start || start.can) return null;
  if (!start.reason) return "The gateway doesn't give it the tool for that.";
  return `The gateway says: ${start.reason.replace(/[.\s]+$/, "")}.`;
}

/** The state at the row's right: a state, not a warning (rule 13), so a grey dot. */
export const CANT_START = "Can't start";

/**
 * Tasks, in a card of one row (the product desk's design, rules 12 and 14): its name, the gateway's
 * reason as its one grey line, and the state at its right as a dot and words. No label above it.
 */
export function StartTasksRow({
  botId,
  transcripts,
}: {
  botId: string;
  transcripts: Readonly<Record<string, Transcript>>;
}) {
  const line = startTasksLine(botId, transcripts);
  if (line === null) return null;
  return (
    <div className="facts b-solo" data-testid="start-tasks">
      <div>
        <span className="b-row-main">
          <span>Tasks</span>
          <small>{line}</small>
        </span>
        <span className="settings-card-state">
          <span className="settings-card-dot" aria-hidden="true" />
          {CANT_START}
        </span>
      </div>
    </div>
  );
}
