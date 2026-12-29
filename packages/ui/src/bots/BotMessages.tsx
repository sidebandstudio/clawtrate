// A bot's "Messages from other bots" row, on the engine: the three choices, and under "Every bot
// except…" a switch for each of the person's other bots, off for one left out.

import type { Bot, BotClosedTo } from "@clawtrate/core";
import { useState } from "react";
import { FastSwitch } from "./FastModeSwitch.tsx";
import { Select } from "./parts.tsx";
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
            <span>{BOT_MESSAGES_LABEL}</span>
            <span
              // Another element than the grey line's: one that only changes its role isn't read.
              key={error === null ? "line" : "refused"}
              className="b-fast-line"
              id="bot-messages-line"
              role={error === null ? undefined : "alert"}
              data-testid="bot-messages-line"
            >
              {error ?? botMessagesLine(who, bot.name)}
            </span>
          </span>
          <Select
            label={BOT_MESSAGES_LABEL}
            labelShown={false}
            describedBy="bot-messages-line"
            value={who}
            choices={BOT_MESSAGES_CHOICES.map(({ id, name }) => ({ value: id, label: name }))}
            disabled={!admin || busy}
            onChoose={(value) => choose(value as BotMessages)}
          />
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
