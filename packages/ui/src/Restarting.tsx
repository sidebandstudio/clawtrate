// The window in the seconds before Clawtrate closes to update: the person's own bots, the ones
// at work still moving, and the line that says they go on or the runs the restart stops
// (update-restart.ts decides both). On Windows also not to open Clawtrate meanwhile.

import type { ClawtrateState } from "@clawtrate/core";
import type { CSSProperties } from "react";
import { Presence } from "./Avatar.tsx";
import { keepWorkingLine, opensItselfLine, restartStopsLine } from "./update-restart.ts";
import "./styles/restarting.css";

/** The most bots the screen shows: enough to recognise, never a list. */
const SHOWN = 7;

/** Whether a bot is at work now: one of its conversations runs. */
export function isWorking(tasks: ClawtrateState["tasksByBot"][string] | undefined) {
  return tasks?.some((task) => task.status === "running") ?? false;
}

export function Restarting({
  state,
  platform,
}: {
  state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot" | "botHomes">;
  /** The system Clawtrate runs on, where its host names it. */
  platform?: string | undefined;
}) {
  const line = keepWorkingLine(state);
  const stops = restartStopsLine(state);
  const opensItself = opensItselfLine(platform);
  return (
    <div className="restarting" data-testid="restarting" role="status">
      {state.bots.length > 0 && (
        <div className="restarting-bots">
          {state.bots.slice(0, SHOWN).map((bot, index) => (
            <span key={bot.id} className="restarting-bot" style={{ "--i": index } as CSSProperties}>
              <Presence
                bot={bot}
                state={isWorking(state.tasksByBot[bot.id]) ? "working" : "idle"}
              />
            </span>
          ))}
        </div>
      )}
      {line && <p>{line}</p>}
      {stops && <p>{stops}</p>}
      {opensItself && <p>{opensItself}</p>}
    </div>
  );
}
