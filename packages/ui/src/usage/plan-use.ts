// "What used your plans" on the engine: each bot's, task's, routine's or source's share of what the
// last week's runs used, a card for each plan. A share is of one plan only: programs count what
// they use differently, so nothing is added up or compared across plans.
import type { GatewayAccount, WorkCounts, WorkUse } from "@clawtrate/core";
import { providerName } from "../bots/runs-on-words.ts";
import { ENGINE_AGENT_NAMES } from "../bots/words.ts";
import { full, RUNS_DAYS, runGroup, type RunGrouping, type RunNames } from "./words.ts";

export const USE_HEADING = "What used your plans";
export const USE_WHEN = `Last ${RUNS_DAYS} days`;
export const USE_NOTE = "Shares of what your bots used, not of your plan's limit.";
export const USE_INFO =
  "Each program reports its own use. Runs that reported nothing aren't in the shares. Naming tasks, quick questions and anything you do outside Clawtrate aren't counted. Runs still going, and tasks or bots you deleted, aren't counted either.";
export const USE_NONE = `No finished runs in the last ${RUNS_DAYS} days.`;
/** While runs from before the engine kept this are in the last week: those are left out. */
export const countedFromLine = (at: number): string =>
  `Counted from ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}, when Clawtrate started keeping this.`;

export type UseGrouping = RunGrouping | "task";
export const USE_GROUPINGS: Array<[UseGrouping, string]> = [
  ["bot", "Bot"],
  ["task", "Task"],
  ["routine", "Routine"],
  ["source", "Source"],
];

/** A task with no title that the sidebar doesn't list. */
const UNNAMED_TASK = "Another task";

/** Tasks a card lists; the rest are one row. */
const TASKS_SHOWN = 20;

export type UseNames = RunNames & {
  /** A task's name as the sidebar lists it; null for one it doesn't list, such as an archived one. */
  task: (key: string) => string | null;
  /** The machine a bot works on; null for one that was removed or that this person isn't told of. */
  machine: (id: string) => string | null;
};

export type UseCard = {
  key: string;
  name: string;
  /** Its program, for the logo; null for a subscription that was removed. */
  agent: string | null;
  /** `bot` is a task's. */
  rows: { key: string; name: string; bot?: string; line: string; share: string }[];
};

type Row = WorkCounts["rows"][number] & { use: WorkUse };
type Sum = {
  key: string;
  name: string;
  bot?: string;
  runs: number;
  /** Runs that reported nothing. */
  missing: number;
  /** Runs that reported something that can't be measured as most of the plan's are. */
  apart: number;
  partly: number;
  used: number;
};

/**
 * What a plan's runs are measured by: its program's own reckoning of the cost, which weighs models
 * and what is read again; for one that gives none, the tokens it read new and wrote. A cost in
 * another unit than most of the plan's can't be added to it, and one of 0 for tokens the others were
 * charged for says nothing of how much: undefined.
 */
function measureOf(rows: readonly Row[]): (use: WorkUse) => number | undefined {
  const units = new Map<string, number>();
  for (const { use } of rows)
    if (use.cost && use.cost.amount > 0)
      units.set(use.cost.unit, (units.get(use.cost.unit) ?? 0) + use.counted);
  const tokens = (use: WorkUse) => use.tokens && use.tokens.read + use.tokens.written;
  const [most] = [...units].sort((a, b) => b[1] - a[1]);
  return most
    ? (use) =>
        use.cost?.unit === most[0] && (use.cost.amount > 0 || tokens(use) === 0)
          ? use.cost.amount
          : undefined
    : tokens;
}

const runsWord = (runs: number): string => `${full(runs)} ${runs === 1 ? "run" : "runs"}`;

function shareWord(used: number, total: number): string {
  const percent = total > 0 ? (used / total) * 100 : 0;
  if (percent < 1) return "Under 1%";
  // Never the whole of it while something else used some.
  return `${percent === 100 ? 100 : Math.min(99, Math.round(percent))}%`;
}

const added = (key: string, name: string, sums: readonly Sum[]): Sum =>
  sums.reduce<Sum>(
    (all, { runs, missing, apart, partly, used }) => ({
      ...all,
      runs: all.runs + runs,
      missing: all.missing + missing,
      apart: all.apart + apart,
      partly: all.partly + partly,
      used: all.used + used,
    }),
    { key, name, runs: 0, missing: 0, apart: 0, partly: 0, used: 0 },
  );

function rowsOf(rows: readonly Row[], by: UseGrouping, names: UseNames): UseCard["rows"] {
  const measure = measureOf(rows);
  const sums = new Map<string, Sum>();
  let total = 0;
  for (const row of rows) {
    const { use } = row;
    const group: Pick<Sum, "key" | "name" | "bot"> =
      by === "task"
        ? {
            key: use.taskKey,
            name: names.task(use.taskKey) ?? (use.taskTitle || UNNAMED_TASK),
            bot: runGroup(row, "bot", names).name,
          }
        : runGroup(row, by, names);
    const sum = sums.get(group.key) ?? { ...added(group.key, group.name, []), ...group };
    const used = measure(use);
    sum.runs += use.counted + use.unreported;
    sum.missing += use.unreported;
    sum.apart += used === undefined ? use.counted : 0;
    sum.partly += used === undefined ? 0 : use.partly;
    sum.used += used ?? 0;
    total += used ?? 0;
    sums.set(group.key, sum);
  }
  // The most used first, then those with no share: what can't be compared, then nothing reported.
  const none = (sum: Sum) =>
    sum.missing === sum.runs ? 2 : sum.missing + sum.apart === sum.runs ? 1 : 0;
  const listed = [...sums.values()].sort(
    (a, b) =>
      none(a) - none(b) || b.used - a.used || b.runs - a.runs || a.name.localeCompare(b.name),
  );
  if (by === "task" && listed.length > TASKS_SHOWN) {
    const rest = listed.splice(TASKS_SHOWN);
    const name = `${full(rest.length)} other ${rest.length === 1 ? "task" : "tasks"}`;
    listed.push(added("\n others", name, rest));
  }
  return listed.map((sum) => ({
    key: sum.key,
    name: sum.name,
    ...(sum.bot !== undefined && { bot: sum.bot }),
    line: [
      runsWord(sum.runs),
      // Of all its runs, the share says it.
      ...(sum.missing > 0 && sum.missing < sum.runs ? [`${full(sum.missing)} not reported`] : []),
      ...(sum.apart > 0 && sum.apart < sum.runs ? [`${full(sum.apart)} can't be compared`] : []),
      ...(sum.partly > 0 ? [`${full(sum.partly)} reported only part`] : []),
    ].join(" · "),
    share: ["", "Can't be compared", "Not reported"][none(sum)] || shareWord(sum.used, total),
  }));
}

/**
 * A card for each plan a run ended on since the engine keeps what runs use, in the order Settings
 * lists the plans. A bot working on another machine used the plan its program is signed in to there,
 * which is none of these: each such program has a card of its own. Null for counts from an engine
 * that doesn't keep it.
 */
export function planCards(
  counts: WorkCounts,
  by: UseGrouping,
  names: UseNames,
  accounts: readonly GatewayAccount[],
): UseCard[] | null {
  const plans = new Map<string, Row[]>();
  for (const row of counts.rows) {
    const { use } = row;
    if (use === undefined) return null;
    if (use.counted + use.unreported === 0) continue;
    const key = JSON.stringify([use.worksOn ?? null, use.account]);
    const plan = plans.get(key);
    if (plan) plan.push({ ...row, use });
    else plans.set(key, [{ ...row, use }]);
  }
  return [...plans]
    .map(([key, rows]) => {
      const { worksOn, account: id } = rows[0]!.use;
      const at = accounts.findIndex((account) => account.id === id);
      const account = accounts[at];
      // Another machine has one sign-in of each program, named by the program.
      const there = worksOn === undefined ? null : (account?.provider ?? id);
      const program = there === null ? undefined : ENGINE_AGENT_NAMES[there];
      const machine = worksOn === undefined ? null : (names.machine(worksOn) ?? "another computer");
      return {
        order: (worksOn === undefined ? 0 : 2 * accounts.length) + (account ? at : accounts.length),
        card: {
          key,
          name:
            machine !== null
              ? `${program ? `${program} on` : "On"} ${machine}`
              : account
                ? providerName(account, accounts)
                : "A removed subscription",
          agent: program ? there : (account?.provider ?? null),
          rows: rowsOf(rows, by, names),
        },
      };
    })
    .sort((a, b) => a.order - b.order)
    .map(({ card }) => card);
}
