// A comparison's lines (`compare.ts`), as the reader and Settings' "What's different" draw them.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { folded, foldWords, visibleText, type Part, type Row } from "./compare.ts";

/**
 * The lines drawn a step at a time: a comparison at its bounds holds about 3,300 of them, which
 * mounted at once is a task long enough to stall the page; each frame draws the next step, and
 * every line is drawn within a few frames, so Find finds in all of them.
 */
export const LINES_A_FRAME = 400;

/** The rows in a chunk the browser may leave undrawn while it is far from the view. */
export const CHUNK_ROWS = 100;

/** The rows shown, in chunks of `CHUNK_ROWS`. */
export const chunksOf = <T,>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK_ROWS) }, (_, at) =>
    items.slice(at * CHUNK_ROWS, (at + 1) * CHUNK_ROWS),
  );

/** What a changed line says to a screen reader before its words: which side has it. */
type Sides = { removed: string; added: string };
const FILES: Sides = { removed: "Only in the first file: ", added: "Only in the second file: " };

/** The lines, each change marked by its sign and its words, the long unchanged stretches folded. */
export function CompareLines({
  rows,
  wrap = true,
  sides = FILES,
}: {
  rows: readonly Row[];
  wrap?: boolean;
  sides?: Sides;
}) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  // Unwrapped, the comparison scrolls sideways as one; a fade at an edge says there is more there.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const box = scrollRef.current;
    if (!box) return;
    const left = !wrap && box.scrollLeft > 1;
    const right = !wrap && box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setMore((now) => (now.left === left && now.right === right ? now : { left, right }));
  }, [wrap]);
  useLayoutEffect(measure);
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [measure]);
  const shown = useMemo(() => folded(rows), [rows]);
  const [drawn, setDrawn] = useState(LINES_A_FRAME);
  useEffect(() => {
    if (drawn >= shown.length) return;
    const frame = requestAnimationFrame(() => setDrawn((now) => now + LINES_A_FRAME));
    return () => cancelAnimationFrame(frame);
  }, [drawn, shown.length]);
  return (
    <div
      className="compare-scroll"
      data-more-left={more.left || undefined}
      data-more-right={more.right || undefined}
    >
      <div
        className="diff compare-lines"
        ref={scrollRef}
        onScroll={measure}
        data-wrap={wrap || undefined}
        data-testid="compare-lines"
      >
        <div className="compare-rows" role="list">
          {chunksOf(shown.slice(0, drawn)).map((chunk, index) => (
            // Only the chunks near the view are laid out and drawn (`content-visibility`): turning
            // Wrap lines on or off costs the rows near the view, not every row of the comparison.
            <div className="compare-chunk" role="none" key={index}>
              {chunk.map((item, offset) => {
                const at = index * CHUNK_ROWS + offset;
                return item.kind === "fold" ? (
                  opened.has(at) ? (
                    item.rows.map((row, line) => (
                      <Line key={`${at}-${line}`} row={row} sides={sides} />
                    ))
                  ) : (
                    <div role="listitem" key={at}>
                      <button
                        type="button"
                        className="diff-hunk compare-fold"
                        aria-expanded="false"
                        onClick={() => setOpened((now) => new Set(now).add(at))}
                      >
                        <span className="compare-fold-words">{foldWords(item.rows.length)}</span>
                      </button>
                    </div>
                  )
                ) : (
                  <Line key={at} row={item} sides={sides} />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * One row, drawn again only when its own row changes: turning Wrap lines on or off changes the
 * list's own attribute alone, never 2,400 rows' worth of rendering.
 */
const Line = memo(function Line({ row, sides }: { row: Row; sides: Sides }) {
  const sign = row.kind === "removed" ? "−" : row.kind === "added" ? "+" : " ";
  const number = row.kind === "added" ? row.right : row.left;
  const parts: Part[] | null = row.kind === "same" ? null : row.parts;
  const Mark = row.kind === "removed" ? "del" : "ins";
  return (
    <div
      className="diff-line"
      role="listitem"
      data-kind={row.kind === "removed" ? "del" : row.kind === "added" ? "add" : "same"}
    >
      <span className="ln" aria-hidden="true">
        {number}
      </span>
      <span className="sign" aria-hidden="true">
        {sign}
      </span>
      <span className="lc">
        {row.kind !== "same" && <span className="visually-hidden">{sides[row.kind]}</span>}
        {parts
          ? parts.map((part, at) =>
              part.changed ? (
                <Mark key={at}>{visibleText(part.text)}</Mark>
              ) : (
                <span key={at}>{visibleText(part.text)}</span>
              ),
            )
          : visibleText(row.text)}
      </span>
    </div>
  );
});
