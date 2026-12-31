import {
  MAX_QUOTE_CHARS,
  QUOTE_CUT_WORDS,
  type ReplyQuote,
  type Transcript,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { addQuote, keepQuoteComment, quoteComment, type QuotePlace } from "./quotes.ts";
import { DRAWN_BRIEF, quotedInBrief, selectedInBrief, storedWordsOf } from "./brief/quote.ts";
import { ASK_WORDS, inSight } from "./work/ask-about-this.tsx";
import { openFoldsAround } from "./folds.ts";
import { keepShown } from "./reading-line.ts";
import { cutBlocks } from "./work/code-lines.ts";

const MARKDOWN =
  '.msg[data-role="assistant"] > .bubble > [data-markdown], .msg[data-role="assistant"] > .bubble > .cut-text > [data-markdown]';
const OMIT =
  'details:not([open]), [aria-hidden="true"], [hidden], .visually-hidden, button, textarea, .reply-code-head, .reply-code-note, .card, .thought, svg, [data-counted], [data-generated], [data-footnotes]';
const BLOCK = "p,pre,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,div[data-counted]";

// Keep a mapping in both directions. Range.toString() includes hidden nodes and
// loses the breaks between blocks. The Markdown source also includes link targets. Without `tags`,
// what the reply shows of its tags is left out, as an app and an engine from before #6971 do. So it
// is for a selection in a reply drawn in part: the engine reads the whole, where a tag that shows
// here can have its other half.
//
// `text` is the reply as the engine counts it (`replyWords`), whatever is drawn of it: an element
// that shows other words than the reply's own says those in `data-counted`, empty for words the app
// adds, and in `data-counted-untagged` what they are without `tags` where that differs. A block cut
// short has its whole text in `cutBlocks`. A selection never takes words of either that aren't on the
// screen: the quote ends before them.
export function passage(unit: HTMLElement, target: Range | ReplyQuote, takesTags: boolean) {
  const tags = takesTags && !(target instanceof Range && unit.querySelector("[data-in-part]"));
  const omit = tags ? OMIT : `${OMIT}, [data-reply-tag]`;
  const spans: {
    node: Node;
    start: number;
    offset: number;
    length: number;
    /** Shows the block's end that these words are in. */
    open?: () => void;
  }[] = [];
  // Drawn as the reply has them, though inside an element that says what it counts.
  const same = new Set<Node>();
  let text = "";
  let first = -1;
  let last = -1;
  let block: Element | null = null;
  // Selected words were followed by some that aren't on the screen.
  let unseen = false;
  let ended = false;
  let cut: { pre: Element; from: number } | null = null;
  const enter = (current: Element) => {
    if (block && current !== block && !text.endsWith("\n")) text += "\n";
    block = current;
  };
  const standIn = (node: Element, words: string, open?: () => void) => {
    if (!words) return;
    spans.push({
      node,
      start: text.length,
      offset: 0,
      length: words.length,
      ...(open && { open }),
    });
    text += words;
    unseen = first >= 0;
  };
  const endCut = () => {
    if (!cut) return;
    const { pre, from } = cut;
    const whole = cutBlocks.get(pre)!;
    standIn(pre, whole.text.replace(/\n$/, "").slice(text.length - from), whole.showAll);
    cut = null;
  };
  // A message said on a call is its words on its line under the call's row.
  const roots = unit.matches(".call-line")
    ? unit.querySelectorAll(".call-line-words")
    : unit.querySelectorAll(MARKDOWN);
  for (const root of roots) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const parent = node.parentElement!;
      if (cut && !cut.pre.contains(node)) endCut();
      if (node instanceof Element && !parent.closest(omit)) {
        const counted =
          (tags ? null : node.getAttribute("data-counted-untagged")) ??
          node.getAttribute("data-counted");
        if (counted) {
          const drawn = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let own = drawn.nextNode();
          while (own && own.nodeValue !== counted) own = drawn.nextNode();
          if (own) same.add(own);
          else {
            enter(node.closest(BLOCK) ?? root);
            const inline = !node.matches(BLOCK);
            const words = !inline ? counted : counted.replace(/[ \n\t\r]+/g, " ");
            standIn(
              node,
              inline && (!text || /[ \n]$/.test(text)) ? words.replace(/^ /, "") : words,
            );
          }
        } else if (cutBlocks.has(node)) {
          enter(node);
          cut = { pre: node, from: text.length };
        }
      }
      if (node instanceof HTMLBRElement && !node.closest(omit) && node.getClientRects().length) {
        text += "\n";
        continue;
      }
      if (
        !(node instanceof Text) ||
        !node.length ||
        (parent.closest(omit) && !same.has(node)) ||
        !parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      )
        continue;
      const part = document.createRange();
      part.selectNodeContents(node);
      if (!part.getClientRects().length) continue;
      enter(parent.closest(BLOCK) ?? root);
      const selected = target instanceof Range && target.intersectsNode(node);
      const begin = selected && target.startContainer === node ? target.startOffset : 0;
      const end = selected && target.endContainer === node ? target.endOffset : node.length;
      const pre = parent.closest("pre");
      const tokens = pre
        ? [{ index: 0, 0: node.data }]
        : node.data.matchAll(/[ \n\t\r]+|[^ \n\t\r]+/g);
      for (const token of tokens) {
        const offset = token.index;
        const raw = token[0];
        const space = !pre && /^[ \n\t\r]/.test(raw);
        if (space && (!text || /[ \n]$/.test(text))) continue;
        const shown = space ? " " : raw;
        if (selected && begin < offset + raw.length && end > offset && end > begin && !ended) {
          // Only spaces before what isn't seen: the quote begins after it.
          if (unseen && !text.slice(first, last).trim()) {
            first = -1;
            unseen = false;
          }
          if (unseen) ended = true;
          else {
            if (first < 0) first = text.length + (space ? 0 : Math.max(0, begin - offset));
            last = text.length + (space ? 1 : Math.min(end - offset, raw.length));
          }
        }
        spans.push({ node, start: text.length, offset, length: shown.length });
        text += shown;
      }
    }
    endCut();
  }
  if (!(target instanceof Range)) {
    first = target.at;
    last = first + target.text.length;
    if (text.slice(first, last) !== target.text) return null;
  }
  if (first < 0 || !text.slice(first, last).trim()) return null;
  const start = spans.find((s) => s.start + s.length > first);
  const end = spans.findLast((s) => s.start < last);
  if (!start || !end) return null;
  const range = document.createRange();
  if (start.node instanceof Text) range.setStart(start.node, start.offset + first - start.start);
  else range.setStartBefore(start.node);
  if (end.node instanceof Text) range.setEnd(end.node, end.offset + last - end.start);
  else range.setEndAfter(end.node);
  const folded = spans.flatMap((s) =>
    s.open && s.start < last && s.start + s.length > first ? [s.open] : [],
  );
  const words = text.slice(first, last);
  const kept = words.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/, "");
  return {
    range,
    at: first,
    text: kept,
    cut: words.length > kept.length,
    folded,
    ...(tags && { tags: true as const }),
  };
}

type SelectionQuote = Omit<NonNullable<ReturnType<typeof passage>>, "folded"> & {
  messageId: string;
  focus: HTMLElement;
  tags?: true;
};

export function QuoteAction({
  wrap,
  place,
  bot,
  empty,
  reason,
  full,
  tags,
  send,
}: {
  wrap: HTMLElement;
  place: QuotePlace;
  bot: string;
  empty: boolean;
  reason: string | null;
  full: boolean;
  /** The engine takes a place that counts the reply's tags. */
  tags: boolean;
  send: () => void;
}) {
  const [selected, setSelected] = useState<SelectionQuote | null>(null);
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) return;
    const read = () => {
      const selection = window.getSelection();
      const range =
        selection?.rangeCount === 1 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      const common = range?.commonAncestorContainer;
      const element = common instanceof Element ? common : common?.parentElement;
      const root = element?.closest(MARKDOWN);
      // A brief drawn as a brief: only its rows' words, at their place in the stored reply.
      const brief = root ? null : element?.closest<HTMLElement>(DRAWN_BRIEF);
      const unit = (root ?? brief)?.closest<HTMLElement>(".msg-unit[data-message]");
      if (
        !range ||
        !unit ||
        root?.closest(OMIT) ||
        !wrap.querySelector(".transcript-inner")?.contains(unit)
      )
        return setSelected(null);
      const found = brief ? selectedInBrief(brief, range) : passage(unit, range, tags);
      setSelected(
        found && {
          ...found,
          messageId: unit.dataset.message!,
          focus: (brief ?? unit.querySelector<HTMLElement>(".msg"))!,
        },
      );
    };
    document.addEventListener("selectionchange", read);
    return () => document.removeEventListener("selectionchange", read);
  }, [wrap, editing, tags]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!selected || !el) return;
    const { range } = selected;
    const position = () => {
      const sight = wrap.getBoundingClientRect();
      const rects = Array.from(range.getClientRects());
      const visible = rects.filter((rect) => inSight([rect], sight));
      // Hidden, the box would take the keyboard with it: while a comment is written it stays at the
      // edge its passage went past (#7274).
      const end = visible.at(-1) ?? (editing ? rects.at(-1) : undefined);
      el.hidden = !visible.length && !editing;
      if (!end) return;
      if (visible.length) {
        const above = end.bottom + el.offsetHeight + 8 > sight.bottom;
        const top = above ? visible[0]!.top - el.offsetHeight - 8 : end.bottom + 8;
        el.style.top = Math.max(4, top - sight.top) + "px";
      } else {
        // Clear of the header, as what the chat scrolls to is.
        const chat = wrap.querySelector(".transcript");
        const clear = chat ? Number.parseFloat(getComputedStyle(chat).scrollPaddingTop) || 4 : 4;
        const lowest = sight.height - el.offsetHeight - 8;
        el.style.top = Math.max(clear, Math.min(end.bottom + 8 - sight.top, lowest)) + "px";
      }
      el.style.left =
        Math.max(4, Math.min(sight.width - el.offsetWidth - 4, end.right - sight.left - 16)) + "px";
    };
    position();
    const size = new ResizeObserver(position);
    size.observe(wrap);
    size.observe(el);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    if (editing) {
      CSS.highlights.set("quoting", new Highlight(range));
      window.getSelection()?.removeAllRanges();
      field.current?.focus({ preventScroll: true });
    }
    const key = (event: KeyboardEvent) => {
      const focus = document.activeElement;
      if (
        !el.contains(focus) &&
        (editing || (focus !== document.body && !selected.focus.contains(focus)))
      )
        return;
      if (
        event.key === "Tab" &&
        !editing &&
        !event.shiftKey &&
        !el.hidden &&
        el.querySelector("button") &&
        !el.contains(document.activeElement)
      ) {
        event.preventDefault();
        el.querySelector("button")?.focus({ preventScroll: true });
      }
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        window.getSelection()?.removeAllRanges();
        setEditing(false);
        setSelected(null);
        selected.focus.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      size.disconnect();
      if (editing) CSS.highlights.delete("quoting");
    };
  }, [selected, editing, wrap]);
  if (!selected) return null;
  const canSend = empty && reason === null;
  const add = (now: boolean) => {
    const { messageId, text, at, cut, tags: counted } = selected;
    if (
      addQuote(place, {
        title: bot,
        where: null,
        text,
        cut,
        reply: {
          ...{ messageId, at, comment: field.current?.value ?? "" },
          ...(counted && { tags: counted }),
        },
      }) !== "added"
    )
      return;
    setEditing(false);
    setSelected(null);
    if (now) send();
  };
  return createPortal(
    <div className="quote-action" ref={box}>
      {full ? (
        <div role="status" className="quote-box">
          {ASK_WORDS.full}
        </div>
      ) : editing ? (
        <div className="quote-box" role="group" aria-label="Quote">
          <textarea
            key={place.sessionId}
            ref={field}
            data-keeps-words=""
            defaultValue={quoteComment(place, selected)}
            onChange={(event) => keepQuoteComment(place, selected, event.target.value)}
            maxLength={MAX_QUOTE_CHARS}
            rows={2}
            placeholder="Add an optional comment…"
            aria-label="Comment"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              // A held key sends nothing, and adds nothing to the draft (#5578).
              if (event.repeat) return;
              const now = event.metaKey || event.ctrlKey;
              if (!now || canSend) add(now);
            }}
          />
          {reason && <div role="status">{reason}</div>}
          <div className="quote-buttons">
            {canSend && (
              <button type="button" className="button" data-size="sm" onClick={() => add(true)}>
                Send
              </button>
            )}
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="primary"
              onClick={() => add(false)}
            >
              Add to draft
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="primary"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setEditing(true)}
        >
          Quote
        </button>
      )}
    </div>,
    wrap,
  );
}

type QuoteJump = {
  scroll: HTMLElement;
  anchor: string;
  quote: ReplyQuote;
  top: number;
  before?: string;
};
const Jump = createContext<{
  open: (jump: QuoteJump) => void;
  status: { anchor: string; words: string } | null;
} | null>(null);

/** Keys that scroll the transcript from inside it: the reader's own move, as a wheel's is. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

export function QuoteNavigation({
  children,
  transcript,
  loadingEarlier,
  askEarlier,
  onOpen,
  jumps,
}: {
  children: ReactNode;
  transcript: Transcript;
  loadingEarlier: boolean;
  askEarlier: (source: "quote") => boolean;
  /** A quote's original is to be found: every message is drawn. */
  onOpen: () => void;
  /** Jumps to the latest message in this window, including a send from its composer. */
  jumps: number;
}) {
  const [pending, setPending] = useState<QuoteJump | null>(null);
  const [status, setStatus] = useState<{ anchor: string; words: string } | null>(null);
  const [back, setBack] = useState<{
    anchor: string;
    scroll: HTMLElement;
    top: number;
    ranges: Range[];
  } | null>(null);

  // The newest action wins (#3401): Jump to latest, a send or the reader's own scrolling drops a
  // quote still waiting for its page, with what it would say, light and offer as Back. The page
  // itself still comes.
  // The outbox also changes when someone queues a message on another device or window.
  const [seen, setSeen] = useState(jumps);
  if (seen !== jumps) {
    setSeen(jumps);
    if (pending) {
      setPending(null);
      setStatus(null);
    }
  }
  useEffect(() => {
    if (!pending) return;
    const { scroll } = pending;
    const moved = (event: Event) => {
      if (event.type === "keydown" && !SCROLL_KEYS.has((event as KeyboardEvent).key)) return;
      // Pressed on the scroller itself, not on what it holds: its scroll bar.
      if (event.type === "pointerdown" && event.target !== scroll) return;
      setPending(null);
      setStatus(null);
    };
    const kinds = ["wheel", "touchmove", "keydown", "pointerdown"];
    for (const kind of kinds) scroll.addEventListener(kind, moved, { passive: true });
    return () => {
      for (const kind of kinds) scroll.removeEventListener(kind, moved);
    };
  }, [pending]);

  const first = transcript.items[0]?.id;
  // The read can finish before the desktop delivers its batched snapshot. Wait for
  // a new first message, but don't request the same page twice if nothing changed.
  const waiting = pending?.before !== undefined && pending.before === first && transcript.hasMore;
  useEffect(() => {
    if (!pending || loadingEarlier || !waiting) return;
    const timer = setTimeout(() => {
      setStatus({ anchor: pending.anchor, words: "Couldn't load earlier messages." });
      setPending(null);
    }, 2000);
    return () => clearTimeout(timer);
  }, [pending, loadingEarlier, waiting]);

  useEffect(() => {
    if (!pending || loadingEarlier || waiting) return;
    // Measure once the transcript has restored the reader's place after a prepend.
    const frame = requestAnimationFrame(() => {
      const { scroll, anchor, quote, top } = pending;
      const report = (words: string) => setStatus({ anchor, words });
      const unit = scroll.querySelector<HTMLElement>(
        // A message's unit in the chat, or its line under a call's row.
        ':is(.msg-unit, .call-line)[data-message="' + CSS.escape(quote.messageId) + '"]',
      );
      const known = transcript.items.some((item) => item.messageId === quote.messageId);
      if (unit) {
        openFoldsAround(unit);
        // A brief drawn as a brief finds the quote by its place in the stored reply's words.
        const brief = unit.querySelector<HTMLElement>(DRAWN_BRIEF);
        const words = brief ? storedWordsOf(brief) : undefined;
        const found = brief ? null : passage(unit, quote, quote.tags === true);
        if (found?.folded.length) {
          // Behind a block's Show all: open it, and look again once it is drawn.
          for (const open of found.folded) open();
          setPending({ ...pending });
          return;
        }
        const ranges = brief
          ? words === undefined
            ? null
            : quotedInBrief(brief, words, quote)
          : [found?.range].filter((range) => range !== undefined);
        if (ranges?.length) {
          setStatus(null);
          setBack({ anchor, scroll, top, ranges });
        } else report("Original unavailable.");
      } else if (!known && first && askEarlier("quote")) {
        report("Loading earlier messages…");
        setPending({ ...pending, before: first });
        return;
      } else if (
        known ||
        transcript.hasMore ||
        transcript.earlierLimit ||
        transcript.startsInRun ||
        transcript.status !== "ready" ||
        transcript.behind
      ) {
        report("This reply isn't shown here.");
      } else report("Original unavailable.");
      setPending(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pending, transcript, loadingEarlier, waiting, first, askEarlier]);

  useLayoutEffect(() => {
    if (!back) return;
    const { scroll, ranges } = back;
    const rect = ranges[0]!.getClientRects()[0]!;
    scroll.scrollBy(0, rect.top - scroll.getBoundingClientRect().top - scroll.clientHeight / 3);
    keepShown(ranges[0]!.startContainer);
    CSS.highlights.set("quoted", new Highlight(...ranges));
    const timer = setTimeout(() => CSS.highlights.delete("quoted"), 2200);
    return () => {
      clearTimeout(timer);
      CSS.highlights.delete("quoted");
    };
  }, [back]);

  return (
    <Jump.Provider
      value={{
        status,
        open: (next) => {
          onOpen();
          setStatus(null);
          setPending(next);
        },
      }}
    >
      {children}
      {back &&
        createPortal(
          <button
            type="button"
            className="button quote-back"
            data-size="sm"
            onClick={() => {
              const button = back.scroll.querySelector<HTMLButtonElement>(
                '[data-quote-anchor="' + CSS.escape(back.anchor) + '"]',
              );
              if (button) {
                back.scroll.scrollBy(0, button.getBoundingClientRect().top - back.top);
                keepShown(button);
                button.focus({ preventScroll: true });
              }
              setBack(null);
            }}
          >
            Back
          </button>,
          back.scroll.parentElement!,
        )}
    </Jump.Provider>
  );
}

export function SentReplyQuotes({
  messageKey,
  quotes,
}: {
  messageKey: string;
  quotes: ReplyQuote[];
}) {
  const jump = useContext(Jump);
  return (
    <div className="sent-quotes">
      {quotes.map((quote, i) => {
        const anchor = messageKey + ":" + i;
        return (
          <div key={i} className="quoted-passage">
            <button
              type="button"
              data-quote-anchor={anchor}
              onClick={({ currentTarget: button }) =>
                jump?.open({
                  scroll: button.closest<HTMLElement>(".transcript")!,
                  anchor,
                  quote,
                  top: button.getBoundingClientRect().top,
                })
              }
            >
              <b>
                {quote.from ?? "Bot"}
                {quote.cut && " · " + QUOTE_CUT_WORDS}
              </b>
              <span>{quote.text}</span>
            </button>
            {quote.comment && <p>{quote.comment}</p>}
            {jump?.status?.anchor === anchor && <p role="status">{jump.status.words}</p>}
          </div>
        );
      })}
    </div>
  );
}
