// A task sees only its own tabs: those the bot's `open` returned in that task,
// recorded through the real hooks, and only while the bot's browser still
// lists them. Watching only, as off a development instance: no way to take
// control, no watch of the bot's browser, and the same pin. And the fixed
// health read.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FRAME_INTERVAL_MS, MAX_TASKS, MAX_TASK_TABS, VERSION } from "../index.js";
import { ATLAS, ATLAS_TAB, PIXEL_TAB, load, page, until } from "./harness.ts";

type Harness = ReturnType<typeof load>;
const TASK = "agent:atlas:task-one";
const OTHER_TASK = "agent:atlas:task-two";
const SECOND_TAB = "D".repeat(32);
const caller = (sessionKey: string) => ({ agentId: "atlas", sessionKey });
let calls = 0;

/** The bot's browser call through both hooks, as the gateway runs it; returns what the pin said. */
async function botCall(
  h: Harness,
  sessionKey: string,
  params: Record<string, unknown>,
  ended: { result?: unknown; error?: string } = {},
  agentId = "atlas",
) {
  calls += 1;
  const runId = `run-${calls}`;
  const toolCallId = `call-${calls}`;
  const pinned = await h.before(agentId, runId, toolCallId, params, { sessionKey });
  await h.hook(
    "after_tool_call",
    {
      toolName: "browser",
      runId,
      toolCallId,
      params: pinned?.params ?? params,
      ...ended,
    },
    { agentId, runId, toolCallId, sessionKey },
  );
  return pinned;
}

const opened = (targetId: string) => ({ result: { details: { targetId, url: "", title: "" } } });

async function listed(h: Harness, sessionKey: string) {
  const answer = await h.call("tabs", {}, caller(sessionKey));
  expect(answer.ok, JSON.stringify(answer.error)).toBe(true);
  return (answer.payload!.tabs as { targetId: string }[]).map((t) => t.targetId);
}

describe("a task sees only its own tabs", () => {
  it("lists only the tabs the bot's open returned in this task, and only while its browser lists them", async () => {
    const h = load({ opened: false });
    h.browser.lists.set(ATLAS, [page(ATLAS, ATLAS_TAB), page(ATLAS, SECOND_TAB)]);
    expect(await listed(h, TASK)).toEqual([]);
    await botCall(h, TASK, { action: "open", url: "http://127.0.0.1:9/a" }, opened(ATLAS_TAB));
    await botCall(
      h,
      OTHER_TASK,
      { action: "open", url: "http://127.0.0.1:9/b" },
      opened(SECOND_TAB),
    );
    expect(await listed(h, TASK)).toEqual([ATLAS_TAB]);
    expect(await listed(h, OTHER_TASK)).toEqual([SECOND_TAB]);
    // The bot's main task opened nothing.
    expect(await listed(h, "agent:atlas:main")).toEqual([]);
    // Closed: the browser no longer lists it, so neither does the task.
    h.browser.lists.set(ATLAS, [page(ATLAS, SECOND_TAB)]);
    expect(await listed(h, TASK)).toEqual([]);
  });

  it("refuses a view, a renewal or a take of a tab another task of the bot opened, as not this task's", async () => {
    const h = load({ opened: false });
    await botCall(h, OTHER_TASK, { action: "open" }, opened(ATLAS_TAB));
    const own = await h.call("view.open", { targetId: ATLAS_TAB }, caller(OTHER_TASK));
    expect(own.ok).toBe(true);
    for (const [method, params] of [
      ["view.open", { targetId: ATLAS_TAB }],
      ["view.renew", { targetId: ATLAS_TAB, streamId: own.payload!.streamId }],
      ["control.take", { targetId: ATLAS_TAB }],
    ] as const) {
      const answer = await h.call(method, params, caller(TASK));
      expect([answer.ok, answer.error?.code, answer.error?.details?.reason], method).toEqual([
        false,
        "FORBIDDEN",
        "tab_not_in_task",
      ]);
    }
    // Another bot's tab is still refused as not in this bot's browser.
    const foreign = await h.call("view.open", { targetId: PIXEL_TAB }, caller(TASK));
    expect(foreign.error?.details?.reason).toBe("tab_not_in_bots_browser");
    expect(h.state.leases.size).toBe(0);
    expect(h.state.streams.size).toBe(1);
  });

  it("records nothing from a failed open, another action, an open with no task, a call the pin refused, or another agent's open", async () => {
    const h = load({ opened: false });
    await botCall(h, TASK, { action: "open" }, { ...opened(ATLAS_TAB), error: "failed" });
    await botCall(h, TASK, { action: "navigate", url: "http://127.0.0.1:9/" }, opened(ATLAS_TAB));
    await botCall(h, TASK, { action: "tabs" }, opened(ATLAS_TAB));
    await botCall(h, "", { action: "open" }, opened(ATLAS_TAB));
    await botCall(h, TASK, { action: "open" }, { result: { details: { targetId: "short" } } });
    await botCall(h, TASK, { action: "open" }, { result: { targetId: ATLAS_TAB } });
    // Refused by the pin (an import), so it has no record and its result counts for nothing.
    const refused = await botCall(
      h,
      TASK,
      { action: "open", into: "bot-atlas" },
      opened(ATLAS_TAB),
    );
    expect(refused?.block).toBe(true);
    // Another agent's call, in a task named like this one's.
    await botCall(h, TASK, { action: "open" }, opened(ATLAS_TAB), "helper");
    expect(await listed(h, TASK)).toEqual([]);
    expect(h.state.taskTabs.size).toBe(0);
  });

  it("keeps at most MAX_TASK_TABS tabs a task and MAX_TASKS tasks, the oldest going first", async () => {
    const h = load({ opened: false });
    const id = (n: number) => n.toString(16).toUpperCase().padStart(32, "0");
    for (let n = 1; n <= MAX_TASK_TABS + 2; n += 1)
      await botCall(h, TASK, { action: "open" }, opened(id(n)));
    const kept = [...h.state.taskTabs.get(`atlas\n${TASK}`)!];
    expect(kept).toHaveLength(MAX_TASK_TABS);
    expect(kept[0]).toBe(id(3));
    for (let n = 0; n < MAX_TASKS; n += 1)
      await botCall(h, `agent:atlas:t${n}`, { action: "open" }, opened(ATLAS_TAB));
    expect(h.state.taskTabs.size).toBe(MAX_TASKS);
    expect(h.state.taskTabs.has(`atlas\n${TASK}`)).toBe(false);
    // Opening again in a task keeps it: the most recent is the last to go.
    await botCall(h, "agent:atlas:t0", { action: "open" }, opened(SECOND_TAB));
    await botCall(h, "agent:atlas:new", { action: "open" }, opened(ATLAS_TAB));
    expect(h.state.taskTabs.has("atlas\nagent:atlas:t0")).toBe(true);
    expect(h.state.taskTabs.has("atlas\nagent:atlas:t1")).toBe(false);
  });
});

describe("watching only", () => {
  it("has no take, input or release, opens no watch of the bot's browser, and pins its calls the same", async () => {
    const h = load({ control: false, opened: false });
    expect([...h.methods.keys()].sort()).toEqual(
      ["health", "tabs", "view.open", "view.renew"].map((m) => `clawtrate-computer.${m}`),
    );
    const pinned = await botCall(
      h,
      TASK,
      { action: "open", profile: "openclaw" },
      opened(ATLAS_TAB),
    );
    expect(pinned?.params).toMatchObject({ action: "open", profile: "bot-atlas", target: "host" });
    expect(await listed(h, TASK)).toEqual([ATLAS_TAB]);
    const view = await h.call("view.open", { targetId: ATLAS_TAB }, caller(TASK));
    expect(view.ok).toBe(true);
    const socket = await h.upgrade(String(view.payload!.wsPath));
    await until(() => h.browser.sent("Page.startScreencast").length === 1);
    expect(socket.status).toBe("HTTP/1.1 101 Switching Protocols");
    // The only connections are the view's own, to its tab: none to the browser.
    expect(h.browser.sockets.map((s) => s.url)).toEqual([
      `${ATLAS.replace("http", "ws")}/devtools/page/${ATLAS_TAB}`,
    ]);
    // The other agents are still kept out of the bot's profile.
    const other = await h.before("helper", "r", "c", { action: "open", profile: "bot-atlas" });
    expect(other?.block).toBe(true);
  });
});

describe("the health read", () => {
  it("answers the same fixed version and control flag, for no task, to anyone on the read tier", async () => {
    const answers: unknown[] = [];
    for (const control of [true, false]) {
      const h = load({ control });
      const health = h.methods.get("clawtrate-computer.health")!;
      await health.handler({
        params: { sessionKey: "agent:atlas:main", anything: 1 },
        respond: (ok: boolean, payload: unknown) => answers.push([ok, payload]),
      });
    }
    expect(answers).toEqual([
      [true, { version: VERSION, control: true }],
      [true, { version: VERSION, control: false }],
    ]);
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"));
    expect(VERSION).toBe(pkg.version);
  });
});

describe("pacing", () => {
  it("acknowledges a frame only after the interval, so the browser sends at most ten a second", async () => {
    expect(FRAME_INTERVAL_MS).toBe(100);
    const h = load({ frameIntervalMs: 200 });
    const view = await h.call("view.open", { targetId: ATLAS_TAB });
    await h.upgrade(String(view.payload!.wsPath));
    await until(() => h.browser.sent("Page.startScreencast").length === 1);
    const cdp = h.browser.tabSockets.at(-1)!;
    const at = performance.now();
    cdp.event("Page.screencastFrame", { data: "/9j/", sessionId: 7, metadata: {} });
    await until(() => h.browser.sent("Page.screencastFrameAck").length === 1);
    const acked = h.browser.sent("Page.screencastFrameAck")[0]!;
    expect(acked.params).toEqual({ sessionId: 7 });
    expect(acked.t - at).toBeGreaterThanOrEqual(190);
  });
});
