// On the engine, where a reply would be when the bot's subscription's usage limit stopped it: which
// subscription is used up and until when, from the record, and when the bot's agent has another
// that isn't, one press that moves the bot onto it from its next task. Nothing moves by itself.

import type { AccountsState, BotBinding, ConnectionState } from "@clawtrate/core";
import { useState } from "react";
import { useBridge } from "../bridge.tsx";
import { clockTime, fullDate } from "../format.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useNow } from "../usage/parts.tsx";
import {
  agentName,
  carryOnWith,
  ownName,
  RUNS_ON_WORDS as W,
  subscriptionName,
  type usedUpOf,
} from "./runs-on-words.ts";

/** "4:20 PM" today; another day's with its date. */
const untilWords = (until: number, now: number): string =>
  new Date(until).toDateString() === new Date(now).toDateString()
    ? clockTime(until)
    : fullDate(until);

export function UsedUp({
  runId,
  used,
  binding,
  accounts,
  connection,
}: {
  runId: string;
  used: NonNullable<ReturnType<typeof usedUpOf>>;
  binding: BotBinding;
  accounts: AccountsState;
  connection: ConnectionState;
}) {
  const bridge = useBridge();
  const now = useNow();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const other = connection.canAdmin ? carryOnWith(used.account, accounts.accounts) : undefined;
  // One press, one write: the Runs on sheet's move, the bot's model and effort kept.
  const carryOn = async () => {
    if (other === undefined || moving) return;
    setMoving(true);
    setError(null);
    try {
      await bridge.invoke({
        type: "changeBotAccount",
        botId: binding.botId,
        account: other.id,
        provider: other.provider,
        model: binding.model ?? "",
        effort: binding.effort,
        stamp: await screenStamp(bridge, accounts.readOn ?? shownStamp(connection)),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setMoving(false);
    }
  };
  return (
    <div className="card fr-notice" data-testid="used-up" data-run={runId}>
      <p className="fr-name">
        {W.usedUp(subscriptionName(used.account), untilWords(used.until, now))}
      </p>
      {error && (
        <p className="fr-line" role="alert">
          {error}
        </p>
      )}
      {other && (
        <div className="fr-acts">
          <button
            type="button"
            className="button"
            data-size="sm"
            data-variant="primary"
            data-testid="carry-on"
            disabled={moving}
            onClick={() => void carryOn()}
          >
            {W.carryOn(ownName(other) ?? agentName(other))}
          </button>
        </div>
      )}
    </div>
  );
}
