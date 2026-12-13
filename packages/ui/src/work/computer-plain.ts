// What the Computer tab leaves out on a gateway without the computer plugin (issue #1243): rows
// with nothing to report are absent there. A gateway with the plugin keeps every row.

import { callFromStep, lineOf, type ComputerState, type Run, type Step } from "@clawtrate/core";

/**
 * The gateway has no computer plugin: watching can't be offered, so it isn't. Only this
 * connection's hello says so, by a method list without the plugin's; a pane's `absent` from before
 * a reconnect, or a hello without a list, is not that answer, and the tab stays as for any gateway
 * whose plugin isn't known yet.
 */
export function withoutPlugin(computer: Pick<ComputerState, "plugin"> | undefined): boolean {
  return computer?.plugin === false;
}

/**
 * A failed browser call's reason, for "couldn't use the browser": the whole reason the step's card
 * line shortened, when it did. The "i" takes its first sentence (`reasonDetail`); a reason known only
 * as the short line ends with its ellipsis.
 */
export function browserReason(step: Step, run: Run): string {
  const line = lineOf(callFromStep(step, run));
  return line.uncut ?? line.detail;
}
