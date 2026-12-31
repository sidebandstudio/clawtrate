// What an opened "Remembered" row offers in a chat (#6687): the one item its call saved, read from the
// engine by the call's work item (`readRememberedEntry`), never found by its words. It says what the
// item reads now once it changed, or that it was removed; Forget and Edit are of that item alone, and
// Forget has the Memory page's own Undo. Where the engine can't tell which item it was, as for a call
// from before it kept that, the row only opens Memory.

import {
  gatewayStamp,
  type ActionCall,
  type MemoryCut,
  type RememberedEntry,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import type { ActionEnv } from "../actions/ActionCards.tsx";
import { actionKey } from "../actions/view-state.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { useBridgeIfAny } from "../bridge.tsx";
import { engineToolOf } from "../live.ts";
import { noteMemoryChanged, useMemoryChanges } from "./memory-changes.ts";
import { forgotLine } from "./memory-groups.ts";
import { notPutBack, whoseMemory, wordsOf } from "./memory-edits.ts";
import { NotPutBack } from "./NotPutBack.tsx";

const REMOVED = "This was already removed.";
const PUT_BACK = "Put back.";
const nowSays = (text: string) => `It now says “${text}”.`;

/** What this window forgot from a row, for its Undo also after the row was folded. */
type Forgotten = { cut: MemoryCut; text: string; whose: string; error?: string };
const forgotten = new Map<string, Forgotten>();
/** As many as this are kept, the oldest let go first. */
const FORGOTTEN_MAX = 50;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function RememberedRow({ call, env }: { call: ActionCall; env: ActionEnv }) {
  const bridge = useBridgeIfAny();
  const state = bridge?.getState?.();
  const changes = useMemoryChanges();
  const held = env.stepOf(call);
  const turnId = held?.runId;
  const itemId = held?.step.toolCallId;
  const botId = Object.entries(state?.tasksByBot ?? {}).find(([, tasks]) =>
    tasks.some((task) => task.key === env.taskKey),
  )?.[0];
  // Never one that found its item already there (`existed`): that item isn't the call's.
  const saved =
    env.on !== undefined &&
    engineToolOf(call) === "remember" &&
    call.existed !== true &&
    call.status === "returned" &&
    !call.isError &&
    call.engineTitle !== undefined;
  const [now, setNow] = useState<RememberedEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A pressed button goes with what it did: the next one takes the keyboard.
  const pressed = useRef(false);
  const takeFocus = (button: HTMLButtonElement | null) => {
    if (!button || button.disabled || !pressed.current) return;
    pressed.current = false;
    button.focus?.();
  };
  useEffect(() => {
    if (!saved || !bridge || !botId || !turnId || !itemId) return;
    let active = true;
    bridge.invoke({ type: "readRememberedEntry", botId, turnId, itemId }).then(
      (read) => {
        if (active) setNow(read);
      },
      // Not read, as on an engine from before: which item it was isn't known.
      () => {
        if (active) setNow({ state: "unknown" });
      },
    );
    return () => {
      active = false;
    };
  }, [saved, bridge, botId, turnId, itemId, changes]);
  if (!saved || !bridge || !state || !botId || !now) return null;

  const key = `${env.taskKey}\n${actionKey(call)}`;
  const canChange = !env.readOnly && state.connection.canManage === true;
  const bot = state.bots.find((each) => each.id === botId);
  const stamp = gatewayStamp(state.connection);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setSaid(null);
    setError(null);
    try {
      await work();
    } finally {
      setBusy(false);
      // Refused or not, what is there now is read again, here and on the open Memory page.
      noteMemoryChanged();
    }
  };

  if (now.state === "here") {
    const { entry } = now;
    const { id, revision, entryId } = entry;
    // Changed only as this very item, which an engine that can't tell it apart never says.
    const changeable =
      canChange && !entry.cantChange && revision !== undefined && entryId !== undefined;
    const forget = () =>
      run(async () => {
        try {
          const cut = await bridge.invoke({
            type: "removeMemoryItem",
            botId,
            id,
            revision: revision!,
            entryId: entryId!,
            stamp,
          });
          forgotten.delete(key);
          forgotten.set(key, { cut, text: entry.text, whose: whoseMemory(entry.scope, bot?.name) });
          if (forgotten.size > FORGOTTEN_MAX) forgotten.delete(forgotten.keys().next().value!);
          pressed.current = true;
          setNow({ state: "gone" });
        } catch (failure) {
          setError(errorText(failure));
        }
      });
    return (
      <>
        {now.changed && <p className="skill-note-text">{nowSays(entry.text)}</p>}
        {(changeable || said) && (
          <p className="action-help memory-row-actions">
            {changeable && !entry.tooLarge && (
              <button
                type="button"
                className="button"
                data-size="sm"
                ref={takeFocus}
                disabled={busy}
                aria-label={`Forget “${entry.text}”`}
                onClick={() => void forget()}
              >
                Forget
              </button>
            )}
            {/* Memory doesn't show About you while the bot doesn't use it. */}
            {changeable && (entry.scope !== "personal" || bot?.usesProfile !== false) && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                aria-label={`Edit “${entry.text}”`}
                onClick={() => requestBotSettings(botId, "memory", entryId)}
              >
                Edit
              </button>
            )}
            {said && <span role="status">{said}</span>}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </>
    );
  }

  const gone = forgotten.get(key);
  if (gone?.error !== undefined) {
    const dismiss = () => {
      forgotten.delete(key);
      noteMemoryChanged();
    };
    return <NotPutBack lost={{ text: wordsOf(gone.cut), error: gone.error }} onDismiss={dismiss} />;
  }
  if (gone) {
    const undo = () =>
      run(async () => {
        try {
          // The very text goes back where it was, with who saved it and when (#6390).
          await bridge.invoke({ type: "putMemoryItemBack", botId, ...gone.cut, stamp });
          forgotten.delete(key);
          pressed.current = true;
          setSaid(PUT_BACK);
        } catch (failure) {
          forgotten.set(key, { ...gone, error: notPutBack(errorText(failure), gone.whose) });
        }
      });
    return (
      <p className="action-help memory-row-actions">
        <span role="status">{forgotLine(gone.text)}</span>
        {canChange && (
          <button
            type="button"
            className="button"
            data-size="sm"
            ref={takeFocus}
            disabled={busy}
            aria-label={`Undo: forgot ${gone.text}`}
            onClick={() => void undo()}
          >
            Undo
          </button>
        )}
      </p>
    );
  }
  if (now.state === "gone")
    return (
      <p className="action-help" role="status">
        {REMOVED}
      </p>
    );
  return (
    <p className="action-help">
      <button
        type="button"
        className="button"
        data-size="sm"
        onClick={() => requestBotSettings(botId, "memory")}
      >
        Open Memory
      </button>
    </p>
  );
}
