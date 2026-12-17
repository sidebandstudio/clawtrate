// Structural-sharing incremental patches for ClawtrateState over IPC and WebSocket bridges.
// Compares consecutive immutable state snapshots by object identity so only changed top-level
// slices, map entries, and active transcript runs cross the wire, while preserving object identity
// for every unchanged slice on the receiver.
import type { Run } from "./runs.ts";
import type { ClawtrateState, Task, Transcript } from "./types.ts";

export type RecordPatch<T> = {
  set?: Record<string, T>;
  del?: string[];
};

export type RunsPatch = {
  len: number;
  set: Record<number, Run>;
};

export type TranscriptPatch = {
  set?: Partial<Transcript>;
  del?: (keyof Transcript)[];
  runs?: RunsPatch;
};

export type TranscriptsPatch = {
  set?: Record<string, Transcript>;
  patch?: Record<string, TranscriptPatch>;
  del?: string[];
};

export type StatePatch = {
  set?: Partial<ClawtrateState>;
  del?: (keyof ClawtrateState)[];
  tasksByBot?: RecordPatch<Task[]>;
  transcripts?: TranscriptsPatch;
};

function diffRecord<T>(
  prev: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>,
): RecordPatch<T> | null {
  if (prev === next) return null;
  let set: Record<string, T> | undefined;
  let del: string[] | undefined;
  for (const key of Object.keys(next)) {
    const nextVal = next[key];
    if (!Object.prototype.hasOwnProperty.call(prev, key) || !Object.is(prev[key], nextVal)) {
      (set ??= {})[key] = nextVal!;
    }
  }
  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      (del ??= []).push(key);
    }
  }
  if (set === undefined && del === undefined) return null;
  return { ...(set !== undefined && { set }), ...(del !== undefined && { del }) };
}

function applyRecordPatch<T>(
  prev: Readonly<Record<string, T>>,
  patch: RecordPatch<T>,
): Record<string, T> {
  const next: Record<string, T> = { ...prev };
  if (patch.del !== undefined) {
    for (let i = 0; i < patch.del.length; i += 1) delete next[patch.del[i]!];
  }
  if (patch.set !== undefined) {
    for (const key of Object.keys(patch.set)) next[key] = patch.set[key]!;
  }
  return next;
}

function diffRuns(prev: readonly Run[], next: readonly Run[]): RunsPatch | "same" | null {
  if (prev === next) return "same";
  const set: Record<number, Run> = {};
  let changed = 0;
  for (let i = 0; i < next.length; i += 1) {
    if (i >= prev.length || prev[i] !== next[i]) {
      set[i] = next[i]!;
      changed += 1;
    }
  }
  if (changed === 0 && prev.length === next.length) return "same";
  // If more than half of runs changed (e.g. initial load or shift), send the whole array instead.
  if (next.length > 0 && changed * 2 > next.length) return null;
  return { len: next.length, set };
}

function diffTranscript(prev: Transcript, next: Transcript): TranscriptPatch | null {
  if (prev === next) return null;
  let set: Record<string, unknown> | undefined;
  let del: (keyof Transcript)[] | undefined;
  let runs: RunsPatch | undefined;
  const prevRec = prev as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;

  for (const key of Object.keys(nextRec)) {
    const nextVal = nextRec[key];
    const hadPrev = Object.prototype.hasOwnProperty.call(prevRec, key);
    if (hadPrev && Object.is(prevRec[key], nextVal)) continue;
    if (key === "runs" && Array.isArray(prev.runs) && Array.isArray(next.runs)) {
      const runsPatch = diffRuns(prev.runs, next.runs);
      if (runsPatch === "same") continue;
      if (runsPatch !== null) {
        runs = runsPatch;
        continue;
      }
    }
    if (nextVal === undefined) {
      if (hadPrev) (del ??= []).push(key as keyof Transcript);
    } else {
      (set ??= {})[key] = nextVal;
    }
  }
  for (const key of Object.keys(prevRec)) {
    if (!Object.prototype.hasOwnProperty.call(nextRec, key) && prevRec[key] !== undefined) {
      (del ??= []).push(key as keyof Transcript);
    }
  }
  if (set === undefined && del === undefined && runs === undefined) return null;
  return {
    ...(set !== undefined && { set: set as Partial<Transcript> }),
    ...(del !== undefined && { del }),
    ...(runs !== undefined && { runs }),
  };
}

function applyTranscriptPatch(prev: Transcript, patch: TranscriptPatch): Transcript {
  const next: Record<string, unknown> = { ...prev };
  if (patch.del !== undefined) {
    for (let i = 0; i < patch.del.length; i += 1) delete next[patch.del[i]!];
  }
  if (patch.set !== undefined) {
    const set = patch.set as Record<string, unknown>;
    for (const key of Object.keys(set)) next[key] = set[key];
  }
  if (patch.runs !== undefined) {
    const runs = prev.runs.slice(0, patch.runs.len);
    runs.length = patch.runs.len;
    for (const idx of Object.keys(patch.runs.set)) {
      const i = Number(idx);
      runs[i] = patch.runs.set[i]!;
    }
    next.runs = runs;
  }
  return next as unknown as Transcript;
}

function diffTranscripts(
  prev: Readonly<Record<string, Transcript>>,
  next: Readonly<Record<string, Transcript>>,
): TranscriptsPatch | null {
  if (prev === next) return null;
  let set: Record<string, Transcript> | undefined;
  let patch: Record<string, TranscriptPatch> | undefined;
  let del: string[] | undefined;

  for (const key of Object.keys(next)) {
    const nextVal = next[key]!;
    if (!Object.prototype.hasOwnProperty.call(prev, key)) {
      (set ??= {})[key] = nextVal;
    } else {
      const prevVal = prev[key]!;
      if (prevVal === nextVal) continue;
      const trPatch = diffTranscript(prevVal, nextVal);
      if (trPatch !== null) (patch ??= {})[key] = trPatch;
    }
  }
  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      (del ??= []).push(key);
    }
  }
  if (set === undefined && patch === undefined && del === undefined) return null;
  return {
    ...(set !== undefined && { set }),
    ...(patch !== undefined && { patch }),
    ...(del !== undefined && { del }),
  };
}

/**
 * Compute an incremental JSON-safe patch from `prev` to `next`, or `null` when both states are
 * identical by reference across every field.
 */
export function diffState(prev: ClawtrateState, next: ClawtrateState): StatePatch | null {
  if (prev === next) return null;
  let set: Record<string, unknown> | undefined;
  let del: (keyof ClawtrateState)[] | undefined;
  let tasksByBot: RecordPatch<Task[]> | undefined;
  let transcripts: TranscriptsPatch | undefined;

  const prevRec = prev as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;

  for (const key of Object.keys(nextRec)) {
    const nextVal = nextRec[key];
    const hadPrev = Object.prototype.hasOwnProperty.call(prevRec, key);
    if (hadPrev && Object.is(prevRec[key], nextVal)) continue;

    if (key === "tasksByBot") {
      const recPatch = diffRecord(prev.tasksByBot, next.tasksByBot);
      if (recPatch !== null) tasksByBot = recPatch;
      continue;
    }
    if (key === "transcripts") {
      const trsPatch = diffTranscripts(prev.transcripts, next.transcripts);
      if (trsPatch !== null) transcripts = trsPatch;
      continue;
    }
    if (nextVal === undefined) {
      if (hadPrev) (del ??= []).push(key as keyof ClawtrateState);
    } else {
      (set ??= {})[key] = nextVal;
    }
  }
  for (const key of Object.keys(prevRec)) {
    if (!Object.prototype.hasOwnProperty.call(nextRec, key) && prevRec[key] !== undefined) {
      (del ??= []).push(key as keyof ClawtrateState);
    }
  }

  if (
    set === undefined &&
    del === undefined &&
    tasksByBot === undefined &&
    transcripts === undefined
  ) {
    return null;
  }
  return {
    ...(set !== undefined && { set: set as Partial<ClawtrateState> }),
    ...(del !== undefined && { del }),
    ...(tasksByBot !== undefined && { tasksByBot }),
    ...(transcripts !== undefined && { transcripts }),
  };
}

/** Apply `patch` to `prev`, preserving exact object identity for every unchanged slice. */
export function applyStatePatch(prev: ClawtrateState, patch: StatePatch): ClawtrateState {
  const next: Record<string, unknown> = { ...prev };
  if (patch.del !== undefined) {
    for (let i = 0; i < patch.del.length; i += 1) delete next[patch.del[i]!];
  }
  if (patch.set !== undefined) {
    const set = patch.set as Record<string, unknown>;
    for (const key of Object.keys(set)) next[key] = set[key];
  }
  if (patch.tasksByBot !== undefined) {
    next.tasksByBot = applyRecordPatch(prev.tasksByBot, patch.tasksByBot);
  }
  if (patch.transcripts !== undefined) {
    const trs: Record<string, Transcript> = { ...prev.transcripts };
    if (patch.transcripts.del !== undefined) {
      for (let i = 0; i < patch.transcripts.del.length; i += 1) {
        delete trs[patch.transcripts.del[i]!];
      }
    }
    if (patch.transcripts.set !== undefined) {
      for (const key of Object.keys(patch.transcripts.set)) {
        trs[key] = patch.transcripts.set[key]!;
      }
    }
    if (patch.transcripts.patch !== undefined) {
      for (const key of Object.keys(patch.transcripts.patch)) {
        const existing = trs[key];
        if (existing !== undefined) {
          trs[key] = applyTranscriptPatch(existing, patch.transcripts.patch[key]!);
        }
      }
    }
    next.transcripts = trs;
  }
  return next as unknown as ClawtrateState;
}
