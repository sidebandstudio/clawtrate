// What a bot does without asking, as a list of rows with when each was allowed and Remove: on its
// Rules page, and for every bot in Settings › Allowed without asking.

import type { AllowedAction, Bot } from "@clawtrate/core";
import { listDay } from "../format.ts";
import { allowedRow } from "./rule-words.ts";

/** Said where the engine's record can't say when an action was allowed. */
const EARLIER = "Earlier";

export function AllowedList({
  bot,
  label,
  className,
  testId,
  off,
  onRemove,
  mac,
  from,
}: {
  bot: Pick<Bot, "allowed" | "allowedAt">;
  label: string;
  className: string;
  testId: string;
  off: boolean;
  onRemove: (action: AllowedAction) => void;
  /** With the computer among them: its row's words, and what takes it away. */
  mac?: { title: string; off: boolean; onRemove: () => void } | undefined;
  /** The bot's name, for Remove's label on a page with several bots' lists. */
  from?: string;
}) {
  const remove = from === undefined ? "Remove" : `Remove from ${from}:`;
  return (
    <ul className={className} aria-label={label} data-testid={testId}>
      {mac && (
        <li className="b-row">
          <span className="b-row-main">
            <span>{mac.title}</span>
          </span>
          <Remove label={`${remove} ${mac.title}`} off={mac.off} onRemove={mac.onRemove} />
        </li>
      )}
      {(bot.allowed ?? []).map((action, index) => {
        const row = allowedRow(action);
        const at = bot.allowedAt?.[index];
        return (
          <li key={JSON.stringify(action)} className="b-row">
            <span className="b-row-main">
              <span>{row.title}</span>
              <small className="b-allowed-call">{row.detail}</small>
            </span>
            {bot.allowedAt && (
              <span className="b-allowed-at">{at == null ? EARLIER : listDay(at)}</span>
            )}
            <Remove
              label={`${remove} ${row.title}: ${row.detail}`}
              off={off}
              onRemove={() => onRemove(action)}
            />
          </li>
        );
      })}
    </ul>
  );
}

function Remove({ label, off, onRemove }: { label: string; off: boolean; onRemove: () => void }) {
  return (
    <button
      type="button"
      className="button"
      data-variant="quiet"
      data-size="sm"
      aria-label={label}
      disabled={off}
      onClick={onRemove}
    >
      Remove
    </button>
  );
}
