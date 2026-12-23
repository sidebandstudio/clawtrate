// The whole exchange between two bots in one task (#4326), read from the engine: the message and
// reply one Messaged card shows, whether there is more, and when to read it again.
import {
  gatewayStamp,
  type ClawtrateState,
  type ExchangeMessage,
  type ExchangePlace,
} from "@clawtrate/core";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";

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

/** The messages held, where the ones before them end, and whether older ones aren't shown. */
export type HeldExchange = {
  messages: ExchangeMessage[];
  earlier: ExchangePlace | null;
  older?: true;
};

/**
 * What is held with the newest page read again: each message the page has as it is now, after the
 * older ones held. A page that no longer reaches what is held takes its place, so none is missing
 * between them.
 */
export function withNewest(held: HeldExchange | null, page: HeldExchange): HeldExchange {
  const first = page.messages[0]?.id;
  const at = held?.messages.findIndex((each) => each.id === first) ?? -1;
  if (held === null || at <= 0) return page;
  return { ...held, messages: [...held.messages.slice(0, at), ...page.messages] };
}

/**
 * The newest page, with the ones before it back to a message of `known`: more than a page may have
 * come since the last read, and what is held must join it.
 */
export async function backTo(
  known: ReadonlySet<string>,
  newest: HeldExchange,
  read: (before: ExchangePlace) => Promise<HeldExchange>,
): Promise<HeldExchange> {
  let held = newest;
  while (held.earlier && !held.messages.some((each) => known.has(each.id))) {
    const page = await read(held.earlier);
    held = { ...page, messages: [...page.messages, ...held.messages] };
  }
  return held;
}

/**
 * Changes whenever the exchange may have: a task the other bot was given from here, or its work
 * there, or a call or a reply here, or a new connection. Null while there is none to read on.
 */
export function exchangeSignal(
  state: ClawtrateState,
  taskKey: string,
  botId: string,
): string | null {
  const { connection } = state;
  if (connection.engine !== true || connection.status !== "connected") return null;
  const tasks = (state.tasksByBot[botId] ?? [])
    .filter((task) => task.startedBy?.fromKey === taskKey)
    .map((task) => `${task.key} ${task.status} ${task.updatedAt}`);
  const calls = (state.transcripts[taskKey]?.runs ?? []).flatMap((run) =>
    run.steps.flatMap(({ id, status, messaged }) =>
      messaged?.botId === botId
        ? [`${id} ${status} ${messaged.taskId} ${messaged.replied} ${messaged.outcome}`]
        : [],
    ),
  );
  return [connection.gatewayId, connection.connectedAt, ...tasks, ...calls].join("\n");
}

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
          onRead({ ...(asked && { asked }), ...(reply && { reply }), more: page.asked > 1 });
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
