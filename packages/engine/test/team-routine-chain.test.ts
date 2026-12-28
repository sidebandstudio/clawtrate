import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { BOT_PROJECTORS } from "../src/bots/record.ts";
import { scheduledTeamOf } from "../src/checkins/team-target.ts";
import { EngineRecord } from "../src/record.ts";
import { openDatabase } from "../src/schema.ts";
import { TASK_PROJECTORS } from "../src/tasks/state.ts";
import { askId } from "../src/tools/tool.ts";
import type { Payload } from "../src/types.ts";

const HOUR = 3_600_000;

// The old deletion projectors dropped the handoff without saving its routine.
// `writes`: the first helper also writes to a task of its own, whose run then waits; "steered", once
// a person's words were given to its run.
function chain(
  source: "routine" | "person" | "steered" | "personal steer",
  retry: boolean,
  writes: boolean | "steered" = false,
) {
  const db = openDatabase(":memory:");
  let record = new EngineRecord(db, {
    projectors: {
      "task.deleted": TASK_PROJECTORS["task.deleted"]!,
      "bot.purged": BOT_PROJECTORS["bot.purged"]!,
    },
  });
  onTestFinished(() => record.close());
  const members = ["finch", "poppy", "river"].map((botId) => ({ botId, role: "Review" }));
  for (const { botId } of members)
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(botId, botId);
  let at = Date.UTC(2026, 11, 28);
  function ok(kind: string, payload: Payload, id: string = randomUUID()) {
    const result = record.commit({ id, kind, payload, at: ++at });
    expect(result.receipt.status, kind).toBe("accepted");
    return result.receipt.made[0]!;
  }
  const turn = (taskId: string) => record.view((state) => state.lastTurn(taskId)!);
  const begin = (taskId: string) =>
    ok("turn.begin", { turnId: turn(taskId).id, subscriptionId: "codex", canSteer: true });
  const end = (taskId: string) => ok("turn.end", { turnId: turn(taskId).id, status: "finished" });
  const ask = (taskId: string, botId: string, helper: string) => {
    const startedBy = { taskId, botId, turnId: turn(taskId).id, tool: "message_bot" };
    return ok("task.start", { botId: helper, text: "Check this.", startedBy });
  };
  /** The bot of `middle` writes to a task of its own, from its running turn there. */
  const write = (own: string) => {
    const from = { taskId: middle, turnId: turn(middle).id };
    const id = askId("message_task", from.turnId, { taskId: own }, 1);
    ok("task.write", { botId: "poppy", taskId: own, text: "Now sort it.", from }, id);
    return turn(own).id;
  };
  const team = { name: "Invoices", leadBotId: "finch", route: "open", members };
  const teamId = ok("botTeam.create", team);
  const chat = ok("botTeam.chat", { teamId });
  const checkInId = ok("checkin.schedule", {
    botId: "finch",
    taskId: chat,
    name: "Review",
    text: "Check the receipts.",
    target: "one-task",
    schedule: { kind: "every", ms: HOUR, anchor: 0 },
  });
  ok("checkin.run", { checkInId });
  begin(chat);
  if (source === "person" || source === "personal steer") {
    end(chat);
    ok("message.send", { taskId: chat, text: "A different request." });
    begin(chat);
  }
  if (source === "steered" || source === "personal steer") {
    const messageId = ok("message.send", { taskId: chat, text: "Also sort by date." });
    ok("message.hand", { messageId });
  }
  const middle = ask(chat, "finch", "poppy");
  begin(middle);
  const leaf = ask(middle, "poppy", "river");
  let [own, written] = ["", ""];
  if (writes) {
    own = ok("task.start", {
      ...{ botId: "poppy", text: "Sort it.", title: "Sorting" },
      startedBy: { taskId: middle, botId: "poppy", turnId: turn(middle).id, tool: "start_task" },
    });
    begin(own);
    end(own);
    if (writes === "steered") {
      const messageId = ok("message.send", { taskId: middle, text: "Also by size." });
      ok("message.hand", { messageId });
    }
    written = write(own);
  }
  const first = turn(leaf).id;
  if (retry) {
    begin(leaf);
    ok("turn.end", {
      turnId: first,
      status: "failed",
      failureKind: "usage-limit",
      resetsAt: at + HOUR,
    });
  }
  end(middle);
  end(chat);
  if (retry) {
    ok("turn.retry.schedule", { turnId: first });
    at += HOUR;
    ok("turn.retry", { turnId: first });
    expect(turn(leaf).retryOf).toBe(first);
  }
  const queued = turn(leaf).id;
  const origin = () => record.view((state) => scheduledTeamOf(state, queued));
  const removeTeam = () => {
    const other = ok("botTeam.create", { ...team, name: "Other" });
    ok("botTeam.remove", { teamId });
    at += HOUR + 1;
    ok("botTeam.remove", { teamId: other });
  };
  const purgeRoutine = (deleteChat: boolean) => {
    ok("checkin.remove", { checkInId });
    at += HOUR + 1;
    ok("checkin.purge", { checkInId });
    if (deleteChat) ok("task.delete", { taskId: chat });
    at += 48 * HOUR;
    record.prune(at);
  };
  return {
    db,
    ok,
    turn,
    begin,
    origin,
    removeTeam,
    purgeRoutine,
    upgrade: () => {
      record = new EngineRecord(db, {});
    },
    teamId,
    chat,
    checkInId,
    middle,
    leaf,
    own,
    written,
    write,
    /** As a message an engine from before first messages wrote. */
    forgetFirst: () =>
      db.prepare("UPDATE messages SET first_message_id = NULL WHERE task_id = ?").run(own),
    originOf: (turnId: string) => record.view((state) => scheduledTeamOf(state, turnId)),
  };
}

it.each(["first run", "retry", "retry after bot purge", "retry after chat deletion"])(
  "#6496: a removed team's routine cannot reach a second helper after the first was deleted before upgrade (%s)",
  (kind) => {
    const e = chain("routine", kind !== "first run");
    e.removeTeam();
    if (kind === "retry after bot purge") {
      for (const work of ["remove", "purge"]) {
        e.ok("bot." + work, { botId: "poppy" });
        e.ok("bot.settle", { botId: "poppy", work, ok: true });
      }
    } else e.ok("task.delete", { taskId: e.middle });
    if (kind === "retry after chat deletion") e.purgeRoutine(true);
    expect(e.turn(e.leaf).status).toBe("queued");
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe("failed");
    expect(e.turn(e.leaf).startedAt).toBe(null);
    expect(e.origin()?.taskId).toBe(e.chat);
    e.ok("message.send", { taskId: e.leaf, text: "A separate request." });
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe("running");
  },
);

it.each(["routine", "steered"] as const)(
  "#6496: a second helper can still run for the unchanged team after a legacy deletion (%s)",
  (kind) => {
    const e = chain(kind, false);
    e.ok("task.delete", { taskId: e.middle });
    expect(e.origin()?.id).toBe(e.checkInId);
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe("running");
  },
);

it.each(["first run", "retry after pruning"])(
  "#6496: a removed team's steered routine cannot reach a second helper after a legacy deletion (%s)",
  (kind) => {
    const retry = kind === "retry after pruning";
    const e = chain("steered", retry);
    e.removeTeam();
    e.ok("task.delete", { taskId: e.middle });
    if (retry) e.purgeRoutine(false);
    expect(e.origin()?.id).toBe(e.checkInId);
    expect(e.origin()?.taskId).toBe(e.chat);
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe("failed");
    expect(e.turn(e.leaf).startedAt).toBe(null);
  },
);

it("#6496: steering a later personal turn does not attach the earlier routine to its helpers", () => {
  const e = chain("personal steer", true);
  e.removeTeam();
  e.ok("task.delete", { taskId: e.middle });
  expect(e.origin()).toBeUndefined();
  e.begin(e.leaf);
  expect(e.turn(e.leaf).status).toBe("running");
});

it.each(["other chat", "not handed", "not from client"])(
  "#6496: an unrelated or unconfirmed steer cannot bind a second helper to a routine (%s)",
  (kind) => {
    const e = chain("steered", false);
    e.ok("task.delete", { taskId: e.middle });
    // Model an old record missing one piece of the link to the original turn.
    if (kind === "other chat") {
      const other = e.ok("botTeam.chat", { teamId: e.teamId });
      e.db
        .prepare("UPDATE tasks SET chain_json = replace(chain_json, ?, ?) WHERE id = ?")
        .run(e.chat, other, e.leaf);
    } else {
      const field = kind === "not handed" ? "handed_at = NULL" : "by_client = 0";
      const sql = `UPDATE messages SET ${field} WHERE task_id = ? AND status = 'steered'`;
      expect(e.db.prepare(sql).run(e.chat).changes).toBe(1);
    }
    e.removeTeam();
    expect(e.origin()).toBeUndefined();
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe("running");
  },
);

it.each(["person", "steered"] as const)(
  "#6496: a shared chain alone cannot identify a second helper's routine after chat deletion and pruning (%s)",
  (source) => {
    const e = chain(source, true);
    e.removeTeam();
    e.ok("task.delete", { taskId: e.middle });
    e.purgeRoutine(true);
    expect(e.origin()).toBeUndefined();
    if (source === "person") {
      e.begin(e.leaf);
      expect(e.turn(e.leaf).status).toBe("running");
    }
  },
);

it.each(["delete", "purge", "personal steer", "move"])(
  "#6496: surviving steer evidence before a later change to the lead (%s)",
  (kind) => {
    const personal = kind === "personal steer";
    const e = chain(personal ? "personal steer" : "steered", true);
    e.removeTeam();
    e.ok("task.delete", { taskId: e.middle });
    e.upgrade();
    expect(e.origin()?.id).toBe(personal ? undefined : e.checkInId);
    if (kind === "purge") {
      for (const work of ["remove", "purge"]) {
        e.ok("bot." + work, { botId: "finch" });
        e.ok("bot.settle", { botId: "finch", work, ok: true });
      }
    } else if (kind === "move") {
      e.ok("bot.relocate", {
        botId: "finch",
        subscription: "codex",
        worksOn: "other",
        there: { known: true, runs: true, connected: true, reported: true, ready: ["codex"] },
      });
    } else e.ok("task.delete", { taskId: e.chat });
    expect(e.origin()?.id).toBe(personal ? undefined : e.checkInId);
    e.begin(e.leaf);
    expect(e.turn(e.leaf).status).toBe(personal ? "running" : "failed");
  },
);

it.each([
  "first run",
  "steered",
  "its chat deleted before upgrade",
  "steered, its chat deleted after upgrade",
  "the helper steered",
  "the helper steered, its chat deleted before upgrade",
  "no first message",
])(
  "#6496: a removed team's routine cannot go on in a helper's own task after the helper's chat was deleted before upgrade (%s)",
  (kind) => {
    const helper = kind.startsWith("the helper") ? "steered" : true;
    const e = chain(kind.startsWith("steered") ? "steered" : "routine", false, helper);
    if (kind === "no first message") e.forgetFirst();
    e.ok("task.delete", { taskId: e.middle });
    if (kind.endsWith("its chat deleted before upgrade")) e.purgeRoutine(true);
    e.upgrade();
    e.removeTeam();
    if (kind.endsWith("after upgrade")) e.ok("task.delete", { taskId: e.chat });
    expect(e.turn(e.own)).toMatchObject({ id: e.written, status: "queued" });
    e.begin(e.own);
    expect(e.turn(e.own)).toMatchObject({ id: e.written, status: "failed", startedAt: null });
    expect(e.originOf(e.written)?.taskId).toBe(e.chat);
    e.ok("message.send", { taskId: e.own, text: "A separate request." });
    e.begin(e.own);
    expect(e.turn(e.own).status).toBe("running");
  },
);

it.each([
  "unchanged team",
  "person's request",
  "person's request, its chat deleted before upgrade",
  "person's request, steered",
  "person's request, steered, its chat deleted after upgrade",
  "person's request, the helper steered, deleted after upgrade",
  "person's follow-up to the helper",
  "person's follow-up to the helper, no first message",
  "no receipt",
])(
  "#6496: a helper's own task goes on after its chat was deleted before upgrade when no changed team's routine is proven (%s)",
  (kind) => {
    const asked = kind.includes("request, steered") ? "personal steer" : "person";
    const later = kind.endsWith("the helper steered, deleted after upgrade");
    const e = chain(
      kind.startsWith("person's request") ? asked : "routine",
      false,
      later ? "steered" : true,
    );
    let { written } = e;
    if (kind.includes("to the helper")) {
      e.begin(e.own);
      e.ok("turn.end", { turnId: written, status: "finished" });
      e.ok("message.send", { taskId: e.middle, text: "Sort mine too." });
      e.begin(e.middle);
      written = e.write(e.own);
    }
    if (kind.endsWith("no first message")) e.forgetFirst();
    if (later) e.upgrade();
    e.ok("task.delete", { taskId: e.middle });
    if (kind.endsWith("deleted before upgrade")) e.purgeRoutine(true);
    // Another command's receipt can't tell which turn wrote it.
    if (kind === "no receipt")
      e.db.exec(`PRAGMA foreign_keys = OFF;
        UPDATE receipts SET command_id = 'other' WHERE kind = 'task.write'; PRAGMA foreign_keys = ON;`);
    e.upgrade();
    if (kind !== "unchanged team") e.removeTeam();
    if (kind.endsWith("chat deleted after upgrade")) e.ok("task.delete", { taskId: e.chat });
    expect(e.originOf(written)?.id).toBe(kind === "unchanged team" ? e.checkInId : undefined);
    e.begin(e.own);
    expect(e.turn(e.own)).toMatchObject({ id: written, status: "running" });
  },
);
