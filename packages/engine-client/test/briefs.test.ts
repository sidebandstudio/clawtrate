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

  it("#5962: a shared engine stops offering empty checks but lets the owner turn them off", async () => {
    const { address } = await engine([], { people: true });
    const owner = await peer(address, { people: true });
    await until(owner.client, (state) => state.people !== undefined);
    expect(owner.client.state.connection.skipEmptyBriefs).toBe(true);
    const botId = await bot(owner);
    const input = briefRoutine(botId);
    const made = await owner.apply({
      type: "createBriefRoutine",
      input: { ...input, deliver: { ...input.deliver, skipEmpty: true } },
      stamp: stamp(owner.client),
    });
    if (made.status !== "saved") throw new Error("Expected a saved brief");
    const { code } = (await owner.client.call("person.invite", {
      name: "Robin",
      role: "member",
    })) as { code: string };
    const other = await peer(address, { pair: { code, name: "Phone" }, people: true });
    await until(other.client, (state) => state.connection.status === "connected");
    const again = await peer(address, { people: true });
    await until(again.client, (state) => state.routines.status === "loaded");
    expect(again.client.state.connection.skipEmptyBriefs).toBe(false);
    await until(owner.client, (state) => state.connection.skipEmptyBriefs === false);
    expect(
      await again.apply({
        type: "updateBriefRoutine",
        id: made.routine.id,
        edit: { deliver: { ...input.deliver, skipEmpty: false } },
        stamp: stamp(again.client),
      }),
    ).toMatchObject({ status: "saved" });
  });

  it("#5962: phone-only and schedule-only edits preserve the opt-in until an explicit false", async () => {
    const { me, wren } = await setUp();
    const deliver = { chat: true, phone: true, skipEmpty: true } as const;
    const made = await me.apply({
      type: "createBriefRoutine",
      input: { ...briefRoutine(wren), deliver },
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error("Expected a saved brief");
    const { id } = made.routine;
    expect(listed(me.client.state, id)?.deliver).toEqual(deliver);
    const phoneOff = { chat: true, phone: false } as const;
    const optedIn = { ...phoneOff, skipEmpty: true };
    for (const [edit, expected] of [
      [{ deliver: phoneOff }, optedIn],
      [{ schedule: { ...WEEKDAYS, expr: "0 8 * * 1-5" } }, optedIn],
      [{ deliver: { ...phoneOff, skipEmpty: false } }, phoneOff],
    ] as const) {
      const result = await me.apply({
        type: "updateBriefRoutine",
        id,
        edit,
        stamp: stamp(me.client),
      });
      expect(result.status).toBe("saved");
      expect(listed(me.client.state, id)?.deliver).toEqual(expected);
    }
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

describe("#3890: an engine whose welcome doesn't say it writes a proposal's receipt", () => {
  /** As an engine from before receipts, such as one rolled back to, sends them. */
  const older = (frame: Record<string, unknown>) => {
    if (frame.t === "welcome") delete frame.proposalReceipts;
  };
  const press = { messageId: "m1", proposalId: "p1", days: [1], time: "07:30", timeZone: "UTC" };

  it("#3890: is sent no press from a proposal's card, and makes nothing", async () => {
    const { me, wren } = await setUp({ reshape: older });
    expect(me.client.state.connection.proposalReceipts).toBe(false);
    const before = commands(me).length;
    const answers = await Promise.all([
      me.apply({
        type: "createBriefRoutine",
        input: briefRoutine(wren),
        proposal: press,
        stamp: stamp(me.client),
      }),
      me.apply({
        type: "updateBriefRoutine",
        id: "routine-1",
        edit: { schedule: WEEKDAYS },
        proposal: press,
        stamp: stamp(me.client),
      }),
    ]);
    expect(answers).toEqual([
      { status: "not-sent", reason: "gateway" },
      { status: "not-sent", reason: "gateway" },
    ]);
    expect(commands(me).slice(before)).toEqual([]);
    expect(me.client.state.routines.routines).toEqual([]);
  });
});

describe("#3558: a brief routine that names its chat", () => {
  /** The person's own chat with Wren, which the brief routine names. */
  async function wrensChat(me: Peer, wren: string) {
    const { key } = await me.apply({ type: "newTask", botId: wren, label: "Morning" });
    return key;
  }

  it("#3558: sends its taskId on checkin.create to an engine whose welcome says briefRoutines", async () => {
    const { me, wren } = await setUp();
    expect(me.client.state.connection.briefRoutines).toBe(true);
    const chat = await wrensChat(me, wren);
    const before = routineWrites(me).length;
    const made = await me.apply({
      type: "createBriefRoutine",
      input: { ...briefRoutine(wren), taskId: chat },
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    expect(routineWrites(me).slice(before)).toEqual([
      {
        kind: "checkin.create",
        payload: expect.objectContaining({ botId: wren, purpose: "brief", taskId: chat }),
      },
    ]);
    // The engine keeps it: its runs go to that chat.
    expect(made.routine.sharedSessionKey).toBe(chat);
  });

  it("#3558: leaves the taskId out for an engine whose welcome doesn't say briefRoutines, which would ignore it", async () => {
    const { me, wren } = await setUp({
      reshape(frame) {
        if (frame.t === "welcome") delete frame.briefRoutines;
      },
    });
    expect(me.client.state.connection.briefs).toBe(true);
    expect(me.client.state.connection.briefRoutines).toBe(false);
    const chat = await wrensChat(me, wren);
    const before = routineWrites(me).length;
    const made = await me.apply({
      type: "createBriefRoutine",
      input: { ...briefRoutine(wren), taskId: chat },
      stamp: stamp(me.client),
    });
    expect(made.status).toBe("saved");
    const sent = routineWrites(me).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("checkin.create");
    expect(sent[0]!.payload).not.toHaveProperty("taskId");
    // So its first run makes a task of its own.
    expect(made.status === "saved" && made.routine.sharedSessionKey).toBeFalsy();
  });

  for (const supported of [false, true]) {
    it(`#3558: after a port change a quiet create ${supported ? "cannot lose phone support" : "retries on the same older engine"}`, async () => {
      const first = await engine([]);
      let moved = false;
      const me = await peer(first.address, {
        reconnect: false,
        reshape(frame) {
          if (frame.t !== "welcome") return;
          if (supported && !moved) frame.briefRoutines = true;
          else delete frame.briefRoutines;
        },
        withhold: (frame) => !moved && frame.kind === "checkin.create",
      });
      const wren = await bot(me, "Wren", "Writes the morning brief.");
      const before = commands(me).length;
      const pending = me.apply({
        type: "createBriefRoutine",
        input: { ...briefRoutine(wren), deliver: { chat: true, phone: false } },
        stamp: stamp(me.client),
      });
      await expect.poll(() => commands(me).length).toBe(before + 1);
      await first.close();
      await until(me.client, (s) => s.connection.status === "reconnecting");
      const again = await engine([], { home: first.home });
      expect(again.address).not.toBe(first.address);
      moved = true;
      await me.client.connect({ url: again.address });
      const result = await pending;
      const sent = commands(me).slice(before);
      expect(sent).toHaveLength(supported ? 1 : 2);
      if (!supported) expect(sent[1]).toEqual(sent[0]);
      expect(result.status).toBe(supported ? "unknown" : "saved");
    });
  }

  for (const [choice, next, repeat] of [
    ["skip empty", "current", true],
    ["skip empty", "no skip empty", false],
    ["named chat", "current", true],
    ["named chat", "briefs only", false],
    ["phone off", "briefs only", false],
    ["phone off edit", "briefs only", false],
    ["legacy phone off", "briefs only", true],
    ["unnamed chat", "briefs only", true],
    ["unnamed chat", "no briefs", false],
  ] as const) {
    const issue = choice === "skip empty" ? "#5962" : "#3558";
    it(`${issue}: after a drop, ${choice} on an engine with ${next} support is ${repeat ? "retried once" : "left unconfirmed"}`, async () => {
      let dropped = false;
      let held = false;
      const { me, wren } = await setUp({
        reshape(frame) {
          if (frame.t !== "welcome") return;
          if (dropped && next === "no skip empty") delete frame.skipEmptyBriefs;
          if (
            (!dropped && choice !== "legacy phone off") ||
            next === "current" ||
            next === "no skip empty"
          )
            frame.briefRoutines = true;
          else delete frame.briefRoutines;
          if (dropped && next === "no briefs") delete frame.briefs;
        },
        withhold: (frame) => held && frame.t === "command",
      });
      const taskId = await wrensChat(me, wren);
      const input = briefRoutine(wren);
      const stampNow = stamp(me.client);
      let editId: string | undefined;
      if (choice === "phone off edit") {
        const made = await me.apply({ type: "createBriefRoutine", input, stamp: stampNow });
        if (made.status !== "saved") throw new Error("Expected a saved routine");
        editId = made.routine.id;
      }
      const before = commands(me).length;
      const off = { chat: true, phone: false } as const;
      held = true;
      const pending = editId
        ? me.apply({
            type: "updateBriefRoutine",
            id: editId,
            edit: { deliver: off },
            stamp: stampNow,
          })
        : me.apply({
            type: "createBriefRoutine",
            input: {
              ...input,
              ...(choice === "named chat" && { taskId }),
              ...(choice === "skip empty" && {
                deliver: { ...input.deliver, skipEmpty: true as const },
              }),
              ...((choice === "phone off" || choice === "legacy phone off") && { deliver: off }),
            },
            stamp: stampNow,
          });
      await expect.poll(() => commands(me).length).toBe(before + 1);
      me.sockets[0]!.socket.terminate();
      await until(me.client, (s) => s.connection.status === "reconnecting");
      held = false;
      dropped = true;
      me.clock.advance(RETRY_FIRST_MS);
      const result = await pending;
      const sent = commands(me).slice(before);
      expect(sent).toHaveLength(repeat ? 2 : 1);
      expect(result.status).toBe(repeat ? "saved" : "unknown");
      if (repeat) expect(sent[1]).toEqual(sent[0]);
    });
  }

  it("#3558: never sends a taskId with an edit or any other routine write, even on an engine that takes one", async () => {
    const { me, wren } = await setUp();
    const chat = await wrensChat(me, wren);
    const made = await me.apply({
      type: "createBriefRoutine",
      input: briefRoutine(wren),
      stamp: stamp(me.client),
    });
    if (made.status !== "saved") throw new Error(`not saved: ${JSON.stringify(made)}`);
    const before = routineWrites(me).length;
    // An edit that somehow carries one sends only the fields an edit has.
    await me.apply({
      type: "updateBriefRoutine",
      id: made.routine.id,
      edit: { deliver: { chat: true, phone: false }, taskId: chat } as never,
      stamp: stamp(me.client),
    });
    const { routine } = made;
    const original = {
      name: routine.name,
      text: routine.text,
      schedule: routine.schedule,
      target: routine.target,
      delivery: routine.delivery,
    };
    await me.apply({
      type: "updateRoutine",
      id: routine.id,
      original,
      edit: { ...original, name: "Weekday brief" },
      expected: { ...original, updatedAt: routine.updatedAt },
      stamp: stamp(me.client),
    });
    await me.apply({
      type: "createRoutine",
      input: { ...original, botId: wren, name: "Plain one", taskId: chat } as never,
      key: "draft-1",
      stamp: stamp(me.client),
    });
    const sent = routineWrites(me).slice(before);
    expect(sent.map((each) => each.kind)).toEqual([
      "checkin.update",
      "checkin.update",
      "checkin.create",
    ]);
    for (const each of sent) expect(each.payload).not.toHaveProperty("taskId");
  });
});

it("#3606: a lost Turn on is read by its original command id, only on its own engine", async () => {
  const { me, wren } = await setUp();
  const commandId = "repeat-attempt";
  const here = stamp(me.client);
  me.hold.when = (frame) => frame.t === "result";
  const pending = me.apply({
    type: "createBriefRoutine",
    input: briefRoutine(wren),
    commandId,
    stamp: here,
  });
  await expect.poll(() => me.hold.frames.length).toBe(1);
  expect(commands(me).at(-1)?.id).toBe(commandId);
  me.sockets[0]!.socket.terminate();
  await until(me.client, (s) => s.connection.status === "reconnecting");
  me.hold.when = null;
  me.clock.advance(RETRY_FIRST_MS);
  expect(await pending).toMatchObject({ status: "unknown" });
  await until(me.client, (s) => s.connection.status === "connected");
  const read = { type: "readRoutineCreate", commandId, stamp: here } as const;
  const [made] = me.hold.frames[0]!.frame.made as string[];
  expect(await me.apply(read)).toBe(made);
  expect(await me.apply({ ...read, commandId: "missing" })).toBeNull();
  expect(await me.apply({ ...read, stamp: { ...here, gatewayId: "another" } })).toBeNull();
  expect(routineWrites(me)).toHaveLength(1);
});

it("#3606: an older engine proves nothing and gets neither guarded edit nor guarded removal", async () => {
  const { me, wren } = await setUp({
    reshape(frame) {
      if (frame.t === "welcome") delete frame.routineGuards;
    },
  });
  const here = stamp(me.client);
  const commandId = "repeat-old";
  const made = await me.apply({
    type: "createBriefRoutine",
    input: briefRoutine(wren),
    commandId,
    stamp: here,
  });
  if (made.status !== "saved") throw new Error("Expected the brief to be saved");
  expect(made.change).toBeUndefined();
  expect(await me.apply({ type: "readRoutineCreate", commandId, stamp: here })).toBeNull();
  const guard = { id: made.routine.id, stamp: here, ifChange: made.routine.id };
  expect(
    await me.apply({ type: "updateBriefRoutine", ...guard, edit: { name: "Early" } }),
  ).toMatchObject({ status: "not-sent" });
  expect(
    await me.apply({ type: "removeRoutine", ...guard, listedOn: me.client.state.connection.hello }),
  ).toMatchObject({ status: "not-sent" });
  expect(routineWrites(me)).toHaveLength(1);
});

it("#3606: when only the read back fails the original create still proves its routine", async () => {
  let loseRead = true;
  const { me, wren } = await setUp({
    reshape(frame) {
      if (
        loseRead &&
        frame.t === "answer" &&
        (frame.value as { purpose?: string } | null)?.purpose === "brief"
      ) {
        Object.assign(frame, { ok: false, reason: "Read interrupted." });
      }
    },
  });
  const commandId = "repeat-read-back";
  const here = stamp(me.client);
  const result = await me.apply({
    type: "createBriefRoutine",
    input: briefRoutine(wren),
    commandId,
    stamp: here,
  });
  expect(result.status).toBe("unknown");
  loseRead = false;
  const id = await me.apply({ type: "readRoutineCreate", commandId, stamp: here });
  expect(id).toBeTruthy();
  const listed = await me.apply({ type: "readBotRoutines", botId: wren });
  expect(listed.routines).toMatchObject([{ id, change: id }]);
  expect(routineWrites(me)).toHaveLength(1);
});

for (const type of ["removeRoutine", "updateBriefRoutine"] as const)
  it(`#3606: a guarded ${type} never retries on an engine that would ignore the guard`, async () => {
    let older = false;
    let held = false;
    const { me, wren } = await setUp({
      reshape(frame) {
        if (older && frame.t === "welcome") delete frame.routineGuards;
      },
      withhold: (frame) => held && frame.t === "command",
    });
    const here = stamp(me.client);
    const saved = await me.apply({
      type: "createBriefRoutine",
      input: briefRoutine(wren),
      stamp: here,
    });
    if (saved.status !== "saved") throw new Error("Expected a saved routine");
    const guard = { id: saved.routine.id, ifChange: saved.routine.id, stamp: here };
    held = true;
    const pending =
      type === "removeRoutine"
        ? me.apply({ type, ...guard, listedOn: me.client.state.connection.hello })
        : me.apply({ type, ...guard, edit: { name: "Early" } });
    await expect.poll(() => routineWrites(me).length).toBe(2);
    me.sockets[0]!.socket.terminate();
    await until(me.client, (s) => s.connection.status === "reconnecting");
    held = false;
    older = true;
    me.clock.advance(RETRY_FIRST_MS);
    expect(await pending).toMatchObject({ status: "unknown" });
    expect(routineWrites(me)).toHaveLength(2);
  });
