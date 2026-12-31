import assert from "node:assert/strict";
import { MAX_ENGINE_ROUTINE_TEXT_BYTES, type Routine } from "@clawtrate/core";
import { it } from "vitest";
import { ROUTINE_COMMANDS } from "../src/commands/routines.ts";
import { createRequests, EngineRefusal } from "../src/requests.ts";
import { NotAvailable, OutcomeUnknownError } from "../src/errors.ts";

const stamp = { gatewayId: "engine", target: 1 };
const id = "daily";
const runGuard = "abcd0123".repeat(8);
const text = "  Keep this private.\n" + "x".repeat(5000) + "\nWait for approval.  \n";
const detail = {
  id,
  runGuard,
  text,
  botId: "wren",
  name: "Daily report",
  schedule: { kind: "every", ms: 3600000, anchor: 10 },
  target: "one-task",
  taskId: "garden",
  enabled: true,
  pausedReason: null,
  nextRunAt: 3600010,
  lastRunAt: 42,
  lastStatus: "skipped-missed",
  lastError: null,
  madeBy: "person",
};
const review = { type: "readRoutine", id, stamp, review: true } as const;
const start = { type: "runRoutineNow", id, listedOn: 2, stamp, runGuard } as const;
const reviewed = { kind: "checkin.run.reviewed", payload: { checkInId: id, runGuard } };

function viewer() {
  const connection = {
    ...stamp,
    status: "connected",
    hello: 2,
    canOperate: true,
    canManage: false,
  };
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  const ids: string[] = [];
  const state = { connection, routines: { listedOn: 2, routines: [] as Routine[], revision: 0 } };
  const answers = {
    get: async (): Promise<unknown> => detail,
    run: async (): Promise<{ made: string[]; runOutcome?: string }> => ({
      made: ["mine"],
      runOutcome: "sent",
    }),
  };
  const read = async (kind: string, payload: unknown, once = false) => {
    reads.push({ kind, payload, once });
    if (kind === "checkin.get") return answers.get();
    if (kind === "checkins.list") return { checkIns: [{ id, pausedReason: null }], next: null };
    if (kind !== "checkin.runs") throw new Error(kind);
    return {
      runs: [
        { id: "miss", checkInId: id, status: "skipped-missed", slot: 10, firedAt: 42, turn: null },
        { id: "later", checkInId: id, status: "sent", taskId: "later-chat" },
        { id: "mine", checkInId: "other", status: "sent", taskId: "wrong" },
        { id: "mine", checkInId: id, status: "sent", taskId: "garden" },
      ],
      next: null,
    };
  };
  const client = {
    state,
    read,
    store: {
      update: (change: (value: typeof state) => typeof state) =>
        Object.assign(state, change(state)),
    },
    readNow: (kind: string, payload: unknown) => read(kind, payload, true),
    commandOnce: (kind: string, payload: unknown, commandId: string) => {
      ids.push(commandId);
      writes.push({ kind, payload });
      return answers.run();
    },
    command: (kind: string, payload: unknown) => {
      writes.push({ kind, payload, automaticRetry: true });
      return answers.run();
    },
  };
  const env = { client } as never;
  return { connection, reads, writes, answers, ids, client, env };
}

it("#6501: only an explicit review gets the guard and all the words, including the end after a missed run", async () => {
  const { env, reads } = viewer();
  const result = await ROUTINE_COMMANDS.readRoutine(review, env);
  assert.deepEqual(reads[0], {
    kind: "checkin.get",
    payload: { checkInId: id, review: true },
    once: true,
  });
  assert.ok(result);
  assert.equal(result.runGuard, runGuard);
  assert.equal(result.text, text);
  assert.equal(result.textCut, false);
  assert.equal(result.lastDueAt, 10);
  assert.equal(result.sharedSessionKey, "garden");
  assert.deepEqual(reads[1], {
    kind: "checkin.runs",
    payload: { checkInId: id, limit: 1 },
    once: true,
  });
  reads.length = 0;
  const ordinary = await ROUTINE_COMMANDS.readRoutine({ type: "readRoutine", id }, env);
  assert.deepEqual(reads[0], { kind: "checkin.get", payload: { checkInId: id }, once: false });
  assert.ok(ordinary && !("runGuard" in ordinary));
  const list = await ROUTINE_COMMANDS.readBotRoutines(
    { type: "readBotRoutines", botId: "wren" },
    env,
  );
  assert.deepEqual(list.routines, [ordinary]);
});

it("#6501: older records, missing access, another id and incomplete words never authorize Run now", async () => {
  const { env, answers, connection } = viewer();
  const { runGuard: _guard, ...older } = detail;
  assert.equal((await ROUTINE_COMMANDS.readRoutine(review, env))?.runGuard, runGuard);
  connection.hello++;
  for (const reply of [
    older,
    { ...detail, runGuard: "invalid" },
    { ...detail, text: ["preview"] },
    { ...detail, cantReword: true },
    { ...detail, pausedReason: "bot-removed" },
    { ...detail, id: "other" },
    { ...detail, text: "é".repeat(MAX_ENGINE_ROUTINE_TEXT_BYTES) },
  ]) {
    answers.get = async () => reply;
    const result = await ROUTINE_COMMANDS.readRoutine(review, env);
    assert.ok(!result?.runGuard);
    if (reply.id !== id) assert.equal(result, null);
    if (reply === older) assert.equal(result?.text, text);
  }
  answers.get = async () => {
    throw new EngineRefusal("That routine does not exist.");
  };
  assert.equal(await ROUTINE_COMMANDS.readRoutine(review, env), null);
});

it("#6501: a review cannot cross a reconnect or a machine change and requires operate access", async () => {
  const { env, connection, answers, reads, writes } = viewer();
  for (const change of [
    { target: 2 },
    { gatewayId: "elsewhere" },
    { status: "reconnecting" },
    { canOperate: false },
  ]) {
    const before = { ...connection };
    Object.assign(connection, change);
    assert.equal(await ROUTINE_COMMANDS.readRoutine(review, env), null);
    assert.equal((await ROUTINE_COMMANDS.runRoutineNow(start, env)).status, "not-sent");
    Object.assign(connection, before);
  }
  assert.deepEqual(reads, []);
  answers.get = async () => {
    connection.hello++;
    return detail;
  };
  assert.equal(await ROUTINE_COMMANDS.readRoutine(review, env), null);
  assert.equal((await ROUTINE_COMMANDS.runRoutineNow(start, env)).status, "not-sent");
  assert.deepEqual(writes, []);
});

it("#6501: reviewed starts keep the weekly refusal and override and name the run on this receipt", async () => {
  const { env, answers, writes, ids, client } = viewer();
  const weekLimit = {
    botId: "wren",
    botName: "Wren",
    tokens: 5000000,
    resetsAt: 1800000000000,
    mayChange: true,
  };
  answers.run = async () => {
    throw Object.assign(new EngineRefusal("Weekly limit"), { weekLimit });
  };
  assert.deepEqual(await ROUTINE_COMMANDS.runRoutineNow(start, env), {
    status: "refused",
    error: "Weekly limit",
    weekLimit,
  });
  answers.run = async () => ({ made: ["mine"], runOutcome: "sent" });
  assert.deepEqual(await ROUTINE_COMMANDS.runRoutineNow({ ...start, pastWeekLimit: true }, env), {
    status: "started",
    runId: "mine",
    sessionKey: "garden",
  });
  assert.deepEqual(writes, [
    reviewed,
    { ...reviewed, payload: { ...reviewed.payload, pastWeekLimit: true } },
  ]);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(client.state.routines.routines.length, 1);
  assert.ok(!("runGuard" in client.state.routines.routines[0]!));
});

it("#6501: a reviewed press that was skipped never opens a chat or reports a start", async () => {
  const { env, answers, writes } = viewer();
  answers.run = async () => ({ made: ["mine"], runOutcome: "skipped-busy" });
  assert.deepEqual(await ROUTINE_COMMANDS.runRoutineNow(start, env), { status: "already-running" });
  answers.run = async () => ({ made: [] });
  assert.equal((await ROUTINE_COMMANDS.runRoutineNow(start, env)).status, "unknown");
  assert.deepEqual(writes, [reviewed, reviewed]);
});

it("#6501: malformed, stale and unsupported reviews never fall back to ordinary Run now", async () => {
  const { env, answers, writes } = viewer();
  for (const bad of [null, undefined, "", runGuard.toUpperCase(), [runGuard]]) {
    const result = await ROUTINE_COMMANDS.runRoutineNow({ ...start, runGuard: bad } as never, env);
    assert.equal(result.status, "not-sent");
  }
  assert.deepEqual(writes, []);
  for (const error of [new EngineRefusal("Changed"), new NotAvailable()]) {
    answers.run = async () => {
      throw error;
    };
    assert.deepEqual(await ROUTINE_COMMANDS.runRoutineNow(start, env), {
      status: "refused",
      error: error.message,
    });
  }
  assert.deepEqual(writes, [reviewed, reviewed]);
});

it("#6501: a lost reviewed reply never replays on reconnect or lends its id to another press", async () => {
  const { client, env, connection } = viewer();
  const requests = createRequests("test");
  const sent: string[] = [];
  const send = (frame: { id: string }) => {
    sent.push(frame.id);
    return true;
  };
  Object.assign(client, {
    commandOnce: (kind: string, payload: Record<string, unknown>, key: string) =>
      requests.addOnce(kind, payload, key, send),
    command: (kind: string, payload: Record<string, unknown>) =>
      requests.add("command", kind, payload, send),
  });
  const pending = ROUTINE_COMMANDS.runRoutineNow(start, env);
  requests.dropped();
  connection.hello++;
  requests.resend(send, {});
  requests.fail();
  assert.equal((await pending).status, "unknown");
  assert.equal(sent.length, 1);
  const second = ROUTINE_COMMANDS.runRoutineNow({ ...start, listedOn: connection.hello }, env);
  requests.dropped();
  requests.fail();
  assert.equal((await second).status, "unknown");
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0], sent[1]);
});

it("#6501: a session retry can confirm only the same routine, guard and weekly choice", async () => {
  const { client, connection, answers, ids, writes } = viewer();
  const env = { client, routineStarts: new Map() } as never;
  answers.run = async () => {
    throw new OutcomeUnknownError();
  };
  const { runGuard: _guard, ...ordinary } = start;
  const press = (
    command: Omit<typeof ordinary, "id"> & { id: string; runGuard?: string; pastWeekLimit?: true },
  ) => ROUTINE_COMMANDS.runRoutineNow({ ...command, listedOn: connection.hello }, env);
  assert.equal((await press(start)).status, "unknown");
  connection.hello++;
  await press(ordinary);
  await press({ ...start, runGuard: "1".repeat(64) });
  await press({ ...start, pastWeekLimit: true });
  await press({ ...start, id: "other" });
  assert.equal(new Set(ids).size, 5);
  assert.deepEqual(writes[1], { kind: "checkin.run", payload: { checkInId: id } });
  answers.run = async () => ({ made: [], runOutcome: "sent" });
  assert.deepEqual(await press(start), { status: "started", retried: true, runId: null });
  assert.equal(ids[5], ids[0]);
});

it("#6501: a reviewed run confirmed before reconnect never opens a chat from the new connection", async () => {
  const { env, client, connection, writes } = viewer();
  const readNow = client.readNow;
  client.readNow = (kind, payload) => {
    const page = readNow(kind, payload);
    if (kind === "checkin.runs") connection.hello++;
    return page;
  };
  assert.deepEqual(await ROUTINE_COMMANDS.runRoutineNow(start, env), {
    status: "started",
    runId: null,
  });
  assert.deepEqual(writes, [reviewed]);
});
