// A bot's "Messages from other bots" row, on the engine: the three choices, and under "Every bot
// except…" a switch for each of the person's other bots, off for one left out.

import type { Bot, BotClosedTo } from "@clawtrate/core";
import { useState } from "react";
import { FastSwitch } from "./FastModeSwitch.tsx";
import {
  BOT_MESSAGES_CHOICES,
  BOT_MESSAGES_LABEL,
  botMessagesLine,
  useBotMessages,
  type BotMessages,
} from "./bot-messages.ts";

export function BotMessagesRow({
  bot,
  others,
  admin,
  save,
}: {
  bot: Bot;
  others: readonly Bot[];
  admin: boolean;
  save: (closedTo: BotClosedTo | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  // The engine's sentence when it refused, in the grey line's place until the next change.
  const [error, setError] = useState<string | null>(null);
  const { who, canMessage, choose, switchBot } = useBotMessages(bot, others, (closedTo) => {
    setError(null);
    setBusy(true);
    save(closedTo)
      .catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure)),
      )
      .finally(() => setBusy(false));
  });
  return (
    <>
      <div className="facts b-notify b-fast" data-testid="bot-messages">
        <div>
          <span className="b-fast-text">
            <span id="bot-messages-label">{BOT_MESSAGES_LABEL}</span>
            <span className="b-fast-line" id="bot-messages-line" data-testid="bot-messages-line">
              {error ?? botMessagesLine(who, bot.name)}
            </span>
          </span>
          <select
            className="b-select"
            aria-labelledby="bot-messages-label"
            aria-describedby="bot-messages-line"
            value={who}
            disabled={!admin || busy}
            onChange={(event) => choose(event.target.value as BotMessages)}
          >
            {BOT_MESSAGES_CHOICES.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {who === "except" &&
        others.map((other) => (
          <FastSwitch
            key={other.id}
            id={`bot-messages-${other.id}`}
            testId="bot-messages-bot"
            label={other.name}
            on={canMessage(other.id)}
            line={null}
            disabled={!admin || busy}
            onSwitch={(on) => switchBot(other.id, on)}
          />
        ))}
    </>
  );
}
