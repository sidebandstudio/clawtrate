// "Ask about this" (#1370): text selected in an item open in the Work pane, in rendered Markdown
// or in the code view, becomes a passage above the message field of the task the item belongs
// to, with one press. The action shows by the selection while there is one, and ⌘L with the
// selection in the reader does the same. What is taken is the selection's plain text: never the
// item's markup, and never the code view's line numbers, which name its lines instead.

import { linesWhere, MAX_QUOTES, quoteOf, type ClawtrateBridge, type Quote } from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { canWrite } from "../access.ts";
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
    // Its rows are the file's own lines, unless it is a layout of the file (formatted JSON).
    const first = code.closest("[data-laid-out]")
      ? null
      : lineOf(code, range.startContainer, range.startOffset);
    const where =
      first === null ? null : linesWhere(first, first + Math.max(0, text.split("\n").length - 1));
    return quoteOf(text, title, where);
  }
  const preview = element?.closest(".reader-preview");
  if (preview && body.contains(preview)) return quoteOf(range.toString(), title, null);
  return null;
}

/**
 * The action for a selection in `bodyRef`'s reader: the button by the selection, or the sentence
 * that says one message holds no more, to be drawn right after the reader's body (so Tab reaches
 * it from there), in an element that is positioned. `onAsked` runs once a passage is added. Offered only where the
 * conversation has a message field: on a connection that can send.
 */
export function useAskAboutThis({
  bridge,
  bodyRef,
  title,
  place,
  announce,
  onAsked,
}: {
  bridge: ClawtrateBridge;
  bodyRef: RefObject<HTMLElement | null>;
  title: string;
  place: QuotePlace;
  announce: (text: string) => void;
  onAsked: () => void;
}): ReactNode {
  const [found, setFound] = useState<Found | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /**
   * Where the action is placed from: a positioned line of no height after the reader's body, so
   * the reader itself is left unpositioned and nothing else in it is placed against it.
   */
  const anchorRef = useRef<HTMLSpanElement>(null);
  const writes = useSyncExternalStore(
    useCallback((listener: () => void) => bridge.subscribe(listener), [bridge]),
    () => canWrite(bridge.getState().connection, bridge.info),
  );

  const read = useCallback(() => {
    const body = bodyRef.current;
    const selection = globalThis.getSelection?.();
    const none = () => {
      setFound(null);
      setNote(null);
    };
    if (!writes || !body || !selection || selection.isCollapsed || selection.rangeCount === 0)
      return none();
    const range = selection.getRangeAt(0);
    const quote = selectionQuote(body, range, title);
    // The action is placed against its own anchor, kept within the reader's width.
    const anchor = anchorRef.current;
    const reader = (body.closest(".reader") ?? body).getBoundingClientRect();
    const box = range.getBoundingClientRect();
    if (!quote || !anchor || (box.width === 0 && box.height === 0)) return none();
    const frame = anchor.getBoundingClientRect();
    const touch = document.documentElement.dataset.input === "touch";
    // Above the selection, or under it where there's no room above, and on a touch screen, whose
    // own selection menu stands above it.
    const above = !touch && box.top - reader.top > 44;
    setFound({
      quote,
      top: (above ? box.top - 40 : box.bottom + 8) - frame.top,
      left: Math.max(reader.left + 8, Math.min(box.left, reader.right - 160)) - frame.left,
    });
  }, [writes, bodyRef, title]);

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

  // A connection that stops being able to send takes the action away at once.
  const shown = writes ? found : null;

  const ask = useCallback(
    (quote: Quote) => {
      // The task's session as the gateway named it, as the message field reads it.
      const sessionId = bridge.getState().transcripts[place.taskKey]?.sessionId || undefined;
      const result = addQuote({ ...place, sessionId }, quote);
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
    [bridge, place, announce, onAsked],
  );

  // ⌘L with the selection in the reader: here it quotes, before the window's ⌘L would paste it.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (!command(event) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "l")
        return;
      event.preventDefault();
      ask(shown.quote);
    };
    body.addEventListener("keydown", onKey);
    return () => body.removeEventListener("keydown", onKey);
  }, [bodyRef, shown, ask]);

  // At the bound, the sentence that says so stands where the action was.
  const action =
    shown && writes && note ? (
      <p
        className="ask-note"
        role="status"
        data-testid="ask-note"
        style={{ top: shown.top, left: shown.left }}
      >
        {note}
      </p>
    ) : shown ? (
      // On a plate of the pane's own colour: nothing of the text it stands over shows at its edge.
      <span className="ask-plate" style={{ top: shown.top - 4, left: shown.left - 4 }}>
        <button
          type="button"
          className="button ask-about-this"
          data-variant="primary"
          data-size="sm"
          data-testid="ask-about-this"
          title={ASK_WORDS.title}
          // The press keeps the selection: it is what the action quotes.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => ask(shown.quote)}
        >
          {ASK_WORDS.action}
        </button>
      </span>
    ) : null;
  return (
    <span className="ask-anchor" ref={anchorRef}>
      {action}
    </span>
  );
}
