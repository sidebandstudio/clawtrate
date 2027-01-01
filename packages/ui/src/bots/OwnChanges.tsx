// What a bot changed of itself in one run, as one quiet line under its answer. It opens to each
// change, in its own words with its own Undo, then to the run's actions. One change alone is its
// own line, unless the run set the bot up.
import type { Run } from "@clawtrate/core";
import type { ReactNode } from "react";
import { readView, useView, viewKeys } from "../actions/view-state.ts";
import "../actions/actions.css";
import { ChevronIcon } from "../icons.tsx";
import { ownChangesWords, type OwnChange } from "./own-changes.ts";
import { SettingLine } from "./SettingLine.tsx";
import { SkillLine } from "./SkillLine.tsx";

export function OwnChanges({
  taskKey,
  run,
  bot,
  changes,
  children,
}: {
  taskKey: string;
  run: Pick<Run, "id" | "state">;
  bot: string;
  /** At least one. */
  changes: readonly OwnChange[];
  /** The run's own line, with its actions. */
  children?: ReactNode;
}) {
  // What a person opened of the run while it went on stays open as this line takes it in.
  const inside = readView(taskKey, viewKeys.run(run.id)) === true;
  const [open, setOpen] = useView<boolean>(taskKey, viewKeys.changes(run.id), inside);
  const finished = run.state === "completed";
  const setUp = finished && changes.some((line) => line.setup);
  const alone = changes.length === 1 && !setUp;
  const rows = changes.map((line) =>
    line.kind === "skill-learned" ? (
      <SkillLine key={line.changeId} line={line} row={!alone} />
    ) : (
      <SettingLine key={line.changeId} line={line} bot={bot} quotes={!alone} />
    ),
  );
  if (alone)
    return (
      <>
        {children}
        {rows}
      </>
    );
  return (
    <>
      {/* A run that failed or was stopped keeps saying so on its own line. */}
      {!finished && children}
      <details
        className="run-line own-changes"
        data-testid="own-changes"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="event-line">
          <span className="run-skill">{ownChangesWords(changes, setUp)}</span>
          <ChevronIcon className="chevron" />
        </summary>
        <div className="run-actions">
          {rows}
          {finished && children}
        </div>
      </details>
    </>
  );
}
