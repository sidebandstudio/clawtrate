// Which open dialog is the one in use, and since when: a press meant for the one that was over it
// can come just after that one has gone.
import { createContext } from "react";

/** The open dialogs, in the order they opened: the last is the one in use. */
export const opened: HTMLDialogElement[] = [];

let top: { dialog: HTMLDialogElement; since: number } | undefined;

/** After each change of `opened`. */
export function noteTop() {
  const last = opened.at(-1);
  if (last !== top?.dialog) top = last && { dialog: last, since: performance.now() };
}

/** When `dialog` came to the top, by the page's own clock; never, while it isn't there. */
export const onTopSince = (dialog: HTMLDialogElement | null): number =>
  top !== undefined && top.dialog === dialog ? top.since : Infinity;

/** For what a dialog holds: when that dialog came to the top. Outside one, it always was. */
export const OnTopSince = createContext<() => number>(() => -Infinity);
