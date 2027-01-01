// On the engine, a routine the task's bot scheduled, in place in its chat (#6711): when it runs, in the
// words Routines has, opening to what was saved then. That is a receipt and never changes: what holds
// now, once the routine was changed, is said apart from it. Only its id says which routine it is, so
// the link opens that one, whatever it is called now, and goes once Routines doesn't have it.
import { CLOCK_HOURS, validTimeZone, type RoutineMade } from "@clawtrate/core";
import { useContext, useEffect, useSyncExternalStore } from "react";
import { useClawtrateSelector } from "../bridge.tsx";
import { BriefShellContext } from "../brief/BriefReply.tsx";
import { CUT_WORDS } from "../message-words.ts";
import { OwnLine } from "../OwnLine.tsx";
import { useWholeReadsContext } from "../whole-text.tsx";
import { routineZone, viewerZone } from "./schedule.ts";
import { scheduleLine } from "./words.ts";

/** "Jan 1, 1970 at 8:15 AM", in `timeZone`. */
const dated = (ms: number, timeZone: string): string => {
  const part = (more: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone, ...more }).format(ms);
  const day = part({ month: "short", day: "numeric", year: "numeric" });
  return `${day} at ${part({ hour: "numeric", minute: "2-digit", ...CLOCK_HOURS })}`;
};

const noSubscribe = () => () => {};
const noVersion = () => 0;

/**
 * What it is sent at each run. A long one's line keeps the start: opening it reads the rest, once,
 * and until that is there it says so and offers it again.
 */
function Instructions({ line, itemId }: { line: RoutineMade; itemId: string }) {
  const reads = useWholeReadsContext();
  const version = reads?.version ?? noVersion;
  useSyncExternalStore(reads?.subscribe ?? noSubscribe, version, version);
  const read = line.textCut ? reads?.get(itemId) : undefined;
  const whole = read?.status === "read" ? read.item.routineMade : undefined;
  const ask = () => {
    if (!reads) return;
    reads.holdPlace();
    void reads.read(itemId).catch(() => {});
  };
  useEffect(() => {
    if (line.textCut && !whole) ask();
    // Once as it opens: a read let go for newer ones is asked again by its button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!line.textCut || whole) return <p className="skill-note-text">{(whole ?? line).text}</p>;
  return (
    <>
      <p className="skill-note-text">{`${line.text}…`}</p>
      {read?.status !== "reading" && (
        <p className="msg-caption cut-notice" data-testid="cut-notice">
          <span>Only the start of its instructions is shown.</span>
          {read?.status === "failed" && (
            <span role="status">{`${CUT_WORDS.readFailed} ${read.reason}`}</span>
          )}
          {reads && (
            <button type="button" className="unfold" onClick={ask}>
              {CUT_WORDS.showAll}
            </button>
          )}
        </p>
      )}
    </>
  );
}

/** `itemId`: the chat's item it is on, which its whole instructions are read by. */
export function RoutineMadeLine({ line, itemId }: { line: RoutineMade; itemId: string }) {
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
              <Instructions line={line} itemId={itemId} />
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
