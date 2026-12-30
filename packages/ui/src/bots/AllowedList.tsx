// What a bot does without asking, as a list of rows with when each was allowed and Remove: on its
// Rules page, and for every bot in Settings › Allowed without asking.

import type { AllowedAction, Bot } from "@clawtrate/core";
import { ruledOut } from "@clawtrate/engine/wire";
import { useClawtrateSelector } from "../bridge.tsx";
import { listDay, machineName } from "../format.ts";
import { allowedOnlyOn, allowedRow, keptRuleRow } from "./rule-words.ts";

/** Said where the engine's record can't say when an action was allowed. */
const EARLIER = "Earlier";

/** A key for each row by its text, and by how many above it have the same. */
function rowKeys(texts: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return texts.map((text) => {
    const before = seen.get(text) ?? 0;
    seen.set(text, before + 1);
    return `${before} ${text}`;
  });
}

export function AllowedList({
  bot,
  label,
  className,
  testId,
  off,
  onRemove,
  asks,
  mac,
  from,
}: {
  bot: Pick<Bot, "allowed" | "allowedAt" | "rules" | "worksOn">;
  label: string;
  className: string;
  testId: string;
  off: boolean;
  onRemove: (action: AllowedAction) => void;
  asks?: boolean;
  /** With the computer among them: its row's words, and what takes it away, for who may. */
  mac?: { title: string; off: boolean; onRemove?: () => void } | undefined;
  /** The bot's name, for Remove's label on a page with several bots' lists. */
  from?: string;
}) {
  const machines = useClawtrateSelector((state) => state.workMachines);
  const home = useClawtrateSelector((state) => machineName(state.connection));
  const allowed = bot.allowed ?? [];
  const showComputer =
    bot.worksOn !== undefined || allowed.some((action) => action.on !== undefined);
  // Two can read the same once this device's own credential is hidden in them.
  const keys = rowKeys(allowed.map((action) => JSON.stringify(action)));
  const remove = from === undefined ? "Remove" : `Remove from ${from}:`;
  return (
    <ul className={className} aria-label={label} data-testid={testId}>
      {mac && (
        <li className="b-row">
          <span className="b-row-main">
            <span>{mac.title}</span>
          </span>
          {mac.onRemove && (
            <Remove label={`${remove} ${mac.title}`} off={mac.off} onRemove={mac.onRemove} />
          )}
        </li>
      )}
      {allowed.map((action, index) => {
        const row = allowedRow(action);
        const again = asks && action.kind === "tool" && action.tool === "Read";
        const at = bot.allowedAt?.[index];
        const blocked = ruledOut(bot.rules, action);
        const { on } = action;
        const only = !showComputer
          ? undefined
          : allowedOnlyOn(
              on === undefined ? home : machines?.find((machine) => machine.id === on)?.name,
            );
        return (
          <li key={keys[index]} className="b-row">
            <span className="b-row-main">
              <span>{row.title}</span>
              {again ? (
                <small>Ask again removes this permission. Other permissions stay.</small>
              ) : (
                <small className="b-allowed-call">{row.detail}</small>
              )}
              {only !== undefined && <small>{only}</small>}
              {action.kind === "file_change" && blocked && (
                <small>
                  {bot.rules?.writeOnly !== undefined
                    ? "This answer doesn’t apply while Only these files is on."
                    : "This answer doesn’t apply while a file tool is turned off."}
                </small>
              )}
            </span>
            {(blocked || bot.allowedAt) && (
              <span className="b-allowed-at">
                {blocked ? "Blocked by a rule" : at == null ? EARLIER : listDay(at)}
              </span>
            )}
            <Remove
              again={!!again}
              label={
                again
                  ? `Ask again before reading files${from ? " for " + from : ""}${only ? " (" + only + ")" : ""}`
                  : `${remove} ${row.title}: ${row.detail}${only === undefined ? "" : ` (${only})`}`
              }
              off={off}
              onRemove={() => onRemove(action)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** What a bot's program kept in the bot's folder (`KeptRules`), under the line `labelledBy` names. */
export function KeptList({
  rules,
  labelledBy,
  from,
  onRemove,
}: {
  rules: readonly string[];
  labelledBy: string;
  from: string;
  onRemove: (index: number) => void;
}) {
  // The file may hold the same one twice.
  const keys = rowKeys(rules);
  return (
    <ul className="facts settings-card b-rules" aria-labelledby={labelledBy}>
      {rules.map((rule, index) => {
        const row = keptRuleRow(rule);
        return (
          <li key={keys[index]} className="b-row">
            <span className="b-row-main">
              <span>{row.title}</span>
              <small className="b-allowed-call">{row.detail}</small>
            </span>
            <Remove
              label={`Remove from ${from}: ${row.title}: ${row.detail}`}
              off={false}
              onRemove={() => onRemove(index)}
            />
          </li>
        );
      })}
    </ul>
  );
}

function Remove({
  label,
  off,
  onRemove,
  again,
}: {
  label: string;
  off: boolean;
  onRemove: () => void;
  again?: boolean;
}) {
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
      {again ? "Ask again" : "Remove"}
    </button>
  );
}
