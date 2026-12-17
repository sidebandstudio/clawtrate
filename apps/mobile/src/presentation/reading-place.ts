// Where the reader is in a chat, kept for when they come back to it: the row at the top of the
// view and how far into it the view starts. The rows may have rewrapped or grown meanwhile, so the
// view goes back to that row and that share of it. Pure, so the unit tests cover it.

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
): number | null {
  const row = rows.find((r) => r.key === place.key);
  if (!row) return null;
  const into =
    place.into >= 0 && place.height > 0 ? (place.into / place.height) * row.height : place.into;
  return Math.min(Math.max(0, maxScroll), Math.max(0, row.y + into));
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
