// A bot's "Who can ask this bot" row, on the engine: the three choices, and under "Chosen bots" a
// switch for each of the person's other bots. What shows is the bot's record; a change writes it.

import type { Bot, BotClosedTo } from "@clawtrate/core";
import { useState } from "react";
import { FastSwitch } from "./FastModeSwitch.tsx";
import {
  closedToFor,
  WHO_CAN_ASK,
  WHO_CAN_ASK_LABEL,
  whoCanAsk,
  whoCanAskLine,
  type WhoCanAsk,
} from "./who-can-ask.ts";

export function WhoCanAskRow({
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
  const { who, chosen } = whoCanAsk(bot, others);
  const write = (next: WhoCanAsk, picked: readonly string[]) => {
    setError(null);
    setBusy(true);
    save(closedToFor(next, picked))
      .catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <>
      <div className="facts b-notify b-fast" data-testid="who-can-ask">
        <div>
          <span className="b-fast-text">
            <span id="who-can-ask-label">{WHO_CAN_ASK_LABEL}</span>
            <span className="b-fast-line" id="who-can-ask-line" data-testid="who-can-ask-line">
              {error ?? whoCanAskLine(who, bot.name)}
            </span>
          </span>
          <select
            className="b-select"
            aria-labelledby="who-can-ask-label"
            aria-describedby="who-can-ask-line"
            value={who}
            disabled={!admin || busy}
            onChange={(event) => write(event.target.value as WhoCanAsk, chosen)}
          >
            {WHO_CAN_ASK.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {who === "chosen" &&
        others.map((other) => {
          const on = chosen.includes(other.id);
          return (
            <FastSwitch
              key={other.id}
              id={`who-can-ask-${other.id}`}
              testId="who-can-ask-bot"
              label={other.name}
              on={on}
              line={null}
              disabled={!admin || busy}
              onSwitch={(next) =>
                write(
                  "chosen",
                  next ? [...chosen, other.id] : chosen.filter((id) => id !== other.id),
                )
              }
            />
          );
        })}
    </>
  );
}
