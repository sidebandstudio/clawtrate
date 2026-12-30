// Run now of a routine the person was shown: it runs that very instruction, there, or nothing.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createCheckInScheduler } from "../src/checkins/scheduler.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { openRecord } from "../src/record.ts";
import type { From } from "../src/turns/speaker.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const CHANGED = "the routine has changed since.";
const NO_CHAT = "The chat this routine runs in can't be used now.";
const HOUR = 3_600_000;
const start = Date.UTC(2026, 11, 27, 16);
const original: From = { owner: true, allowed: "owner" };
const daily = { kind: "cron", expression: "25 11 * * *", timeZone: "America/New_York" };
const blue = {
  botId: "bot-1",
  name: "Opening stock",
  text: "Count blue pots only.",
  schedule: daily,
};

function setup() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const clock = manualClock();
  clock.jump(start);
  const send = (kind: string, payload: Frame, from = original) =>
    record.commit({ id: randomUUID(), kind, payload, from, at: clock.now() }).receipt;
  const ok = (kind: string, payload: Frame, from = original) => {
    const receipt = send(kind, payload, from);
    expect(receipt.error).toBeNull();
    return receipt.made[0]!;
  };
  /** Everything a run would leave, and the routine itself. */
  const kept = () =>
    ["events", "tasks", "messages", "turns", "check_ins", "check_in_runs", "effects"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    );
  const said = () =>
    db
      .prepare("SELECT text, task_id FROM messages WHERE role = 'person' ORDER BY rowid")
      .all()
      .map((row) => ({ text: row.text, taskId: row.task_id }));
  /** Ends the one run under way. */
  const finish = () => {
    const turnId = db.prepare("SELECT id FROM turns WHERE status = 'queued'").get()!.id;
    ok("turn.begin", { turnId, canSteer: true });
    ok("turn.end", { turnId, status: "finished" });
  };
  const enter = async (port: number, credential: string) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    return peer;
  };
  return { path, record, db, clock, send, ok, kept, said, finish, enter };
}

async function ask(peer: Peer, t: "read" | "command", kind: string, payload: Frame, id?: string) {
  const sent = id ?? randomUUID();
  peer.send({ t, id: sent, kind, payload });
  let answer = await peer.next();
  while (answer.id !== sent) answer = await peer.next();
  return answer;
}

async function review(peer: Peer, checkInId: string) {
  const answer = await ask(peer, "read", "checkin.get", { checkInId, review: true });
  const { runGuard } = answer.value as { runGuard: string };
  expect(runGuard).toMatch(/^[0-9a-f]{64}$/);
  return { checkInId, runGuard };
}

const run = (peer: Peer, payload: Frame, id?: string) =>
  ask(peer, "command", "checkin.run.reviewed", payload, id);

async function served(
  fields: Frame = {},
  before: (e: ReturnType<typeof setup>) => void = () => {},
) {
  const e = setup();
  const checkInId = e.ok("checkin.create", { ...blue, ...fields });
  before(e);
  const { port } = await serve(e.record, { clock: e.clock });
  const me = await owner(port);
  /** A press refused in `reason` leaves nothing but its receipt. */
  const refused = async (payload: Frame, reason: string, peer = me) => {
    const before = e.kept();
    expect(await run(peer, payload)).toMatchObject({ ok: false, reason });
    expect(e.kept()).toEqual(before);
  };
  return { ...e, checkInId, port, me, refused };
}

it("#6501: only the one routine read for review carries its guard", async () => {
  const e = await served();
  const { runGuard } = await review(e.me, e.checkInId);
  const plain = await ask(e.me, "read", "checkin.get", { checkInId: e.checkInId });
  const whole = await ask(e.me, "read", "checkin.get", { checkInId: e.checkInId, review: true });
  expect(whole.value).toEqual({ ...(plain.value as Frame), runGuard });
  expect(plain.value).not.toHaveProperty("runGuard");
  for (const review of [false, "true", 1, null]) {
    const answer = await ask(e.me, "read", "checkin.get", { checkInId: e.checkInId, review });
    expect(answer.value).toEqual(plain.value);
  }
  const list = await ask(e.me, "read", "checkins.list", { review: true });
  expect(JSON.stringify(list)).not.toContain("runGuard");
  expect(await ask(e.me, "read", "checkin.get", { checkInId: "none", review: true })).toMatchObject(
    { ok: false, reason: "That routine does not exist." },
  );
});

it("#6501: an unchanged routine runs once with the words that were reviewed", async () => {
  const e = await served();
  const payload = await review(e.me, e.checkInId);
  const next = () => e.record.view((state) => state.checkIn(e.checkInId)!.nextRunAt);
  const scheduled = next();
  const first = await run(e.me, payload, "press");
  expect(next()).toBe(scheduled);
  expect(first).toMatchObject({ ok: true, committed: true, runOutcome: "sent" });
  expect(e.said().map((each) => each.text)).toEqual([blue.text]);
  // Its answer can be lost: the same press again gives the first answer, and starts nothing.
  expect(await run(e.me, payload, "press")).toMatchObject({
    ...{ ok: true, committed: false, made: first.made, runOutcome: "sent" },
  });
  // Another review, or an unreviewed Run now, never takes that press's answer.
  const conflict = { ok: false, reason: "Command id conflict." };
  expect(await run(e.me, { ...payload, runGuard: "0".repeat(64) }, "press")).toMatchObject(
    conflict,
  );
  const { checkInId } = e;
  expect(await ask(e.me, "command", "checkin.run", { checkInId }, "press")).toMatchObject(conflict);
  // Neither does another press on that review, nor on a new one while the run goes on.
  await e.refused(payload, CHANGED);
  const again = await review(e.me, checkInId);
  expect(await run(e.me, again)).toMatchObject({ ok: true, runOutcome: "skipped-busy" });
  expect(next()).toBe(scheduled);
  expect(e.said()).toHaveLength(1);
});

it("#6501: an edit on another device stops the reviewed run, and a new review runs it", async () => {
  const e = await served();
  const payload = await review(e.me, e.checkInId);
  const other = await owner(e.port);
  const edit = { checkInId: e.checkInId, text: "Count green pots only." };
  expect(await ask(other, "command", "checkin.update", edit)).toMatchObject({ ok: true });
  await e.refused(payload, CHANGED);
  expect(await run(e.me, await review(e.me, e.checkInId))).toMatchObject({ ok: true });
  expect(e.said().map((each) => each.text)).toEqual([edit.text]);
  // Run now without a review is as it was, once that run is done.
  e.finish();
  const plain = await ask(e.me, "command", "checkin.run", { checkInId: e.checkInId });
  expect(plain).toMatchObject({ ok: true });
  expect(e.said()).toHaveLength(2);
});

it("#6501: a review ends once another window has run the routine, also when that run is over", async () => {
  const e = await served();
  const payload = await review(e.me, e.checkInId);
  const other = await owner(e.port);
  expect(await run(other, await review(other, e.checkInId))).toMatchObject({ runOutcome: "sent" });
  await e.refused(payload, CHANGED);
  e.finish();
  await e.refused(payload, CHANGED);
  expect(e.said()).toHaveLength(1);
  // Someone who sees that it ran can still run it again.
  expect(await run(e.me, await review(e.me, e.checkInId))).toMatchObject({ runOutcome: "sent" });
  expect(e.said()).toHaveLength(2);
});

it.each([
  ["name", { name: "Closing stock" }],
  ["last line of a long message", { text: `${"Count blue pots. ".repeat(500)}Then green.` }],
  ["space in its message", { text: `${blue.text}\n` }],
  ["time", { schedule: { ...daily, expression: "30 11 * * *" } }],
  ["target", { target: "one-task" }],
  ["brief", { purpose: "brief", reads: [{ kind: "tasks" }], deliver: { chat: true, phone: true } }],
])("#6501: a changed %s stops the reviewed run until it is put back", async (_, patch) => {
  const e = await served();
  const payload = await review(e.me, e.checkInId);
  e.ok("checkin.update", { checkInId: e.checkInId, ...patch });
  await e.refused(payload, CHANGED);
  const { botId: _bot, ...was } = blue;
  const plain = { target: "new-task", purpose: null };
  e.ok("checkin.update", { checkInId: e.checkInId, ...was, ...plain });
  expect(await run(e.me, payload)).toMatchObject({ ok: true });
  expect(e.said().map((each) => each.text)).toEqual([blue.text]);
});

it("#6501: a missing or malformed guard, or a same-named routine's, runs nothing", async () => {
  const e = await served();
  const twin = e.ok("checkin.create", blue);
  const { runGuard } = await review(e.me, e.checkInId);
  const { checkInId } = e;
  for (const guard of [undefined, null, "", 1, [runGuard], runGuard.toUpperCase(), "0".repeat(64)])
    await e.refused({ checkInId, runGuard: guard }, CHANGED);
  await e.refused({ checkInId: twin, runGuard }, CHANGED);
  await e.refused({ runGuard }, "That routine does not exist.");
});

it("#6501: time, misses, pauses and a save that changes nothing keep the review", async () => {
  const e = await served({ target: "one-task" });
  const { checkInId } = e;
  const tick = () => createCheckInScheduler({ record: e.record, clock: e.clock }).tick();
  // The first miss makes the chat its runs go to, which is then what the person reviews.
  e.clock.jump(5 * HOUR);
  tick();
  const chat = e.record.view((state) => state.checkIn(checkInId)!);
  expect(chat).toMatchObject({ lastStatus: "skipped-missed", taskId: expect.any(String) });
  const payload = await review(e.me, checkInId);
  e.clock.jump(24 * HOUR);
  tick();
  const now = e.record.view((state) => state.checkIn(checkInId)!);
  expect(now.nextRunAt).toBeGreaterThan(chat.nextRunAt!);
  e.ok("checkin.disable", { checkInId });
  e.ok("checkin.update", { checkInId, name: blue.name });
  e.ok("checkin.enable", { checkInId });
  expect(await review(e.me, checkInId)).toEqual(payload);
  expect(await run(e.me, payload)).toMatchObject({ ok: true });
  expect(e.said()).toEqual([{ text: blue.text, taskId: chat.taskId }]);
});

it("#6501: a review stands for one chat, and stops once that chat is another", async () => {
  const e = await served({ target: "one-task" });
  const { checkInId } = e;
  const fresh = await review(e.me, checkInId);
  expect(await run(e.me, fresh)).toMatchObject({ ok: true });
  const messages = e.said();
  expect(messages).toEqual([{ text: blue.text, taskId: expect.any(String) }]);
  const { taskId } = messages[0]!;
  // It would have gone to a new chat, and would go to that one now.
  await e.refused(fresh, CHANGED);
  e.finish();
  const there = await review(e.me, checkInId);
  expect(there).not.toEqual(fresh);
  expect(await run(e.me, there)).toMatchObject({ ok: true });
  expect(e.said().map((each) => each.taskId)).toEqual([taskId, taskId]);
});

it.each(["archive", "delete"])(
  "#6501: a routine whose chat was %sd can't be reviewed into a new chat",
  async (change) => {
    const e = await served({ target: "one-task" });
    const { checkInId } = e;
    const fresh = await review(e.me, checkInId);
    expect(await run(e.me, fresh)).toMatchObject({ ok: true });
    e.finish();
    const messages = e.said();
    expect(messages).toEqual([{ text: blue.text, taskId: expect.any(String) }]);
    const { taskId } = messages[0]!;
    const there = await review(e.me, checkInId);
    e.ok(`task.${change}`, { taskId });
    // Read now, after it: still named, with nothing to run it by.
    const read = await ask(e.me, "read", "checkin.get", { checkInId, review: true });
    expect(read).toMatchObject({ ok: true, value: { taskId, text: blue.text } });
    expect(read.value).not.toHaveProperty("runGuard");
    // Nor by the guard of that chat, of a new one, or none.
    for (const { runGuard } of [there, fresh, { runGuard: undefined }])
      await e.refused({ checkInId, runGuard }, NO_CHAT);
    if (change === "archive") {
      e.ok("task.restore", { taskId });
      expect(await review(e.me, checkInId)).toEqual(there);
      expect(await run(e.me, there)).toMatchObject({ ok: true });
      expect(e.said().at(-1)).toEqual({ text: blue.text, taskId });
      return;
    }
    // Run now without a review makes a new chat, as before, which can then be reviewed.
    const plain = await ask(e.me, "command", "checkin.run", { checkInId });
    expect(plain).toMatchObject({ ok: true });
    expect(e.said().at(-1)!.taskId).not.toBe(taskId);
    await review(e.me, checkInId);
  },
);

it("#6501: a deleted routine runs nothing, and one put back as it was still does", async () => {
  const e = await served();
  const payload = await review(e.me, e.checkInId);
  e.ok("checkin.remove", { checkInId: e.checkInId });
  await e.refused(payload, "That routine does not exist.");
  e.ok("checkin.restore", { checkInId: e.checkInId });
  expect(await run(e.me, payload)).toMatchObject({ ok: true });
});

it("#6501: a review gives nobody a run they couldn't start", async () => {
  const tokens: string[] = [];
  const e = await served({}, ({ record, db }) => {
    addPerson(db, "kit", "manager");
    addPerson(db, "sam");
    for (const person of ["kit", "sam", null])
      tokens.push(addDevice(record, db, person, ["read", "operate", "manage"]));
    tokens.push(addDevice(record, db, "kit", ["read"]));
  });
  const { checkInId } = e;
  const kits = e.ok("checkin.create", blue, { owner: false, person: "kit", allowed: "manage" });
  const peers = await Promise.all(tokens.map((token) => e.enter(e.port, token)));
  const [kit, sam, nobodys, readsOnly] = peers as [Peer, Peer, Peer, Peer];
  for (const [peer, id] of [
    [kit, checkInId],
    [sam, checkInId],
    [sam, kits],
    [nobodys, checkInId],
    [readsOnly, kits],
    [e.me, kits],
  ] as const) {
    const plain = await ask(peer, "command", "checkin.run", { checkInId: id });
    expect(plain).toMatchObject({ ok: false, reason: expect.any(String) });
    // Not even with the guard its own person was given.
    await e.refused(await review(id === kits ? kit : e.me, id), plain.reason as string, peer);
  }
  // Each is shown what a plain read shows them, and only its own person a guard.
  for (const peer of [e.me, ...peers])
    for (const id of [checkInId, kits]) {
      const plain = (await ask(peer, "read", "checkin.get", { checkInId: id })).value as Frame;
      const read = await ask(peer, "read", "checkin.get", { checkInId: id, review: true });
      const { runGuard, ...rest } = read.value as Frame;
      expect(rest).toEqual(plain);
      expect(runGuard === undefined).toBe(plain.cantReword === true);
    }
  const payload = await review(kit, kits);
  expect(await run(kit, payload)).toMatchObject({ ok: true });
  // A person made a Member since is refused, whatever they reviewed.
  e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
  await e.refused(payload, "Only a Manager or the owner can run a routine.", kit);
});

it("#6501: a routine the owner took as theirs since is reviewed again", async () => {
  const e = setup();
  const checkInId = e.record.commit({
    ...{ id: randomUUID(), kind: "checkin.create", payload: blue, at: e.clock.now() },
  }).receipt.made[0]!;
  const me = await owner((await serve(e.record, { clock: e.clock })).port);
  const payload = await review(me, checkInId);
  const change = e.record.view((state) => state.changeOf(checkInId));
  const shown = await ask(me, "read", "checkin.get", { checkInId });
  const { mark } = shown.value as Frame;
  expect(await ask(me, "command", "checkin.claim", { checkInId, mark })).toMatchObject({
    ok: true,
  });
  // Its runs may use the owner's accounts now, which its last change alone doesn't tell.
  expect(e.record.view((state) => state.changeOf(checkInId))).toBe(change);
  expect(await run(me, payload)).toMatchObject({ ok: false, reason: CHANGED });
  expect(e.said()).toEqual([]);
  expect(await run(me, await review(me, checkInId))).toMatchObject({ ok: true });
});

it("#6501: the weekly limit asks only for what is still as reviewed", async () => {
  const e = await served();
  const { checkInId } = e;
  const weekLimit = { tokens: 1000, pause: true, once: false };
  e.ok("bot.update", { botId: blue.botId, weekLimit });
  e.db
    .prepare(
      `INSERT INTO run_use (turn_id, ended_at, bot_id, agent, reported, part, tokens_read)
       VALUES ('used', ?, 'bot-1', 'codex', 1, 0, 5000)`,
    )
    .run(e.clock.now());
  const payload = await review(e.me, checkInId);
  const plain = await ask(e.me, "command", "checkin.run", { checkInId });
  expect(plain).toMatchObject({ ok: false, kind: "week-limit", weekLimit: { mayChange: true } });
  const { id: _, ...limit } = plain;
  expect(await run(e.me, payload)).toMatchObject(limit);
  // Run anyway: an edit while its box was open is refused for the edit.
  const past = { ...payload, pastWeekLimit: true };
  e.ok("checkin.update", { checkInId, text: "Count green pots only." });
  await e.refused(past, CHANGED);
  await e.refused(payload, CHANGED);
  e.ok("checkin.update", { checkInId, text: blue.text });
  expect(await run(e.me, past)).toMatchObject({ ok: true });
  expect(e.said().map((each) => each.text)).toEqual([blue.text]);
});

it("#6501: a held bot team's chat gives its own reason, and never a new chat", async () => {
  const e = await served();
  e.db.exec(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
    VALUES ('checker','Checker','null','codex','full',1,'ready')`);
  const members = [
    { botId: "bot-1", role: "Collect" },
    { botId: "checker", role: "Check" },
  ];
  const teamId = e.ok("botTeam.create", {
    ...{ name: "Stock", route: "open", leadBotId: "bot-1", members },
  });
  const taskId = e.ok("botTeam.chat", { teamId });
  const checkInId = e.ok("checkin.create", {
    ...blue,
    taskId,
    target: "one-task",
    purpose: "brief",
    reads: [{ kind: "tasks" }],
    deliver: { chat: true, phone: false },
  });
  const payload = await review(e.me, checkInId);
  e.ok("task.archive", { taskId });
  const held = await ask(e.me, "read", "checkin.get", { checkInId, review: true });
  expect(held.value).not.toHaveProperty("runGuard");
  const plain = await ask(e.me, "command", "checkin.run", { checkInId });
  expect(plain.reason).toMatch(/^The team or its chat changed\./);
  await e.refused(payload, plain.reason as string);
  e.ok("task.restore", { taskId });
  expect(await run(e.me, payload)).toMatchObject({ ok: true });
  expect(e.said()).toEqual([{ text: blue.text, taskId }]);
});

it("#6501: a review stands after the engine restarts, with no last change kept", async () => {
  const e = await served();
  // As for a routine from before changes were marked.
  e.db.exec("UPDATE check_ins SET change_id = NULL");
  const payload = await review(e.me, e.checkInId);
  e.record.close();
  const record = openRecord(e.path);
  onTestFinished(() => record.close());
  const me = await owner((await serve(record, { clock: e.clock })).port);
  expect(await review(me, e.checkInId)).toEqual(payload);
  expect(await run(me, payload)).toMatchObject({ ok: true });
});
