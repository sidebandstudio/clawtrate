// A bot's "Ask before changes" switch, on the engine: on exactly while the bot's record says it
// asks first ("ask"), off ("full") by default. A press writes the one value pressed.

import { useState } from "react";
import { FastSwitch } from "./FastModeSwitch.tsx";
import {
  APPS_UNASKED,
  ASK_FIRST_LABEL,
  askFirstLine,
  neverAsksLine,
  ruleAsksLine,
} from "./words.ts";

const NEXT_RUN = "A change here applies from the next run.";
const STOP = "To end a run, open its chat and press Stop.";

export function BotAskFirst({
  name,
  agent,
  permissions,
  running = false,
  admin,
  cant = null,
  notYet = null,
  without = null,
  ruled = false,
  apps = false,
  changed,
  save,
}: {
  name: string;
  /** The agent it runs on, once that is known: which commands it asks about differs. */
  agent: string | null;
  /** As the bot's record has it; a bot whose record names none never asks. */
  permissions: "full" | "ask" | undefined;
  running?: boolean;
  admin: boolean;
  /** Why this bot can't ask as its program is now, in place of what the switch does. */
  cant?: string | null;
  /** That its agent can't ask where the bot works yet: then it can be turned off, never on. */
  notYet?: string | null;
  /** What the bot works without while it asks, after what the switch does. */
  without?: string | null;
  /** It has a rule to ask: off, the line says that the rule still counts. */
  ruled?: boolean;
  /** It changes entries in its apps with no card, and who reads this can undo that. */
  apps?: boolean;
  /** Who last changed it, after what it does. */
  changed: string | null;
  save: (permissions: "full" | "ask") => Promise<void>;
}) {
  // While a press goes, the switch shows what was chosen; then what the record has.
  const [going, setGoing] = useState<boolean | null>(null);
  // The engine's sentence when it refused, in the grey line's place until the next press.
  const [error, setError] = useState<string | null>(null);
  const on = going ?? permissions === "ask";
  const free = ruled && !on;
  const unavailable = notYet ?? cant;
  const meaning = on ? askFirstLine(name, agent) : free ? ruleAsksLine(name) : neverAsksLine(name);
  const limits = on && without ? `\n${without}` : "";
  return (
    <FastSwitch
      id="bot-ask-first"
      testId="bot-ask-first"
      label={ASK_FIRST_LABEL}
      on={on}
      line={
        error ??
        [
          unavailable ?? `${meaning} ${NEXT_RUN}${limits}`,
          ...(apps && on && unavailable === null ? [APPS_UNASKED] : []),
          ...(running && unavailable === null ? [STOP] : []),
          ...(changed === null ? [] : [`${changed}.`]),
        ].join(" ")
      }
      disabled={!admin || going !== null || (notYet !== null && permissions !== "ask")}
      refused={error !== null}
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
