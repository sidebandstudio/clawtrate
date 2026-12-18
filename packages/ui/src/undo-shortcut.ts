// Cmd/Ctrl+Z runs the Undo on offer (#3355): the sidebar's notice, Appearance's or the theme
// designer's. Each place offers its Undo here while its button is there; what is offered is the
// record, never the words on screen. With more than one on offer, the one offered last wins: it
// goes with the last thing done, which is what Cmd/Ctrl+Z undoes. In a text field, an editor or a
// dialog the key is theirs, as before.
import { useEffect, useRef } from "react";

type Offer = { run: () => void };

/** The Undos on offer, oldest first. */
const offers: Offer[] = [];

/** Puts an Undo on offer; the returned function takes it back. */
export function offerUndo(run: () => void): () => void {
  const offer = { run };
  offers.push(offer);
  return () => {
    const at = offers.indexOf(offer);
    if (at >= 0) offers.splice(at, 1);
  };
}

/** The Undo Cmd/Ctrl+Z runs now: the one offered last, if any. */
export const undoOnOffer = (): (() => void) | undefined => offers.at(-1)?.run;

/**
 * Offers `run` while it isn't null. Its place among the offers is kept from the moment it was
 * offered: a new render with a new function doesn't make it the latest.
 */
export function useUndoOffer(run: (() => void) | null): void {
  const latest = useRef(run);
  latest.current = run;
  const on = run !== null;
  useEffect(() => (on ? offerUndo(() => latest.current?.()) : undefined), [on]);
}

/** Where the key belongs to what has the keyboard: a text field, an editor or a dialog. */
const KEPT =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [role='dialog'], [role='alertdialog']";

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

/** Listens for Cmd/Ctrl+Z on the window, for as long as the app is drawn. */
export function useUndoShortcut(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !isUndoKey(event)) return;
      if (keyKept(event.target, document.querySelector("dialog[open]") !== null)) return;
      const run = undoOnOffer();
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
