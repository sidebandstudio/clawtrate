// A bot's "Ask before changes" switch, on the engine: on exactly while the bot's record says it
// asks first ("ask"), off ("full") by default. A press writes the one value pressed.

import { useState } from "react";
import { FastSwitch } from "./FastModeSwitch.tsx";
import { ASK_FIRST_LABEL, askFirstLine } from "./words.ts";

export function BotAskFirst({
  name,
  permissions,
  admin,
  cant = null,
  without = null,
  changed,
  save,
}: {
  name: string;
  /** As the bot's record has it; a bot whose record names none never asks. */
  permissions: "full" | "ask" | undefined;
  admin: boolean;
  /** Why this bot can't ask as its program is now, in place of what the switch does. */
  cant?: string | null;
  /** What the bot works without while it asks, after what the switch does. */
  without?: string | null;
  /** Who last changed it, after what it does. */
  changed: string | null;
  save: (permissions: "full" | "ask") => Promise<void>;
}) {
  // While a press goes, the switch shows what was chosen; then what the record has.
  const [going, setGoing] = useState<boolean | null>(null);
  // The engine's sentence when it refused, in the grey line's place until the next press.
  const [error, setError] = useState<string | null>(null);
  return (
    <FastSwitch
      id="bot-ask-first"
      testId="bot-ask-first"
      label={ASK_FIRST_LABEL}
      on={going ?? permissions === "ask"}
      line={
        error ??
        [
          cant ?? askFirstLine(name),
          ...(without === null || cant !== null || going === false ? [] : [without]),
          ...(changed === null ? [] : [`${changed}.`]),
        ].join(" ")
      }
      disabled={!admin || going !== null}
      onSwitch={(next) => {
        setError(null);
        setGoing(next);
        save(next ? "ask" : "full").then(
          () => setGoing(null),
          (failure: unknown) => {
            setGoing(null);
            setError(failure instanceof Error ? failure.message : String(failure));
          },
        );
      }}
    />
  );
}
