// Where the rows of a chat stand, read once for each version of its list. Every finished run asks
// where its message and the person's next one are, at every update of a chat, and a long chat has
// hundreds of runs (#7205). A list is replaced when a row changes and never changed in place, so
// while the live answer grows the same places serve.

type Row = { id: string; role: string };
type Places = {
  /** Each row's index by its id: the first one's, where two share it. */
  at: ReadonlyMap<string, number>;
  /** For each index, that of the first person's message there or after it, or -1. */
  person: readonly number[];
};

const held = new WeakMap<readonly Row[], Places>();

function placesOf(rows: readonly Row[]): Places {
  const kept = held.get(rows);
  if (kept) return kept;
  const at = new Map<string, number>();
  const person: number[] = [];
  let next = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const { id, role } = rows[i]!;
    if (role === "user") next = i;
    at.set(id, i);
    person[i] = next;
  }
  const places = { at, person };
  held.set(rows, places);
  return places;
}

/** The index of the row with this id, or -1. */
export const rowAt = (rows: readonly Row[], id: string | null): number =>
  id === null ? -1 : (placesOf(rows).at.get(id) ?? -1);

/** The index of the first person's message at `from` or after it, or -1. */
export const personRowFrom = (rows: readonly Row[], from: number): number =>
  placesOf(rows).person[from] ?? -1;
