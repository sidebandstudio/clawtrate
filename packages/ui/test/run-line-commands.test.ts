// #3888: a finished run's line shows only with "Show commands" on, and never says how many of the
// run's actions failed, drawn or read. The gateway's skill notes that follow the run (F-560) are a
// line of their own under it, with their undo, whatever the switch says. Every name and text is
// invented.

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
import { BridgeProvider } from "../src/bridge.tsx";
import type { SkillNoteItem } from "../src/SkillNotes.tsx";

// A markup render has no store to subscribe to: the state the note's undo reads, connected.
const STATE = { ...initialState, connection: { ...initialState.connection, status: "connected" } };
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => STATE,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(STATE),
}));

// Nor any task view state: each piece as it is first drawn.
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const KEY = "agent:wren:tides";
const T = 1_800_000_000_000;

const step = (id: string, status: Step["status"]): Step => ({
  id: `tool:${id}`,
  kind: "tool",
  title: "exec",
  toolName: "exec",
  toolCallId: id,
  status,
  startedAt: T - 3_000,
  endedAt: T - 2_000,
  argsText: null,
  output: null,
  result: status === "failed" ? null : { text: "High water at 21:40.", totalChars: 20 },
  error: status === "failed" ? "cat: no such file or directory" : null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: null,
  rawSize: null,
});

/** A finished run of two commands, the second failed. */
const run: Run = newRun(
  "run-1",
  {
    state: "completed",
    origin: "local",
    bound: true,
    reportedStartAt: T - 5_000,
    endedAt: T,
    steps: [step("tides", "done"), step("moon", "failed")],
  },
  T - 5_000,
);

/** A skill note without the gateway's mark: its undo is a message "undo" to the bot. */
const note: SkillNoteItem = {
  id: "note-1",
  role: "assistant",
  model: null,
  timestamp: T + 1_000,
  blocks: [
    {
      kind: "text",
      text: '💾 Learned: created `tide-check` (check the tide first). Say "undo" to revert this skill change.',
    },
  ],
  skillNote: {
    reviewId: "8c1f2e3d-4b5a-4c7d-9e1f-0a1b2c3d4e5f",
    skills: [{ name: "tide-check", action: "created" }],
    agentId: null,
  },
} satisfies TranscriptItem;

const env = (quiet: boolean): ActionEnv => ({
  taskKey: KEY,
  sessionKey: KEY,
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
});

const bridge = {
  getState: () => STATE,
  invoke: () => Promise.reject(new Error("not in this test")),
  send: () => Promise.reject(new Error("not in this test")),
} as unknown as ClawtrateBridge;

/** The run's line and what follows it, with "Show commands" off (`quiet`) or on. */
const draw = (quiet: boolean, notes: readonly SkillNoteItem[] = [], drawn: Run = run) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(
        ActionEnvContext.Provider,
        { value: env(quiet) },
        createElement(RunLine, { run: drawn, notes, botName: "Wren" }),
      ),
    }),
  );

it("#6491: shows the run's own report only inside its disclosure and keeps Copy run id without one", () => {
  const saved = { ...run, model: "gpt-5.4-2026-03-05", reportedEffort: "high" };
  const line = draw(false, [], saved);
  expect(line.split("</summary>")[0]).not.toContain(saved.model);
  expect(line).toContain(saved.model + " · high effort");
  expect(line).not.toContain("medium");
  expect(draw(true, [], saved)).not.toContain(saved.model);
  const effort = draw(false, [], { ...saved, model: null });
  expect(effort).toContain("high effort");
  expect(effort).not.toContain(saved.model);
  const missing = draw(false, [], { ...saved, reportedEffort: null });
  expect(missing).not.toContain("effort");
  expect(missing).toContain("Copy run id");
});

it("#6788: the details name the model asked for only where it isn't the one reported, and never as the one used", () => {
  const words = (more: Partial<Run>) =>
    draw(false, [], { ...run, reportedEffort: null, ...more })
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .replaceAll("&#x27;", "'");
  const asked = { model: "opencode/fern-1:free" };
  expect(words({ asked: { ...asked, unrecorded: true } })).toContain(
    "Asked for: opencode/fern-1:free · The model used wasn't recorded",
  );
  const both = words({ model: "moss-2", reportedEffort: "low", asked });
  expect(both).toContain("moss-2 · low effort · Asked for: opencode/fern-1:free ");
  expect(both).not.toContain("recorded");
  expect(words({ asked })).toMatch(/Asked for: opencode\/fern-1:free (?!· The model)/);
  expect(words({ model: "moss-2" })).not.toContain("Asked for");
  // The task's effort now isn't this run's.
  expect(words({ asked })).not.toContain("medium");
  // With commands hidden there is no such line at all.
  expect(draw(true, [], { ...run, asked })).not.toContain("Asked for");
});

/** A `remember` the engine recorded; `existed` when it found the item already there. */
const remembered = (id: string, title: string, existed?: true): Step => ({
  ...step(id, "done"),
  title: "remember",
  toolName: "remember",
  engineTool: "remember",
  engineTitle: title,
  ...(existed && { existed }),
});

/** A step's names as the engine records a Clawtrate tool's call. */
const engineTool = (name: string) => ({ title: name, toolName: name, engineTool: name });

/**
 * A finished run that saved two memories and one already there, then scheduled a routine and changed
 * the bot's picture.
 */
const saving: Run = newRun(
  "run-2",
  {
    state: "completed",
    origin: "local",
    bound: true,
    reportedStartAt: T - 5_000,
    endedAt: T,
    steps: [
      remembered("new", "Neap tides on Tuesday"),
      remembered("next", "High water near noon"),
      remembered("again", "Moon is full on the 4th", true),
      { ...remembered("tide", "Morning tide"), ...engineTool("schedule_check_in") },
      { ...step("face", "done"), ...engineTool("set_bot_picture") },
    ],
  },
  T - 5_000,
);

/** A finished run of one draft saved in Gmail, or not, as the engine recorded who it is to. */
const drafting = (status: Step["status"], to?: string): Run => ({
  ...saving,
  id: "run-3",
  steps: [
    {
      ...step("draft", status),
      ...engineTool("save_gmail_draft"),
      ...(to === undefined ? {} : { engineTitle: to }),
    },
  ],
});

describe("#3888: the run line and Show commands", () => {
  it("with Show commands off there is no run line, and nothing counts the failed action", () => {
    const html = draw(true);
    expect(html).not.toContain('data-testid="run-line"');
    expect(html).not.toMatch(/\d+ failed/);
    expect(html).toBe("");
  });

  it("with Show commands on the run line counts the actions with no failed count, drawn or read", () => {
    const html = draw(false);
    expect(html).toContain('data-testid="run-line"');
    expect(html).toContain('aria-label="Worked for 5s · 2 actions"');
    expect(html).not.toMatch(/\d+ failed/);
    expect(html).not.toContain("run-failed");
  });

  it("the skill note is a line of its own with its undo, under the run line or with none", () => {
    for (const quiet of [true, false]) {
      const html = draw(quiet, [note]);
      expect(html.match(/data-testid="skill-note-line"/g)).toHaveLength(1);
      expect(html).toContain('<summary class="event-line" aria-label="Saved a skill: tide-check">');
      expect(html).toContain("Send &quot;undo&quot; to Wren");
      // Never part of the run line's own words.
      expect(html).not.toContain("Worked for 5s · 2 actions · Saved a skill");
      if (quiet) expect(html).not.toContain('data-testid="run-line"');
      else
        expect(html.indexOf('data-testid="run-line"')).toBeLessThan(
          html.indexOf('data-testid="skill-note-line"'),
        );
    }
  });

  it("with Show commands off, each memory a run saved is a line of its own, and one already there none", () => {
    const html = draw(true, [], saving);
    expect(html).not.toContain('data-testid="run-line"');
    expect(html.match(/data-testid="memory-line"/g)).toHaveLength(2);
    expect(html).toContain("Neap tides on Tuesday");
    expect(html).toContain("High water near noon");
    expect(html).not.toContain("Moon is full on the 4th");
    // With Show commands on, the run line holds them instead.
    expect(draw(false, [], saving)).not.toContain('data-testid="memory-line"');
  });

  it("with Show commands off, a routine the run scheduled and its new picture are lines of their own too", () => {
    const html = draw(true, [], saving);
    expect(html.match(/data-testid="change-line"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Scheduled “Morning tide”"');
    expect(html).toContain('aria-label="Changed the bot&#x27;s picture"');
    expect(draw(false, [], saving)).not.toContain('data-testid="change-line"');
  });
});

describe("#4471: a draft the bot saved in Gmail", () => {
  it("#4471: with Show commands off, a saved draft is a line of its own that says who it is to, and with it on there is none", () => {
    for (const to of ["ferry@example.com", "ferry@example.com and 2 others"]) {
      const html = draw(true, [], drafting("done", to));
      expect(html.match(/data-testid="change-line"/g)).toHaveLength(1);
      expect(html).toContain(`aria-label="Saved a draft to ${to}"`);
      expect(draw(false, [], drafting("done", to))).not.toContain('data-testid="change-line"');
    }
  });

  it("#4471: a draft saved on an engine that kept no one it is to says only that it was saved", () => {
    expect(draw(true, [], drafting("done"))).toContain('aria-label="Saved a draft"');
  });

  it("#4471: a draft that failed, or whose end the engine doesn't know, has no line, beside one that was saved", () => {
    const saved = drafting("done", "ferry@example.com");
    for (const status of ["failed", "unknown", "running"] as const) {
      const [other] = drafting(status).steps;
      const both = { ...saved, steps: [...saved.steps, { ...other!, id: "tool:other" }] };
      expect(draw(true, [], both).match(/data-testid="change-line"/g)).toHaveLength(1);
      expect(draw(true, [], drafting(status))).toBe("");
    }
    // Nor one Gmail may have saved, which keeps who it is to: the engine can't say it was saved.
    expect(draw(true, [], drafting("failed", "ferry@example.com"))).toBe("");
  });
});
