// #1723: a steer sent into a working run, its pieces landing in every order a loaded machine could
// produce them, as OpenClaw 2026.10.6 sends them: the steer's `chat.send` answered with its own key
// (`{runId: <steer key>, status: "started"}`), one bare `chat final` under that key, the joined
// run's own events, and a history read while the run is in flight. Then the joined run ends on the
// gateway's word. Whatever the order, nothing is left in flight: no run under the steer's key
// outlives the run it joined.

import { describe, expect, it } from "vitest";
import { agentEvent, KEY, openTask } from "./client-harness.ts";
import { deferred, sleep, until } from "./fake-gateway.ts";
import {
  applyAgentEvent,
  applyChatEvent,
  dropSteerInFlightRuns,
  emptyActivity,
  isActive,
  newRun,
  RawTable,
  settleJoinedSteerRuns,
  type Run,
  type TaskActivity,
} from "../src/runs.ts";

type Piece = "answer" | "final" | "history" | "events";
const PIECES: Piece[] = ["answer", "final", "history", "events"];

function orders<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, at) =>
    orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
  );
}

/** History while `base` is in flight: the person's message, and each steer's row. */
const historyWhile = (steers: string[], runIdOnSteerRow: boolean) => ({
  messages: [
    { role: "user", content: "Start.", __openclaw: { id: "u0", idempotencyKey: "base:user" } },
    ...steers.map((steer, at) => ({
      role: "user",
      content: `Steer ${at}.`,
      __openclaw: {
        id: `u${at + 1}`,
        idempotencyKey: `${steer}:user`,
        ...(runIdOnSteerRow ? { runId: steer } : {}),
      },
    })),
  ],
  inFlightRun: { runId: "base", startedAt: 1_700_000_000_000 },
});

/** History once `base` has ended: its reply after the steers, nothing in flight. */
const historyAfter = (steers: string[], runIdOnSteerRow: boolean) => ({
  messages: [
    ...historyWhile(steers, runIdOnSteerRow).messages,
    {
      role: "assistant",
      content: [{ type: "text", text: "Done." }],
      stopReason: "stop",
      __openclaw: { id: "a1", runId: "base" },
    },
  ],
});

async function steered(order: Piece[], runIdOnSteerRow: boolean, steerCount = 1) {
  const opened = await openTask();
  const { client, gateway, transcript } = opened;
  const answers = new Map<string, ReturnType<typeof deferred<unknown>>>();
  gateway.handlers["chat.send"] = (params) => {
    const key = String((params as { idempotencyKey: string }).idempotencyKey);
    const answer = deferred<unknown>();
    answers.set(key, answer);
    // Several steers: each is answered as it comes, as the gateway did, one after the other.
    if (steerCount > 1) answer.resolve({ runId: key, status: "started" });
    return answer.promise;
  };
  gateway.emit("agent", agentEvent("base", 1, "lifecycle", { phase: "start" }));
  await until(() => transcript().runs[0]?.state === "running");
  const steers: string[] = [];
  for (let at = 0; at < steerCount; at += 1) {
    steers.push(client.sendMessage(KEY, `Steer ${at}.`));
    await until(() => answers.size === steers.length);
    if (steerCount > 1) await until(() => transcript().outbox.at(-1)?.status === "sent");
  }
  let seq = 2;
  for (const piece of order) {
    if (piece === "answer")
      for (const steer of steers) answers.get(steer)!.resolve({ runId: steer, status: "started" });
    if (piece === "final")
      for (const steer of steers)
        gateway.emit("chat", { runId: steer, sessionKey: KEY, seq: 1, state: "final" });
    if (piece === "events")
      gateway.emit(
        "agent",
        agentEvent("base", seq++, "assistant", { text: "Working", delta: "Working" }),
      );
    if (piece === "history") {
      const reads = gateway.calls("chat.history").length;
      gateway.handlers["chat.history"] = () => historyWhile(steers, runIdOnSteerRow);
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => gateway.calls("chat.history").length > reads);
    }
    await sleep(5);
  }
  // The joined run ends on the gateway's word, and history is read again.
  gateway.handlers["chat.history"] = () => historyAfter(steers, runIdOnSteerRow);
  gateway.emit("agent", agentEvent("base", seq, "lifecycle", { phase: "end" }));
  gateway.emit("chat", {
    runId: "base",
    sessionKey: KEY,
    seq: 9,
    state: "final",
    message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
  });
  const reads = gateway.calls("chat.history").length;
  gateway.emit("session.message", { sessionKey: KEY });
  await until(() => gateway.calls("chat.history").length > reads);
  await sleep(30);
  const left = transcript()
    .runs.filter((run) => isActive(run.state))
    .map((run) => run.id);
  client.stop();
  return left;
}

describe("#1723: no run under a steer's key outlives the run it joined", () => {
  for (const runIdOnSteerRow of [false, true]) {
    for (const order of orders(PIECES)) {
      it(`${order.join(" → ")}${runIdOnSteerRow ? ", the steer's row carrying its own run id" : ""}`, async () => {
        expect(await steered(order, runIdOnSteerRow)).toEqual([]);
      });
    }
  }
  it("three steers 90 ms apart, as in the failed run", async () => {
    expect(await steered(["final", "history", "events", "answer"], true, 3)).toEqual([]);
    expect(await steered(["history", "answer", "final", "events"], true, 3)).toEqual([]);
  });
});

describe("#1723: a steer whose answer is lost in a reconnect", () => {
  for (const finalBeforeDrop of [true, false]) {
    it(`no run is left in flight once the joined run ends${finalBeforeDrop ? " (its bare final came before the drop)" : ""}`, async () => {
      const { client, gateway, transcript } = await openTask();
      let sends = 0;
      gateway.handlers["chat.send"] = (params) => {
        sends += 1;
        const key = String((params as { idempotencyKey: string }).idempotencyKey);
        // The first answer is lost in the drop; the resend is answered as the same steer.
        return sends === 1 ? new Promise(() => {}) : { runId: key, status: "started" };
      };
      gateway.handlers["chat.history"] = () => historyWhile([], false);
      gateway.emit("agent", agentEvent("base", 1, "lifecycle", { phase: "start" }));
      await until(() => transcript().runs[0]?.state === "running");
      const steer = client.sendMessage(KEY, "Steer 0.");
      await until(() => sends === 1);
      if (finalBeforeDrop)
        gateway.emit("chat", { runId: steer, sessionKey: KEY, seq: 1, state: "final" });
      gateway.handlers["chat.history"] = () => historyWhile([steer], true);
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.connectedAt !== was,
      );
      await sleep(200);
      // Pressed again if it still says it wasn't sent.
      const message = transcript().outbox.find((each) => each.id === steer);
      if (message && (message.status === "failed" || message.status === "unconfirmed"))
        client.retryMessage(KEY, steer);
      await sleep(100);
      if (!finalBeforeDrop)
        gateway.emit("chat", { runId: steer, sessionKey: KEY, seq: 1, state: "final" });
      gateway.handlers["chat.history"] = () => historyAfter([steer], true);
      gateway.emit("agent", agentEvent("base", 3, "lifecycle", { phase: "end" }));
      gateway.emit("chat", {
        runId: "base",
        sessionKey: KEY,
        seq: 9,
        state: "final",
        message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await sleep(200);
      const left = transcript()
        .runs.filter((run) => isActive(run.state))
        .map((run) => [run.id, run.state, run.origin]);
      const status = transcript().outbox.find((each) => each.id === steer)?.status;
      client.stop();
      expect({ left, sends, status: status ?? null }).toMatchObject({ left: [] });
    });
  }
});

describe("#1723: history that names a steer's key as the run in flight", () => {
  for (const runIdOnSteerRow of [false, true]) {
    it(`a run built from it does not outlive the joined run${runIdOnSteerRow ? ", the steer's row carrying its run id" : ""}`, async () => {
      const { client, gateway, transcript } = await openTask();
      gateway.handlers["chat.send"] = (params) => ({
        runId: String((params as { idempotencyKey: string }).idempotencyKey),
        status: "started",
      });
      gateway.emit("agent", agentEvent("base", 1, "lifecycle", { phase: "start" }));
      await until(() => transcript().runs[0]?.state === "running");
      const steer = client.sendMessage(KEY, "Steer 0.");
      await until(() => transcript().outbox[0]?.status === "sent");
      gateway.emit("chat", { runId: steer, sessionKey: KEY, seq: 1, state: "final" });
      const reads = gateway.calls("chat.history").length;
      gateway.handlers["chat.history"] = () => ({
        ...historyWhile([steer], runIdOnSteerRow),
        inFlightRun: { runId: steer, startedAt: 1_700_000_000_000 },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => gateway.calls("chat.history").length > reads);
      await sleep(30);
      const during = transcript().runs.map((run) => [run.id, run.state]);
      gateway.handlers["chat.history"] = () => historyAfter([steer], runIdOnSteerRow);
      gateway.emit("agent", agentEvent("base", 3, "lifecycle", { phase: "end" }));
      gateway.emit("chat", {
        runId: "base",
        sessionKey: KEY,
        seq: 9,
        state: "final",
        message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
      });
      const atEnd = transcript()
        .runs.filter((run) => isActive(run.state))
        .map((run) => run.id);
      const again = gateway.calls("chat.history").length;
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => gateway.calls("chat.history").length > again);
      await sleep(30);
      const left = transcript()
        .runs.filter((run) => isActive(run.state))
        .map((run) => run.id);
      client.stop();
      expect({ during, atEnd, left }).toEqual({
        during: [["base", "running"]],
        atEnd: [],
        left: [],
      });
    });
  }

  it("three steers held during a slow tool: inFlightRun naming the newest steer, then hasActiveRun true right after the joined run ends, leaves nothing working", async () => {
    // Reproduces the exact OpenClaw 2026.10.6 sequence: chat.history returns the newest steer's
    // abort controller as inFlightRun (with startedAt, no events or text) while the tool runs,
    // bare chat finals arrive when the tool finishes, the joined run ends, and the next
    // chat.history still carries sessionInfo.hasActiveRun: true briefly.
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = (params) => ({
      runId: String((params as { idempotencyKey: string }).idempotencyKey),
      status: "started",
    });
    gateway.emit("agent", agentEvent("base", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs[0]?.state === "running");
    const steers = [
      client.sendMessage(KEY, "Only the photos set, please."),
      client.sendMessage(KEY, "Include the videos."),
      client.sendMessage(KEY, "Skip duplicates."),
    ];
    await until(() => transcript().outbox.filter((m) => m.status === "sent").length === 3);
    const newest = steers[2]!;
    const reads = gateway.calls("chat.history").length;
    gateway.handlers["chat.history"] = () => ({
      ...historyWhile(steers, false),
      inFlightRun: { runId: newest, startedAt: 1_700_000_003_500 },
      sessionInfo: { hasActiveRun: true, status: "running" },
      pendingInputs: {
        items: steers.map((id, i) => ({ id: `p${i}`, state: "queued", runId: id })),
      },
    });
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => gateway.calls("chat.history").length > reads);
    await sleep(30);
    // While the tool runs, only base is active: no phantom run under the newest steer's key.
    const during = transcript()
      .runs.filter((run) => isActive(run.state))
      .map((run) => run.id);
    // Tool finishes: bare chat finals arrive for each steer, then base ends.
    for (const steer of steers)
      gateway.emit("chat", { runId: steer, sessionKey: KEY, seq: 1, state: "final" });
    gateway.handlers["chat.history"] = () => ({
      ...historyAfter(steers, false),
      sessionInfo: { hasActiveRun: true, status: "running" },
    });
    gateway.emit("agent", agentEvent("base", 3, "lifecycle", { phase: "end" }));
    gateway.emit("chat", {
      runId: "base",
      sessionKey: KEY,
      seq: 9,
      state: "final",
      message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
    });
    const immediately = transcript()
      .runs.filter((run) => isActive(run.state))
      .map((run) => run.id);
    const afterEndReads = gateway.calls("chat.history").length;
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => gateway.calls("chat.history").length > afterEndReads);
    await sleep(30);
    const afterBusyRead = transcript()
      .runs.filter((run) => isActive(run.state))
      .map((run) => run.id);
    client.stop();
    expect({ during, immediately, afterBusyRead }).toEqual({
      during: ["base"],
      immediately: [],
      afterBusyRead: [],
    });
  });

  it("a late steer running as its own turn after the joined run ended (no bare final, missed lifecycle start) is kept", async () => {
    const { client, gateway, transcript } = await openTask();
    gateway.handlers["chat.send"] = (params) => ({
      runId: String((params as { idempotencyKey: string }).idempotencyKey),
      status: "started",
    });
    gateway.emit("agent", agentEvent("base", 1, "lifecycle", { phase: "start" }));
    await until(() => transcript().runs[0]?.state === "running");
    const steer = client.sendMessage(KEY, "Late steer.");
    await until(() => transcript().outbox[0]?.status === "sent");
    // No bare chat final for the steer: base finished in history and the gateway started the
    // steer as its own turn while live events were missed.
    const reads = gateway.calls("chat.history").length;
    gateway.handlers["chat.history"] = () => ({
      ...historyAfter([steer], false),
      inFlightRun: { runId: steer, startedAt: 1_700_000_005_000 },
    });
    gateway.emit("session.message", { sessionKey: KEY });
    await until(() => gateway.calls("chat.history").length > reads);
    await sleep(30);
    const active = transcript()
      .runs.filter((run) => isActive(run.state))
      .map((run) => run.id);
    client.stop();
    expect(active).toEqual([steer]);
  });
});

describe("#1723: the rule, on what the gateway sends (the stray state built by hand)", () => {
  // The stray run is built by hand: the rule is an invariant of what the gateway sends for a joined
  // steer (one bare final under its id, nothing else), whatever path left the run in flight.
  const ctx = { sessionKey: KEY, now: 5_000, raw: new RawTable() };
  const joined = (over: Partial<Run> = {}) =>
    newRun("base", { state: "running", origin: "gateway", steers: ["steer-1"], ...over }, 1_000);
  const stray = (over: Partial<Run> = {}) =>
    newRun("steer-1", { state: "running", origin: "local", ...over }, 2_000);
  const ends = (activity: TaskActivity) =>
    applyAgentEvent(activity, agentEvent("base", 9, "lifecycle", { phase: "end" }), ctx).activity;
  const activity = (runs: Run[]): TaskActivity => ({ ...emptyActivity, runs });

  it("when the joined run ends on the gateway's word, the steer's empty run goes", () => {
    const after = ends(activity([joined(), stray()]));
    expect(after.runs.map((run) => [run.id, run.state])).toEqual([["base", "completed"]]);
  });

  it("and when it ends on its chat final", () => {
    const after = applyChatEvent(
      activity([joined(), stray()]),
      {
        runId: "base",
        sessionKey: KEY,
        seq: 9,
        state: "final",
        message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
      },
      "Done.",
      ctx,
    );
    expect(after.runs.map((run) => [run.id, run.state])).toEqual([["base", "completed"]]);
  });

  it("not while the joined run goes on", () => {
    const after = applyAgentEvent(
      activity([joined(), stray()]),
      agentEvent("base", 9, "assistant", { text: "x", delta: "x" }),
      ctx,
    ).activity;
    expect(after.runs.map((run) => run.id)).toEqual(["base", "steer-1"]);
  });

  it("not for a steer the joined run never recorded (no bare final seen)", () => {
    const after = ends(activity([joined({ steers: [] }), stray()]));
    expect(after.runs.find((run) => run.id === "steer-1")?.state).toBe("running");
  });

  it("not for a steer the gateway runs as a turn of its own (its own start, a step or text)", () => {
    for (const own of [{ reportedStartAt: 2_100 }, { text: "On it." }]) {
      const after = ends(activity([joined(), stray(own)]));
      expect(after.runs.find((run) => run.id === "steer-1")?.state).toBe("running");
    }
  });

  it("not when the joined run's end was only inferred here", () => {
    const runs = settleJoinedSteerRuns([
      { ...joined(), state: "completed", outcomeKnown: false },
      stray(),
    ]);
    expect(runs.map((run) => run.id)).toEqual(["base", "steer-1"]);
  });

  it("a history read cannot bring it back past the joined run, even with inFlightRun.startedAt in reportedStartAt", () => {
    const runs = settleJoinedSteerRuns([
      { ...joined(), state: "completed", outcomeKnown: true },
      stray({ origin: "history", reportedStartAt: 2_100 }),
    ]);
    expect(runs.map((run) => run.id)).toEqual(["base"]);
  });

  it("a history-built steer run that later got its own live lifecycle start is never dropped", () => {
    const started = applyAgentEvent(
      activity([joined(), stray({ origin: "history", reportedStartAt: 2_100 })]),
      agentEvent("steer-1", 1, "lifecycle", { phase: "start", startedAt: 2_200 }),
      ctx,
    ).activity;
    const after = ends(started);
    expect(after.runs.find((run) => run.id === "steer-1")?.state).toBe("running");
  });

  it("a bare chat final drops an empty history-built steer run immediately", () => {
    const before: TaskActivity = {
      ...emptyActivity,
      runs: [joined({ steers: [] }), stray({ origin: "history", reportedStartAt: 2_100 })],
      steerAliases: { "steer-1": "base" },
    };
    const after = applyChatEvent(
      before,
      { runId: "steer-1", sessionKey: KEY, seq: 1, state: "final" },
      null,
      ctx,
    );
    expect(after.runs.map((run) => run.id)).toEqual(["base"]);
    expect(after.runs[0]!.steers).toEqual(["steer-1"]);
  });

  it("dropSteerInFlightRuns drops an empty steer inFlightRun while the target is active, and keeps one with its own text", () => {
    const target = joined({ steers: [] });
    const empty = stray({ origin: "history", reportedStartAt: 2_100 });
    const withText = stray({ origin: "history", reportedStartAt: 2_100, text: "On it." });
    const state: TaskActivity = {
      ...emptyActivity,
      runs: [target],
      steerAliases: { "steer-1": "base" },
    };
    expect(dropSteerInFlightRuns([empty], state, "steer-1")).toEqual([]);
    expect(dropSteerInFlightRuns([withText], state, "steer-1")).toEqual([withText]);
  });
});
