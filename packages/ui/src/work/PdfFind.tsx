// Find in a PDF, drawn by its viewer (#1370): the reader's own Find bar over the pages, the search
// over every page's text (`pdf-find.ts`), matches marked in the text of the pages drawn, the
// current one more strongly, and Next and Previous taking the view to the match's page.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  PdfSearch,
  searchCount,
  searchedText,
  searchedQuery,
  searchNote,
  stepMatch,
  type PageRead,
  type SearchState,
} from "./pdf-find.ts";
import { readText, type PdfFile } from "./pdf.ts";
import { bringIntoView, findMatches } from "./reader-find.ts";
import { CURRENT_MARK, FindBar, MARKS, type PdfFindControl } from "./ReaderFind.tsx";

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = (): Highlights | null =>
  (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
const HighlightClass = (
  globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
).Highlight;

/** One page's searched text, read with the viewer's streamed, bounded reader; stopped at once. */
function pageReader(file: PdfFile): (page: number) => PageRead {
  return (page) => {
    let stopped = false;
    let reading: ReturnType<typeof readText> | null = null;
    const done = file.page(page + 1).then((proxy) => {
      if (stopped) throw new Error("stopped");
      reading = readText(proxy as never);
      return reading.done.then((text) => ({
        text: searchedText(text.content.items as Array<{ str?: string; hasEOL?: boolean }>),
        cut: text.cut,
      }));
    });
    return {
      done,
      cancel: () => {
        stopped = true;
        reading?.cancel();
      },
    };
  };
}

export function PdfFind({
  file,
  pages,
  control,
  scrollerRef,
  onGo,
}: {
  file: PdfFile;
  /** The pages shown, at most `MAX_PDF_PAGES`. */
  pages: number;
  control: PdfFindControl;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Take the view to a page, from 0. */
  onGo: (page: number) => void;
}) {
  // One search for the open file: its text kept while the file is open, within its budget.
  const search = useMemo(() => new PdfSearch(pages, pageReader(file)), [file, pages]);
  useEffect(() => () => search.stop(), [search]);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState | null>(null);
  const [current, setCurrent] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const { open, fieldRef, onClose } = control;

  // Reopened, Find searches again for what it holds: a search closed half way was stopped. The
  // pages already read are kept, so this is quick, and the view stays where it is.
  const queryRef = useRef(query);
  useLayoutEffect(() => {
    queryRef.current = query;
  });
  useEffect(() => {
    if (!open) return search.stop();
    fieldRef.current?.focus();
    fieldRef.current?.select();
    if (queryRef.current.trim()) search.run(queryRef.current, setState);
  }, [open, fieldRef, search]);

  const matches = useMemo(() => state?.matches ?? [], [state]);
  // Pages, from 0, the search says it didn't search: one it couldn't read or left out. Its words
  // aren't counted, so they aren't marked either.
  const unsearched = useMemo(
    () => new Set([...(state?.unread ?? []), ...(state?.leftOut ?? [])].map((page) => page - 1)),
    [state],
  );
  const match = matches[current];
  // The view moves to a match only when the person asks (a new query's first match, a step, a
  // step that wraps round to the same one included), never because more pages were read: each
  // ask takes the view to the match's page once, and brings its mark into view once it is drawn.
  const [ask, setAsk] = useState(0);
  const went = useRef(0);
  const shownFor = useRef(0);
  useEffect(() => {
    if (!open || !match || went.current === ask) return;
    went.current = ask;
    onGo(match.page);
  }, [open, match, ask, onGo]);

  // Mark the matches in the text drawn now, again whenever a page writes or lets go of its text.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const registry = highlights();
    if (!scroller || !registry || !HighlightClass) return;
    if (!open || !query.trim() || matches.length === 0) {
      registry.delete(MARKS);
      registry.delete(CURRENT_MARK);
      return;
    }
    const mark = () => {
      const all: Range[] = [];
      let currentRange: Range | null = null;
      for (const item of scroller.querySelectorAll<HTMLElement>(".pdf-page")) {
        const text = item.querySelector(".pdf-text");
        if (!text || !text.firstChild) continue;
        const page = Number(item.dataset.page);
        if (unsearched.has(page)) continue;
        const ranges = findMatches(text, searchedQuery(query)).ranges;
        all.push(...ranges);
        if (match && page === match.page) {
          // The current match is the same one among its page's matches, as far as the text drawn
          // holds them.
          const before = matches.slice(0, current).filter((each) => each.page === page).length;
          currentRange = ranges[Math.min(before, ranges.length - 1)] ?? null;
        }
      }
      registry.set(MARKS, new HighlightClass!(...all));
      if (currentRange) registry.set(CURRENT_MARK, new HighlightClass!(currentRange));
      else registry.delete(CURRENT_MARK);
      if (currentRange && shownFor.current !== ask) {
        shownFor.current = ask;
        bringIntoView(currentRange, 0);
      }
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(scroller, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open, query, matches, unsearched, match, current, ask, scrollerRef]);

  useEffect(
    () => () => {
      highlights()?.delete(MARKS);
      highlights()?.delete(CURRENT_MARK);
    },
    [],
  );

  if (!open) return null;
  const total = matches.length;
  return (
    <FindBar
      barRef={barRef}
      fieldRef={fieldRef}
      query={query}
      count={searchCount(state, current)}
      total={total}
      note={searchNote(state)}
      onQuery={(words) => {
        setQuery(words);
        setCurrent(0);
        setAsk((now) => now + 1);
        search.run(words, setState);
      }}
      onStep={(by) => {
        if (total === 0) return;
        setAsk((now) => now + 1);
        setCurrent((now) => stepMatch(now, by, total));
      }}
      onClose={onClose}
    />
  );
}
