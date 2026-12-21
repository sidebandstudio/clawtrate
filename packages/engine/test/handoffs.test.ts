// A person's Stop of a turn and the runs its `message_bot` calls started, against the engine's
// record alone: each command committed as the runner and the tools commit it, so every order
// below is exact (F-296, F-298).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord, HandoffStop } from "../src/index.ts";
import { fillChains74 } from "../src/schema.ts";
import { askedFrom } from "../src/tools/asked.ts";
import { readTask } from "../src/tools/read-task.ts";
import { ASKED_HERE, startBrief } from "../src/tools/start-brief.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { recordAt, recordPath, testRecord } from "./helpers.ts";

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

  it("names the words the started task was given, live, in a page and after a restart", () => {
    const e = handoffs();
    const ada = e.source();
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
   * The record as the release before 74 kept it, then opened: each chain worked out once. That
   * release kept no chains, so this check clears them itself before the schema goes back.
   */
  const fromBefore74 = (e: ReturnType<typeof handoffs>) =>
    e.restart((raw) => {
      raw.exec("UPDATE tasks SET chain_json = NULL; UPDATE check_ins SET chain_json = NULL;");
      recordAt(raw, 73);
    });
  const chainOf = (e: ReturnType<typeof handoffs>, taskId: string) =>
    e.record().view((state) => state.chain(taskId));
  const askedOf = (e: ReturnType<typeof handoffs>, taskId: string) =>
    e.record().view((state) => {
      const { asked, unknown } = askedFrom(state, "bo", taskId);
      return { asked: [...asked], unknown };
    });
  /** A routine Bo schedules from its task `from`, each run in a new task; and one run's task. */
  const routineOf = (e: ReturnType<typeof handoffs>, from: string) =>
    String(
      (
        e.commit("checkin.schedule", {
          botId: "bo",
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

  /**
   * A record as migration 74 finds it, `orphans` tasks each started from a task deleted since and
   * found again from the call item that names it, among `items` items; and how many times a
   * statement read the record while the chains were worked out.
   */
  const fillReads = (orphans: number, items: number) => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, started_by_task TEXT,
        started_by_bot TEXT, chain_json TEXT);
      CREATE TABLE handoffs (task_id TEXT PRIMARY KEY, source_task_id TEXT NOT NULL);
      CREATE TABLE items (task_id TEXT NOT NULL, started_task_id TEXT);
      CREATE TABLE check_ins (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, started_by_task TEXT,
        chain_json TEXT);
      INSERT INTO tasks (id, bot_id) VALUES ('ask', 'ada');
    `);
    const task = raw.prepare(
      "INSERT INTO tasks (id, bot_id, started_by_task, started_by_bot) VALUES (?, 'cy', ?, 'bo')",
    );
    const item = raw.prepare("INSERT INTO items (task_id, started_task_id) VALUES ('ask', ?)");
    for (let at = 0; at < orphans; at++) {
      task.run(`own-${at}`, `gone-${at}`);
      item.run(`gone-${at}`);
    }
    for (let at = orphans; at < items; at++) item.run(null);
    let reads = 0;
    const counted = new Proxy(raw, {
      get(target, key) {
        if (key !== "prepare") {
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          return new Proxy(statement, {
            get(each, name) {
              const value = Reflect.get(each, name, each) as unknown;
              if (typeof value !== "function") return value;
              return (...args: unknown[]) => {
                if (name === "get" || name === "all" || name === "iterate") reads++;
                return (value as (...given: unknown[]) => unknown).apply(each, args);
              };
            },
          });
        };
      },
    });
    fillChains74(counted);
    const chain = raw
      .prepare("SELECT chain_json FROM tasks WHERE id = ?")
      .get(`own-${orphans - 1}`);
    raw.close();
    return { reads, chain: JSON.parse(String(chain?.chain_json)) as unknown };
  };

  it("#3871 review: migration 74 reads each source once, however many tasks above were deleted", () => {
    const few = fillReads(10, 1_000);
    const many = fillReads(100, 10_000);
    expect(many.reads).toBe(few.reads);
    // The tasks, the hand-offs, the call items and the routines: one query each.
    expect(few.reads).toBe(4);
    expect(many.chain).toEqual([
      { taskId: "gone-99", botId: "bo" },
      { taskId: "ask", botId: "ada" },
    ]);
  });

  it("#3871 review: a record at schema 73, made by the real migrations, upgrades through 74 and reads its items", () => {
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
    });
    let before: { version: unknown; columns: string[] } | undefined;
    e.restart((raw) => {
      raw.exec("UPDATE tasks SET chain_json = NULL; UPDATE check_ins SET chain_json = NULL;");
      recordAt(raw, 73);
      before = {
        version: raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value,
        columns: (raw.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(
          ({ name }) => name,
        ),
      };
    });
    // As current main keeps it: 73 is the last migration, and no task keeps a chain.
    expect(before?.version).toBe("73");
    expect(before?.columns).not.toContain("chain_json");
    expect(e.record().snapshot(ada.taskId).items).toEqual([
      expect.objectContaining({ id: "call-1", asked: "Help" }),
    ]);
    expect(chainOf(e, bo.taskId)).toEqual({
      links: [{ taskId: ada.taskId, botId: "ada" }],
      unknown: false,
    });
  });

  it("#3871 review: a record from before 74 keeps its chains once migrated, and a deleted task above leaves them as they were", () => {
    const e = handoffs();
    const { ada, bo, own } = askedChain(e);
    fromBefore74(e);
    expect(chainOf(e, ada.taskId)).toEqual({ links: [], unknown: false });
    expect(chainOf(e, bo.taskId)).toEqual({
      links: [{ taskId: ada.taskId, botId: "ada" }],
      unknown: false,
    });
    const both = {
      links: [
        { taskId: bo.taskId, botId: "bo" },
        { taskId: ada.taskId, botId: "ada" },
      ],
      unknown: false,
    };
    expect(chainOf(e, own)).toEqual(both);
    expect(askedOf(e, own)).toEqual({ asked: [ada.taskId], unknown: false });
    // The task between is deleted: Bo's own task still knows Ada's call above it.
    e.commit("task.delete", { taskId: bo.taskId });
    expect(chainOf(e, own)).toEqual(both);
    e.restart();
    expect(askedOf(e, own)).toEqual({ asked: [ada.taskId], unknown: false });
  });

  it("#3871 review: a task between deleted before 74 is found again from its asker's side", () => {
    const e = handoffs();
    const { ada, bo, own } = askedChain(e);
    e.commit("task.delete", { taskId: bo.taskId });
    fromBefore74(e);
    // Bo's task is gone, but Ada's call to it is kept: the chain is whole.
    expect(chainOf(e, own)).toEqual({
      links: [
        { taskId: bo.taskId, botId: "bo" },
        { taskId: ada.taskId, botId: "ada" },
      ],
      unknown: false,
    });
    expect(askedOf(e, own)).toEqual({ asked: [ada.taskId], unknown: false });
  });

  it("#3871 review: with the asker gone too before 74, what was above can't be known, and both tools refuse", async () => {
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
    fromBefore74(e);
    expect(chainOf(e, own)).toEqual({ links: [{ taskId: bo.taskId, botId: "bo" }], unknown: true });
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

  it("#3871 review: a routine from before 74 gets its chain once migrated, and its runs keep it", () => {
    const e = handoffs();
    const { ada, bo } = askedChain(e);
    const routine = routineOf(e, bo.taskId);
    fromBefore74(e);
    e.commit("task.delete", { taskId: bo.taskId });
    expect(askedOf(e, runOf(e, routine))).toEqual({ asked: [ada.taskId], unknown: false });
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
