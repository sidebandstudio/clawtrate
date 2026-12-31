// The whole exchange between two bots in one task (#4326), read from the engine: the message and
// reply one Messaged card shows, whether there is more, and when to read it again.
import { gatewayStamp, type ExchangeMessage } from "@clawtrate/core";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { exchangeSignal, hasMore } from "./exchange-pages.ts";

/** What "Open full exchange" asks the Work pane to show, and what it goes back to. */
export type ExchangeRequest = {
  /** The open task, whose bot messaged the other. */
  taskKey: string;
  me: { id: string; name: string };
  other: { id: string; name: string };
  /** The other bot's task the card is about; null when it can't be opened. */
  openTask: ((opener: HTMLElement) => void) | null;
  /** The button that was pressed, and the card it is in. */
  opener: HTMLElement;
  cardId: string;
};

/** What the engine's record gives an open Messaged card. */
export type CardExchange = {
  /** The message and its reply, whole: absent when they couldn't be read. */
  asked?: ExchangeMessage;
  reply?: ExchangeMessage;
  /** The two bots said more here than that. */
  more: boolean;
};

/**
 * Reads, for an open Messaged card, the message that started `startedKey`, a task of `botId`'s, from
 * the open task, with its reply, and whether there was more between the two: at once, and again as
 * it may change. It draws nothing. The card mounts it only while it is open, so a folded one
 * follows nothing.
 */
export function CardExchangeReader({
  taskKey,
  botId,
  startedKey,
  onRead,
}: {
  taskKey: string;
  botId: string;
  startedKey: string;
  onRead: Dispatch<SetStateAction<CardExchange | null>>;
}) {
  const bridge = useBridge();
  const signal = useClawtrateSelector((state) => exchangeSignal(state, taskKey, botId));
  useEffect(() => {
    if (signal === null) return;
    let live = true;
    bridge
      .invoke({
        type: "readExchange",
        key: taskKey,
        botId,
        stamp: gatewayStamp(bridge.getState().connection),
        startedKey,
      })
      .then(
        (page) => {
          if (!live) return;
          if (page.status === "unsupported") return onRead({ more: false });
          const asked = page.messages.find((each) => each.botId !== botId);
          const reply = page.messages.find((each) => each.botId === botId);
          onRead({ ...(asked && { asked }), ...(reply && { reply }), more: hasMore(page) });
        },
        // The next change asks again; what was known stays.
        () => live && onRead((known) => known ?? { more: false }),
      );
    return () => {
      live = false;
    };
  }, [bridge, taskKey, botId, startedKey, signal, onRead]);
  return null;
}
