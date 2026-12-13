import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * A live region's place on the machine it speaks for (#2652). `machine` is the engine or gateway
 * last verified, by its id (the shell's): on a confirmed change of it to another, `clear` empties
 * the region as the render happens, so nothing said on the machine before is left to be read. The
 * first one verified, or a reconnect to the same one, changes nothing. It answers whether a write
 * was made in a render of the selection still on now: each confirmed change begins a selection of
 * its own, so a press made before it, its answer late, says nothing after, even once the machine
 * it was made on is chosen again.
 */
export function useMachineChange(machine: string | null, clear: () => void): () => boolean {
  // The machine verified now, and how many confirmed changes came before it (as Routines' mount).
  const [selection, setSelection] = useState({ machine, since: 0 });
  if (machine !== null && machine !== selection.machine) {
    const changed = selection.machine !== null;
    setSelection({ machine, since: selection.since + (changed ? 1 : 0) });
    if (changed) clear();
  }
  const now = useRef(selection.since);
  useLayoutEffect(() => {
    now.current = selection.since;
  }, [selection.since]);
  return useCallback(() => now.current === selection.since, [selection.since]);
}
