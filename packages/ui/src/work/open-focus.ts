// Where focus goes when a file opens in the Library: its preview, never its name. The preview is
// drawn once the file has loaded, so until then there is nowhere to go yet; a file that ends with
// nothing to show (it failed, or can't be shown) gives focus to Back instead. A preview that goes
// while it has focus (the file fails late) gives focus to Back too, so the Library's keys work.

import { useLayoutEffect, useRef, type RefObject } from "react";

/** The last element that took focus in the window: a removed one takes none after it. */
let lastFocused: Element | null = null;
/**
 * Whether the last press in the window was a key: one listener for each kind of press, attached as
 * this module loads, before any Files tab is drawn, so the press that opens a file is seen on every
 * route, the Work pane closed included.
 */
let lastByKey = false;
// Only where there is a document to listen to: a module loaded beside a stand-in one does nothing.
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("focusin", (event) => (lastFocused = event.target as Element), true);
  document.addEventListener("keydown", () => (lastByKey = true), true);
  document.addEventListener("pointerdown", () => (lastByKey = false), true);
}

/**
 * Whether the press that starts an open now was a key: its preview shows the ring then, and none
 * after a pointer, whatever the browser kept from an earlier key.
 */
export const openedByKey = (): boolean => lastByKey;

/** The part of the DOM the choice reads: a level's root. */
export interface OpenedRoot {
  querySelector<E extends Element = Element>(selectors: string): E | null;
}

/** The preview of an opened file: a focusable region with its own name. */
export const PREVIEW = ".reader-body";
/** Marks a file still loading, in either reader. */
export const LOADING = '[aria-busy="true"], [data-state="loading"]';
/** The head's Back, the first control of a file's level. */
export const BACK = ".files-head > .icon-button";

/**
 * What an opened file's focus goes to now: its preview once drawn, else Back once it has finished
 * loading with nothing to show; undefined while it is still loading.
 */
export function openedFocus(root: OpenedRoot): HTMLElement | null | undefined {
  const preview = root.querySelector<HTMLElement>(PREVIEW);
  if (preview) return preview;
  if (root.querySelector(LOADING)) return undefined;
  return root.querySelector<HTMLElement>(BACK);
}

/** Where an open left focus, and whether the person has pressed anything since. */
export interface OpenedFocus {
  /** What had focus as the file opened (a row in the chat, Search's result). */
  readonly atOpen: Element | null;
  /** The Files pane, which holds focus while the file loads. */
  readonly holder: Element;
  /** The Work pane, which hands focus to its own Close as it opens as a drawer. */
  readonly pane: { contains(node: Node | null): boolean } | null;
  /** A key or a pointer was pressed after the open: focus is where the person put it. */
  readonly pressed: boolean;
}

/**
 * Whether focus may still be moved for an open: nothing has it, or it is still where the open left
 * it (on what had it as the file opened, or on the Files pane holding it). Before the person presses
 * anything, focus the Work pane handed to its own controls moves too. After, focus the person put
 * anywhere else, in the Work pane included, stays there.
 */
export function mayMoveFocus(active: Element | null, opened: OpenedFocus): boolean {
  if (active === null || active.tagName === "BODY") return true;
  if (active === opened.atOpen || active === opened.holder) return true;
  return !opened.pressed && opened.pane !== null && opened.pane.contains(active);
}

/**
 * Whether focus went with `lost`, an element no longer in the page: it was the last to take focus,
 * and nothing has focus now. Focus the person put anywhere else since is theirs.
 */
export function lostWith(lost: Element, last: Element | null, active: Element | null): boolean {
  return last === lost && (active === null || active.tagName === "BODY");
}

/**
 * A reader's preview that goes while it has focus (its file failed after it was drawn) gives focus
 * to `fallback`: the head's Back, or the reader itself where it has no head.
 */
export function useFocusAfterLoss(
  bodyRef: RefObject<HTMLElement | null>,
  fallback: () => HTMLElement | null | undefined,
): void {
  const shown = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = bodyRef.current;
    if (!was || was === bodyRef.current || was.isConnected) return;
    if (lostWith(was, lastFocused, document.activeElement))
      fallback()?.focus({ preventScroll: true });
  });
}

/** The Back of the head a file's name is in. */
export const backOf = (name: Element | null) =>
  name?.closest(".files-head")?.querySelector<HTMLElement>(":scope > .icon-button") ?? null;
