// The cards of one task, from the engine's state. `selectMessageCards` is the
// engine's own view over the task's steps; this hook only feeds it the
// previous selection, so states move forward only, and the whole raw payload
// of a call whose payload was too long to travel with the snapshot.

import {
  BOT_MESSAGE_TOOL,
  selectMessageCards,
  type ClawtrateBridge,
  type SelectedCards,
  type Run,
  type Step,
  type StepRaw,
  type Transcript,
} from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_READS_IN_FLIGHT,
  rawOfStep,
  readOf,
  runStepKey,
  stepRawState,
  withRead,
  type Read,
  type StepRawState,
} from "./raw-reads.ts";

export type { StepRawState };

/** The engine's card selection for a task. */
export function selectCards(
  transcript: Pick<Transcript, "runs" | "approvals" | "linkedRuns" | "interSession">,
  rawOf: (step: Step, run: Run) => StepRaw | null,
  previous?: SelectedCards,
): SelectedCards {
  return selectMessageCards(
    {
      runs: transcript.runs,
      approvals: transcript.approvals,
      linkedRuns: transcript.linkedRuns,
      interSession: transcript.interSession,
    },
    { rawOf, ...(previous ? { previous } : {}) },
  );
}

/** The cards' states, to tell when the remembered selection needs replacing. */
function statesOf(cards: SelectedCards | undefined): string {
  if (!cards) return "";
  return [...cards.botMessages, ...cards.mcpCalls]
    .map((card) => `${card.id}:${card.state}:${card.correction}`)
    .join("|");
}

/**
 * Whether a step is a call whose card is drawn from its payload, so that is worth reading whole
 * when it did not travel with the snapshot. The engine's own calls draw from what the step keeps
 * of its record.
 */
export function isCardCall(step: Step): boolean {
  if (step.kind !== "tool" || !step.toolName) return false;
  if (step.messaged) return false;
  // A task start is not read whole: its card draws from what the step keeps of the call and its
  // result, and its Raw view reads the payload only when opened.
  return step.toolName === BOT_MESSAGE_TOOL;
}

export function useCards(
  taskKey: string,
  transcript: Transcript,
  invoke: ClawtrateBridge["invoke"],
) {
  // By run and step (`runStepKey`): a read is its own run's alone.
  const [reads, setReads] = useState<Map<string, Read>>(() => new Map());
  const asked = useRef(new Set<string>());

  const read = useCallback(
    (step: Step, runId: string) => {
      const key = runStepKey(runId, step.id);
      asked.current.add(`${key}#${step.correction}`);
      setReads((current) => withRead(current, key, { status: "loading" }));
      invoke({ type: "readStepRaw", key: taskKey, stepId: step.id, runId })
        .then((answer) =>
          setReads((current) => withRead(current, key, readOf(answer, step.correction))),
        )
        .catch(() => setReads((current) => withRead(current, key, { status: "failed" })));
    },
    [invoke, taskKey],
  );

  // A finished call whose payload did not travel with the snapshot is read whole once.
  const steps = useMemo(
    () => transcript.runs.flatMap((run) => run.steps.map((step) => ({ step, runId: run.id }))),
    [transcript.runs],
  );
  // At most `MAX_READS_IN_FLIGHT` at once, inside the engine's own gate; the rest follow.
  useEffect(() => {
    let free =
      MAX_READS_IN_FLIGHT - [...reads.values()].filter((each) => each.status === "loading").length;
    for (const { step, runId } of steps) {
      if (free <= 0) break;
      if (step.raw !== null || !isCardCall(step)) continue;
      if (step.status === "running" || step.status === "waiting") continue;
      if (asked.current.has(`${runStepKey(runId, step.id)}#${step.correction}`)) continue;
      read(step, runId);
      free -= 1;
    }
    // Forget attempts for steps the task no longer keeps, or for a corrected result.
    const kept = new Set(
      steps.map(({ step, runId }) => `${runStepKey(runId, step.id)}#${step.correction}`),
    );
    for (const key of asked.current) if (!kept.has(key)) asked.current.delete(key);
  }, [steps, reads, read]);

  const rawOf = useCallback(
    (step: Step, run: Run): StepRaw | null => rawOfStep(step, reads, runStepKey(run.id, step.id)),
    [reads],
  );

  // The last selection, so a card's state only moves forward: the engine's
  // own `previous` input. It is replaced when a card's state changes.
  const [previous, setPrevious] = useState<SelectedCards | undefined>(undefined);
  const { runs, approvals, linkedRuns, interSession } = transcript;
  const selected = useMemo(
    () => selectCards({ runs, approvals, linkedRuns, interSession }, rawOf, previous),
    [runs, approvals, linkedRuns, interSession, rawOf, previous],
  );
  // Adjusted while rendering, as React does for state that follows other state;
  // the engine keeps states forward-only, so this settles after one pass.
  if (statesOf(selected) !== statesOf(previous)) setPrevious(selected);

  /** The raw payload a card's Raw shows, of its run when named, read whole when needed. */
  const rawState = useCallback(
    (stepId: string, runId?: string): StepRawState => {
      const found = steps.find(
        (each) => each.step.id === stepId && (runId === undefined || each.runId === runId),
      );
      if (!found) return stepRawState(undefined, reads, () => {});
      const load = (step: Step) => read(step, found.runId);
      return stepRawState(found.step, reads, load, runStepKey(found.runId, stepId));
    },
    [steps, reads, read],
  );

  /** A card whose call finished but whose payload is still being read is not drawn yet. */
  const settledRaw = useCallback(
    (stepId: string, runId: string): boolean => {
      const step = steps.find((each) => each.step.id === stepId && each.runId === runId)?.step;
      if (!step || step.raw || step.messaged) return true;
      if (step.status === "running" || step.status === "waiting") return true;
      const known = reads.get(runStepKey(runId, stepId));
      return known !== undefined && known.status !== "loading";
    },
    [steps, reads],
  );

  return useMemo(
    () => ({ selected, rawState, settledRaw, rawOf }),
    [selected, rawState, settledRaw, rawOf],
  );
}
