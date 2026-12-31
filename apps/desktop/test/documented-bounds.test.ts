// The retention bounds `docs/decisions.md` states, held to the code. Each field
// cap and count is one line, checked against its constant. The arithmetic over
// them is done here, never by hand: each item, a task, the state, a viewer's
// snapshot and the host with its web viewers, computed from the code's own
// values, must stay within the budget the document gives it. `pnpm bounds`
// prints every figure, and a total past its budget prints them in its failure.

import {
  ACCOUNTS,
  APPROVAL,
  type Bound,
  CREATION,
  hostWorstCase,
  hostWorstTotal,
  MAX_PENDING_APPROVAL_COUNT,
  MAX_PENDING_QUESTIONS_PER_TASK,
  MAX_SETTLED_APPROVAL_COUNT,
  MAX_SETTLED_QUESTION_COUNT,
  MAX_TRACKED_TASKS,
  MAX_VIEWER_OPEN_TASKS,
  MAX_VIEWER_PENDING_COMMANDS,
  OUTGOING,
  QUESTION,
  ROUTINES,
  RUN,
  STATE,
  STEP,
  TRANSCRIPT,
  USAGE,
  WORST_STATE_CHARS,
  WORST_TASK_CHARS,
  worstCase,
  worstViewerChars,
  DEVICE_REQUESTS,
} from "@clawtrate/core";
import { constants } from "node:buffer";
import { readFileSync } from "node:fs";
import { assert, describe, expect, it } from "vitest";
import * as actions from "../../../packages/core/src/actions.ts";
import * as attachments from "../../../packages/core/src/attachments.ts";
import * as botJob from "../../../packages/core/src/bot-job.ts";
import * as botRequests from "../../../packages/core/src/bot-requests.ts";
import * as bounds from "../../../packages/core/src/bounds.ts";
import * as bridge from "../../../packages/core/src/bridge.ts";
import * as chatFiles from "../../../packages/core/src/chat-files.ts";
import * as claudeCode from "../../../packages/core/src/claude-code.ts";
import * as diagnostics from "../../../packages/core/src/diagnostics.ts";
import * as fileNames from "../../../packages/core/src/file-names.ts";
import * as files from "../../../packages/core/src/files.ts";
import * as mapping from "../../../packages/core/src/mapping.ts";
import * as notifications from "../../../packages/core/src/notifications.ts";
import * as nothingNew from "../../../packages/core/src/nothing-new.ts";
import * as offForAWhile from "../../../packages/core/src/off-for-a-while.ts";
import * as pictures from "../../../packages/core/src/pictures.ts";
import * as quotes from "../../../packages/core/src/quotes.ts";
import * as runs from "../../../packages/core/src/runs.ts";
import * as search from "../../../packages/core/src/search.ts";
import * as setupCode from "../../../packages/core/src/setup.ts";
import * as stateBounds from "../../../packages/core/src/state-bounds.ts";
import * as usageEngine from "../../../packages/core/src/usage-engine.ts";
import * as wholeReads from "../../../packages/core/src/whole-reads.ts";
import { isId } from "../../../packages/engine/src/agents/models.ts";
import {
  MAX_MESSAGE_LINKS,
  MODEL_TEXT_MAX_CHARS,
} from "../../../packages/engine/src/wire/frames.ts";
import {
  MAX_RESULT_CHARS,
  MAX_SNAPSHOTS_IN_FLIGHT,
  MAX_UNACCEPTED_RESULTS,
  MAX_WEB_VIEWERS,
} from "../src/web-host/server.ts";
import * as webHost from "../src/web-host/server.ts";

const docs = readFileSync(new URL("../../../docs/decisions.md", import.meta.url), "utf8");
/** Numbers as the documentation writes them, digits grouped by commas. */
const written = (value: number) => value.toLocaleString("en-US");

it("F-642: a quiet run's two minutes are registered with the app's bounds", () => {
  expect(docs).toContain(
    `\n  - \`NOTHING_NEW_AFTER_MS\` ${written(nothingNew.NOTHING_NEW_AFTER_MS)}: `,
  );
});

/** The bound at `path`: field names, `item` for a list's item, `value` for a map's, a union's tag. */
function at(bound: Bound, path: string): Bound {
  return path.split(".").reduce((each, step) => {
    if (each.kind === "object" && each.fields[step]) return each.fields[step];
    if (each.kind === "list" && step === "item") return each.item;
    if (each.kind === "map" && step === "value") return each.value;
    if (each.kind === "union" && each.variants[step]) return each.variants[step];
    throw new Error(`No ${step} in a ${each.kind} bound`);
  }, bound);
}
/** The count or cap of the bound at `path`. */
function max(bound: Bound, path: string): number {
  const found = at(bound, path);
  assert(found.kind !== "object" && found.kind !== "union", path);
  return found.max;
}
/** The cap on the keys of the map at `path`. */
function key(bound: Bound, path: string): number {
  const found = at(bound, path);
  assert(found.kind === "map", path);
  return found.key;
}
/** The worst case of the bound at `path`. */
const size = (bound: Bound, path: string) => worstCase(at(bound, path));
/** The worst case of one item of the list at `path`, without the lists that draw on its pools. */
function alone(bound: Bound, path: string): number {
  const list = at(bound, path);
  assert(list.kind === "list" && list.pools, path);
  return worstCase(list.item, new Map(Object.keys(list.pools).map((pool) => [pool, 0])));
}
/** How many items the lists beneath the list at `path` share from its pool `name`. */
function pool(bound: Bound, path: string, name: string): number {
  const list = at(bound, path);
  assert(list.kind === "list" && list.pools?.[name] !== undefined, `${path} ${name}`);
  return list.pools[name];
}
const sum = (parts: Row[]) => parts.reduce((total, [, , figure]) => total + figure, 0);

/**
 * A line of the item, task or state list: its name, the counts its text
 * quotes, in order, and its figure, which the document leaves to this test. A
 * part's figure is its worst case without its field name: the field names are
 * counted in "the rest".
 */
type Row = [name: string, quotes: number[], figure: number];

const T = TRANSCRIPT;
const items: Row[] = [
  ["Step", [max(STEP, "files.paths")], worstCase(STEP)],
  ["Run without its steps", [], worstCase(RUN, new Map([["steps", 0]]))],
  ["Run", [], worstCase(RUN)],
  [
    "Outgoing message",
    [max(OUTGOING, "attachments"), max(OUTGOING, "quotes")],
    worstCase(OUTGOING),
  ],
  [
    "Question card",
    [max(QUESTION, "questions"), max(QUESTION, "questions.item.options")],
    worstCase(QUESTION),
  ],
  ["Approval card", [max(APPROVAL, "exec.commandArgv")], worstCase(APPROVAL)],
];
const taskParts: Row[] = [
  [
    "Runs",
    [max(T, "runs"), pool(T, "runs", "steps"), pool(T, "runs", "filesRead")],
    size(T, "runs"),
  ],
  ["Outbox", [max(T, "outbox")], size(T, "outbox")],
  ["Questions", [MAX_PENDING_QUESTIONS_PER_TASK, MAX_SETTLED_QUESTION_COUNT], size(T, "questions")],
  ["Approvals", [MAX_PENDING_APPROVAL_COUNT, MAX_SETTLED_APPROVAL_COUNT], size(T, "approvals")],
  [
    "History page",
    [
      max(T, "items"),
      pool(T, "items", "blocks"),
      pool(T, "items", "pictures"),
      pool(T, "items", "files"),
      pool(T, "items", "attachments"),
      pool(T, "items", "quotes"),
      pool(T, "items", "briefRows"),
      pool(T, "items", "planSteps"),
    ],
    size(T, "items"),
  ],
  ["Inter-session messages", [max(T, "interSession")], size(T, "interSession")],
  ["Linked runs", [max(T, "linkedRuns"), key(T, "linkedRuns")], size(T, "linkedRuns")],
  ["Steer aliases", [max(T, "steerAliases"), key(T, "steerAliases")], size(T, "steerAliases")],
  ["Queue aliases", [max(T, "queueAliases"), key(T, "queueAliases")], size(T, "queueAliases")],
  ["Tool map", [max(T, "mcpTools")], size(T, "mcpTools")],
  [
    "Tool inventory and workspace root",
    [max(T, "builtinTools")],
    size(T, "builtinTools") + size(T, "workspaceRoot"),
  ],
  [
    "Reactions",
    [max(T, "reactions"), key(T, "reactions"), max(T, "reactions.value")],
    size(T, "reactions"),
  ],
  ["Calls", [max(T, "calls")], size(T, "calls")],
];
const task: Row[] = [
  ...taskParts,
  [
    "Streaming text, ids, error and the rest",
    [max(T, "live.text")],
    WORST_TASK_CHARS - sum(taskParts),
  ],
];
const S = STATE;
const stateParts: Row[] = [
  ["Transcripts", [max(S, "transcripts")], size(S, "transcripts")],
  ["Bots", [max(S, "bots")], size(S, "bots")],
  ["Unrouted approvals", [max(S, "unroutedApprovals")], size(S, "unroutedApprovals")],
  ["Task creations", [max(S, "creations")], size(S, "creations")],
  [
    "Accounts",
    [
      max(ACCOUNTS, "accounts"),
      max(ACCOUNTS, "accounts.item.models"),
      max(ACCOUNTS, "methods"),
      max(ACCOUNTS, "keyProviders"),
      max(ACCOUNTS, "models"),
      max(ACCOUNTS, "modelsCut"),
      max(ACCOUNTS, "bindings"),
    ],
    size(S, "accounts"),
  ],
  [
    "Routines",
    [max(ROUTINES, "routines"), max(ROUTINES, "routines.item.text")],
    size(S, "routines"),
  ],
  [
    "Usage",
    [
      max(USAGE, "budgets"),
      max(USAGE, "limits.providers"),
      max(USAGE, "limits.providers.item.windows"),
    ],
    size(S, "usage"),
  ],
  ["Bot names", [max(S, "botNames")], size(S, "botNames")],
  ["Bot name changes", [max(S, "botNameRecord.changes")], size(S, "botNameRecord")],
  [
    "Waiting devices",
    [max(DEVICE_REQUESTS, "requests"), max(DEVICE_REQUESTS, "requests.item.choices")],
    size(S, "deviceRequests"),
  ],
  [
    "Computers that run bots",
    [max(S, "workMachines"), pool(S, "workMachines", "machineModels")],
    size(S, "workMachines"),
  ],
  ["Reads of tasks' last rows", [max(S, "quietTails")], size(S, "quietTails")],
];
const state: Row[] = [
  ...stateParts,
  [
    "Task list, connection and the rest",
    [max(S, "tasksByBot.value"), max(S, "tasksByBot")],
    WORST_STATE_CHARS - sum(stateParts),
  ],
  ["One viewer's snapshot", [MAX_VIEWER_OPEN_TASKS], worstViewerChars(MAX_VIEWER_OPEN_TASKS)],
];

/** The worst case of each one the parts count, inside the figures above. */
const each: [string, number][] = [
  ["History item, without what its page shares", alone(T, "items")],
  ["History block", size(T, "items.item.blocks.item")],
  ["Picture", size(T, "items.item.pictures.item")],
  ["File a bot handed over", size(T, "items.item.files.item")],
  ["Sent file", size(T, "items.item.attachments.item")],
  ["Reply quote", size(T, "items.item.quotes.item")],
  ["Inter-session message", size(T, "interSession.item")],
  ["Linked run", size(T, "linkedRuns.value")],
  ["Steer alias", size(T, "steerAliases.value")],
  ["Queue alias", size(T, "queueAliases.value")],
  ["Reaction", size(T, "reactions.value.item")],
  ["Bot", size(S, "bots.item")],
  ["Task creation", worstCase(CREATION)],
  ["Listed task", size(S, "tasksByBot.value.item")],
  ["Connection", size(S, "connection")],
];

const limits = {
  viewers: MAX_WEB_VIEWERS,
  snapshotsInFlight: MAX_SNAPSHOTS_IN_FLIGHT,
  openTasksPerViewer: MAX_VIEWER_OPEN_TASKS,
  commandsPerViewer: MAX_UNACCEPTED_RESULTS,
  resultChars: MAX_RESULT_CHARS,
};
/** Each part of the host, named as its line names it. */
const host = Object.entries(hostWorstCase(limits)).map(([part, chars]): [string, number] => [
  `\`${part}\``,
  chars,
]);

/** The totals that have a budget, and their figures. */
const totals = new Map<string, number>([
  ...items.map(([name, , figure]) => [name, figure] as const),
  ["Per task", WORST_TASK_CHARS],
  ["State", WORST_STATE_CHARS],
  ["One viewer's snapshot", worstViewerChars(MAX_VIEWER_OPEN_TASKS)],
  ["Host", hostWorstTotal(limits)],
]);

/** A figure a line quotes: a whole number, not digits inside a name. */
const FIGURE = /(?<![\w-])\d(?:[\d,]*\d)?(?!\w)/g;
const figures = (text: string) =>
  [...text.matchAll(FIGURE)].map(([each]) => Number(each.replaceAll(",", "")));

/** The items of the list under the line that starts with `heading`, up to the next top-level line. */
function list(heading: string): string[] {
  const lines = docs.split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));
  assert(start >= 0, `docs/decisions.md has no line starting ${heading}`);
  const found: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    if (line.startsWith("  - ")) found.push(line.slice(4));
  }
  assert(found.length > 0, `docs/decisions.md lists nothing under ${heading}`);
  // A bound's line is named by its constant, any other line by what comes before its ": ".
  const names = found.map((line) => /^`(\w+)` \d/.exec(line)?.[1] ?? split(line)[0]);
  const twice = names.filter((name, index) => names.indexOf(name) !== index);
  assert(
    twice.length === 0,
    `docs/decisions.md names ${[...new Set(twice)].join(", ")} more than once under ${heading}`,
  );
  return found;
}
/** A list item's name, before its first ": ", and what follows. */
function split(line: string): [name: string, text: string] {
  const at = line.indexOf(": ");
  return at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at + 2)];
}

/** Every module whose constants a field cap, a count or a host line may name. */
const constantModules = {
  actions,
  attachments,
  botJob,
  botRequests,
  bounds,
  bridge,
  chatFiles,
  claudeCode,
  diagnostics,
  fileNames,
  files,
  mapping,
  notifications,
  nothingNew,
  offForAWhile,
  pictures,
  quotes,
  runs,
  search,
  setupCode,
  stateBounds,
  usageEngine,
  webHost,
  wholeReads,
};
/** The values the constant `name` has in those modules: one, unless it is missing or exported twice. */
const constantValues = (name: string) =>
  new Set(
    Object.values(constantModules)
      .map((module) => (module as Record<string, unknown>)[name])
      .filter((value) => typeof value === "number"),
  );

/** One bound a line: `NAME` value: what it limits. */
const BOUND = /^`(\w+)` (\d(?:[\d,]*\d)?): \S/;

/** What is wrong with the bounds listed under `heading`: a line's form, its value, its order. */
function checkBounds(heading: string): string[] {
  const problems: string[] = [];
  let before = "";
  for (const line of list(heading)) {
    const match = BOUND.exec(line);
    if (!match) {
      problems.push(`Each line is "\`NAME\` value: what it limits":\n  - ${line}`);
      continue;
    }
    const [, name, value] = match as unknown as [string, string, string];
    const [actual, ...others] = constantValues(name);
    if (actual === undefined)
      problems.push(
        `${name} is in none of the modules documented-bounds.test.ts reads (constantModules).`,
      );
    else if (others.length > 0)
      problems.push(`${name} has different values in the modules documented-bounds.test.ts reads.`);
    else if (Number(value.replaceAll(",", "")) !== actual)
      problems.push(
        `${name} is ${written(actual)} in the code:\n  - ${line.replace(value, written(actual))}`,
      );
    if (name <= before)
      problems.push(`${name} should come before ${before}: the lines are sorted by name.`);
    before = name;
  }
  return problems;
}

/** A constant a host line quotes with its value: `NAME` (32 MiB, …) or `NAME`, 180,000 bytes. */
const QUOTED = /`([A-Z][A-Z0-9_]+)`(?: \(|, )(\d(?:[\d,]*\d)?)(?: (MiB|Mi|bytes))?(?=[ ,;)])/g;
const UNIT: Record<string, number> = { MiB: 1024 * 1024, Mi: 1024 * 1024, bytes: 1 };

/** What is wrong with the values the lines under `heading` quote for the constants they name. */
function checkQuoted(heading: string): string[] {
  const problems: string[] = [];
  for (const line of list(heading)) {
    for (const [quote, name, value, unit] of line.matchAll(QUOTED)) {
      const [actual, ...others] = constantValues(name!);
      const stated = Number(value!.replaceAll(",", "")) * (unit ? UNIT[unit]! : 1);
      if (actual === undefined)
        problems.push(
          `${name} is in none of the modules documented-bounds.test.ts reads (constantModules).`,
        );
      else if (others.length > 0)
        problems.push(
          `${name} has different values in the modules documented-bounds.test.ts reads.`,
        );
      else if (stated !== actual)
        problems.push(
          `"${quote}" says ${written(stated)}, but ${name} is ${written(actual)} in the code.`,
        );
    }
  }
  return problems;
}

/** What is wrong with the list under `heading`: a line not expected, a count it quotes, a line missing. */
function checkParts(heading: string, expected: Row[]): string[] {
  const byName = new Map(expected.map((row) => [row[0], row]));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const line of list(heading)) {
    const [name, text] = split(line);
    const row = byName.get(name);
    if (!row) {
      problems.push(
        `"${name}" is not checked: add its counts and figure to documented-bounds.test.ts.`,
      );
      continue;
    }
    seen.add(name);
    const [, quotes] = row;
    const found = figures(text);
    if (found.length !== quotes.length) {
      problems.push(
        `"${name}" quotes ${found.length} figures where ${quotes.length} are expected: ${quotes.map(written).join("; ")}.`,
      );
      continue;
    }
    if (found.every((each, index) => each === quotes[index])) continue;
    let index = 0;
    problems.push(
      `"${name}" should read:\n  - ${name}: ${text.replace(FIGURE, () => written(quotes[index++]!))}`,
    );
  }
  for (const [name] of expected) if (!seen.has(name)) problems.push(`"${name}" is missing.`);
  return problems;
}

/** The budgets: each total's name and the most it may be. */
function budgets(): Map<string, number> {
  return new Map(
    list("- **Budgets**").map((line) => {
      const [name, text] = split(line);
      const figure = /^\d(?:[\d,]*\d)?(?=,|$)/.exec(text)?.[0];
      return [name, figure === undefined ? Number.NaN : Number(figure.replaceAll(",", ""))];
    }),
  );
}

/** Every figure the lists leave to this test, and each total's budget, as a table. */
function table(): string {
  const budget = budgets();
  const named = (rows: Row[]) => rows.map(([name, , figure]): [string, number] => [name, figure]);
  const sections: [string, [string, number][]][] = [
    ["The worst case of each item", named(items)],
    ["Each one inside the parts below", each],
    ["Per task", [...named(task), ["Per task", WORST_TASK_CHARS]]],
    [
      "The state",
      [...named(state.slice(0, -1)), ["State", WORST_STATE_CHARS], ...named(state.slice(-1))],
    ],
    ["The host", [...host, ["Host", hostWorstTotal(limits)]]],
  ];
  const width = Math.max(...sections.flatMap(([, rows]) => rows.map(([name]) => name.length)));
  const column = (text: string) => text.padStart(16);
  const lines = [`${"".padEnd(width + 2)}${column("JSON characters")}${column("Budget")}`];
  for (const [title, rows] of sections) {
    lines.push("", title);
    for (const [name, figure] of rows) {
      const most = budget.get(name);
      lines.push(
        `  ${name.padEnd(width)}${column(written(figure))}${most === undefined ? "" : column(written(most))}`,
      );
    }
  }
  return lines.join("\n");
}

it("#8153: every message on a full page keeps all its linked chats at the engine task ID bound", () => {
  const links = Array.from({ length: MAX_MESSAGE_LINKS }, (_, index) => ({
    key: String(index).padStart(128, "t"),
    title: `Chat ${index}`,
    state: ["open", "archived", "gone", "unlinked"][index % 4],
  }));
  const items = Array.from({ length: stateBounds.MAX_HISTORY_ITEMS }, (_, index) => ({
    id: String(index),
    role: "user",
    links,
  }));
  expect(bounds.enforce(at(T, "items"), items)).toBe(items);
  expect(max(T, "items.item.links.item.key")).toBe(stateBounds.MAX_BRIEF_ID_CHARS);
});

it("#6461: every catalog keeps the longest OpenCode starting model ID intact", () => {
  // JSON escapes each unpaired surrogate as six characters.
  const id = "\ud800".repeat(MODEL_TEXT_MAX_CHARS);
  expect(isId(id)).toBe(true);
  expect(isId(id + "x")).toBe(false);
  for (const list of [
    "accounts.models",
    "accounts.accounts.item.models",
    "workMachines.item.models",
  ]) {
    const row = at(STATE, list + ".item");
    assert(row.kind === "union" && row.otherwise, list);
    // Held on the agent's own pick alone, whose id is short, it adds nothing to a row's worst case.
    expect(worstCase(row)).toBe(worstCase(row.otherwise));
    const field = at(row, "default.startingModelId");
    expect(worstCase(field)).toBe(JSON.stringify(id).length);
    expect(bounds.enforce(field, id)).toBe(id);
  }
});

describe("the documented retention bounds", () => {
  it("state each field cap and count as the code has it, one a line, sorted by name", () => {
    const problems = [
      ...checkBounds("- **Field caps**"),
      ...checkBounds("- **Counts**"),
      ...checkBounds("- **Also:**"),
    ];
    assert(problems.length === 0, `docs/decisions.md is out of date.\n\n${problems.join("\n\n")}`);
  });

  it("state the pending cards across every followed task", () => {
    const line = (name: string) =>
      list("- **Counts**").find((each) => each.startsWith(`\`${name}\` `)) ?? "";
    expect(line("MAX_PENDING_QUESTIONS_PER_TASK")).toContain(
      `(${written(MAX_PENDING_QUESTIONS_PER_TASK * MAX_TRACKED_TASKS)} in total)`,
    );
    expect(line("MAX_PENDING_APPROVAL_COUNT")).toContain(
      `(${written(MAX_PENDING_APPROVAL_COUNT * MAX_TRACKED_TASKS)} in total,`,
    );
  });

  it("name each item and part, with the counts and caps the code has", () => {
    const problems = [
      ...checkParts("- **The worst case of each item:**", items),
      ...checkParts("- **Per task**", task),
      ...checkParts("- **The state**", state),
      ...checkQuoted("- **The host:**"),
    ];
    assert(problems.length === 0, `docs/decisions.md is out of date.\n\n${problems.join("\n\n")}`);
    const parts = list("- **The host:**")
      .map((line) => split(line)[0])
      .filter((name) => name !== "In flight");
    expect(parts.toSorted()).toEqual(host.map(([name]) => name).toSorted());
  });

  it("keep every total within its budget", () => {
    const budget = budgets();
    const problems: string[] = [];
    for (const [name, figure] of totals) {
      const most = budget.get(name);
      if (!Number.isSafeInteger(figure) || figure < 0)
        problems.push(
          `"${name}" is ${figure}, not a whole number of characters: a bound is broken.`,
        );
      else if (most === undefined || !Number.isFinite(most))
        problems.push(`"${name}" has no budget: give it a line under Budgets.`);
      else if (figure > most)
        problems.push(
          `"${name}" is ${written(figure)}, past its budget of ${written(most)}. ` +
            `If that growth is meant, raise its line under Budgets in docs/decisions.md.`,
        );
    }
    for (const name of budget.keys())
      if (!totals.has(name)) problems.push(`"${name}" has a budget, but it is not a total.`);
    assert(problems.length === 0, `${problems.join("\n")}\n\n${table()}`);
  });

  it("say on each budget's line where its figure comes from", () => {
    // A real limit, named as such, or the total's figure on a day plus headroom. The figure is
    // the day's, not checked against today's: a total that moves changes no budget line.
    const SOURCE =
      /^\d(?:[\d,]*\d)?, (?:a real limit: \S.*|today's figure plus headroom: \d(?:[\d,]*\d)? on \d{4}-\d{2}-\d{2})$/;
    const unsaid = list("- **Budgets**").filter((line) => !SOURCE.test(split(line)[1]));
    assert(
      unsaid.length === 0,
      `Each budget says where its figure comes from, "a real limit: …" or ` +
        `"today's figure plus headroom: <figure> on <date>":\n${unsaid.map((line) => `  - ${line}`).join("\n")}`,
    );
  });

  it("keep a snapshot's budget under the longest string the host can hold", () => {
    const line = list("- **Budgets**").find((each) => each.startsWith("One viewer's snapshot: "));
    expect(line).toContain(`${written(constants.MAX_STRING_LENGTH)} characters`);
    expect(budgets().get("One viewer's snapshot")).toBeLessThan(constants.MAX_STRING_LENGTH);
  });

  it("print every figure and budget with `pnpm bounds`", () => {
    const printed = table();
    if (process.env.npm_lifecycle_event === "bounds") process.stdout.write(`${printed}\n`);
    for (const name of totals.keys()) expect(printed).toContain(name);
  });

  it("count each viewer's results at its command slots", () => {
    expect(MAX_UNACCEPTED_RESULTS).toBe(MAX_VIEWER_PENDING_COMMANDS);
  });
});
