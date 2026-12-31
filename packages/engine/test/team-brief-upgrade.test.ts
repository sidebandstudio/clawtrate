// A brief scheduled in a team chat that an engine at schema 127 had already moved to a personal
// chat. The migration that looks for such briefs had run before the brief was made (#6627).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { CHECKIN_DECIDERS } from "../src/checkins/commands.ts";
import { createCheckInScheduler } from "../src/checkins/scheduler.ts";
import { REMOVED_KEEP_MS } from "../src/checkins/state.ts";
import { TEAM_CHAT_RECEIPT_MIGRATION, TEAM_ROUTINE_MIGRATION } from "../src/schema.ts";
import { TURN_DECIDERS } from "../src/turns/commands.ts";
import type { Decider } from "../src/types.ts";
import { openTestRecord, recordAt, recordPath, testRecord } from "./helpers.ts";

const unconfirmed = "The original team chat couldn't be confirmed, so nothing was sent.";
const botId = "bot-1";
const members = [
  { botId, role: "Collect" },
  { botId: "helper", role: "Check" },
];

/** How an engine from before a routine kept its team decided: it knew of none. */
const before = (decide: Decider): Decider => {
  return (state, command, newId) =>
    decide({ ...state, scheduledTeam: () => undefined }, command, newId);
};

function briefs() {
  const path = recordPath();
  let record = testRecord(path, {
    newId: randomUUID,
    deciders: {
      "checkin.fire": before(CHECKIN_DECIDERS["checkin.fire"]!),
      "turn.begin": before(TURN_DECIDERS["turn.begin"]!),
      "turn.end": before(TURN_DECIDERS["turn.end"]!),
    },
  });
  const db = new DatabaseSync(path);
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
           VALUES ('helper', 'Helper', 'null', 'codex', 'full', 0, 'ready')`);
  let at = Date.UTC(2026, 11, 28, 6);
  const send = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at }).receipt;
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const { error, made } = send(kind, payload);
    expect(error, kind).toBeNull();
    return made[0]!;
  };
  const teamId = ok("botTeam.create", { name: "Review", route: "open", leadBotId: botId, members });
  const brief = (taskId: string) =>
    ok("checkin.create", {
      ...{ botId, taskId, name: "Review", text: "Compare totals.", target: "one-task" },
      schedule: { kind: "cron", expression: "0 9 * * *", timeZone: "UTC" },
      ...{ purpose: "brief", reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
    });
  const get = (id: string) => record.view((state) => state.checkIn(id)!);
  const lastTurn = (taskId: string) => record.view((state) => state.lastTurn(taskId)!);
  return {
    ...{ db, send, ok, teamId, brief, get, lastTurn },
    pass: (ms: number) => (at += ms),
    /** The next time all of them come due: how many runs that sends. */
    due: (id: string) => {
      at = get(id).nextRunAt!;
      const clock = { now: () => at, after: () => () => {} };
      return createCheckInScheduler({ record, clock }).tick();
    },
    finish: (taskId: string) => {
      const turnId = lastTurn(taskId).id;
      ok("turn.begin", { turnId, subscriptionId: "codex" });
      ok("turn.end", { turnId, status: "finished" });
    },
    /** Opened by this version, from a record that `version` kept without any brief's team. */
    update: (version: number) => {
      record.close();
      db.exec("UPDATE check_ins SET team_target = NULL");
      recordAt(db, version);
      record = openTestRecord(path);
      const updated = new DatabaseSync(path);
      onTestFinished(() => updated.close());
      return updated;
    },
    restart: () => {
      record.close();
      record = openTestRecord(path);
    },
  };
}

/** Both briefs' chats are archived, and the older engine runs both in personal chats it makes. */
function moved(version: number, finished: boolean) {
  const p = briefs();
  const chat = p.ok("botTeam.chat", { teamId: p.teamId });
  p.ok("botTeam.chat", { teamId: p.teamId });
  const solo = p.ok("task.create", { botId });
  const [team, personal] = [p.brief(chat), p.brief(solo)];
  for (const taskId of [chat, solo]) p.ok("task.archive", { taskId });
  expect(p.due(team)).toBe(2);
  const replacement = p.get(team).taskId!;
  const own = p.get(personal).taskId!;
  expect([replacement, own]).not.toContain(chat);
  expect(own).not.toBe(solo);
  if (finished) for (const taskId of [replacement, own]) p.finish(taskId);
  const updated = p.update(version);
  const count = (rows: string) =>
    Number(updated.prepare(`SELECT count(*) AS n FROM ${rows}`).get()!.n);
  return { ...p, updated, count, team, personal, replacement, own };
}

function staysOnHold(version: number) {
  const p = moved(version, true);
  const messages = `messages WHERE task_id = '${p.replacement}'`;
  const [tasks, sent] = [p.count("tasks"), p.count(messages)];
  // Only the personal brief is sent, in the chat it already had.
  expect(p.due(p.team)).toBe(1);
  expect(p.get(p.personal)).toMatchObject({ enabled: true, taskId: p.own, lastStatus: "sent" });
  p.restart();
  expect(p.get(p.team)).toMatchObject({
    ...{ enabled: false, nextRunAt: null, pausedReason: "team-lost" },
    ...{ lastStatus: "failed", lastError: unconfirmed },
  });
  for (const kind of ["checkin.run", "checkin.enable"])
    expect(p.send(kind, { checkInId: p.team }).error).toBe(unconfirmed);
  expect([p.count("tasks"), p.count(messages)]).toEqual([tasks, sent]);
  // Deleting the personal chat doesn't let the brief start another one.
  p.ok("task.delete", { taskId: p.replacement });
  for (const kind of ["checkin.run", "checkin.enable"])
    expect(p.send(kind, { checkInId: p.team }).error).toBe(unconfirmed);
  expect(p.count("tasks")).toBe(tasks - 1);
}

it("#6627: a team brief already moved to a personal chat is held, and a personal one goes on", () => {
  staysOnHold(TEAM_CHAT_RECEIPT_MIGRATION);
});

it("#6627: the update from 0.2.254 holds a team brief whose archived chat was replaced", () => {
  staysOnHold(TEAM_ROUTINE_MIGRATION - 3);
});

it("#6627: a team brief's run that waits in a personal chat doesn't start after the update", () => {
  const p = moved(TEAM_CHAT_RECEIPT_MIGRATION, false);
  for (const taskId of [p.replacement, p.own])
    p.ok("turn.begin", { turnId: p.lastTurn(taskId).id, subscriptionId: "codex" });
  expect(p.lastTurn(p.replacement).status).toBe("failed");
  expect(p.lastTurn(p.own).status).toBe("running");
});

it("#6627: that waiting run stays blocked once the brief is deleted and its history is gone", () => {
  const p = moved(TEAM_CHAT_RECEIPT_MIGRATION, false);
  const waiting = [p.replacement, p.own].map((taskId) => p.lastTurn(taskId).id);
  for (const checkInId of [p.team, p.personal]) p.ok("checkin.remove", { checkInId });
  p.pass(REMOVED_KEEP_MS);
  for (const checkInId of [p.team, p.personal]) p.ok("checkin.purge", { checkInId });
  p.updated.exec("DELETE FROM events");
  for (const turnId of waiting) p.ok("turn.begin", { turnId, subscriptionId: "codex" });
  expect(p.lastTurn(p.replacement).status).toBe("failed");
  expect(p.lastTurn(p.own).status).toBe("running");
});

it("#6627: a renamed team's brief still runs, and a new lead holds it as a changed team", () => {
  const p = briefs();
  const [chat, solo] = [p.ok("botTeam.chat", { teamId: p.teamId }), p.ok("task.create", { botId })];
  const team = p.brief(chat);
  // A person can't move a brief to another chat. They make one there, and that one runs.
  expect(p.send("checkin.update", { checkInId: team, taskId: solo }).error).toBe(
    "A routine's chat is chosen when it is made.",
  );
  const personal = p.brief(solo);
  p.restart();
  p.ok("botTeam.update", { teamId: p.teamId, revision: 1, name: "New name" });
  expect(p.due(team)).toBe(2);
  expect(p.get(team).taskId).toBe(chat);
  expect(p.get(personal).taskId).toBe(solo);
  p.ok("botTeam.update", { teamId: p.teamId, revision: 2, leadBotId: "helper" });
  expect(p.send("checkin.run", { checkInId: team }).error).toBe(
    "The team or its chat changed. Check the original team chat before running this routine again.",
  );
});
