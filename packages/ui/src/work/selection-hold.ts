// A code view's colouring arrives after its plain lines are drawn, and drawing it writes each
// line's text again: a selection made in the plain lines would lose the text it was in, and with it
// the passage "Ask about this" offers (#1370). So the colouring waits for no selection to be live in
// a code view; the lines stay plain until then.

/** Whether the document's selection is live and lies in a code view. */
function selectingInCode(): boolean {
  const selection = globalThis.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  return [...document.querySelectorAll(".code-view")].some((view) => range.intersectsNode(view));
}

/** Run `apply` now, or once no selection is live in a code view. Returns what cancels it. */
export function whenNotSelecting(apply: () => void): () => void {
  if (!selectingInCode()) {
    apply();
    return () => {};
  }
  const check = () => {
    if (selectingInCode()) return;
    document.removeEventListener("selectionchange", check);
    apply();
  };
  document.addEventListener("selectionchange", check);
  return () => document.removeEventListener("selectionchange", check);
}
