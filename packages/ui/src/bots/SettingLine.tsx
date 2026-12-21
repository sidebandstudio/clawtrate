// On the engine, a change a bot made with its Clawtrate tools to what Settings holds, in place in
// its task, drawn as its own rename is (`OwnRenameLine`): a bot moved to another agent,
// subscription or model, with Undo that names what it puts back; and a subscription it signed in
// or whose models it read again, which has nothing to undo. The words are the shared ones
// (`engine-lines.ts`), the phone's too.
import { gatewayStamp, type EngineLine } from "@clawtrate/core";
import { useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { runsOnLineWords, runsOnUndoWords, subscriptionLineWords } from "../engine-lines.ts";
import { canChangeBots, skillLineShows, UNDO_REFUSED, type LineUndo } from "./line-words.ts";

/**
 * A bot's move to another model. Undo is offered while the line isn't undone and this connection
 * may change bots; "Back to …" once the record says it is undone, on every device. A refusal is
 * said after the line, and Undo goes.
 */
export function RunsOnLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "runs-on-changed" }>;
  /** The task's bot. */
  bot: { id: string; name: string };
}) {
  const state = useClawtrateState();
  const bridge = useBridge();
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
        type: "undoRunsOn",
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
          }),
      );
  };
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label={`${line.bot}'s model`}
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {runsOnLineWords(line, bot, shows.undoing)}
        {shows.refused !== null && <span>{` ${UNDO_REFUSED} ${shows.refused}`}</span>}
      </p>
      {shows.undo && (
        <div className="name-line-actions">
          <button type="button" className="button" data-size="sm" onClick={undo}>
            <span>{runsOnUndoWords(line)}</span>
          </button>
        </div>
      )}
    </section>
  );
}

/** A subscription a bot signed in, or whose models it read again: nothing to undo. */
export function SubscriptionLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "subscription-checked" }>;
  bot: string;
}) {
  return (
    <section
      className="c-composer-note name-line engine-note"
      data-tone="neutral"
      aria-label="Subscription"
      data-testid="engine-line"
    >
      <p className="name-line-words" role="status">
        {subscriptionLineWords(line, bot)}
      </p>
    </section>
  );
}
