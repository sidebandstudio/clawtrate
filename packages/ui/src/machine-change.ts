import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * A live region's place on the machine it speaks for (#2652). `machine` is the engine or gateway
 * last verified, by its id (the shell's): on a confirmed change of it, `clear` empties the region
 * as the render happens, so nothing said on the machine before is left to be read. The first one
 * verified, or a reconnect to the same one, changes nothing. It answers whether the machine of the
 * render a write was made in is still the one now: a press made before, its answer late, says
 * nothing on the machine after.
 */
export function useMachineChange(machine: string | null, clear: () => void): () => boolean {
  const [spokenOn, setSpokenOn] = useState(machine);
  if (machine !== spokenOn) {
    setSpokenOn(machine);
    if (spokenOn !== null) clear();
  }
  const now = useRef(machine);
  useLayoutEffect(() => {
    now.current = machine;
  }, [machine]);
  return useCallback(() => now.current === machine, [machine]);
}
