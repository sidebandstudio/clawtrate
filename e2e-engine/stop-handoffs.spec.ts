// A person's Stop and the runs the stopped turn handed work to with `message_bot`, on the engine,
// in the real app (#2619). The source bot's turn calls `message_bot`, and the person presses Stop
// in the app before the tool's answer is used. Each recipient's outcome is proven by its ids:
// from the engine while it runs (a task read fresh), from the `handoff.stop` events on the source's
// task and each recipient's own `turn.*` events on the wire, and from the record once the engine
// has stopped. This file's own engine (stop-handoffs-engine.ts) plays the scripts.
//
// The note a person reads under the stopped turn is checked in stop-handoffs-note.spec.ts.

import { expect, test } from "@playwright/test";
import {
  aQueuedRecipient,
  aRecipientThatHadEnded,
  goingOnAfterARecipient,
  handoffStops,
  startStopEngine,
  threeRecipients,
  turnHandoffs,
  waitingOnARunningRecipient,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

let e: StopEngine;

test.beforeEach(async () => {
  e = await startStopEngine();
});

test.afterEach(async () => e?.remove());

/** A `handoff.stop` event's payload. */
const stop = (turnId: string, taskId: string, botId: string, outcome: string) => ({
  turnId,
  taskId,
  botId,
  stop: outcome,
});

/** The kinds of the events the engine sent of a task's turn. */
const kindsOf = (taskId: string, turnId: string) =>
  e.wire
    .events(taskId)
    .filter((event) => event.payload.turnId === turnId && event.kind.startsWith("turn."))
    .map((event) => event.kind);

test("F-296 F-298: Stop while message_bot waits on a running recipient: that run is asked to stop, pending, then stopped; its stop names the source turn, and its task's read state is left as it was", async ({
  page,
}) => {
  const run = await waitingOnARunningRecipient(page, e);
  const { source, sourceTurn, odile, recipient, recipientTurn } = run;

  // The source's task: pending, then stopped, for that recipient's task and bot, and nothing else.
  await expect
    .poll(() => handoffStops(e, source))
    .toEqual([
      stop(sourceTurn, recipient, odile, "pending"),
      stop(sourceTurn, recipient, odile, "stopped"),
    ]);
  // The recipient's own events: its first turn asked to stop by the source turn, then stopped.
  const stopping = e.wire.events(recipient, "turn.stopping");
  expect(stopping.map((event) => event.payload)).toEqual([
    expect.objectContaining({ turnId: recipientTurn, stoppedFrom: sourceTurn }),
  ]);
  const ended = e.wire.events(recipient, "turn.ended");
  expect(ended.map((event) => [event.payload.turnId, event.payload.status])).toEqual([
    [recipientTurn, "stopped"],
  ]);
  // The source turn ended stopped, and reads its outcome; the waiting call was answered.
  await expect
    .poll(() => turnHandoffs(e, source, sourceTurn))
    .toEqual([{ taskId: recipient, botId: odile, stop: "stopped" }]);
  const read = await e.wire.read(source);
  expect(read.turns.find((turn) => turn.id === sourceTurn)?.status).toBe("stopped");
  await expect
    .poll(() => run.call.answer?.text)
    .toBe(`Started task ${recipient} of Odile. Its turn ended stopped without a reply.`);
  await expect(page.getByRole("button", { name: "Stop Quillon" })).toHaveCount(0);
  // Odile's task was unread before the Stop, and a Stop made in another task leaves it so.
  expect(e.wire.shell()?.tasks.find((task) => task.id === recipient)?.unread).toBe(true);
  expect((await e.wire.read(recipient)).task?.unread).toBe(true);

  await e.close();
  expect(e.record("SELECT * FROM handoffs")).toEqual([
    {
      task_id: recipient,
      source_task_id: source,
      source_turn_id: sourceTurn,
      tool: "message_bot",
      bot_id: odile,
      turn_id: recipientTurn,
      stop: "stopped",
    },
  ]);
  expect(e.record("SELECT status, stop_requested FROM turns WHERE id = ?", recipientTurn)).toEqual([
    { status: "stopped", stop_requested: 1 },
  ]);
  expect(e.record("SELECT unread FROM tasks WHERE id = ?", recipient)).toEqual([{ unread: 1 }]);
});

test("F-296 F-298: Stop while the turn goes on after message_bot without wait: the running recipient is stopped the same way; the task the turn started with start_task runs on; a second and a third Stop add nothing", async ({
  page,
}) => {
  const run = await goingOnAfterARecipient(page, e);
  const { source, sourceTurn, corvin, recipient, recipientTurn, ownTask, ownTurn } = run;
  // A second Stop as soon as the first has reached the source turn.
  await expect.poll(() => e.wire.events(source, "turn.stopping").length).toBe(1);
  const second = await e.wire.command("turn.stop", { turnId: sourceTurn });

  await expect
    .poll(() => handoffStops(e, source))
    .toEqual([
      stop(sourceTurn, recipient, corvin, "pending"),
      stop(sourceTurn, recipient, corvin, "stopped"),
    ]);
  expect(e.wire.events(recipient, "turn.stopping").map((event) => event.payload)).toEqual([
    expect.objectContaining({ turnId: recipientTurn, stoppedFrom: sourceTurn }),
  ]);
  expect(kindsOf(recipient, recipientTurn)).toContain("turn.ended");
  expect(e.wire.events(recipient, "turn.ended").map((event) => event.payload.status)).toEqual([
    "stopped",
  ]);
  await expect
    .poll(() => turnHandoffs(e, source, sourceTurn))
    .toEqual([{ taskId: recipient, botId: corvin, stop: "stopped" }]);

  // The task the same turn started with start_task is not a message to another bot: its run goes on.
  expect(e.wire.events(ownTask, "turn.stopping")).toEqual([]);
  expect((await e.wire.read(ownTask)).turns.find((turn) => turn.id === ownTurn)?.status).toBe(
    "running",
  );

  // A third Stop once everything has settled. Neither adds an outcome or any event.
  const sequences = async () =>
    Promise.all(
      [source, recipient, ownTask].map(async (id) => (await e.wire.read(id)).task?.lastSequence),
    );
  const before = await sequences();
  const third = await e.wire.command("turn.stop", { turnId: sourceTurn });
  // Both are taken, as a Stop of a turn already stopping or stopped is: harmless.
  expect([second.ok, third.ok]).toEqual([true, true]);
  expect(await sequences()).toEqual(before);
  expect(handoffStops(e, source)).toHaveLength(2);
  expect(e.wire.events(recipient, "turn.stopping")).toHaveLength(1);
  expect(e.wire.events(source, "turn.stopping")).toHaveLength(1);

  // Let go, the start_task run ends as it would have.
  e.letGo("run");
  await expect
    .poll(async () => (await e.wire.read(ownTask)).turns.find((t) => t.id === ownTurn)?.status)
    .toBe("finished");

  await e.close();
  expect(e.record("SELECT task_id, tool, turn_id, stop FROM handoffs ORDER BY rowid")).toEqual([
    { task_id: recipient, tool: "message_bot", turn_id: recipientTurn, stop: "stopped" },
    { task_id: ownTask, tool: "start_task", turn_id: ownTurn, stop: null },
  ]);
  expect(e.record("SELECT status FROM turns WHERE id = ?", ownTurn)).toEqual([
    { status: "finished" },
  ]);
});

test("F-296 F-298: Stop while message_bot waits on a queued recipient: its run is cancelled before it starts, its message goes, its task stays empty, and the call returns at once saying so; the recipient bot's other runs go on", async ({
  page,
}) => {
  const run = await aQueuedRecipient(page, e);
  const { source, sourceTurn, isolde, recipient, recipientTurn, busy, busyTurns } = run;

  await expect
    .poll(() => handoffStops(e, source))
    .toEqual([stop(sourceTurn, recipient, isolde, "cancelled")]);
  // Cancelled by the source turn's Stop: never begun, and nothing is left of it.
  expect(e.wire.events(recipient, "turn.cancelled").map((event) => event.payload)).toEqual([
    expect.objectContaining({ turnId: recipientTurn, stoppedFrom: sourceTurn }),
  ]);
  expect(kindsOf(recipient, recipientTurn)).not.toContain("turn.began");
  const read = await e.wire.read(recipient);
  expect(read.task?.id).toBe(recipient);
  expect(read.turns).toEqual([]);
  expect(read.messages).toEqual([]);
  expect(e.turns.some((turn) => turn.turnId === recipientTurn)).toBe(false);
  // The waiting call returned at once, saying its run was cancelled.
  await expect
    .poll(() => run.call.answer?.text)
    .toBe(
      `Started task ${recipient} of Isolde. Its turn was cancelled before it started, so there is no reply.`,
    );
  expect(run.call.answer!.at - run.pressed).toBeLessThan(5_000);
  await expect
    .poll(() => turnHandoffs(e, source, sourceTurn))
    .toEqual([{ taskId: recipient, botId: isolde, stop: "cancelled" }]);
  // Its task's read state is left as it was.
  expect(read.task?.unread).toBe(true);

  // Isolde's seven runs for the person are another matter: none was asked to stop.
  for (const [index, task] of busy.entries()) {
    expect(e.wire.events(task, "turn.stopping")).toEqual([]);
    const turn = (await e.wire.read(task)).turns.find((each) => each.id === busyTurns[index]);
    expect(turn?.status).toBe("running");
  }
  e.letGo("run");
  for (const [index, task] of busy.entries()) {
    await expect
      .poll(
        async () => (await e.wire.read(task)).turns.find((t) => t.id === busyTurns[index])?.status,
      )
      .toBe("finished");
  }

  await e.close();
  expect(e.record("SELECT task_id, turn_id, stop FROM handoffs")).toEqual([
    { task_id: recipient, turn_id: recipientTurn, stop: "cancelled" },
  ]);
  expect(e.record("SELECT id FROM tasks WHERE id = ?", recipient)).toHaveLength(1);
  expect(e.record("SELECT id FROM turns WHERE task_id = ?", recipient)).toEqual([]);
  expect(e.record("SELECT id FROM messages WHERE task_id = ?", recipient)).toEqual([]);
  expect(
    e.record(
      `SELECT status FROM turns WHERE id IN (${busyTurns.map(() => "?").join(", ")})`,
      ...busyTurns,
    ),
  ).toEqual(busyTurns.map(() => ({ status: "finished" })));
});

test("F-296 F-298: one Stop and three recipients: each settles on its own, stopped, couldn't stop and uncertain, by its own ids; another bot's run goes on", async ({
  page,
}) => {
  const run = await threeRecipients(page, e);
  const { source, sourceTurn, runs, unrelated, unrelatedTurn } = run;
  const { hollis, rook, saffi } = runs;

  // All three asked at once. Hollis's stops; Rook's and Saffi's programs go on, still pending.
  await expect
    .poll(() => handoffStops(e, source))
    .toEqual([
      stop(sourceTurn, hollis.taskId, hollis.botId, "pending"),
      stop(sourceTurn, rook.taskId, rook.botId, "pending"),
      stop(sourceTurn, saffi.taskId, saffi.botId, "pending"),
      stop(sourceTurn, hollis.taskId, hollis.botId, "stopped"),
    ]);
  for (const each of [hollis, rook, saffi]) {
    expect(e.wire.events(each.taskId, "turn.stopping").map((event) => event.payload)).toEqual([
      expect.objectContaining({ turnId: each.turnId, stoppedFrom: sourceTurn }),
    ]);
  }
  // While they run, the engine says so: the source turn reads each one's own outcome.
  await expect
    .poll(() => turnHandoffs(e, source, sourceTurn))
    .toEqual([
      { taskId: hollis.taskId, botId: hollis.botId, stop: "stopped" },
      { taskId: rook.taskId, botId: rook.botId, stop: "pending" },
      { taskId: saffi.taskId, botId: saffi.botId, stop: "pending" },
    ]);
  for (const each of [rook, saffi]) {
    const turn = (await e.wire.read(each.taskId)).turns.find((t) => t.id === each.turnId);
    expect([turn?.status, turn?.stopRequested]).toEqual(["running", true]);
  }
  expect(e.interrupts.filter((each) => each.ignored)).toHaveLength(2);

  // Saffi's task is deleted while its run is pending: what became of it can't be known.
  const deleted = await e.wire.command("task.delete", { taskId: saffi.taskId });
  expect(deleted.ok).toBe(true);
  await expect
    .poll(() => handoffStops(e, source).at(-1))
    .toEqual(stop(sourceTurn, saffi.taskId, saffi.botId, "uncertain"));
  // Rook's run goes on to finish: it was not stopped.
  e.letGo("stubborn");
  await expect
    .poll(() => handoffStops(e, source).at(-1))
    .toEqual(stop(sourceTurn, rook.taskId, rook.botId, "refused"));
  expect(
    e.wire
      .events(rook.taskId, "turn.ended")
      .map((event) => [event.payload.turnId, event.payload.status]),
  ).toEqual([[rook.turnId, "finished"]]);

  // Each recipient has its own two outcomes, the first pending.
  const outcomesOf = (taskId: string) =>
    handoffStops(e, source)
      .filter((payload) => payload.taskId === taskId)
      .map((payload) => payload.stop);
  expect(outcomesOf(hollis.taskId)).toEqual(["pending", "stopped"]);
  expect(outcomesOf(rook.taskId)).toEqual(["pending", "refused"]);
  expect(outcomesOf(saffi.taskId)).toEqual(["pending", "uncertain"]);
  expect(await turnHandoffs(e, source, sourceTurn)).toEqual([
    { taskId: hollis.taskId, botId: hollis.botId, stop: "stopped" },
    { taskId: rook.taskId, botId: rook.botId, stop: "refused" },
    { taskId: saffi.taskId, botId: saffi.botId, stop: "uncertain" },
  ]);

  // Fennick's run was no part of it.
  expect(e.wire.events(unrelated, "turn.stopping")).toEqual([]);
  expect(
    (await e.wire.read(unrelated)).turns.find((turn) => turn.id === unrelatedTurn)?.status,
  ).toBe("running");
  e.letGo("run");
  await expect
    .poll(
      async () =>
        (await e.wire.read(unrelated)).turns.find((turn) => turn.id === unrelatedTurn)?.status,
    )
    .toBe("finished");

  await e.close();
  expect(e.record("SELECT task_id, turn_id, stop FROM handoffs ORDER BY rowid")).toEqual([
    { task_id: hollis.taskId, turn_id: hollis.turnId, stop: "stopped" },
    { task_id: rook.taskId, turn_id: rook.turnId, stop: "refused" },
    { task_id: saffi.taskId, turn_id: saffi.turnId, stop: "uncertain" },
  ]);
  expect(e.record("SELECT status FROM turns WHERE id = ?", unrelatedTurn)).toEqual([
    { status: "finished" },
  ]);
});

test("F-296 F-298: Stop after the recipient's run had already ended, with a later turn running in its task: finished, and that later turn is not stopped", async ({
  page,
}) => {
  const run = await aRecipientThatHadEnded(page, e);
  const { source, sourceTurn, bramwell, recipient, recipientTurn, laterTurn } = run;

  await expect
    .poll(() => handoffStops(e, source))
    .toEqual([stop(sourceTurn, recipient, bramwell, "finished")]);
  await expect
    .poll(() => turnHandoffs(e, source, sourceTurn))
    .toEqual([{ taskId: recipient, botId: bramwell, stop: "finished" }]);
  // Nothing was sent to Bramwell's task: its later turn runs on.
  expect(e.wire.events(recipient, "turn.stopping")).toEqual([]);
  expect(e.wire.events(recipient, "turn.cancelled")).toEqual([]);
  const later = (await e.wire.read(recipient)).turns.find((turn) => turn.id === laterTurn);
  expect([later?.status, later?.stopRequested]).toEqual(["running", false]);
  e.letGo("run");
  await expect
    .poll(async () => (await e.wire.read(recipient)).turns.find((t) => t.id === laterTurn)?.status)
    .toBe("finished");

  await e.close();
  expect(e.record("SELECT task_id, turn_id, stop FROM handoffs")).toEqual([
    { task_id: recipient, turn_id: recipientTurn, stop: "finished" },
  ]);
  expect(
    e.record("SELECT id, status FROM turns WHERE task_id = ? ORDER BY rowid", recipient),
  ).toEqual([
    { id: recipientTurn, status: "finished" },
    { id: laterTurn, status: "finished" },
  ]);
});
