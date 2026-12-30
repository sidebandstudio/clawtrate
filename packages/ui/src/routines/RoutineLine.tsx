// On the engine, a bot's own change to its routine, in place in its task: what it did, in the words
// `routineLineParts` gives every screen, with Undo, as its own rename's line has it. Undo goes while
// it runs, and the line says what it did once the record says it is undone, on every device. A
// refusal is said after the line, and Undo goes, but beside one that says what to delete first:
// both go once the routine is no longer kept.
// Undo is offered on the routine's last line in the conversation alone, and on a removed routine's
// only while it is kept. What another person's routine says is only theirs to put back.
import { gatewayStamp, refusedUndoBlocked, type EngineLine } from "@clawtrate/core";
import { useContext, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  canChangeBots,
  lastRoutineLine,
  routineLineShows,
  UNDO,
  UNDO_REFUSED,
  type LineUndo,
} from "../bots/line-words.ts";
import { CardEnvContext, useMinuteClock } from "../cards/context.tsx";
import { routineLineParts, routineLineWords } from "../engine-lines.ts";

export function RoutineLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "routine-changed" }>;
  bot: string;
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
  const now = useMinuteClock();
  const othersChat = useContext(CardEnvContext)?.othersChat === true;
  const routine = state.routines.routines.find((each) => each.id === line.checkInId);
  // Routines can know of a newer edit made outside this chat. Only compare on this connection.
  const superseded =
    state.routines.status === "loaded" &&
    state.routines.listedOn === state.connection.hello &&
    routine?.change !== undefined &&
    line.changeId !== undefined &&
    routine.change !== line.changeId;
  const theirs = routine === undefined ? othersChat : routine.cantReword === true;
  // What this view's Undo of this line came to: running, or refused in the engine's words. It
  // stays running until the line says it is undone.
  const [pressed, setPressed] = useState<(LineUndo & { messageId: string }) | null>(null);
  const shows = routineLineShows(
    line,
    pressed?.messageId === line.messageId ? pressed : null,
    now,
    canChangeBots(state.connection) && !(line.change === "message" && theirs),
    !superseded && lastRoutineLine(state.transcripts, line),
  );
  const { before, name, after } = routineLineParts(line, bot, shows.undoing);
  const undo = () => {
    const { messageId } = line;
    setPressed({ messageId, refused: null });
    bridge
      .invoke({
        type: "undoRoutineChange",
        messageId,
        stamp: gatewayStamp(state.connection),
      })
      .catch((error: unknown) =>
        setPressed({
          messageId,
          refused: error instanceof Error ? error.message : String(error),
          again: refusedUndoBlocked(error),
          at: Date.now(),
        }),
      );
  };
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={`The routine ${line.name}`}
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {before}
        <bdi className="name-line-name">{name}</bdi>
        {after}
        {shows.refused !== null && (
          <span>
            {` ${UNDO_REFUSED} `}
            {shows.refused}
          </span>
        )}
      </p>
      {shows.undo && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`${UNDO}: ${routineLineWords(line, bot)}`}
            onClick={undo}
          >
            {UNDO}
          </button>
        </div>
      )}
    </section>
  );
}
