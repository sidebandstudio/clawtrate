// Who started a task, whichever bot, as the app keeps it from the engine's task row
// (`Task.startedByBot`), beside `Task.startedBy`, which stays only a task its own bot started.
// What today's readers of `startedBy` see is unchanged: the "started from" line (`starterOf`) and
// a started task's card (`startedTaskOf`).
import { startedTaskOf, type Bot, type Task } from "@clawtrate/core";
import type { ShellTask } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { starterOf } from "../../ui/src/StartedBy.tsx";
import { taskOf } from "../src/fold/shell.ts";

const row = (startedBy: unknown, botId = "ada"): ShellTask =>
  ({
    id: "t1",
    botId,
    title: "Garden",
    status: "idle",
    waitingFor: null,
    agentSessionId: null,
    agentSubscription: null,
    titleSource: "person",
    pinned: false,
    unread: false,
    archivedAt: null,
    startedBy,
    isMain: false,
    model: null,
    effort: null,
    fast: null,
    fastUnavailable: false,
    createdAt: 1,
    updatedAt: 2,
    lastSequence: 3,
    lastMessageAt: 5,
    preview: "Hi",
  }) as unknown as ShellTask;

const from = (botId: unknown, taskId = "t0") => ({ botId, taskId, depth: 1 });
const bots = [
  { id: "ada", name: "Ada" },
  { id: "pip", name: "Pip" },
] as Bot[];
const origin = { key: "t0", botId: "ada", title: "Main" } as Task;

describe("#3579: who started a task, whichever bot", () => {
  it("#3579: is absent for a task the person started", () => {
    const task = taskOf(row(null), undefined);
    expect(task).not.toHaveProperty("startedByBot");
    expect(task).not.toHaveProperty("startedBy");
  });

  it("#3579: a task row without its own starter keeps neither field", () => {
    const missing = row(null);
    Reflect.deleteProperty(missing, "startedBy");
    const inherited = Object.assign(
      Object.create({ startedBy: from("pip") }),
      missing,
    ) as ShellTask;
    for (const source of [missing, inherited, row(Object.create(from("ada")))]) {
      const task = taskOf(source, undefined);
      expect(task).not.toHaveProperty("startedByBot");
      expect(task).not.toHaveProperty("startedBy");
    }
  });

  it("#3579: names its own bot, and startedBy stays as it is", () => {
    const task = taskOf(row(from("ada")), undefined);
    expect(task.startedByBot).toBe("ada");
    expect(task.startedBy).toEqual({ botId: "ada", fromKey: "t0" });
  });

  it("#3579: names another bot, while startedBy stays absent", () => {
    const task = taskOf(row(from("pip")), undefined);
    expect(task.startedByBot).toBe("pip");
    expect(task).not.toHaveProperty("startedBy");
  });

  it("#3579: names a starter since deleted, as the row still does", () => {
    // No bot "gone" is listed; the row keeps its id.
    expect(taskOf(row(from("gone")), undefined).startedByBot).toBe("gone");
  });

  it("#3579: reads nothing from an odd value, nor from one the row only inherits", () => {
    const inherited = Object.create({ botId: "pip" }) as object;
    for (const odd of [
      "pip",
      7,
      true,
      [],
      ["pip"],
      {},
      inherited,
      from(""),
      from(7),
      from(null),
      from({ id: "pip" }),
    ])
      expect(taskOf(row(odd), undefined), JSON.stringify(odd)).not.toHaveProperty("startedByBot");
    // A string is only ever a bot's id, never a key looked up.
    expect(taskOf(row(from("__proto__")), undefined).startedByBot).toBe("__proto__");
  });

  it("#3579: the started-from line reads as today: only a task its own bot started has one", () => {
    const own = taskOf(row(from("ada")), undefined);
    const other = taskOf(row(from("pip")), undefined);
    const tasks = { ada: [origin, own] };
    expect(starterOf(own, bots, tasks)).toMatchObject({ name: "Ada", fromName: "Main" });
    expect(starterOf(other, bots, { ada: [origin, other] })).toBeNull();
    expect(starterOf(taskOf(row(null), undefined), bots, tasks)).toBeNull();
  });

  it("#3579: a started task's card finds its task as today: only by startedBy", () => {
    const own = taskOf(row(from("ada")), undefined);
    const other = taskOf(row(from("pip")), undefined);
    expect(startedTaskOf({ ada: [own] }, "t1", "t0")).toBe(own);
    expect(startedTaskOf({ ada: [other] }, "t1", "t0")).toBeNull();
  });
});
