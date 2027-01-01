// A skill the bot made or changed in a turn, as a finished Clawtrate tool row: the mark, "Learned a
// skill: <name>" or "Updated the skill <name>", and Undo. Undo archives on the engine; once the
// record says so, the row says what it did, on every device. The words are the phone's too
// (`skillLineWords`).
import { gatewayStamp, refusedUndoUnfinished, type EngineLine } from "@clawtrate/core";
import { useState } from "react";
import { ClawtrateMark } from "../actions/ClawtrateMark.tsx";
import "../actions/actions.css";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { skillLineWords } from "../engine-lines.ts";
import { canChangeBots, skillLineShows, UNDO, UNDO_REFUSED, type LineUndo } from "./line-words.ts";

export function SkillLine({
  line,
  row = false,
}: {
  line: Extract<EngineLine, { kind: "skill-learned" }>;
  /** One of the rows a run's changes open to (`OwnChanges`): no mark, and the same Undo as theirs. */
  row?: boolean;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [pressed, setPressed] = useState<(LineUndo & { changeId: string }) | null>(null);
  const shows = skillLineShows(
    line,
    pressed?.changeId === line.changeId ? pressed : null,
    canChangeBots(state.connection),
  );
  const undo = () => {
    const { changeId } = line;
    setPressed({ changeId, refused: null });
    bridge
      .invoke({
        type: "undoLearnedSkill",
        botId: line.botId,
        changeId,
        stamp: gatewayStamp(state.connection),
      })
      .then(
        () => setPressed(null),
        (error: unknown) =>
          setPressed({
            changeId,
            refused: error instanceof Error ? error.message : String(error),
            again: refusedUndoUnfinished(error),
          }),
      );
  };
  const words = skillLineWords(line, shows.undoing);
  return (
    <div className="event-line tool-fold skill-line" data-single="" data-testid="engine-line">
      {!row && <ClawtrateMark hidden />}
      <span className="run-single" role="status">
        {words}
        {shows.refused !== null && ` · ${UNDO_REFUSED} ${shows.refused}`}
      </span>
      {shows.undo && (
        <button
          type="button"
          {...(row ? { className: "button", "data-size": "sm" } : { className: "tool-pill" })}
          aria-label={`${UNDO}: ${words}`}
          onClick={undo}
        >
          {UNDO}
        </button>
      )}
    </div>
  );
}
