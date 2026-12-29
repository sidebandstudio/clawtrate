// On the engine, the receipt a bot's `replace_memory` leaves in its conversation, under the run's
// line (#3736): what the item was and who saved that, what the bot set, where it applies and who
// gets it, and Undo while the very item the bot wrote is there. Read from the engine by the call's
// work item (`readMemoryChange`), so on every device one line names a newer edit or a removal
// since, and Undo is not offered over it.

import { gatewayStamp, replacedItem, type MemoryChange, type Run } from "@clawtrate/core";
import { useContext, useEffect, useState } from "react";
import { ActionEnvContext } from "../actions/ActionCards.tsx";
import { useBridge, useBridgeIfAny, useClawtrateSelector } from "../bridge.tsx";
import { noteMemoryChanged } from "./memory-changes.ts";
import { memoryWriterFor } from "./memory-groups.ts";
import { differsLine, receiptLine, receiptTitle, savedLine } from "./receipt-words.ts";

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
  const bridge = useBridgeIfAny();
  if (!bridge || steps.length === 0) return null;
  return (
    <>
      {steps.map((step) => (
        <MemoryReceipt key={step.id} step={step} runId={run.id} />
      ))}
    </>
  );
}

function MemoryReceipt({ step, runId }: { step: Run["steps"][number]; runId: string }) {
  const bridge = useBridge();
  const env = useContext(ActionEnvContext);
  const writer = useClawtrateSelector(memoryWriterFor);
  const state = bridge.getState();
  const item = env ? replacedItem(step, runId, env.taskKey, state) : null;
  const [change, setChange] = useState<MemoryChange | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const botId = item?.botId;
  const turnId = item?.turnId;
  const itemId = item?.itemId;
  const text = item?.text;
  useEffect(() => {
    if (!botId || !turnId || !itemId || text === undefined) return;
    let active = true;
    bridge.invoke({ type: "readMemoryChange", botId, turnId, itemId, text }).then(
      (read) => {
        if (active) setChange(read);
      },
      // Not read, as on an engine before it: the row alone stands.
      () => {},
    );
    return () => {
      active = false;
    };
  }, [bridge, botId, turnId, itemId, text, revision]);
  if (!item || !change) return null;
  const bots = state.bots;
  const bot = bots.find((each) => each.id === item.botId)?.name ?? "";
  const profileBots = bots.filter((each) => each.usesProfile !== false).map((each) => each.name);
  const now = change.state;
  const saved = savedLine(
    change.was,
    (id) => bots.find((each) => each.id === id)?.name ?? null,
    undefined,
    writer,
  );
  const differs = differsLine(change);
  const canUndo = now === "done" && !env?.readOnly && state.connection.canManage === true;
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
        noteMemoryChanged();
      });
  };
  // A record of what the bot did: the old text struck through, with who saved it, then what it
  // set. Undone, the old text stands again and the bot's is struck. A newer edit or a removal is
  // named in the line only.
  const was = { text: change.was.text, saved };
  const values: { label: string; text: string; old: boolean; saved?: string | null }[] =
    now === "undone"
      ? [
          { label: "Now", ...was, old: false },
          { label: "Undone", text: change.text, old: true },
        ]
      : [
          { label: "Before", ...was, old: true },
          { label: now === "done" ? "Now" : `${bot}'s update`, text: change.text, old: false },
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
              {value.saved && <dd className="memory-receipt-saved">{value.saved}</dd>}
            </div>
          ))}
        </dl>
        {/* The same words in another form: what changed instead, quiet. */}
        {differs !== null && <p className="memory-receipt-differs">{differs}</p>}
        {/* One line: the engine's refusal of an Undo takes its place, never beside it. */}
        {refused === null ? (
          <p className="memory-receipt-line" role="status">
            {receiptLine(change, bot, profileBots)}
          </p>
        ) : (
          <p className="memory-receipt-line" role="alert">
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
