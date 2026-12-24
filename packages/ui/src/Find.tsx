// Find in the open conversation. Cmd/Ctrl+F opens a field in the title pill's
// place; every match is highlighted, the current one more strongly, and Enter
// and Shift+Enter step through them. Matches inside a folded group of steps
// count too, and the group opens when its match becomes the current one.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { keepRevealed, keepShown, leaveLanding, prepareHistoryJump } from "./reading-line.ts";
import { LIVE_FOLD, openLiveFold } from "./folds.ts";
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, SearchIcon } from "./icons.tsx";
import { foldCase } from "./work/reader-find.ts";

const ALL = "clawtrate-find";
const CURRENT = "clawtrate-find-current";

type Highlights = {
  get(name: string): Iterable<Range> | undefined;
  set(name: string, value: unknown): void;
  delete(name: string): void;
};
export const highlights = (): Highlights | null =>
  (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
export const HighlightClass = (
  globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
).Highlight;

/** Who gave a reaction: hidden until its badge is pointed at, so no match can be shown there. */
const UNSEEN = ".reaction-tip";

/** The nearest ancestor of `node` under `root` that is not laid out inline: its block. */
function blockOf(node: Node, root: Element, cache: Map<Element, boolean>): Element {
  for (
    let element = node.parentElement;
    element && element !== root;
    element = element.parentElement
  ) {
    let inline = cache.get(element);
    if (inline === undefined) {
      // Ordinary Markdown has known block boundaries even when offscreen. A
      // custom part, such as a task link, still follows its actual layout.
      if (element.matches(".md :is(p, li, td, th, pre, h1, h2, h3, h4, h5, h6)")) inline = false;
      else if (element.matches(".md :is(strong, em, del, a, code, .md-code-run)")) inline = true;
      else inline = getComputedStyle(element).display.startsWith("inline");
      cache.set(element, inline);
    }
    if (!inline) return element;
  }
  return root;
}

/**
 * Every case-insensitive occurrence of `needle` in the text under `root`. Text
 * reads as it is rendered: a phrase matches across inline markup (bold, a link,
 * inline code) inside one block, but never runs on from one block into the next
 * or across a line break. What matches `skip` under `root` is not read, and no match runs across it.
 */
export function findRanges(root: Element, needle: string, skip?: string): Range[] {
  const query = foldCase(needle);
  if (!query) return [];
  const ranges: Range[] = [];
  const cache = new Map<Element, boolean>();
  // Asking for a style inside every skipped turn would force the whole
  // transcript to lay out on the first keystroke. Only a match spanning
  // multiple text nodes needs to check that they share a block.
  const nodes: { node: Text; start: number }[] = [];
  let words = "";
  const search = () => {
    if (!words) return;
    const text = foldCase(words);
    let first = 0;
    let offset = 0;
    while (offset < text.length) {
      const from = text.indexOf(query, offset);
      if (from === -1) break;
      const to = from + query.length;
      while (first + 1 < nodes.length && nodes[first + 1]!.start <= from) first++;
      const start = nodes[first]!;
      let last = first;
      while (last + 1 < nodes.length && nodes[last + 1]!.start < to) last++;
      if (last !== first) {
        const block = blockOf(start.node, root, cache);
        let same = true;
        for (let i = first + 1; i <= last; i++) {
          if (blockOf(nodes[i]!.node, root, cache) !== block) {
            // A match may still start in the next block.
            offset = nodes[i]!.start;
            same = false;
            break;
          }
        }
        if (!same) continue;
      }
      const end = nodes[last]!;
      const range = document.createRange();
      range.setStart(start.node, from - start.start);
      range.setEnd(end.node, to - end.start);
      ranges.push(range);
      offset = to;
    }
    words = "";
    nodes.length = 0;
  };
  const skipped = (node: Node | null) =>
    skip !== undefined && node !== root && node instanceof Element && node.matches(skip);
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (node) => (skipped(node.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node instanceof HTMLBRElement ||
      (node instanceof Element && node.classList.contains("turn")) ||
      skipped(node)
    ) {
      search();
    } else if (node instanceof Text && node.data) {
      nodes.push({ node, start: words.length });
      words += node.data;
    }
  }
  search();
  return ranges;
}

/** Open the folded groups around a node, so a match inside one is drawn. Whether any was closed. */
function reveal(node: Node): boolean {
  let opened = false;
  for (let element = node.parentElement; element; element = element.parentElement) {
    if (element instanceof HTMLDetailsElement && !element.open) {
      element.open = true;
      opened = true;
    } else if (element.matches(LIVE_FOLD)) {
      openLiveFold(element);
      opened = true;
    }
  }
  return opened;
}

export function FindBar({
  scope,
  onClose,
}: {
  /** The conversation whose transcript is searched. */
  scope: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Range[]>([]);
  const [current, setCurrent] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  // Moving to a match lets go of a message opened from search, even when nothing has to scroll: the
  // fold a match opens would push the match out of view instead of that message (#4294). A search
  // run again because the transcript changed isn't the person's move, and doesn't (`again`).
  const again = useRef(false);
  const leave = useCallback(() => {
    again.current = false;
    const scroller = scope.current?.querySelector(".transcript");
    if (scroller) leaveLanding(scroller);
  }, [scope]);

  // Find on every keystroke, and again whenever the transcript's text changes.
  const show = useCallback((found: Range[]) => {
    setMatches(found);
    setCurrent((index) => (found.length === 0 ? 0 : Math.min(index, found.length - 1)));
  }, []);
  const queryRef = useRef(query);
  useEffect(() => {
    const section = scope.current;
    if (!section) return;
    let searched = section.querySelector(".transcript-inner");
    const observer = new MutationObserver((changes) => {
      if (!queryRef.current) return;
      const root = section.querySelector(".transcript-inner");
      // Updating the match count in the header must not trigger another search.
      if (root === searched && !changes.some(({ target }) => root?.contains(target))) return;
      searched = root;
      again.current = true;
      show(root ? findRanges(root, queryRef.current, UNSEEN) : []);
    });
    observer.observe(section, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [scope, show]);

  // Draw the highlights and bring the current match into view.
  useLayoutEffect(() => {
    const moved = !again.current;
    again.current = false;
    const registry = highlights();
    const match = matches[current];
    if (registry && HighlightClass) {
      registry.set(ALL, new HighlightClass(...matches));
      if (match) registry.set(CURRENT, new HighlightClass(match));
      else registry.delete(CURRENT);
    }
    if (!match) return;
    const opened = reveal(match.startContainer);
    prepareHistoryJump(match.startContainer);
    const scroller = scope.current?.querySelector<HTMLElement>(".transcript");
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    const at = match.getBoundingClientRect();
    // The protected band at the top keeps the header and the strip clear.
    const band = Number.parseFloat(
      getComputedStyle(scroller.firstElementChild ?? scroller).paddingTop,
    );
    const away = at.top < box.top + band || at.bottom > box.bottom - 80;
    if (away) scroller.scrollTop += at.top - box.top - band - (box.height - band) / 3;
    if (away || moved) keepShown(match.startContainer);
    // Only for the person's move: a run that ends folds its updates, and a chat that follows its end
    // goes on to the answer though the search run again opens them (#4410).
    if (opened && moved) keepRevealed(scroller);
  }, [matches, current, scope]);

  useEffect(
    () => () => {
      highlights()?.delete(ALL);
      highlights()?.delete(CURRENT);
    },
    [],
  );

  const step = useCallback(
    (by: number) => {
      if (matches.length === 0) return;
      leave();
      setCurrent((index) => (index + by + matches.length) % matches.length);
    },
    [matches.length, leave],
  );

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter or Escape that ends a text composition belongs to the input method.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const count = !query
    ? ""
    : matches.length === 0
      ? "No matches"
      : `${current + 1} of ${matches.length}`;

  return (
    <div className="find-bar" role="search" data-testid="find-bar">
      <SearchIcon />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => {
          queryRef.current = event.target.value;
          setQuery(event.target.value);
          setCurrent(0);
          const root = scope.current?.querySelector(".transcript-inner");
          const found = root ? findRanges(root, event.target.value, UNSEEN) : [];
          if (found.length > 0) leave();
          show(found);
        }}
        onKeyDown={onKey}
        placeholder="Find in conversation"
        aria-label="Find in conversation"
        autoComplete="off"
        spellCheck={false}
      />
      <span className="find-count" role="status" aria-live="polite">
        {count}
      </span>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={matches.length === 0}
        onClick={() => step(-1)}
      >
        <ArrowUpIcon />
      </button>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Next match"
        title="Next match (Enter)"
        disabled={matches.length === 0}
        onClick={() => step(1)}
      >
        <ArrowDownIcon />
      </button>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Close find"
        title="Close (Esc)"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}
