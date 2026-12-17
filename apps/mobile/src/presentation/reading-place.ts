// Folding, unfolding or turning the phone rewraps the message being read. The list
// keeps its row in place, but the same number of points into it now shows different
// words. Keep the share already read, as when coming back to a task from Recent.

/** A row of the chat as laid out: its key, its top and its height, in the scroll content's points. */
export type RowBox = { key: string; y: number; height: number };

/**
 * The reader's place: the row at the top of the view, and how far below that
 * row's top the view starts. `into` is negative when the view starts in the
 * space above the row.
 */
export type ReadingPlace = { key: string; into: number; height: number };

/** The place for a scroll offset, from the rows in order; null at the very start or with no rows. */
export function readingPlace(rows: readonly RowBox[], scrollY: number): ReadingPlace | null {
  if (scrollY <= 0) return null;
  const row = rows.find((r) => r.y + r.height > scrollY);
  return row ? { key: row.key, into: scrollY - row.y, height: row.height } : null;
}

export type Rewrap = {
  view: number;
  content: number;
  place: ReadingPlace | null;
  fallback?: boolean;
};

const sameWidth = (a: number, b: number) => Math.abs(a - b) < 0.5;

// Either layout can arrive first, before a resize scroll clamps the old offset.
// A second resize inherits the first place. A drag between layouts cancels it.
export function resized(
  was: Rewrap,
  part: "view" | "content",
  width: number,
  place: ReadingPlace | null,
): Rewrap {
  if (!width || sameWidth(was[part], width)) return was;
  const start = was.view > 0 && sameWidth(was.view, was.content);
  return {
    ...was,
    [part]: width,
    fallback: false,
    place: was.place ?? (start ? place : null),
  };
}

// The content width alone can still describe the previous layout of the row.
export function rewrapped(at: Rewrap, rowWidth = at.view): boolean {
  return sameWidth(at.view, at.content) && sameWidth(at.view, rowWidth);
}

/**
 * The scroll offset that shows a place again once the rows have moved: the
 * same share of its row when the view started inside it, the same distance
 * above it otherwise, within 0 and the furthest the view can scroll. Null when
 * the row is gone.
 */
export function offsetFor(
  place: ReadingPlace,
  rows: readonly RowBox[],
  maxScroll: number,
  coveredTop = 0,
): number | null {
  const row = rows.find((r) => r.key === place.key);
  if (!row) return null;
  const into =
    place.into > 0 && place.height > 0 ? (place.into / place.height) * row.height : place.into;
  return Math.min(Math.max(0, maxScroll), Math.max(0, row.y + into - coveredTop));
}

/**
 * The smallest scroll that shows a row whole between the band over the top of the view and its
 * foot, `gap` clear of each (search.md §9: a message opened from Search). A row already in view
 * stays put; one taller than the room left shows from its top.
 */
export function revealOffset(
  row: { y: number; height: number },
  at: { scrollY: number; view: number; content: number; band: number; gap: number },
): number {
  const { scrollY, view, content, band, gap } = at;
  const top = row.y - band - gap;
  const bottom = row.y + row.height + gap - view;
  const y = top < scrollY ? top : bottom > scrollY ? Math.min(bottom, top) : scrollY;
  return Math.max(0, Math.min(Math.max(0, content - view), y));
}
