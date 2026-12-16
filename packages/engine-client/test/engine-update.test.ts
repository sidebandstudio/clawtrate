// The engine's own update as the client follows it in `engineUpdate`: each step with a stand-in for
// the engine's answers, then through the session against an engine whose update program is a
// stand-in, its restart a close and a start on the same home.
import {
  createStore,
  initialState,
  type ClawtrateState,
  type EngineUpdateState,
  type Task,
} from "@clawtrate/core";
import type { Payload } from "@clawtrate/engine/wire";
import { describe, expect, it, vi } from "vitest";
import { RETRY_MAX_MS } from "../src/clock.ts";
import { createEngineUpdates, RESTART_WAIT_MS, WAIT_AGAIN_MS } from "../src/engine-update.ts";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";
import { EngineRefusal, NOT_CONNECTED } from "../src/requests.ts";
import { connected, engine, manualClock, peer, until } from "./engine.ts";
import type * as UpdateCalls from "../../engine/src/update-calls.ts";

// The engine's calls as they are where its switch is on, whatever system the test runs on: it is
// off on Linux.
vi.mock("../../engine/src/update-calls.ts", async (actual) => ({
  ...(await actual<typeof UpdateCalls>()),
  IN_APP_UPDATE: true,
}));

/** The flow on a store of its own, connected to an engine on `1.0.0` whose start is `start-1`. */
function stand() {
  const store = createStore<ClawtrateState>({
    ...initialState,
    connection: { ...initialState.connection, status: "connected", serverVersion: "1.0.0" },
  });
  const calls: {
    kind: string;
    payload: Payload;
    answer(value: unknown): void;
    fail(error: unknown): void;
  }[] = [];
  const clock = manualClock();
  const updates = createEngineUpdates({
    store,
    clock,
    call: (kind, payload) =>
      new Promise((answer, fail) => calls.push({ kind, payload, answer, fail })),
  });
  updates.welcomed("start-1", "1.0.0");
  const shown = (): EngineUpdateState | undefined => store.get().engineUpdate;
  const tasks = (status: Task["status"]) =>
    store.update((state) => ({
      ...state,
      tasksByBot: { ada: [{ key: "task-1", botId: "ada", status } as Task] },
    }));
  /** As the client has it: the start first, then the connected state. */
  const welcome = (startId: string, serverVersion: string) => {
    updates.welcomed(startId, serverVersion);
    store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "connected", serverVersion },
    }));
  };
  /** Lets the answers given settle. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { store, calls, clock, updates, shown, tasks, welcome, settle };
}

describe("checking", () => {
  it("shows the check's answer until it is dismissed", async () => {
    const s = stand();
    s.updates.check();
    expect(s.shown()).toEqual({ phase: "checking" });
    expect(s.calls.map((call) => [call.kind, call.payload])).toEqual([["engine.update.check", {}]]);
    s.calls[0]!.answer({ result: "available", current: "1.0.0", newest: "2.0.0" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "available", current: "1.0.0", newest: "2.0.0" });
    s.updates.dismiss();
    expect(s.shown()).toBeUndefined();
    s.updates.check();
    s.calls[1]!.answer({ result: "current", current: "1.0.0" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "current", current: "1.0.0" });
  });

  it("says why it failed, in the words it knows", async () => {
    const cases: [(call: ReturnType<typeof stand>["calls"][number]) => void, string][] = [
      [(call) => call.answer({ result: "failed", reason: "no-feed" }), "no-feed"],
      [(call) => call.answer({ result: "failed", reason: "something-new" }), "failed"],
      [(call) => call.answer(null), "failed"],
      [(call) => call.fail(new NotAvailable()), "not-available"],
      [(call) => call.fail(new EngineRefusal("not allowed")), "not-allowed"],
      [(call) => call.fail(new EngineRefusal("The engine is closing.")), "failed"],
      [(call) => call.fail(new Error(NOT_CONNECTED)), "not-connected"],
    ];
    for (const [end, reason] of cases) {
      const s = stand();
      s.updates.check();
      end(s.calls[0]!);
      await s.settle();
      expect(s.shown(), reason).toEqual({ phase: "failed", reason });
    }
  });

  it("drops a check's answer once dismissed", async () => {
    const s = stand();
    s.updates.check();
    s.updates.dismiss();
    s.calls[0]!.answer({ result: "current", current: "1.0.0" });
    await s.settle();
    expect(s.shown()).toBeUndefined();
  });

  it("drops a check cut off when the client lets go of the engine", async () => {
    const s = stand();
    s.updates.check();
    s.updates.forget();
    s.store.update((state) => ({ ...initialState, connection: state.connection }));
    s.calls[0]!.fail(new Error(NOT_CONNECTED));
    await s.settle();
    expect(s.shown()).toBeUndefined();
  });
});

describe("updating", () => {
  it("updates at once when no bot is at work, and now whatever runs", async () => {
    const s = stand();
    s.updates.update(false);
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls.map((call) => [call.kind, call.payload])).toEqual([["engine.update", {}]]);
    s.calls[0]!.answer({ result: "current", current: "1.0.0" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "current", current: "1.0.0", asked: true });

    const t = stand();
    t.tasks("running");
    t.updates.update(true);
    expect(t.calls.map((call) => call.payload)).toEqual([{ now: true }]);
  });

  it("waits for the bots to finish, and keeps waiting while the engine says turns run", async () => {
    const s = stand();
    s.tasks("running");
    s.updates.update(false);
    expect(s.shown()).toEqual({ phase: "waiting" });
    s.tasks("waiting");
    expect(s.calls).toEqual([]);
    s.tasks("done");
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls.map((call) => call.payload)).toEqual([{}]);
    s.calls[0]!.answer({ result: "failed", reason: "turns-running" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "waiting" });
    // No change of what this client sees asks again, until the wait has passed.
    s.tasks("idle");
    expect(s.calls).toHaveLength(1);
    s.clock.advance(WAIT_AGAIN_MS);
    expect(s.calls).toHaveLength(2);
    s.calls[1]!.answer({ result: "failed", reason: "turns-running" });
    await s.settle();
    // Bots this client sees at work, then done: asked again at their end.
    s.tasks("queued");
    s.tasks("done");
    expect(s.calls).toHaveLength(3);
    s.calls[2]!.answer({ result: "current", current: "1.0.0" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "current", current: "1.0.0", asked: true });
  });

  it("ends a wait when dismissed, or updates now from it", async () => {
    const s = stand();
    s.tasks("running");
    s.updates.update(false);
    s.updates.dismiss();
    expect(s.shown()).toBeUndefined();
    s.tasks("done");
    expect(s.calls).toEqual([]);

    s.tasks("running");
    s.updates.update(false);
    s.updates.update(true);
    expect(s.calls.map((call) => call.payload)).toEqual([{ now: true }]);
    s.tasks("done");
    expect(s.calls).toHaveLength(1);
  });

  it("shows what the engine answered while it still runs", async () => {
    const answers: [unknown, EngineUpdateState][] = [
      [
        { result: "updated", from: "1.0.0", to: "2.0.0" },
        { phase: "updated", from: "1.0.0", to: "2.0.0", atNextStart: true },
      ],
      [
        { result: "current", current: "1.0.0" },
        { phase: "current", current: "1.0.0", asked: true },
      ],
      [
        { result: "failed", reason: "bad-package" },
        { phase: "failed", reason: "bad-package", asked: true },
      ],
    ];
    for (const [answer, state] of answers) {
      const s = stand();
      s.updates.update(true);
      s.calls[0]!.answer(answer);
      await s.settle();
      expect(s.shown()).toEqual(state);
    }
  });

  it("is restarting once the connection drops, then updated on a newer version", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    expect(s.shown()).toEqual({ phase: "restarting" });
    // Neither a check nor a dismiss reaches an update that is out.
    s.updates.check();
    s.updates.dismiss();
    expect(s.shown()).toEqual({ phase: "restarting" });
    s.welcome("start-2", "2.0.0");
    expect(s.shown()).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
    expect(s.calls).toHaveLength(1);
  });

  it("is rolled back when the engine's new start is on the version it ran", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.welcome("start-2", "1.0.0");
    expect(s.shown()).toEqual({ phase: "rolled-back", version: "1.0.0" });
  });

  it("asks again when the same start welcomes it, as after a drop that was not the restart", async () => {
    const s = stand();
    s.updates.update(false);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.welcome("start-1", "1.0.0");
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls.map((call) => call.payload)).toEqual([{}, {}]);
    s.calls[1]!.answer({ result: "current", current: "1.0.0" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "current", current: "1.0.0", asked: true });
  });

  it("sends a waiting update to the start that welcomed it last", async () => {
    const s = stand();
    s.tasks("running");
    s.updates.update(false);
    s.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting" },
    }));
    s.tasks("done");
    expect(s.calls).toEqual([]);
    // The update goes as the state says connected, and is sent to that start.
    s.welcome("start-2", "1.0.0");
    expect(s.calls).toHaveLength(1);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.welcome("start-2", "1.0.0");
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls).toHaveLength(2);
  });

  it("says the engine is not running when it does not come back", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(RESTART_WAIT_MS - 1);
    expect(s.shown()).toEqual({ phase: "restarting" });
    s.clock.advance(1);
    expect(s.shown()).toEqual({ phase: "failed", reason: "not-running", asked: true });
  });

  it("is refused at once while not connected, and forgets an update of an engine it left", async () => {
    const s = stand();
    s.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting" },
    }));
    s.updates.update(true);
    expect(s.shown()).toEqual({ phase: "failed", reason: "not-connected", asked: true });
    expect(s.calls).toEqual([]);

    const t = stand();
    t.updates.update(true);
    // Another engine: the state starts again, and the cut-off update goes with it.
    t.store.update((state) => ({ ...initialState, connection: state.connection }));
    t.calls[0]!.fail(new OutcomeUnknownError());
    await t.settle();
    expect(t.shown()).toBeUndefined();
  });
});

describe("through the session", () => {
  it("checks, then reads the restart's drop as restarting and the engine back on its version as rolled back", async () => {
    let restart = (): void => {};
    const first = await engine([], {
      update: async (args) => {
        if (args[0] === "--check") return '{"available":"2.0.0","current":"1.0.0"}';
        restart();
        return new Promise(() => {});
      },
    });
    const me = await peer(first.address);
    await connected(me.client);
    await me.apply({ type: "checkEngineUpdate" });
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "available" && state.engineUpdate,
      ),
    ).toEqual({
      phase: "available",
      current: "1.0.0",
      newest: "2.0.0",
    });
    let back: Promise<unknown> = Promise.resolve();
    restart = () => {
      back = first.close().then(() => engine([], { home: first.home, port: first.port }));
    };
    const version = me.client.state.connection.serverVersion;
    await me.apply({ type: "updateEngine" });
    await until(me.client, (state) => state.engineUpdate?.phase === "restarting");
    await back;
    me.clock.advance(RETRY_MAX_MS);
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "rolled-back" && state.engineUpdate,
      ),
    ).toEqual({
      phase: "rolled-back",
      version,
    });
    await me.apply({ type: "dismissEngineUpdate" });
    expect(me.client.state.engineUpdate).toBeUndefined();
  });

  it("joins the update still running after a drop that was not the restart", async () => {
    const answers: ((printed: string) => void)[] = [];
    const first = await engine([], {
      update: () => new Promise((resolve) => answers.push(resolve)),
    });
    const me = await peer(first.address);
    await connected(me.client);
    await me.apply({ type: "updateEngine", now: true });
    await expect.poll(() => answers.length).toBe(1);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.engineUpdate?.phase === "restarting");
    me.clock.advance(RETRY_MAX_MS);
    await until(me.client, (state) => state.engineUpdate?.phase === "updating");
    // A read sent after it is answered after the engine took the call: frames are taken in order.
    await me.client.read("checkins.list", {});
    answers[0]!('{"updated":false,"current":"1.0.0"}\n');
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "current" && state.engineUpdate,
      ),
    ).toEqual({
      phase: "current",
      current: "1.0.0",
      asked: true,
    });
    // One program, which the second call joined; both calls asked to update now.
    expect(answers).toHaveLength(1);
    const sent = me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === "engine.update");
    expect(sent.map((frame) => frame.payload)).toEqual([{ now: true }, { now: true }]);
  });
});
