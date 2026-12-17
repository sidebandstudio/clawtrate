// Where focus goes when a file opens in the Library: its preview, never its name. The preview is
// drawn once the file has loaded, so until then there is nowhere to go yet; a file that ends with
// nothing to show (it failed, or can't be shown) gives focus to Back instead.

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

/**
 * Whether focus may still be moved for an open: nothing has it, it is still on what had it when the
 * file was opened (a row in the chat, Search's result), or it is in the Work pane (`pane`), which
 * puts it on its own controls as it opens as a drawer. A person who moved it elsewhere keeps it.
 */
export function mayMoveFocus(
  active: Element | null,
  atOpen: Element | null,
  pane: { contains(node: Node | null): boolean } | null = null,
): boolean {
  return (
    active === null ||
    active.tagName === "BODY" ||
    active === atOpen ||
    (pane !== null && pane.contains(active))
  );
}
