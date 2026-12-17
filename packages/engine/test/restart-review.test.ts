// What a restart did to a turn it found at work, kept on the turn (`Turn.recovery`): whether it
// went again and its agent took it, which limit kept it back, work whose outcome is unknown with
// the last action it started, and a question that stays open. From the record's own state alone,
// on the turn's row, so it outlives pruning; a person's Stop and an archived task's turn are
// ordinary stops.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { EVENT_RETENTION_MS, type EngineRecord } from "../src/index.ts";
import { MAX_RECOVERIES, RECOVERY_WINDOW_MS } from "../src/turns/recovery.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import type { Payload } from "../src/types.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

const T0 = 1_000_000;
const MINUTE = 60_000;

let ids = 0;
/** The runner's commands, as it commits them. */
const commit = (record: EngineRecord, kind: string, payload: Payload, at: number) =>
  record.commit({ id: `${REPORT_ID_PREFIX}t-${++ids}`, kind, payload, at });

/** A task with one message whose turn began on `on`, at `T0`. */
function begun(on: Payload = { subscriptionId: "codex", model: "m1", folder: "f1" }) {
  const path = recordPath();
  const record = testRecord(path);
  const taskId = taskIdOf(createTask(record, "create-1", T0 - 2));
  sendMessage(record, taskId, "send-1", T0 - 1);
  const turnId = record.snapshot(taskId).turns[0]!.id;
  commit(record, "turn.begin", { turnId, ...on }, T0);
  return { record, path, taskId, turnId };
}

const turnOf = (record: EngineRecord, taskId: string) => record.snapshot(taskId).turns[0]!;
const recover = (record: EngineRecord, at: number) => commit(record, "turns.recover", {}, at);

describe("a turn whose input never went, that a limit kept from going again", () => {
  it("names every setting that moved, in order: its model, account and folder", () => {
    const { record, taskId, turnId } = begun();
    recover(record, T0 + MINUTE);
    commit(
      record,
      "turn.resume",
      { turnId, subscriptionId: "codex", model: "m2", folder: "f2" },
      T0 + MINUTE,
    );
    expect(turnOf(record, taskId)).toMatchObject({
      status: "stopped",
      failureKind: "engine-restarted",
      recovery: { generation: 2, outcome: "not-resumed", reasons: ["model", "folder"] },
    });
  });

  it("names its account for another subscription", () => {
    const { record, taskId, turnId } = begun();
    recover(record, T0 + MINUTE);
    commit(
      record,
      "turn.resume",
      { turnId, subscriptionId: "other", model: "m1", folder: "f1" },
      T0 + MINUTE,
    );
    expect(turnOf(record, taskId).recovery).toMatchObject({ reasons: ["account"] });
  });

  it("names its time limit when it passed while the engine was off", () => {
    const { record, taskId } = begun();
    recover(record, T0 + 51 * MINUTE);
    expect(turnOf(record, taskId)).toMatchObject({
      status: "stopped",
      recovery: { generation: 1, outcome: "not-resumed", reasons: ["time-limit"] },
    });
  });

  it("names the restarts once it was put back three times in five minutes", () => {
    const { record, taskId, turnId } = begun();
    for (let restart = 1; restart <= MAX_RECOVERIES; restart += 1) {
      recover(record, T0 + restart * 1000);
      commit(
        record,
        "turn.resume",
        { turnId, subscriptionId: "codex", model: "m1", folder: "f1" },
        T0 + restart * 1000,
      );
    }
    expect(turnOf(record, taskId).status).toBe("running");
    recover(record, T0 + RECOVERY_WINDOW_MS - 1);
    expect(turnOf(record, taskId)).toMatchObject({
      status: "stopped",
      recovery: { outcome: "not-resumed", reasons: ["restarts"] },
    });
  });
});

describe("work whose outcome a restart left unknown", () => {
  it("keeps the action that started and had no result, as the place to review", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.message",
      { turnId, messageId: "r1", text: "Checking.", whole: true },
      T0 + 2,
    );
    for (const [itemId, status] of [
      ["c1", "completed"],
      ["c2", "running"],
    ] as const) {
      commit(
        record,
        "turn.item",
        { turnId, itemId, kind: "command", status, title: itemId },
        T0 + 3,
      );
    }
    recover(record, T0 + MINUTE);
    expect(turnOf(record, taskId)).toMatchObject({
      status: "stopped",
      failureKind: "engine-restarted",
      recovery: { generation: 1, outcome: "unknown", action: true, boundary: { item: 2 } },
    });
    expect(turnOf(record, taskId).recovery).not.toHaveProperty("reasons");
  });

  it("with no action left open, says none, and its last reply is the place to review", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.message",
      { turnId, messageId: "r1", text: "Half a reply", whole: false },
      T0 + 2,
    );
    recover(record, T0 + MINUTE);
    const { recovery } = turnOf(record, taskId);
    expect(recovery).toMatchObject({ outcome: "unknown", boundary: { message: 2 } });
    expect(recovery).not.toHaveProperty("action");
  });

  it("closes an approval it waited on, and keeps a question open for its answer", () => {
    for (const kind of ["approval", "question"] as const) {
      const { record, taskId, turnId } = begun();
      commit(record, "turn.hand", { turnId }, T0 + 1);
      commit(
        record,
        "turn.request",
        { turnId, requestId: "q1", kind, prompt: "Which?", options: [], status: "open" },
        T0 + 2,
      );
      recover(record, T0 + MINUTE);
      const snapshot = record.snapshot(taskId);
      expect(snapshot.turns[0]!.recovery?.outcome).toBe(
        kind === "question" ? "waiting" : "unknown",
      );
      expect(snapshot.requests[0]!.status).toBe(kind === "question" ? "open" : "closed");
    }
  });
});

describe("a question or an approval a restart found waiting", () => {
  /** Otto's turn asking `kind`, given its input, when the engine restarted. */
  function asked(kind: "question" | "approval") {
    const begunTurn = begun();
    const { record, turnId } = begunTurn;
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.request",
      {
        turnId,
        requestId: "q1",
        kind,
        prompt: "Which disk?",
        options: kind === "approval" ? [{ id: "approved", label: "Allow" }] : [],
        status: "open",
      },
      T0 + 2,
    );
    recover(record, T0 + MINUTE);
    return begunTurn;
  }
  const answer = (record: EngineRecord, turnId: string, id: string, given: Payload) =>
    record.commit({
      id,
      kind: "request.answer",
      payload: { turnId, requestId: "q1", answer: given },
      at: T0 + 2 * MINUTE,
    });

  it("a question takes one answer, sent once with its question as a new turn; a second device's is refused", () => {
    const { record, taskId, turnId } = asked("question");
    const first = answer(record, turnId, "phone", { text: "The media disk." });
    expect(first.receipt.status).toBe("accepted");
    // The answer goes with its question as the person's message, which starts a turn of its own.
    expect(first.events.map((event) => event.kind)).toEqual(["request.answered", "message.sent"]);
    // The same command again is the same answer: nothing more is queued.
    const repeat = answer(record, turnId, "phone", { text: "The media disk." });
    expect(repeat.committed).toBe(false);
    const other = answer(record, turnId, "desktop", { text: "The other disk." });
    expect(other.receipt).toMatchObject({ status: "refused" });
    const { turns, requests } = record.snapshot(taskId);
    expect(turns.map((turn) => turn.status)).toEqual(["stopped", "queued"]);
    expect(requests[0]).toMatchObject({ status: "answered" });
  });

  it("an approval is closed and authorizes nothing: an answer after the restart is refused and starts nothing", () => {
    const { record, taskId, turnId } = asked("approval");
    expect(record.snapshot(taskId).requests[0]!.status).toBe("closed");
    const late = answer(record, turnId, "phone", { optionId: "approved" });
    expect(late.receipt).toMatchObject({ status: "refused" });
    expect(late.events).toEqual([]);
    expect(record.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(["stopped"]);
    expect(record.snapshot(taskId).requests[0]!.status).toBe("closed");
  });
});

describe("a turn a restart put back that its agent took again", () => {
  it("says it was resumed once, with its first answer, never while it waited", () => {
    const { record, taskId, turnId } = begun();
    recover(record, T0 + MINUTE);
    expect(turnOf(record, taskId).recovery).toBeUndefined();
    const on = { turnId, subscriptionId: "codex", model: "m1", folder: "f1" };
    commit(record, "turn.resume", on, T0 + MINUTE);
    commit(record, "turn.hand", { turnId }, T0 + MINUTE + 1);
    expect(turnOf(record, taskId).recovery).toBeUndefined();
    const first = commit(
      record,
      "turn.message",
      { turnId, messageId: `${turnId}~2/a`, text: "Back", whole: false },
      T0 + MINUTE + 2,
    );
    expect(first.events.map((event) => event.kind)).toEqual(["turn.recovery", "bot.message"]);
    const second = commit(
      record,
      "turn.message",
      { turnId, messageId: `${turnId}~2/a`, text: "Back at it", whole: true },
      T0 + MINUTE + 3,
    );
    expect(second.events.map((event) => event.kind)).toEqual(["bot.message"]);
    commit(record, "turn.end", { turnId, status: "finished" }, T0 + MINUTE + 4);
    expect(turnOf(record, taskId)).toMatchObject({
      status: "finished",
      recovery: { generation: 2, outcome: "resumed", at: T0 + MINUTE + 2 },
    });
  });
});

describe("a restart's end that is an ordinary stop", () => {
  it("for a turn a person asked to stop, and one in an archived task: no restart, nothing kept", () => {
    for (const how of ["stop", "archive"] as const) {
      const { record, taskId, turnId } = begun();
      commit(record, "turn.hand", { turnId }, T0 + 1);
      if (how === "stop") commit(record, "turn.stop", { turnId }, T0 + 2);
      else
        record.commit({
          id: `archive-${++ids}`,
          kind: "task.archive",
          payload: { taskId, stop: true },
          at: T0 + 2,
        });
      // An archive with its turn stopped ends it then; a Stop asked for leaves it to the restart.
      recover(record, T0 + MINUTE);
      const turn = turnOf(record, taskId);
      expect(turn.status).toBe("stopped");
      expect(turn.failureKind).toBeNull();
      expect(turn).not.toHaveProperty("recovery");
    }
  });

  it("for a turn a person stopped while a restart had put it back: it never goes, and ends an ordinary stop", () => {
    const { record, taskId, turnId } = begun();
    recover(record, T0 + MINUTE);
    commit(record, "turn.stop", { turnId }, T0 + MINUTE + 1);
    commit(
      record,
      "turn.resume",
      { turnId, subscriptionId: "codex", model: "m1", folder: "f1" },
      T0 + MINUTE + 2,
    );
    const turn = turnOf(record, taskId);
    expect(turn.status).toBe("stopped");
    expect(turn.failureKind).toBeNull();
    expect(turn).not.toHaveProperty("recovery");
  });

  it("for a turn an engine from before attempts began: the old restart stop, nothing kept", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    const db = new DatabaseSync(path);
    db.prepare("DELETE FROM turn_attempts").run();
    db.close();
    recover(record, T0 + MINUTE);
    const turn = turnOf(record, taskId);
    expect(turn).toMatchObject({ status: "stopped", failureKind: "engine-restarted" });
    expect(turn).not.toHaveProperty("recovery");
  });
});

describe("where it is kept", () => {
  it("is the turn's own row: it outlives the events that told it, and a reopened record reads it", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.item",
      { turnId, itemId: "c1", kind: "command", status: "running", title: "ls" },
      T0 + 2,
    );
    recover(record, T0 + MINUTE);
    const kept = turnOf(record, taskId).recovery;
    expect(kept).toMatchObject({ outcome: "unknown", action: true });
    expect(record.prune(T0 + MINUTE + EVENT_RETENTION_MS + 1)).toBeGreaterThan(0);
    expect(record.eventsAfter(0, { taskId }).some((event) => event.kind === "turn.ended")).toBe(
      false,
    );
    expect(turnOf(record, taskId).recovery).toEqual(kept);
    record.close();
    expect(turnOf(testRecord(path), taskId).recovery).toEqual(kept);
  });

  it("is never read from words: a reply that says it gives no summary, and an unknown shape is dropped", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.message",
      {
        turnId,
        messageId: "r1",
        text: "Ada couldn't continue after the engine restarted.",
        whole: true,
      },
      T0 + 2,
    );
    commit(record, "turn.end", { turnId, status: "finished" }, T0 + 3);
    expect(turnOf(record, taskId)).not.toHaveProperty("recovery");
    const db = new DatabaseSync(path);
    db.prepare("UPDATE turns SET recovery_json = ?").run(
      '{"outcome":"maybe","generation":1,"at":1}',
    );
    db.close();
    expect(turnOf(record, taskId)).not.toHaveProperty("recovery");
  });
});

/** The next frame `match` takes; the others are skipped. */
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

describe("an app that doesn't read what a restart did", () => {
  it("is sent work whose outcome is unknown as an ordinary stop, in a snapshot and live; one that reads it, as kept", async () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    const { port } = await serve(record);
    const older = await owner(port);
    const newer = await owner(port);
    newer.send({
      t: "call",
      id: "reads",
      kind: "connection.understands",
      payload: { recovery: true },
    });
    expect(await until(newer, (frame) => frame.id === "reads")).toMatchObject({
      ok: true,
      value: { recovery: true },
    });
    for (const peer of [older, newer]) peer.send({ t: "follow", stream: "task", taskId });
    for (const peer of [older, newer]) {
      await until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    }
    recover(record, T0 + MINUTE);
    const ended = (peer: Peer) =>
      until(
        peer,
        (frame) =>
          frame.t === "task.events" &&
          (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
      ).then((frame) => (frame.events as Frame[]).find((event) => event.kind === "turn.ended")!);
    const [old, kept] = [await ended(older), await ended(newer)];
    expect(old.payload).not.toHaveProperty("recovery");
    expect(old.payload).not.toHaveProperty("failureKind");
    expect(old.payload).toMatchObject({ status: "stopped" });
    expect(kept.payload).toMatchObject({
      failureKind: "engine-restarted",
      recovery: { outcome: "unknown" },
    });
    // A snapshot read afresh, the same each way.
    for (const peer of [older, newer]) peer.send({ t: "follow", stream: "task", taskId });
    const [oldTurn, keptTurn] = await Promise.all(
      [older, newer].map((peer) =>
        until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId).then(
          (frame) => (frame.turns as Frame[])[0]!,
        ),
      ),
    );
    expect(oldTurn).toMatchObject({ status: "stopped", failureKind: null });
    expect(oldTurn).not.toHaveProperty("recovery");
    expect(keptTurn).toMatchObject({
      failureKind: "engine-restarted",
      recovery: { outcome: "unknown" },
    });
  });

  it("is sent every other restart's turn as kept: one whose input never went keeps its restart stop", async () => {
    const { record, taskId } = begun();
    recover(record, T0 + 51 * MINUTE);
    const { port } = await serve(record);
    const older = await owner(port);
    older.send({ t: "follow", stream: "task", taskId });
    const shown = await until(
      older,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    expect((shown.turns as Frame[])[0]).toMatchObject({
      failureKind: "engine-restarted",
      recovery: { outcome: "not-resumed", reasons: ["time-limit"] },
    });
  });
});
