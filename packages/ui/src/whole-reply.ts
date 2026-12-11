// A reply appears whole: while a bot writes it, its words wait behind three dots, and when it is
// done the whole reply takes the dots' place in one short fade. The fade is for a reply this
// window saw being written, once; one loaded from history is simply there.

/** The replies seen being written here, by their message's id (or their run's), not yet shown. */
const written = new Set<string>();

/** A reply is being written: when it is shown whole, it arrives. */
export function seenWriting(id: string): void {
  written.add(id);
}

/** Whether the reply shown now was seen being written: true once, at its first drawing. */
export function arrivesWhole(id: string | null | undefined): boolean {
  return id != null && written.delete(id);
}
