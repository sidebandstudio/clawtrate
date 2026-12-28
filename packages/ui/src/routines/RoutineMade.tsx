// On the engine, a routine the task's bot scheduled, in place in its chat (#6711): when it runs, in the
// words Routines has, opening to what was saved then. That is a receipt and never changes: what holds
// now, once the routine was changed, is said apart from it. Only its id says which routine it is, so
// the link opens that one, whatever it is called now, and goes once Routines doesn't have it.
import { validTimeZone, type RoutineMade } from "@clawtrate/core";
import { useContext } from "react";
import { useClawtrateSelector } from "../bridge.tsx";
import { BriefShellContext } from "../brief/BriefReply.tsx";
import { OwnLine } from "../OwnLine.tsx";
import { routineZone, viewerZone } from "./schedule.ts";
import { scheduleLine } from "./words.ts";

/** "Jan 1, 1970 at 8:15 AM", in `timeZone`. */
const dated = (ms: number, timeZone: string): string => {
  const part = (more: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone, ...more }).format(ms);
  const day = part({ month: "short", day: "numeric", year: "numeric" });
  return `${day} at ${part({ hour: "numeric", minute: "2-digit" })}`;
};

export function RoutineMadeLine({ line }: { line: RoutineMade }) {
  const shell = useContext(BriefShellContext);
  const routines = useClawtrateSelector((state) => state.routines);
  const routine = routines.routines.find((each) => each.id === line.routineId);
  const saved = scheduleLine(line).text;
  // The list has every routine there is: one it lacks isn't in Routines.
  const gone = routine === undefined && routines.status === "loaded" && routines.omitted === 0;
  // A one-time routine is off once it ran: nobody paused it.
  const paused = routine?.enabled === false && routine.schedule.kind !== "at";
  const renamed = routine !== undefined && routine.name !== line.name;
  const runs = routine && scheduleLine(routine).text;
  const now = routine !== undefined && (renamed || paused || runs !== saved);
  const zone = validTimeZone(routineZone(line.schedule) ?? viewerZone());
  // A one-time routine's schedule is its first run.
  const first =
    zone === null || line.firstRunAt === null || line.schedule.kind === "at"
      ? []
      : [`First run: ${dated(line.firstRunAt, zone)}`];
  const facts = [...first, ...(line.newTask ? ["Each run in a new task"] : [])];
  return (
    <OwnLine words={`Scheduled “${line.name}” · ${saved}`} testId="routine-made-line" wraps>
      {(open) =>
        open && (
          <div className="skill-notes">
            <div className="skill-note">
              {facts.length > 0 && <p className="skill-note-text">{facts.join(" · ")}</p>}
              <p className="skill-note-text">{line.text}</p>
              {now && (
                <p className="skill-note-text">
                  {`Now${renamed ? ` “${routine.name}”` : ""}${paused ? `${renamed ? "," : ""} paused` : ""}: ${runs}`}
                </p>
              )}
              {gone && <p className="skill-note-text">It isn't in Routines now.</p>}
              {routine && shell && (
                <p className="action-help">
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => shell.openRoutine({ id: routine.id, botId: routine.botId })}
                  >
                    Open routine
                  </button>
                </p>
              )}
            </div>
          </div>
        )
      }
    </OwnLine>
  );
}
