// A person's Stop of a run on the engine reaches the run its message to another bot started, and
// the stop's note says what became of it from the engine's record: live, and once the task is
// opened again (F-296, F-298). The agents are scripted; the message goes over the engine's own
// tool server.
import { unansweredMessage } from "@clawtrate/core";
import type { StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { botOfSession, stoppedWithLines } from "../../ui/src/live.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, until } from "./engine.ts";

/** Held until stopped: the agents' clock never wakes a pause by itself. */
const HOLD = { type: "pause", ms: 1 } as const;

describe("Stop and the runs a run's messages started, on the engine", () => {
  it("F-296 F-298: the note says the other bot's run stopped with it, from the engine's record, live and once opened anew", async () => {
    const server = await engine(
      [
        // Ada's turn: a message to Bo, then it goes on.
        [
          { type: "tool", id: "send", tool: "message_bot", input: { bot: "Bo", message: "Look" } },
          HOLD,
        ],
        // Bo's first turn for it.
        [HOLD],
      ],
      { agent: { clock: { sleep: () => new Promise<void>(() => {}) } } },
    );
    const me = await peer(server.address);
    const ada = await bot(me, "Ada", undefined, "full");
    const bo = await bot(me, "Bo");
    const { key } = await me.apply({ type: "createTask", botId: ada, text: "Go", label: null });
    await me.apply({ type: "openSession", key });
    // Bo's run has begun.
    await until(me.client, (state) =>
      state.tasksByBot[bo]?.some((task) => task.status === "running"),
    );
    const runId = me.client.state.transcripts[key]!.runs[0]!.id;
    await me.apply({ type: "stopRun", key, runId });

    const names = (id: string) => botOfSession(me.client.state.bots, id);
    const stopped = await until(me.client, (state) => {
      const run = state.transcripts[key]?.runs[0];
      return run?.state === "stopped" && run.handoffs?.[0]?.stop === "stopped" && run;
    });
    expect(stopped.handoffs).toEqual([{ taskId: expect.any(String), botId: bo, stop: "stopped" }]);
    expect(stoppedWithLines(stopped, names)).toEqual([
      "Stopped with it: Bo's run for this message.",
    ]);

    // Another client opens the task anew: the same, from the engine's record.
    const later = await peer(server.address);
    await later.apply({ type: "openSession", key });
    const read = await until(later.client, (state) => {
      const run = state.transcripts[key]?.runs[0];
      return run?.state === "stopped" && run;
    });
    expect(read.handoffs).toEqual(stopped.handoffs);
  });

  it("F-296: two messages to one bot are two runs, each stopped with it once, live and once opened anew", async () => {
    const send = (id: string) =>
      ({ type: "tool", id, tool: "message_bot", input: { bot: "Bo", message: "Look" } }) as const;
    const server = await engine(
      // Ada's turn: two messages to Bo, then it goes on; Bo's first turn of each.
      [[send("one"), send("two"), HOLD], [HOLD], [HOLD]],
      { agent: { clock: { sleep: () => new Promise<void>(() => {}) } } },
    );
    const me = await peer(server.address);
    const ada = await bot(me, "Ada", undefined, "full");
    const bo = await bot(me, "Bo");
    const { key } = await me.apply({ type: "createTask", botId: ada, text: "Go", label: null });
    await me.apply({ type: "openSession", key });
    await until(
      me.client,
      (state) =>
        (state.tasksByBot[bo]?.filter((task) => task.status === "running").length ?? 0) === 2,
    );
    const runId = me.client.state.transcripts[key]!.runs[0]!.id;
    await me.apply({ type: "stopRun", key, runId });

    const names = (id: string) => botOfSession(me.client.state.bots, id);
    const stopped = await until(me.client, (state) => {
      const run = state.transcripts[key]?.runs[0];
      return (
        run?.state === "stopped" &&
        run.handoffs?.length === 2 &&
        run.handoffs.every((each) => each.stop === "stopped") &&
        run
      );
    });
    const tasks = stopped.handoffs!.map((each) => each.taskId);
    expect(new Set(tasks).size).toBe(2);
    expect(stopped.handoffs!.map((each) => each.botId)).toEqual([bo, bo]);
    expect(stoppedWithLines(stopped, names)).toEqual([
      "Stopped with it: Bo's run for this message and Bo's run for this message.",
    ]);

    const later = await peer(server.address);
    await later.apply({ type: "openSession", key });
    const read = await until(later.client, (state) => {
      const run = state.transcripts[key]?.runs[0];
      return run?.state === "stopped" && run;
    });
    expect(read.handoffs).toEqual(stopped.handoffs);
  });
});

describe("a stopped run already drawn", () => {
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
  const told = (stop: string, taskId = "t9") =>
    event("handoff.stop", { turnId: "u1", taskId, botId: "pip", stop });
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: {
      id: "t1",
      botId: "ada",
      title: "Garden",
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
      updatedAt: 2,
      lastSequence: 3,
    },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  // Ada's run messaged Pip and was stopped; Pip's run had been asked to stop, with no word yet.
  const stopped = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Go",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    told("pending"),
    event("turn.ended", { turnId: "u1", status: "stopped" }),
  ]);
  const bots = [
    { id: "ada", name: "Ada" },
    { id: "pip", name: "Pip" },
  ];
  const runOf = (record: typeof stopped) => transcriptOf("t1", record, 5, undefined, bots).runs[0]!;
  const names = (id: string) => botOfSession(bots, id);

  it.each([
    ["stopped", ["Stopped with it: Pip's run for this message."]],
    ["uncertain", ["Couldn't confirm whether Pip's run for this message stopped."]],
  ])("is drawn again when the engine's later word on its handoff is %s", (stop, lines) => {
    const cached = runOf(stopped);
    // Folded again from the same, it is the run kept from before.
    expect(runOf(stopped)).toBe(cached);
    expect(stoppedWithLines(cached, names)).toEqual(["Asked Pip to stop."]);

    const later = runOf(applyEvents(stopped, [told(stop)]));
    expect(later).not.toBe(cached);
    expect(later.handoffs).toEqual([{ taskId: "t9", botId: "pip", stop }]);
    expect(stoppedWithLines(later, names)).toEqual(lines);
  });
  it("F-296: two runs of one bot each take their own word, with no line left from before, and read back the same", () => {
    const begun = applyEvents(empty, [
      event("message.sent", {
        messageId: "m2",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
    ]);
    let record = begun;
    const steps: [string, string][][] = [
      [
        ["t1", "pending"],
        ["t2", "pending"],
      ],
      [
        ["t1", "pending"],
        ["t2", "stopped"],
        ["t3", "pending"],
      ],
      [
        ["t1", "pending"],
        ["t2", "stopped"],
        ["t3", "stopped"],
      ],
    ];
    for (const step of steps) {
      record = applyEvents(
        record,
        step.map(([taskId, stop]) => told(stop, taskId)),
      );
      const run = runOf(record);
      expect(run.handoffs).toEqual(step.map(([taskId, stop]) => ({ taskId, botId: "pip", stop })));
    }
    record = applyEvents(record, [event("turn.ended", { turnId: "u1", status: "stopped" })]);
    const lines = [
      "Stopped with it: Pip's run for this message and Pip's run for this message.",
      "Asked Pip to stop.",
    ];
    expect(stoppedWithLines(runOf(record), names)).toEqual(lines);
    // The task opened anew, from a snapshot of the same record: each run once.
    const read = fromSnapshot({
      t: "task.snapshot",
      taskId: "t1",
      sequence: record.sequence,
      task: record.task!,
      messages: [...record.messages],
      turns: [...record.turns],
      items: [...record.items],
      requests: [...record.requests],
      earlier: false,
    });
    expect(runOf(read).handoffs).toEqual(runOf(record).handoffs);
    expect(stoppedWithLines(runOf(read), names)).toEqual(lines);
  });

  it("F-616: one stopped with a steer it never answered shows the stop's note and its lines, never the no-reply line", () => {
    const steered = (end: "stopped" | "finished") => {
      const record = applyEvents(empty, [
        event("message.sent", {
          messageId: "m1",
          role: "person",
          text: "Go",
          ordinal: 1,
          startsTurn: "u1",
        }),
        event("turn.began", { turnId: "u1", canSteer: true }),
        event("message.sent", {
          messageId: "s2",
          role: "person",
          text: "Only the first part",
          status: "steered",
          turnId: "u1",
          ordinal: 2,
        }),
        ...(end === "stopped" ? [told("stopped")] : []),
        event("turn.ended", { turnId: "u1", status: end }),
      ]);
      const transcript = transcriptOf("t1", record, 5, undefined, bots);
      return { run: transcript.runs[0]!, transcript };
    };
    const stopped = steered("stopped");
    expect(stopped.run.state).toBe("stopped");
    expect(unansweredMessage(stopped.run, stopped.transcript)).toBeNull();
    expect(stoppedWithLines(stopped.run, names)).toEqual([
      "Stopped with it: Pip's run for this message.",
    ]);
    // The same turn ended by itself instead: the steer has its no-reply line, and no stop note.
    const ended = steered("finished");
    expect(unansweredMessage(ended.run, ended.transcript)).toBe("s2");
    expect(stoppedWithLines(ended.run, names)).toEqual([]);
  });
});
