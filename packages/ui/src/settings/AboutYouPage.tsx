// Settings › General › About you: what the person's bots remember about them, across chats. It is the
// list About you is on a bot's Memory page, with its Edit, Forget with Undo and Add at the title,
// read without choosing a bot. The engine gives it only to the person it is about.

import type { ConnectionState, MemoryItems } from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePageDraft } from "../bots/page-drafts.ts";
import { useBridge } from "../bridge.tsx";
import { ABOUT_YOU_DRAFT, useMemoryItems } from "../memory/EngineMemory.tsx";
import { ABOUT_YOU_LINE } from "../memory/memory-groups.ts";
import { SettingsPage } from "./parts.tsx";
import "./AboutYouPage.css";

/** General's row: its line, and how much is kept. */
export const ABOUT_YOU_ROW_LINE = "What your bots remember across chats.";
export const factsWord = (count: number) =>
  count === 0 ? "None yet" : count === 1 ? "1 fact" : `${count} facts`;

/**
 * What is kept about the person, for General's row; null while the engine hasn't said, and where it
 * doesn't: an older one, or a device it refuses. Read once at first, so the row is there before
 * General is, and each time General shows (`shown`), so also on the way back from the page, whose
 * own reads are given to the second. A list stands until the next, never for another engine.
 */
export function useAboutYou(
  connection: ConnectionState,
  shown: boolean,
): [MemoryItems | null, (list: MemoryItems | null) => void] {
  const bridge = useBridge();
  const engine = connection.engine === true ? connection.gatewayId : null;
  const online = connection.status === "connected";
  const [held, setHeld] = useState<{ engine: string | null; list: MemoryItems } | null>(null);
  const hold = useCallback(
    (list: MemoryItems | null) => setHeld(list ? { engine, list } : null),
    [engine],
  );
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (engine === null || !online || (!shown && asked.current === engine)) return;
    asked.current = engine;
    let active = true;
    bridge.invoke({ type: "listProfileItems" }).then(
      (list) => active && hold(list),
      () => active && hold(null),
    );
    return () => {
      active = false;
    };
  }, [bridge, engine, online, shown, connection.connectedAt, hold]);
  return [held !== null && held.engine === engine ? held.list : null, hold];
}

/** No bot's: its draft is kept apart from About you's on a bot's Memory page. */
const NO_BOT = "";

export function AboutYouPage({
  connection,
  announce,
  onList,
  onBusy,
}: {
  connection: ConnectionState;
  announce: (text: string) => void;
  onList: (list: MemoryItems | null) => void;
  /** Whether a change is out: the way back waits for it, so a Forget keeps its Undo. */
  onBusy: (busy: boolean) => void;
}) {
  const [draft, changeDraft, , nextDraft] = usePageDraft(ABOUT_YOU_DRAFT, connection, NO_BOT);
  const { items, busy, head, foot, group } = useMemoryItems({
    botId: null,
    connection,
    announce,
    visible: true,
    draft,
    nextDraft,
    slotOf: () => changeDraft,
    changedLine: "This changed while you were editing. Your text is kept here.",
    onList,
  });
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  return (
    <SettingsPage>
      <div className="about-you-page" data-testid="about-you-page">
        {head}
        {items &&
          group("personal", null, ABOUT_YOU_LINE, items, {
            scope: "personal",
            label: "Add fact",
            atTitle: true,
          })}
        {items && (
          <p className="sp-group-foot">
            A detail meant for just one bot belongs in its own memory.
          </p>
        )}
        {foot}
      </div>
    </SettingsPage>
  );
}
