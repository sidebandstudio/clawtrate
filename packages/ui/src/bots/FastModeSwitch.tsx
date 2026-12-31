// The fast mode switch (core's `fast-mode.ts`): one on a task, in its Details under Model and
// Effort, and one on a bot, under its Model and Effort. Each shows the setting in effect and where
// it comes from, never a speed. The line under the bot's is the one place that says what it costs.

import {
  botFastWords,
  FAST_MODE_LABEL,
  fastModeFailure,
  isFast,
  NO_FAST_MODE,
  noFastModeWords,
  type BotBinding,
  type FastMode,
} from "@clawtrate/core";
import { useState } from "react";

/** One switch row: its name and one grey line on the left, the switch on the right. */
export function FastSwitch({
  id,
  label = FAST_MODE_LABEL,
  on,
  line,
  disabled,
  refused = false,
  testId,
  onSwitch,
}: {
  id: string;
  /** The row's name; fast mode's unless another switch names its own. */
  label?: string;
  on: boolean;
  line: string | null;
  disabled: boolean;
  /** The line says why the last press wasn't taken: a screen reader reads it as it appears. */
  refused?: boolean;
  testId: string;
  onSwitch: (on: boolean) => void;
}) {
  return (
    <div className="facts b-notify b-fast" data-testid={testId}>
      <div>
        <span className="b-fast-text">
          <span id={`${id}-label`}>{label}</span>
          {line && (
            <span
              // Another element than the grey line's: one that only changes its role isn't read.
              key={refused ? "refused" : "line"}
              className="b-fast-line"
              id={`${id}-line`}
              role={refused ? "alert" : undefined}
              data-testid={`${testId}-line`}
            >
              {line}
            </span>
          )}
        </span>
        <button
          type="button"
          className="b-switch"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={line ? `${id}-line` : undefined}
          disabled={disabled}
          data-testid={`${testId}-switch`}
          onClick={() => onSwitch(!on)}
        />
      </div>
    </div>
  );
}

/**
 * A bot's switch: on while the bot's own `fastModeDefault`, else the gateway's default, runs fast.
 * Below admin access it shows the setting and is not offered, as Effort is.
 */
export function BotFastMode({
  binding,
  gatewayDefault,
  admin,
  model,
  lost = null,
  save,
}: {
  binding: Pick<BotBinding, "fast">;
  gatewayDefault: FastMode | null;
  admin: boolean;
  /** The model's name as the model menu shows it. */
  model: string;
  /** Why it doesn't run fast though it is on (`noFastLine`): said in place of what it costs. */
  lost?: string | null;
  save: (on: boolean) => Promise<void>;
}) {
  const own = binding.fast ?? null;
  // While a press goes, the switch shows what was chosen; then what the gateway has.
  const [going, setGoing] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A press refused because the model can't run fast: one line in the switch's place, until the
  // binding next changes.
  const [refusedFor, setRefusedFor] = useState<object | null>(null);
  const on = going ?? isFast(own ?? gatewayDefault);
  if (refusedFor === binding)
    return (
      <p className="b-hint" role="status" data-testid="bot-fast-mode-refused">
        {noFastModeWords(model)}
      </p>
    );
  return (
    <FastSwitch
      id="bot-fast"
      testId="bot-fast-mode"
      on={on}
      line={error ?? lost ?? botFastWords(own, gatewayDefault)}
      disabled={!admin || going !== null}
      refused={error !== null}
      onSwitch={(next) => {
        setError(null);
        setGoing(next);
        save(next).then(
          () => setGoing(null),
          (failure: unknown) => {
            setGoing(null);
            const reason = failure instanceof Error ? failure.message : String(failure);
            if (reason === NO_FAST_MODE) setRefusedFor(binding);
            else setError(fastModeFailure(reason));
          },
        );
      }}
    />
  );
}
