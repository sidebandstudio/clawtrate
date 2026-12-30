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

/**
 * What keeps a window shortcut from reaching its destination. Work and an app's chat can be
 * drawers: they cover individual controls, but still have window shortcuts of their own, including
 * Search and Settings. Check at the press, even before focus has returned after a dialog closed.
 */
export function modalOver(element?: Element | null): Element | null {
  const modal = document.querySelector(
    element ? '[aria-modal="true"]' : '[aria-modal="true"]:not(.work-panel, #app-chat)',
  );
  if (modal && (!element || !modal.contains(element))) return modal;
  const first = document.querySelector("dialog:modal");
  if (!first) return null;
  const top = dialogOnTop();
  return element && top?.contains(element) ? null : (top ?? first);
}

/**
 * The dialog opened with `showModal()`, which has no `aria-modal`; of several the one on top: where the
 * keyboard is, as the browser keeps it there, else the last opened.
 */
function dialogOnTop(): Element | undefined {
  const modals = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")];
  if (modals.length < 2) return modals[0];
  return (
    document.activeElement?.closest("dialog:modal") ??
    opened.findLast((dialog) => modals.includes(dialog)) ??
    modals.at(-1)
  );
}
