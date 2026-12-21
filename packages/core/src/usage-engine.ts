// Reading usage and keeping warning budgets, on the client's connection
// (docs/design/controls.md, sections 16 and 17). Everything is `operator.read`
// except writing a budget, which is a user preference and needs
// `operator.write` (`users.prefs.set`), as the rail's arrangement does.
//
// What it keeps (`state.usage`): the budgets as the gateway holds them, each
// budget's count for its current period, and the limits providers report.
// Reports for a page are answers, read when asked and never kept.

import {
  type DateRange,
  type TaskUsage,
  type UsageFigure,
  type UsagePeriod,
  type UsageSources,
} from "./usage.ts";
/** Tasks one `sessions.usage` read asks for: the gateway lists at most this many. */
export const SESSIONS_LIMIT = 200;

/** A page's report: read now, not kept. */
export type UsageReport = {
  botId: string | null;
  period: UsagePeriod;
  range: DateRange;
  /** The bot's, or every bot's, figure: `usage.cost`. */
  figure: UsageFigure;
  /** For every bot: each bot's own figure, read the same way. */
  bots: Array<{ botId: string; figure: UsageFigure | null; error: string | null }> | null;
  /** The largest tasks' shares (`sessions.usage`), and how many more there are. */
  tasks: TaskUsage[] | null;
  tasksOmitted: number;
  /**
   * The gateway listed as many tasks as asked (`SESSIONS_LIMIT`), the most
   * recently updated first: the tasks and the count of more cover those it
   * listed, and there may be others.
   */
  tasksCapped: boolean;
  /** The gateway said the tasks' figures are still being counted (`sessions.usage` `cacheStatus`). */
  detailCounting: boolean;
  sources: UsageSources | null;
  /** Why the tasks or sources could not be read, or null. */
  detailError: string | null;
};

/** The answer while the host already reads `MAX_USAGE_REPORTS` reports: ask again later. */
export type UsageBusy = { busy: true };
