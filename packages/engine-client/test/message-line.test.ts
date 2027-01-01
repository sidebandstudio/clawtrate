// The line of a bot's message to another bot, from the engine's record (#3844): what it asked, and
// what became of it, the same live and read again. Only a message the engine itself refused reads
// as one no bot was given.
import type { Step } from "@clawtrate/core";
import type { StoredEvent, WorkItem } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot, shownItem, type TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const ASK = "Is the harbour gate shut?";

describe("a bot's message to another, on a real engine", () => {
  /** Ada's new task asked `text`, open on `me`. */
  const asked = async (me: Peer, ada: string, text: string) => {
    const { key } = await me.apply({ type: "createTask", botId: ada, text, label: null });
    await me.apply({ type: "openSession", key });
    return key;
  };
  const stepsOf = (me: Peer, key: string): Step[] =>
    me.client.state.transcripts[key]?.runs.flatMap((run) => run.steps) ?? [];

  it("#3844: names the bot, its task once listed and what was asked while the call waits, then says it replied, live and opened anew", async () => {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    // Each task's agent plays the scripts from the first. June's own call is refused at once, so it
    // is held at the pause and then answers; Ada's waits for that answer.
    const server = await engine(
      [
        [
          {
            type: "tool",
            id: "ask",
            tool: "message_bot",
            input: { bot: "June", message: ASK, wait: true },
          },
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["It is shut."] },
        ],
      ],
      { agent: { clock: { sleep: () => held } } },
    );
    const me = await peer(server.address);
    const ada = await bot(me, "Ada", undefined, "full");
    const june = await bot(me, "June");
    // The lists that hold the task the call starts wait here, so the call names it first.
    me.hold.when = (frame) =>
      frame.t === "shell" &&
      (frame.tasks as { startedBy: unknown }[]).some((task) => task.startedBy !== null);
    const listHeld = new Promise<void>((resolve) => (me.hold.onHeld = resolve));
    const key = await asked(me, ada, "Ask June");
    const unlisted = await until(me.client, () =>
      stepsOf(me, key).find((step) => step.messaged?.taskId !== undefined),
    );
    expect(unlisted.messaged).toMatchObject({ botId: june, unavailable: "unlisted" });
    await listHeld;
    me.hold.when = null;
    for (const { deliver } of me.hold.frames.splice(0)) deliver();
    // Nothing else came: the list alone makes the task one that opens.
    const waiting = stepsOf(me, key).find((step) => step.messaged)!;
    expect(waiting.messaged).not.toHaveProperty("unavailable");
    const taskId = waiting.messaged!.taskId!;
    expect(waiting).toMatchObject({
      status: "running",
      messaged: { botId: june, asked: ASK, outcome: "waiting" },
    });
    expect(me.client.state.tasksByBot[june]?.some((task) => task.key === taskId)).toBe(true);
    // Another window opens the task while the call still waits.
    const beside = await peer(server.address);
    await beside.apply({ type: "openSession", key });
    const read = await until(beside.client, () => stepsOf(beside, key)[0]?.messaged);
    expect(read).toEqual(waiting.messaged);

    letGo();
    const replied = await until(me.client, () =>
      stepsOf(me, key).find((step) => step.status === "done" && step.messaged?.replied),
    );
    expect(replied.messaged).toMatchObject({ botId: june, taskId, asked: ASK, replied: true });
    expect(replied.messaged).not.toHaveProperty("outcome");
    expect(stepsOf(me, key).filter((step) => step.messaged)).toHaveLength(1);
    const later = await peer(server.address);
    await later.apply({ type: "openSession", key });
    expect(await until(later.client, () => stepsOf(later, key)[0]?.messaged)).toEqual(
      replied.messaged,
    );
  });

  it("#3844: a message the engine refused was given to no bot, and says why; asked again once the bot is there, it goes", async () => {
    const send = (id: string) =>
      ({ type: "tool", id, tool: "message_bot", input: { bot: "June", message: ASK } }) as const;
    // Ada's turns: the refused call's, the next one's, and one for what June's sends back. June's
    // task plays the first too, and is refused.
    const server = await engine([
      [send("one")],
      [send("two")],
      [{ type: "say", pieces: ["Thanks."] }],
    ]);
    const me = await peer(server.address);
    const ada = await bot(me, "Ada", undefined, "full");
    const key = await asked(me, ada, "Ask June");
    const refused = await until(me.client, () =>
      stepsOf(me, key).find((step) => step.status === "failed"),
    );
    expect(refused).toMatchObject({
      args: { label: "June" },
      result: { text: "No bot is named June." },
    });
    expect(refused.messaged).toEqual({ asked: ASK, outcome: "refused" });

    const june = await bot(me, "June");
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    await me.apply({
      type: "sendMessage",
      key,
      text: "Try again",
      mode: "auto",
      attachmentIds: [],
    });
    const went = await until(me.client, () =>
      stepsOf(me, key).find((step) => step.toolCallId === "two" && step.messaged?.taskId),
    );
    expect(went.messaged).toMatchObject({ botId: june, asked: ASK });
    // The one that was refused still says so, now that a bot of that name is there.
    expect(stepsOf(me, key).find((step) => step.toolCallId === "one")?.messaged).toEqual({
      botId: june,
      asked: ASK,
      outcome: "refused",
    });
  });
});

describe("what the line keeps of the engine's record", () => {
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "june", name: "June" },
  ];
  const tasks = { ada: [{ key: "t1" }], june: [{ key: "j2" }] };
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: "t1",
    kind,
    occurredAt: 100 + sequence,
    payload,
  });
  const holding = (items: WorkItem[]) =>
    fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: 0,
      task: {
        id: "t1",
        botId: "ada",
        title: "Harbour",
        status: "idle",
        waitingFor: null,
        agentSessionId: null,
        agentSubscription: null,
        titleSource: "person",
        pinned: false,
        unread: false,
        archivedAt: null,
        startedBy: null,
        isMain: false,
        model: null,
        effort: null,
        fast: null,
        fastUnavailable: false,
        createdAt: 1,
        updatedAt: 1,
        lastSequence: 0,
      },
      messages: [],
      turns: [
        {
          id: "u1",
          taskId: "t1",
          messageId: "m1",
          status: "running",
          canSteer: false,
          stopRequested: false,
          stopReason: null,
          handed: true,
          failureKind: null,
          failureMessage: null,
          resetsAt: null,
          createdAt: 1,
          startedAt: 1,
          endedAt: null,
        },
      ],
      items,
      requests: [],
      earlier: false,
    });
  const CALL = { turnId: "u1", kind: "tool_call", title: "message_bot", engineTool: "message_bot" };
  const changed = (fields: Record<string, unknown>) =>
    event("item.changed", { ...CALL, itemId: "i1", ...fields });
  const messaged = (record: TaskRecord) => {
    const [step] = transcriptOf("t1", record, 5, undefined, bots, tasks).runs[0]!.steps;
    return step?.messaged;
  };
  const STARTED = {
    startedTaskId: "j2",
    startedTurnId: "ju1",
    messagedBotId: "june",
    targetState: "open",
  } as const;
  const SENT = { botId: "june", taskId: "j2", turnId: "ju1", asked: ASK };

  type Kept = Pick<WorkItem, "status"> & Partial<WorkItem>;
  const cases: [name: string, kept: Kept, line: Step["messaged"]][] = [
    [
      "running with no task of its own, as a retry that finds the earlier request",
      { status: "running", askedBot: "june" },
      undefined,
    ],
    [
      "running, in the bot's task",
      { status: "running", ...STARTED },
      { ...SENT, outcome: "waiting" },
    ],
    [
      "refused",
      { status: "failed", askedBot: "June", refused: true },
      { botId: "june", asked: ASK, outcome: "refused" },
    ],
    ["failed, from a record that can't tell", { status: "failed", askedBot: "June" }, undefined],
    ["sent", { status: "completed", ...STARTED }, SENT],
    [
      "replied to the call that waited",
      { status: "completed", ...STARTED, targetEnd: "replied" },
      { ...SENT, replied: true },
    ],
    [
      "the bot's run failed",
      { status: "completed", ...STARTED, targetEnd: "failed" },
      { ...SENT, outcome: "failed" },
    ],
    [
      "the bot's run was stopped",
      { status: "completed", ...STARTED, targetEnd: "stopped" },
      { ...SENT, outcome: "stopped" },
    ],
    ["timed out", { status: "failed", ...STARTED }, { ...SENT, outcome: "timed-out" }],
  ];
  // A newer engine's word for how the run ended, which this client doesn't know.
  const later = { status: "completed", ...STARTED, targetEnd: "paused" } as unknown as Kept;
  const silent: typeof cases = [
    [
      "the bot's run finished with nothing said",
      { status: "completed", ...STARTED, targetEnd: "no-reply" },
      { ...SENT, outcome: "no-reply" },
    ],
    [
      "the bot's run finished with nothing said after the call gave up",
      { status: "failed", ...STARTED, targetEnd: "no-reply" },
      { ...SENT, outcome: "no-reply" },
    ],
    ["an end this client doesn't know", later, SENT],
  ];
  for (const [issue, name, kept, line] of [
    ...cases.map((each) => ["#3844", ...each] as const),
    ...silent.map((each) => ["#6331", ...each] as const),
  ])
    it(`${issue}: ${name}: the same live and read again`, () => {
      const { refused, ...told } = kept;
      const live = applyEvents(holding([]), [
        changed({ asked: ASK, ...told, ...(refused ? { engineRefused: true } : {}) }),
      ]);
      const { turnId: _turn, ...call } = CALL;
      const read = holding([
        {
          id: "i1",
          turnId: "u1",
          taskId: "t1",
          ...call,
          detail: null,
          ordinal: 1,
          asked: ASK,
          ...kept,
        } as WorkItem,
      ]);
      expect(messaged(live)).toEqual(line);
      expect(messaged(read)).toEqual(line);
    });

  it("#3844: a call ended with its run says it was cut off only when it had reached the bot", () => {
    const ended = (fields: Record<string, unknown>) =>
      messaged(
        applyEvents(holding([]), [
          changed({ status: "running", asked: ASK, ...fields }),
          event("turn.ended", { turnId: "u1", status: "stopped" }),
        ]),
      );
    expect(ended(STARTED)).toEqual({ ...SENT, outcome: "cut-off" });
    expect(ended({ askedBot: "June" })).toBeUndefined();
  });

  it("#3844: what became of the bot's run is told later: failed, stopped or cancelled, and nothing once its task is deleted", () => {
    const sent = applyEvents(holding([]), [
      changed({ status: "completed", asked: ASK, ...STARTED }),
    ]);
    const target = (record: TaskRecord, targetState: string, targetEnd?: string) =>
      applyEvents(record, [
        event("handoff.target", {
          taskId: "j2",
          targetState,
          ...(targetEnd === undefined ? {} : { targetEnd }),
        }),
      ]);
    const failed = target(sent, "open", "failed");
    expect(messaged(failed)).toEqual({ ...SENT, outcome: "failed" });
    // Archived says where the task is, not that its run ended another way.
    expect(messaged(target(failed, "archived"))).toMatchObject({
      outcome: "failed",
      unavailable: "archived",
    });
    expect(messaged(target(failed, "gone"))).toEqual({ ...SENT, unavailable: "gone" });
    // Words this client doesn't know leave the line as it was.
    expect(messaged(target(sent, "open", "paused"))).toEqual(SENT);
    const cancelled = event("handoff.stop", {
      turnId: "u1",
      taskId: "j2",
      botId: "june",
      stop: "cancelled",
    });
    expect(messaged(applyEvents(sent, [cancelled]))).toEqual({ ...SENT, outcome: "stopped" });
  });

  it("#6331: that no reply came is told later, after the call was done, and is kept as the bot's task is archived", () => {
    const told = (record: TaskRecord, targetState: string, more: Record<string, unknown> = {}) =>
      applyEvents(record, [event("handoff.target", { taskId: "j2", targetState, ...more })]);
    const sent = applyEvents(holding([]), [
      changed({ status: "completed", asked: ASK, ...STARTED }),
    ]);
    const none = told(sent, "open", { targetEnd: "no-reply" });
    expect(messaged(none)).toEqual({ ...SENT, outcome: "no-reply" });
    expect(messaged(told(none, "archived"))).toMatchObject({
      outcome: "no-reply",
      unavailable: "archived",
    });
    expect(messaged(told(none, "gone"))).toEqual({ ...SENT, unavailable: "gone" });
  });

  it("#4322: the engine's word that the bot's run didn't finish is no reply; the answer that comes later is", () => {
    const failed = applyEvents(holding([]), [
      changed({ status: "completed", asked: ASK, ...STARTED }),
      event("handoff.target", { taskId: "j2", targetState: "open", targetEnd: "failed" }),
    ]);
    const came = (record: TaskRecord, ordinal: number, more: Record<string, unknown> = {}) =>
      applyEvents(record, [
        event("message.sent", {
          ...{ messageId: `b${ordinal}`, role: "person", text: "It is shut.", ordinal },
          ...{ fromBot: "june", fromTask: "j2", ...more },
        }),
      ]);
    const told = came(failed, 2, { unfinished: { kind: "run-unfinished" } });
    expect(told.messages.at(-1)).toMatchObject({ unfinished: { kind: "run-unfinished" } });
    expect(messaged(told)).toEqual({ ...SENT, outcome: "failed" });
    expect(messaged(came(told, 3))).toEqual({ ...SENT, replied: true });
  });

  it("#3844: a request longer than a step keeps shows its start, up to a whole word, and says so", () => {
    const long = "gate ".repeat(1_000).trim();
    const line = messaged(
      applyEvents(holding([]), [changed({ status: "completed", ...STARTED, asked: long })]),
    )!;
    expect(line.askedCut).toBe(true);
    expect(line.asked!.length).toBeLessThan(long.length);
    expect(line.asked).toMatch(/^(gate )+gate$/);
  });

  it("#3844: a credential this device holds is hidden in what was asked and in the name it was asked by", () => {
    const item = { id: "i1", title: "message_bot", detail: null } as WorkItem;
    const hide = (text: string) => text.replaceAll("held-token", "•••");
    expect(
      shownItem({ ...item, asked: "Use held-token", askedBot: "held-token" }, hide),
    ).toMatchObject({ asked: "Use •••", askedBot: "•••" });
  });
});
