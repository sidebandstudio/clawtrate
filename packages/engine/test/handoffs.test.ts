// A person's Stop of a turn and the runs its `message_bot` calls started, against the engine's
// record alone: each command committed as the runner and the tools commit it, so every order
// below is exact (F-296, F-298).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord, HandoffStop, StoredEvent } from "../src/index.ts";
import { askedFrom } from "../src/tools/asked.ts";
import { readTask } from "../src/tools/read-task.ts";
import { ASKED_HERE, startBrief } from "../src/tools/start-brief.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { recordAt, recordPath, testRecord, WITHOUT_FIRST_MESSAGES } from "./helpers.ts";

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
  /**
   * The record closed and opened again, and the start-up's recovery committed, as a restart does:
   * `meanwhile` changes the closed record first.
   */
  const restart = (meanwhile?: (raw: DatabaseSync) => void) => {
    record.close();
    if (meanwhile) {
      const raw = new DatabaseSync(path);
      try {
        meanwhile(raw);
      } finally {
        raw.close();
      }
    }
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

describe("what a message_bot call asked (#3844)", () => {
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

  it("names the words the call's request kept, live, in a page and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
    call(e, ada.turnId, { status: "running", input: { bot: "bo", message: "Help", wait: true } });
    const bo = e.sent(ada, "bo");
    const live = call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
    expect(live).toMatchObject({ asked: "Help" });
    expect(live).not.toHaveProperty("askedBot");
    for (const items of reads(e, ada.taskId)) {
      expect(items).toEqual([expect.objectContaining({ asked: "Help" })]);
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

  it("while it runs and once refused: the message and the bot its kept input named; none on another tool's call", () => {
    const e = handoffs();
    const ada = e.source();
    const input = { bot: "Bo", message: "Can you check the gate?", wait: true };
    const named = { asked: "Can you check the gate?", askedBot: "Bo" };
    expect(call(e, ada.turnId, { status: "running", input })).toMatchObject(named);
    // The input comes with the first event alone: the refusal reads it as kept.
    expect(
      call(e, ada.turnId, { status: "failed", detail: "Bo is still being set up." }),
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

  it("#3871 review: a first turn whose message differs from the call's kept request doesn't change what was asked", () => {
    const e = handoffs();
    const ada = e.source();
    call(e, ada.turnId, { status: "running", input: { bot: "bo", message: "Help", wait: true } });
    const started = String(
      e.commit("task.start", {
        botId: "bo",
        text: "Something else entirely",
        startedBy: { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" },
      }).events[0]?.taskId,
    );
    const live = call(e, ada.turnId, { status: "completed", startedTaskId: started });
    expect(live).toMatchObject({ asked: "Help" });
    for (const items of reads(e, ada.taskId))
      expect(items).toEqual([expect.objectContaining({ asked: "Help" })]);
  });

  for (const message of ["Help", "Help\u0000with the build", "Help\ud800with the build"])
    it(`#3871 review: the live event and a reread say the same of what was asked, in every state (${JSON.stringify(message)})`, () => {
      const said = (payload: { asked?: unknown; askedBot?: unknown } | undefined) => ({
        asked: payload?.asked,
        askedBot: payload?.askedBot,
      });
      const input = { bot: "Bo", message, wait: true };
      const cases: [
        string,
        (
          e: ReturnType<typeof handoffs>,
          ada: { taskId: string; turnId: string },
        ) => Record<string, unknown> | undefined,
      ][] = [
        [
          "its task there",
          (e, ada) => {
            call(e, ada.turnId, { status: "running", input });
            const bo = e.sent(ada, "bo");
            return call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
          },
        ],
        [
          "its task deleted while the call waits",
          (e, ada) => {
            call(e, ada.turnId, { status: "running", input });
            const bo = e.sent(ada, "bo");
            e.commit("task.delete", { taskId: bo.taskId });
            return call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
          },
        ],
        ["running", (e, ada) => call(e, ada.turnId, { status: "running", input })],
        [
          "refused",
          (e, ada) => {
            call(e, ada.turnId, { status: "running", input });
            return call(e, ada.turnId, { status: "failed", detail: "Bo was removed." });
          },
        ],
        [
          "a call the engine didn't take",
          (e, ada) =>
            e
              .commit("turn.item", {
                turnId: ada.turnId,
                itemId: "call-1",
                kind: "tool_call",
                status: "running",
                title: "message_bot",
                input,
              })
              .events.find((event) => event.kind === "item.changed")?.payload,
        ],
      ];
      const seen: Record<string, unknown> = {};
      for (const [state, run] of cases) {
        const e = handoffs();
        const ada = e.source();
        const live = said(run(e, ada));
        for (const items of reads(e, ada.taskId)) expect(said(items[0]), state).toEqual(live);
        // A restart ends a call still running, a state of its own; every other is read the same.
        if (state !== "running") {
          e.restart();
          for (const items of reads(e, ada.taskId)) expect(said(items[0]), state).toEqual(live);
        }
        seen[state] = live;
      }
      expect(seen).toEqual({
        "its task there": { asked: message, askedBot: undefined },
        "its task deleted while the call waits": { asked: message, askedBot: undefined },
        running: { asked: message, askedBot: "Bo" },
        refused: { asked: message, askedBot: "Bo" },
        "a call the engine didn't take": { asked: undefined, askedBot: undefined },
      });
    });

  it("#3844: only a call the engine refused says no bot was given it, live, in a page and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
    const input = { bot: "Bo", message: "Can you check the gate?" };
    const detail = "Bo was removed.";
    call(e, ada.turnId, { status: "running", input });
    expect(call(e, ada.turnId, { status: "failed", detail, engineRefused: true })).toMatchObject({
      status: "failed",
      engineRefused: true,
    });
    // As an engine before this one recorded every failed call: it can't tell.
    const untold = { itemId: "call-2", status: "failed", detail, input };
    expect(call(e, ada.turnId, untold)).not.toHaveProperty("engineRefused");
    const said = () => {
      for (const items of reads(e, ada.taskId)) {
        expect(items[0]).toMatchObject({ status: "failed", detail, refused: true });
        expect(items[0]).not.toHaveProperty("startedTaskId");
        expect(items[1]).toMatchObject({ status: "failed", detail });
        expect(items[1]).not.toHaveProperty("refused");
      }
    };
    said();
    e.restart();
    said();
  });

  it("#3844: a call that failed or was stopped after it started the bot's task names that task, and is never said to be refused", () => {
    for (const ending of ["failed", "stopped"] as const) {
      const e = handoffs();
      const ada = e.source();
      call(e, ada.turnId, { status: "running", input: { bot: "Bo", message: "Help", wait: true } });
      const bo = e.sent(ada, "bo");
      call(e, ada.turnId, { status: "running", startedTaskId: bo.taskId });
      if (ending === "failed") call(e, ada.turnId, { status: "failed", detail: "Timed out." });
      else e.commit("turn.end", { turnId: ada.turnId, status: "stopped" });
      const said = () => {
        for (const items of reads(e, ada.taskId)) {
          expect(items, ending).toEqual([
            expect.objectContaining({
              status: ending === "failed" ? "failed" : "interrupted",
              asked: "Help",
              startedTaskId: bo.taskId,
              messagedBotId: "bo",
              targetState: "open",
            }),
          ]);
          expect(items[0], ending).not.toHaveProperty("refused");
        }
      };
      said();
      e.restart();
      said();
    }
  });

  /** Ada's call that started a task of Bo's, waiting for the reply unless `replyBack`. */
  const asked = (e: ReturnType<typeof handoffs>, replyBack = false) => {
    const ada = e.source();
    const started = e.commit("task.start", {
      botId: "bo",
      text: "Help",
      replyBack,
      startedBy: { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" },
    });
    const taskId = String(started.events[0]?.taskId);
    const turnId = String(e.record().snapshot(taskId).turns[0]?.id);
    call(e, ada.turnId, { status: "running", startedTaskId: taskId });
    return { ada, bo: { taskId, turnId } };
  };
  /** Bo's run begun and ended `status`, with `words` said when it has some; what Ada's task is told. */
  const ends = (
    e: ReturnType<typeof handoffs>,
    { ada, bo }: ReturnType<typeof asked>,
    status: string,
    words = "",
  ) => {
    e.commit("turn.begin", { turnId: bo.turnId });
    if (words !== "")
      e.commit("turn.message", { turnId: bo.turnId, messageId: "r1", text: words, whole: true });
    const failure = { failureKind: "other", failureMessage: "It broke." };
    return e
      .commit("turn.end", { turnId: bo.turnId, status, ...(status === "failed" ? failure : {}) })
      .events.filter((event) => event.kind === "handoff.target" && event.taskId === ada.taskId)
      .map((event) => event.payload);
  };

  for (const [name, status, words, replyBack, end] of [
    ["finished, its reply given to the call", "finished", "Here you go.", false, "replied"],
    ["finished, its reply given to no call", "finished", "Here you go.", false, undefined],
    ["finished, its reply a message of its own", "finished", "Here you go.", true, undefined],
    ["failed", "failed", "", false, "failed"],
    ["failed, for a call that did not wait", "failed", "", true, "failed"],
    ["was stopped", "stopped", "", false, "stopped"],
  ] as const)
    it(`#3844: the bot's run ${name}: the call says ${end ?? "nothing more"}, as told live and as read again`, () => {
      const e = handoffs();
      const run = asked(e, replyBack);
      const { ada, bo } = run;
      const told = ends(e, run, status, words);
      // The tool says it gave the reply; one that comes back as a message is told by that alone.
      if (end === "replied" || replyBack) {
        const given = e.commit("handoff.replied", { taskId: bo.taskId });
        told.push(...given.events.map((event) => event.payload));
      }
      expect(told).toEqual(
        end === undefined ? [] : [{ taskId: bo.taskId, targetState: "open", targetEnd: end }],
      );
      const live = call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
      expect(live?.targetEnd).toBe(end);
      const said = () => {
        for (const items of reads(e, ada.taskId)) {
          expect(items[0]?.targetEnd).toBe(end);
          expect(items[0]).not.toHaveProperty("refused");
        }
      };
      said();
      e.restart();
      said();
      // Deleted, the run goes with its task, and nothing says how it ended.
      e.commit("task.delete", { taskId: bo.taskId });
      for (const items of reads(e, ada.taskId)) {
        expect(items[0]).toMatchObject({ targetState: "gone" });
        expect(items[0]).not.toHaveProperty("targetEnd");
      }
    });

  /** What Ada's task is told in `events` of how a run its calls started ended. */
  const toldAda = (events: readonly StoredEvent[], ada: { taskId: string }) =>
    events
      .filter((event) => event.kind === "handoff.target" && event.taskId === ada.taskId)
      .map((event) => event.payload);
  /** What the one call in Ada's task says of the run it started, read both ways and after a restart. */
  const says = (e: ReturnType<typeof handoffs>, ada: { taskId: string }) => {
    const now = () => reads(e, ada.taskId).map((items) => items[0]?.targetEnd);
    const before = now();
    e.restart();
    expect(now()).toEqual(before);
    expect(new Set(before).size).toBe(1);
    return before[0];
  };

  /** A file with no caption, handed over by the run at work in `taskId`. */
  const sendFile = (e: ReturnType<typeof handoffs>, taskId: string) =>
    e.commit("file.send", {
      taskId,
      name: "flats.csv",
      type: "text/csv",
      size: 10,
      hash: "a".repeat(64),
    });

  for (const [name, replyBack, words] of [
    ["said nothing, for a call that waits", false, ""],
    ["said nothing, for a call that didn't wait", true, ""],
    ["said only blank lines, for a call that waits", false, " \n\u00a0\u3000"],
    ["said only blank lines, for a call that didn't wait", true, " \n\u00a0\u3000"],
  ] as const)
    it(`#6331: the bot's run finished and ${name}: the call says no reply, as told live, read again and after a restart`, () => {
      const e = handoffs();
      const run = asked(e, replyBack);
      const { ada, bo } = run;
      expect(ends(e, run, "finished", words)).toEqual([
        { taskId: bo.taskId, targetState: "open", targetEnd: "no-reply" },
      ]);
      const live = call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
      expect(live?.targetEnd).toBe("no-reply");
      expect(says(e, ada)).toBe("no-reply");
      // Nothing came back as a message either.
      expect(e.record().snapshot(ada.taskId).messages).toHaveLength(1);
      e.commit("task.delete", { taskId: bo.taskId });
      for (const items of reads(e, ada.taskId)) {
        expect(items[0]).toMatchObject({ targetState: "gone" });
        expect(items[0]).not.toHaveProperty("targetEnd");
      }
    });

  it("#6331: a call whose wait ended before the bot's run finished with nothing said says no reply", () => {
    for (const back of [false, true]) {
      const e = handoffs();
      const run = asked(e);
      e.commit("turn.begin", { turnId: run.bo.turnId });
      e.commit("handoff.late", { taskId: run.bo.taskId, ...(back && { back }) });
      expect(says(e, run.ada), "while it runs").toBeUndefined();
    }
    for (const back of [false, true]) {
      const e = handoffs();
      const { ada, bo } = asked(e);
      e.commit("turn.begin", { turnId: bo.turnId });
      e.commit("handoff.late", { taskId: bo.taskId, ...(back && { back }) });
      const { events } = e.commit("turn.end", { turnId: bo.turnId, status: "finished" });
      expect(toldAda(events, ada)).toEqual([
        { taskId: bo.taskId, targetState: "open", targetEnd: "no-reply" },
      ]);
      expect(says(e, ada)).toBe("no-reply");
    }
  });

  for (const [name, replyBack, late] of [
    ["a call that waits", false, false],
    ["a call that didn't wait", true, false],
    ["a call whose wait ended before", false, true],
  ] as const)
    it(`#6331: the bot's run finished with only a file, for ${name}: the call says no end, as told live, read again and after a restart`, () => {
      const e = handoffs();
      const { ada, bo } = asked(e, replyBack);
      e.commit("turn.begin", { turnId: bo.turnId });
      if (late) e.commit("handoff.late", { taskId: bo.taskId });
      sendFile(e, bo.taskId);
      const { events } = e.commit("turn.end", { turnId: bo.turnId, status: "finished" });
      expect(toldAda(events, ada)).toEqual([]);
      const live = call(e, ada.turnId, { status: "completed", startedTaskId: bo.taskId });
      expect(live).not.toHaveProperty("targetEnd");
      expect(says(e, ada)).toBeUndefined();
    });

  it("#6331: a file the bot sends in a later run is no reply of the run that finished with nothing said", () => {
    const e = handoffs();
    const run = asked(e);
    const { ada, bo } = run;
    ends(e, run, "finished");
    const { events } = e.commit("message.send", { taskId: bo.taskId, text: "The list?" });
    const turnId = String(
      events.find((event) => event.kind === "message.sent")?.payload.startsTurn,
    );
    e.commit("turn.begin", { turnId });
    sendFile(e, bo.taskId);
    e.commit("turn.end", { turnId, status: "finished" });
    const { messages, turns } = e.record().snapshot(bo.taskId);
    expect(turns.map(({ id }) => id)).toEqual([bo.turnId, turnId]);
    expect(messages.at(-1)).toMatchObject({ turnId, file: { name: "flats.csv" } });
    expect(says(e, ada)).toBe("no-reply");
  });

  it("#6331: the bot's words that can't come back, as the chat that asked is archived, are not called no reply", () => {
    const e = handoffs();
    const run = asked(e, true);
    e.commit("turn.end", { turnId: run.ada.turnId, status: "finished" });
    e.commit("task.archive", { taskId: run.ada.taskId });
    expect(ends(e, run, "finished", "Here you go.")).toEqual([]);
    expect(says(e, run.ada)).toBeUndefined();
  });

  it("#6331: a call that waits is told no end while the bot's words are still to be given to it", () => {
    const e = handoffs();
    const run = asked(e);
    expect(ends(e, run, "finished", "Here you go.")).toEqual([]);
    expect(reads(e, run.ada.taskId).map((items) => items[0]?.targetEnd)).toEqual([
      undefined,
      undefined,
    ]);
    // A restart ended the wait: the reply is there to read, so it isn't said that none came.
    expect(says(e, run.ada)).toBeUndefined();
  });

  it("#6331: a task the bot's own tool started says nothing of a run that ended with no words", () => {
    const e = handoffs();
    const ada = e.source();
    const own = String(
      e.commit("task.start", {
        botId: "ada",
        text: "Look into it",
        replyBack: true,
        startedBy: { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "start_task" },
      }).events[0]?.taskId,
    );
    call(e, ada.turnId, { status: "completed", engineTool: "start_task", startedTaskId: own });
    const turnId = String(e.record().snapshot(own).turns[0]?.id);
    e.commit("turn.begin", { turnId });
    const { events } = e.commit("turn.end", { turnId, status: "finished" });
    expect(toldAda(events, ada)).toEqual([]);
    expect(says(e, ada)).toBeUndefined();
  });

  it("#3844: a run of the bot's cancelled before it began, or ended by a restart, reads stopped", () => {
    const cancelled = handoffs();
    const first = asked(cancelled);
    cancelled.commit("turn.stop", { turnId: first.ada.turnId });
    expect(cancelled.outcomes(first.ada)).toEqual([outcome("bo", first.bo.taskId, "cancelled")]);
    const restarted = handoffs();
    const second = asked(restarted);
    const { turnId } = second.bo;
    restarted.commit("turn.begin", { turnId });
    // Its agent has answered, so the restart ends it: one never given its input goes again.
    restarted.commit("turn.message", { turnId, messageId: "r1", text: "Looking.", whole: true });
    restarted.restart();
    for (const [e, { ada }] of [
      [cancelled, first],
      [restarted, second],
    ] as const)
      for (const items of reads(e, ada.taskId))
        expect(items[0]).toMatchObject({ messagedBotId: "bo", targetEnd: "stopped" });
  });

  /** Ada's task, the one her call started for Bo, and Bo's own task started from that one. */
  const askedChain = (e: ReturnType<typeof handoffs>) => {
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    e.commit("turn.begin", { turnId: bo.turnId });
    const own = String(
      e.commit("task.start", {
        botId: "bo",
        text: "Look into it",
        startedBy: { botId: "bo", taskId: bo.taskId, turnId: bo.turnId, tool: "start_task" },
      }).events[0]?.taskId,
    );
    return { ada, bo, own };
  };
  /**
   * The record as the release before 75 kept it, then opened. That release kept no chains, nor a
   * deleted task's runs or who asked for a routine's time, so this check clears them itself before
   * the schema goes back; `meanwhile` changes it at 74.
   */
  const fromBefore75 = (e: ReturnType<typeof handoffs>, meanwhile?: (raw: DatabaseSync) => void) =>
    e.restart((raw) => {
      raw.exec(`UPDATE tasks SET chain_json = NULL; UPDATE check_ins SET chain_json = NULL;
        DELETE FROM deleted_runs; UPDATE check_ins SET asked_for = 1;`);
      raw.exec(WITHOUT_FIRST_MESSAGES);
      recordAt(raw, 74);
      meanwhile?.(raw);
    });
  const NONE = { links: [], unknown: false };
  const UNKNOWN = { links: [], unknown: true };
  const chainOf = (e: ReturnType<typeof handoffs>, taskId: string) =>
    e.record().view((state) => state.chain(taskId));
  const askedOf = (e: ReturnType<typeof handoffs>, taskId: string) =>
    e.record().view((state) => {
      const { asked, unknown } = askedFrom(state, "bo", taskId);
      return { asked: [...asked], unknown };
    });
  /** A routine `botId` schedules from its task `from`, each run in a new task. */
  const routineOf = (e: ReturnType<typeof handoffs>, from: string, botId = "bo") =>
    String(
      (
        e.commit("checkin.schedule", {
          botId,
          taskId: from,
          text: "Check the build",
          target: "new-task",
          schedule: { kind: "once", at: 99_000_000 },
        }).events[0]?.payload.checkIn as { id: string }
      ).id,
    );
  const runOf = (e: ReturnType<typeof handoffs>, checkInId: string) =>
    String(
      e.commit("checkin.run", { checkInId }).events.find((event) => event.kind === "task.created")
        ?.taskId,
    );
  /** A task `botId` starts with `start_task` from its own task `from`, its first turn running. */
  const ownStart = (
    e: ReturnType<typeof handoffs>,
    botId: string,
    from: string,
    turnId: string,
  ) => {
    const taskId = String(
      e.commit("task.start", {
        botId,
        text: "Look into it",
        startedBy: { botId, taskId: from, turnId, tool: "start_task" },
      }).events[0]?.taskId,
    );
    const turn = String(e.record().snapshot(taskId).turns[0]?.id);
    e.commit("turn.begin", { turnId: turn });
    return { taskId, turnId: turn };
  };

  it("#3871 review: a record at schema 74, made by the real migrations, upgrades through 75 and reads its items", () => {
    const e = handoffs();
    const ada = e.source();
    const bo = e.sent(ada, "bo");
    e.commit("turn.item", {
      turnId: ada.turnId,
      itemId: "call-1",
      kind: "tool_call",
      title: "message_bot",
      engineTool: "message_bot",
      status: "completed",
      startedTaskId: bo.taskId,
      input: { bot: "bo", message: "Help" },
    });
    let before: { version: unknown; columns: string[] } | undefined;
    fromBefore75(e, (raw) => {
      before = {
        version: raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value,
        columns: (raw.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(
          ({ name }) => name,
        ),
      };
    });
    // As current main keeps it: 74 is the last migration, and no task keeps a chain.
    expect(before?.version).toBe("74");
    expect(before?.columns).not.toContain("chain_json");
    expect(e.record().snapshot(ada.taskId).items).toEqual([
      expect.objectContaining({ id: "call-1", asked: "Help" }),
    ]);
    expect(chainOf(e, ada.taskId)).toEqual(NONE);
    expect(chainOf(e, bo.taskId)).toEqual(UNKNOWN);
  });

  it("#3871 review: a record from before 75 is marked by depth alone: a task at the top keeps none, every task below it is unknown", () => {
    const e = handoffs();
    const { ada, bo, own } = askedChain(e);
    // Ada's own task from her own, below the top though no other bot asked it.
    const mine = ownStart(e, "ada", ada.taskId, ada.turnId);
    fromBefore75(e);
    expect(chainOf(e, ada.taskId)).toEqual(NONE);
    expect(chainOf(e, bo.taskId)).toEqual(UNKNOWN);
    expect(chainOf(e, own)).toEqual(UNKNOWN);
    expect(chainOf(e, mine.taskId)).toEqual(UNKNOWN);
    expect(askedOf(e, own)).toEqual({ asked: [], unknown: true });
    // The task between is deleted: Bo's own task still can't tell it is free of the ask.
    e.commit("task.delete", { taskId: bo.taskId });
    e.restart();
    expect(askedOf(e, own)).toEqual({ asked: [], unknown: true });
  });

  it("#3871 review: a task under one another bot asked, that asked task deleted before 75, is unknown", () => {
    const e = handoffs();
    const { bo, own } = askedChain(e);
    e.commit("task.delete", { taskId: bo.taskId });
    fromBefore75(e);
    expect(chainOf(e, own)).toEqual(UNKNOWN);
    expect(askedOf(e, own)).toEqual({ asked: [], unknown: true });
  });

  it("#3871 review: a record from a release before hand-offs and typed calls: the task under a deleted asked task, and its routine, are unknown", () => {
    const e = handoffs();
    const { ada, bo, own } = askedChain(e);
    // Ada's call, as such a release kept it: no engine tool named.
    e.commit("turn.item", {
      turnId: ada.turnId,
      itemId: "ask",
      kind: "tool_call",
      title: "clawtrate: message_bot",
      status: "completed",
      startedTaskId: bo.taskId,
    });
    const routine = routineOf(e, bo.taskId);
    e.commit("task.delete", { taskId: bo.taskId });
    // That release kept no hand-off rows and no call's tool.
    fromBefore75(e, (raw) => {
      raw.exec("DELETE FROM handoffs; UPDATE items SET engine_tool = NULL;");
    });
    expect(chainOf(e, own)).toEqual(UNKNOWN);
    const raw = new DatabaseSync(e.path, { readOnly: true });
    try {
      expect(raw.prepare("SELECT chain_json FROM check_ins WHERE id = ?").get(routine)).toEqual({
        chain_json: '[{"unknown":true}]',
      });
    } finally {
      raw.close();
    }
    expect(askedOf(e, runOf(e, routine))).toEqual({ asked: [], unknown: true });
  });

  it("#3871 review: before 75, a routine scheduled in a task at the top keeps an empty chain, and its runs start as no bot asked", () => {
    const e = handoffs();
    const ada = e.source();
    const routine = routineOf(e, ada.taskId, "ada");
    fromBefore75(e);
    expect(chainOf(e, runOf(e, routine))).toEqual(NONE);
  });

  it("#3871 review: before 75, a same-bot task below the top and a routine whose task is gone are unknown, and the owner's brief can't start there", async () => {
    const e = handoffs();
    const ada = e.source();
    const child = ownStart(e, "ada", ada.taskId, ada.turnId);
    const routine = routineOf(e, ada.taskId, "ada");
    e.commit("task.delete", { taskId: ada.taskId });
    fromBefore75(e);
    expect(chainOf(e, child.taskId)).toEqual(UNKNOWN);
    expect(chainOf(e, runOf(e, routine))).toEqual(UNKNOWN);
    const context = {
      taskId: child.taskId,
      botId: "ada",
      turnId: child.turnId,
      record: e.record(),
      commit: (kind: string, payload: Record<string, unknown>) =>
        e.record().commit({ id: randomUUID(), kind, payload, at: 9001 }),
    } as unknown as ToolContext;
    await expect(async () => startBrief.run({}, context)).rejects.toThrow(ASKED_HERE);
  });

  it("#3871 review: with the asker gone too before 75, the chain is unknown, and both tools refuse", async () => {
    const e = handoffs();
    const { ada, bo, own } = askedChain(e);
    // A task of Cy's that Bo started from its own task: Bo can read it while its chain is whole.
    const ownTurn = String(e.record().snapshot(own).turns[0]?.id);
    e.commit("turn.begin", { turnId: ownTurn });
    const started = String(
      e.commit("task.start", {
        botId: "cy",
        text: "Help",
        startedBy: { botId: "bo", taskId: own, turnId: ownTurn, tool: "message_bot" },
      }).events[0]?.taskId,
    );
    const reading = () =>
      ({ botId: "bo", taskId: own, record: e.record() }) as unknown as ToolContext;
    expect(() => readTask.run({ task_id: started }, reading())).not.toThrow();
    e.commit("task.delete", { taskId: bo.taskId });
    e.commit("task.delete", { taskId: ada.taskId });
    fromBefore75(e);
    expect(chainOf(e, own)).toEqual(UNKNOWN);
    expect(askedOf(e, own)).toEqual({ asked: [], unknown: true });
    const context = reading();
    await expect(async () => startBrief.run({}, context)).rejects.toThrow(ASKED_HERE);
    // No other bot's task is read from it, even one Bo started.
    await expect(async () => readTask.run({ task_id: started }, context)).rejects.toThrow(
      "That is not a task of yours or one you started.",
    );
  });

  it("#3871 review: a routine scheduled from an asked task keeps that chain for its runs, once that task is deleted", () => {
    const e = handoffs();
    const { ada, bo } = askedChain(e);
    const routine = routineOf(e, bo.taskId);
    e.commit("task.delete", { taskId: bo.taskId });
    const run = runOf(e, routine);
    expect(chainOf(e, run)).toEqual({
      links: [
        { taskId: bo.taskId, botId: "bo" },
        { taskId: ada.taskId, botId: "ada" },
      ],
      unknown: false,
    });
    expect(askedOf(e, run)).toEqual({ asked: [ada.taskId], unknown: false });
  });

  it("#3871 review: a routine from before 75, scheduled in a task another bot asked, is unknown, and its runs keep that", () => {
    const e = handoffs();
    const { bo } = askedChain(e);
    const routine = routineOf(e, bo.taskId);
    fromBefore75(e);
    e.commit("task.delete", { taskId: bo.taskId });
    expect(askedOf(e, runOf(e, routine))).toEqual({ asked: [], unknown: true });
  });

  it("#3871 review: the owner's own routine, its task deleted, still runs as no bot asked it", () => {
    const e = handoffs();
    // The owner's brief routine, set up to deliver to a chat of Ada's, which is then deleted.
    const set = e.source();
    const made = e.commit("checkin.create", {
      botId: "ada",
      name: "Morning brief",
      text: "Write my brief.",
      schedule: { kind: "once", at: 99_000_000 },
      target: "one-task",
      taskId: set.taskId,
      purpose: "brief",
      reads: [{ kind: "overnight" }, { kind: "questions" }, { kind: "tasks" }],
      deliver: { chat: true, phone: false },
    });
    const routine = String((made.events[0]?.payload.checkIn as { id: string }).id);
    e.commit("task.delete", { taskId: set.taskId });
    const run = runOf(e, routine);
    expect(chainOf(e, run)).toEqual({ links: [], unknown: false });
    expect(askedOf(e, run)).toEqual({ asked: [], unknown: false });
  });
});
