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
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { resolvedView } from "../../ui/src/cards/model.ts";
import { viewHeld } from "../src/older-view.ts";
import {
  BEFORE_TURN_ATTEMPTS,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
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
/** A task's snapshot as the app folds it. */
const folded = (
  taskId: string,
  source: ReturnType<EngineRecord["snapshot"]>,
  at = T0 + 10 * MINUTE,
) =>
  transcriptOf(
    taskId,
    fromSnapshot({ ...source, t: "task.snapshot", taskId } as never),
    at,
    undefined,
    [],
    {},
  );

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

  it("for running work an engine from before attempts left: its outcome is unknown, never sent again", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    const db = new DatabaseSync(path);
    db.prepare("DELETE FROM turn_attempts").run();
    db.close();
    recover(record, T0 + MINUTE);
    expect(turnOf(record, taskId)).toMatchObject({
      status: "stopped",
      failureKind: "engine-restarted",
      recovery: { generation: 1, outcome: "unknown" },
    });
  });
});

describe("an engine from before attempts", () => {
  it("left an action running: once upgraded, its outcome is unknown with the action to check, and no app offers it again", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.item",
      { turnId, itemId: "c1", kind: "command", status: "running", title: "Copy file" },
      T0 + 2,
    );
    record.close();
    const db = new DatabaseSync(path);
    db.exec(
      `${BEFORE_TURN_ATTEMPTS} UPDATE meta SET value = '52' WHERE key IN ('schema_version', 'opened_for_schema');`,
    );
    db.close();
    const next = testRecord(path);
    recover(next, T0 + MINUTE);
    const source = next.snapshot(taskId);
    expect(source.turns[0]).toMatchObject({
      status: "stopped",
      recovery: { generation: 1, outcome: "unknown", action: true, boundary: { item: 1 } },
    });
    const runFor = (recovery: boolean) =>
      folded(
        taskId,
        viewHeld(source, {
          retries: true,
          recovery,
          quotes: true,
          mail: true,
          files: true,
          progress: true,
          mailFiles: true,
          t3Code: true,
          drafts: true,
        }),
      );
    // This app: it couldn't continue, with the action to review; never Try again.
    expect(runFor(true).runs[0]).toMatchObject({
      restarted: true,
      recovery: { outcome: "unknown", action: true, target: { kind: "step", id: "c1" } },
    });
    // A released app reads an ordinary stop, which offers nothing to send again.
    const released = runFor(false).runs[0]!;
    expect(released.restarted).toBeUndefined();
    expect(released.recovery).toBeUndefined();
  });

  it("already ended by its restart: kept as it was, drawn as an earlier engine's restart stop", () => {
    const { record, path, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    recover(record, T0 + MINUTE);
    record.close();
    // Ended so before the upgrade: stopped by the restart, with nothing more kept.
    const db = new DatabaseSync(path);
    db.exec(
      `UPDATE turns SET recovery_json = NULL; ${BEFORE_TURN_ATTEMPTS} UPDATE meta SET value = '52' WHERE key IN ('schema_version', 'opened_for_schema');`,
    );
    db.close();
    const next = testRecord(path);
    recover(next, T0 + 2 * MINUTE);
    const source = next.snapshot(taskId);
    expect(source.turns[0]).toMatchObject({ status: "stopped", failureKind: "engine-restarted" });
    expect(source.turns[0]).not.toHaveProperty("recovery");
    const run = folded(taskId, source).runs[0]!;
    expect(run.restarted).toBe(true);
    expect(run.recovery).toBeUndefined();
  });
});

describe("from the record to the card", () => {
  const request = (turnId: string) => ({
    turnId,
    requestId: "r1",
    kind: "approval",
    prompt: "Do the thing?",
    options: [
      { id: "approved", label: "Allow" },
      { id: "denied", label: "Decline" },
    ],
  });
  const sentenceOf = (record: EngineRecord, taskId: string, at: number) => {
    const transcript = folded(taskId, record.snapshot(taskId), at);
    return resolvedView(transcript.approvals[0]!, [], undefined, transcript.runs[0]).sentence;
  };

  it("an approval the restart closed says so", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(record, "turn.request", { ...request(turnId), status: "open" }, T0 + 2);
    recover(record, T0 + MINUTE);
    expect(record.snapshot(taskId).requests[0]).toMatchObject({ closedByRestart: true });
    expect(sentenceOf(record, taskId, T0 + MINUTE)).toBe("Closed when the engine restarted.");
  });

  it("every approval the restart closed says so, however many were open", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    for (let i = 1; i <= 17; i += 1)
      commit(
        record,
        "turn.request",
        { ...request(turnId), requestId: `req${i}`, status: "open" },
        T0 + 1 + i,
      );
    recover(record, T0 + MINUTE);
    const transcript = folded(taskId, record.snapshot(taskId), T0 + MINUTE);
    expect(transcript.approvals).toHaveLength(17);
    expect(
      transcript.approvals.map(
        (card) => resolvedView(card, [], undefined, transcript.runs[0]).sentence,
      ),
    ).toEqual(Array.from({ length: 17 }, () => "Closed when the engine restarted."));
  });

  it("an approval its agent stopped waiting on before the restart keeps its own words", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(record, "turn.request", { ...request(turnId), status: "open" }, T0 + 2);
    commit(record, "turn.request", { ...request(turnId), status: "dismissed" }, T0 + 3);
    recover(record, T0 + MINUTE);
    expect(record.snapshot(taskId).requests[0]).not.toHaveProperty("closedByRestart");
    expect(sentenceOf(record, taskId, T0 + MINUTE)).not.toBe("Closed when the engine restarted.");
  });

  it("#4320: an approval nobody answered before its run ended says it was not done, live and read again", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    const before = record.snapshot(taskId);
    // Words of the program's own in the action mark nothing. It took the second one back itself.
    const action = { kind: "tool", tool: "mcp__mail__send", unanswered: true };
    for (const [requestId, mark] of [
      ["r1", { unanswered: true }],
      ["r2", {}],
    ] as const) {
      const card = { ...request(turnId), requestId, action };
      commit(record, "turn.request", { ...card, status: "open" }, T0 + 2);
      commit(record, "turn.request", { ...card, status: "dismissed", ...mark }, T0 + 3);
    }
    commit(record, "turn.end", { turnId, status: "finished" }, T0 + 4);
    const read = (from: object) => fromSnapshot({ ...from, t: "task.snapshot", taskId } as never);
    const events = record.eventsAfter(before.sequence, { taskId });
    for (const shown of [
      read(record.snapshot(taskId)),
      applyEvents(read(before), events as never),
    ]) {
      const { approvals, runs } = transcriptOf(taskId, shown, T0 + 5, undefined, [], {});
      const said = approvals.map((card) => resolvedView(card, [], undefined, runs[0]).sentence);
      expect(said[0]).toBe("The run ended before this was answered. The request was not done.");
      expect(said[1]).not.toContain("not done");
    }
  });

  it.each(["stopped", "stopped, then restarted", "restarted"])(
    "#4320: the engine's own open cards say the same live and read again, their run %s",
    (how) => {
      const { record, path, taskId, turnId } = begun();
      commit(record, "turn.hand", { turnId }, T0 + 1);
      const before = record.snapshot(taskId);
      const t3 = { byOwner: true, t3Code: "send" };
      // The third is answered, and the last is one its agent's program asked.
      for (const [requestId, more] of [["tool-1"], ["t3-1", t3], ["tool-2"], ["r1"]] as const) {
        const card = { ...request(turnId), requestId, ...more, status: "open" };
        commit(record, "turn.request", card, T0 + 2);
      }
      const yes = { turnId, requestId: "tool-2", answer: { optionId: "approved" } };
      commit(record, "request.answer", yes, T0 + 3);
      if (how !== "restarted") commit(record, "turn.stop", { turnId }, T0 + 4);
      if (how === "stopped") commit(record, "turn.end", { turnId, status: "stopped" }, T0 + 5);
      else recover(record, T0 + 5);
      const read = (from: object) => fromSnapshot({ ...from, t: "task.snapshot", taskId } as never);
      const events = record.eventsAfter(before.sequence, { taskId });
      record.close();
      for (const shown of [
        applyEvents(read(before), events as never),
        read(testRecord(path).snapshot(taskId)),
      ]) {
        const { approvals, runs } = transcriptOf(taskId, shown, T0 + 6, undefined, [], {});
        const said = approvals.map((card) => resolvedView(card, [], undefined, runs[0]).sentence);
        const own =
          how === "restarted"
            ? "Closed when the engine restarted."
            : "The run ended before this was answered. The request was not done.";
        expect(said.slice(0, 2)).toEqual([own, own]);
        expect(said.slice(2).join()).not.toContain("not done");
      }
    },
  );

  it("an approval asked after the turn went again, closed by a person's Stop, keeps its own words", () => {
    const { record, taskId, turnId } = begun();
    recover(record, T0 + MINUTE);
    commit(
      record,
      "turn.resume",
      { turnId, subscriptionId: "codex", model: "m1", folder: "f1" },
      T0 + MINUTE + 1,
    );
    commit(record, "turn.hand", { turnId }, T0 + MINUTE + 2);
    commit(record, "turn.request", { ...request(turnId), status: "open" }, T0 + MINUTE + 3);
    commit(record, "turn.stop", { turnId }, T0 + MINUTE + 4);
    commit(record, "turn.end", { turnId, status: "stopped" }, T0 + MINUTE + 5);
    expect(turnOf(record, taskId).recovery).toMatchObject({ outcome: "resumed" });
    expect(record.snapshot(taskId).requests[0]).not.toHaveProperty("closedByRestart");
    expect(sentenceOf(record, taskId, T0 + MINUTE + 5)).not.toBe(
      "Closed when the engine restarted.",
    );
  });

  it("two whole replies: Review work goes to the second", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    for (const part of [1, 2])
      commit(
        record,
        "turn.message",
        { turnId, messageId: `${turnId}/r${part}`, text: `Part ${part}`, whole: true },
        T0 + 1 + part,
      );
    recover(record, T0 + MINUTE);
    expect(turnOf(record, taskId).recovery).toMatchObject({ boundary: { message: 3 } });
    expect(folded(taskId, record.snapshot(taskId)).runs[0]!.recovery).toMatchObject({
      target: { kind: "reply", id: `${turnId}/r2` },
    });
  });

  it("an action done, then thinking: Review work goes to the action", () => {
    const { record, taskId, turnId } = begun();
    commit(record, "turn.hand", { turnId }, T0 + 1);
    commit(
      record,
      "turn.item",
      { turnId, itemId: "c1", kind: "command", status: "completed", title: "Check" },
      T0 + 2,
    );
    commit(
      record,
      "turn.item",
      { turnId, itemId: "t2", kind: "thinking", status: "running", title: "Consider" },
      T0 + 3,
    );
    recover(record, T0 + MINUTE);
    expect(turnOf(record, taskId).recovery).toEqual({
      generation: 1,
      outcome: "unknown",
      at: T0 + MINUTE,
      boundary: { item: 1 },
    });
    expect(folded(taskId, record.snapshot(taskId)).runs[0]!.recovery).toMatchObject({
      target: { kind: "step", id: "c1" },
    });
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
