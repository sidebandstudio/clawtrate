// A person's Stop of a turn and the runs its `message_bot` calls started, against the engine's
// record alone: each command committed as the runner and the tools commit it, so every order
// below is exact (F-296, F-298).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord, HandoffStop } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

/** A record with three ready bots, Ada, Bo and Cy, opened again on demand as after a restart. */
function handoffs() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  for (const id of ["ada", "bo", "cy"]) {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
    ).run(id, id);
  }
  db.close();
  let at = 1000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  /** A task of Ada's with its turn running. */
  const source = () => {
    const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
    commit("message.send", { taskId, text: "Hello" });
    const turnId = String(record.snapshot(taskId).turns[0]?.id);
    commit("turn.begin", { turnId });
    return { taskId, turnId };
  };
  /** A task `from`'s turn started for `botId` with `message_bot`, its first turn queued. */
  const sent = (from: { taskId: string; turnId: string }, botId: string) => {
    const startedBy = {
      botId: "ada",
      taskId: from.taskId,
      turnId: from.turnId,
      tool: "message_bot",
    };
    const taskId = String(
      commit("task.start", { botId, text: "Help", startedBy }).events[0]?.taskId,
    );
    return { taskId, turnId: String(record.snapshot(taskId).turns[0]?.id) };
  };
  /** What the Stop of `from`'s turn did, as its task reads it. */
  const outcomes = (from: { taskId: string; turnId: string }) =>
    record.snapshot(from.taskId).turns.find((turn) => turn.id === from.turnId)?.handoffs;
  /** The record closed and opened again, and the start-up's recovery committed, as a restart does. */
  const restart = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
    commit("turns.recover", {});
  };
  /** A bot removed, then purged, as its file work reports each. */
  const purge = (botId: string) => {
    const raw = new DatabaseSync(path);
    raw.prepare("UPDATE bots SET status = 'removed' WHERE id = ?").run(botId);
    raw.close();
    commit("bot.settle", { botId, work: "purge", ok: true });
  };
  onTestFinished(() => record.close());
  return {
    path,
    record: () => record,
    commit,
    source,
    sent,
    outcomes,
    restart,
    purge,
  };
}

const outcome = (botId: string, taskId: string, stop: HandoffStop) => ({ taskId, botId, stop });

describe("the turn that started it, gone (F-296)", () => {
  for (const gone of ["task", "bot"] as const) {
    for (const then of ["ends", "restart"] as const) {
      it(`F-296: its ${gone} deleted while a run its Stop asked to stop is still going: that run ${then === "ends" ? "ends" : "is ended by a restart"}, and nothing fails`, () => {
        const e = handoffs();
        const ada = e.source();
        const bo = e.sent(ada, "bo");
        e.commit("turn.begin", { turnId: bo.turnId });
        e.commit("turn.stop", { turnId: ada.turnId });
        e.commit("turn.end", { turnId: ada.turnId, status: "stopped" });
        if (gone === "task") e.commit("task.delete", { taskId: ada.taskId });
        else e.purge("ada");
        if (then === "ends") e.commit("turn.end", { turnId: bo.turnId, status: "stopped" });
        else e.restart();
        expect(e.record().snapshot(bo.taskId).turns[0]?.status).toBe("stopped");
        // Its own binding stays; what Ada's task started went with Ada's task.
        expect(e.record().snapshot(ada.taskId).task).toBeUndefined();
        // Opened again, nothing is left to settle.
        e.restart();
      });
    }
  }
});

describe("a run a Stop is waiting on, gone with its task or its bot (F-298)", () => {
  for (const gone of ["task", "bot"] as const) {
    it(`F-298: its ${gone} deleted: uncertain for the turn that stopped it, told on its task, and kept after a restart`, () => {
      const e = handoffs();
      const ada = e.source();
      const bo = e.sent(ada, "bo");
      const cy = e.sent(ada, "cy");
      e.commit("turn.begin", { turnId: bo.turnId });
      e.commit("turn.begin", { turnId: cy.turnId });
      e.commit("turn.stop", { turnId: ada.turnId });
      // Cy's ended stopped first: confirmed, and kept whatever becomes of Cy.
      e.commit("turn.end", { turnId: cy.turnId, status: "stopped" });
      const deleted =
        gone === "task"
          ? e.commit("task.delete", { taskId: bo.taskId })
          : (e.purge("bo"), undefined);
      if (deleted !== undefined) {
        expect(
          deleted.events
            .filter((event) => event.kind === "handoff.stop")
            .map((event) => [event.taskId, event.payload]),
        ).toEqual([
          [ada.taskId, { turnId: ada.turnId, taskId: bo.taskId, botId: "bo", stop: "uncertain" }],
        ]);
      }
      const expected = [outcome("bo", bo.taskId, "uncertain"), outcome("cy", cy.taskId, "stopped")];
      expect(e.outcomes(ada)).toEqual(expected);
      e.commit("task.delete", { taskId: cy.taskId });
      expect(e.outcomes(ada)).toEqual(expected);
      e.restart();
      expect(e.outcomes(ada)).toEqual(expected);
    });
  }
});

describe("how a run a Stop asked to stop ended (F-298)", () => {
  it("F-298: stopped is confirmed; one that finished all the same was not stopped; one that failed is not known", () => {
    const e = handoffs();
    const ada = e.source();
    const runs = (["bo", "cy", "bo"] as const).map((bot) => e.sent(ada, bot));
    for (const run of runs) e.commit("turn.begin", { turnId: run.turnId });
    e.commit("turn.stop", { turnId: ada.turnId });
    e.commit("turn.end", { turnId: runs[0]!.turnId, status: "stopped" });
    e.commit("turn.end", { turnId: runs[1]!.turnId, status: "finished" });
    e.commit("turn.end", {
      turnId: runs[2]!.turnId,
      status: "failed",
      failureKind: "other",
      failureMessage: "It ended.",
    });
    expect(e.outcomes(ada)).toEqual([
      outcome("bo", runs[0]!.taskId, "stopped"),
      outcome("cy", runs[1]!.taskId, "refused"),
      outcome("bo", runs[2]!.taskId, "uncertain"),
    ]);
  });

  it("F-298: still asked to stop at a restart: the restart ends it stopped, and that is what the record says", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    e.commit("turn.begin", { turnId: bo.turnId });
    e.commit("turn.stop", { turnId: ada.turnId });
    expect(e.outcomes(ada)).toEqual([outcome("bo", bo.taskId, "pending")]);
    e.restart();
    expect(e.record().snapshot(bo.taskId).turns[0]?.status).toBe("stopped");
    expect(e.outcomes(ada)).toEqual([outcome("bo", bo.taskId, "stopped")]);
  });
});

describe("the recipient's task under a Stop it did not make (F-296)", () => {
  for (const run of ["running", "queued"] as const) {
    for (const unread of [true, false]) {
      it(`F-296: ${unread ? "unread" : "read"}, with its run ${run}: left as it was, after the run settles and after a restart`, () => {
        const e = handoffs();
        const ada = e.source();
        const bo = e.sent(ada, "bo");
        if (run === "running") e.commit("turn.begin", { turnId: bo.turnId });
        if (unread) e.commit("task.mark", { taskId: bo.taskId, unread: true });
        const before = e.record().snapshot(bo.taskId);
        expect(before.task?.unread).toBe(unread);
        e.commit("turn.stop", { turnId: ada.turnId });
        if (run === "running") e.commit("turn.end", { turnId: bo.turnId, status: "stopped" });
        const read = () => e.record().snapshot(bo.taskId);
        expect(read().task?.unread).toBe(unread);
        e.restart();
        expect(read().task?.unread).toBe(unread);
        if (run === "queued") {
          // Cancelled before it started: its undelivered message goes, the task stays.
          expect(read().task?.id).toBe(bo.taskId);
          expect(read().turns).toEqual([]);
          expect(read().messages).toEqual([]);
          expect(e.outcomes(ada)).toEqual([outcome("bo", bo.taskId, "cancelled")]);
        } else {
          expect(read().messages.map((message) => message.text)).toEqual(["Help"]);
          expect(e.outcomes(ada)).toEqual([outcome("bo", bo.taskId, "stopped")]);
        }
      });
    }
  }

  it("F-296: a person's own Stop in that task still marks it read", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    e.commit("turn.begin", { turnId: bo.turnId });
    e.commit("task.mark", { taskId: bo.taskId, unread: true });
    e.commit("turn.stop", { turnId: bo.turnId });
    expect(e.record().snapshot(bo.taskId).task?.unread).toBe(false);
  });
});

describe("deleting the bot whose turn started them, its work stopped (#2516)", () => {
  /** Ada's turn running and another of hers queued; Bo's tasks it started, one running, one queued. */
  function atWork() {
    const e = handoffs();
    const ada = e.source();
    const running = e.sent(ada, "bo");
    e.commit("turn.begin", { turnId: running.turnId });
    const queued = e.sent(ada, "bo");
    const later = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    e.commit("message.send", { taskId: later, text: "Later" });
    const read = (taskId: string) => e.record().snapshot(taskId);
    return { e, ada, running, queued, later, read };
  }

  it("stops only Ada's own turns and removes her: Bo's running and queued runs go on", () => {
    const { e, ada, running, queued, later, read } = atWork();
    e.commit("bot.remove", { botId: "ada", stopWork: true });
    expect(read(ada.taskId).turns[0]).toMatchObject({ status: "running", stopRequested: true });
    // Her queued turn is cancelled before it starts, as Stop cancels one.
    expect(read(later).turns).toEqual([]);
    expect(read(running.taskId).turns[0]).toMatchObject({
      status: "running",
      stopRequested: false,
    });
    expect(read(queued.taskId).turns[0]?.status).toBe("queued");
    expect(read(queued.taskId).messages.map((message) => message.text)).toEqual(["Help"]);
    expect(e.outcomes(ada)).toBeUndefined();
  });

  it("an explicit Stop of Ada's turn still reaches Bo's running and queued runs", () => {
    const { e, ada, running, queued, read } = atWork();
    e.commit("turn.stop", { turnId: ada.turnId });
    expect(read(running.taskId).turns[0]).toMatchObject({ status: "running", stopRequested: true });
    expect(read(queued.taskId).turns).toEqual([]);
    expect(read(queued.taskId).messages).toEqual([]);
  });

  it("without stopWork, a bot at work is still refused and nothing stops", () => {
    const { e, ada, later, read } = atWork();
    const command = { id: randomUUID(), kind: "bot.remove", payload: { botId: "ada" }, at: 5000 };
    expect(e.record().commit(command).receipt).toMatchObject({
      status: "refused",
      error: "That bot is working on a task. Stop it first.",
    });
    expect(read(ada.taskId).turns[0]).toMatchObject({ status: "running", stopRequested: false });
    expect(read(later).turns[0]?.status).toBe("queued");
  });
});

describe("the run a message_bot call started (F-124)", () => {
  it("F-124: the call's item names the started task and its first turn, live, whole, in a page and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    const call = e.commit("turn.item", {
      turnId: ada.turnId,
      itemId: "call-1",
      kind: "tool_call",
      status: "completed",
      title: "message_bot",
      startedTaskId: bo.taskId,
    });
    const named = {
      startedTaskId: bo.taskId,
      startedTurnId: bo.turnId,
      messagedBotId: "bo",
      targetState: "open",
    };
    expect(call.events[0]?.payload).toMatchObject(named);
    const read = () => [
      e.record().snapshot(ada.taskId).items,
      e.record().snapshot(ada.taskId, 20).items,
    ];
    for (const items of read()) expect(items).toEqual([expect.objectContaining(named)]);
    e.restart();
    for (const items of read()) expect(items).toEqual([expect.objectContaining(named)]);
  });

  it("F-124: a call that completes while its recipient is removed names its task open, as a reread does", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    const raw = new DatabaseSync(e.path);
    raw.prepare("UPDATE bots SET status = 'removed' WHERE id = 'bo'").run();
    raw.close();
    const call = e.commit("turn.item", {
      turnId: ada.turnId,
      itemId: "call-1",
      kind: "tool_call",
      status: "completed",
      title: "message_bot",
      startedTaskId: bo.taskId,
    });
    expect(call.events[0]?.payload).toMatchObject({ targetState: "open" });
    expect(e.record().snapshot(ada.taskId).items[0]).toMatchObject({ targetState: "open" });
  });

  it("F-124: a task started from another turn of the same task names no first turn", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    e.commit("turn.end", { turnId: ada.turnId, status: "finished" });
    e.commit("message.send", { taskId: ada.taskId, text: "Again" });
    const again = String(e.record().snapshot(ada.taskId).turns.at(-1)?.id);
    e.commit("turn.begin", { turnId: again });
    const call = e.commit("turn.item", {
      turnId: again,
      itemId: "call-2",
      kind: "tool_call",
      status: "completed",
      title: "message_bot",
      startedTaskId: bo.taskId,
    });
    expect(call.events[0]?.payload).toMatchObject({ startedTaskId: bo.taskId });
    expect(call.events[0]?.payload).not.toHaveProperty("startedTurnId");
    expect(e.record().snapshot(ada.taskId).items[0]).not.toHaveProperty("startedTurnId");
  });
});

describe("what a message_bot call asked, and the answer it was given (#3844)", () => {
  /** Bo's first turn run to its end, saying `words`. */
  const answers = (e: ReturnType<typeof handoffs>, turnId: string, ...words: string[]) => {
    e.commit("turn.begin", { turnId });
    for (const text of words)
      e.commit("turn.message", { turnId, messageId: randomUUID(), text, whole: true });
    e.commit("turn.end", { turnId, status: "finished" });
  };
  /** A call's kept input that asked to wait for the reply. */
  const WAITED = { bot: "bo", message: "Help", wait: true };
  /** Ada's call, as the runner reports it: the engine's own `message_bot`. */
  const call = (e: ReturnType<typeof handoffs>, turnId: string, fields: Record<string, unknown>) =>
    e
      .commit("turn.item", {
        turnId,
        itemId: "call-1",
        kind: "tool_call",
        title: "message_bot",
        engineTool: "message_bot",
        ...fields,
      })
      .events.find((event) => event.kind === "item.changed")?.payload;
  /** The task's items, whole and in a page. */
  const reads = (e: ReturnType<typeof handoffs>, taskId: string) => [
    e.record().snapshot(taskId).items,
    e.record().snapshot(taskId, 20).items,
  ];

  it("names the words the started task was given, live, in a page and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    const live = call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
    expect(live).toMatchObject({ asked: "Help" });
    expect(live).not.toHaveProperty("answer");
    expect(live).not.toHaveProperty("askedBot");
    for (const items of reads(e, ada.taskId)) {
      expect(items).toEqual([expect.objectContaining({ asked: "Help" })]);
      expect(items[0]).not.toHaveProperty("answer");
    }
    e.restart();
    for (const items of reads(e, ada.taskId))
      expect(items).toEqual([expect.objectContaining({ asked: "Help" })]);
  });

  it("once the started task is deleted, the words are those the call's kept input named", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    const input = { bot: "bo", message: "Help" };
    call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId, input });
    e.commit("task.delete", { taskId: bo.taskId });
    for (const items of reads(e, ada.taskId)) {
      expect(items).toEqual([expect.objectContaining({ asked: "Help", targetState: "gone" })]);
      expect(items[0]).not.toHaveProperty("askedBot");
    }
  });

  it("a call that waited and was given the reply carries it, as the call returned it, live and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    answers(e, bo.turnId, "  The gate code is 4471.  ", "", "Ask again if it fails.");
    const reply = "The gate code is 4471.\n\nAsk again if it fails.";
    const live = call(e, ada.turnId, {
      status: "completed",
      startedTaskId: bo.taskId,
      input: WAITED,
    });
    expect(live).toMatchObject({ asked: "Help", answer: reply });
    for (const items of reads(e, ada.taskId))
      expect(items).toEqual([expect.objectContaining({ asked: "Help", answer: reply })]);
    e.restart();
    for (const items of reads(e, ada.taskId))
      expect(items).toEqual([expect.objectContaining({ answer: reply })]);
  });

  it("a call that did not wait carries no answer, even once its reply came back as a message", () => {
    const e = handoffs();
    const ada = e.source();
    const startedBy = { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" };
    const started = e.commit("task.start", {
      botId: "bo",
      text: "Help",
      startedBy,
      replyBack: true,
    });
    const taskId = String(started.events[0]?.taskId);
    const turnId = String(e.record().snapshot(taskId).turns[0]?.id);
    expect(call(e, ada.turnId, { status: "completed", startedTaskId: taskId })).not.toHaveProperty(
      "answer",
    );
    answers(e, turnId, "Here it is.");
    // The reply came back to Ada's task as a message of its own, the one place it is.
    expect(
      e
        .record()
        .snapshot(ada.taskId)
        .messages.filter((message) => message.fromTask === taskId)
        .map((message) => message.text),
    ).toEqual(["Here it is."]);
    for (const items of reads(e, ada.taskId)) {
      expect(items).toEqual([expect.objectContaining({ asked: "Help" })]);
      expect(items[0]).not.toHaveProperty("answer");
    }
  });

  it("a waited call that ended before its recipient's turn finished carries no answer", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId, input: WAITED });
    answers(e, bo.turnId, "Too late for the call.");
    for (const items of reads(e, ada.taskId)) expect(items[0]).not.toHaveProperty("answer");
  });

  it("#3871 review: a call that did not wait carries no answer, though its reply stays in the other task", () => {
    const e = handoffs();
    const ada = e.source();
    // Made by a turn that answers a reply: no reply comes back, and the call didn't wait either.
    const bo = e.sent(ada, "bo");
    answers(e, bo.turnId, "43");
    const live = call(e, ada.turnId, {
      status: "completed",
      startedTaskId: bo.taskId,
      input: { bot: "bo", message: "Help" },
    });
    expect(live).toMatchObject({ asked: "Help" });
    expect(live).not.toHaveProperty("answer");
    for (const items of reads(e, ada.taskId)) expect(items[0]).not.toHaveProperty("answer");
    e.restart();
    for (const items of reads(e, ada.taskId)) expect(items[0]).not.toHaveProperty("answer");
  });

  it("while it runs and once refused: the message and the bot its kept input named; none on another tool's call", () => {
    const e = handoffs();
    const ada = e.source();
    const input = { bot: "Bo", message: "Can you check the gate?", wait: true };
    const named = { asked: "Can you check the gate?", askedBot: "Bo" };
    expect(call(e, ada.turnId, { status: "running", input })).toMatchObject(named);
    // The input comes with the first event alone: the refusal reads it as kept.
    expect(
      call(e, ada.turnId, { status: "failed", detail: "Bo is not ready: it is creating." }),
    ).toMatchObject(named);
    for (const items of reads(e, ada.taskId))
      expect(items).toEqual([expect.objectContaining(named)]);
    const other = e.commit("turn.item", {
      turnId: ada.turnId,
      itemId: "call-2",
      kind: "tool_call",
      status: "failed",
      title: "read_task",
      engineTool: "read_task",
      input,
    });
    const changed = other.events.find((event) => event.kind === "item.changed");
    expect(changed?.payload).toMatchObject({ itemId: "call-2" });
    expect(changed?.payload).not.toHaveProperty("asked");
    expect(e.record().snapshot(ada.taskId).items[1]).not.toHaveProperty("asked");
    e.restart();
    for (const items of reads(e, ada.taskId)) {
      expect(items[0]).toMatchObject(named);
      expect(items[1]).not.toHaveProperty("asked");
    }
  });
});
