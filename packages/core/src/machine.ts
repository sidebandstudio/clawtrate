// What the Computer tab says about what a task's work did (docs/design/work-pane.md, sections 16
// and 19): the task's recent actions and commands from its steps. Nothing here is kept in the
// state: these are views over a transcript.

import { callFromStep } from "./action-feed.ts";
import { screenControlRefusal } from "./actions.ts";
import type { Run, Step } from "./runs.ts";
import type { Transcript } from "./types.ts";

const isCommand = (step: Step) =>
  step.toolName === "exec" || step.toolName === "bash" || step.commandBearing === true;

// Recent actions and commands ---------------------------------------------------------------

export type RecentAction = {
  stepId: string;
  at: number | null;
  kind: "web" | "command";
  title: string;
  running: boolean;
  /** The call failed. */
  failed: boolean;
  /** What started the run, when the gateway establishes it; null for the person's own message. */
  trigger: { kind: "routine" } | { kind: "bot"; name: string } | null;
};

const isBrowser = (step: Step) => step.toolName === "browser";

/** Whether the task used the browser tool, and whether a browser call is running now (F-139). */
export function browserUse(transcript: Pick<Transcript, "runs"> | undefined): {
  used: boolean;
  active: boolean;
} {
  let used = false;
  let active = false;
  for (const run of transcript?.runs ?? []) {
    for (const step of run.steps) {
      if (!isBrowser(step)) continue;
      used = true;
      if (step.status === "running" || step.status === "waiting") active = true;
    }
  }
  return { used, active };
}

/**
 * Whether a `computer` call is running on the gateway's own computer now, in any task read here:
 * a call that names a node or an environment, in its arguments or its result, runs on that
 * computer instead. (A later call keeps the computer an earlier one chose without naming it.)
 */
export function computerWorking(
  transcripts: Readonly<Record<string, Pick<Transcript, "runs">>>,
): boolean {
  return Object.values(transcripts).some((transcript) =>
    transcript.runs.some((run) =>
      run.steps.some(
        (step) =>
          step.toolName === "computer" &&
          (step.status === "running" || step.status === "waiting") &&
          typeof step.details?.nodeId !== "string" &&
          step.args?.target !== "node" &&
          typeof step.args?.node !== "string" &&
          typeof step.args?.environmentId !== "string",
      ),
    ),
  );
}

/**
 * A run's trigger, only where something ties it to that run: a routine by the task's own key
 * (every run of a routine's task is the routine's), and another bot by the message the run
 * belongs under (`Run.anchorItemId`, which the gateway's key for the message names). With no
 * such tie it is blank, never the last message before the run.
 */
function triggerOf(
  key: string,
  run: Run,
  transcript: Pick<Transcript, "interSession">,
): RecentAction["trigger"] {
  if (/:cron:[^:]+:run:/.test(key)) return { kind: "routine" };
  if (!run.anchorItemId) return null;
  const message = transcript.interSession.find((each) => each.itemId === run.anchorItemId);
  if (!message) return null;
  const name = message.senderLabel ?? message.senderAgentId;
  return name ? { kind: "bot", name } : null;
}

/** The task's browser and command actions, newest first. */
export function recentActions(
  transcript: Pick<Transcript, "runs" | "interSession" | "sessionKey">,
  title: (step: Step, run: Run) => string,
): RecentAction[] {
  const out: RecentAction[] = [];
  for (const run of transcript.runs) {
    const trigger = triggerOf(transcript.sessionKey, run, transcript);
    for (const step of run.steps) {
      const web = isBrowser(step);
      if (!web && !isCommand(step)) continue;
      out.push({
        stepId: step.id,
        at: step.startedAt ?? step.endedAt,
        kind: web ? "web" : "command",
        title: title(step, run),
        running: step.status === "running" || step.status === "waiting",
        failed: step.status === "failed",
        trigger,
      });
    }
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/**
 * The task's newest finished browser call, when it failed: its step and the reason the gateway
 * gave (`reason` reads it, as the step's card does). Null when the newest one succeeded, or the
 * task has none. Only a call whose result the gateway confirmed counts: one a stopped run closed
 * without an answer (`unknown`) hides nothing before it.
 */
export function browserFailure(
  transcript: Pick<Transcript, "runs"> | undefined,
  reason: (step: Step, run: Run) => string,
): { stepId: string; reason: string } | null {
  let newest: { step: Step; run: Run; at: number } | null = null;
  for (const run of transcript?.runs ?? [])
    for (const step of run.steps) {
      if (!isBrowser(step) || (step.status !== "done" && step.status !== "failed")) continue;
      const at = step.endedAt ?? step.startedAt ?? 0;
      if (!newest || at >= newest.at) newest = { step, run, at };
    }
  if (!newest || newest.step.status !== "failed") return null;
  return { stepId: newest.step.id, reason: reason(newest.step, newest.run) };
}

/**
 * Whether the task's newest finished `computer` call is one the gateway refused because the
 * screen driver it chose can't run (`screenControlRefusal`, #1780). A later call that did
 * anything else ends it.
 */
export function screenControlRefusalOf(
  transcript: Pick<Transcript, "runs"> | undefined,
): "gateway" | "node" | null {
  let newest: { step: Step; run: Run; at: number } | null = null;
  for (const run of transcript?.runs ?? [])
    for (const step of run.steps) {
      if (step.toolName !== "computer" || (step.status !== "done" && step.status !== "failed"))
        continue;
      const at = step.endedAt ?? step.startedAt ?? 0;
      if (!newest || at >= newest.at) newest = { step, run, at };
    }
  return newest ? screenControlRefusal(callFromStep(newest.step, newest.run)) : null;
}
