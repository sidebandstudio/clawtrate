// "Ask about this" (#1370): text selected in an item open in the Work pane, in rendered Markdown,
// in the code view or in a PDF's text, becomes a passage above the message field of the task the
// item belongs to, with one press. The action shows by the selection while there is one, and ⌘L
// with the selection in the reader does the same. What is taken is the selection's plain text:
// never the item's markup, and never the code view's line numbers, which name its lines instead;
// a PDF's passage names its page or pages.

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
import { canOperate } from "../access.ts";
import { command } from "../Composer.tsx";
import { menuHasKeyboard } from "../window-keys.ts";
import { addQuote, type QuotePlace } from "../quotes.ts";
import { takesChats } from "../whose.ts";
import { shortcutKeys } from "../shortcut-keys.ts";
import { pdfQuote, type PagePiece } from "./pdf-quote.ts";
import { allLayers, sameSelection } from "./pdf-selection.ts";
import { officeWhere } from "./office-quote.ts";

export const ASK_WORDS = {
  action: "Ask about this",
  title: () => shortcutKeys("Ask about this (⌘L)"),
  added: (title: string) => `Quoted ${title} in your message`,
  full: `One message can quote ${MAX_QUOTES} passages. Send it, or remove one, to quote more.`,
} as const;

/** A selection the action is offered for: its passage, and where the action stands. */
type Found = {
  quote: Quote;
  top: number;
  left: number;
  /** The selection is out of the viewer's sight: nothing is drawn, and ⌘L still quotes it. */
  hidden: boolean;
};

/** One page's layer's text for the part of `range` over it: a line break for each of its line ends. */
function layerText(layer: Element, range: Range): string {
  const part = document.createRange();
  part.selectNodeContents(layer);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
    part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
    part.setEnd(range.endContainer, range.endOffset);
  if (part.collapsed) return "";
  const piece = part.cloneContents();
  let text = "";
  const walk = document.createTreeWalker(piece, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue ?? "";
    else if ((node as Element).tagName === "BR") text += "\n";
  }
  return text;
}

/**
 * The pages of the PDF in `body` that `range` covers, each with the text its layer gives. A page
 * the selection runs over keeps its text while the selection lasts (`pdf-selection.ts`), within
 * the viewer's budget; past it, a page that gave its text back gives nothing here, so the passage
 * and its pages are what is still selected.
 */
function pdfPieces(body: Element, range: Range): PagePiece[] | null {
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const list = element?.closest(".pdf-pages") ?? element?.closest(".pdf-page")?.parentElement;
  if (!list || !body.contains(list) || !list.matches(".pdf-pages")) return null;
  return [...list.querySelectorAll<HTMLElement>(":scope > .pdf-page[data-page]")].flatMap(
    (page) => {
      const layer = page.querySelector(".pdf-text");
      return layer && range.intersectsNode(page)
        ? [{ page: Number(page.dataset.page) + 1, text: layerText(layer, range) }]
        : [];
    },
  );
}

/** The code view's line that holds `node`, counted from 1, or null outside its lines. */
function lineOf(view: Element, node: Node, offset: number): number | null {
  // A selection that starts or ends between two lines names the line after it.
  const at = node === view ? (view.childNodes[offset] ?? view.lastChild) : node;
  const element = at instanceof Element ? at : at?.parentElement;
  const line = element?.closest(".code-line");
  if (!line || !view.contains(line)) return null;
  return [...view.children].indexOf(line) + 1;
}

/** Range.toString joins adjacent cells. Work on just the selected parts, including partial cells. */
function previewText(preview: Element, range: Range): string {
  const common = range.commonAncestorContainer;
  if (
    preview.matches(".pptx-deck") ||
    !(common instanceof Element) ||
    !common.querySelector("th, td")
  )
    return range.toString();

  const piece = range.cloneContents();
  // Word draws some borders as empty rows of their own.
  for (const rule of piece.querySelectorAll('tr[aria-hidden="true"]')) rule.remove();
  // Starting at the end of a cell leaves an empty copy. A cell containing the common ancestor
  // isn't cloned, so the first cell in the copy then belongs to a nested table.
  const start = range.startContainer;
  const from = start instanceof Element ? start : start.parentElement;
  const startCell = from?.closest("th, td");
  const first = piece.querySelector("th, td");
  if (first?.textContent === "" && startCell?.textContent && !startCell.contains(common))
    first.remove();

  for (const cell of piece.querySelectorAll("th, td")) {
    if (cell.previousElementSibling) cell.before("\t");
  }
  // A selection can include the heading before the table or the paragraph after it.
  for (const table of piece.querySelectorAll("table")) table.before("\n");
  for (const row of piece.querySelectorAll("tr")) row.after("\n");
  return piece.textContent ?? "";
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
  // A presentation names its slide and a Word document its heading; rendered Markdown, nothing.
  if (preview && body.contains(preview))
    return quoteOf(previewText(preview, range), title, officeWhere(preview, range) ?? null);
  const pieces = pdfPieces(body, range);
  if (pieces) return pdfQuote(pieces, title);
  return null;
}

/** A box on screen, as a selection's rectangles and a viewer's are given. */
type Box = {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
};

/**
 * Whether any of a selection's own rectangles, one for each piece of text selected, is in sight:
 * not its whole box, which spans a page between with none of its text selected.
 */
export function inSight(
  rects: Iterable<Box>,
  sight: Pick<Box, "top" | "bottom" | "left" | "right">,
): boolean {
  for (const rect of rects)
    if (
      (rect.width > 0 || rect.height > 0) &&
      rect.bottom >= sight.top &&
      rect.top <= sight.bottom &&
      rect.right >= sight.left &&
      rect.left <= sight.right
    )
      return true;
  return false;
}

/** A range across pages includes whole page and canvas boxes, even on a blank page. */
function pdfTextInSight(viewer: Element, range: Range, sight: DOMRect): boolean {
  const part = document.createRange();
  for (const layer of viewer.querySelectorAll(".pdf-text:not(:empty)")) {
    if (!range.intersectsNode(layer) || !inSight([layer.getBoundingClientRect()], sight)) continue;
    const text = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      part.setStart(node, node === range.startContainer ? range.startOffset : 0);
      part.setEnd(node, node === range.endContainer ? range.endOffset : node.textContent!.length);
      if (!part.collapsed && inSight(part.getClientRects(), sight)) return true;
    }
  }
  return false;
}

/**
 * The action for a selection in `bodyRef`'s reader: the button by the selection, or the sentence
 * that says one message holds no more, to be drawn right after the reader's body (so Tab reaches
 * it from there), in an element that is positioned. A passage added moves nothing: the person
 * stays with the file, and the message field takes focus where it can be reached (#3864).
 * Offered only where the conversation has a message field: on a connection that can send, with a bot
 * that takes this person's messages, and not in another person's chat. `ask`
 * adds a passage made elsewhere in the reader (a table's selected cells) the same way, or is null
 * where nothing is offered.
 */
export function useAskAboutThis({
  bridge,
  bodyRef,
  title,
  place,
  announce,
}: {
  bridge: ClawtrateBridge;
  bodyRef: RefObject<HTMLElement | null>;
  title: string;
  place: QuotePlace;
  announce: (text: string) => void;
}): { action: ReactNode; ask: ((quote: Quote) => "added" | "full" | "nowhere") | null } {
  const [found, setFound] = useState<Found | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /**
   * Where the action is placed from: a positioned line of no height after the reader's body, so
   * the reader itself is left unpositioned and nothing else in it is placed against it.
   */
  const anchorRef = useRef<HTMLSpanElement>(null);
  const { taskKey } = place;
  const writes = useSyncExternalStore(
    useCallback((listener: () => void) => bridge.subscribe(listener), [bridge]),
    () => {
      const { connection, bots, tasksByBot } = bridge.getState();
      const bot = bots.find((each) => tasksByBot[each.id]?.some(({ key }) => key === taskKey));
      const task = bot && tasksByBot[bot.id]!.find(({ key }) => key === taskKey);
      return (
        canOperate(connection) &&
        !connection.onlyReads &&
        !task?.cantWrite &&
        (bot === undefined || takesChats(bot))
      );
    },
  );

  // Select all lets distant pages release their text. Keep the original bounded passage
  // and its page numbers while scrolling changes which pages are drawn.
  const selectedPdf = useRef<{ matches: ReturnType<typeof sameSelection>; quote: Quote } | null>(
    null,
  );
  const read = useCallback(() => {
    const body = bodyRef.current;
    const selection = globalThis.getSelection?.();
    const none = () => {
      setFound(null);
      setNote(null);
    };
    if (!writes || !body || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      selectedPdf.current = null;
      return none();
    }
    const range = selection.getRangeAt(0);
    const saved = selectedPdf.current;
    const same = saved !== null && saved.matches(range) && body.contains(range.startContainer);
    const quote = same ? saved.quote : selectionQuote(body, range, title);
    if (!same)
      selectedPdf.current =
        quote && allLayers(range, body) ? { matches: sameSelection(range), quote } : null;
    // The action is placed against its own anchor, kept within the reader's width, and in a
    // PDF within its viewer, zoomed or scrolled sideways.
    const anchor = anchorRef.current;
    const reader = (body.closest(".reader") ?? body).getBoundingClientRect();
    const box = range.getBoundingClientRect();
    if (!quote || !anchor || (box.width === 0 && box.height === 0)) return none();
    const start = range.startContainer;
    const viewer = (start instanceof Element ? start : start.parentElement)?.closest(".pdf-scroll");
    const sight = viewer?.getBoundingClientRect();
    const frame = anchor.getBoundingClientRect();
    const touch = document.documentElement.dataset.input === "touch";
    const top = sight ? sight.top : reader.top;
    const bottom = sight ? sight.bottom : Infinity;
    const left = sight ? sight.left : reader.left;
    const right = sight ? sight.right : reader.right;
    // Above the selection, or under it where there's no room above, and on a touch screen, whose
    // own selection menu stands above it; never outside the viewer.
    const above = !touch && box.top - top > 44;
    const at = Math.min(Math.max(above ? box.top - 40 : box.bottom + 8, top + 4), bottom - 40);
    setFound({
      quote,
      top: at - frame.top,
      left: Math.max(left + 8, Math.min(box.left, right - 160)) - frame.left,
      // Out of the viewer's sight: none of its text above, below or, zoomed in, beside it.
      hidden:
        viewer && sight
          ? !pdfTextInSight(viewer, range, sight)
          : !inSight(range.getClientRects(), { top, bottom, left, right }),
    });
  }, [writes, bodyRef, title]);

  useEffect(() => {
    document.addEventListener("selectionchange", read);
    // The body's own scroll, and the pane's, move the selection.
    window.addEventListener("scroll", read, true);
    window.addEventListener("resize", read);
    return () => {
      selectedPdf.current = null;
      document.removeEventListener("selectionchange", read);
      window.removeEventListener("scroll", read, true);
      window.removeEventListener("resize", read);
    };
  }, [read]);

  // After a jump, the scroll event can arrive before the selected page draws its text.
  const hidden = found?.hidden;
  useEffect(() => {
    if (!hidden) return;
    const pages = bodyRef.current?.querySelector(".pdf-pages");
    if (!pages) return;
    const observer = new MutationObserver(read);
    observer.observe(pages, { childList: true, subtree: true });
    read();
    return () => observer.disconnect();
  }, [hidden, bodyRef, read]);

  // A connection that stops being able to send takes the action away at once.
  const shown = writes ? found : null;

  const ask = useCallback(
    (quote: Quote): "added" | "full" | "nowhere" => {
      // The task's session as the gateway named it, as the message field reads it.
      const sessionId = bridge.getState().transcripts[place.taskKey]?.sessionId || undefined;
      const result = addQuote({ ...place, sessionId }, quote);
      if (result === "full") {
        setNote(ASK_WORDS.full);
        announce(ASK_WORDS.full);
        return result;
      }
      if (result !== "added") return result;
      setNote(null);
      globalThis.getSelection?.()?.removeAllRanges();
      setFound(null);
      announce(ASK_WORDS.added(quote.title));
      return result;
    },
    [bridge, place, announce],
  );

  // ⌘L with the selection in the reader: here it quotes, before the window's ⌘L would paste it.
  // A key in the reader's body is heard on the document, once the body's own handlers have had
  // it: a table whose selected cells make a passage quotes them and takes the key
  // (`TableView.tsx`).
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (!command(event) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "l")
        return;
      if (
        event.defaultPrevented ||
        !body.contains(event.target as Node | null) ||
        menuHasKeyboard()
      )
        return;
      event.preventDefault();
      ask(shown.quote);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bodyRef, shown, ask]);

  // At the bound, the sentence that says so stands where the action was.
  const action = shown?.hidden ? null : shown && writes && note ? (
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
        title={ASK_WORDS.title()}
        // The press keeps the selection: it is what the action quotes.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => ask(shown.quote)}
      >
        {ASK_WORDS.action}
      </button>
    </span>
  ) : null;
  return {
    action: (
      <span className="ask-anchor" ref={anchorRef}>
        {action}
      </span>
    ),
    ask: writes ? ask : null,
  };
}
