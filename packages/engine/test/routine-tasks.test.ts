// What the task list says of routines (#3011): which routine's run made a task, and when a task
// was last active apart from routines' runs. Both read from the messages the record keeps.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ACTIVITY_SCAN_ROWS, type EngineRecord, type ShellTask } from "../src/index.ts";
import { shellTasks } from "../src/tasks/state.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";

const HOUR = 60 * 60_000;
const T0 = Date.UTC(2026, 11, 7, 9, 0);

function world() {
  const path = recordPath();
  const record: EngineRecord = testRecord(path, { newId: randomUUID });
  let commands = 0;
  const run = (kind: string, payload: Record<string, unknown>, at: number) =>
    record.commit({ id: `cmd-${++commands}`, kind, payload, at });
  const routine = (name: string, target: "new-task" | "one-task" = "new-task") => {
    const made = run(
      "checkin.create",
      {
        botId: "bot-1",
        name,
        text: "Water them.",
        schedule: { kind: "every", ms: HOUR, anchor: T0 },
        target,
      },
      T0,
    );
    return String(made.receipt.made[0]);
  };
  /** The turn a message started, begun, answered and ended. */
  const answered = (
    events: { kind: string; taskId: string | null; payload: object }[],
    at: number,
  ) => {
    const sent = events.find((event) => event.kind === "message.sent")!;
    const turnId = String((sent.payload as { startsTurn?: string }).startsTurn);
    run("turn.begin", { turnId, canSteer: false }, at);
    run("turn.message", { turnId, messageId: randomUUID(), text: "Done.", whole: true }, at + 1);
    run("turn.end", { turnId, status: "finished" }, at + 2);
    return String(sent.taskId);
  };
  const fire = (checkInId: string, at: number) =>
    answered(run("checkin.run", { checkInId }, at).events, at);
  const say = (taskId: string, at: number) =>
    answered(run("message.send", { taskId, text: "And the ferns?" }, at).events, at);
  const row = (taskId: string): ShellTask =>
    record.shell().tasks.find((task) => task.id === taskId)!;
  return { path, record, run, routine, fire, say, row };
}

describe("#3011: a routine's runs in the task list", () => {
  it("#3011: names the routine of each run's task, and still does once the routine is renamed, deleted and gone", () => {
    const e = world();
    const id = e.routine("Morning watering");
    const first = e.fire(id, T0 + 1000);
    const second = e.fire(id, T0 + 2000);
    expect(e.row(first).routine).toEqual({ id, name: "Morning watering", at: T0 + 1000 });
    expect(e.row(second).routine).toEqual({ id, name: "Morning watering", at: T0 + 2000 });
    expect(e.row(first).titleSource).toBe("routine");

    e.run("checkin.update", { checkInId: id, name: "Watering" }, T0 + 3000);
    expect(e.row(first)).toMatchObject({
      title: "Morning watering",
      routine: { name: "Watering" },
    });

    e.run("checkin.remove", { checkInId: id }, T0 + 4000);
    expect(e.row(first).routine).toMatchObject({ id, name: "Watering", deleted: true });
    const db = new DatabaseSync(e.path);
    db.prepare("DELETE FROM check_in_runs").run();
    db.prepare("DELETE FROM check_ins").run();
    db.close();
    // Its name is gone with it: the one the run began with stands in.
    expect(e.row(first).routine).toMatchObject({ id, name: "Morning watering", deleted: true });
  });

  it("#3011: a routine's run is no activity, neither its message nor the bot's reply; a person's message in it is", () => {
    const e = world();
    const id = e.routine("Morning watering");
    const task = e.fire(id, T0 + 1000);
    expect(e.row(task)).toMatchObject({ activityAt: null, lastMessageAt: T0 + 1001 });
    e.say(task, T0 + 5000);
    expect(e.row(task).activityAt).toBe(T0 + 5001);
    const own = taskIdOf(e.run("task.create", { botId: "bot-1" }, T0 + 6000));
    expect(e.row(own).activityAt).toBe(T0 + 6000);
    e.say(own, T0 + 7000);
    expect(e.row(own)).toMatchObject({ activityAt: T0 + 7001, lastMessageAt: T0 + 7001 });
    expect(e.row(own)).not.toHaveProperty("routine");
  });

  it("#3011: a task a routine keeps its runs in belongs to no routine's row, also once that routine is gone", () => {
    const e = world();
    const id = e.routine("Daily log", "one-task");
    const kept = e.fire(id, T0 + 1000);
    expect(e.row(kept)).not.toHaveProperty("routine");
    expect(e.row(kept).activityAt).toBeNull();
    expect(e.fire(id, T0 + 2000)).toBe(kept);
    e.run("checkin.remove", { checkInId: id }, T0 + 3000);
    const db = new DatabaseSync(e.path);
    db.prepare("DELETE FROM check_in_runs").run();
    db.prepare("DELETE FROM check_ins").run();
    db.close();
    expect(e.row(kept)).not.toHaveProperty("routine");
  });

  it("#3011: reads back over a bounded number of messages, and starts from the tasks, never from every message", () => {
    const e = world();
    const id = e.routine("Every few minutes", "one-task");
    const own = taskIdOf(e.run("task.create", { botId: "bot-1" }, T0 + 500));
    e.say(own, T0 + 600);
    const db = new DatabaseSync(e.path);
    const add = db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, check_in_id)
       VALUES (?, ?, 'person', 'Again', 'whole', ?, ?, ?)`,
    );
    for (let n = 0; n < ACTIVITY_SCAN_ROWS - 1; n += 1)
      add.run(`more-${n}`, own, T0 + 1000 + n, 100 + n, id);
    expect(e.row(own).activityAt).toBe(T0 + 601);
    add.run("one-more", own, T0 + 9000, 9000, id);
    // Past the bound it is never newer than it was: when the task was made.
    expect(e.row(own).activityAt).toBe(T0 + 500);

    const plans: string[] = [];
    const watched = new Proxy(db, {
      get: (target, key) =>
        key === "prepare"
          ? (sql: string) => {
              if (sql.includes("check_ins"))
                plans.push(
                  ...target
                    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .all()
                    .map((row) => String(row.detail)),
                );
              return target.prepare(sql);
            }
          : Reflect.get(target, key),
    });
    shellTasks(watched);
    expect(plans.join("\n")).toContain("SEARCH first USING INDEX");
    expect(plans.join("\n")).not.toMatch(/SCAN (first|later|check_ins)/);
    db.close();
  });
});
