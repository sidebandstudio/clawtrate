// On the engine, the receipt a bot's `replace_memory` leaves in its conversation, under the run's
// line (#3736): what the item was and what it is now, where it applies and who gets it, and Undo
// while the item still reads what the bot left. Read from the engine (`readMemoryChange`), so it
// says what the item reads now, on every device: a newer edit shows first, and Undo is not offered
// over it.

import { gatewayStamp, replacedItem, type MemoryChange, type Run } from "@clawtrate/core";
import { useContext, useEffect, useState } from "react";
import { ActionEnvContext } from "../actions/ActionCards.tsx";
import { useBridgeIfAny } from "../bridge.tsx";
import { receiptLine, receiptState, receiptTitle } from "./receipt-words.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The receipts of a run's replacements that changed something, in the run's order. */
export function MemoryReceipts({ run }: { run: Run }) {
  const steps = run.steps.filter(
    (step) =>
      step.engineTool === "replace_memory" &&
      step.status === "done" &&
      !!step.engineTitle &&
      step.existed !== true,
  );
  if (steps.length === 0) return null;
  return (
    <>
      {steps.map((step) => (
        <MemoryReceipt key={step.id} step={step} runId={run.id} />
      ))}
    </>
  );
}

function MemoryReceipt({ step, runId }: { step: Run["steps"][number]; runId: string }) {
  const bridge = useBridgeIfAny();
  const env = useContext(ActionEnvContext);
  const state = bridge?.getState?.();
  const item = state && env ? replacedItem(step, runId, env.taskKey, state) : null;
  const [change, setChange] = useState<MemoryChange | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const botId = item?.botId;
  const turnId = item?.turnId;
  const text = item?.text;
  useEffect(() => {
    if (!bridge || botId === undefined || turnId === undefined || text === undefined) return;
    let active = true;
    bridge.invoke({ type: "readMemoryChange", botId, turnId, text }).then(
      (read) => {
        if (active) setChange(read);
      },
      // Not read, as on an engine before it: the row alone stands.
      () => {},
    );
    return () => {
      active = false;
    };
  }, [bridge, botId, turnId, text, revision]);
  if (!bridge || !state || !item || !change) return null;
  const bots = state.bots;
  const bot = bots.find((each) => each.id === item.botId)?.name ?? "";
  const profileBots = bots.filter((each) => each.usesProfile !== false).map((each) => each.name);
  const now = receiptState(change);
  const canUndo = now === "done" && !env?.readOnly && state.connection.canAdmin === true;
  const undo = () => {
    setBusy(true);
    setRefused(null);
    bridge
      .invoke({ type: "undoMemoryChange", ...item, stamp: gatewayStamp(state.connection) })
      .catch((error: unknown) => setRefused(errorText(error)))
      .finally(() => {
        setBusy(false);
        // What it reads now, either way: a refusal names a newer edit, which then shows first.
        setRevision((value) => value + 1);
      });
  };
  // What the item reads now comes first and plain; what it no longer reads is struck through.
  const update = `${bot}'s update`;
  const values: { label: string; text: string; old: boolean }[] =
    now === "done"
      ? [
          { label: "Before", text: change.was.text, old: true },
          { label: "Now", text: change.text, old: false },
        ]
      : now === "undone"
        ? [
            { label: "Now", text: change.was.text, old: false },
            { label: "Undone", text: change.text, old: true },
          ]
        : [
            ...(now === "changed" ? [{ label: "Now", text: change.current!, old: false }] : []),
            { label: update, text: change.text, old: true },
            { label: "Before", text: change.was.text, old: true },
          ];
  return (
    <section
      className="c-composer-note name-line engine-note memory-receipt"
      data-tone="neutral"
      data-state={now}
      data-scope={change.scope}
      aria-label={`A memory ${bot} updated`}
      data-testid="memory-receipt"
    >
      <div className="name-line-words">
        <p className="memory-receipt-title">{receiptTitle(change, bot)}</p>
        <dl className="memory-receipt-values">
          {values.map((value) => (
            <div key={value.label} data-old={value.old || undefined}>
              <dt className="visually-hidden">{value.label}</dt>
              <dd>{value.old ? <s>{value.text}</s> : value.text}</dd>
            </div>
          ))}
        </dl>
        <p className="memory-receipt-line" role="status">
          {receiptLine(change, bot, profileBots)}
        </p>
        {refused !== null && (
          <p role="alert" className="memory-receipt-refused">
            {refused}
          </p>
        )}
      </div>
      {canUndo && (
        <div className="name-line-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`Undo: ${bot} updated ${change.text}`}
            disabled={busy}
            onClick={undo}
          >
            Undo
          </button>
        </div>
      )}
    </section>
  );
}
