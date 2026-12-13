import type { ConnectionState } from "@clawtrate/core";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * The engine or gateway last verified, by its id, by the shell's own rule (`lastVerified` in
 * `Shell.tsx`): it starts at the connection's id, becomes the id the connection has while it is
 * connected, and is kept while the connection is away. For a view that reads only the connection.
 */
export function useLastVerified(connection: ConnectionState): string | null {
  const [verified, setVerified] = useState<string | null>(connection.gatewayId);
  const now = connection.status === "connected" ? connection.gatewayId : null;
  if (now !== null && now !== verified) setVerified(now);
  return now ?? verified;
}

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
