// What the open chat's row and the Computer tab share: one stream of pictures of the Mac. The Mac
// answers one small picture at a time, so two readers would each make the other's fail. The picture
// is held here alone, never in the app's shared state, and goes when nothing shows it. A window has
// one open chat, so it has one of these.

import type { Bot, ConnectionState, HelloStamp, MacView, Task } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { availableScreen } from "../format.ts";

/**
 * A picture, or why there is none. `of` is the connection and the chat it was asked for (`macKey`)
 * and `asked` when, on this device's clock, as `until` for input on it.
 */
export type ShownView = MacView & { of: string; asked: number; until?: number };

/** A tab can share a picture with a chat only when the engine verified its run. */
export const belongsToRun = (view: MacView, run: string) =>
  view.status === "frame" && view.working && view.turnId === run;

/** Which computer the open chat's bot can use, and how this device may look at it. */
export type MacTarget = {
  name: string;
  mode: "local" | "paired" | "watch";
  botName: string;
  taskKey: string;
  stamp: HelloStamp;
};

/** What shows the small picture: the chat's row or the Computer tab's. */
export type MacPlace = "chat" | "tab";

type Shown = {
  view: ShownView | null;
  chat: number;
  tab: number;
  /** The run whose bot has the Mac now, as the chat's row knows it. */
  run: string | null;
  /** The full view is on screen. */
  open: boolean;
  /** The person had control of a paired Mac in it: only they close it, so no key goes astray. */
  kept: boolean;
};
const NOTHING: Shown = { view: null, chat: 0, tab: 0, run: null, open: false, kept: false };

/** One chat on one connection: a picture asked for another is never shown there. */
export const macKey = ({ gatewayId, target, hello }: MacTarget["stamp"], taskKey: string): string =>
  JSON.stringify([gatewayId, target, hello, taskKey]);

/** The computer a view of this chat shows here; null for a device that may not see it. */
export function macTarget(
  connection: ConnectionState,
  bot: Bot | null | undefined,
  task: Task | null | undefined,
): MacTarget | null {
  const { gatewayId, target, hello } = connection;
  const name = availableScreen(connection, bot ?? undefined);
  if (!name || !bot || !task || !gatewayId || connection.status !== "connected") return null;
  return {
    name,
    mode: connection.virtualScreen
      ? "watch"
      : connection.scopes.includes("owner")
        ? "local"
        : "paired",
    botName: bot.name,
    taskKey: task.key,
    stamp: { gatewayId, target, hello },
  };
}

let shown = NOTHING;
let onPress: ((row: HTMLElement, place: MacPlace) => void) | null = null;
const listeners = new Set<() => void>();
const put = (change: Partial<Shown>) => {
  shown = { ...shown, ...change };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const nothing = () => NOTHING;

/** For the one that reads the pictures and draws the full view (`MacViewing`). */
export const macViewer = {
  now: () => shown,
  put,
  onPress(next: typeof onPress) {
    onPress = next;
  },
};

let out: { hello: number; over: Promise<void> } | null = null;
/** The question the Mac hasn't answered yet, whoever asked it: it takes one at a time. */
export const macAsked = {
  /** Null once it is over. One of an earlier connection holds nothing up. */
  now: (hello: number) => (out?.hello === hello ? out.over : null),
  ask<T>(hello: number, question: Promise<T>): Promise<T> {
    const done = () => {
      if (out === mine) out = null;
    };
    const mine = { hello, over: question.then(done, done) };
    out = mine;
    return question;
  },
};

/** What is shown now, for as long as a view of it is drawn. */
export const useMacShown = (): Shown => useSyncExternalStore(subscribe, macViewer.now, nothing);

/** Whether the full view stays until the person closes it. */
export const useMacKept = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => shown.kept,
    () => false,
  );

/** Says whose run has the Mac: what was opened from the chat ends with it. */
export function useMacRun(run: string | null) {
  useLayoutEffect(() => {
    put({ run });
    return () => put({ run: null });
  }, [run]);
}

/** The Mac's picture for this chat (`macKey`), asked for while `place` is given. */
export function useMacWatch(place: MacPlace | null, of: string) {
  useEffect(() => {
    if (!place) return;
    put({ [place]: shown[place] + 1 });
    return () => put({ [place]: shown[place] - 1 });
  }, [place]);
  const { view, open } = useMacShown();
  return {
    view: view?.of === of ? view : null,
    open,
    /** Opens the full view from the row that was pressed. */
    press: (row: HTMLElement, from: MacPlace) => onPress?.(row, from),
  };
}
