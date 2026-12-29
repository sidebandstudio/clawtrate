// What the Computer tab says of the task's browser (docs/design/work-pane.md, sections 16 and 19).
// Nothing here is kept in the state: it is a view over a transcript.

import type { Step } from "./runs.ts";
import type { Transcript } from "./types.ts";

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
