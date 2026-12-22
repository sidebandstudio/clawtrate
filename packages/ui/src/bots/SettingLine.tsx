// On the engine, a change a bot made with its Clawtrate tools to what Settings holds, in place in
// its task, drawn as its own rename is (`OwnRenameLine`): a bot moved to another agent,
// subscription or model, with Undo that names what it puts back; a subscription it signed in or
// whose models it read again, which has nothing to undo; a change to its own job, instructions or
// Ask before changes, with Undo; and a change to how hard it thinks or its fast mode turned off,
// with Undo. The words are the shared ones (`engine-lines.ts`), the phone's too.
import { gatewayStamp, refusedUndoUnfinished, type EngineLine } from "@clawtrate/core";
import { useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import {
  runSettingLineWords,
  runsOnLineWords,
  runsOnUndoWords,
  settingJobWords,
  settingLineWords,
  subscriptionLineWords,
} from "../engine-lines.ts";
import {
  canChangeBots,
  levelGone,
  skillLineShows,
  UNDO,
  UNDO_REFUSED,
  type LineUndo,
} from "./line-words.ts";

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

/** A subscription signed in on the page a bot opened, or whose models it read again: nothing to undo. */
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

/**
 * A bot's change to its own settings from its chat (#4094): its job, with the new job in grey under
 * the line, its instructions, or Ask before changes; or how hard it thinks, or its fast mode turned
 * off (#3873). Undo, while this connection may change bots, puts back what was there; once the
 * record says so, the line says what it did, on every device. A refusal is said after the line, and
 * Undo goes; it stays after a failure that may pass. While the bot's model doesn't offer the level
 * Undo would set, Undo isn't there.
 */
export function SettingLine({
  line,
  bot,
}: {
  line: Extract<EngineLine, { kind: "bot-setting-changed" | "run-setting-changed" }>;
  bot: string;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [pressed, setPressed] = useState<(LineUndo & { changeId: string }) | null>(null);
  const shows = skillLineShows(
    line,
    pressed?.changeId === line.changeId ? pressed : null,
    canChangeBots(state.connection) &&
      !(line.kind === "run-setting-changed" && levelGone(line, state.accounts.bindings)),
  );
  const undo = () => {
    const { changeId } = line;
    setPressed({ changeId, refused: null });
    bridge
      .invoke({
        type: line.kind === "run-setting-changed" ? "undoRunSetting" : "undoBotSetting",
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
  const words =
    line.kind === "run-setting-changed"
      ? runSettingLineWords(line, bot, shows.undoing)
      : settingLineWords(line, bot, shows.undoing);
  const job =
    line.kind === "run-setting-changed" || line.undone || shows.undoing
      ? null
      : settingJobWords(line);
  return (
    <section
      className="c-composer-note name-line engine-note made-line"
      data-tone="neutral"
      aria-label={`${bot}'s settings`}
      data-testid="engine-line"
    >
      <div className="name-line-words">
        <p role="status">
          {words}
          {shows.refused !== null && ` ${UNDO_REFUSED} ${shows.refused}`}
        </p>
        {job !== null && <p className="made-line-job">{job}</p>}
      </div>
      {shows.undo && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`${UNDO}: ${words}`}
            onClick={undo}
          >
            {UNDO}
          </button>
        </div>
      )}
    </section>
  );
}
