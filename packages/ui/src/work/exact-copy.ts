import { useEffect, useRef } from "react";

/** Whether some of a field's own text is selected: a copy is then that text, the browser's. */
const selectsInField = (node: Element | null) =>
  (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
  node.selectionStart !== node.selectionEnd;

/**
 * The part of `text` that `range`, wholly inside a view of its lines, selects. Read from the
 * text and not from the page, which can have line numbers in it and draws a blank line as a space.
 */
function selectedText(view: Element, range: Range, text: string): string {
  const lines = text.split("\n");
  const place = (node: Node, offset: number) => {
    const line = (node instanceof Element ? node : node.parentElement)?.closest(".code-line");
    const row = line ? [...view.children].indexOf(line) : offset;
    let at = 0;
    for (const before of lines.slice(0, row)) at += before.length + 1;
    if (!line) return at;
    const drawn = document.createRange();
    drawn.setStart(line, 0);
    drawn.setEnd(node, offset);
    const beside = (line.querySelector(".ln")?.textContent ?? "").length + (lines[row] ? 0 : 1);
    return at + Math.max(0, drawn.toString().length - beside);
  };
  return text.slice(
    place(range.startContainer, range.startOffset),
    place(range.endContainer, range.endOffset),
  );
}

/**
 * A selection copied by hand from code or plain text gives the file's own text (#1490). Heard on the
 * document, as rendered Markdown's is (`Markdown.tsx`): a copy goes to the focused element, which
 * needn't be the view.
 */
export function useExactCopy(text: string) {
  const viewRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const copy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData) return;
      if (selectsInField(document.activeElement)) return;
      const view = viewRef.current;
      const selection = window.getSelection();
      if (!view || !selection || selection.rangeCount !== 1) return;
      const range = selection.getRangeAt(0);
      if (!view.contains(range.commonAncestorContainer) || !view.checkVisibility()) return;
      const selected = selectedText(view, range, text);
      if (!selected) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", selected);
    };
    document.addEventListener("copy", copy);
    return () => document.removeEventListener("copy", copy);
  }, [text]);
  return viewRef;
}
