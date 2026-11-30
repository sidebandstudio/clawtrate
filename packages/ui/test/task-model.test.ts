// F-044, F-045: a task's own model and effort on the desktop. The grey line's words, which
// changes belong to the open task, the effort each turn asked for, and the Details group's two
// forms: selects for a connection that may write, facts for one that may not.
import {
  initialConnectionState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayStamp,
  type Task,
  type TaskModelTarget,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { failedWords, shows, TaskModel, taskModelRef } from "../src/TaskModel.tsx";
import {
  changesHere,
  keptModelChanges,
  MAX_MODEL_CHANGES,
  modelChangeWords,
  rememberModelChange,
  requestedEffort,
  type ModelChange,
} from "../src/task-model.ts";

const TARGET: TaskModelTarget = { key: "agent:otto:work", botId: "otto", sessionId: "s1" };
const STAMP: GatewayStamp = { gatewayId: "gw", target: 2 };

const change = (over: Partial<ModelChange>): ModelChange => ({
  id: 1,
  target: TARGET,
  stamp: STAMP,
  at: 1_000,
  text: "",
  previousEffort: "low",
  effort: "high",
  ...over,
});

describe("F-045: the grey line says what changed, from the next turn", () => {
  it("names the model with its provider, the effort in words, and when it applies", () => {
    expect(modelChangeWords({ model: "acme/dev-2" }, "Otto", "low", "low")).toBe(
      "Model changed to acme/dev-2 · from the next turn",
    );
    expect(modelChangeWords({ thinkingLevel: "high" }, "Otto", "low", "high")).toBe(
      "Effort changed to High · from the next turn",
    );
    expect(modelChangeWords({ model: null, thinkingLevel: null }, "Otto", "high", null)).toBe(
      "Back to Otto's own model and effort · from the next turn",
    );
  });

  it("says so when the gateway moved the effort with the model", () => {
    // The gateway re-resolves a level the new model doesn't offer: the row read back says which.
    expect(modelChangeWords({ model: "acme/dev-1" }, "Otto", "high", "low")).toBe(
      "Model changed to acme/dev-1, effort to Low · from the next turn",
    );
    expect(modelChangeWords({ model: "acme/dev-1" }, "Otto", "high", null)).toBe(
      "Model changed to acme/dev-1, effort to Otto's own · from the next turn",
    );
  });
});

describe("F-045: a change belongs to the task, session and gateway it was made on", () => {
  it("keeps only this task's changes in this session on this gateway and target", () => {
    const mine = change({ id: 1 });
    const all = [
      mine,
      change({ id: 2, target: { ...TARGET, key: "agent:otto:other" } }),
      change({ id: 3, target: { ...TARGET, sessionId: "s0" } }),
      change({ id: 4, target: { ...TARGET, botId: "pip" } }),
      change({ id: 5, stamp: { gatewayId: "other", target: 2 } }),
      change({ id: 6, stamp: { gatewayId: "gw", target: 3 } }),
      change({ id: 7, stamp: { gatewayId: null, target: 2 } }),
    ];
    expect(changesHere(all, TARGET, STAMP)).toEqual([mine]);
    // A gateway that hasn't named itself has no changes.
    expect(
      changesHere([change({ stamp: { gatewayId: null, target: 2 } })], TARGET, {
        gatewayId: null,
        target: 2,
      }),
    ).toEqual([]);
  });

  it(`keeps at most ${MAX_MODEL_CHANGES}, the oldest giving way`, () => {
    for (let n = 0; n < MAX_MODEL_CHANGES + 5; n += 1)
      rememberModelChange({ ...change({}), at: n, text: `change ${n}` });
    const kept = keptModelChanges();
    expect(kept).toHaveLength(MAX_MODEL_CHANGES);
    expect(kept[0]!.text).toBe("change 5");
    expect(kept.at(-1)!.text).toBe(`change ${MAX_MODEL_CHANGES + 4}`);
  });
});

describe("F-044: each turn records the effort it asked for", () => {
  const changes = [
    change({ id: 1, at: 1_000, previousEffort: "low", effort: "high" }),
    change({ id: 2, at: 2_000, previousEffort: "high", effort: null }),
  ];

  it("gives a turn the task's level when it started, not the level now", () => {
    expect(requestedEffort(changes, 500, null)).toBe("low");
    expect(requestedEffort(changes, 1_500, null)).toBe("high");
    // After the last change: the level it left, here none of the task's own.
    expect(requestedEffort(changes, 2_500, "medium")).toBeNull();
  });

  it("with no change made here, is the task's level now; with no start, claims none", () => {
    expect(requestedEffort([], 500, "medium")).toBe("medium");
    expect(requestedEffort(changes, null, "medium")).toBeNull();
  });
});

describe("F-045: what a failed change says", () => {
  it("gives the gateway's reason, or that its answer didn't come", () => {
    expect(failedWords(new Error('thinkingLevel "ultra" is not supported for acme/dev-1'))).toBe(
      'Couldn\'t change the model: thinkingLevel "ultra" is not supported for acme/dev-1',
    );
    const lost = Object.assign(new Error("The gateway didn't confirm the model change."), {
      name: "OutcomeUnknownError",
    });
    expect(failedWords(lost)).toBe("Couldn't confirm the change. Showing what the gateway has.");
  });
});

const OTTO = { id: "otto", name: "Otto", model: "acme/dev-1" } as Bot;
const TASK = {
  key: TARGET.key,
  botId: "otto",
  sessionId: "s1",
  title: "Work",
  inheritedModel: "acme/dev-1",
  effort: "low",
} as Task;
/** The task with a field left out, as a row that doesn't report it. */
const without = (field: "effort" | "inheritedModel"): Task => {
  const task = { ...TASK };
  delete task[field];
  return task;
};
const CONNECTION: ConnectionState = {
  ...initialConnectionState,
  status: "connected",
  gatewayId: "gw",
  target: 2,
};
const bridge = {
  getState: () => initialState,
  subscribe: () => () => {},
  send: () => Promise.resolve(),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

// The select reads the window's size as it draws.
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);

const render = (interactive: boolean, task: Task = TASK) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(TaskModel, {
        bot: OTTO,
        task,
        transcript: undefined,
        connection: CONNECTION,
        interactive,
        visible: true,
        announce: () => {},
      }),
    }),
  );

describe("F-045: the task's model and effort in its Details", () => {
  it("is the session's own model, else the one it inherits", () => {
    expect(taskModelRef({ modelOverride: "acme/dev-2", inheritedModel: "acme/dev-1" })).toEqual({
      provider: "acme",
      model: "dev-2",
      account: null,
    });
    expect(taskModelRef({ inheritedModel: "acme/dev-1" })?.model).toBe("dev-1");
    expect(taskModelRef({})).toBeNull();
  });

  it("for a connection that may write, shows two selects, waiting for the models", () => {
    const html = render(true);
    expect(html).toContain('data-testid="task-model-select"');
    expect(html).toContain('aria-label="Model: dev-1"');
    expect(html).toContain('aria-label="Effort: low"');
    expect(html).toContain("About this task&#x27;s model");
  });

  it("for one that may not, shows facts and offers nothing", () => {
    const html = render(false);
    expect(html).not.toContain('<button class="b-select"');
    expect(html).toContain("<dd>acme/dev-1</dd>");
    expect(html).toContain("<dd>Low</dd>");
    expect(render(false, without("effort"))).toContain("<dd>Otto&#x27;s own</dd>");
  });

  it("draws nothing when the session row reports no model", () => {
    expect(render(true, without("inheritedModel"))).toBe("");
  });
});

describe("F-045: the line follows the row core read back, not the one shown before it", () => {
  it("takes a row as showing a change only when it holds what the patch set", () => {
    const row = { ...TASK, modelOverride: "acme/dev-2", effort: "high" } as Task;
    expect(shows(row, { model: "acme/dev-2" })).toBe(true);
    expect(shows(row, { thinkingLevel: "high" })).toBe(true);
    // The snapshot from before the change: not yet.
    expect(shows(TASK, { thinkingLevel: "high" })).toBe(false);
    expect(shows(TASK, { model: "acme/dev-2" })).toBe(false);
    // Back to the bot's own: no model or effort of the task's own left.
    expect(shows(TASK, { model: null, thinkingLevel: null })).toBe(false);
    expect(shows(without("effort"), { model: null, thinkingLevel: null })).toBe(true);
    expect(shows(undefined, { thinkingLevel: "high" })).toBe(false);
  });
});
