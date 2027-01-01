// The engine's own update as the client follows it in `engineUpdate`: each step with a stand-in for
// the engine's answers; the client's waits to reconnect while the engine restarts, on sockets made
// here; then through the session against an engine whose update program is a stand-in, its restart
// a close and a start on the same home.
import {
  botMainConversation,
  createStore,
  initialState,
  LONG_RESTART_MS,
  RESTART_WAIT_MS,
  type ClawtrateState,
  type EngineUpdateState,
  type Task,
} from "@clawtrate/core";
import type { Payload } from "@clawtrate/engine/wire";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askControl } from "../../engine/src/control.ts";
import { UPDATE_WAITS } from "../../engine/src/update.ts";
import { RESTART_RETRY_MS, RETRY_FIRST_MS, RETRY_MAX_MS, retryWait } from "../src/clock.ts";
import { createEngineUpdates, TURNS_WAIT_MS, WAIT_AGAIN_MS } from "../src/engine-update.ts";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";
import { createEngineClient, type EngineSocket } from "../src/index.ts";
import { EngineRefusal, NOT_CONNECTED } from "../src/requests.ts";
import { OPEN } from "../src/socket.ts";
import { bot, connected, engine, manualClock, peer, until, type Peer } from "./engine.ts";
import type * as UpdateCalls from "../../engine/src/update-calls.ts";

// The engine's calls as they are with its switch on; `engine-update-off.test.ts` has it off.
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
    const unexpected = { reason: "failed", detail: "unexpected" };
    const cases: [
      (call: ReturnType<typeof stand>["calls"][number]) => void,
      string | typeof unexpected,
    ][] = [
      [(call) => call.answer({ result: "failed", reason: "no-feed" }), "no-feed"],
      [(call) => call.answer({ result: "failed", reason: "something-new" }), unexpected],
      [(call) => call.answer(null), unexpected],
      [(call) => call.fail(new NotAvailable()), "not-available"],
      [(call) => call.fail(new EngineRefusal("not allowed")), "not-allowed"],
      [(call) => call.fail(new EngineRefusal("The engine is closing.")), unexpected],
      [(call) => call.fail(new Error(NOT_CONNECTED)), "not-connected"],
    ];
    for (const [end, says] of cases) {
      const s = stand();
      s.updates.check();
      end(s.calls[0]!);
      await s.settle();
      const why = typeof says === "string" ? { reason: says } : says;
      expect(s.shown(), why.reason).toEqual({ phase: "failed", ...why });
    }
  });

  it("#5164: keeps what was the matter beside the reason an app without its words says", async () => {
    for (const [answer, kept] of [
      [
        { reason: "no-room", missing: 1_600_000_000 },
        { reason: "failed", detail: "no-room", missing: 1_600_000_000 },
      ],
      // #8386: one that says what is needed and what is free, and one that says no such pair.
      [
        { reason: "no-room", missing: 1, room: { needed: 3, free: 2 } },
        { reason: "failed", detail: "no-room", missing: 1, room: { needed: 3, free: 2 } },
      ],
      [
        { reason: "no-room", missing: 1, room: { needed: 2, free: 3 } },
        { reason: "failed", detail: "no-room", missing: 1 },
      ],
      // An engine from before the number, and one that says no number.
      [{ reason: "no-room" }, { reason: "failed", detail: "no-room" }],
      [
        { reason: "no-room", missing: "2 GB" },
        { reason: "failed", detail: "no-room" },
      ],
      [{ reason: "disk-full" }, { reason: "failed", detail: "disk-full" }],
      [{ reason: "not-running" }, { reason: "not-running", detail: "unfinished" }],
      [{ reason: "unexpected" }, { reason: "failed", detail: "unexpected" }],
      // A file that couldn't be changed, or an engine from before the words.
      [{ reason: "failed" }, { reason: "failed" }],
    ] as const) {
      const s = stand();
      s.updates.update(false);
      s.calls[0]!.answer({ result: "failed", ...answer });
      await s.settle();
      expect(s.shown()).toEqual({ phase: "failed", asked: true, ...kept });
    }
  });

  it("#8715: keeps that the Clawtrate app there updates it, only where the engine says so", async () => {
    for (const [answer, kept] of [
      [{ inApp: true }, { detail: "in-app" }],
      [{}, {}],
      [{ inApp: "yes" }, {}],
    ] as const) {
      const s = stand();
      s.updates.check();
      s.calls[0]!.answer({ result: "failed", reason: "not-packaged", ...answer });
      await s.settle();
      expect(s.shown()).toEqual({ phase: "failed", reason: "not-packaged", ...kept });
    }
  });

  it("#5144: an update that was cut off is kept as that, and Try again sends it again", async () => {
    const s = stand();
    s.updates.update(false);
    s.calls[0]!.answer({ result: "failed", reason: "cut-off" });
    await s.settle();
    expect(s.shown()).toEqual({ phase: "failed", reason: "failed", cutOff: true, asked: true });
    s.updates.update(false);
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls.map(({ kind }) => kind)).toEqual(["engine.update", "engine.update"]);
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

  it("#5907: waits for the engine past the longest its update waits for a start", () => {
    expect(RESTART_WAIT_MS).toBeGreaterThan(UPDATE_WAITS.start + UPDATE_WAITS.up);
    expect(TURNS_WAIT_MS).toBe(UPDATE_WAITS.turns);
  });

  it("says the engine is not running when it does not come back", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(RESTART_WAIT_MS - 1);
    expect(s.shown()).toEqual({ phase: "restarting", long: true });
    s.clock.advance(1);
    expect(s.shown()).toEqual({ phase: "failed", reason: "not-running", asked: true });
  });

  it("#5984: a restart that has gone on for five minutes is a long one, until the engine is back", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(LONG_RESTART_MS - 1);
    expect(s.shown()).toEqual({ phase: "restarting" });
    s.clock.advance(1);
    expect(s.shown()).toEqual({ phase: "restarting", long: true });
    s.welcome("start-2", "2.0.0");
    expect(s.shown()).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
    // One that is back sooner is never called long.
    const quick = stand();
    quick.updates.update(true);
    quick.calls[0]!.fail(new OutcomeUnknownError());
    await quick.settle();
    quick.clock.advance(LONG_RESTART_MS - 1);
    quick.welcome("start-2", "2.0.0");
    quick.clock.advance(LONG_RESTART_MS);
    expect(quick.shown()).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
  });

  it("#5984: the five minutes count from when the restart began, not from the drop of the connection", async () => {
    const s = stand();
    s.updates.update(false);
    s.updates.waits(true);
    s.clock.advance(LONG_RESTART_MS);
    expect(s.shown()).toEqual({ phase: "updating", waitsForBots: true });
    // Its wait for the bots ended: the restart is next, and the connection goes a minute later.
    s.updates.waits(false);
    s.clock.advance(60_000);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(LONG_RESTART_MS - 60_001);
    expect(s.shown()).toEqual({ phase: "restarting" });
    s.clock.advance(1);
    expect(s.shown()).toEqual({ phase: "restarting", long: true });
    // Asked for now while it waited, the same.
    const now = stand();
    now.updates.update(false);
    now.updates.waits(true);
    now.updates.update(true);
    now.clock.advance(LONG_RESTART_MS - 1);
    expect(now.shown()).toEqual({ phase: "restarting" });
    now.clock.advance(1);
    expect(now.shown()).toEqual({ phase: "restarting", long: true });
  });

  it("#8340: a later version replaces an unseen update result on another computer", async () => {
    const s = stand();
    s.updates.update(false);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.welcome("start-2", "2.0.0");
    s.welcome("start-3", "2.0.0");
    expect(s.shown()).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
    s.welcome("start-4", "1.0.0");
    expect(s.shown()).toBeUndefined();
    expect(s.calls).toHaveLength(1);
  });

  it("#5465: puts away how an update ended once the engine is on another version, updated another way", async () => {
    const ends: [unknown, EngineUpdateState][] = [
      [
        { result: "failed", reason: "no-feed" },
        { phase: "failed", reason: "no-feed", asked: true },
      ],
      // No answer: its restart cut it off, and it came back on its version.
      [null, { phase: "rolled-back", version: "1.0.0" }],
      [
        { result: "current", current: "1.0.0" },
        { phase: "current", current: "1.0.0", asked: true },
      ],
      [
        { result: "updated", from: "1.0.0", to: "2.0.0" },
        { phase: "updated", from: "1.0.0", to: "2.0.0", atNextStart: true },
      ],
    ];
    for (const [answer, state] of ends) {
      const s = stand();
      s.updates.update(true);
      if (answer === null) {
        s.calls[0]!.fail(new OutcomeUnknownError());
        await s.settle();
        s.welcome("start-2", "1.0.0");
      } else {
        s.calls[0]!.answer(answer);
        await s.settle();
      }
      expect(s.shown()).toEqual(state);
      // The same version again, as after a dropped connection, changes nothing about it.
      s.welcome("start-3", "1.0.0");
      expect(s.shown()).toEqual(state);
      s.welcome("start-4", "2.0.0");
      expect(s.shown(), JSON.stringify(state)).toBeUndefined();
    }
  });

  it("#5465: an engine that is back after its restart's wait says how its update went, as one back in time does", async () => {
    const cases: [string, string, EngineUpdateState | undefined][] = [
      ["start-2", "2.0.0", { phase: "updated", from: "1.0.0", to: "2.0.0" }],
      ["start-2", "1.0.0", { phase: "rolled-back", version: "1.0.0" }],
      // Only the connection was away: it never restarted, and nothing is sent again by itself.
      ["start-1", "1.0.0", undefined],
    ];
    for (const waited of [false, true])
      for (const [startId, version, state] of cases) {
        const s = stand();
        s.updates.update(true);
        s.updates.waits(waited);
        s.calls[0]!.fail(new OutcomeUnknownError());
        await s.settle();
        s.clock.advance(waited ? TURNS_WAIT_MS + RESTART_WAIT_MS : RESTART_WAIT_MS);
        const reason = waited ? "not-connected" : "not-running";
        expect(s.shown()).toEqual({ phase: "failed", reason, asked: true });
        s.welcome(startId, version);
        expect(s.shown(), `${startId} ${version}`).toEqual(state);
        expect(s.calls).toHaveLength(1);
        // Said until it is put away, the same version again changes nothing.
        s.welcome("start-9", version);
        expect(s.shown()).toEqual(state);
      }
  });

  it("#5465: a newer version a check found is put away once the engine is on another version", async () => {
    const s = stand();
    s.updates.check();
    s.calls[0]!.answer({ result: "available", current: "1.0.0", newest: "2.0.0" });
    await s.settle();
    s.welcome("start-2", "1.0.0");
    expect(s.shown()?.phase).toBe("available");
    s.welcome("start-3", "2.0.0");
    expect(s.shown()).toBeUndefined();
  });

  it("#5465: Try again pressed while the engine is still away changes nothing about how its update went", async () => {
    const cases: [string, string, EngineUpdateState | undefined][] = [
      ["start-2", "2.0.0", { phase: "updated", from: "1.0.0", to: "2.0.0" }],
      ["start-2", "1.0.0", { phase: "rolled-back", version: "1.0.0" }],
      ["start-1", "1.0.0", undefined],
    ];
    for (const [startId, version, state] of cases) {
      const s = stand();
      s.updates.update(true);
      s.calls[0]!.fail(new OutcomeUnknownError());
      await s.settle();
      s.clock.advance(RESTART_WAIT_MS);
      s.store.update((now) => ({
        ...now,
        connection: { ...now.connection, status: "connecting" },
      }));
      // Twice, as someone would.
      for (const asked of [true, false]) {
        s.updates.update(asked);
        expect(s.shown()).toEqual({ phase: "failed", reason: "not-connected", asked: true });
      }
      s.welcome(startId, version);
      expect(s.shown(), `${startId} ${version}`).toEqual(state);
      expect(s.calls).toHaveLength(1);
    }
  });

  it("#5465: a failure put away while the engine was away says nothing as it comes back", async () => {
    const s = stand();
    s.updates.update(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(RESTART_WAIT_MS);
    s.updates.dismiss();
    s.welcome("start-2", "1.0.0");
    expect(s.shown()).toBeUndefined();
  });

  it("#4704: says the engine waits for its bots, then is restarting once that wait ends", async () => {
    const s = stand();
    s.updates.update(false);
    s.updates.waits(false);
    expect(s.shown()).toEqual({ phase: "updating" });
    s.updates.waits(true);
    expect(s.shown()).toEqual({ phase: "updating", waitsForBots: true });
    // Neither a check, a dismiss nor an update that waits reaches it.
    s.updates.check();
    s.updates.dismiss();
    s.updates.update(false);
    expect(s.shown()).toEqual({ phase: "updating", waitsForBots: true });
    expect(s.calls).toHaveLength(1);
    s.updates.waits(false);
    expect(s.shown()).toEqual({ phase: "restarting" });
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.welcome("start-2", "2.0.0");
    expect(s.shown()).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
  });

  it("#4704: ends the engine's wait for its bots with Update now, and is restarting", async () => {
    const s = stand();
    s.updates.update(false);
    s.updates.waits(true);
    s.updates.update(true);
    expect(s.shown()).toEqual({ phase: "restarting" });
    expect(s.calls.map((call) => call.payload)).toEqual([{}, { now: true }]);
    s.calls[1]!.fail(new OutcomeUnknownError());
    await s.settle();
    s.clock.advance(RESTART_WAIT_MS);
    expect(s.shown()).toEqual({ phase: "failed", reason: "not-running", asked: true });
  });

  it("#4704: does not take a drop while the engine waits for its bots for its restart", async () => {
    const s = stand();
    s.updates.update(false);
    s.updates.waits(true);
    s.calls[0]!.fail(new OutcomeUnknownError());
    await s.settle();
    expect(s.shown()).toEqual({ phase: "updating", waitsForBots: true });
    // Update now can't reach an engine this client lost.
    s.updates.update(true);
    s.clock.advance(RESTART_WAIT_MS);
    expect(s.shown()).toEqual({ phase: "updating", waitsForBots: true });
    expect(s.calls).toHaveLength(1);
    // The same start: it still waits, and the update still running is joined.
    s.welcome("start-1", "1.0.0");
    expect(s.shown()).toEqual({ phase: "updating" });
    expect(s.calls.map((call) => call.payload)).toEqual([{}, {}]);

    const t = stand();
    t.updates.update(false);
    t.updates.waits(true);
    t.calls[0]!.fail(new OutcomeUnknownError());
    await t.settle();
    t.clock.advance(TURNS_WAIT_MS + RESTART_WAIT_MS - 1);
    expect(t.shown()).toEqual({ phase: "updating", waitsForBots: true });
    t.clock.advance(1);
    expect(t.shown()).toEqual({ phase: "failed", reason: "not-connected", asked: true });
    // A welcome after it starts nothing.
    t.welcome("start-1", "1.0.0");
    expect(t.calls).toHaveLength(1);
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

/**
 * A client on sockets made here and on a clock the test moves, connected to an engine on `1.0.0`
 * whose start is `start-1`. The test welcomes the latest dial, or ends it as a dial to an engine
 * that is down ends.
 */
async function dialled() {
  const clock = manualClock();
  const sockets: { onopen(): void; onmessage(event: { data: string }): void; onclose(): void }[] =
    [];
  const client = createEngineClient({
    credential: "example",
    clock,
    open() {
      const socket = { readyState: OPEN, send() {}, close() {} };
      sockets.push(socket as unknown as (typeof sockets)[number]);
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  /** The latest dial is let in by the engine's start `startId`, on `version`. */
  const welcome = (startId = "start-1", version = "1.0.0") => {
    const socket = sockets.at(-1)!;
    socket.onopen();
    socket.onmessage({
      data: JSON.stringify({
        t: "welcome",
        engineId: "engine-1",
        startId,
        version,
        protocol: 1,
        scopes: ["owner", "operate", "manage"],
      }),
    });
  };
  /** The latest socket ends: the engine went, or was not there to answer the dial. */
  const end = () => sockets.at(-1)!.onclose();
  /** How long until the client dials again. */
  const wait = () => client.state.connection.retryAt! - clock.now();
  /** Moves the clock to that dial. */
  const dial = () => {
    const dials = sockets.length;
    clock.advance(wait());
    expect(sockets).toHaveLength(dials + 1);
  };
  /** The update sent, and the restart's drop that cuts its answer off, read as such. */
  const restart = async () => {
    client.engineUpdate.update(true);
    end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.state.engineUpdate).toEqual({ phase: "restarting" });
  };
  await client.connect({ url: "ws://engine.invalid/ws" });
  welcome();
  return { client, clock, welcome, end, wait, dial, restart };
}

describe("reconnecting while the engine restarts on its update", () => {
  it("tries again every second, longer than the usual waits' cap, and is in at the dial after the engine is back", async () => {
    const c = await dialled();
    const from = c.clock.now();
    await c.restart();
    // The drop comes before the client knows it is the restart: the first try waits as ever.
    expect(c.wait()).toBe(RETRY_FIRST_MS);
    c.dial();
    const waits: number[] = [];
    while (c.clock.now() - from < 2 * RETRY_MAX_MS) {
      c.end();
      waits.push(c.wait());
      c.dial();
    }
    expect(new Set(waits)).toEqual(new Set([RESTART_RETRY_MS]));
    // The engine is back on its new version: this dial is let in, with nothing pressed.
    c.welcome("start-2", "2.0.0");
    expect(c.client.state.connection.status).toBe("connected");
    expect(c.client.state.engineUpdate).toEqual({ phase: "updated", from: "1.0.0", to: "2.0.0" });
    // A drop after that is an ordinary one again.
    c.end();
    expect(c.wait()).toBe(RETRY_FIRST_MS);
  });

  it("keeps the usual waits on an ordinary drop, with no update under way", async () => {
    const c = await dialled();
    c.end();
    const waits: number[] = [];
    for (let tries = 0; tries < 8; tries += 1) {
      waits.push(c.wait());
      c.dial();
      c.end();
    }
    expect(waits).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(retryWait));
    expect(waits.at(-1)).toBe(RETRY_MAX_MS);
    expect(c.client.state.engineUpdate).toBeUndefined();
  });

  it("goes back to the usual waits once the restart's wait ends, starting afresh: the tries made in it don't count", async () => {
    const c = await dialled();
    const from = c.clock.now();
    await c.restart();
    c.dial();
    while (c.client.state.engineUpdate?.phase === "restarting") {
      c.end();
      expect(c.wait()).toBe(RESTART_RETRY_MS);
      c.dial();
    }
    expect(c.clock.now() - from).toBeGreaterThanOrEqual(RESTART_WAIT_MS);
    expect(c.clock.now() - from).toBeLessThan(RESTART_WAIT_MS + RESTART_RETRY_MS);
    expect(c.client.state.engineUpdate).toEqual({
      phase: "failed",
      reason: "not-running",
      asked: true,
    });
    c.end();
    expect(c.wait()).toBe(RETRY_FIRST_MS);
    c.dial();
    c.end();
    expect(c.wait()).toBe(retryWait(1));
  });
});

const said = (me: Peer, key: string) =>
  me.client.state.transcripts[key]?.items.map((item) => [item.role, item.blocks[0]]);

describe("through the session", () => {
  it("is back by itself a second after an engine that stayed away past the usual waits' cap, with the chat, the bots and the open task current", async () => {
    let restart = (): void => {};
    const first = await engine([], {
      update: async () => {
        restart();
        return new Promise(() => {});
      },
    });
    const me = await peer(first.address);
    const ada = await bot(me);
    const chat = botMainConversation(ada, me.client.state.tasksByBot[ada] ?? []).key;
    await me.apply({ type: "openSession", key: chat });
    const { key: task } = await me.apply({ type: "newTask", botId: ada, label: "Seed order" });
    await me.apply({ type: "openSession", key: task });
    let closed: Promise<void> = Promise.resolve();
    restart = () => {
      closed = first.close();
    };
    await me.apply({ type: "updateEngine", now: true });
    await until(me.client, (state) => state.engineUpdate?.phase === "restarting");
    await closed;

    // Away longer than the usual waits' cap: each try fails, a second after the one before.
    const wait = () => me.client.state.connection.retryAt! - me.clock.now();
    const from = me.clock.now();
    const waits: number[] = [];
    while (me.clock.now() - from < RETRY_MAX_MS + 10_000) {
      const before = me.client.state.connection.retryAt;
      me.clock.advance(wait());
      await until(
        me.client,
        (state) =>
          state.connection.status === "reconnecting" &&
          state.connection.retryAt !== null &&
          state.connection.retryAt !== before,
      );
      waits.push(wait());
    }
    expect(new Set(waits)).toEqual(new Set([RESTART_RETRY_MS]));

    // Back, and another app changes the bots, the chat and the task before this one is in.
    const restarted = await engine([[{ type: "say", pieces: ["Back."] }]], { home: first.home });
    me.routeTo(restarted);
    const other = await peer(restarted.address);
    await bot(other, "Grace", "Keeps the seed list.");
    for (const key of [chat, task]) {
      await other.apply({ type: "openSession", key });
      await other.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
      await until(other.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    }

    // In at the next try, within a second, with nothing pressed, and caught up.
    expect(wait()).toBeLessThanOrEqual(RESTART_RETRY_MS);
    me.clock.advance(wait());
    await connected(me.client);
    await until(
      me.client,
      (state) =>
        state.discovery.status === "ready" &&
        [chat, task].every(
          (key) =>
            state.transcripts[key]?.behind === undefined &&
            state.transcripts[key]?.runs[0]?.state === "completed",
        ),
    );
    expect(me.client.state.bots.map(({ name }) => name).sort()).toEqual(["Ada", "Grace"]);
    expect(me.sockets.at(-1)!.requested).toBe(first.address);
    expect(said(me, chat)).toEqual(said(other, chat));
    expect(said(me, task)).toEqual(said(other, task));
    expect(said(me, task)).toHaveLength(2);
    expect(me.client.state.engineUpdate?.phase).toBe("rolled-back");
  });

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
    let back = Promise.resolve();
    restart = () => {
      back = first.close().then(async () => {
        me.routeTo(await engine([], { home: first.home }));
      });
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
    expect(me.sockets.at(-1)!.requested).toBe(first.address);
    await me.apply({ type: "dismissEngineUpdate" });
    expect(me.client.state.engineUpdate).toBeUndefined();
  });

  it("#4704: says the engine waits for a bot's turn, then is restarting once another device asks for now", async () => {
    const answers: ((printed: string) => void)[] = [];
    // The control socket's path has to be short: macOS's own temporary folder is long.
    const parent = process.platform === "darwin" && tmpdir().length > 20 ? "/tmp" : undefined;
    const home = join(tempDir("update-", parent), "home");
    // The bot's turn runs until the engine stops.
    const forever = { sleep: () => new Promise<void>(() => {}) };
    const first = await engine([[{ type: "pause", ms: 1 }]], {
      agent: { clock: forever },
      home,
      control: { platform: process.platform },
      update: () => new Promise((resolve) => answers.push(resolve)),
    });
    const me = await peer(first.address);
    const ada = await bot(me);
    const chat = botMainConversation(ada, me.client.state.tasksByBot[ada] ?? []).key;
    await me.apply({ type: "updateEngine" });
    await expect.poll(() => answers.length).toBe(1);
    // A turn starts during the download, and the program, done with it, waits for the turn.
    await me.apply({ type: "openSession", key: chat });
    await me.apply({ type: "sendMessage", key: chat, text: "Hi", mode: "auto", attachmentIds: [] });
    const asked = () => askControl(home, { request: "status", waiting: true }, process.platform);
    await expect.poll(async () => (await asked()).turnsRunning).toBe(true);
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "updating" && state.engineUpdate,
      ),
    ).toEqual({ phase: "updating", waitsForBots: true });
    // Another device, which did not start the update, says the restart is next once it asks for now.
    const other = await peer(first.address);
    await until(other.client, (state) => state.bots.length > 0);
    await other.apply({ type: "updateEngine", now: true });
    expect(other.client.state.engineUpdate).toEqual({ phase: "restarting" });
    await until(me.client, (state) => state.engineUpdate?.phase === "restarting");
    expect(await asked()).toMatchObject({ ok: true, turnsRunning: false });
    answers[0]!('{"refused":"no-feed"}\n');
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "failed" && state.engineUpdate,
      ),
    ).toEqual({ phase: "failed", reason: "no-feed", asked: true });
    expect(answers).toHaveLength(1);
  });

  it("#6560: asked twice before the engine answers, an update leaves the bot at work and is made once, after it", async () => {
    const programs: ((printed: string) => void)[] = [];
    const work = Promise.withResolvers<void>();
    const { address } = await engine(
      [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Sorted."] },
        ],
      ],
      {
        agent: { clock: { sleep: () => work.promise } },
        update: () => new Promise((resolve) => programs.push(resolve)),
      },
    );
    const other = await peer(address);
    const ada = await bot(other);
    const chat = botMainConversation(ada, other.client.state.tasksByBot[ada] ?? []).key;
    await other.apply({ type: "openSession", key: chat });
    const me = await peer(address);
    await until(me.client, (state) => state.bots.length > 0);
    const asked = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "engine.update")
        .map((frame) => frame.payload);
    const run = () => other.client.state.transcripts[chat]?.runs[0]?.state;

    // Nothing the engine says reaches this app: neither that Ada works, nor its answer.
    me.hold.when = () => true;
    await other.apply({
      ...{ type: "sendMessage", key: chat, text: "Sort the seeds" },
      ...{ mode: "auto", attachmentIds: [] },
    });
    await until(other.client, () => run() === "running");
    await Promise.all([me.apply({ type: "updateEngine" }), me.apply({ type: "updateEngine" })]);
    await expect
      .poll(() => JSON.stringify(me.hold.frames.map(({ frame }) => frame)))
      .toContain("turns-running");
    expect(asked()).toEqual([{}]);

    // Its answer arrives: one update waits, and a press sent before the wait showed adds none.
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    await until(me.client, (state) => state.engineUpdate?.phase === "waiting");
    await until(me.client, (state) => state.tasksByBot[ada]?.some((t) => t.status === "running"));
    await me.apply({ type: "updateEngine" });
    expect(me.client.state.engineUpdate).toEqual({ phase: "waiting" });
    expect(asked()).toEqual([{}]);
    expect(programs).toEqual([]);
    expect(run()).toBe("running");

    // Ada finishes, and the update is made: once, whatever is pressed while it runs.
    work.resolve();
    await expect.poll(() => programs.length).toBe(1);
    expect(run()).toBe("completed");
    await Promise.all([me.apply({ type: "updateEngine" }), me.apply({ type: "updateEngine" })]);
    programs[0]!('{"updated":true,"from":"1.0.0","to":"2.0.0"}\n');
    await until(me.client, (state) => state.engineUpdate?.phase === "updated");
    expect(asked()).toEqual([{}, {}]);
    expect(programs).toHaveLength(1);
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

it("#8111: an update waiting on a helper goes ahead as soon as the team holds its task", () => {
  const s = stand();
  s.tasks("queued");
  s.updates.update(false);
  expect(s.calls).toEqual([]);
  s.store.update((state) => ({
    ...state,
    tasksByBot: {
      ada: state.tasksByBot.ada!.map((task) => ({ ...task, teamHeld: true as const })),
    },
  }));
  expect(s.calls.map((call) => call.kind)).toEqual(["engine.update"]);
});

it("#8164: a released app can still check and start an update against a newer engine", async () => {
  const s = stand();
  s.welcome("new-start", "0.2.258");
  s.updates.check();
  s.calls[0]!.answer({ result: "available", current: "0.2.258", newest: "0.2.259" });
  await s.settle();
  expect(s.shown()).toMatchObject({ phase: "available", newest: "0.2.259" });
  s.updates.update(false);
  expect(s.calls.map(({ kind, payload }) => [kind, payload])).toEqual([
    ["engine.update.check", {}],
    ["engine.update", {}],
  ]);
  s.calls[1]!.answer({ result: "updated", from: "0.2.258", to: "0.2.259" });
  await s.settle();
  expect(s.shown()).toMatchObject({ phase: "updated", atNextStart: true });
});
