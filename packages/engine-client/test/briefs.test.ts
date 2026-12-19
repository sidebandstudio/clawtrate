// Brief routines and the briefs they publish, through the session, against a real engine in this
// process with the scripted agent: a brief routine is made and edited with the engine's own
// routine commands and nothing else, its brief fields come back with the routines the app lists,
// and the brief its run publishes is folded beside the reply's words, also for a second viewer and
// after the connection comes back. Answering from a brief is the question's own `request.answer`.
// An engine whose welcome doesn't say it keeps briefs is sent nothing of one.
import type { ScriptStep } from "@clawtrate/agents";
import type { ClawtrateState, NewBriefRoutine, RoutineSchedule } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const WEEKDAYS: RoutineSchedule = {
  kind: "cron",
  expr: "30 7 * * 1-5",
  tz: "America/New_York",
  everyMs: null,
  at: null,
  name: null,
};

/** Where the test engine's clock starts (`manualClock`). */
const ENGINE_START = 1_000_000;

const briefRoutine = (botId: string): NewBriefRoutine => ({
  botId,
  name: "Morning brief",
  text: "Write my brief.",
  schedule: WEEKDAYS,
  target: "other",
  reads: [{ kind: "questions" }],
  deliver: { chat: true, phone: true },
});

/** The routine commands this client sent the engine, in order. */
const routineWrites = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.t === "command" && String(frame.kind).startsWith("checkin."))
    .map((frame) => ({ kind: frame.kind, payload: frame.payload }));

const commands = (me: Peer) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.t === "command");

const listed = (state: ClawtrateState, id: string) =>
  state.routines.routines.find((each) => each.id === id);

const briefItem = (state: ClawtrateState, key: string) =>
  state.transcripts[key]?.items.findLast((each) => each.routineBrief !== undefined);

/**
 * Ada's task waiting on her question, and Wren. The scripted agent plays a session's first turn
 * from `turns[0]`, read as the turn starts: a test puts Wren's there once Ada's has started.
 */
async function setUp(options: Parameters<typeof peer>[1] = {}) {
  const turns: ScriptStep[][] = [
    [
      {
        type: "ask",
        id: "keep",
        kind: "question",
        prompt: "Keep two copies of the backup, or one?",
        options: [
          { id: "two", label: "Two copies" },
          { id: "one", label: "One copy" },
        ],
      },
      { type: "say", pieces: ["Keeping two."] },
    ],
  ];
  const { address } = await engine(turns);
  const me = await peer(address, options);
  const ada = await bot(me);
  const wren = await bot(me, "Wren", "Writes the morning brief.");
  const { key: asking } = await me.apply({ type: "newTask", botId: ada, label: "Backups" });
  await me.apply({ type: "openSession", key: asking });
  await me.apply({
    type: "sendMessage",
    key: asking,
    text: "Check last night's backup.",
    mode: "auto",
    attachmentIds: [],
  });
  const question = await until(me.client, (state) =>
    state.transcripts[asking]?.questions.find((each) => each.status === "pending"),
  );
  const request = me.client.record(asking)!.requests[0]!;
  await until(me.client, (state) => state.routines.status === "loaded");
  return { me, address, turns, ada, wren, asking, question, request };
}

describe("#3365: a brief routine through the session, on an engine that keeps briefs", () => {
  it("#3365: is made with the engine's checkin.create and its brief fields, listed with them, and edited with only the fields given", async () => {
    const { me, wren } = await setUp();
    expect(me.client.state.connection.briefs).toBe(true);
    const before = routineWrites(me).length;

    const made = await me.apply({
      type: "createBriefRoutine",
      input: briefRoutine(wren),
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const { id } = made.routine;
    const fields = {
      purpose: "brief",
      reads: [{ kind: "questions" }],
      deliver: { chat: true, phone: true },
    };
    expect(made.routine).toMatchObject({ botId: wren, name: "Morning brief", ...fields });
    expect(listed(me.client.state, id)).toMatchObject(fields);
    expect(routineWrites(me).slice(before)).toEqual([
      {
        kind: "checkin.create",
        payload: {
          botId: wren,
          name: "Morning brief",
          text: "Write my brief.",
          schedule: { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" },
          target: "one-task",
          ...fields,
        },
      },
    ]);

    const edited = await me.apply({
      type: "updateBriefRoutine",
      id,
      edit: {
        reads: [{ kind: "overnight" }, { kind: "questions" }],
        deliver: { chat: true, phone: false },
      },
      stamp: stamp(me.client),
    });
    expect(edited).toMatchObject({
      status: "saved",
      routine: {
        schedule: { expr: "30 7 * * 1-5" },
        reads: [{ kind: "overnight" }, { kind: "questions" }],
        deliver: { chat: true, phone: false },
      },
    });
    expect(routineWrites(me).at(-1)).toEqual({
      kind: "checkin.update",
      payload: {
        checkInId: id,
        reads: [{ kind: "overnight" }, { kind: "questions" }],
        deliver: { chat: true, phone: false },
      },
    });
    // The list, read again after the change on the engine, carries the brief fields as edited.
    expect(listed(me.client.state, id)).toMatchObject({
      reads: [{ kind: "overnight" }, { kind: "questions" }],
      deliver: { chat: true, phone: false },
    });
  });

  it("#3365: an ordinary edit of a brief routine's time sends no brief field, and what it reads stays", async () => {
    const { me, wren } = await setUp();
    const made = await me.apply({
      type: "createBriefRoutine",
      input: briefRoutine(wren),
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const original = {
      name: made.routine.name,
      text: made.routine.text,
      schedule: made.routine.schedule,
      target: made.routine.target,
      delivery: made.routine.delivery,
    };
    const edit = { ...original, schedule: { ...original.schedule, expr: "0 8 * * 1-5" } };
    const saved = await me.apply({
      type: "updateRoutine",
      id: made.routine.id,
      original,
      edit,
      expected: { ...original, updatedAt: made.routine.updatedAt },
      stamp: stamp(me.client),
    });
    expect(routineWrites(me).at(-1)).toEqual({
      kind: "checkin.update",
      payload: {
        checkInId: made.routine.id,
        schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone: "America/New_York" },
      },
    });
    expect(saved).toMatchObject({
      status: "saved",
      routine: {
        schedule: { expr: "0 8 * * 1-5" },
        purpose: "brief",
        reads: [{ kind: "questions" }],
        deliver: { chat: true, phone: true },
      },
    });
  });

  it("#3365: folds the brief its run published beside the reply's words, for a second viewer and after the connection comes back, and answers its question with one request.answer", async () => {
    const { me, address, turns, ada, wren, asking, question, request } = await setUp();
    // Ada's routine due later today, by the engine's clock (UTC, a routine that is not a cron).
    const due = ENGINE_START + 60 * 60_000;
    const water = await me.apply({
      type: "createRoutine",
      input: {
        botId: ada,
        name: "Water check",
        text: "Check the soil.",
        schedule: {
          ...WEEKDAYS,
          kind: "at",
          expr: null,
          tz: null,
          at: new Date(due).toISOString(),
        },
        target: "isolated",
        delivery: "none",
      },
      key: "water",
      stamp: stamp(me.client),
    });
    if (water.status !== "saved") throw new Error(`not saved: ${JSON.stringify(water)}`);
    const made = await me.apply({
      type: "createBriefRoutine",
      input: { ...briefRoutine(wren), reads: [{ kind: "questions" }, { kind: "routines" }] },
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const { id } = made.routine;
    const asked = { turn_id: request.turnId, id: request.id };
    // A session's turns play the scripts in order: Ada's first has started, so each of Wren's
    // brief runs plays this one, which cites the question still waiting.
    const publish: ScriptStep[] = [
      {
        type: "tool",
        id: "publish",
        tool: "publish_brief",
        input: {
          title: "Thursday brief",
          needs_you: [
            {
              text: "Ada asks whether to keep two copies of the backup.",
              sources: [{ kind: "request", ...asked }],
              answers: [asked],
            },
          ],
          today: [
            {
              text: "Ada checks the soil at one.",
              sources: [{ kind: "routine", id: water.routine.id }],
            },
          ],
          overnight: [],
        },
      },
    ];
    turns.splice(0, 1, publish, publish);
    const runNow = () =>
      me.apply({
        type: "runRoutineNow",
        id,
        listedOn: me.client.state.routines.listedOn,
        stamp: stamp(me.client),
      });
    await runNow();
    // The routine's runs go to one task, its bot's chat, named once its first run made it.
    const routine = await until(me.client, (state) => {
      const now = listed(state, id);
      return now?.sharedSessionKey !== undefined && now.lastTurn === "done" && now;
    });
    const key = routine.sharedSessionKey!;
    await me.apply({ type: "openSession", key });

    const expected = {
      routineId: id,
      title: "Thursday brief",
      needsYou: [
        {
          text: "Ada asks whether to keep two copies of the backup.",
          sources: [
            {
              kind: "request",
              turnId: request.turnId,
              requestId: request.id,
              taskId: asking,
              botId: expect.any(String),
            },
          ],
          answers: [{ turnId: request.turnId, requestId: request.id, taskId: asking }],
        },
      ],
      // A routine due today has no task: its routine, its bot and when it is due.
      today: [
        {
          text: "Ada checks the soil at one.",
          sources: [{ kind: "routine", routineId: water.routine.id, botId: ada, at: due }],
          answers: [],
        },
      ],
      overnight: [],
      read: {
        since: expect.any(Number),
        bots: 1,
        questions: { handed: 1, total: 1 },
        routines: { handed: 1, total: 1 },
      },
    };
    // From the task's first snapshot.
    const item = await until(me.client, (state) => briefItem(state, key));
    expect(item.routineBrief).toEqual(expected);
    // And from the event, as the next run publishes its brief while the task is open.
    await runNow();
    const live = await until(me.client, (state) => {
      const briefs = state.transcripts[key]?.items.filter((each) => each.routineBrief);
      return briefs?.length === 2 && briefs[1];
    });
    expect(live.routineBrief).toEqual(expected);
    // Its words are the whole markdown brief, as an app that reads no brief shows it.
    expect(item.blocks[0]).toMatchObject({ kind: "text" });
    expect((item.blocks[0] as { text: string }).text).toContain("Read 1 bot's work");

    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    expect((await until(other.client, (state) => briefItem(state, key))).routineBrief).toEqual(
      expected,
    );

    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    const back = await until(me.client, (state) => {
      const shown = state.transcripts[key];
      return shown?.behind !== true && briefItem(state, key);
    });
    expect(back.routineBrief).toEqual(expected);

    // The answer the row offers is that question's own card in its task: one write.
    const answer = expected.needsYou[0]!.answers[0]!;
    expect(question.id).toBe(`${answer.turnId}:${answer.requestId}`);
    const sentBefore = commands(me).length;
    await me.apply({
      type: "answerQuestion",
      key: answer.taskId,
      questionId: question.id,
      answers: { answer: [{ option: 0 }] },
    });
    expect(
      commands(me)
        .slice(sentBefore)
        .map((frame) => frame.kind),
    ).toEqual(["request.answer"]);
    await until(
      me.client,
      (state) => state.transcripts[asking]?.questions[0]?.status === "answered",
    );
  });
});

describe("#3365: an engine whose welcome doesn't say it keeps briefs", () => {
  /** As an engine from before briefs sends them: no `briefs` in its welcome. */
  const older = (frame: Record<string, unknown>) => {
    if (frame.t === "welcome") delete frame.briefs;
  };

  it("#3365: answers each brief routine command NotAvailable and sends it nothing", async () => {
    const { me, wren } = await setUp({ reshape: older });
    expect(me.client.state.connection.briefs).toBe(false);
    const before = me.sockets.flatMap((socket) => socket.sent).length;

    const refused = await Promise.allSettled([
      me.apply({
        type: "createBriefRoutine",
        input: briefRoutine(wren),
        stamp: stamp(me.client),
      }),
      me.apply({
        type: "updateBriefRoutine",
        id: "routine-1",
        edit: { schedule: WEEKDAYS },
        stamp: stamp(me.client),
      }),
    ]);

    for (const each of refused) {
      expect(each.status).toBe("rejected");
      expect((each as PromiseRejectedResult).reason).toBeInstanceOf(NotAvailable);
    }
    expect(me.sockets.flatMap((socket) => socket.sent).slice(before)).toEqual([]);
    expect(me.client.state.routines.routines).toEqual([]);
  });
});
