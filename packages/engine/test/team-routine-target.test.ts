// A schedule that names a team chat must never quietly turn into the lead working alone.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createCheckInScheduler, fireCommandId } from "../src/checkins/scheduler.ts";
import { openRecord } from "../src/record.ts";
import { RETRY_WEEK_MIGRATION, TEAM_CHAT_RECEIPT_MIGRATION } from "../src/schema.ts";
import {
  addPerson,
  BEFORE_RETRY_WEEK,
  BEFORE_TEAM_CHAT_RECEIPT,
  recordPath,
  testRecord,
} from "./helpers.ts";

const lead = { botId: "bot-1", role: "Collect" };
const checker = { botId: "checker", role: "Private checker assignment" };
const other = { botId: "other", role: "Compare" };
const changed =
  "The team or its chat changed. Check the original team chat before running this routine again.";

function scheduled(twoHelpers = false) {
  const path = recordPath();
  let record = testRecord(path, { newId: randomUUID });
  let at = Date.UTC(2026, 11, 27, 15);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["checker", "other"]) {
    db.prepare(
      "INSERT INTO bots(id,name,picture_json,agent,permissions,created_at,status) VALUES (?,?,'null','codex','full',0,'ready')",
    ).run(id, id);
  }
  const send = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ kind, payload, at: ++at, id: randomUUID() }).receipt;
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = send(kind, payload);
    expect(result.error).toBeNull();
    return result.made[0]!;
  };
  const botId = lead.botId;
  const teamId = ok("botTeam.create", {
    name: "Review",
    route: "open",
    leadBotId: botId,
    members: twoHelpers ? [lead, checker, other] : [lead, checker],
  });
  const taskId = ok("botTeam.chat", { teamId });
  const second = ok("botTeam.chat", { teamId });
  const schedule = {
    botId,
    name: "Review",
    text: "Check totals.",
    target: "one-task",
    schedule: { kind: "every", ms: 3_600_000, anchor: at },
  };
  ok("checkin.schedule", { ...schedule, taskId });
  const checkInId = String(db.prepare("SELECT id FROM check_ins").get()!.id);
  const get = () => record.view((state) => state.checkIn(checkInId)!);
  const tick = () =>
    createCheckInScheduler({ record, clock: { now: () => at, after: () => () => {} } }).tick();
  const restart = (legacy: boolean | "beforeIndex" = false) => {
    record.close();
    if (legacy) {
      db.exec(legacy === "beforeIndex" ? BEFORE_TEAM_CHAT_RECEIPT : BEFORE_RETRY_WEEK);
      db.prepare("UPDATE meta SET value=? WHERE key IN ('schema_version','opened_for_schema')").run(
        String((legacy === "beforeIndex" ? TEAM_CHAT_RECEIPT_MIGRATION : RETRY_WEEK_MIGRATION) - 1),
      );
    }
    record = openRecord(path);
    const opened = record;
    onTestFinished(() => opened.close());
  };
  const run = (kind: string, fields: Record<string, unknown> = {}) =>
    send(kind, { checkInId, ...fields });
  const update = (patch: Record<string, unknown>) =>
    ok("botTeam.update", { teamId, revision: 1, ...patch });
  const read = (kind: string) => record.readers()[kind]!({ checkInId, limit: 10 });
  return {
    db,
    send,
    ok,
    run,
    get,
    read,
    update,
    restart,
    teamId,
    taskId,
    second,
    checkInId,
    schedule,
    removeHelper: () =>
      ok("bot.settle", { botId: checker.botId, work: "remove", ok: true, entry: "checker-1" }),
    restoreHelper: () => ok("bot.settle", { botId: checker.botId, work: "restore", ok: true }),
    tick,
    advanceTo: (time: number) => {
      at = time;
    },
    deleting: (page = {}) =>
      record.readers()["checkins.list"]!({
        botId: checker.botId,
        forDelete: true,
        limit: 10,
        ...page,
      }),
    saved: (id: string) => record.view((state) => state.checkIn(id)!),
    decideAgain: (slot: number) =>
      record.commit({
        kind: "checkin.fire",
        id: fireCommandId(checkInId, slot),
        payload: { checkInId, slot },
        at: ++at,
      }),
    due: () => {
      at = get().nextRunAt!;
      return [tick(), tick()];
    },
    last: () => record.snapshot(taskId).turns.at(-1),
    work: () =>
      ["tasks", "messages", "turns", "effects"].map(
        (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n,
      ),
    count: () => Number(db.prepare("SELECT COUNT(*) AS n FROM tasks").get()!.n),
  };
}

it.each(["archive", "remove", "role", "replace", "lead", "route", "goal", "delete"])(
  "#6496: %s holds the original team's schedule without posting in a same-title chat",
  (change) => {
    const p = scheduled();
    const { taskId, teamId } = p;
    if (change === "archive" || change === "delete") p.ok("task." + change, { taskId });
    if (change === "remove") p.ok("botTeam.remove", { teamId });
    if (change === "role") p.update({ members: [lead, { ...checker, role: "Draft" }] });
    if (change === "replace") p.update({ members: [lead, other] });
    if (change === "lead") p.update({ leadBotId: checker.botId });
    if (change === "route") p.update({ route: "lead" });
    if (change === "goal") p.update({ goal: "New instructions" });
    const reason =
      change === "delete"
        ? "The original team chat is gone. Make a new routine in the team chat you want."
        : changed;
    const tasks = p.count();
    const slot = p.get().nextRunAt!;
    p.restart();
    expect(p.run("checkin.run").error).toBe(reason);
    expect(p.run("checkin.update", { text: "New text" }).error).toBe(reason);
    expect(p.due()).toEqual([0, 0]);
    const held = {
      enabled: false,
      pausedReason: change === "delete" ? "team-lost" : "team",
      nextRunAt: null,
      taskId,
      lastStatus: "failed",
      lastError: reason,
    };
    expect(p.get()).toMatchObject(held);
    p.restart();
    expect(p.read("checkin.get")).toMatchObject({ value: held });
    expect(p.decideAgain(slot).committed).toBe(false);
    // Removing it one millisecond after scheduling left one millisecond of Undo at the
    // due time. By the next command it is too late, but the receipt still says what happened.
    expect(p.run("checkin.enable").error).toBe(
      change === "remove"
        ? "The original team can no longer be restored. Make a new routine in the team chat you want."
        : reason,
    );
    expect(p.count()).toBe(tasks);
    expect(p.db.prepare("SELECT COUNT(*) AS n FROM turns").get()!.n).toBe(0);
    const failed = { status: "failed", reason, taskId: null, turnId: null, turn: null };
    for (const kind of ["checkin.runs", "checkins.runs"])
      expect(p.read(kind)).toMatchObject({ value: { runs: [failed] } });
    for (const kind of ["checkin.get", "checkins.list", "checkin.runs", "checkins.runs"]) {
      const row = JSON.stringify(p.read(kind));
      expect(row).not.toContain(checker.role);
      expect(row).not.toContain(teamId);
    }
  },
);

it("#8103: picking the same helpers in another order keeps the original scheduled chat", () => {
  const p = scheduled(true);
  p.update({ members: [lead, other, checker] });
  p.restart();
  expect(p.due()).toEqual([1, 0]);
  expect(p.get().taskId).toBe(p.taskId);
  expect(p.last()?.status).toBe("queued");
});

it("#8103: a reordered team still has to restore every job before Run now", () => {
  const p = scheduled(true);
  p.update({ members: [lead, { ...other, role: checker.role }, { ...checker, role: other.role }] });
  expect(p.due()).toEqual([0, 0]);
  expect(p.run("checkin.run").status).toBe("refused");
  p.update({ revision: 2, members: [lead, other, checker] });
  expect(p.run("checkin.run").status).toBe("accepted");
  expect(p.last()?.status).toBe("queued");
  expect(p.get().enabled).toBe(false);
});

it("#6496: a name-only edit keeps the same team chat and one run after restart", () => {
  const p = scheduled();
  p.update({ name: "New name" });
  p.db.prepare("UPDATE bots SET name = ? WHERE id = ?").run("New label", checker.botId);
  p.restart();
  expect(p.due()).toEqual([1, 0]);
  expect(p.get().taskId).toBe(p.taskId);
  expect(p.last()?.status).toBe("queued");
  expect(p.run("checkin.update", { target: "new-task" }).status).toBe("refused");
});

it("#6496: restoring the original chat lets a person resume, without running a missed slot", () => {
  const p = scheduled();
  p.ok("task.archive", { taskId: p.taskId });
  expect(p.due()).toEqual([0, 0]);
  p.ok("task.restore", { taskId: p.taskId });
  expect(p.run("checkin.update", { name: "Updated" }).status).toBe("accepted");
  expect(p.get()).toMatchObject({ enabled: false, pausedReason: "team", lastError: changed });
  expect(p.run("checkin.enable").status).toBe("accepted");
  expect(p.get().pausedReason).toBeNull();
  expect(p.last()).toBeUndefined();
  expect(p.due()).toEqual([1, 0]);
});

it.each(["intact", "roster changed", "archived", "deleted", "old fallback", "role changed"])(
  "#6496: upgrade protects a historical team schedule (%s) and keeps an ordinary routine independent",
  (kind) => {
    const p = scheduled();
    const ordinary = p.ok("checkin.create", p.schedule);
    if (kind === "roster changed") p.update({ members: [lead, other] });
    if (kind === "role changed") p.update({ members: [lead, { ...checker, role: "Draft" }] });
    if (kind === "deleted") p.ok("task.delete", { taskId: p.taskId });
    if (kind === "old fallback")
      p.db.prepare("UPDATE check_ins SET task_id=? WHERE id=?").run(p.second, p.checkInId);
    if (kind === "archived") p.ok("task.archive", { taskId: p.taskId });
    p.restart(true);
    if (kind === "intact") {
      expect(p.run("checkin.run").status).toBe("accepted");
      expect(p.last()?.status).toBe("queued");
      p.update({ route: "lead" });
    }
    expect(p.run("checkin.run").status).toBe("refused");
    if (
      kind === "deleted" ||
      kind === "old fallback" ||
      kind === "roster changed" ||
      kind === "role changed"
    ) {
      expect(p.run("checkin.enable").error).toBe(
        "The original team chat couldn't be confirmed, so nothing was sent.",
      );
    }
    const before = p.count();
    expect(p.send("checkin.run", { checkInId: ordinary }).status).toBe("accepted");
    expect(p.count()).toBe(before + 1);
  },
);

it.each(["team", "team-lost"])(
  "#6496: a client cannot supply a %s hold on create, edit or pause",
  (pausedReason) => {
    const p = scheduled();
    const fields = { pausedReason, teamHold: pausedReason, teamTarget: "unconfirmed" };
    const checkInId = p.ok("checkin.create", { ...p.schedule, ...fields });
    const pause = (kind: string, extra: Record<string, unknown> = {}) =>
      p.send(kind, { checkInId, ...fields, ...extra });
    expect(pause("checkin.update", { text: "Edited" }).status).toBe("accepted");
    expect(pause("checkin.disable").status).toBe("accepted");
    const held = () =>
      p.db
        .prepare("SELECT paused_reason,team_hold,team_target FROM check_ins WHERE id=?")
        .get(checkInId);
    expect(held()).toMatchObject({ paused_reason: "person", team_hold: null, team_target: null });
    expect(pause("checkin.enable").status).toBe("accepted");
    expect(pause("checkin.disable", { pausedReason: "imported" }).status).toBe("accepted");
    expect(held()).toMatchObject({ paused_reason: "imported", team_hold: null, team_target: null });
  },
);

it("#6496: a held team survives removing a teammate, deleting and restoring the routine and restarting", () => {
  const p = scheduled();
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  p.update({ members: [lead, other] });
  p.ok("task.restore", { taskId: p.taskId });
  p.ok("checkin.remove", { checkInId: p.checkInId });
  p.ok("checkin.restore", { checkInId: p.checkInId });
  p.restart();
  expect(p.run("checkin.enable").error).toBe(changed);
  expect(p.run("checkin.run").error).toBe(changed);
  expect(p.get()).toMatchObject({ enabled: false, pausedReason: "team", lastError: changed });
});

it("#6496: Run now after restoring the original chat leaves the schedule paused without catching up", () => {
  const p = scheduled();
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  p.ok("task.restore", { taskId: p.taskId });
  expect(p.run("checkin.run").status).toBe("accepted");
  expect(p.get()).toMatchObject({
    enabled: false,
    nextRunAt: null,
    pausedReason: "person",
    taskId: p.taskId,
    lastStatus: "sent",
    lastError: null,
  });
  expect(p.last()?.status).toBe("queued");
});

it.each(["owner", "computer", "access"])(
  "#6496: a change to %s prevents work before a lead can send anything",
  (change) => {
    const p = scheduled();
    if (change === "owner") {
      addPerson(p.db, "new-manager", "manager");
      p.db.prepare("UPDATE tasks SET person_id=? WHERE id=?").run("new-manager", p.taskId);
    }
    if (change === "computer")
      p.db.prepare("UPDATE bots SET works_on=? WHERE id=?").run("another", checker.botId);
    if (change === "access")
      p.db
        .prepare("UPDATE bots SET closed_to_json=? WHERE id=?")
        .run(JSON.stringify([lead.botId]), checker.botId);
    expect(p.run("checkin.run").error).toBe(changed);
    expect(p.due()).toEqual([0, 0]);
    expect(p.get().pausedReason).toBe("team");
  },
);

it("#6496: a brief naming a team chat is held and an explicit new-task routine stays independent on upgrade", () => {
  const p = scheduled();
  const id = p.ok("checkin.create", {
    ...p.schedule,
    taskId: p.second,
    purpose: "brief",
    reads: [{ kind: "tasks" }],
    deliver: { chat: true, phone: false },
  });
  p.ok("checkin.schedule", { ...p.schedule, target: "new-task", taskId: p.taskId });
  const separate = p.db.prepare("SELECT id FROM check_ins WHERE target='new-task'").get()!.id;
  p.restart(true);
  p.update({ members: [lead, other] });
  expect(p.send("checkin.run", { checkInId: id }).error).toBe(changed);
  expect(p.send("checkin.run", { checkInId: separate }).status).toBe("accepted");
});

it.each(["removed", "demoted"])(
  "#6496: an upgraded manager's chat and routine stay together when the manager is %s",
  (action) => {
    const p = scheduled();
    addPerson(p.db, "manager", "manager");
    p.db.prepare("UPDATE tasks SET person_id=? WHERE id=?").run("manager", p.taskId);
    p.db
      .prepare("UPDATE check_ins SET person_id=?, allowed='manage' WHERE id=?")
      .run("manager", p.checkInId);
    p.restart(true);
    expect(p.run("checkin.disable").status).toBe("accepted");
    expect(p.run("checkin.enable").status).toBe("accepted");
    if (action === "demoted") p.ok("person.role.set", { personId: "manager", role: "member" });
    else p.ok("person.remove", { personId: "manager" });
    p.restart();
    expect(p.run("checkin.run").error).toBe(changed);
    expect(p.run("checkin.enable").error).toBe(changed);
    expect(p.last()).toBeUndefined();
  },
);

it("#6496: a bot's ordinary single-chat routine survives the upgrade and still replaces a missing solo chat", () => {
  const p = scheduled();
  const taskId = p.ok("task.create", { botId: lead.botId, title: "Review" });
  p.ok("checkin.schedule", { ...p.schedule, taskId });
  const id = String(p.db.prepare("SELECT id FROM check_ins WHERE task_id=?").get(taskId)!.id);
  p.ok("task.delete", { taskId });
  p.restart(true);
  expect(p.send("checkin.run", { checkInId: id }).status).toBe("accepted");
  expect(p.saved(id).taskId).not.toBe(taskId);
  expect(p.saved(id).taskId).not.toBe(p.taskId);
  expect(p.saved(id).lastStatus).toBe("sent");
});

it("#6496: an old brief that already fell back to a solo chat stays off on upgrade", () => {
  const p = scheduled();
  const id = p.ok("checkin.create", {
    ...p.schedule,
    taskId: p.second,
    purpose: "brief",
    reads: [{ kind: "tasks" }],
    deliver: { chat: true, phone: false },
  });
  const taskId = p.ok("task.create", { botId: lead.botId, title: "Review" });
  p.ok("task.delete", { taskId: p.second });
  p.db.prepare("UPDATE check_ins SET task_id=? WHERE id=?").run(taskId, id);
  p.restart(true);
  expect(p.send("checkin.run", { checkInId: id }).error).toBe(
    "The original team chat couldn't be confirmed, so nothing was sent.",
  );
  expect(p.db.prepare("SELECT count(*) AS n FROM turns").get()!.n).toBe(0);
});

it("#6496: a removed team beyond Undo requires a new routine even before the team rows are purged", () => {
  const p = scheduled();
  p.ok("botTeam.remove", { teamId: p.teamId });
  p.db.prepare("UPDATE bot_teams SET removed_at=removed_at-3600000 WHERE id=?").run(p.teamId);
  p.due();
  expect(p.get()).toMatchObject({
    enabled: false,
    pausedReason: "team-lost",
    lastError:
      "The original team can no longer be restored. Make a new routine in the team chat you want.",
  });
});

it("#6496: an older schedule never adopts a revised team goal during migration", () => {
  const p = scheduled();
  p.update({ goal: "Another purpose" });
  p.restart(true);
  expect(p.run("checkin.run").status).toBe("refused");
  expect(p.last()).toBeUndefined();
});

it("#6496: a rename before upgrade preserves an intact team even when its name is the only edit", () => {
  const p = scheduled();
  p.update({ name: "Another label" });
  p.restart(true);
  expect(p.run("checkin.run").status).toBe("accepted");
  expect(p.last()?.status).toBe("queued");
});

const unconfirmed = "The original team chat couldn't be confirmed, so nothing was sent.";

function retained(target: "new-task" | "one-task") {
  const p = scheduled();
  // Before team destinations, switching to a new task each run kept the old task id.
  p.db.prepare("UPDATE check_ins SET target='new-task' WHERE id=?").run(p.checkInId);
  p.ok("task.archive", { taskId: p.taskId });
  p.ok("bot.update", { botId: checker.botId, closedTo: [lead.botId] });
  p.restart(true);
  expect(p.get()).toMatchObject({ target: "new-task", taskId: p.taskId });
  const row = p.db.prepare("SELECT team_target FROM check_ins WHERE id=?").get(p.checkInId);
  expect(row?.team_target).toBeNull();
  // An earlier engine could already have accepted the switch back without saving a destination.
  if (target === "one-task")
    p.db.prepare("UPDATE check_ins SET target='one-task' WHERE id=?").run(p.checkInId);
  return p;
}

it("#6496: an edit cannot revive a team chat retained by an old new-task routine", () => {
  const p = retained("new-task");
  const before = p.work();
  expect(p.run("checkin.update", { target: "one-task" }).status).toBe("refused");
  expect(p.get()).toMatchObject({ target: "new-task", taskId: p.taskId });
  expect(p.work()).toEqual(before);
  const tasks = p.count();
  expect(p.due()).toEqual([1, 0]);
  expect(p.count()).toBe(tasks + 1);
  expect(p.last()).toBeUndefined();
});

it("#6496: Run now refuses an unconfirmed team chat without starting work elsewhere", () => {
  const p = retained("one-task");
  const before = p.work();
  expect(p.run("checkin.run", {})).toMatchObject({ status: "refused", error: unconfirmed });
  expect(p.read("checkin.runs")).toMatchObject({ value: { runs: [] } });
  expect(p.work()).toEqual(before);
});

it("#6496: a due routine with an unconfirmed team chat pauses without a solo fallback", () => {
  const p = retained("one-task");
  const before = p.work();
  expect(p.due()).toEqual([0, 0]);
  expect(p.get()).toMatchObject({
    enabled: false,
    nextRunAt: null,
    pausedReason: "team-lost",
    taskId: p.taskId,
  });
  const failed = { status: "failed", reason: unconfirmed, taskId: null, turnId: null };
  expect(p.read("checkin.runs")).toMatchObject({ value: { runs: [failed] } });
  expect(p.work()).toEqual(before);
});

it("#6496: a queued team run without its saved destination fails before starting", () => {
  const p = scheduled();
  p.ok("checkin.run", { checkInId: p.checkInId });
  const turnId = p.last()!.id;
  p.db.prepare("UPDATE check_ins SET team_target=NULL WHERE id=?").run(p.checkInId);
  p.restart();
  expect(p.last()?.status).toBe("queued");
  const before = p.work();
  p.ok("turn.begin", { turnId, subscriptionId: "codex" });
  expect(p.last()).toMatchObject({
    id: turnId,
    status: "failed",
    startedAt: null,
    failureMessage: unconfirmed,
  });
  expect(p.work()).toEqual(before);
});

it("#6496: a same-name team chat and a solo routine keep their own destinations", () => {
  const p = scheduled();
  const solo = p.ok("task.create", { botId: lead.botId, title: "Review" });
  for (const taskId of [p.second, solo]) p.ok("checkin.schedule", { ...p.schedule, taskId });
  p.ok("task.archive", { taskId: p.taskId });
  p.restart(true);
  expect(p.run("checkin.run").error).toBe(changed);
  for (const taskId of [p.second, solo]) {
    const checkInId = p.db.prepare("SELECT id FROM check_ins WHERE task_id=?").get(taskId)!.id;
    p.ok("checkin.run", { checkInId });
  }
  const turns = p.db.prepare("SELECT task_id FROM turns ORDER BY rowid").all();
  expect(turns).toEqual([{ task_id: p.second }, { task_id: solo }]);
});

it("#6496: the upgrade finds a removed team chat by receipt without changing the routine", () => {
  const p = retained("one-task");
  p.db.prepare("DELETE FROM bot_team_chats WHERE task_id = ?").run(p.taskId);
  const saved = () => p.db.prepare("SELECT * FROM check_ins WHERE id = ?").get(p.checkInId);
  const before = saved();
  p.restart("beforeIndex");
  expect(saved()).toEqual(before);
  const sql = `SELECT 1 FROM receipts WHERE kind = 'botTeam.chat' AND status = 'accepted'
    AND json_extract(made_json,'$[0]') = ? LIMIT 1`;
  const plan = p.db.prepare("EXPLAIN QUERY PLAN " + sql).all(p.taskId);
  expect(
    plan.some(({ detail }) =>
      String(detail).includes("SEARCH receipts USING INDEX receipts_by_team_chat"),
    ),
  ).toBe(true);
  expect(p.run("checkin.run")).toMatchObject({ status: "refused", error: unconfirmed });
  expect(p.last()).toBeUndefined();
});

it("#6496: a fresh-task schedule switched before its first run stays personal through upgrade and Run now", () => {
  const p = scheduled();
  p.ok("checkin.schedule", { ...p.schedule, target: "new-task", taskId: p.taskId });
  const checkInId = String(
    p.db.prepare("SELECT id FROM check_ins WHERE target='new-task'").get()!.id,
  );
  p.ok("checkin.update", { checkInId, target: "one-task" });
  expect(p.saved(checkInId).taskId).toBeNull();
  p.restart(true);
  p.update({ members: [lead, other] });
  expect(p.send("checkin.run", { checkInId }).status).toBe("accepted");
  const task = p.saved(checkInId).taskId;
  expect(task).toBeTruthy();
  expect(task).not.toBe(p.taskId);
  expect(p.db.prepare("SELECT 1 FROM bot_team_chats WHERE task_id=?").get(task!)).toBeUndefined();
});

it("#6496: restoring an opening role after scheduling leaves Run now blocked on upgrade", () => {
  const p = scheduled();
  p.update({ members: [lead, { ...checker, role: "Draft" }] });
  p.ok("checkin.schedule", { ...p.schedule, taskId: p.second });
  const checkInId = String(
    p.db.prepare("SELECT id FROM check_ins WHERE task_id=?").get(p.second)!.id,
  );
  p.ok("botTeam.update", { teamId: p.teamId, revision: 2, members: [lead, checker] });
  p.restart(true);
  expect(p.send("checkin.run", { checkInId }).error).toBe(unconfirmed);
  expect(p.db.prepare("SELECT count(*) AS n FROM turns").get()).toEqual({ n: 0 });
});

it("#6783: a helper's return after restart schedules only the next run in the original team chat and never revives waiting work", () => {
  const p = scheduled();
  const due = p.get().nextRunAt;
  p.ok("checkin.run", { checkInId: p.checkInId });
  expect(p.last()?.status).toBe("queued");
  p.removeHelper();
  expect(p.get()).toMatchObject({ enabled: false, pausedReason: "team", nextRunAt: null });
  expect(p.last()?.status).toBe("failed");
  p.restart();
  p.restoreHelper();
  expect(p.get()).toMatchObject({ enabled: true, pausedReason: null, nextRunAt: due });
  expect(p.last()?.status).toBe("failed");
  expect(p.due()).toEqual([1, 0]);
  expect(p.get().taskId).toBe(p.taskId);
  expect(p.last()?.status).toBe("queued");
});

it.each(["gone", "archived", "on a different team"])(
  "#6783: Undo after the original chat is %s leaves the report off",
  (change) => {
    const p = scheduled();
    p.removeHelper();
    if (change === "on a different team") p.update({ members: [lead, other] });
    else p.ok(change === "gone" ? "task.delete" : "task.archive", { taskId: p.taskId });
    p.restart();
    p.restoreHelper();
    expect(p.get()).toMatchObject({
      enabled: false,
      pausedReason: change === "gone" ? "team-lost" : "team",
      nextRunAt: null,
    });
    if (change === "gone") expect(p.run("checkin.run").status).toBe("refused");
    expect(p.count()).toBe(change === "gone" ? 1 : 2);
  },
);

it.each(["paused", "held", "unconfirmed", "missing"])(
  "#6783: a report already %s stays out of the helper's deletion and Undo",
  (why) => {
    const p = scheduled();
    if (why === "paused") p.ok("checkin.disable", { checkInId: p.checkInId });
    if (why === "held") {
      p.ok("task.archive", { taskId: p.taskId });
      p.due();
      p.ok("task.restore", { taskId: p.taskId });
    }
    if (why === "unconfirmed")
      p.db.prepare("UPDATE check_ins SET team_target = 'unconfirmed'").run();
    if (why === "missing") p.ok("task.delete", { taskId: p.taskId });
    const before = p.get();
    expect(p.deleting()).toMatchObject({ value: { checkIns: [] } });
    p.removeHelper();
    expect(p.get()).toEqual(before);
    p.restoreHelper();
    expect(p.get()).toEqual(before);
  },
);

it("#6783: Pause pressed while the helper is gone lasts through every Undo, until the person resumes", () => {
  const p = scheduled();
  const due = p.get().nextRunAt;
  const off = { enabled: false, pausedReason: "team", nextRunAt: null };
  p.removeHelper();
  // From a window that still shows it on.
  expect(p.run("checkin.disable")).toMatchObject({ status: "accepted", error: null });
  expect(p.get()).toMatchObject(off);
  p.restart();
  p.restoreHelper();
  expect(p.get()).toMatchObject(off);
  p.removeHelper();
  p.restoreHelper();
  expect(p.get()).toMatchObject(off);
  expect(p.last()).toBeUndefined();
  expect(p.run("checkin.enable").status).toBe("accepted");
  expect(p.get()).toMatchObject({ enabled: true, pausedReason: null, nextRunAt: due });
});

it("#6783: Pause leaves an unrelated team hold and its change id alone", () => {
  const p = scheduled();
  p.ok("task.archive", { taskId: p.taskId });
  expect(p.due()).toEqual([0, 0]);
  const held = p.get();
  expect(held.pausedReason).toBe("team");
  expect(p.run("checkin.disable").made).toEqual([]);
  expect(p.get()).toEqual(held);
});

it.each(["Pause", "an outdated Undo"])(
  "#6783: with two helpers gone, %s determines whether the next slot runs after both return",
  (action) => {
    const p = scheduled(true);
    const due = p.get().nextRunAt!;
    p.removeHelper();
    p.ok("bot.settle", { botId: other.botId, work: "remove", ok: true, entry: "other-1" });
    const pause = action === "Pause";
    const result = p.run("checkin.disable", pause ? {} : { ifChange: "old-resume" });
    expect(result.status).toBe("accepted");
    p.restart();
    p.ok("bot.settle", { botId: other.botId, work: "restore", ok: true });
    expect(p.get()).toMatchObject({ enabled: false, nextRunAt: null });
    p.restoreHelper();
    p.advanceTo(due);
    expect(p.tick()).toBe(pause ? 0 : 1);
    expect(p.tick()).toBe(0);
    if (pause) {
      expect(p.get()).toMatchObject({ enabled: false, nextRunAt: null });
      expect(p.read("checkin.runs")).toMatchObject({ value: { runs: [] } });
      expect(p.last()).toBeUndefined();
    } else {
      expect(p.last()?.status).toBe("queued");
    }
  },
);

it("#6783: a one-time team report due during the deletion stays off after Undo", () => {
  const p = scheduled();
  const at = p.get().nextRunAt!;
  p.ok("checkin.update", { checkInId: p.checkInId, schedule: { kind: "once", at } });
  p.removeHelper();
  p.advanceTo(at);
  p.restoreHelper();
  expect(p.get()).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: null });
  expect(p.read("checkin.runs")).toMatchObject({ value: { runs: [] } });
});

it("#6783: a page of blocked chats still leads to the next report that will pause", () => {
  const p = scheduled();
  p.ok("task.archive", { taskId: p.taskId });
  p.ok("checkin.schedule", { ...p.schedule, taskId: p.second });
  const page = p.deleting({ limit: 1 });
  expect(page).toMatchObject({ value: { checkIns: [], next: { id: p.checkInId } } });
  if (!("value" in page)) throw new Error(page.refused);
  const { next } = page.value as { next: unknown };
  expect(p.deleting({ limit: 1, after: next })).toMatchObject({
    value: { checkIns: [{ taskId: p.second }], next: null },
  });
});
