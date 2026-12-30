// At the end of a bot team's chat, for a routine of that chat the engine holds (#6496): that it is
// paused now, and which run that stopped, with the way to its page. The line that said it was
// scheduled stays as it was. By the routine's own chat, never by a name.
import { useContext } from "react";
import { BriefShellContext } from "../brief/BriefReply.tsx";
import { useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { RECOVERY, stoppedRun } from "./recovery-words.ts";
import { teamHold } from "./words.ts";

export function HeldLines({ taskKey }: { taskKey: string }) {
  const { routines } = useClawtrateState();
  const shell = useContext(BriefShellContext);
  const now = useMinuteClock();
  if (routines.status !== "loaded") return null;
  return routines.routines
    .filter((each) => each.sharedSessionKey === taskKey && teamHold(each) !== null)
    .map((routine) => (
      <section
        key={routine.id}
        className="c-composer-note name-line engine-note"
        data-tone="neutral"
        aria-label={RECOVERY.chatLine}
        data-testid="held-line"
      >
        <p className="name-line-words" role="status">
          “<bdi className="name-line-name">{routine.name}</bdi>”{" "}
          {["is paused.", stoppedRun(routine, now)].filter(Boolean).join(" ")}
        </p>
        {shell && (
          <div className="name-line-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-label={`${RECOVERY.why}: ${routine.name}`}
              onClick={() => shell.openRoutine({ id: routine.id, botId: routine.botId })}
            >
              {RECOVERY.why}
            </button>
          </div>
        )}
      </section>
    ));
}
