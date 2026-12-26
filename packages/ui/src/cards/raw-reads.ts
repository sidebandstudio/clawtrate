// A call's raw payload as a view knows it: carried with the snapshot, or read whole with
// `readStepRaw` when it was too long to travel with it, and how many such reads a view keeps
// and has on their way. Apart from the hooks, so the desktop's cards and the iPhone's read the
// same way.

import type { Step, StepRaw, StepRead } from "@clawtrate/core";
import type { RawContent } from "./raw.ts";

/** A call's raw payload, as far as this view knows it. */
export type StepRawState =
  | {
      state: "available";
      raw: StepRaw | null;
      load: () => void;
      /** The gateway's cut of the payload, with the engine's reason, when that is all there is. */
      cut?: string;
    }
  | { state: "pending"; content: RawContent; load: () => void };

/** Whole reads a view keeps while it is mounted; older ones are read again when needed. */
export const MAX_READS = 24;
/** Whole reads a view has on their way at once; the engine refuses past its own `MAX_FULL_READS` (4). */
export const MAX_READS_IN_FLIGHT = 2;

export type Read =
  | { status: "loading" }
  | { status: "available"; raw: StepRaw; correction: number }
  /** Not readable now, with the engine's reason: not yet in history, not established, too large. */
  | { status: "not-yet"; reason: string }
  /** History holds it cut by the gateway: shown in Raw as cut, never used to decide a card's state. */
  | { status: "cut"; raw: StepRaw; reason: string; correction: number }
  | { status: "failed" };

/** What a whole read answered, kept for a view. Only `available` carries the step's whole payload. */
export function readOf(answer: StepRead | null, correction: number): Read {
  if (!answer) return { status: "failed" };
  switch (answer.status) {
    case "available":
      return { status: "available", raw: answer.raw, correction };
    case "cut-by-gateway":
      return { status: "cut", raw: answer.raw, reason: answer.reason, correction };
    case "not-available-yet":
    case "not-established":
    case "too-large-for-gateway":
      return { status: "not-yet", reason: answer.reason };
  }
}

/** What a view of several runs keeps a step's read under: another run can use the same step id. */
export const runStepKey = (runId: string, stepId: string) => JSON.stringify([runId, stepId]);

/** Keep at most `MAX_READS` reads, the newest: every way into the map goes through here. */
export function withRead(
  current: ReadonlyMap<string, Read>,
  key: string,
  read: Read,
): Map<string, Read> {
  const next = new Map(current);
  next.delete(key);
  next.set(key, read);
  while (next.size > MAX_READS) next.delete(next.keys().next().value as string);
  return next;
}

/**
 * A step's whole payload: the one it carries, else a whole read of this very result, kept under
 * `key` (`runStepKey` where the reads are of several runs).
 */
export function rawOfStep(
  step: Step,
  reads: ReadonlyMap<string, Read>,
  key: string = step.id,
): StepRaw | null {
  if (step.raw) return step.raw;
  const known = reads.get(key);
  return known?.status === "available" && known.correction === step.correction ? known.raw : null;
}

/**
 * The raw payload a card's Raw shows, from the reads kept under `key`, as `rawOfStep`; `read` reads
 * it whole, which `load` asks for when needed.
 */
export function stepRawState(
  step: Step | undefined,
  reads: ReadonlyMap<string, Read>,
  read: (step: Step) => void,
  key: string | undefined = step?.id,
): StepRawState {
  const known = key === undefined ? undefined : reads.get(key);
  const load = () => {
    if (step && !step.raw && known?.status !== "loading") read(step);
  };
  if (!step) {
    return {
      state: "pending",
      content: { state: "unavailable", reason: "This step is no longer kept here." },
      load,
    };
  }
  const raw = rawOfStep(step, reads, key);
  if (raw) return { state: "available", raw, load };
  if (!known || known.status === "loading") {
    return { state: "pending", content: { state: "loading" }, load };
  }
  if (known.status === "not-yet") {
    return { state: "pending", content: { state: "unavailable", reason: known.reason }, load };
  }
  // A cut read of an earlier result of the step is not this result's, as a whole read isn't.
  if (known.status === "cut") {
    return known.correction === step.correction
      ? { state: "available", raw: known.raw, load, cut: known.reason }
      : { state: "available", raw: null, load };
  }
  if (known.status === "failed") {
    return { state: "pending", content: { state: "failed", retry: () => read(step) }, load };
  }
  return { state: "available", raw: null, load };
}
