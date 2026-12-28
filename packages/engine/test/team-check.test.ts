// What the engine says of a held team routine as it is now (#6496): through its socket, for each
// person's own device. No agent runs, and each person is a stand-in written into the record.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createCheckInScheduler } from "../src/checkins/scheduler.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { openRecord } from "../src/record.ts";
import { RETRY_WEEK_MIGRATION } from "../src/schema.ts";
import { askId } from "../src/tools/tool.ts";
import type { Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, BEFORE_RETRY_WEEK, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 11, 27, 17);
const DEVICES: Scope[] = ["read", "operate", "manage"];
const lead = { botId: "bot-1", role: "Collect" };
const checker = { botId: "checker", role: "Private checker assignment" };
const other = { botId: "other", role: "Compare" };
const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const GOAL = "A goal only the team reads";

async function ask(peer: Peer, kind: string, payload: Frame, t = "read"): Promise<Frame> {
  const id = randomUUID();
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id === id) return frame;
  }
}

/**
 * A routine in the chat of a team of two, made at `from`, and that team's other chat of its name.
 * `elsewhere`: its bots work on another computer, joined to this engine.
 */
function team(
  schedule: Frame = { kind: "every", ms: HOUR, anchor: NOON },
  from = NOON,
  elsewhere = false,
) {
  const path = recordPath();
  let record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  let at = from;
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["checker", "other"])
    db.prepare(
      "INSERT INTO bots(id,name,picture_json,agent,permissions,created_at,status) VALUES (?,?,'null','codex','full',0,'ready')",
    ).run(id, id);
  if (elsewhere) {
    addDevice(record, db, null, ["work"]);
    db.exec("UPDATE bots SET works_on = (SELECT id FROM devices), subscription = 'codex'");
  }
  const send = (kind: string, payload: Frame, id: string = randomUUID()) =>
    record.commit({ kind, payload, at: ++at, id }).receipt;
  const ok = (kind: string, payload: Frame, id?: string) => {
    const { error, made } = send(kind, payload, id);
    expect(error, kind).toBeNull();
    return made[0]!;
  };
  const members = [lead, checker];
  const teamId = ok("botTeam.create", {
    ...{ name: "Review", route: "open", leadBotId: lead.botId, members },
  });
  const taskId = ok("botTeam.chat", { teamId });
  const second = ok("botTeam.chat", { teamId });
  const { botId } = lead;
  const words = { botId, name: "Review", text: "Check totals.", target: "one-task" };
  ok("checkin.schedule", { ...words, schedule, taskId });
  const checkInId = String(db.prepare("SELECT id FROM check_ins").get()!.id);
  const routine = () => record.view((state) => state.checkIn(checkInId)!);
  const clock = { now: () => at, after: () => () => {} };
  const turns = () => record.snapshot(taskId).turns;
  return {
    ...{ db, send, ok, teamId, taskId, second, checkInId, routine, turns },
    update: (patch: Frame) => ok("botTeam.update", { teamId, revision: 1, ...patch }),
    pass: (ms: number) => (at += ms),
    /** Its next run comes, and the engine looks: `sent` is how many runs that starts. */
    due: (sent = 0) => {
      at = routine().nextRunAt!;
      expect(createCheckInScheduler({ record, clock }).tick()).toBe(sent);
      return at;
    },
    /** The engine opened again; `legacy` as an update from before a routine kept its team opens it. */
    restart: (legacy = false) => {
      record.close();
      if (legacy) {
        db.exec(BEFORE_RETRY_WEEK);
        db.prepare(
          "UPDATE meta SET value=? WHERE key IN ('schema_version','opened_for_schema')",
        ).run(String(RETRY_WEEK_MIGRATION - 1));
      }
      record = openRecord(path);
    },
    /** What the engine answers of it, on the original owner's app or the device `who` has. */
    check: async (
      who: { person: string | null; scopes?: Scope[] } | "me" = "me",
      kind = "checkin.teamRecovery",
      id = checkInId,
      proof?: string,
    ) => {
      const token = who !== "me" && addDevice(record, db, who.person, who.scopes ?? DEVICES);
      const server = await serve(record, { readers: record.readers(), clock });
      let peer: Peer;
      if (token === false) peer = await owner(server.port);
      else {
        peer = await connect(server.port);
        peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
        expect(await peer.next()).toMatchObject({ t: "welcome" });
      }
      const answer =
        proof === undefined
          ? await ask(peer, kind, { checkInId: id })
          : await ask(peer, "checkin.confirmTeam", { checkInId: id, proof }, "command");
      await server.close();
      return answer;
    },
    events: () => Number(db.prepare("SELECT COUNT(*) AS n FROM events").get()!.n),
  };
}
type Team = ReturnType<typeof team>;

it.each<[string, (p: Team) => unknown, Frame]>([
  [
    "a settled chat",
    (p) => p.ok("task.archive", { taskId: p.taskId }),
    { changes: [], chat: { settled: true, mayReopen: true } },
  ],
  [
    "a removed team",
    (p) => {
      p.pass(HOUR / 2);
      return p.ok("botTeam.remove", { teamId: p.teamId });
    },
    { changes: [{ kind: "removed" }] },
  ],
  [
    "a bot's changed job",
    (p) => p.update({ members: [lead, { ...checker, role: "Draft" }] }),
    { changes: [{ kind: "job", botId: "checker" }] },
  ],
  [
    "another bot in one's place",
    (p) => p.update({ members: [lead, other] }),
    {
      changes: [
        { kind: "left", botId: "checker" },
        { kind: "joined", botId: "other" },
      ],
    },
  ],
  [
    "another lead",
    (p) => p.update({ leadBotId: "checker" }),
    { changes: [{ kind: "lead", botId: "checker" }] },
  ],
  ["another way of working", (p) => p.update({ route: "lead" }), { changes: [{ kind: "route" }] }],
  ["another goal", (p) => p.update({ goal: GOAL }), { changes: [{ kind: "goal" }] }],
])(
  "#6496: the engine says %s is what holds a routine, names its original chat and writes nothing",
  async (_what, change, said) => {
    const p = team();
    change(p);
    p.due();
    const before = p.events();
    const answer = await p.check();
    expect(answer).toMatchObject({
      ok: true,
      value: {
        ...{ hold: "team", reason: CHANGED, ...said },
        chat: { taskId: p.taskId, botId: "bot-1", ...(said.chat as Frame) },
        ...{ resume: { refused: CHANGED }, run: { refused: CHANGED } },
      },
    });
    const text = JSON.stringify(answer);
    for (const kept of [p.teamId, p.second, checker.role, GOAL, "Review", "Draft"])
      expect(text).not.toContain(kept);
    expect(p.events()).toBe(before);
    expect(p.routine()).toMatchObject({ enabled: false, pausedReason: "team", nextRunAt: null });
  },
);

it("#6496: with its original chat reopened a routine stays paused, and the engine says when Resume would first run it", async () => {
  const p = team();
  p.ok("task.archive", { taskId: p.taskId });
  const missed = p.due();
  p.ok("task.restore", { taskId: p.taskId });
  p.restart();
  // Three of its times pass while it is paused.
  p.pass(3 * HOUR + 5);
  const { value } = await p.check();
  expect(value).toEqual({
    ...{ hold: null, reason: null, changes: [], chat: { taskId: p.taskId, botId: "bot-1" } },
    ...{ resume: { at: missed + 4 * HOUR }, run: {} },
  });
  expect(p.routine()).toMatchObject({ enabled: false, pausedReason: "team" });
  p.ok("checkin.enable", { checkInId: p.checkInId });
  expect(p.routine().nextRunAt).toBe(missed + 4 * HOUR);
  expect(p.db.prepare("SELECT COUNT(*) AS n FROM turns").get()!.n).toBe(0);
  expect(await p.check()).toMatchObject({ ok: true, value: null });
});

it("#6496: the run after a change of the clocks keeps the routine's own time of day", async () => {
  const daily = { kind: "cron", expression: "0 8 * * *", timeZone: "America/New_York" };
  const p = team(daily, Date.UTC(2027, 2, 12, 17));
  p.ok("task.archive", { taskId: p.taskId });
  expect(p.due()).toBe(Date.UTC(2027, 2, 13, 13));
  p.ok("task.restore", { taskId: p.taskId });
  expect(await p.check()).toMatchObject({
    value: { hold: null, resume: { at: Date.UTC(2027, 2, 14, 12) } },
  });
});

it("#6496: a team put back within the hour can be used again, and one past it is said to be gone for good", async () => {
  const p = team();
  p.pass(HOUR / 2);
  p.ok("botTeam.remove", { teamId: p.teamId });
  p.due();
  const removed = { value: { hold: "team", changes: [{ kind: "removed" }] } };
  expect(await p.check()).toMatchObject(removed);
  p.ok("botTeam.restore", { teamId: p.teamId });
  expect(await p.check()).toMatchObject({ value: { hold: null, changes: [], run: {} } });
  expect(p.routine()).toMatchObject({ enabled: false, pausedReason: "team" });
  p.ok("botTeam.remove", { teamId: p.teamId });
  expect(await p.check()).toMatchObject(removed);
  p.pass(HOUR);
  const reason =
    "The original team can no longer be restored. Make a new routine in the team chat you want.";
  expect(await p.check()).toMatchObject({
    value: { hold: "team-lost", reason, resume: { refused: reason }, run: { refused: reason } },
  });
});

it("#6496: a deleted chat is never answered with the team's other chat of the same name", async () => {
  const p = team();
  p.ok("task.delete", { taskId: p.taskId });
  p.due();
  const answer = await p.check();
  expect(answer).toMatchObject({ value: { hold: "team-lost", changes: [], chat: null } });
  expect(answer.value).not.toHaveProperty("confirmation");
  expect(JSON.stringify(answer)).not.toContain(p.second);
});

it("#6496: an upgraded routine whose chat had already been swapped names no chat as its original", async () => {
  const p = team();
  p.db.prepare("UPDATE check_ins SET task_id=? WHERE id=?").run(p.second, p.checkInId);
  p.restart(true);
  p.due();
  const answer = await p.check();
  expect(answer.value).not.toHaveProperty("confirmation");
  expect(answer).toMatchObject({
    value: {
      ...{ hold: "team-lost", changes: [], chat: null },
      reason:
        "The original team chat couldn't be confirmed. Make a new routine in the team chat you want.",
    },
  });
});

it("#6496: a routine for one time that has passed can only be run by hand once its chat is back", async () => {
  const p = team({ kind: "once", at: NOON + HOUR });
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  p.ok("task.restore", { taskId: p.taskId });
  const { value } = await p.check();
  expect(value).toMatchObject({ hold: null, resume: { refused: expect.any(String) } });
  expect((value as Frame).run).toEqual({});
});

it("#6496: each person is told only of the presses they may make, and a lost right takes them back", async () => {
  const p = team();
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  addPerson(p.db, "kit", "manager");
  addPerson(p.db, "sam", "member");
  const reopens = async (who: Parameters<Team["check"]>[0]) => {
    const { ok, value } = await p.check(who);
    expect(ok).toBe(true);
    return ((value as Frame).chat as Frame).mayReopen === true;
  };
  expect(await reopens("me")).toBe(true);
  expect(await reopens({ person: "kit" })).toBe(true);
  expect(await reopens({ person: "kit", scopes: ["read"] })).toBe(false);
  expect(await reopens({ person: "sam" })).toBe(false);
  expect(await reopens({ person: null })).toBe(false);
  p.ok("person.role.set", { personId: "kit", role: "member" });
  expect(await reopens({ person: "kit" })).toBe(false);

  p.ok("task.restore", { taskId: p.taskId });
  expect(await p.check()).toMatchObject({ value: { resume: { at: expect.any(Number) }, run: {} } });
  expect(await p.check({ person: "sam", scopes: ["read"] })).toMatchObject({
    value: { hold: null, resume: { refused: "not allowed" }, run: { refused: "not allowed" } },
  });
  expect(await p.check({ person: null })).toMatchObject({
    value: { resume: { refused: expect.any(String) }, run: { refused: expect.any(String) } },
  });
});

it("#6496: a routine that isn't held has nothing to check, and one that isn't there is refused", async () => {
  const p = team();
  expect(await p.check()).toMatchObject({ ok: true, value: null });
  p.ok("checkin.disable", { checkInId: p.checkInId });
  p.ok("task.archive", { taskId: p.taskId });
  expect(await p.check()).toMatchObject({ ok: true, value: null });
  expect(await p.check("me", "checkin.teamRecovery", "gone")).toMatchObject({
    ok: false,
    reason: "That routine does not exist.",
  });
});

function upgraded() {
  const p = team();
  p.update({ members: [lead, { ...checker, role: "Draft" }] });
  p.restart(true);
  p.due();
  return p;
}

async function review(p: Team) {
  const answer = await p.check();
  expect(answer).toMatchObject({
    value: {
      hold: "team-lost",
      confirmation: { chat: "Review", lead: expect.any(String), proof: expect.any(String) },
    },
  });
  expect(JSON.stringify(answer)).not.toContain("Draft");
  return ((answer.value as Frame).confirmation as Frame).proof as string;
}

it("#6496: only the person can bind the reviewed team and resume at a future slot without starting a run", async () => {
  const p = upgraded();
  const proof = await review(p);
  const command = { checkInId: p.checkInId, proof };
  expect(p.send("checkin.confirmTeam", command).status).toBe("refused");
  expect(p.send("checkin.enable", command).status).toBe("refused");
  addPerson(p.db, "kit", "manager");
  for (const who of [
    { person: "kit" },
    { person: null },
    { person: "kit", scopes: ["read"] as Scope[] },
  ]) {
    expect((await p.check(who)).value).not.toHaveProperty("confirmation");
    expect(await p.check(who, undefined, undefined, proof)).toMatchObject({ ok: false });
  }
  const now = p.pass(2 * HOUR);
  expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
  expect(p.routine().nextRunAt).toBeGreaterThan(now);
  expect(p.routine()).toMatchObject({
    enabled: true,
    pausedReason: null,
    nextRunAt: p.routine().lastRunAt! + 3 * HOUR,
    taskId: p.taskId,
  });
  expect(p.db.prepare("SELECT count(*) AS n FROM turns").get()).toEqual({ n: 0 });
  expect(p.db.prepare("SELECT team_confirm_chat FROM check_ins").get()).toEqual({
    team_confirm_chat: null,
  });
  p.restart();
  expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: false });
  p.ok("botTeam.update", { teamId: p.teamId, revision: 2, members: [lead, checker] });
  expect(p.send("checkin.run", command).error).toBe(CHANGED);
});

it.each([
  "queued",
  "begun but not yet given its message",
  "waiting for its computer",
  "waiting for a limit to try again",
])(
  "#6496: work %s ends at the hold, and keeping the team starts one run at the next planned time",
  async (what) => {
    const away = what === "waiting for its computer";
    const p = team(undefined, undefined, away);
    p.db.exec("UPDATE bots SET subscription = 'codex'");
    /** The engine starts again, as an update from before or as it was. */
    const again = (legacy = false) => {
      p.restart(legacy);
      p.ok("turns.recover", {});
    };
    const start = (status: string) =>
      p.db.prepare("UPDATE effects SET status = ? WHERE kind = 'turn.start'").run(status);
    const on = { subscriptionId: "codex", folder: "folder" };
    p.due(1);
    const old = p.turns()[0]!;
    let work = old.id;
    // Its start found the computer gone, so only that computer's return starts it.
    if (away) start("succeeded");
    if (what.startsWith("begun")) {
      start("running");
      // Late enough that its time limit hasn't passed when the team is kept.
      p.pass(0.9 * HOUR);
      p.ok("turn.begin", { turnId: work, ...on });
    }
    if (what.endsWith("try again")) {
      p.ok("turn.begin", { turnId: old.id, ...on });
      p.ok("turn.hand", { turnId: old.id });
      const startedBy = { ...{ botId: lead.botId, taskId: p.taskId }, turnId: old.id };
      p.ok("task.start", {
        ...{ botId: checker.botId, text: "Add it up" },
        startedBy: { ...startedBy, tool: "message_bot" },
      });
      work = String(p.db.prepare("SELECT id FROM turns WHERE task_id <> ?").get(p.taskId)!.id);
      p.ok("turn.begin", { turnId: work, ...on });
      p.ok("turn.hand", { turnId: work });
      const limit = { failureKind: "usage-limit", resetsAt: p.pass(0) + 1.4 * HOUR };
      p.ok("turn.end", { turnId: work, status: "failed", ...limit });
      p.ok("turn.retry.schedule", { turnId: work });
      p.ok("turn.end", { turnId: old.id, status: "finished" });
      start("succeeded");
    }

    p.update({ members: [lead, { ...checker, role: "Draft" }] });
    again(true);
    const slot = p.due();
    const { hold, reason } = (await p.check()).value as { hold: string; reason: string };
    expect(hold).toBe("team-lost");
    const proof = await review(p);
    expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
    const next = p.routine().nextRunAt!;

    // Everything that could start it comes before that time, and none of it does.
    const begun = () =>
      p.db
        .prepare(
          `SELECT kind FROM events WHERE kind IN
             ('turn.began', 'turn.resumed', 'turn.requeued', 'turn.handed', 'turn.retry.queued')`,
        )
        .all().length;
    const before = begun();
    again();
    p.pass(HOUR / 2);
    if (away) p.ok("machine.back", { machineId: old.worksOn });
    const goes = { turnId: work, ...on };
    for (const kind of ["turn.begin", "turn.resume", "turn.requeue", "turn.hand", "turn.retry"])
      expect(p.send(kind, goes).status, kind).toBe("accepted");
    // The slot of the hold was decided once.
    p.ok("checkin.fire", { checkInId: p.checkInId, slot });
    expect(begun()).toBe(before);
    const waits = () =>
      p.db.prepare("SELECT id FROM turns WHERE status IN ('queued', 'running')").all();
    expect(waits()).toEqual([]);
    const told = p.db.prepare("SELECT status, failure_message FROM turns WHERE id = ?").get(work);
    expect(told).toMatchObject({ status: "failed" });
    if (work === old.id) expect(told).toMatchObject({ failure_message: reason });
    else expect(p.db.prepare("SELECT state FROM retries").all()).toEqual([{ state: "cancelled" }]);

    expect(p.due(1)).toBe(next);
    const run = p.turns().at(-1)!;
    expect(p.turns().map(({ id }) => id)).toEqual([old.id, run.id]);
    expect(waits()).toEqual([{ id: run.id }]);
    p.ok("turn.begin", { turnId: run.id, ...on });
    expect(p.turns().at(-1)).toMatchObject({ id: run.id, status: "running" });
  },
);

it.each(["a person steered the helper", "no first message was kept"])(
  "#6496: a deleted helper's written follow-up that can't be placed never starts after its team is kept (%s)",
  async (why) => {
    const p = team(undefined, undefined, true);
    const on = { subscriptionId: "codex", folder: "folder", canSteer: true };
    const last = (taskId: string) =>
      p.db
        .prepare("SELECT id, status, started_at FROM turns WHERE task_id = ? ORDER BY rowid DESC")
        .get(taskId)! as { id: string; status: string; started_at: number | null };
    const begin = (taskId: string) => {
      p.ok("turn.begin", { turnId: last(taskId).id, ...on });
      return last(taskId);
    };
    const give = (taskId: string) => p.ok("turn.hand", { turnId: begin(taskId).id });
    const end = (taskId: string) =>
      p.ok("turn.end", { turnId: last(taskId).id, status: "finished" });
    const starts = (from: string, by: string, tool: string) =>
      p.ok("task.start", {
        ...{ botId: checker.botId, text: "Sort it.", title: "Sorting" },
        startedBy: { taskId: from, botId: by, turnId: last(from).id, tool },
      });
    p.due(1);
    const { worksOn: machineId } = p.turns()[0]!;
    give(p.taskId);
    const helper = starts(p.taskId, lead.botId, "message_bot");
    give(helper);
    const own = starts(helper, checker.botId, "start_task");
    give(own);
    end(own);
    if (why.startsWith("a person")) {
      const messageId = p.ok("message.send", { taskId: helper, text: "By date, please." });
      p.ok("message.hand", { messageId });
    }
    const from = { taskId: helper, turnId: last(helper).id };
    const written = p.ok(
      "task.write",
      { botId: checker.botId, taskId: own, text: "Now sort the rest.", from },
      askId("message_task", from.turnId, { taskId: own }, 1),
    );
    if (why.startsWith("no first"))
      p.db.prepare("UPDATE messages SET first_message_id = NULL WHERE id = ?").run(written);
    end(helper);
    end(p.taskId);
    p.db.exec("UPDATE effects SET status = 'succeeded' WHERE kind = 'turn.start'");
    p.ok("task.delete", { taskId: helper });
    // Older engines kept nothing of it when the helper's task was deleted.
    p.db.exec("DELETE FROM meta WHERE key LIKE 'detached-write:%'");

    p.update({ members: [lead, { ...checker, role: "Draft" }] });
    p.restart(true);
    p.ok("turns.recover", {});
    p.due();
    const proof = await review(p);
    expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
    const next = p.routine().nextRunAt!;
    p.restart();
    p.ok("turns.recover", {});
    p.ok("machine.back", { machineId });
    const old = last(own);
    expect(old.status).toBe("queued");
    expect(begin(own)).toMatchObject({ id: old.id, status: "failed", started_at: null });
    // Its words stay there to read, and the person can send them, or anything, again.
    expect(
      p.db.prepare("SELECT text, handed_at FROM messages WHERE id = ?").get(written),
    ).toMatchObject({ text: "Now sort the rest.", handed_at: null });
    p.ok("message.send", { taskId: own, text: "Now sort the rest." });
    expect(begin(own).status).toBe("running");
    expect(p.due(1)).toBe(next);
  },
);

it.each(["role", "member", "lead", "access", "deleted", "archived"])(
  "#6496: a changed %s invalidates a reviewed team and never starts work",
  async (change) => {
    const p = upgraded();
    const proof = await review(p);
    const update = (fields: Frame) =>
      p.ok("botTeam.update", { teamId: p.teamId, revision: 2, ...fields });
    if (change === "role") update({ members: [lead, checker] });
    if (change === "member") update({ members: [lead, other] });
    if (change === "lead") update({ leadBotId: checker.botId });
    if (change === "access") p.ok("bot.update", { botId: checker.botId, closedTo: [lead.botId] });
    if (change === "deleted") p.ok("task.delete", { taskId: p.taskId });
    if (change === "archived") p.ok("task.archive", { taskId: p.taskId });
    expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: false });
    expect(p.routine()).toMatchObject({ enabled: false, nextRunAt: null });
    expect(p.db.prepare("SELECT count(*) AS n FROM turns").get()).toEqual({ n: 0 });
    if (change === "role") expect(await review(p)).not.toBe(proof);
    else expect((await p.check()).value).not.toHaveProperty("confirmation");
  },
);

it("#6496: deliberate pauses and expired one-offs do not offer a team confirmation", async () => {
  const paused = team();
  paused.ok("checkin.disable", { checkInId: paused.checkInId });
  paused.update({ goal: "Review" });
  paused.restart(true);
  expect(await paused.check()).toMatchObject({ value: null });
  const once = team({ kind: "once", at: NOON + HOUR });
  once.update({ goal: "Review" });
  once.restart(true);
  once.due();
  expect((await once.check()).value).not.toHaveProperty("confirmation");
});
