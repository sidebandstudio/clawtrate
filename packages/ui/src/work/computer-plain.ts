// What the Computer tab leaves out on a gateway without the computer plugin, and what its
// gateway-desktop line says (issue #1243): rows with nothing to report are absent there, and the
// desktop line speaks only when something is wrong. A gateway with the plugin keeps every row.

import {
  callFromStep,
  computerWords as words,
  lineOf,
  type ComputerState,
  type MachineFacts,
  type Run,
  type Step,
} from "@clawtrate/core";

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

/** Which of the machine's fixed rows are shown. */
export function machineRows(facts: {
  withoutPlugin: boolean;
  /** The latest exec approval's target, or null when the task has none. */
  target: { host: string | null; nodeId: string | null } | null;
  /** The bot's command place as read; null until read. */
  setting: { host: string | null } | null;
  /** The browser row's words, or null when nothing is known. */
  browser: string | null;
}): { target: boolean; setting: boolean; browser: boolean } {
  if (!facts.withoutPlugin) return { target: true, setting: facts.setting !== null, browser: true };
  const named =
    facts.target !== null &&
    (facts.target.nodeId !== null ||
      ["node", "sandbox", "gateway"].includes(facts.target.host ?? ""));
  return {
    target: named,
    // Unset is nothing to report; a place that is set, `auto` included, is.
    setting: facts.setting !== null && facts.setting.host !== null,
    browser: facts.browser !== null,
  };
}

/**
 * What "Prepare it again" found: a failure, with its reason, kept while the tab lives (the gateway
 * gives the reason only to the prepare, and retires the desktop after it).
 */
export type PrepareTried = { reason: string | null };

export type DesktopLine =
  | { kind: "unavailable"; detail: string | null }
  | {
      kind: "prepare-failed";
      detail: string | null;
      /** The tab has been opened again since: Prepare it again is offered again. */
      again: boolean;
    };

/**
 * The gateway desktop's line. A desktop that isn't prepared and gives no reason is only idle (the
 * gateway retires it a minute after its last use): nothing is said, unless a prepare of it failed.
 * A failed prepare says so with the reason the prepare gave; it offers nothing more until the tab
 * is opened again (`again`), when it offers Prepare it again beside the same statement.
 */
export function desktopLine(
  desktop: MachineFacts["desktop"],
  tried: PrepareTried | null,
  again = false,
): DesktopLine | null {
  if (tried) return { kind: "prepare-failed", detail: words.reasonDetail(tried.reason), again };
  if (!desktop || desktop.available || !desktop.error) return null;
  return { kind: "unavailable", detail: words.reasonDetail(desktop.error) };
}

/** What a prepare's own answer is: a failure kept, with its reason, or nothing to say. */
export function prepareResult(desktop: MachineFacts["desktop"]): PrepareTried | null {
  return desktop && !desktop.available ? { reason: desktop.error } : null;
}

/**
 * What a later read makes of a kept failure: only a read begun after the prepare answered, and
 * that says the desktop is available, ends it. Anything older, or still not available (after a
 * failed prepare the gateway retires the desktop and gives no reason), leaves it.
 */
export function afterRead(
  tried: PrepareTried | null,
  desktop: MachineFacts["desktop"],
  newer: boolean,
): PrepareTried | null {
  return newer && desktop?.available ? null : tried;
}
