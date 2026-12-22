// On the engine, the receipt a bot's `replace_memory` leaves in its chat, after the run line
// (#3736), as the Mac's (packages/ui/src/memory/MemoryReceipt.tsx): what the item was and who saved
// that, what the bot set, where it applies and who gets it, and Undo while the very item the bot
// wrote is there. Read from the engine by the call's work item, so a newer edit or a removal since
// is named in its line and Undo is not offered over it.

import { gatewayStamp, replacedItem, type MemoryChange } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import type { MemoryReceiptRow } from "../presentation/endings.ts";
import { MEMORY_WORDS, receiptView } from "../presentation/memory.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

export function MemoryReceipt({ row, taskKey }: { row: MemoryReceiptRow; taskKey: string }) {
  const { send, client, redact } = useRuntime();
  const { c } = useTheme();
  // Read, not followed: a chat opens many rows, and a store holds few listeners.
  const state = client.store.get();
  const item = replacedItem(row.step, row.runId, taskKey, state);
  const [change, setChange] = useState<MemoryChange | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const pressed = useRef(false);
  // Held until the request settles, before `busy` disables the button on the next render.
  const sending = useRef(false);
  const botId = item?.botId;
  const turnId = item?.turnId;
  const itemId = item?.itemId;
  const text = item?.text;
  useEffect(() => {
    if (!botId || !turnId || !itemId || text === undefined) return;
    let active = true;
    send({ type: "readMemoryChange", botId, turnId, itemId, text }).then(
      (read) => {
        if (active) setChange(read);
      },
      // Not read, as on an engine before it: the action's row alone stands.
      () => {},
    );
    return () => {
      active = false;
    };
  }, [send, botId, turnId, itemId, text, revision]);
  const view =
    item && change
      ? receiptView(
          change,
          item.botId,
          state.bots,
          row.writes && state.connection.canManage === true,
        )
      : null;
  // One line: the engine's refusal of an Undo takes its place, never beside it.
  const line = refused ?? (view ? redact(view.line) : null);
  useEffect(() => {
    if (!pressed.current || line === null) return;
    pressed.current = false;
    AccessibilityInfo.announceForAccessibility(line);
  }, [line]);
  if (!item || !view) return null;
  const undo = () => {
    if (sending.current) return;
    sending.current = true;
    pressed.current = true;
    setBusy(true);
    setRefused(null);
    send({ type: "undoMemoryChange", ...item, stamp: gatewayStamp(client.store.get().connection) })
      .then(
        // The engine put it back: that stands, should the read after it fail.
        () => setChange((now) => now && { ...now, state: "undone", current: now.was.text }),
        (error: unknown) =>
          setRefused(redact(error instanceof Error ? error.message : String(error))),
      )
      .finally(() => {
        sending.current = false;
        setBusy(false);
        // What it reads now, either way: a refusal names a newer edit, which then shows first.
        setRevision((value) => value + 1);
      });
  };
  return (
    <View
      testID="memory-receipt"
      style={{
        backgroundColor: c["bg-inset"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-2"],
      }}
    >
      <Txt testID="memory-receipt-title" weight="medium">
        {redact(view.title)}
      </Txt>
      {view.values.map((value) => (
        <View
          key={value.label}
          accessible
          accessibilityLabel={redact(
            [`${value.label}: ${value.text}`, value.saved].filter(Boolean).join(", "),
          )}
          style={{ gap: 2 }}
        >
          {value.old ? (
            <Txt color="text-muted" style={{ textDecorationLine: "line-through" }}>
              {redact(value.text)}
            </Txt>
          ) : (
            <Txt>{redact(value.text)}</Txt>
          )}
          {value.saved && (
            <Txt size={S["text-sm"]} color="text-muted">
              {redact(value.saved)}
            </Txt>
          )}
        </View>
      ))}
      {view.differs !== null && (
        <Txt size={S["text-sm"]} color="text-muted">
          {view.differs}
        </Txt>
      )}
      <Txt
        testID="memory-receipt-line"
        accessibilityRole={refused === null ? undefined : "alert"}
        size={S["text-sm"]}
        color="text-muted"
      >
        {line}
      </Txt>
      {/* A refusal leaves no Undo, whatever the read after it says. */}
      {view.undo !== null && refused === null && (
        <Button
          label={MEMORY_WORDS.undo}
          small
          busy={busy}
          disabled={busy}
          spoken={redact(view.undo)}
          testID="memory-receipt-undo"
          style={{ alignSelf: "flex-start" }}
          onPress={undo}
        />
      )}
    </View>
  );
}
