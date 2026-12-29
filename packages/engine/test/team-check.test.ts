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
import { atStart } from "../src/turns/recovery.ts";
import { NOT_OFFERED_LINE, type Scope } from "../src/wire/frames.ts";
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
  for (const id of ["checker", "other", "clerk"])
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
    tick: () => createCheckInScheduler({ record, clock }).tick(),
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
    /** The same as a whole engine does it: what its runner writes first comes before anything runs. */
    start(legacy = false) {
      this.restart(legacy);
      for (const { id, kind } of atStart()) record.commit({ id, kind, payload: {}, at: ++at });
    },
    /** What the engine answers of it, on the original owner's app or the device `who` has. */
    check: async (
      who: { person: string | null; scopes?: Scope[]; owners?: boolean } | "me" = "me",
      kind = "checkin.teamRecovery",
      id = checkInId,
      proof?: string,
    ) => {
      const token =
        who !== "me" && addDevice(record, db, who.person, who.scopes ?? DEVICES, who.owners);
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

/** What may be different by its next run, and what the engine says of it. */
const CHANGES: [string, (p: Team) => unknown, Frame][] = [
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
];
it.each(CHANGES)(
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

it.each(CHANGES)(
  "#6762: before its next run the engine says %s will stop it, as that run is then stopped",
  async (_what, change, said) => {
    const p = team();
    change(p);
    const before = p.events();
    const { ok, value } = await p.check("me", "checkin.nextTeam");
    expect(ok).toBe(true);
    expect(value).toMatchObject({
      ...{ hold: "team", reason: CHANGED, ...said },
      chat: { taskId: p.taskId, botId: "bot-1", ...(said.chat as Frame) },
    });
    // Only asked: it is still on, and the page of a held routine has nothing to say of it.
    expect(p.events()).toBe(before);
    expect(p.routine()).toMatchObject({ enabled: true, pausedReason: null });
    expect(await p.check()).toMatchObject({ ok: true, value: null });
    p.due();
    expect(p.routine()).toMatchObject({ enabled: false, pausedReason: "team" });
    expect(await p.check()).toMatchObject({ ok: true, value });
    expect(await p.check("me", "checkin.nextTeam")).toMatchObject({ ok: true, value });
  },
);

it("#6762: with its team as it was the engine names nothing that stops the next run, and that run is sent", async () => {
  const p = team();
  expect(await p.check("me", "checkin.nextTeam")).toMatchObject({ ok: true, value: null });
  p.due(1);
  expect(await p.check("me", "checkin.nextTeam")).toMatchObject({ ok: true, value: null });
  // Paused by the person, it is told of what would refuse its Resume.
  p.ok("checkin.disable", { checkInId: p.checkInId });
  expect(await p.check("me", "checkin.nextTeam")).toMatchObject({ ok: true, value: null });
  p.update({ route: "lead" });
  expect(await p.check("me", "checkin.nextTeam")).toMatchObject({
    value: { hold: "team", changes: [{ kind: "route" }], resume: { refused: CHANGED } },
  });
  expect(await p.check("me", "checkin.nextTeam", "gone")).toMatchObject({
    ok: false,
    reason: "That routine does not exist.",
  });
});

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
      reason: "The original team chat couldn't be confirmed, so nothing was sent.",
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

it("#6658: at its bot's weekly limit Run now is previewed for whoever asks, and only who may go past it is told it would start", async () => {
  const start = NOON - 4 * 24 * HOUR;
  const p = team({ kind: "every", ms: HOUR, anchor: start }, start);
  p.db.exec("UPDATE bots SET subscription = 'codex'");
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  p.ok("task.restore", { taskId: p.taskId });
  const mine = (scopes: Scope[]) => p.check({ person: null, scopes, owners: true });
  const runs = async (scopes: Scope[]) => ((await mine(scopes)).value as Frame).run;
  // Below its limit a run is theirs to start, with no right to change anything.
  expect(await runs(["read", "operate"])).toEqual({});

  const tokens = { read: 1000, reread: 0, written: 0 };
  p.ok("bot.update", {
    botId: lead.botId,
    weekLimit: { tokens: 1000, pause: true, once: false },
  });
  p.ok("message.send", { taskId: p.second, text: "Look into it." });
  const turnId = p.db.prepare("SELECT id FROM turns WHERE task_id = ?").get(p.second)!.id;
  p.ok("turn.begin", { turnId, subscriptionId: "codex", folder: "folder" });
  p.ok("turn.hand", { turnId });
  p.ok("turn.end", {
    ...{ turnId, status: "finished" },
    usage: [{ of: "turn", count: { tokens }, conversation: null }],
  });

  const before = p.events();
  expect((await mine(["read", "operate"])).value).toMatchObject({
    ...{ hold: null, resume: { refused: "not allowed" } },
    run: {
      refused:
        "Bot has used its 1,000 tokens this week. New work can start on Monday. Only an Owner or a Manager can change its limit.",
    },
  });
  expect(await runs(DEVICES)).toEqual({});
  expect(((await p.check()).value as Frame).run).toEqual({});
  expect(p.events()).toBe(before);
});

it("#6658: Resume of a one-time routine still to come is refused for its bot's unsupported agent, in those words", async () => {
  const p = team();
  p.ok("task.archive", { taskId: p.taskId });
  p.due();
  p.ok("task.restore", { taskId: p.taskId });
  const at = p.pass(0) + 5 * HOUR;
  p.ok("checkin.update", { checkInId: p.checkInId, schedule: { kind: "once", at } });
  expect((await p.check()).value).toMatchObject({ hold: null, resume: { at } });
  // As a newer build left its bot.
  p.db.prepare("UPDATE bots SET agent = 'copilot' WHERE id = ?").run(lead.botId);
  expect((await p.check()).value).toMatchObject({
    ...{ hold: null, resume: { refused: NOT_OFFERED_LINE }, run: { refused: NOT_OFFERED_LINE } },
  });
  expect(p.send("checkin.enable", { checkInId: p.checkInId }).error).toBe(NOT_OFFERED_LINE);
  expect(p.routine()).toMatchObject({ enabled: false, pausedReason: "team", nextRunAt: null });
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

/** How what a bot asked for reaches the task that waits for its computer. */
type Asked = "message" | "new task" | "follow-up" | "answer" | "retry" | "begun";
/** What becomes of the task it was asked from, or its bot, before the update. */
type Then = "task deleted" | "bot deleted" | "task archived" | "kept";

/**
 * A bot outside the routine's team asks for something, or a person does, and what they wrote waits;
 * then the engine is updated, the held routine's team is kept, the engine starts again and the
 * computer is back. `after`: how what waited stands then, and its words.
 */
async function updated(
  asked: Asked | "typed" | "handed on" | "delivered",
  then: Then,
  team_ = false,
) {
  // Only what is put back by a restart is this computer's own: the others wait for another one.
  const p = team(undefined, undefined, asked !== "begun");
  p.db.exec("UPDATE bots SET subscription = 'codex'");
  const on = { subscriptionId: "codex", folder: "folder", canSteer: true };
  const last = (taskId: string) =>
    p.db
      .prepare(
        "SELECT id, status, failure_message, message_id FROM turns WHERE task_id = ? ORDER BY rowid DESC",
      )
      .get(taskId)! as { id: string; status: string; failure_message: string; message_id: string };
  const begin = (taskId: string) => p.ok("turn.begin", { turnId: last(taskId).id, ...on });
  const give = (taskId: string) => {
    begin(taskId);
    p.ok("turn.hand", { turnId: last(taskId).id });
  };
  const end = (taskId: string, more: Frame = { status: "finished" }) =>
    p.ok("turn.end", { turnId: last(taskId).id, ...more });
  p.due(1);
  give(p.taskId);
  // Late enough that its time limit hasn't passed when it could start again.
  if (asked === "begun") p.pass(0.9 * HOUR);
  // Asked from the team's own chat, or from a task of a bot with no team.
  const from = team_ ? p.taskId : p.ok("task.create", { botId: other.botId });
  const asker = team_ ? lead.botId : other.botId;
  const helper = team_ ? checker.botId : "clerk";
  if (!team_) {
    p.ok("message.send", { taskId: from, text: "Look into it." });
    give(from);
  }
  const ask = (botId: string, tool: string, more: Frame = {}) =>
    p.ok("task.start", {
      ...{ botId, text: "Add it up.", title: "Totals", ...more },
      startedBy: { taskId: from, botId: asker, turnId: last(from).id, tool },
    });
  let task: string;
  let gone = from;
  if (asked === "new task") task = ask(asker, "start_task");
  else if (asked === "follow-up") {
    task = ask(asker, "start_task");
    give(task);
    end(task);
    const sent = { taskId: from, turnId: last(from).id };
    p.ok(
      "task.write",
      { botId: asker, taskId: task, text: "Add it up.", from: sent },
      askId("message_task", sent.turnId, { taskId: task }, 1),
    );
  } else if (asked === "answer") {
    // It comes back to the task that asked: the one it was asked in is what goes.
    gone = ask(helper, "message_bot", { replyBack: true });
    end(from);
    give(gone);
    const turnId = last(gone).id;
    p.ok("turn.message", { turnId, messageId: "sum", text: "Add it up.", whole: true });
    end(gone);
    task = from;
  } else if (asked === "typed" || asked === "handed on") {
    if (asked === "typed") {
      task = ask(helper, "message_bot");
      give(task);
      end(task);
      p.ok("message.send", { taskId: task, text: "Add it up." });
    } else {
      p.ok("task.handTo", { taskId: from, botId: helper, text: "Add it up." });
      task = String(p.db.prepare("SELECT id FROM tasks WHERE bot_id = ?").get(helper)!.id);
    }
  } else {
    task = ask(helper, "message_bot");
    if (asked === "begun") begin(task);
    if (asked === "delivered") {
      give(task);
      end(task);
    }
    if (asked === "retry") {
      give(task);
      const limit = { failureKind: "usage-limit", resetsAt: p.pass(0) + HOUR / 2 };
      end(task, { status: "failed", ...limit });
      // A person's request in the chat of a team is what can be tried again at the reset.
      p.ok("turn.retry.schedule", { turnId: last(task).id });
    }
  }
  if (last(from).status === "running") end(from);
  if (last(p.taskId).status === "running") end(p.taskId);
  const old = last(task);
  p.db
    .prepare("UPDATE effects SET status = ? WHERE kind = 'turn.start'")
    .run(asked === "begun" ? "running" : "succeeded");
  if (then === "task deleted") p.ok("task.delete", { taskId: gone });
  if (then === "task archived") p.ok("task.archive", { taskId: gone });
  if (then === "bot deleted")
    p.db
      .prepare("UPDATE bots SET status = 'removed' WHERE id = ?")
      .run(gone === from ? asker : helper);
  // The engine before kept nothing of it, and never looked for it.
  p.db.exec(`PRAGMA foreign_keys = OFF; DELETE FROM meta WHERE key LIKE 'detached-%';
    DELETE FROM receipts WHERE kind = 'turns.orphaned'; PRAGMA foreign_keys = ON`);

  if (!team_) p.update({ members: [lead, { ...checker, role: "Draft" }] });
  p.start(true);
  const retry = () => p.db.prepare("SELECT state FROM retries").get()?.state;
  const retryThen = retry();
  if (!team_) {
    p.due();
    const proof = await review(p);
    expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
  }
  p.start();
  p.pass(HOUR / 2);
  if (asked !== "begun")
    p.ok("machine.back", { machineId: p.db.prepare("SELECT id FROM devices").get()!.id });
  if (asked === "retry") p.ok("turn.retry", { turnId: old.id });
  return { ...p, retryThen, old, task, last, begin, on };
}

const DELETED: Then[] = ["task deleted", "bot deleted"];
it.each(
  (["message", "new task", "follow-up", "answer", "begun"] as const).flatMap((asked) =>
    DELETED.map((then) => [asked, then] as const),
  ),
)(
  "#6496: a bot's %s that waits ends at the update once its %s, and stays there to read",
  async (asked, then) => {
    const e = await updated(asked, then);
    const now = e.last(e.task);
    expect(now).toMatchObject({ id: e.old.id, status: "failed" });
    expect(now.failure_message).toMatch(/was deleted.*Send it again/);
    for (const kind of ["turn.begin", "turn.resume", "turn.hand"])
      e.ok(kind, { turnId: e.old.id, ...e.on });
    expect(e.last(e.task)).toMatchObject({ id: e.old.id, status: "failed" });
    const message = e.db.prepare("SELECT text FROM messages WHERE id = ?");
    expect(message.get(e.old.message_id)).toEqual({ text: "Add it up." });
    // Nothing else is left to run, and the routine that was kept runs once at its next time.
    const waits = e.db.prepare("SELECT id FROM turns WHERE status IN ('queued', 'running')");
    expect(waits.all()).toEqual([]);
    const next = e.routine().nextRunAt!;
    expect(e.due(1)).toBe(next);
    expect(waits.all()).toHaveLength(1);
    // The person can send the words again themselves, where the bot of that task is still there.
    if (then === "bot deleted" && asked !== "message" && asked !== "begun") return;
    e.ok("message.send", { taskId: e.task, text: "Add it up." });
    e.begin(e.task);
    expect(e.last(e.task).status).toBe("running");
  },
);

it.each<[Parameters<typeof updated>[0], Then]>([
  ["message", "kept"],
  ["message", "task archived"],
  ["new task", "task archived"],
  ["follow-up", "task archived"],
  ["answer", "task archived"],
  ["begun", "task archived"],
  ["typed", "task deleted"],
  ["typed", "bot deleted"],
  ["handed on", "task deleted"],
  ["handed on", "bot deleted"],
])("#6496: a %s that waits goes on after the update with its source %s", async (asked, then) => {
  const e = await updated(asked, then);
  expect(e.last(e.task)).toMatchObject({ id: e.old.id });
  if (asked === "begun") e.ok("turn.resume", { turnId: e.old.id, ...e.on });
  else e.begin(e.task);
  e.ok("turn.hand", { turnId: e.old.id });
  expect(e.last(e.task)).toMatchObject({ id: e.old.id, status: "running" });
});

it.each(DELETED)(
  "#6496: what a bot was already given stays as it ended after the update with its source %s",
  async (then) => {
    const e = await updated("delivered", then);
    expect(e.last(e.task)).toMatchObject({ id: e.old.id, status: "finished" });
  },
);

it("#6496: a team helper's try again at a limit is over at the update once its source task is deleted", async () => {
  const gone = await updated("retry", "task deleted", true);
  expect(gone.retryThen).toBe("cancelled");
  expect(gone.last(gone.task)).toMatchObject({ id: gone.old.id, status: "failed" });
  const kept = await updated("retry", "kept", true);
  expect(kept.retryThen).toBe("scheduled");
  expect(kept.last(kept.task).id).not.toBe(kept.old.id);
});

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

function pausedBeforeUpdate() {
  const p = team();
  p.db.exec("UPDATE bots SET subscription = 'codex'");
  const first = p.routine().nextRunAt!;
  p.ok("checkin.disable", { checkInId: p.checkInId });
  p.ok("checkin.schedule", {
    botId: lead.botId,
    taskId: p.taskId,
    name: "Active",
    text: "Check again.",
    target: "one-task",
    schedule: { kind: "every", ms: HOUR, anchor: NOON },
  });
  const active = String(p.db.prepare("SELECT id FROM check_ins WHERE enabled = 1").get()!.id);
  p.update({ goal: "Review" });
  // Reopen the schema 123 record with both routines in the same chat.
  p.start(true);
  p.pass(HOUR);
  expect(p.tick()).toBe(0);
  expect(
    p.db.prepare("SELECT id, team_hold FROM check_ins WHERE team_hold IS NOT NULL").all(),
  ).toEqual([{ id: active, team_hold: "team-lost" }]);
  return { p, active, first };
}

const personal = { enabled: false, pausedReason: "person", nextRunAt: null };

it("#6775: confirming a personal pause survives restart and Resume sends once to the original chat at the next planned time", async () => {
  const { p, active, first } = pausedBeforeUpdate();
  const checkInId = p.checkInId;
  const starts = () => p.db.prepare("SELECT task_id FROM turns").all();
  expect(await p.check("me", "checkin.get")).toMatchObject({
    value: { ...personal, unconfirmedTeam: true },
  });
  for (const kind of ["checkin.enable", "checkin.run"])
    expect(p.send(kind, { checkInId }).status).toBe("refused");
  const proof = await review(p);
  expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
  expect(p.routine()).toMatchObject(personal);
  expect(await p.check()).toMatchObject({ value: null });
  expect(starts()).toEqual([]);
  p.start();
  p.pass(2 * HOUR);
  expect(p.tick()).toBe(0);
  expect(p.routine()).toMatchObject(personal);
  expect(starts()).toEqual([]);
  p.ok("checkin.enable", { checkInId });
  const next = first + 3 * HOUR;
  expect(p.routine().nextRunAt).toBe(next);
  expect(p.tick()).toBe(0);
  expect(starts()).toEqual([]);
  expect(p.due(1)).toBe(next);
  expect(p.tick()).toBe(0);
  const turnId = p.turns()[0]!.id;
  p.ok("turn.begin", { turnId, subscriptionId: "codex", folder: "folder" });
  p.ok("turn.hand", { turnId });
  expect(p.turns()).toMatchObject([{ id: turnId, handed: true }]);
  expect(starts()).toEqual([{ task_id: p.taskId }]);
  expect(
    p.db.prepare("SELECT check_in_id, slot FROM check_in_runs WHERE status = 'sent'").all(),
  ).toEqual([{ check_in_id: checkInId, slot: next }]);
  expect(await p.check("me", undefined, active)).toMatchObject({
    value: { confirmation: { proof: expect.any(String) } },
  });
});

it("#6775: Run now works after confirming the team without resuming a personal pause", async () => {
  const { p } = pausedBeforeUpdate();
  const proof = await review(p);
  expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
  p.ok("checkin.run", { checkInId: p.checkInId });
  expect(p.turns()).toHaveLength(1);
  expect(p.routine()).toMatchObject(personal);
});

const unsent = "The original team chat couldn't be confirmed, so nothing was sent.";

it("#6775: new and previously recorded runs explain that nothing was sent without advising replacement", async () => {
  const p = upgraded();
  const history = async () => {
    for (const kind of ["checkin.runs", "checkins.runs"])
      expect(await p.check("me", kind)).toMatchObject({ value: { runs: [{ reason: unsent }] } });
    expect(await p.check("me", "checkin.get")).toMatchObject({ value: { lastError: unsent } });
  };
  await history();
  const old =
    "The original team chat couldn't be confirmed. Make a new routine in the team chat you want.";
  p.db.prepare("UPDATE check_in_runs SET reason = ?").run(old);
  p.db.prepare("UPDATE check_ins SET last_error = ?").run(old);
  await history();
});

it("#6775: an unchanged team after upgrade needs no confirmation for a personal pause", async () => {
  const p = team();
  p.ok("checkin.disable", { checkInId: p.checkInId });
  p.start(true);
  expect(await p.check()).toMatchObject({ value: null });
  expect((await p.check("me", "checkin.get")).value).not.toHaveProperty("unconfirmedTeam");
  p.ok("checkin.enable", { checkInId: p.checkInId });
  expect(p.routine().enabled).toBe(true);
});

it("#6496: expired one-offs do not offer a team confirmation", async () => {
  const once = team({ kind: "once", at: NOON + HOUR });
  once.update({ goal: "Review" });
  once.restart(true);
  once.due();
  expect((await once.check()).value).not.toHaveProperty("confirmation");
});

it.each(["deleted", "replaced", "unknown", "different member"])(
  "#6775: a personal pause with a %s original destination explains the block without offering another chat",
  async (why) => {
    const p = team();
    const checkInId = p.checkInId;
    p.ok("checkin.disable", { checkInId });
    if (why === "deleted") p.ok("task.delete", { taskId: p.taskId });
    if (why === "replaced") p.db.prepare("UPDATE check_ins SET task_id = ?").run(p.second);
    if (why === "different member") p.update({ members: [lead, other] });
    if (why === "unknown") {
      p.update({ goal: "Review" });
      p.db.exec("DELETE FROM events WHERE kind = 'checkin.created'");
    }
    p.start(true);
    const answer = await p.check();
    expect(answer.value).toMatchObject({ hold: "team-lost", reason: unsent, chat: null });
    expect(answer.value).not.toHaveProperty("confirmation");
    expect(await p.check("me", undefined, undefined, "unreviewed")).toMatchObject({ ok: false });
    expect(p.routine()).toMatchObject(personal);
    expect(p.db.prepare("SELECT id FROM turns").all()).toEqual([]);
  },
);

it("#6775: pausing after the update before the first due time never releases a queued run when the team is kept", async () => {
  const p = team();
  const checkInId = p.checkInId;
  p.ok("checkin.run", { checkInId });
  p.update({ goal: "Review" });
  p.start(true);
  expect(await p.check()).toMatchObject({ value: null });
  p.ok("checkin.disable", { checkInId });
  const proof = await review(p);
  expect(await p.check("me", undefined, undefined, proof)).toMatchObject({ ok: true });
  p.start();
  expect(p.turns()).toMatchObject([{ status: "failed", handed: false }]);
  expect(p.routine()).toMatchObject(personal);
});
