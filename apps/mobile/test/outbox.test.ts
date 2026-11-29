// What the iPhone's chat shows of your messages while core's outbox holds them, how a run you
// stopped ended, the composer's words and sizes, a new task's route, and drafts (#54, #56).

import {
  emptyActivity,
  initialState,
  newRun,
  type ClawtrateState,
  type OutgoingMessage,
  type OutgoingStatus,
  type Run,
  type ScopeUpgradeState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { deferred, memoryStorage, sleep } from "../../../packages/core/test/fake-gateway.ts";
import { createDrafts, DRAFTS_KEY, draftKey, MAX_DRAFTS } from "../src/drafts.ts";
import { back, current, panesFor, startedTask } from "../src/navigation.ts";
import {
  askWords,
  composerView,
  FIELD_LINES,
  fieldMaxHeight,
} from "../src/presentation/composer.ts";
import {
  endingRow,
  outgoingRow,
  withOutgoing,
  type OutgoingRow,
} from "../src/presentation/outbox.ts";
import type { ChatRow } from "../src/transcript.ts";

const KEY = "agent:otto:disk";

function message(status: OutgoingStatus, extra: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    id: `m-${status}`,
    text: `A message ${status}`,
    mode: "new",
    status,
    runId: null,
    messageSeq: null,
    leftAt: null,
    createdAt: 1,
    error: null,
    attachments: [],
    ...extra,
  };
}

function transcript(extra: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
    ...extra,
  };
}

const run = (state: Run["state"], extra: Partial<Run> = {}): Run => ({
  ...newRun("run-1", { state, origin: "local", bound: true }, 1),
  ...extra,
});

/** What a row says and offers, in one line. */
const said = (row: OutgoingRow) =>
  [
    row.accepted ? "yours" : "waiting",
    row.caption,
    row.reason,
    row.tone,
    row.actions.map((action) => `${action.label}=${action.command}`).join(","),
  ]
    .filter(Boolean)
    .join(" | ");

describe("your messages while core's outbox holds them (F-075, F-287)", () => {
  it("each state reads as the desktop's: in your colour once accepted, with Resend and Delete where delivery failed or isn't known", () => {
    const online = (status: OutgoingStatus, extra?: Partial<OutgoingMessage>) =>
      said(outgoingRow(message(status, extra), true));
    expect(online("sending")).toBe("waiting");
    expect(online("awaiting-access")).toBe("waiting");
    expect(online("sent")).toBe("yours");
    expect(online("sent", { mode: "steer" })).toBe("yours | Steer requested");
    expect(online("sent", { mode: "steer", steer: "joined" })).toBe("yours | Steer");
    expect(online("checking")).toBe(
      "waiting | No answer from the gateway yet. Checking whether it was sent…",
    );
    expect(online("unknown")).toBe(
      "waiting | Not known whether the gateway received it | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("unconfirmed")).toBe(
      "yours | The gateway took it, but its history doesn't show it | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("failed", { error: "Budget exhausted" })).toBe(
      "waiting | Failed to send | Budget exhausted | danger | Resend=retryMessage,Delete=deleteMessage",
    );
    expect(online("failed", { mode: "queue", error: "Busy" })).toBe(
      "waiting | Couldn't start | Busy | danger | Try again=retryMessage,Delete=deleteMessage",
    );
    expect(online("not-sent")).toBe("waiting | Not sent | Send=retryMessage,Remove=deleteMessage");
    expect(online("not-sent", { notSentReason: "files-unavailable" })).toBe(
      "waiting | Not sent | Remove=deleteMessage",
    );
    expect(online("queued")).toBe("waiting | Queued | Cancel=cancelQueued");
    expect(online("held")).toBe("waiting | Held until you answer | Cancel=cancelQueued");
  });

  it("F-287: one written offline is marked to send after reconnect, until it has gone", () => {
    for (const status of ["sending", "awaiting-access"] as const)
      expect(said(outgoingRow(message(status), false))).toBe("waiting | Sends when reconnected");
    expect(said(outgoingRow(message("sent"), false))).toBe("yours");
  });
});

describe("where your messages go among the chat's rows", () => {
  const history: ChatRow = { kind: "bot", id: "a-1", text: "Earlier answer" };
  const live: ChatRow = { kind: "bot", id: "live:run-1", text: "Writing…" };
  const running: ChatRow = { kind: "running", id: "running", text: "Thinking", tone: "live" };
  const ids = (rows: ReturnType<typeof withOutgoing>) => rows.map((row) => row.id);

  it("each before the reply of the run it started, a steer after the reply it joined, those that wait last", () => {
    const shown = withOutgoing(
      [history, live, running],
      transcript({
        runs: [run("running")],
        outbox: [
          message("sent", { id: "first", runId: "run-1" }),
          message("sent", { id: "steer", mode: "steer", runId: "run-1" }),
          message("queued", { id: "later", mode: "queue" }),
          message("cancelled", { id: "gone" }),
        ],
      }),
      true,
      "Otto",
    );
    expect(ids(shown)).toEqual(["a-1", "first", "live:run-1", "steer", "running", "later"]);
  });

  it("with nothing running, after history", () => {
    const shown = withOutgoing(
      [history],
      transcript({ outbox: [message("sending", { id: "next" })] }),
      false,
      "Otto",
    );
    expect(ids(shown)).toEqual(["a-1", "next"]);
  });
});

describe("how a run you stopped ended (F-097)", () => {
  const ending = (last: Run, runs: Run[] = []) =>
    endingRow(transcript({ runs: [...runs, last] }), "Otto")?.text ?? null;
  const stopped = { stopRequestedAt: 5, outcomeKnown: true };

  it("says it stopped, as the desktop's note does, once the gateway confirmed", () => {
    expect(ending(run("stopped", stopped))).toBe("Stopped. Completed actions are not undone.");
    expect(ending(run("stopped", { ...stopped, startedAt: 0, endedAt: 12_000 }))).toBe(
      "Stopped after 12s. Completed actions are not undone.",
    );
    expect(ending(run("stopped", { stopRequestedAt: 5, outcomeKnown: false }))).toBe(
      "Stop requested. The gateway has not confirmed that the turn stopped.",
    );
    expect(ending(run("completed", { finishedBeforeStop: true }))).toBe(
      "Finished before Stop took effect. The turn completed normally.",
    );
    expect(ending(run("stopped", { ...stopped, stoppedForTimeouts: 3 }))).toBe(
      "Stopped after 3 tool calls in a row timed out. The machine Otto works on may not be responding. Completed actions are not undone.",
    );
  });

  it("says nothing for a run stopped elsewhere, one still going, or one a later run followed", () => {
    expect(ending(run("stopped", { stopRequestedAt: null, outcomeKnown: true }))).toBeNull();
    expect(ending(run("stopping", stopped))).toBeNull();
    expect(ending(run("completed"))).toBeNull();
    expect(ending({ ...run("completed"), id: "run-2" }, [run("stopped", stopped)])).toBeNull();
  });
});

describe("the composer's words and size", () => {
  const during = (state: Run["state"] | null, connected = true) =>
    composerView(transcript({ runs: state ? [run(state)] : [] }), "Otto", connected).placeholder;

  it("F-068: the placeholder is Ask Otto on iPhone; a run's forms are the desktop's", () => {
    expect(during(null)).toBe("Ask Otto");
    expect(during("running")).toBe("Ask Otto");
    expect(during("waiting")).toBe("Answer above, or message Otto");
    expect(during("stopping")).toBe("Queue a message for Otto");
    expect(during(null, false)).toBe("Offline. Messages send when you reconnect.");
    expect(composerView(undefined, "Otto", true).placeholder).toBe("Ask Otto");
  });

  it("offers Stop only for the run going on, and Stopping while it stops", () => {
    const view = (state: Run["state"]) =>
      composerView(transcript({ runs: [run(state)] }), "Otto", true);
    expect(view("running").stoppable?.id).toBe("run-1");
    expect(view("stopping")).toMatchObject({ stoppable: null, stopping: true });
    expect(composerView(transcript({ runs: [run("running")] }), "Otto", false).stoppable).toBe(
      null,
    );
  });

  it("the field grows to six lines, at most 30% of the window, and never below one line, at every text size", () => {
    const line = 24;
    expect(fieldMaxHeight(1, 844)).toBe(line * FIELD_LINES);
    expect(fieldMaxHeight(3.12, 844)).toBeCloseTo(844 * 0.3);
    expect(fieldMaxHeight(3.12, 200)).toBeCloseTo(line * 3.12);
    for (const scale of [0.82, 1, 1.35, 2, 3.12])
      expect(fieldMaxHeight(scale, 844)).toBeLessThanOrEqual(Math.max(line * scale, 844 * 0.3));
  });

  it("the one button that asks for sending says how the ask stands, in no words about approval", () => {
    const words = (status: ScopeUpgradeState["status"], error: string | null = null) =>
      askWords({ ...initialState.connection.upgrade, status, error });
    expect(words("idle")).toEqual({
      label: "Turn on sending",
      line: null,
      busy: false,
      disabled: false,
    });
    expect(words("requesting")).toMatchObject({ busy: true, disabled: true });
    expect(words("pending")).toMatchObject({ disabled: true, line: expect.any(String) });
    expect(words("rejected")).toMatchObject({ label: "Ask again", disabled: false });
    expect(words("expired")).toMatchObject({ label: "Ask again" });
    expect(words("error", "The gateway is busy.")).toMatchObject({
      label: "Ask again",
      line: "The gateway is busy.",
    });
    for (const status of [
      "idle",
      "requesting",
      "pending",
      "approved",
      "rejected",
      "expired",
      "error",
    ] as const)
      expect(JSON.stringify(words(status))).not.toMatch(/approv|permission/i);
  });
});

describe("a new task's route", () => {
  const bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const made: Task = { ...startedTask("otto", "agent:otto:fresh"), title: "Start a report" };
  const state = (tasks: Task[] = []): ClawtrateState => ({
    ...initialState,
    bots: [bot],
    tasksByBot: { otto: tasks },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
  });

  it("opens as the bot's chat, goes back to its tasks, and is the task once the list has it", () => {
    const fresh = { name: "new", botId: "otto", key: null } as const;
    expect(panesFor(fresh, false)).toEqual({ list: null, chat: "task" });
    expect(panesFor(fresh, true)).toEqual({ list: "bot", chat: "task" });
    expect(back(fresh)).toEqual({ name: "bot", botId: "otto" });
    const created = { ...fresh, key: "agent:otto:fresh" };
    // Not listed yet: the chat stays, with the new task as this device knows it.
    expect(current(created, state())).toEqual(created);
    expect(startedTask("otto", "agent:otto:fresh")).toMatchObject({
      key: "agent:otto:fresh",
      botId: "otto",
      title: "New task",
      status: "idle",
    });
    expect(current(created, state([made]))).toEqual({
      name: "task",
      botId: "otto",
      key: "agent:otto:fresh",
    });
    expect(current(created, { ...state(), bots: [] })).toEqual({ name: "home" });
  });
});

describe("drafts (F-073)", () => {
  const A = draftKey({ gatewayId: "gw-1", gatewayUrl: "ws://a" }, KEY);

  it("belong to one task on one gateway, by its identity, or its address until it names itself", () => {
    expect(draftKey({ gatewayId: "gw-1", gatewayUrl: "ws://a" }, KEY)).toBe(`gw-1|${KEY}`);
    expect(draftKey({ gatewayId: "gw-1", gatewayUrl: "ws://b" }, KEY)).toBe(`gw-1|${KEY}`);
    expect(draftKey({ gatewayId: null, gatewayUrl: "ws://a" }, KEY)).toBe(`ws://a|${KEY}`);
    expect(draftKey({ gatewayId: "gw-2", gatewayUrl: "ws://a" }, KEY)).not.toBe(A);
  });

  it("are kept over a launch, and an empty one is gone from the store", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    drafts.set(A, "Half a thought");
    await sleep(0);
    const again = createDrafts(storage);
    expect(again.get(A)).toBe("");
    await again.ready;
    expect(again.get(A)).toBe("Half a thought");
    again.set(A, "");
    await sleep(0);
    expect(storage.data.has(DRAFTS_KEY)).toBe(false);
  });

  it("written before the kept ones are read win over them, an emptied one too", async () => {
    const storage = memoryStorage({
      [DRAFTS_KEY]: JSON.stringify({ [A]: "kept", other: "also kept" }),
    });
    const drafts = createDrafts(storage);
    drafts.set(A, "");
    drafts.set("third", "new");
    await drafts.ready;
    await sleep(0);
    expect(drafts.get(A)).toBe("");
    expect(drafts.get("other")).toBe("also kept");
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({ other: "also kept", third: "new" });
    // Newest last, so the oldest gives way first.
    expect(Object.keys(JSON.parse(storage.data.get(DRAFTS_KEY)!))).toEqual(["other", "third"]);
  });

  it("are written one at a time, the latest last, so an earlier write never wins", async () => {
    const storage = memoryStorage();
    const writes: string[] = [];
    const first = deferred<void>();
    let held = true;
    const drafts = createDrafts({
      ...storage,
      set: async (key, value) => {
        writes.push(value);
        if (held) {
          held = false;
          await first.promise;
        }
        await storage.set(key, value);
      },
    });
    await drafts.ready;
    drafts.set(A, "W");
    drafts.set(A, "Wh");
    drafts.set(A, "What");
    expect(writes).toHaveLength(1);
    first.resolve();
    await sleep(0);
    expect(writes.map((value) => JSON.parse(value)[A])).toEqual(["W", "What"]);
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({ [A]: "What" });
  });

  it("keep the newest fifty, live on when the store fails, and ignore a kept value that isn't drafts", async () => {
    const storage = memoryStorage({ [DRAFTS_KEY]: "not json" });
    const drafts = createDrafts(storage);
    await drafts.ready;
    for (let i = 0; i <= MAX_DRAFTS; i += 1) drafts.set(`task-${i}`, `draft ${i}`);
    expect(drafts.get("task-0")).toBe("");
    expect(drafts.get(`task-${MAX_DRAFTS}`)).toBe(`draft ${MAX_DRAFTS}`);
    const failing = createDrafts({
      get: () => Promise.reject(new Error("locked")),
      set: () => Promise.reject(new Error("locked")),
      delete: () => Promise.reject(new Error("locked")),
    });
    await failing.ready;
    failing.set(A, "still here");
    await sleep(0);
    expect(failing.get(A)).toBe("still here");
  });
});
