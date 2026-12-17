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

// Only the row's own layout tells us when it has rewrapped. The content and
// viewport can report their new widths in either order. Later growth at that
// width must leave the reader alone.
export function rewrappedPlace(
  place: ReadingPlace | null,
  key: string,
  from: number | undefined,
  to: number,
  following: boolean,
): ReadingPlace | null {
  if (following || place?.key !== key || !from || !to || Math.abs(from - to) < 0.5) return null;
  return place;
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
