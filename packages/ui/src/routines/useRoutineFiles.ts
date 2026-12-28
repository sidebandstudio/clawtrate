// The files a routine keeps, read as its page or its editor opens (#6698): the state every window
// is sent has only their ids.
import type { ConnectionState, Routine, RoutineFile } from "@clawtrate/core";
import { useState } from "react";
import { useBridge } from "../bridge.tsx";
import { useKeyedRead } from "./read.ts";

export type RoutineFiles =
  | { status: "none" }
  | { status: "loading" }
  | { status: "error"; error: string; retry: () => void }
  | { status: "ready"; files: RoutineFile[] };

const NONE: RoutineFile[] = [];

/**
 * An answer is shown only for this routine, as it is now, on this engine: one for another, or for the
 * version before a change, never stands in for it. Read again on each connection; what was read
 * stays meanwhile, and while the engine is away.
 */
export function useRoutineFiles(
  routine: Routine | undefined,
  { status, hello, gatewayId, target }: ConnectionState,
): RoutineFiles {
  const bridge = useBridge();
  // A file found gone changes no version, only the count of those.
  const of = routine?.fileIds?.length
    ? JSON.stringify([
        gatewayId,
        target,
        routine.id,
        routine.change,
        routine.fileIds,
        routine.lostFiles,
      ])
    : null;
  const connected = status === "connected";
  const [read, retry] = useKeyedRead(of !== null && connected ? `${hello}:${of}` : null, () =>
    bridge.invoke({ type: "readRoutine", id: routine!.id, stamp: { gatewayId, target } }),
  );
  const [kept, setKept] = useState<{ of: string; files: RoutineFile[] } | null>(null);
  if (of === null) return { status: "none" };
  if (read.status === "error") return { ...read, retry };
  if (read.status === "ready" && read.value === null)
    return { status: "error", error: "This routine was deleted.", retry };
  if (read.status === "ready" && read.value) {
    // The state follows at once where it lists this routine; one it doesn't is opened again.
    if (read.value.change !== routine!.change)
      return { status: "error", error: "This routine changed since it was opened.", retry };
    const files = read.value.files ?? NONE;
    if (kept?.of !== of || kept.files !== files) setKept({ of, files });
    return { status: "ready", files };
  }
  if (kept?.of === of) return { status: "ready", files: kept.files };
  return connected
    ? { status: "loading" }
    : { status: "error", error: "Clawtrate isn't connected.", retry };
}
