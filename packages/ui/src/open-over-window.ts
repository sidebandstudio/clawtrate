import { useEffect, useState, useSyncExternalStore } from "react";

/** Anything that lies over the window while it is open; a popover counts only while open. */
export const OPEN_OVER_WINDOW = [
  "dialog[open]",
  ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]):not([popover])',
  "[data-covers-window]",
].join(", ");

/** What covers the chat: a dialog, also one a message opens, as a picture in the viewer. Never a menu. */
// Shell accounts for the Work drawer separately. It covers the chat, never its own tab.
const OVER_CHAT = 'dialog[open], [aria-modal="true"]:not(#work-panel)';

// A removed popover may already be closed when the observer runs.
const COVER = `${OPEN_OVER_WINDOW}, [popover]`;
function includesCover(nodes: NodeList): boolean {
  for (const node of nodes) {
    if (node instanceof Element && (node.matches(COVER) || node.querySelector(COVER))) return true;
  }
  return false;
}

function anythingOpen(doc: Document): boolean {
  if (doc.querySelector(OPEN_OVER_WINDOW)) return true;
  return [...doc.querySelectorAll("[popover]")].some((el) => {
    try {
      return el.matches(":popover-open");
    } catch {
      return false;
    }
  });
}

/**
 * Marks the root `data-covered` while anything is open over the window, so one rule in app.css
 * can take every drag region away. A `:root:has(…)` rule would say the same, but the browser
 * then restyles the whole page on every change to it, which stalls long views such as a PDF's
 * text.
 */
export function watchOpenOverWindow(
  doc: Document,
  onSetup?: (page: HTMLDialogElement | null) => void,
): () => void {
  const root = doc.documentElement;
  const update = () => {
    root.toggleAttribute("data-covered", anythingOpen(doc));
    root.toggleAttribute("data-chat-covered", doc.querySelector(OVER_CHAT) !== null);
    if (onSetup) {
      const page = doc.querySelector<HTMLDialogElement>('.b-dialog[data-kind="page"]:modal');
      // A confirmation over setup keeps the usual modal controls and takes away every drag band.
      onSetup(page && !doc.querySelector('dialog:modal:not([data-kind="page"])') ? page : null);
    }
  };
  const observer = new MutationObserver((changes) => {
    // Ordinary message and document inserts should cost only the new nodes.
    // Only what is covered can be uncovered by a removal, and only what isn't yet, covered by more.
    const covered = root.hasAttribute("data-covered");
    const chatCovered = root.hasAttribute("data-chat-covered");
    for (const change of changes) {
      if (
        change.type === "attributes" ||
        (covered && includesCover(change.removedNodes)) ||
        (!chatCovered && includesCover(change.addedNodes))
      ) {
        update();
        return;
      }
    }
  });
  observer.observe(doc, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["open", "role", "popover", "data-covers-window"],
  });
  // A popover opens and closes without changing the page's elements. Its toggle event comes a
  // task later; beforetoggle comes just before the change, so look again right after it.
  const soon = () => queueMicrotask(update);
  doc.addEventListener("beforetoggle", soon, true);
  doc.addEventListener("toggle", update, true);
  update();
  return () => {
    observer.disconnect();
    doc.removeEventListener("beforetoggle", soon, true);
    doc.removeEventListener("toggle", update, true);
    root.removeAttribute("data-covered");
    root.removeAttribute("data-chat-covered");
  };
}

export function useOpenOverWindow(withWindowMenu = false) {
  const [setup, setSetup] = useState<HTMLDialogElement | null>(null);
  useEffect(
    () => watchOpenOverWindow(document, withWindowMenu ? setSetup : undefined),
    [withWindowMenu],
  );
  return withWindowMenu ? setup : null;
}

function watchChatCovered(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: ["data-chat-covered"] });
  return () => observer.disconnect();
}

/** Whether a dialog lies over the chat, as `watchOpenOverWindow` marks it. */
export const useChatCovered = () =>
  useSyncExternalStore(
    watchChatCovered,
    () => document.documentElement.hasAttribute("data-chat-covered"),
    () => false,
  );
