// "Ask about this" (#1370): text selected in an item open in the Work pane, in rendered Markdown
// or in the code view, becomes a passage above the message field of the task the item belongs
// to, with one press. The action shows by the selection while there is one, and ⌘L with the
// selection in the reader does the same. What is taken is the selection's plain text: never the
// item's markup, and never the code view's line numbers, which name its lines instead.

import { linesWhere, MAX_QUOTES, quoteOf, type Quote } from "@clawtrate/core";
import { useCallback, useEffect, useState, type ReactNode, type RefObject } from "react";
import { command } from "../Composer.tsx";
import { addQuote, type QuotePlace } from "../quotes.ts";

export const ASK_WORDS = {
  action: "Ask about this",
  title: "Ask about this (⌘L)",
  added: (title: string) => `Quoted ${title} in your message`,
  full: `One message can quote ${MAX_QUOTES} passages. Send it, or remove one, to quote more.`,
} as const;

/** A selection the action is offered for: its passage, and where the action stands. */
type Found = { quote: Quote; top: number; left: number };

/** The code view's line that holds `node`, counted from 1, or null outside its lines. */
function lineOf(view: Element, node: Node, offset: number): number | null {
  // A selection that starts or ends between two lines names the line after it.
  const at = node === view ? (view.childNodes[offset] ?? view.lastChild) : node;
  const element = at instanceof Element ? at : at?.parentElement;
  const line = element?.closest(".code-line");
  if (!line || !view.contains(line)) return null;
  return [...view.children].indexOf(line) + 1;
}

/** The passage a selection in the reader's body makes, or null for none it is offered for. */
export function selectionQuote(body: Element, range: Range, title: string): Quote | null {
  const inside = (node: Node) => body.contains(node);
  if (!inside(range.startContainer) || !inside(range.endContainer)) return null;
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const code = element?.closest(".code-view");
  if (code && body.contains(code)) {
    const piece = range.cloneContents();
    for (const number of piece.querySelectorAll(".ln")) number.remove();
    const text = (piece.textContent ?? "").replace(/\n$/, "");
    const first = lineOf(code, range.startContainer, range.startOffset);
    const where =
      first === null ? null : linesWhere(first, first + Math.max(0, text.split("\n").length - 1));
    return quoteOf(text, title, where);
  }
  const preview = element?.closest(".reader-preview");
  if (preview && body.contains(preview)) return quoteOf(range.toString(), title, null);
  return null;
}

/**
 * The action for a selection in `bodyRef`'s reader: the button by the selection and any line it
 * has to say, to be drawn right after the reader's body (so Tab reaches it from there), in an
 * element that is positioned. `onAsked` runs once a passage is added.
 */
export function useAskAboutThis({
  bodyRef,
  title,
  place,
  announce,
  onAsked,
}: {
  bodyRef: RefObject<HTMLElement | null>;
  title: string;
  place: QuotePlace;
  announce: (text: string) => void;
  onAsked: () => void;
}): ReactNode {
  const [found, setFound] = useState<Found | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const read = useCallback(() => {
    const body = bodyRef.current;
    const selection = globalThis.getSelection?.();
    const none = () => {
      setFound(null);
      setNote(null);
    };
    if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return none();
    const range = selection.getRangeAt(0);
    const quote = selectionQuote(body, range, title);
    // The reader, which the action is placed in.
    const stage = body.offsetParent;
    const box = range.getBoundingClientRect();
    if (!quote || !stage || (box.width === 0 && box.height === 0)) return none();
    const frame = stage.getBoundingClientRect();
    const touch = document.documentElement.dataset.input === "touch";
    // Above the selection, or under it where there's no room above, and on a touch screen, whose
    // own selection menu stands above it.
    const above = !touch && box.top - frame.top > 44;
    setFound({
      quote,
      top: (above ? box.top - 40 : box.bottom + 8) - frame.top + stage.scrollTop,
      left: Math.max(8, Math.min(box.left - frame.left, frame.width - 160)) + stage.scrollLeft,
    });
  }, [bodyRef, title]);

  useEffect(() => {
    document.addEventListener("selectionchange", read);
    // The body's own scroll, and the pane's, move the selection.
    window.addEventListener("scroll", read, true);
    window.addEventListener("resize", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      window.removeEventListener("scroll", read, true);
      window.removeEventListener("resize", read);
    };
  }, [read]);

  const ask = useCallback(
    (quote: Quote) => {
      const result = addQuote(place, quote);
      if (result === "full") {
        setNote(ASK_WORDS.full);
        announce(ASK_WORDS.full);
        return;
      }
      if (result !== "added") return;
      setNote(null);
      globalThis.getSelection?.()?.removeAllRanges();
      setFound(null);
      announce(ASK_WORDS.added(quote.title));
      onAsked();
    },
    [place, announce, onAsked],
  );

  // ⌘L with the selection in the reader: here it quotes, before the window's ⌘L would paste it.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !found) return;
    const onKey = (event: KeyboardEvent) => {
      if (!command(event) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "l")
        return;
      event.preventDefault();
      ask(found.quote);
    };
    body.addEventListener("keydown", onKey);
    return () => body.removeEventListener("keydown", onKey);
  }, [bodyRef, found, ask]);

  return (
    <>
      {found && (
        <button
          type="button"
          className="button ask-about-this"
          data-variant="primary"
          data-size="sm"
          data-testid="ask-about-this"
          title={ASK_WORDS.title}
          style={{ top: found.top, left: found.left }}
          // The press keeps the selection: it is what the action quotes.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => ask(found.quote)}
        >
          {ASK_WORDS.action}
        </button>
      )}
      {note && (
        <p className="files-alert ask-note" role="status">
          {note}
        </p>
      )}
    </>
  );
}
