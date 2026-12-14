// The window in the seconds before Clawtrate closes to update: the person's own bots, the ones
// at work still moving, and the line that says they go on (update-restart.ts decides it).

import type { ClawtrateState } from "@clawtrate/core";
import type { CSSProperties } from "react";
import { Presence } from "./Avatar.tsx";
import { keepWorkingLine } from "./update-restart.ts";
import "./styles/restarting.css";

/** The most bots the screen shows: enough to recognise, never a list. */
const SHOWN = 7;

/** Whether a bot is at work now: one of its conversations runs. */
export function isWorking(tasks: ClawtrateState["tasksByBot"][string] | undefined) {
  return tasks?.some((task) => task.status === "running") ?? false;
}

export function Restarting({ state }: { state: Pick<ClawtrateState, "bots" | "tasksByBot"> }) {
  const line = keepWorkingLine();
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
    </div>
  );
}
