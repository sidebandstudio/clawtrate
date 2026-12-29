// Cmd/Ctrl+Z runs the Undo on offer (#3355): the sidebar's notice, Appearance's or the theme
// designer's. Each place offers its Undo here while its button is there; what is offered is the
// record, never the words on screen. With more than one on offer, the one offered last wins: it
// goes with the last thing done, which is what Cmd/Ctrl+Z undoes. In a text field, an editor or a
// dialog the key is theirs, as before.
import { useEffect, useRef, type RefObject } from "react";
import { menuHasKeyboard } from "./window-keys.ts";

type Anchor = RefObject<HTMLElement | null>;
type Offer = { run: () => void; anchor: Anchor | undefined };

/** The Undos on offer, oldest first. */
const offers: Offer[] = [];

/** Puts an Undo on offer; the returned function takes it back. */
export function offerUndo(run: () => void, anchor?: Anchor): () => void {
  const offer = { run, anchor };
  offers.push(offer);
  return () => {
    const at = offers.indexOf(offer);
    if (at >= 0) offers.splice(at, 1);
  };
}

/** A notice can stay mounted under a hidden or inert rail. Keep its place until it returns. */
export const undoOnOffer = (): (() => void) | undefined =>
  offers.findLast(({ anchor }) => {
    if (!anchor) return true;
    const element = anchor.current;
    return !!element?.getClientRects().length && !element.closest("[inert]");
  })?.run;

/** A new operation goes last. Redrawing the same operation only updates its callback. */
export function useUndoOffer(run: (() => void) | null, operation?: object, anchor?: Anchor): void {
  const latest = useRef(run);
  latest.current = run;
  const on = run !== null;
  useEffect(
    () => (on ? offerUndo(() => latest.current?.(), anchor) : undefined),
    [on, operation, anchor],
  );
}

/** Where the key belongs to what has the keyboard: a text field, an editor or a dialog. */
const KEPT =
  "iframe, input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [role='dialog'], [role='alertdialog']";

/** Whether Cmd/Ctrl+Z pressed on `target` is left to it, as before. */
export function keyKept(target: EventTarget | null, dialogOpen: boolean): boolean {
  if (dialogOpen) return true;
  const element = target as { closest?: (selector: string) => unknown } | null;
  return typeof element?.closest === "function" && element.closest(KEPT) !== null;
}

/** Cmd/Ctrl+Z, with no Shift or Option: Shift is redo. */
export const isUndoKey = (event: KeyboardEvent): boolean =>
  (event.metaKey || event.ctrlKey) &&
  !event.shiftKey &&
  !event.altKey &&
  event.key.toLowerCase() === "z";

/** The page as the shortcut reads it: what has the keyboard, and whether a dialog is open. */
type Page = Pick<Document, "activeElement" | "querySelector">;

/**
 * Runs the Undo on offer, unless the keyboard is in a text field, an editor or a dialog: those keep
 * Cmd/Ctrl+Z. Whether it ran.
 */
export function runUndoOnOffer(page: Page = document): boolean {
  const modal = page.querySelector(
    ":root[data-inspect], dialog[open], [aria-modal='true']:not(dialog, [hidden])",
  );
  if (menuHasKeyboard(page.activeElement) || keyKept(page.activeElement, modal !== null))
    return false;
  const run = undoOnOffer();
  if (!run) return false;
  run();
  return true;
}

/**
 * In the desktop app, Edit › Undo delivers Cmd/Ctrl+Z (its menu asks the window first, then undoes
 * text): the page leaves the key to it, so the key runs an Undo once.
 */
let leftToMenu = false;
export function leaveUndoKeyToMenu(): void {
  leftToMenu = true;
}

/** Cmd/Ctrl+Z on the page: the Undo on offer, and the key's own default prevented only then. */
export function onUndoKey(event: KeyboardEvent, page: Page = document): void {
  if (leftToMenu || event.defaultPrevented || event.isComposing || event.repeat) return;
  if (isUndoKey(event) && runUndoOnOffer(page)) event.preventDefault();
}

/** Listens for Cmd/Ctrl+Z on the window, for as long as the app is drawn. */
export function useUndoShortcut(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onUndoKey(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
