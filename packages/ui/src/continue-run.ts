// Continue, on a run that a restart of Clawtrate cut off: a new message that asks the bot to go on,
// never the run's own message again. Its id is made from the run, so the engine takes one message
// for it however often, and on however many devices, it is pressed.
import { useEffect, useRef, useState } from "react";
import {
  unansweredSend,
  unsureSend,
  type Bot,
  type ClawtrateState,
  type Run,
} from "@clawtrate/core";
import { canOperate } from "./access.ts";
import { useBridge, useClawtrateSelector } from "./bridge.tsx";
import { CONTINUE_TEXT, continueId } from "./continue-id.ts";
import { transcriptInSync } from "./live-flags.ts";
import { takesChats } from "./whose.ts";

/**
 * Each run's next attempt. The engine keeps its answer to an id, so a message it refused, or one
 * taken back since, goes under the next one.
 */
const attempts = new Map<string, number>();

/** Whether this person can have `bot` go on with `run` now: it is the chat's last, with nothing after it. */
function mayContinue(state: ClawtrateState, bot: Bot, taskKey: string, run: Run): boolean {
  const { connection } = state;
  const now = state.bots.find((each) => each.id === bot.id);
  const task = state.tasksByBot[bot.id]?.find((each) => each.key === taskKey);
  const transcript = state.transcripts[taskKey];
  return (
    connection.engine === true &&
    canOperate(connection) &&
    connection.onlyReads !== true &&
    now !== undefined &&
    now.createdAt === bot.createdAt &&
    !now.missingFolder &&
    !now.needsSubscription &&
    takesChats(now) &&
    task !== undefined &&
    !task.cantWrite &&
    !task.running &&
    transcript?.runs.at(-1)?.id === run.id &&
    // One on its way or waiting, whoever sent it. One that wasn't sent holds nothing up.
    transcript.outbox.every(({ status }) => status === "failed" || status === "not-sent")
  );
}

/** Continue on `run`, where `cut` says that a restart ended it part way. */
export function useContinue(run: Run, bot: Bot, taskKey: string, cut: boolean) {
  const bridge = useBridge();
  const may = useClawtrateSelector((state) => cut && mayContinue(state, bot, taskKey, run));
  const behind = useClawtrateSelector(
    ({ connection, transcripts }) =>
      cut &&
      (connection.status !== "connected" || !transcriptInSync(connection, transcripts[taskKey])),
  );
  // Two presses in one frame come before the state says the first.
  const busy = useRef(false);
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hold = (on: boolean) => {
    busy.current = on;
    setPressed(on);
  };
  // Held until the chat shows what was sent. From then the chat decides, not the send's own answer:
  // of two windows of one app that press together, one never gets it.
  useEffect(() => {
    if (!may && pressed) hold(false);
  }, [may, pressed]);
  const press = async () => {
    const now = bridge.getState();
    if (
      busy.current ||
      now.connection.status !== "connected" ||
      !transcriptInSync(now.connection, now.transcripts[taskKey]) ||
      !mayContinue(now, bot, taskKey, run)
    )
      return;
    const attempt = attempts.get(run.id) ?? 1;
    hold(true);
    setError(null);
    try {
      await bridge.invoke({
        type: "sendMessage",
        key: taskKey,
        text: CONTINUE_TEXT,
        mode: "auto",
        attachmentIds: [],
        sendId: continueId(run.id, attempt),
      });
      attempts.set(run.id, attempt + 1);
    } catch (failed) {
      // The engine has it, and the chat shows it: only its answer was lost.
      if (unansweredSend(failed)) {
        attempts.set(run.id, attempt + 1);
        return;
      }
      // One that may have arrived, or that no connection took, goes under the same id again.
      if (!unsureSend(failed) && bridge.getState().connection.status === "connected")
        attempts.set(run.id, attempt + 1);
      setError(failed instanceof Error ? failed.message : String(failed));
      hold(false);
    }
  };
  return { offered: may, disabled: pressed || behind, error: may ? error : null, press };
}
