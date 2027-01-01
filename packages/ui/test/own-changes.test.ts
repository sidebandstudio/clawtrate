// What a bot changed of itself in one run, as the one line under its answer says it, what that line
// opens to, and which rows it takes in. Every name and text is invented.
import {
  initialState,
  newRun,
  type ClawtrateBridge,
  type Run,
  type Step,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionEnvContext, type ActionEnv } from "../src/actions/ActionCards.tsx";
import { RunLine } from "../src/actions/feed.tsx";
import { ownChangesByRun, ownChangesWords, type OwnChange } from "../src/bots/own-changes.ts";
import { BridgeProvider } from "../src/bridge.tsx";

const STATE = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", canManage: true },
};
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => STATE,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(STATE),
}));

let ids = 0;
const own = () => ({ botId: "wren", changeId: `c${++ids}`, undone: false, turnId: "run-1" });
const setting = (setting: "job" | "instructions" | "asking"): OwnChange => ({
  kind: "bot-setting-changed",
  ...own(),
  setting,
  ...(setting === "job" && { job: "Reads the tides.", jobCut: false }),
});
const skill = (name: string): OwnChange => ({
  kind: "skill-learned",
  ...own(),
  name,
  change: "made",
});
const running = (setting: "effort" | "fast"): OwnChange => ({
  kind: "run-setting-changed",
  ...own(),
  setting,
});
const undone = (line: OwnChange): OwnChange => ({ ...line, undone: true });

describe("#9035: the line over what a bot changed of itself in a run", () => {
  it("#9035: names up to three changes, its own first and its skills last, each thing once", () => {
    for (const [changes, words] of [
      [[skill("tides"), setting("instructions")], "Changed its instructions and a skill"],
      [
        [skill("tides"), setting("job"), setting("instructions")],
        "Changed its job, instructions and a skill",
      ],
      [
        [setting("asking"), running("effort"), running("fast")],
        "Changed its effort, fast mode and Ask before changes",
      ],
      [[setting("job"), setting("job")], "Changed its job"],
      [[skill("tides"), skill("moon")], "Changed 2 skills"],
      [
        [
          { kind: "run-limit-lowered", ...own(), from: 10, to: 5 },
          { kind: "week-limit-lowered", ...own(), to: 5_000 },
          { kind: "mac-view-only", ...own() },
        ],
        "Changed its daily run limit, weekly limit and Computer use access",
      ],
    ] satisfies [OwnChange[], string][])
      expect(ownChangesWords(changes, false)).toBe(words);
  });

  it("#9035: counts four or more, and says only Setup changes after a setup", () => {
    const five = [
      setting("job"),
      setting("instructions"),
      skill("tides"),
      skill("moon"),
      skill("wind"),
    ];
    expect(ownChangesWords(five, false)).toBe("Made 5 changes");
    expect(ownChangesWords(five, true)).toBe("Setup changes");
    expect(ownChangesWords([setting("job")], true)).toBe("Setup changes");
  });

  it("#9035: says how many are left once some are undone, and when all are", () => {
    const [job, instructions] = [setting("job"), setting("instructions")];
    expect(ownChangesWords([undone(job), instructions], false)).toBe(
      "Changed its job and instructions · 1 of 2 changes left",
    );
    expect(ownChangesWords([undone(job), instructions, skill("tides")], true)).toBe(
      "Setup changes · 2 of 3 left",
    );
    expect(ownChangesWords([undone(job), undone(instructions)], true)).toBe("All changes undone");
    expect(ownChangesWords([undone(job)], true)).toBe("Change undone");
  });
});

it("#9035: takes in only the changes whose run the engine names, by run", () => {
  const item = (id: string, more: Partial<TranscriptItem>): TranscriptItem => ({
    id,
    role: "system",
    model: null,
    timestamp: 1,
    blocks: [],
    ...more,
  });
  const change = { kind: "bot-setting-changed", botId: "wren", undone: false } as const;
  const job = { ...change, changeId: "c1", setting: "job" } as const;
  const byRun = ownChangesByRun([
    item("a", { engineLine: { ...job, turnId: "run-1" } }),
    item("before", { engineLine: job }),
    item("b", {
      limitLowered: {
        kind: "run-limit-lowered",
        botId: "wren",
        changeId: "c2",
        to: 5,
        undone: false,
        turnId: "run-1",
      },
    }),
    item("other", { engineLine: { ...job, turnId: "run-2" } }),
  ]);
  expect([...byRun].map(([run, held]) => [run, held.map(({ id }) => id)])).toEqual([
    ["run-1", ["a", "b"]],
    ["run-2", ["other"]],
  ]);
});

const step = (id: string, status: Step["status"]): Step => ({
  id: `tool:${id}`,
  kind: "tool",
  title: "exec",
  toolName: "exec",
  toolCallId: id,
  status,
  startedAt: 1_000,
  endedAt: 2_000,
  argsText: null,
  output: null,
  result: null,
  error: status === "failed" ? "No such file or directory" : null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: null,
});
const runOf = (state: Run["state"]): Run =>
  newRun(
    "run-1",
    {
      state,
      origin: "local",
      bound: true,
      reportedStartAt: 1_000,
      endedAt: 9_000,
      steps: [step("tides", "done"), step("moon", "failed")],
    },
    1_000,
  );

/** A run's line with what its bot changed of itself, with "Show commands" off (`quiet`) or on. */
function draw(changes: OwnChange[], quiet: boolean, state: Run["state"] = "completed") {
  const env: ActionEnv = {
    taskKey: "agent:wren:tides",
    sessionKey: "agent:wren:tides",
    ctx: quiet ? { quiet: true } : {},
    stepOf: () => undefined,
    rawState: () => {
      throw new Error("Nothing is opened.");
    },
    lost: false,
    readOnly: false,
    effort: "medium",
    arriving: () => "first",
    drew: () => {},
    on: "this Mac",
  };
  const bridge = { getState: () => STATE } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(
        ActionEnvContext.Provider,
        { value: env },
        createElement(RunLine, { run: runOf(state), changes, botName: "Wren" }),
      ),
    }),
  ).replaceAll("&#x27;", "'");
}
/** What the closed line says. */
const closed = (drawn: string) =>
  drawn
    .slice(drawn.indexOf('data-testid="own-changes"'))
    .split("</summary>")[0]!
    .replace(/^[^>]*>/, "")
    .replace(/<[^>]*>/g, "");
const count = (drawn: string, what: string) => drawn.split(what).length - 1;

describe("#9035: what the line of a run's changes opens to", () => {
  const setUp = (): OwnChange[] =>
    [setting("job"), setting("instructions"), skill("tides")].map((line) => ({
      ...line,
      setup: true,
    }));

  it("#9035: a setup is one closed line that opens to each change with its words and Undo", () => {
    const drawn = draw(setUp(), true);
    expect(closed(drawn)).toBe("Setup changes");
    expect(drawn).not.toContain('open=""');
    expect(drawn).toContain("Wren changed its job.");
    expect(drawn).toContain("“Reads the tides.”");
    expect(drawn).toContain("Wren changed its instructions.");
    expect(drawn).toContain("tides");
    expect(count(drawn, ">Undo</button>")).toBe(3);
  });

  it("#9035: with commands shown, the run's own line is inside, and what failed isn't on the closed one", () => {
    const drawn = draw(setUp(), false);
    expect(closed(drawn)).toBe("Setup changes");
    expect(drawn.indexOf('data-testid="run-line"')).toBeGreaterThan(
      drawn.indexOf("Wren changed its job."),
    );
  });

  it("#9035: a setup that failed or was stopped never says it is done, and its run's line stays outside", () => {
    for (const state of ["failed", "stopped"] as const) {
      const drawn = draw(setUp(), false, state);
      expect(closed(drawn)).toBe("Changed its job, instructions and a skill");
      expect(drawn.indexOf('data-testid="run-line"')).toBeLessThan(
        drawn.indexOf('data-testid="own-changes"'),
      );
    }
  });

  it("#9035: one change alone is its own line with Undo, without the job's words", () => {
    const drawn = draw([setting("job")], true);
    expect(drawn).not.toContain("own-changes");
    expect(drawn).toContain("Wren changed its job.");
    expect(drawn).not.toContain("Reads the tides.");
    expect(count(drawn, ">Undo</button>")).toBe(1);
  });
});
