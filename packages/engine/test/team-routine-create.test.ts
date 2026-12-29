import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createCheckInScheduler } from "../src/checkins/scheduler.ts";
import { reviewTeam } from "../src/checkins/team-create.ts";
import { ENGINE_PROTOCOL, openRecord } from "../src/index.ts";
import { turnAsks, type From } from "../src/turns/speaker.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const original: From = { owner: true, allowed: "owner" };
const manager: From = { owner: false, person: "kit", allowed: "manage" };
const lead = { botId: "bot-1", role: "Ask for the invoice" };
const helper = { botId: "checker", role: "Verify discounts and freight" };
const monday = Date.UTC(2026, 11, 28, 13);
const routine = {
  name: "Invoices",
  text:
    "  Ask for a fresh invoice.\n" +
    "Check credits. ".repeat(32) +
    "Send nothing outside the team.\n",
  schedule: { kind: "cron", expression: "0 8 * * 1", timeZone: "America/New_York" },
  target: "one-task",
};

function setup(from = original) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
    VALUES ('checker','Checker','null','codex','full',1,'ready'),
           ('other','Other','null','codex','full',1,'ready')`);
  const clock = manualClock();
  clock.jump(monday - 60_000);
  const ok = (kind: string, payload: Frame) => {
    const result = record.commit({ id: randomUUID(), kind, payload, from, at: clock.now() });
    expect(result.receipt.error).toBeNull();
    return result.receipt.made[0]!;
  };
  const botId = lead.botId;
  const team = { name: routine.name, route: "open", leadBotId: botId, members: [lead, helper] };
  const teamId = ok("botTeam.create", team);
  const taskId = ok("botTeam.chat", { teamId });
  const other = ok("botTeam.chat", { teamId });
  const selection = { taskId, botId, teamId, teamRevision: 1 };
  const update = (patch: Frame) => ok("botTeam.update", { teamId, revision: 1, ...patch });
  return { path, db, record, clock, ok, team, selection, taskId, teamId, other, update };
}

const create = "checkin.team.create";
async function request(peer: Peer, kind: string, payload: Frame, id: string = randomUUID()) {
  const t = kind === create ? "command" : "read";
  peer.send({ t, id, kind, payload });
  let answer = await peer.next();
  while (answer.id !== id) answer = await peer.next();
  return answer;
}

async function reviewed(peer: Peer, selection: Frame) {
  const answer = await request(peer, "checkin.team", selection);
  expect(answer).toMatchObject({ ok: true });
  expect(answer.value).toEqual({ guard: expect.stringMatching(/^[0-9a-f]{64}$/) });
  return { ...selection, ...routine, guard: (answer.value as { guard: string }).guard };
}

it("#6499: only a manager who can write here can review and save, even on an open connection", async () => {
  const e = setup(manager);
  addPerson(e.db, "kit", "manager");
  const token = addDevice(e.record, e.db, "kit", ["read", "operate", "manage"]);
  const limited = addDevice(e.record, e.db, "kit", ["read", "operate"]);
  const { port } = await serve(e.record, { clock: e.clock });
  const enter = async (credential: string) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    return peer;
  };
  const me = await enter(token);
  const payload = await reviewed(me, e.selection);
  const denied = async (peer: Peer) => {
    expect(await request(peer, "checkin.team", e.selection)).toMatchObject({ ok: false });
    expect(await request(peer, create, payload)).toMatchObject({ ok: false });
  };
  await denied(await owner(port));
  await denied(await enter(limited));
  // Even a caller that bypasses the wire must supply the authenticated writer.
  for (const from of [original, { ...manager, allowed: "operate" as const }]) {
    const result = e.record.commit({ kind: create, payload, from, id: randomUUID(), at: monday });
    expect(result.receipt.status).toBe("refused");
  }
  const saved = await request(me, create, payload);
  expect(saved).toMatchObject({ ok: true });
  const id = (saved.made as string[])[0]!;
  expect(e.record.view((state) => state.checkInFrom(id))).toBe("kit");
  expect(e.record.view((state) => state.checkInSpeaker(id).allowed)).toBe("manage");
  e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
  await denied(me);
  const stale = () =>
    e.record.commit({ kind: create, payload, from: manager, id: randomUUID(), at: monday });
  expect(stale().receipt.status).toBe("refused");
  e.db.exec("UPDATE people SET role = 'manager', removed_at = 1 WHERE id = 'kit'");
  expect(stale().receipt.status).toBe("refused");
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(1);
});

it("#6499: in another person's team chat nobody else can review or save, whatever their role", async () => {
  const e = setup(manager);
  addPerson(e.db, "kit", "manager");
  addPerson(e.db, "ada", "owner");
  addPerson(e.db, "lee", "manager");
  addPerson(e.db, "sam", "member");
  // The last is a device nobody was named for yet.
  const others = ["ada", "lee", "sam", null].map((person) => ({
    person,
    credential: addDevice(e.record, e.db, person, ["read", "operate", "manage"]),
  }));
  const { port } = await serve(e.record, { clock: e.clock });
  const review = e.record.view((state) => reviewTeam(state, e.selection, manager));
  if ("refused" in review) throw new Error(review.refused);
  const payload = { ...e.selection, ...routine, ...review.value };
  for (const { person, credential } of others) {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome", teamRoutines: true });
    for (const [kind, asked] of [
      ["checkin.team", e.selection],
      [create, payload],
    ] as const)
      expect(await request(peer, kind, asked), `${person} ${kind}`).toMatchObject({ ok: false });
  }
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(0);
});

it("#6499: a team create cannot fall back to an ordinary routine", async () => {
  const e = setup();
  const peer = await owner((await serve(e.record, { clock: e.clock })).port);
  const payload = { ...e.selection, ...routine, guard: "0".repeat(64) };
  const answer = await request(peer, create, payload);
  expect(answer).toMatchObject({ ok: false });
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(0);
  const { botId } = e.selection;
  expect(
    e.record.commit({
      id: randomUUID(),
      at: monday,
      kind: "checkin.create",
      payload: { ...routine, ...e.selection },
    }).receipt.status,
  ).toBe("refused");
  const id = randomUUID();
  const ordinary = e.record.commit({
    id,
    at: e.clock.now(),
    kind: "checkin.create",
    payload: { botId, ...routine },
  }).receipt.made[0]!;
  expect(await request(peer, "checkin.created", { commandId: id })).toMatchObject({
    value: ordinary,
  });
  expect(await request(peer, create, await reviewed(peer, e.selection), id)).toMatchObject({
    ok: false,
  });
  expect(e.record.view((state) => state.checkIn(ordinary)?.taskId)).toBeNull();
  e.ok("checkin.run", { checkInId: ordinary });
  const task = e.record.view((state) => state.checkIn(ordinary)?.taskId);
  expect(task).toEqual(expect.stringMatching(/\S/));
  expect(task).not.toBe(e.taskId);
  expect(task).not.toBe(e.other);
});

it("#6499: a lost reply and restart keep one exact Monday message in the reviewed chat", async () => {
  const e = setup();
  const { taskId, botId } = e.selection;
  const server = await serve(e.record, { clock: e.clock });
  const peer = await owner(server.port);
  const payload = await reviewed(peer, e.selection);
  const commandId = randomUUID();
  // Drop the answer after commit. Recovery knows only this random id.
  peer.send({ t: "command", kind: create, id: commandId, payload });
  const receipt = await request(peer, "checkin.created", { commandId });
  const checkInId = receipt.value as string;
  expect(checkInId).toEqual(expect.stringMatching(/\S/));
  expect(e.record.snapshot(taskId).turns).toHaveLength(0);
  await server.close();
  // Advance both task cursors past their team-open events so pruning can reach the create.
  for (const id of [taskId, e.other]) e.ok("task.pin", { taskId: id, pinned: true });
  e.record.prune(monday + 365 * 86_400_000);
  expect(e.db.prepare("SELECT 1 FROM events WHERE command_id = ?").get(commandId)).toBeUndefined();
  e.record.close();
  const record = openRecord(e.path);
  onTestFinished(() => record.close());
  const again = await owner((await serve(record, { clock: e.clock })).port);
  expect(await reviewed(again, e.selection)).toEqual(payload);
  expect(await request(again, "checkin.created", { commandId })).toMatchObject({
    value: checkInId,
  });
  expect(await request(again, create, payload, commandId)).toMatchObject({
    ok: true,
    committed: false,
    made: [checkInId],
  });
  for (const patch of [
    { text: routine.text.slice(0, 120) },
    { taskId: e.other },
    { schedule: Object.entries(routine.schedule).sort() },
  ])
    expect(await request(again, create, { ...payload, ...patch }, commandId)).toMatchObject({
      ok: false,
    });
  const saved = await request(again, "checkin.get", { checkInId });
  expect(saved.value).toMatchObject({
    ...routine,
    taskId,
    botId,
    madeBy: "person",
    enabled: true,
    nextRunAt: monday,
  });
  for (const privateValue of [helper.role, e.teamId, payload.guard])
    expect(JSON.stringify(saved)).not.toContain(privateValue);
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(1);
  const scheduler = createCheckInScheduler({ record, clock: e.clock });
  expect(scheduler.tick()).toBe(0);
  e.clock.jump(60_000);
  expect([scheduler.tick(), scheduler.tick()]).toEqual([1, 0]);
  expect(record.snapshot(taskId).messages).toMatchObject([{ text: routine.text, checkInId }]);
  expect(record.snapshot(taskId).turns).toHaveLength(1);
  expect(record.snapshot(e.other).messages).toHaveLength(0);
  expect(e.db.prepare("SELECT count(*) AS n FROM files").get()?.n).toBe(0);
  expect(record.view((state) => state.checkIn(checkInId)?.nextRunAt)).toBe(monday + 7 * 86_400_000);

  // Let the first run finish, then tick twice on the following Monday.
  const turnId = record.snapshot(taskId).turns[0]!.id;
  for (const [kind, payload] of [
    ["turn.begin", { turnId, subscriptionId: "codex" }],
    ["turn.hand", { turnId }],
    ["turn.end", { turnId, status: "finished" }],
  ] as const) {
    const result = record.commit({ id: randomUUID(), kind, payload, at: e.clock.now() });
    expect(result.receipt.error, kind).toBeNull();
  }
  e.clock.jump(7 * 86_400_000);
  expect([scheduler.tick(), scheduler.tick()]).toEqual([1, 0]);
  const repeated = record.snapshot(taskId);
  expect(repeated.turns).toMatchObject([{ status: "finished" }, { status: "queued" }]);
  expect(repeated.messages.filter((message) => message.checkInId === checkInId)).toMatchObject([
    { text: routine.text },
    { text: routine.text },
  ]);
  expect(record.snapshot(e.other).messages).toHaveLength(0);
  expect(e.db.prepare("SELECT count(*) AS n FROM files").get()?.n).toBe(0);
});

it("#6499: a weekly message keeps eight in the morning across both New York clock changes", async () => {
  for (const [before, after] of [
    [Date.UTC(2027, 2, 8, 13), Date.UTC(2027, 2, 15, 12)],
    [Date.UTC(2027, 10, 1, 12), Date.UTC(2027, 10, 8, 13)],
  ] as const) {
    const e = setup();
    e.clock.jump(before - 60_000 - e.clock.now());
    const peer = await owner((await serve(e.record, { clock: e.clock })).port);
    const answer = await request(peer, create, await reviewed(peer, e.selection));
    expect(answer.ok).toBe(true);
    const id = (answer.made as string[])[0]!;
    const next = () => e.record.view((state) => state.checkIn(id)?.nextRunAt);
    const scheduler = createCheckInScheduler({ record: e.record, clock: e.clock });
    expect(next()).toBe(before);
    expect(scheduler.tick()).toBe(0);
    e.clock.jump(60_000);
    expect(scheduler.tick()).toBe(1);
    expect(next()).toBe(after);
    expect(e.record.snapshot(e.taskId).messages).toMatchObject([
      { text: routine.text, checkInId: id },
    ]);
    expect(e.db.prepare("SELECT count(*) AS n FROM files").get()?.n).toBe(0);
  }
});

it("#6499: a review selects one active team root and accepts only exact text and schedule fields", async () => {
  const e = setup();
  const peer = await owner((await serve(e.record, { clock: e.clock })).port);
  const payload = await reviewed(peer, e.selection);
  const otherTeam = e.ok("botTeam.create", { ...e.team, name: "Other team" });
  const solo = e.ok("task.create", { botId: lead.botId });
  e.ok("message.send", { taskId: e.taskId, text: "Check the invoice." });
  const turnId = e.record.snapshot(e.taskId).turns[0]!.id;
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  const startedBy = { taskId: e.taskId, botId: lead.botId, turnId, tool: "message_bot" };
  const child = e.ok("task.start", { startedBy, botId: helper.botId, text: "Check." });
  expect(e.record.view((state) => state.botTeamChat(child)?.taskId)).toBe(e.taskId);
  const wrong = [
    { taskId: child, botId: helper.botId },
    { taskId: solo },
    { botId: helper.botId },
    { teamId: otherTeam },
    { teamRevision: "1" },
    { teamRevision: 2 },
    { person: "kit" },
  ];
  for (const patch of wrong)
    expect(await request(peer, "checkin.team", { ...e.selection, ...patch })).toMatchObject({
      ok: false,
    });
  for (const patch of [
    ...wrong,
    { taskId: e.other },
    { guard: null },
    { guard: [payload.guard] },
    { guard: "" },
    { target: null },
    { target: "new-task" },
    { target: undefined },
    { taskId: undefined },
    { teamId: undefined },
    { teamRevision: undefined },
    { botId: undefined },
    { guard: undefined },
    { source: "import" },
    { madeBy: "person" },
    { purpose: "brief" },
    { purpose: null },
    { deliver: { chat: true, phone: false } },
    { files: [] },
    { attachments: ["invoice"] },
    { proposal: {} },
    { reads: [] },
    { name: "  Name" },
    { text: ["Check"] },
    { text: " " },
    { text: "a\0b" },
    { text: "\ud800" },
    { text: "é".repeat(32_769) },
    { schedule: { ...routine.schedule, files: ["invoice"] } },
  ]) {
    const id = randomUUID();
    expect(await request(peer, create, { ...payload, ...patch }, id)).toMatchObject({ ok: false });
    expect(await request(peer, "checkin.created", { commandId: id })).toMatchObject({
      value: null,
    });
  }
  expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(0);
});

it.each(["role", "roster", "lead", "route", "goal", "identity", "closed", "archived", "removed"])(
  "#6499: a change to the reviewed team before save refuses creation (%s)",
  async (change) => {
    const e = setup();
    const peer = await owner((await serve(e.record, { clock: e.clock })).port);
    const payload = await reviewed(peer, e.selection);
    if (change === "role") e.update({ members: [lead, { ...helper, role: "Draft" }] });
    if (change === "roster") e.update({ members: [lead, { ...helper, botId: "other" }] });
    if (change === "lead") e.update({ leadBotId: helper.botId });
    if (change === "route") e.update({ route: "lead" });
    if (change === "goal") e.update({ goal: "New instructions" });
    if (change === "identity") e.db.exec("UPDATE bots SET created_at = 2 WHERE id = 'checker'");
    if (change === "closed")
      e.db
        .prepare("UPDATE bots SET closed_to_json = ? WHERE id = 'checker'")
        .run(JSON.stringify("all"));
    if (change === "archived") e.ok("task.archive", { taskId: e.taskId });
    if (change === "removed") e.ok("botTeam.remove", { teamId: e.teamId });
    for (const teamRevision of [1, 2])
      expect(await request(peer, create, { ...payload, teamRevision })).toMatchObject({
        ok: false,
      });
    expect(e.db.prepare("SELECT count(*) AS n FROM check_ins").get()?.n).toBe(0);
  },
);

it.each(["lead", "roster", "role", "goal", "route", "removed", "archived"])(
  "#6499: a scheduled message is held, never sent as an ordinary one, once its team or chat changed (%s)",
  async (change) => {
    const e = setup();
    const peer = await owner((await serve(e.record, { clock: e.clock })).port);
    const saved = await request(peer, create, await reviewed(peer, e.selection));
    const id = (saved.made as string[])[0]!;
    if (change === "lead") e.update({ leadBotId: helper.botId });
    if (change === "roster") e.update({ members: [lead, { ...helper, botId: "other" }] });
    if (change === "role") e.update({ members: [lead, { ...helper, role: "Draft" }] });
    if (change === "goal") e.update({ goal: "New instructions" });
    if (change === "route") e.update({ route: "lead" });
    if (change === "removed") e.ok("botTeam.remove", { teamId: e.teamId });
    if (change === "archived") e.ok("task.archive", { taskId: e.taskId });
    const tasks = e.record.shell().tasks.map((task) => task.id);
    e.clock.jump(60_000);
    expect(createCheckInScheduler(e).tick()).toBe(0);
    expect(e.record.view((state) => state.checkIn(id))).toMatchObject({
      taskId: e.taskId,
      enabled: false,
      pausedReason: "team",
    });
    // Nothing went anywhere: no message in either chat, and no new task for the lead.
    expect(e.db.prepare("SELECT count(*) AS n FROM messages").get()?.n).toBe(0);
    expect(e.record.shell().tasks.map((task) => task.id)).toEqual(tasks);
  },
);

it.each(["queued", "retry"])(
  "#6499: a person's scheduled team message checks the team again as a %s run starts",
  async (stage) => {
    const e = setup();
    const peer = await owner((await serve(e.record, { clock: e.clock })).port);
    const payload = await reviewed(peer, e.selection);
    expect(await request(peer, create, payload)).toMatchObject({ ok: true });
    e.clock.jump(60_000);
    expect(createCheckInScheduler(e).tick()).toBe(1);
    let taskId = e.taskId;
    const last = () => e.record.snapshot(taskId).turns.at(-1)!;
    const turnId = last().id;
    if (stage === "retry") {
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      // A helper's handoff may retry at reset. The scheduled lead message itself cannot.
      const startedBy = { taskId, botId: lead.botId, turnId, tool: "message_bot" };
      taskId = e.ok("task.start", { startedBy, botId: helper.botId, text: "Check." });
      const id = last().id;
      e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
      const resetsAt = monday + 3_600_000;
      e.ok("turn.end", { turnId: id, status: "failed", failureKind: "usage-limit", resetsAt });
      e.ok("turn.retry.schedule", { turnId: id });
      e.clock.jump(3_600_000);
      e.ok("turn.retry", { turnId: id });
      expect(last()).toMatchObject({ retryOf: id });
    }
    expect(last().status).toBe("queued");
    e.update({ goal: "Different work" });
    e.ok("turn.begin", { turnId: last().id, subscriptionId: "codex" });
    expect(last()).toMatchObject({
      status: "failed",
      failureMessage: expect.stringMatching(/team/),
    });
    expect(e.record.snapshot(e.other).turns).toHaveLength(0);
  },
);

it("#6499: a review stays with its writer and revision even when the destination is unchanged", async () => {
  const e = setup();
  const token = addDevice(e.record, e.db, null, ["read", "operate", "manage"]);
  const { port } = await serve(e.record, { clock: e.clock });
  const me = await owner(port);
  const payload = await reviewed(me, e.selection);
  const device = await connect(port);
  device.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  expect(await device.next()).toMatchObject({ t: "welcome" });
  const separate = await reviewed(device, e.selection);
  expect(separate.guard).not.toBe(payload.guard);
  expect(await request(device, create, payload)).toMatchObject({ ok: false });
  expect(await request(me, create, separate)).toMatchObject({ ok: false });
  e.update({ name: "New label" });
  const current = { ...e.selection, teamRevision: 2 };
  expect(await request(me, create, { ...payload, ...current })).toMatchObject({ ok: false });
  const fresh = await reviewed(me, current);
  expect(fresh.guard).not.toBe(payload.guard);
  expect(await request(me, create, fresh)).toMatchObject({ ok: true });
});

it.each(["Stop", "timeout"])(
  "#6499: a scheduled team lead leaves no helper running after %s and restart, then delegates once when allowed",
  (how) => {
    const e = setup(manager);
    const { taskId, clock } = e;
    addPerson(e.db, "kit", "manager");
    e.record.deviceRows().setSharing(true);
    e.ok("bot.update", { botId: helper.botId, permissions: "ask" });
    const review = e.record.view((state) => reviewTeam(state, e.selection, manager));
    if ("refused" in review) throw new Error(review.refused);
    const checkInId = e.ok(create, { ...e.selection, ...routine, ...review.value });
    const personal = e.ok("task.create", { botId: lead.botId, title: routine.name });
    let record = e.record;
    const commit = (kind: string, payload: Frame, from?: From, id: string = randomUUID()) =>
      record.commit({ id, kind, payload, at: clock.now(), ...(from && { from }) });
    const ok = (kind: string, payload: Frame, from?: From) => {
      const { receipt } = commit(kind, payload, from);
      expect(receipt.error, kind).toBeNull();
      return receipt.made[0]!;
    };
    const begin = (id: string, botId: string, asks = false) => {
      const turnId = record.snapshot(id).turns.at(-1)!.id;
      ok("turn.begin", { turnId, subscriptionId: "codex" });
      ok("turn.hand", { turnId });
      expect(record.view((state) => turnAsks(state, botId, turnId))).toBe(asks);
      return turnId;
    };
    const ask = (turnId: string) => ({
      startedBy: { taskId, turnId, botId: lead.botId, tool: "message_bot" },
      botId: helper.botId,
      text: "Check the total.",
    });
    clock.jump(60_000);
    expect(createCheckInScheduler(e).tick()).toBe(1);
    const first = begin(taskId, lead.botId);
    const child = ok("task.start", ask(first));
    const turnId = begin(child, helper.botId, true);
    const card = { turnId, requestId: "freight" };
    ok("turn.request", {
      ...card,
      kind: "approval",
      status: "open",
      prompt: "Read the freight invoice?",
      options: [{ id: "allow_once", label: "Allow once" }],
    });
    expect(record.view((state) => state.openRequests(child))).toHaveLength(1);
    clock.jump(record.view((state) => state.settings().turnLimitMinutes) * 60_000);
    if (how === "Stop") ok("botTeam.stop", { taskId }, manager);
    else ok("turn.limit", { turnId: first, blocked: [turnId] });
    expect(record.snapshot(child).turns[0]?.stopRequested).toBe(true);
    expect(commit("task.start", ask(first)).receipt.status).toBe("refused");

    // Neither program has reported its end when the engine restarts.
    record.close();
    record = openRecord(e.path);
    onTestFinished(() => record.close());
    ok("turns.recover", {});
    const scheduler = createCheckInScheduler({ record, clock });
    expect(scheduler.tick()).toBe(0);
    expect(record.snapshot(taskId).turns).toMatchObject([
      { id: first, status: "stopped", handoffs: [{ taskId: child, stop: "stopped" }] },
    ]);
    expect(record.snapshot(child).turns).toMatchObject([{ id: turnId, status: "stopped" }]);
    expect(record.snapshot(child).requests).toMatchObject([{ status: "closed" }]);
    const late = { ...card, answer: { optionId: "allow_once" } };
    expect(commit("request.answer", late, manager).receipt.status).toBe("refused");

    // The helper closes to the lead before the next Monday.
    const run = (id: string) => commit("checkin.run", { checkInId }, manager, id);
    ok("bot.update", { botId: helper.botId, closedTo: [lead.botId] }, manager);
    clock.jump(monday + 7 * 86_400_000 - clock.now());
    expect(scheduler.tick()).toBe(0);
    expect(record.view((state) => state.checkIn(checkInId))).toMatchObject({
      taskId,
      enabled: false,
      pausedReason: "team",
    });
    expect(run(randomUUID()).receipt).toMatchObject({
      status: "refused",
      error: expect.stringMatching(/team/i),
    });

    // The manager allows ordinary work again. Replay one Run now whose receipt was lost.
    ok("bot.update", { botId: helper.botId, closedTo: [], permissions: "full" }, manager);
    expect(scheduler.tick()).toBe(0);
    clock.jump(1000);
    const press = randomUUID();
    expect(run(press).receipt.status).toBe("accepted");
    expect(run(press)).toMatchObject({ committed: false, receipt: { status: "accepted" } });
    const next = begin(taskId, lead.botId);
    const outsider = { ...ask(next), botId: "other" };
    expect(commit("task.start", outsider).receipt.status).toBe("refused");
    const fresh = ok("task.start", ask(next));
    expect(fresh).not.toBe(child);
    const reply = begin(fresh, helper.botId);
    ok("turn.message", { turnId: reply, messageId: "total", text: "Correct.", whole: true });
    ok("turn.end", { turnId: reply, status: "finished" });
    ok("handoff.replied", { taskId: fresh });
    ok("turn.end", { turnId: next, status: "finished" });
    expect(record.snapshot(taskId).turns).toMatchObject([
      { id: first, status: "stopped" },
      { id: next, status: "finished" },
    ]);
    expect(record.view((state) => state.tasksUnder(taskId))).toEqual([child, fresh]);
    const sent = record
      .snapshot(taskId)
      .messages.filter((message) => message.checkInId === checkInId);
    expect(sent.map(({ text }) => text)).toEqual([routine.text, routine.text]);
    expect(record.snapshot(taskId).requests).toEqual([]);
    expect(record.snapshot(fresh).requests).toEqual([]);
    expect(record.snapshot(personal).messages).toEqual([]);
    expect(record.snapshot(e.other).messages).toEqual([]);
    expect(record.view((state) => state.checkIn(checkInId))).toMatchObject({
      taskId,
      enabled: false,
      pausedReason: "person",
    });
    const tasks = record.shell().tasks.map(({ id }) => id);
    expect(tasks.toSorted()).toEqual([taskId, personal, e.other, child, fresh].toSorted());
    expect(record.snapshot(fresh).turns).toMatchObject([{ id: reply, status: "finished" }]);
    expect(record.view((state) => state.handoffOf(fresh))).toMatchObject({
      sourceTaskId: taskId,
      sourceTurnId: next,
      turnId: reply,
      stop: null,
    });
  },
);
