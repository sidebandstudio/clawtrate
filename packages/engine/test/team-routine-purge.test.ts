import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { CHECKIN_DECIDERS } from "../src/checkins/commands.ts";
import { REMOVED_KEEP_MS } from "../src/checkins/state.ts";
import { RETRY_WEEK_MIGRATION } from "../src/schema.ts";
import { openTestRecord, recordAt, recordPath, testRecord } from "./helpers.ts";

function queued(purgedBeforeUpgrade: boolean) {
  const path = recordPath();
  let record = testRecord(path, {
    // The older engine made a replacement when it could no longer use the named chat.
    deciders: {
      "checkin.run": (state, command, newId) =>
        CHECKIN_DECIDERS["checkin.run"]!(
          { ...state, scheduledTeam: () => undefined },
          command,
          newId,
        ),
    },
  });
  const db = new DatabaseSync(path);
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
           VALUES ('helper', 'Helper', 'null', 'codex', 'full', 0, 'ready')`);
  let at = Date.UTC(2026, 10, 1);
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: String(++at), kind, payload, at });
    expect(result.receipt.error).toBeNull();
    return result.receipt.made[0]!;
  };
  const botId = "bot-1";
  const teamId = commit("botTeam.create", {
    name: "Review",
    route: "open",
    leadBotId: botId,
    members: [
      { botId, role: "Prepare" },
      { botId: "helper", role: "Check" },
    ],
  });
  const cases = ["bot", "brief", "solo", "fresh", "switched"].map((kind) => {
    const taskId =
      kind === "solo" ? commit("task.create", { botId }) : commit("botTeam.chat", { teamId });
    const fields = {
      botId,
      taskId,
      name: "Review",
      text: "Compare totals.",
      target: kind === "fresh" ? "new-task" : "one-task",
      schedule: { kind: "cron", expression: "0 0 * * *", timeZone: "UTC" },
    };
    const checkInId =
      kind === "brief"
        ? commit("checkin.create", {
            ...fields,
            purpose: "brief",
            reads: [{ kind: "tasks" }],
            deliver: { chat: true, phone: false },
          })
        : commit("checkin.schedule", fields);
    if (kind === "switched") {
      // A switch before upgrade retained the chat but sent this run to a fresh task.
      db.prepare("UPDATE check_ins SET target = 'new-task' WHERE id = ?").run(checkInId);
    }
    commit("task.delete", { taskId });
    commit("checkin.run", { checkInId });
    const run = record.view((state) => state.lastSentRun(checkInId))!;
    expect(run.taskId).not.toBe(taskId);
    expect(run.turnId).toBeTruthy();
    if (purgedBeforeUpgrade) commit("checkin.remove", { checkInId });
    return { kind, checkInId, turnId: run.turnId! };
  });
  record.close();
  db.exec("UPDATE check_ins SET team_target = NULL");
  recordAt(db, RETRY_WEEK_MIGRATION - 1);
  if (purgedBeforeUpgrade) {
    // What the old purge left behind, with the start effects still pending.
    db.exec("DELETE FROM check_in_runs; DELETE FROM check_ins");
  }
  db.close();
  record = openTestRecord(path);
  if (!purgedBeforeUpgrade) {
    for (const { checkInId } of cases) commit("checkin.remove", { checkInId });
    at += REMOVED_KEEP_MS;
    for (const { checkInId } of cases) commit("checkin.purge", { checkInId });
    at += 2 * 24 * 60 * 60 * 1000;
    expect(record.prune(at)).toBeGreaterThan(0);
    record.close();
    record = openTestRecord(path);
  }
  for (const { kind, checkInId, turnId } of cases) {
    expect(record.view((state) => state.removedCheckIn(checkInId))).toBeUndefined();
    expect(record.view((state) => state.turn(turnId)?.status)).toBe("queued");
    commit("turn.begin", { turnId });
    const turn = record.view((state) => state.turn(turnId))!;
    if (kind === "bot" || kind === "brief") {
      expect(turn.status).toBe("failed");
      expect(turn.failureMessage).toContain("The team or its chat changed");
    } else {
      expect(turn.status).toBe("running");
    }
  }
}

it("#6496: purging a migrated routine keeps its queued replacement blocked after pruning", () => {
  queued(false);
});

it("#6496: a purge before upgrade blocks a proven team replacement and lets fresh runs start", () => {
  queued(true);
});
