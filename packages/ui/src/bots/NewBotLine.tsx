// A bot's main conversation after it asked for a new bot (#1444, F-628): one line, "Made <Bot>"
// with Open and Undo, or why no bot was made. Open goes to the new bot, whose conversation says it
// hasn't been asked to set itself up yet; Undo removes that bot while nobody has written to it.

import {
  botMainConversationKey,
  gatewayStamp,
  newBotLineWords,
  setupMessage,
  undoOffered,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineLine,
  type NewBotLine,
} from "@clawtrate/core";
import { useContext, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { OpenTaskContext, type OpenTask } from "../cards/context.tsx";
import { ChatOrigin } from "../chat-origin.ts";
import { engineLineWords } from "../engine-lines.ts";
import { CloseIcon } from "../icons.tsx";
import { canChangeBots, madeLineShows, OPEN, UNDO } from "./line-words.ts";
import { QUIET_SETUP_ASK, requestSetupAsk, type SetupAsk } from "./setup-ask.ts";

export { OPEN, UNDO };

/** The lines of this Main Bot on this gateway, oldest first. */
export const linesFor = (
  state: Pick<ClawtrateState, "botRequests" | "connection">,
  botId: string,
): NewBotLine[] =>
  (state.botRequests ?? []).filter(
    (line) => line.botId === botId && line.stamp.gatewayId === state.connection.gatewayId,
  );

export function NewBotLines({ bot }: { bot: Bot }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const lines = linesFor(state, bot.id);
  if (lines.length === 0) return null;
  return (
    <div className="c-composer-notes">
      {lines.map((line) => (
        <section
          key={line.run}
          className="c-composer-note name-line"
          data-tone={line.status === "refused" ? "warn" : "neutral"}
          aria-label={`A new bot from ${bot.name}`}
          data-testid="new-bot-line"
        >
          <p className="name-line-words" role="status">
            {newBotLineWords(line)}
            {line.error && <span>. {line.error}</span>}
          </p>
          <div className="name-line-actions">
            {line.status === "made" && line.made && (
              <button
                type="button"
                className="button"
                data-size="sm"
                // Its conversation opens on "hasn't been asked yet", with the button to ask.
                onClick={() =>
                  requestSetupAsk({
                    botId: line.made!,
                    text: setupMessage(line.job),
                    stamp: null,
                    state: "unasked",
                  })
                }
              >
                {OPEN}
              </button>
            )}
            {undoOffered(line, state) && (
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() =>
                  void bridge
                    .invoke({ type: "undoNewBot", run: line.run, stamp: line.stamp })
                    .catch(() => {})
                }
              >
                {UNDO}
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label="Close"
              onClick={() =>
                void bridge.invoke({ type: "dismissNewBot", run: line.run }).catch(() => {})
              }
            >
              <CloseIcon />
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * On the engine, Open: the new bot's main conversation, offering to ask it to set up, with the
 * whole job read from the bot (its "What it's for") shown before the press, never the line's cut
 * one. With no job read, the conversation opens with nothing offered.
 */
export async function openMadeBot(
  bridge: Pick<ClawtrateBridge, "invoke">,
  botId: string,
  mainKey: string,
  openTask: OpenTask | null,
  stillHere: () => boolean,
): Promise<void> {
  const job = await bridge.invoke({ type: "readBotJob", botId }).then(
    (read) => read.job,
    () => null,
  );
  if (!stillHere()) return;
  const ask: SetupAsk | null =
    job === null || job.trim() === ""
      ? null
      : { botId, text: QUIET_SETUP_ASK, stamp: null, state: "unasked", job };
  if (ask && requestSetupAsk(ask)) return;
  openTask?.(botId, mainKey);
}

/**
 * On the engine, the line in the maker's task, in place: "<Maker> made <New bot>.", the job it was
 * given in grey under it, then Open and Undo. It is part of the task's record, so it has no Close.
 * Undo goes while it runs; the record's `undone` says the bot was removed, on every device. A
 * refusal says the engine's words after the line, and Undo goes; a removal that failed keeps it.
 */
export function MadeLine({
  line,
  maker,
}: {
  line: Extract<EngineLine, { kind: "bot-made" }>;
  maker: string;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const openTask = useContext(OpenTaskContext);
  const captureChat = useContext(ChatOrigin);
  const { connection } = state;
  // What this view's Undo of this line came to: running, or refused in the engine's words.
  const [pressed, setPressed] = useState<{ makeId: string; refused: string | null } | null>(null);
  const shows = madeLineShows(
    line,
    pressed?.makeId === line.makeId ? pressed : null,
    state.bots,
    canChangeBots(connection),
  );
  const { removing, refused } = shows;
  const undo = () => {
    setPressed({ makeId: line.makeId, refused: null });
    bridge.invoke({ type: "undoNewBot", run: line.makeId, stamp: gatewayStamp(connection) }).then(
      () => setPressed(null),
      (error: unknown) =>
        setPressed({
          makeId: line.makeId,
          refused: error instanceof Error ? error.message : String(error),
        }),
    );
  };
  const open = () => {
    const key = botMainConversationKey(line.botId, state.tasksByBot[line.botId]);
    // A copy is set up as the bot it is a copy of: nothing to ask it first, as after Duplicate.
    if (line.copyOf !== undefined) openTask?.(line.botId, key);
    else void openMadeBot(bridge, line.botId, key, openTask, captureChat());
  };
  const words = engineLineWords(line, maker, removing)?.before;
  return (
    <section
      className="c-composer-note name-line engine-note made-line"
      data-tone="neutral"
      aria-label={`A new bot from ${maker}`}
      data-testid="engine-line"
    >
      <div className="name-line-words">
        <p role="status">
          {words}
          {refused !== null && <span> {refused}</span>}
        </p>
        {shows.job && (
          <p className="made-line-job">
            {line.job}
            {line.jobCut ? "…" : ""}
          </p>
        )}
      </div>
      {(shows.open || shows.undo) && (
        <div className="name-line-actions">
          {shows.open && (
            <button type="button" className="button" data-size="sm" onClick={open}>
              {OPEN}
            </button>
          )}
          {shows.undo && (
            <button type="button" className="button" data-size="sm" onClick={undo}>
              {UNDO}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
