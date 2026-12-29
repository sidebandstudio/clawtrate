// Over the message box of the open chat once another device settled it, or it left the list and the
// engine hasn't said why (#7283). The chat and what is typed in it stay, and Send waits: the engine
// takes no message for a settled chat, so it is reopened first.
import type { ConnectionState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { GONE_WORDS as W, type GoneChat } from "./gone-chat.ts";
import { screenStamp, shownStamp } from "./stamp.ts";
import { couldnt, TASK_FAILED, TASK_SAID } from "./task-menu.ts";

/** How long it isn't known before it is said: nearly always the answer is there by then. */
const UNKNOWN_AFTER_MS = 1_500;

export function SettledChat({
  gone,
  connection,
  canReopen,
  onAnnounce,
}: {
  gone: GoneChat;
  connection: ConnectionState;
  canReopen: boolean;
  onAnnounce: (text: string) => void;
}) {
  const bridge = useBridge();
  const [shown] = useState(() => shownStamp(connection));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const settled = gone.how === "settled";
  // While it isn't connected, the strip says so.
  const waits = !settled && connection.status === "connected";
  const [late, setLate] = useState(false);
  if (late && !waits) setLate(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLate(true), UNKNOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  const { key, title } = gone.task;
  const reopen = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await bridge.invoke({ type: "restoreTask", key, stamp: await screenStamp(bridge, shown) });
      onAnnounce(TASK_SAID.restored(title));
    } catch (failure) {
      setFailed(couldnt(TASK_FAILED.restore(title), failure));
    } finally {
      setBusy(false);
    }
  };
  if (!settled && !late) return null;
  const line = !settled ? W.unknown : canReopen ? `${W.settled} ${W.waits}` : W.settled;
  return (
    <div className="saved-wait" role="status" data-testid="settled-elsewhere">
      <span className="other-wrap">{(settled && failed) || line}</span>
      {settled && canReopen && (
        <button
          type="button"
          className="button"
          data-size="sm"
          aria-disabled={busy || undefined}
          onClick={() => void reopen()}
        >
          {busy ? W.reopening : W.reopen}
        </button>
      )}
    </div>
  );
}
