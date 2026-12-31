// F-044, F-045: a task's own model and effort on the desktop. The grey line's words, which
// changes belong to the open task, the effort each turn asked for, and the Details group's two
// forms: selects for a connection that may write, facts for one that may not.
import {
  initialConnectionState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type ClawtrateState,
  type GatewayStamp,
  type ReadStamp,
  type Task,
  type TaskModelTarget,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  chosenModel,
  failedWords,
  liveRead,
  paneRead,
  rowAfter,
  running,
  scopeOf,
  shows,
  TaskModel,
  taskModelRef,
  UNCONFIRMED,
} from "../src/TaskModel.tsx";
import {
  changesHere,
  keptModelChanges,
  MAX_MODEL_CHANGES,
  MAX_RUN_EFFORTS,
  modelChangeWords,
  nextMade,
  recordedRunEffort,
  recordRunEffort,
  rememberModelChange,
  runEffortKey,
  type ModelChange,
} from "../src/task-model.ts";

const TARGET: TaskModelTarget = { key: "agent:otto:work", botId: "otto", sessionId: "s1" };
const STAMP: GatewayStamp = { gatewayId: "gw", target: 2 };

const change = (over: Partial<ModelChange>): ModelChange => ({
  id: 1,
  made: 1,
  target: TARGET,
  stamp: STAMP,
  at: 1_000,
  text: "",
  ...over,
});

describe("F-045: the grey line says what changed, from the next turn", () => {
  it("names the model with its provider, the effort in words, and when it applies", () => {
    expect(modelChangeWords({ model: "acme/dev-2" }, "Otto", "low", "low")).toBe(
      "Model changed to acme/dev-2 · from the next turn",
    );
    expect(modelChangeWords({ thinkingLevel: "high" }, "Otto", "low", "high")).toBe(
      "How hard it thinks changed to High · from the next turn",
    );
    expect(modelChangeWords({ model: null, thinkingLevel: null }, "Otto", "high", null)).toBe(
      "Back to Otto's own model and how hard it thinks · from the next turn",
    );
    // The bot's model alone, the task's own effort kept.
    expect(modelChangeWords({ model: null }, "Otto", "high", "high")).toBe(
      "Back to Otto's own model · from the next turn",
    );
  });

  it("writes only the model a person chooses; on the engine the bot's own is null", () => {
    expect(chosenModel(false, "codex", "default", "codex/default")).toEqual({
      model: "codex/default",
    });
    expect(chosenModel(true, "codex", "gpt-b", "codex/default")).toEqual({ model: "codex/gpt-b" });
    // No effort goes with it: the task keeps its own.
    expect(chosenModel(true, "codex", "default", "codex/default")).toEqual({ model: null });
  });

  it("#7557: a return to the bot’s model also says which effort changed", () => {
    expect(modelChangeWords({ model: null, thinkingLevel: "low" }, "Ada", "high", "low")).toBe(
      "Back to Ada's own model · How hard it thinks changed to Low · from the next turn",
    );
  });

  it("says so when the gateway moved the effort with the model", () => {
    // The gateway re-resolves a level the new model doesn't offer: the row read back says which.
    expect(modelChangeWords({ model: "acme/dev-1" }, "Otto", "high", "low")).toBe(
      "Model changed to acme/dev-1, how hard it thinks to Low · from the next turn",
    );
    expect(modelChangeWords({ model: "acme/dev-1" }, "Otto", "high", null)).toBe(
      "Model changed to acme/dev-1, how hard it thinks to Otto's own · from the next turn",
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
      rememberModelChange({ ...change({}), made: nextMade(), at: n, text: `change ${n}` });
    const kept = keptModelChanges();
    expect(kept).toHaveLength(MAX_MODEL_CHANGES);
    expect(kept[0]!.text).toBe("change 5");
    expect(kept.at(-1)!.text).toBe(`change ${MAX_MODEL_CHANGES + 4}`);
  });
});

describe("F-044: a turn's record says only what was recorded for that turn", () => {
  const key = (run: string, stamp = STAMP) => runEffortKey(TARGET, stamp, run);

  it("records a turn's effort once, so a later change from anywhere never relabels it", () => {
    recordRunEffort(key("run-a"), "low");
    // The task's level changes later (on this device or another): the turn keeps what it asked.
    recordRunEffort(key("run-a"), "high");
    expect(recordedRunEffort(key("run-a"))).toBe("low");
  });

  it("gives a turn never seen under way no effort at all, not the task's level now", () => {
    expect(recordedRunEffort(key("run-never-seen"))).toBeUndefined();
  });

  it("records a turn that asked for none of the task's own as none, not the level before", () => {
    recordRunEffort(key("run-cleared"), null);
    expect(recordedRunEffort(key("run-cleared"))).toBeNull();
  });

  it("keeps a record to its gateway and connection, and at most the bound", () => {
    recordRunEffort(key("run-b"), "medium");
    expect(recordedRunEffort(key("run-b", { gatewayId: "other", target: 2 }))).toBeUndefined();
    for (let n = 0; n < MAX_RUN_EFFORTS + 3; n += 1) recordRunEffort(key(`bulk-${n}`), "off");
    expect(recordedRunEffort(key("run-b"))).toBeUndefined();
    expect(recordedRunEffort(key(`bulk-${MAX_RUN_EFFORTS + 2}`))).toBe("off");
  });
});

describe("F-045: changes are kept in the order they were made", () => {
  it("keeps a change made first before one whose read came back first", () => {
    const first = nextMade();
    const second = nextMade();
    rememberModelChange({ ...change({}), made: second, at: 2_000, text: "second" });
    rememberModelChange({ ...change({}), made: first, at: 2_500, text: "first" });
    const texts = keptModelChanges().map((each) => each.text);
    expect(texts.indexOf("first")).toBeLessThan(texts.indexOf("second"));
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
/** A state whose task rows were read on `read`, with `connection` live. */
const stateOn = (
  read: ReadStamp | null,
  connection: ConnectionState = CONNECTION,
  tasks: Task[] = [TASK],
): ClawtrateState => ({
  ...initialState,
  connection,
  discovery: { ...initialState.discovery, tasksRead: read },
  tasksByBot: { otto: tasks },
});
const LIVE: ReadStamp = { gatewayId: "gw", target: 2, connectedAt: CONNECTION.connectedAt };
/** The pane's read on the live connection. */
const HERE = { gatewayId: "gw", target: 2, connectedAt: CONNECTION.connectedAt };

/** A bridge over a state a test changes, telling its listeners. */
function bridgeOver(state: ClawtrateState) {
  let now = state;
  const listeners = new Set<(state: ClawtrateState) => void>();
  return {
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    set(next: ClawtrateState) {
      now = next;
      for (const listener of listeners) listener(next);
    },
  };
}

// The select reads the window's size as it draws.
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);

const render = (interactive: boolean, task: Task = TASK, state = stateOn(LIVE)) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridgeOver(state) as unknown as ClawtrateBridge,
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
    expect(html).toContain('aria-label="How hard it thinks: low"');
    expect(html).toContain("About this task&#x27;s model");
  });

  it("for one that may not, shows facts and offers nothing", () => {
    const html = render(false);
    expect(html).not.toContain('<button class="b-select"');
    // Its short name, as the menu shows it where it may change: no provider prefix (rule 18).
    expect(html).toContain("<dd>dev-1</dd>");
    expect(html).not.toContain("acme/dev-1");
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

describe("F-045: a change goes only to the gateway, connection and session its row was read from", () => {
  it("is offered only while the row on screen was read on the live connection", () => {
    expect(liveRead(LIVE, CONNECTION)).toEqual(HERE);
    // A row kept from the gateway before a reconnect, while the new list hasn't come.
    expect(liveRead({ ...LIVE, gatewayId: "old" }, { ...CONNECTION, gatewayId: "new" })).toBeNull();
    expect(liveRead({ ...LIVE, gatewayId: "gw" }, { ...CONNECTION, gatewayId: "new" })).toBeNull();
    expect(liveRead({ ...LIVE, target: 1 }, CONNECTION)).toBeNull();
    expect(liveRead({ ...LIVE, connectedAt: 5 }, { ...CONNECTION, connectedAt: 9 })).toBeNull();
    expect(liveRead({ ...LIVE, gatewayId: null }, { ...CONNECTION, gatewayId: null })).toBeNull();
    expect(liveRead(null, CONNECTION)).toBeNull();
    expect(liveRead(LIVE, { ...CONNECTION, status: "reconnecting" })).toBeNull();
  });

  it("shows the values and offers nothing while the row is from the connection before", () => {
    const stale = stateOn({ ...LIVE, gatewayId: "old" }, { ...CONNECTION, gatewayId: "new" });
    const html = render(true, TASK, stale);
    expect(html).toContain('aria-label="Model: dev-1"');
    expect(html).toMatch(
      /<button[^>]*class="b-select"[^>]*disabled=""[^>]*data-testid="task-model-select"/,
    );
    expect(html).toMatch(
      /<button[^>]*class="b-select"[^>]*disabled=""[^>]*data-testid="task-effort-select"/,
    );
  });
});

describe("F-045: the line says only what a read established", () => {
  const patch = { thinkingLevel: "high" };
  const changed = { ...TASK, effort: "high" } as Task;

  it("finds the change in a row of the same task and session read on the same connection", async () => {
    const over = bridgeOver(stateOn(LIVE));
    const found = rowAfter(over, TARGET, patch, HERE, 500);
    over.set(stateOn(LIVE, CONNECTION, [changed]));
    await expect(found).resolves.toMatchObject({ effort: "high" });
  });

  it("with no such row, confirms nothing: no line, and the pane says so", async () => {
    const over = bridgeOver(stateOn(LIVE));
    await expect(rowAfter(over, TARGET, patch, HERE, 50)).resolves.toBeUndefined();
    expect(UNCONFIRMED).toBe("Couldn't confirm the change. Showing what the gateway has.");
  });

  it("never counts a row first read on a later connection to the same gateway", async () => {
    const later = { ...CONNECTION, connectedAt: 99 };
    const over = bridgeOver(stateOn({ ...LIVE, connectedAt: 99 }, later, [changed]));
    await expect(rowAfter(over, TARGET, patch, HERE, 50)).resolves.toBeUndefined();
  });

  it("never counts a row of another session or another gateway", async () => {
    const otherSession = bridgeOver(
      stateOn(LIVE, CONNECTION, [{ ...changed, sessionId: "s2" } as Task]),
    );
    await expect(rowAfter(otherSession, TARGET, patch, HERE, 50)).resolves.toBeUndefined();
    const otherGateway = bridgeOver(
      stateOn({ ...LIVE, gatewayId: "new" }, { ...CONNECTION, gatewayId: "new" }, [changed]),
    );
    await expect(rowAfter(otherGateway, TARGET, patch, HERE, 50)).resolves.toBeUndefined();
  });
});

describe("F-045: a pending choice belongs to its task, session and connection", () => {
  it("is a different scope for another gateway, connection, session or task", () => {
    const here = scopeOf(TARGET, HERE);
    expect(scopeOf(TARGET, HERE)).toBe(here);
    expect(scopeOf(TARGET, { ...HERE, gatewayId: "new" })).not.toBe(here);
    expect(scopeOf(TARGET, { ...HERE, target: 3 })).not.toBe(here);
    expect(scopeOf({ ...TARGET, sessionId: "s2" }, HERE)).not.toBe(here);
    expect(scopeOf({ ...TARGET, key: "agent:otto:other" }, HERE)).not.toBe(here);
    expect(scopeOf(TARGET, null)).not.toBe(here);
    // A reconnect to the same gateway is a new connection: its scope is another.
    expect(scopeOf(TARGET, { ...HERE, connectedAt: 99 })).not.toBe(here);
  });
});

describe("F-045: the words say what happened", () => {
  it("says when a message already waiting started the next turn before the change was written", () => {
    expect(modelChangeWords({ model: "acme/dev-2" }, "Otto", "low", "low", true)).toBe(
      "Model changed to acme/dev-2 · a message already waiting ran first, so from the turn after it",
    );
    expect(modelChangeWords({ thinkingLevel: "high" }, "Otto", "low", "high", true)).toBe(
      "How hard it thinks changed to High · a message already waiting ran first, so from the turn after it",
    );
  });

  it("holds a change while a turn waits on the person, as while it runs", () => {
    const run = (state: string) => ({ runs: [{ state }] }) as unknown as Pick<Transcript, "runs">;
    expect(running(run("waiting"))).toBe(true);
    expect(running(run("running"))).toBe(true);
    expect(running(run("completed"))).toBe(false);
  });

  it("offers nothing for a row with no session id", () => {
    expect(paneRead({ ...TARGET, sessionId: null }, LIVE, CONNECTION)).toBeNull();
    expect(paneRead(TARGET, LIVE, CONNECTION)).toEqual(HERE);
  });
});
