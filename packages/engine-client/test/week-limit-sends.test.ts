// New work at a bot's weekly limit (#4659), by every way a person can start it, against a real
// engine in this process: refused with what the screen needs and nothing left behind, then sent
// once anyway, as a new command.
import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  parseBridgeCommand,
  refusedFiles,
  refusedWeekLimit,
  validateAttachmentMeta,
  type BridgeCommand,
  type NewRoutine,
} from "@clawtrate/core";
import { WEEK_SKIPPED } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const TOKENS = 1000;
const using = [
  { type: "say" as const, pieces: ["Done."] },
  {
    type: "usage" as const,
    of: "turn" as const,
    count: { tokens: { read: 1500, reread: 0, written: 0 } },
  },
];

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}
const NOTES = Buffer.from("Water the beds on Tuesday.\n");

const setLimit = (me: Peer, botId: string, tokens: number | null) =>
  me.apply({
    type: "setBotWeekLimit",
    botId,
    limit: tokens === null ? null : { tokens, pause: true, once: false },
    stamp: stamp(me.client),
  });

/** Ada, past her weekly limit, with the task whose run took her there open; Bo has no limit. */
async function atLimit() {
  const { address, agent, clock } = await engine([using, using, using]);
  const store = new HostStore();
  const me = await peer(address, { policy: { attachments: store } });
  const ada = await bot(me, "Ada");
  const bo = await bot(me, "Bo");
  const { key } = await me.apply({ type: "createTask", botId: ada, text: "Plan", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
  await setLimit(me, ada, TOKENS);
  await until(me.client, (state) => state.bots.find((each) => each.id === ada)?.weekLimit);
  return { me, ada, bo, key, store, agent, clock };
}

const commands = (me: Peer, kind: string) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && frame.kind === kind);
const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];

/**
 * `command` is refused at Ada's limit and leaves nothing; with `pastWeekLimit` it goes, as a new
 * `kind` command of the engine's. Try again (`asks` 5) can't tell this refusal from one the engine
 * kept from before, so each press goes under every id a press may have had, and then one of its own.
 */
async function refusedThenOnce(
  at: Awaited<ReturnType<typeof atLimit>>,
  command: BridgeCommand,
  kind: string,
  asks = 1,
) {
  const { me, ada, bo, key } = at;
  const tasks = () => [ada, bo].map((id) => me.client.state.tasksByBot[id]?.length ?? 0);
  const [before, said] = [tasks(), persons(me, key).length];
  const from = commands(me, kind).length;
  const error = await me.apply(command).then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(refusedWeekLimit(error)).toEqual({
    botId: ada,
    botName: "Ada",
    tokens: TOKENS,
    resetsAt: expect.any(Number),
    mayChange: true,
  });
  expect((error as Error).message).toBe(
    "Ada has used its 1,000 tokens this week. New work can start on Monday.",
  );
  expect([tasks(), persons(me, key).length]).toEqual([before, said]);
  expect(me.client.state.transcripts[key]?.outbox).toEqual([]);

  // As the screen sends it, through the bridge's check of a command.
  const answer = await me.apply(parseBridgeCommand({ ...command, pastWeekLimit: true }));
  const sent = commands(me, kind).slice(from);
  expect(sent).toHaveLength(2 * asks);
  const [first, once] = [sent.slice(0, asks), sent.at(-1)!];
  for (const { payload } of first) expect(payload).not.toHaveProperty("pastWeekLimit");
  expect(once.payload).toMatchObject({ pastWeekLimit: true });
  expect(first.map(({ id }) => id)).not.toContain(once.id);
  return answer;
}

describe("#4659: new work at a bot's weekly limit", () => {
  it("#4659: a message, a reply and one queued", async () => {
    const at = await atLimit();
    const { me, key } = at;
    const replyToId = persons(me, key)[0]!.id;
    const message = { type: "sendMessage" as const, key, attachmentIds: [] };
    await refusedThenOnce(at, { ...message, text: "Go on", mode: "auto" }, "message.send");
    await refusedThenOnce(
      at,
      { ...message, text: "This one", mode: "auto", replyToId },
      "message.send",
    );
    await refusedThenOnce(at, { ...message, text: "Then", mode: "queue" }, "message.send");
    await until(me.client, () => persons(me, key).length === 4);
  });

  it("#4659: a message with a file: the host still holds the file, and it goes with the send past the limit", async () => {
    const at = await atLimit();
    const { me, key, store } = at;
    const { id } = store.add(
      { fileName: "notes.txt", mimeType: "text/plain" },
      NOTES.byteLength,
      () => NOTES.toString("base64"),
    );
    await refusedThenOnce(
      at,
      { type: "sendMessage", key, text: "Look", mode: "auto", attachmentIds: [id] },
      "message.send",
    );
    const sent = await until(me.client, () => persons(me, key)[1]);
    expect(sent.files.map((file) => file.name)).toEqual(["notes.txt"]);
  });

  it("#4659: a composer's message with a file: the engine keeps the file with the draft, and that one goes past the limit", async () => {
    const at = await atLimit();
    const { me, key, store } = at;
    const { id } = store.add(
      { fileName: "notes.txt", mimeType: "text/plain" },
      NOTES.byteLength,
      () => NOTES.toString("base64"),
    );
    const message = { type: "sendMessage" as const, key, text: "Look", mode: "auto" as const };
    const error = await me.apply({ ...message, attachmentIds: [id], engineFiles: [] }).then(
      () => null,
      (failure: unknown) => failure,
    );
    // Both cross to the screen: the limit it was refused at, and what became of its file.
    expect(refusedWeekLimit(error)).toMatchObject({ tokens: TOKENS, mayChange: true });
    const files = refusedFiles(error);
    expect(files).toMatchObject({ kept: [{ id }], missing: [] });
    expect(store.missing([id])).toEqual([id]);

    const { file } = files!.kept[0]!;
    await me.apply(
      parseBridgeCommand({
        ...message,
        attachmentIds: [file.id],
        engineFiles: [file],
        pastWeekLimit: true,
      }),
    );
    const sent = await until(me.client, () => persons(me, key)[1]);
    expect(sent.files.map((each) => [each.id, each.name])).toEqual([[file.id, "notes.txt"]]);
    expect(persons(me, key)).toHaveLength(2);
  });

  it("#4659: a new chat's first message makes no chat when refused, and one write makes both; a bot with no limit is sent it as before", async () => {
    const at = await atLimit();
    const { me, ada } = at;
    const before = me.client.state.tasksByBot[ada]!.length;
    const { key } = (await refusedThenOnce(
      at,
      { type: "createTask", botId: ada, text: "Something new", label: null },
      "task.create",
    )) as { key: string };
    await until(me.client, (state) => state.tasksByBot[ada]!.length === before + 1);
    await me.apply({ type: "openSession", key });
    await until(me.client, () => persons(me, key)[0]?.text === "Something new");

    await me.apply({ type: "createTask", botId: at.bo, text: "Hello", label: null });
    expect(commands(me, "task.create").at(-1)!.payload).not.toHaveProperty("text");
    expect(commands(me, "message.send").at(-1)!.payload).toMatchObject({ text: "Hello" });
  });

  it("#4659: a message handed to the limited bot from another bot's chat", async () => {
    const at = await atLimit();
    const { me, ada, bo } = at;
    const { key } = await me.apply({ type: "createTask", botId: bo, text: "Hello", label: "Bo's" });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
    await refusedThenOnce(
      { ...at, key },
      { type: "sendMessage", key, text: "Ask her", mode: "auto", attachmentIds: [], handTo: ada },
      "task.handTo",
    );
  });

  it("#4659: Try again, also of a message that never reached the agent, whose first copy then goes", async () => {
    const at = await atLimit();
    const { me, key, agent } = at;
    const messageId = persons(me, key)[0]!.id;
    await refusedThenOnce(at, { type: "sendAgain", key, messageId }, "message.send", 5);
    await until(me.client, () => me.client.record(key)?.turns[1]?.status === "finished");

    const open = agent.openSession.bind(agent);
    agent.openSession = () => {
      agent.openSession = open;
      return Promise.reject(new Error("The program didn't start."));
    };
    await setLimit(me, at.ada, null);
    const other = await me.apply({ type: "createTask", botId: at.ada, text: "Two", label: "Two" });
    await me.apply({ type: "openSession", key: other.key });
    const turn = await until(me.client, () => {
      const found = me.client.record(other.key)?.turns[0];
      return found?.status === "failed" && found;
    });
    await setLimit(me, at.ada, TOKENS);
    await refusedThenOnce(
      { ...at, key: other.key },
      { type: "retryNotRun", key: other.key, runId: turn.id, stamp: stamp(me.client) },
      "message.send",
      5,
    );
    await until(me.client, () => persons(me, other.key).length === 1);
  });

  it("#4659: a new bot's first request, and words said on a call", async () => {
    const at = await atLimit();
    const { me, key } = at;
    await refusedThenOnce(
      at,
      { type: "sendSetupMessage", key, text: "Ask me", stamp: stamp(me.client), id: "setup-1" },
      "message.send",
    );
    const { callId } = await me.apply({ type: "startCall", key });
    await refusedThenOnce(at, { type: "sendSpoken", key, callId, text: "Hi" }, "message.send");
  });

  it("#4659: raised or removed, the same send goes with nothing about the limit in it", async () => {
    const { me, ada, key } = await atLimit();
    const send = () =>
      me.apply({ type: "sendMessage", key, text: "Go on", mode: "auto", attachmentIds: [] });
    await expect(send()).rejects.toThrow("Ada has used its 1,000 tokens this week.");
    await setLimit(me, ada, 1_000_000);
    await send();
    await setLimit(me, ada, TOKENS);
    await expect(send()).rejects.toThrow("Ada has used its 1,000 tokens this week.");
    await setLimit(me, ada, null);
    await send();
    for (const { payload } of commands(me, "message.send"))
      expect(payload).not.toHaveProperty("pastWeekLimit");
  });
});

describe("#4659: routines at a bot's weekly limit", () => {
  const routine = (botId: string, more: Partial<NewRoutine> = {}): NewRoutine => ({
    botId,
    name: "Morning check",
    text: "Look at the garden beds.",
    schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
    target: "isolated",
    delivery: "none",
    ...more,
  });
  const make = async (me: Peer, input: NewRoutine) => {
    const made = await me.apply({
      type: "createRoutine",
      input,
      key: randomUUID(),
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    return made.routine.id;
  };
  const rowOf = (me: Peer, id: string) =>
    me.client.state.routines.routines.find((each) => each.id === id);

  it("#4659: one time and not run says so, and Run now is refused, then runs once anyway; a repeating one says it was skipped", async () => {
    const { me, ada, clock } = await atLimit();
    await until(me.client, (state) => state.routines.status === "loaded");
    const at = new Date(clock.now() + 60_000).toISOString();
    const schedule = { kind: "at" as const, everyMs: null, expr: null, tz: null, at, name: null };
    const once = await make(me, routine(ada, { name: "Dentist", schedule }));
    const every = { kind: "every" as const, everyMs: 3_600_000, anchorMs: clock.now() };
    const hourly = await make(
      me,
      routine(ada, { schedule: { ...every, expr: null, tz: null, at: null, name: null } }),
    );
    // Each comes due as the clock reaches it: one passed by more than a few minutes is missed.
    clock.advance(60_000);
    await me.apply({ type: "refreshRoutines" });
    expect(rowOf(me, once)).toMatchObject({
      enabled: false,
      lastSkip: "week-limit",
      notRun: "week-limit",
    });
    clock.advance(3_540_000);
    await me.apply({ type: "refreshRoutines" });
    const skipped = rowOf(me, hourly);
    expect(skipped).toMatchObject({
      enabled: true,
      lastSkip: "week-limit",
      lastError: WEEK_SKIPPED,
    });
    expect(skipped).not.toHaveProperty("notRun");
    const { runs } = await me.apply({ type: "readRoutineRuns", id: hourly, offset: 0 });
    expect(runs[0]).toMatchObject({ status: "skipped", skip: "week-limit" });

    const run = (more: { pastWeekLimit?: true } = {}) =>
      me.apply({
        type: "runRoutineNow",
        id: once,
        listedOn: me.client.state.routines.listedOn,
        stamp: stamp(me.client),
        ...more,
      });
    expect(await run()).toEqual({
      status: "refused",
      error: "Ada has used its 1,000 tokens this week. New work can start on Monday.",
      weekLimit: expect.objectContaining({ botId: ada, mayChange: true }),
    });
    expect(rowOf(me, once)).toMatchObject({ notRun: "week-limit" });
    expect(await run({ pastWeekLimit: true })).toMatchObject({ status: "started" });
    expect(rowOf(me, once)).not.toHaveProperty("notRun");
  });
});
