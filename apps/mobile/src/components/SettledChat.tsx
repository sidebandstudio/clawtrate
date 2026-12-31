// Over the message box of the open chat once another device settled it, or it left the list and the
// engine hasn't said why (#8479). What is typed stays, and Send waits: the engine takes no message
// for a settled chat, so it is reopened first.

import type { ConnectionState, GatewayStamp } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import {
  GONE_WORDS as W,
  UNKNOWN_AFTER_MS,
  type GoneChat,
} from "../../../../packages/ui/src/gone-chat.ts";
import { couldnt, TASK_FAILED, TASK_SAID } from "../../../../packages/ui/src/task-menu.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

export function SettledChat({
  gone,
  connection,
  opened,
  canReopen,
  heard,
}: {
  gone: GoneChat;
  connection: ConnectionState;
  opened: GatewayStamp;
  canReopen: boolean;
  /** The chat is in front: the line is read out as it comes. */
  heard: boolean;
}) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const settled = gone.how === "settled";
  // While it isn't connected, the strip says so.
  const online = connection.status === "connected";
  const waits = !settled && online;
  const [late, setLate] = useState(false);
  if (late && !waits) setLate(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLate(true), UNKNOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  const line = redact(
    (settled && failed) ||
      (!settled ? W.unknown : canReopen ? `${W.settled} ${W.waits}` : W.settled),
  );
  const shown = settled || late;
  const said = useRef<string | null>(null);
  useEffect(() => {
    if (!shown || !heard || said.current === line) return;
    said.current = line;
    AccessibilityInfo.announceForAccessibilityWithOptions(line, { queue: true });
  }, [shown, heard, line]);
  if (!shown) return null;
  const { key, title } = gone.task;
  const reopen = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await send({ type: "restoreTask", key, stamp: opened });
      AccessibilityInfo.announceForAccessibilityWithOptions(redact(TASK_SAID.restored(title)), {
        queue: true,
      });
    } catch (failure) {
      setFailed(couldnt(TASK_FAILED.restore(title), failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      testID="settled-elsewhere"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: S["space-3"],
        paddingHorizontal: S["space-4"],
        paddingVertical: S["space-2"],
        // The chat passes under the message box it stands on.
        backgroundColor: c.bg,
      }}
    >
      <Txt
        size={S["text-sm"]}
        color="text-muted"
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160 }}
      >
        {line}
      </Txt>
      {settled && canReopen && (
        <Button
          testID="settled-reopen"
          small
          label={busy ? W.reopening : W.reopen}
          busy={busy}
          disabled={busy || !online}
          style={{ minHeight: TOUCH.taskRow }}
          onPress={() => void reopen()}
        />
      )}
    </View>
  );
}
