// The Main Bot's conversation after it asked for a new bot (#1444, F-628): one line, "Made <Bot>"
// with Open and Undo, or why no bot was made. Open goes to the new bot, whose conversation says it
// hasn't been asked to set itself up yet; Undo removes that bot while nobody has written to it.

import {
  mainBotOf,
  newBotLineWords,
  setupMessage,
  undoOffered,
  type Bot,
  type ClawtrateState,
  type NewBotLine,
} from "@clawtrate/core";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { requestSetupAsk } from "./setup-ask.ts";

export const OPEN = "Open";
export const UNDO = "Undo";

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
            {newBotLineWords(line, mainBotOf(state.bots)?.name ?? null)}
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
