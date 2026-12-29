import assert from "node:assert/strict";
import { parseBridgeCommand, type NewRoutine } from "@clawtrate/core";
import { it } from "vitest";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const commandId = "monday-invoices";
const message =
  "  Ask me for this week’s invoice here. Wait for me to attach it.\n" +
  "Give Poppy a copy and ask her to check shipping and credits. Wait for her answer. " +
  "Draft a correction here with both totals. If she can’t check it, tell me.\n" +
  "Send nothing outside the team.\n";

const weekly = (botId: string): NewRoutine => ({
  botId,
  name: "Monday invoices",
  text: message,
  schedule: {
    kind: "cron",
    expr: "0 8 * * 1",
    tz: "America/New_York",
    everyMs: null,
    at: null,
    name: null,
  },
  target: "other",
  delivery: "none",
});

const sent = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
const writes = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && String(frame.kind).startsWith("checkin."));

async function invoices(options: Parameters<typeof peer>[1] = {}) {
  const { address, clock } = await engine([]);
  clock.step(Date.parse("2026-12-25T12:00:00Z") - clock.now());
  const me = await peer(address, options);
  const botId = await bot(me, "Juniper");
  const helper = await bot(me, "Poppy");
  const { teamId } = await me.apply({
    type: "createBotTeam",
    stamp: stamp(me.client),
    team: {
      name: "Invoices",
      goal: "Check invoices.",
      example: "",
      leadBotId: botId,
      route: "lead",
      members: [
        { botId, role: "Draft a correction." },
        { botId: helper, role: "Check the total." },
      ],
    },
  });
  const { key: taskId } = await me.apply({
    type: "openBotTeamChat",
    teamId,
    stamp: stamp(me.client),
  });
  const { key: other } = await me.apply({ type: "newTask", botId, label: "Invoices" });
  await me.apply({ type: "openSession", key: taskId });
  const tasks = me.client.state.tasksByBot[botId]!;
  assert.deepEqual(
    tasks
      .filter((task) => task.title === "Invoices")
      .map((task) => task.key)
      .sort(),
    [taskId, other].sort(),
  );
  const teamRevision = me.client.state.botTeams!.find((team) => team.id === teamId)!.revision;
  const where = { taskId, botId, teamId, teamRevision };
  const read = () => ({ type: "readTeamRoutine" as const, ...where, stamp: stamp(me.client) });
  const create = (guard: string) => ({
    type: "createTeamRoutine" as const,
    taskId,
    teamId,
    teamRevision,
    guard,
    commandId,
    stamp: stamp(me.client),
    input: weekly(botId),
  });
  const list = async () => (await me.apply({ type: "readBotRoutines", botId })).routines;
  return { me, where, read, create, list };
}

async function reconnect(me: Peer) {
  me.sockets.at(-1)!.socket.terminate();
  await until(me.client, (state) => state.connection.status === "reconnecting");
  me.clock.advance(RETRY_FIRST_MS);
  await connected(me.client);
}

// A server that knows only the ordinary fields would happily save an unbound routine.
function ignoreTeamFields(frame: Record<string, unknown>) {
  if (frame.kind !== "checkin.create") return;
  const { botId, name, text, schedule, target } = frame.payload as Record<string, unknown>;
  frame.payload = { botId, name, text, schedule, target };
}

/** The welcome of an engine from before it could schedule in a team's chat. */
function beforeTeamRoutines(frame: Record<string, unknown>) {
  if (frame.t === "welcome") delete frame.teamRoutines;
}

it("#6499: an older engine gets no write, even if ordinary creates would silently lose the chat", async () => {
  const { me, read, create, list } = await invoices({
    rewrite: ignoreTeamFields,
    reshape: beforeTeamRoutines,
  });
  assert.equal(me.client.state.connection.routineGuards, true);
  assert.equal(me.client.state.connection.teamRoutines, false);
  assert.equal(await me.apply(read()), null);
  assert.equal((await me.apply(create("a".repeat(64)))).status, "not-sent");
  assert.deepEqual(sent(me, "checkin.team"), []);
  assert.deepEqual(writes(me), []);
  assert.deepEqual(await list(), []);
});

it("#6499: a downgrade after Save never retries the pending write or accepts the old review", async () => {
  const sentOnce = Promise.withResolvers<void>();
  let older = false;
  const { me, read, create, list } = await invoices({
    rewrite: ignoreTeamFields,
    reshape(frame) {
      if (older) beforeTeamRoutines(frame);
    },
    withhold(frame) {
      if (older || frame.kind !== "checkin.team.create") return false;
      sentOnce.resolve();
      return true;
    },
  });
  assert.equal(me.client.state.connection.teamRoutines, true);
  const review = await me.apply(read());
  assert.ok(review);
  const pending = me.apply(create(review.guard));
  await Promise.race([sentOnce.promise, pending]);
  assert.deepEqual(
    writes(me).map((frame) => frame.kind),
    ["checkin.team.create"],
  );
  older = true;
  await reconnect(me);
  assert.equal((await pending).status, "unknown");
  assert.equal(await me.apply(read()), null);
  assert.equal((await me.apply(create(review.guard))).status, "not-sent");
  assert.equal(sent(me, "checkin.team").length, 2);
  assert.equal(writes(me).length, 1);
  assert.deepEqual(await list(), []);
});

it("#6499: a create lost before the engine goes again after a rename, is refused, and only a new one makes the routine", async () => {
  const gone = Promise.withResolvers<void>();
  let lost = true;
  const { me, where, read, create, list } = await invoices({
    withhold(frame) {
      if (!lost || frame.kind !== "checkin.team.create") return false;
      gone.resolve();
      return true;
    },
  });
  const review = await me.apply(read());
  assert.ok(review);
  const pending = me.apply(create(review.guard));
  await Promise.race([gone.promise, pending]);
  await reconnect(me);
  assert.equal((await pending).status, "unknown");
  lost = false;
  const [team] = me.client.state.botTeams!;
  await me.apply({
    type: "updateBotTeam",
    ...{ teamId: where.teamId, revision: team!.revision, stamp: stamp(me.client) },
    team: { ...team!, goal: team!.goal!, example: "", name: "Bills", leadBotId: where.botId },
  });
  const again = { ...create(review.guard), again: true as const };
  // The engine settles the id: refused now, it stays refused.
  assert.equal((await me.apply(again)).status, "refused");
  assert.equal((await me.apply(again)).status, "refused");
  const [first, second, third] = writes(me);
  assert.deepEqual([second, third], [first, first]);
  assert.deepEqual(await list(), []);

  const teamRevision = me.client.state.botTeams![0]!.revision;
  assert.notEqual(teamRevision, where.teamRevision);
  const now = await me.apply({ ...read(), teamRevision });
  assert.ok(now);
  const made = await me.apply({ ...create(now.guard), teamRevision, commandId: "second-invoices" });
  assert.ok(made.status === "saved");
  assert.deepEqual(await list(), [made.routine]);
  assert.equal(made.routine.sharedSessionKey, where.taskId);
});

it("#6499: a create sent again still needs the right, the connection and an engine that can", async () => {
  let shape = (_: Record<string, unknown>) => {};
  const { me, read, create } = await invoices({ reshape: (frame) => shape(frame) });
  const review = await me.apply(read());
  assert.ok(review);
  const again = () => ({ ...create(review.guard), again: true as const });
  const stale = { ...stamp(me.client), target: me.client.state.connection.target + 1 };
  assert.equal((await me.apply({ ...again(), stamp: stale })).status, "not-sent");
  shape = beforeTeamRoutines;
  await reconnect(me);
  assert.equal((await me.apply(again())).status, "not-sent");
  shape = (frame) => {
    if (frame.t === "welcome") frame.scopes = ["read"];
  };
  await reconnect(me);
  assert.equal((await me.apply(again())).status, "not-sent");
  assert.deepEqual(writes(me), []);
});

it("#6499: a stale target and a read-only connection cannot review or create a team routine", async () => {
  let readOnly = false;
  const { me, read, create, list } = await invoices({
    reshape(frame) {
      if (readOnly && frame.t === "welcome") frame.scopes = ["read"];
    },
  });
  const review = await me.apply(read());
  assert.ok(review);
  const stale = { ...stamp(me.client), target: me.client.state.connection.target + 1 };
  assert.equal(await me.apply({ ...read(), stamp: stale }), null);
  assert.equal((await me.apply({ ...create(review.guard), stamp: stale })).status, "not-sent");
  readOnly = true;
  await reconnect(me);
  assert.equal(me.client.state.connection.canManage, false);
  assert.equal(await me.apply(read()), null);
  assert.equal((await me.apply(create(review.guard))).status, "not-sent");
  assert.equal(sent(me, "checkin.team").length, 1);
  assert.deepEqual(writes(me), []);
  assert.deepEqual(await list(), []);
});

it("#6499: a refused team guard never falls back to an ordinary create", async () => {
  const { me, read, create, list } = await invoices({
    rewrite(frame) {
      ignoreTeamFields(frame);
      if (frame.kind === "checkin.team.create") {
        const payload = frame.payload as Record<string, unknown>;
        const original = String(payload.guard);
        payload.guard = (original[0] === "a" ? "b" : "a") + original.slice(1);
      }
    },
  });
  const review = await me.apply(read());
  assert.ok(review);
  const guard = (review.guard[0] === "a" ? "b" : "a") + review.guard.slice(1);
  assert.equal((await me.apply(create(guard))).status, "not-sent");
  assert.deepEqual(writes(me), []);
  const result = await me.apply(create(review.guard));
  assert.equal(result.status, "refused");
  assert.deepEqual(
    writes(me).map((frame) => frame.kind),
    ["checkin.team.create"],
  );
  assert.equal(
    await me.apply({ type: "readRoutineCreate", commandId, stamp: stamp(me.client) }),
    null,
  );
  assert.deepEqual(await list(), []);
});

it("#6499: losing an accepted reply and retrying the same command saves the exact Monday message once in the reviewed chat", async () => {
  const { me, where, read, create, list } = await invoices();
  assert.deepEqual(parseBridgeCommand(read()), read());
  const review = await me.apply(read());
  assert.ok(review);
  assert.match(review.guard, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    sent(me, "checkin.team").map((frame) => frame.payload),
    [where],
  );
  const save = create(review.guard);
  assert.deepEqual(parseBridgeCommand(save), save);
  const held = Promise.withResolvers<void>();
  me.hold.when = (frame) => frame.t === "result" && frame.id === commandId;
  me.hold.onHeld = held.resolve;
  const pending = me.apply(save);
  await Promise.race([held.promise, pending]);
  const result = me.hold.frames[0]?.frame;
  assert.ok(result?.ok && result.committed && Array.isArray(result.made));
  const [id] = result.made as unknown[];
  assert.ok(typeof id === "string" && id.length > 0);
  me.hold.when = null;
  await reconnect(me);
  assert.equal((await pending).status, "unknown");
  const receipt = await me.apply({ type: "readRoutineCreate", commandId, stamp: stamp(me.client) });
  assert.equal(receipt, id);
  assert.deepEqual(
    sent(me, "checkin.created").map((frame) => frame.payload),
    [{ commandId }],
  );
  assert.equal(writes(me).length, 1);
  const before = await list();
  assert.equal(before.length, 1);
  assert.equal(before[0]!.id, receipt);
  assert.equal(before[0]!.sharedSessionKey, where.taskId);
  assert.equal(before[0]!.text, message);
  const retry = await me.apply(create(review.guard));
  assert.ok(retry.status === "saved");
  const expected = {
    t: "command",
    id: commandId,
    kind: "checkin.team.create",
    payload: {
      ...where,
      guard: review.guard,
      name: save.input.name,
      text: message,
      schedule: { kind: "cron", expression: "0 8 * * 1", timeZone: "America/New_York" },
      target: "one-task",
    },
  };
  assert.deepEqual(writes(me), [expected, expected]);
  const routines = await list();
  assert.deepEqual(routines, before);
  assert.deepEqual(routines, [retry.routine]);
  assert.equal(retry.routine.name, save.input.name);
  assert.equal(retry.routine.id, id);
  assert.equal(retry.routine.botId, where.botId);
  assert.equal(retry.routine.sharedSessionKey, where.taskId);
  assert.equal(retry.routine.text, message);
  assert.equal(retry.routine.textCut, false);
  assert.equal(retry.routine.delivery, "none");
  assert.equal(retry.routine.target, "other");
  assert.deepEqual(retry.routine.schedule, save.input.schedule);
  assert.equal(retry.routine.nextRunAt, Date.parse("2026-12-28T13:00:00Z"));
  assert.equal(retry.routine.lastRunAt, null);
});
