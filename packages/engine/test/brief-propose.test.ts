import { describe, expect, it } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import {
  PROPOSE_BAD_TIME,
  PROPOSE_BAD_ZONE,
  PROPOSE_NO_DAYS,
  PROPOSE_NOT_HERE,
} from "../src/briefs/propose.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";

const NY = "America/New_York";
let next = 0;

const propose = (record: EngineRecord, payload: Record<string, unknown>) =>
  record.commit({ id: `propose-${++next}`, kind: "brief.propose", payload, at: 5000 });

const proposal = (taskId: string, more: Record<string, unknown> = {}) => ({
  botId: "bot-1",
  taskId,
  days: [5, 1, 3, 3],
  time: "08:00",
  timeZone: NY,
  ...more,
});

/** A brief routine whose runs stay in the task, made as a person's Turn on makes one. */
function briefRoutine(record: EngineRecord, taskId: string): string {
  const made = record.commit({
    id: `routine-${++next}`,
    kind: "checkin.create",
    payload: {
      botId: "bot-1",
      taskId,
      name: "Bot's brief",
      text: "Write my brief.",
      schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone: NY },
      target: "one-task",
      purpose: "brief",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: true },
    },
    at: 4000,
  });
  const id = (made.events[0]?.payload.checkIn as { id: string } | undefined)?.id;
  if (id === undefined) throw new Error(`no routine: ${made.receipt.error}`);
  return id;
}

describe("brief.propose", () => {
  it("#3807: writes a line proposing the brief, its days each once and in order, and schedules nothing", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const result = propose(record, proposal(taskId));
    expect(result.receipt.status).toBe("accepted");
    expect(result.events).toMatchObject([
      {
        kind: "message.sent",
        taskId,
        payload: {
          role: "system",
          text: "Proposed a brief: Monday, Wednesday and Friday at 08:00, America/New_York. Nothing changes until it is confirmed.",
          line: {
            kind: "brief-proposed",
            botId: "bot-1",
            routineId: null,
            change: null,
            days: [1, 3, 5],
            time: "08:00",
            timeZone: NY,
            phone: null,
          },
        },
      },
    ]);
    const [message] = record.view((state) => state.messages(taskId));
    expect(message?.line).toMatchObject({ kind: "brief-proposed", days: [1, 3, 5] });
    expect(record.view((state) => state.briefOfTask(taskId))).toBeUndefined();
  });

  it("#3807: with a brief routine in the task, proposes the change to it, naming it and its last change", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const id = briefRoutine(record, taskId);
    const change = record.view((state) => state.changeOf(id));
    expect(change).toBeTruthy();
    const result = propose(
      record,
      proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30", phone: false }),
    );
    expect(result.events[0]?.payload).toMatchObject({
      text: "Proposed a change to this chat's brief: weekdays at 08:30, America/New_York. Nothing changes until it is confirmed.",
      line: { routineId: id, change, time: "08:30", phone: false },
    });
    // The routine is as it was.
    expect(record.view((state) => state.checkIn(id))?.schedule).toEqual({
      kind: "cron",
      expression: "0 8 * * 1-5",
      timeZone: NY,
    });
    expect(record.view((state) => state.changeOf(id))).toBe(change);
  });

  it("#3807: refuses days, a time and a zone that are not ones, and a task that isn't the person's open chat of the bot", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const refused = (more: Record<string, unknown>) =>
      propose(record, proposal(taskId, more)).receipt.error;
    expect(refused({ days: [] })).toBe(PROPOSE_NO_DAYS);
    expect(refused({ days: [7] })).toBe(PROPOSE_NO_DAYS);
    expect(refused({ days: [1.5] })).toBe(PROPOSE_NO_DAYS);
    expect(refused({ time: "8:00" })).toBe(PROPOSE_BAD_TIME);
    expect(refused({ time: "24:00" })).toBe(PROPOSE_BAD_TIME);
    expect(refused({ timeZone: "Mars/Olympus" })).toBe(PROPOSE_BAD_ZONE);
    expect(refused({ botId: "bot-2" })).toBe(PROPOSE_NOT_HERE);
    expect(refused({ taskId: "no-such-task" })).toBe(PROPOSE_NOT_HERE);
    // One the bot started.
    const started = record.commit({
      id: "start",
      kind: "task.start",
      payload: { botId: "bot-1", text: "Look into it", startedBy: { botId: "bot-1", taskId } },
      at: 3000,
    });
    expect(started.receipt.status).toBe("accepted");
    const startedId = started.events.find(
      (event) => event.taskId && event.taskId !== taskId,
    )?.taskId;
    expect(startedId).toBeTruthy();
    expect(propose(record, proposal(startedId!)).receipt.error).toBe(PROPOSE_NOT_HERE);
    expect(record.view((state) => state.messages(taskId))).toHaveLength(0);
  });
});

describe("a press on a proposal's card", () => {
  const WEEKDAYS = "0 8 * * 1-5";
  /** The proposal's message and its line, as the task keeps them. */
  const lineOf = (record: EngineRecord, taskId: string, nth = 0) => {
    const message = record
      .view((state) => state.messages(taskId))
      .filter((each) => each.line?.kind === "brief-proposed")[nth]!;
    const line = message.line as Extract<typeof message.line, { kind: "brief-proposed" }>;
    return { messageId: message.id, line };
  };
  const press = (
    record: EngineRecord,
    taskId: string,
    more: Record<string, unknown> = {},
    nth = 0,
  ) => {
    const { messageId, line } = lineOf(record, taskId, nth);
    return {
      messageId,
      proposalId: line.proposalId,
      days: [1, 2, 3, 4, 5],
      time: "08:00",
      timeZone: NY,
      ...more,
    };
  };
  const create = (
    record: EngineRecord,
    taskId: string,
    proposal: unknown,
    id = `create-${++next}`,
    expression = WEEKDAYS,
  ) =>
    record.commit({
      id,
      kind: "checkin.create",
      payload: {
        botId: "bot-1",
        taskId,
        name: "Bot's brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expression, timeZone: NY },
        target: "one-task",
        purpose: "brief",
        reads: [{ kind: "tasks" }],
        deliver: { chat: true, phone: true },
        proposal,
      },
      at: 6000,
    });
  const update = (record: EngineRecord, payload: Record<string, unknown>) =>
    record.commit({ id: `update-${++next}`, kind: "checkin.update", payload, at: 7000 });

  it("#3807: Turn on keeps what the card showed on its line, in the create's own write, once", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5] }));
    const pressed = press(record, taskId);
    const made = create(record, taskId, pressed, "turn-on");
    expect(made.receipt.status).toBe("accepted");
    expect(made.events.map((event) => event.kind)).toEqual([
      "checkin.created",
      "brief.proposal.receipt",
    ]);
    const receipt = { did: "turned-on", days: [1, 2, 3, 4, 5], time: "08:00", timeZone: NY };
    expect(lineOf(record, taskId).line.receipt).toEqual(receipt);
    // The same create again is answered from its first write: nothing more is written.
    const again = create(record, taskId, pressed, "turn-on");
    expect(again.committed).toBe(false);
    expect(again.events).toEqual(made.events);
    expect(lineOf(record, taskId).line.receipt).toEqual(receipt);
  });

  it("#3807: no receipt for a write that isn't the one the card showed, or isn't this card's", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5] }));
    // Another time than the card showed, another proposal's id, another chat's card.
    const kinds = (result: { events: { kind: string }[] }) =>
      result.events.map((each) => each.kind);
    expect(kinds(create(record, taskId, press(record, taskId, { time: "09:00" })))).toEqual([
      "checkin.created",
    ]);
    const other = testRecord();
    const otherTask = taskIdOf(createTask(other));
    propose(other, proposal(otherTask));
    expect(
      kinds(create(other, otherTask, press(other, otherTask, { proposalId: "else" }))),
    ).toEqual(["checkin.created"]);
    expect(lineOf(record, taskId).line.receipt).toBeNull();
    expect(lineOf(other, otherTask).line.receipt).toBeNull();
    // A create refused, the chat having a brief already: nothing on the card either.
    const refused = create(record, taskId, press(record, taskId));
    expect(refused.receipt.status).toBe("refused");
    expect(lineOf(record, taskId).line.receipt).toBeNull();
  });

  it("#3807: Save change keeps a changed receipt, also for a change of the phone alone on days written another way", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const id = briefRoutine(record, taskId);
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    const saved = update(record, {
      checkInId: id,
      schedule: { kind: "cron", expression: "30 8 * * 1-5", timeZone: NY },
      ifChange: record.view((state) => state.changeOf(id)),
      proposal: press(record, taskId, { time: "08:30" }),
    });
    expect(saved.events.map((event) => event.kind)).toEqual([
      "checkin.changed",
      "brief.proposal.receipt",
    ]);
    expect(lineOf(record, taskId).line.receipt).toEqual({
      did: "changed",
      days: [1, 2, 3, 4, 5],
      time: "08:30",
      timeZone: NY,
    });
    // A second save from that card writes no second receipt.
    const later = update(record, {
      checkInId: id,
      deliver: { chat: true, phone: false },
      proposal: press(record, taskId, { time: "08:30" }),
    });
    expect(later.events.map((event) => event.kind)).toEqual(["checkin.changed"]);
    // A new proposal, the brief's days written as a list: its phone alone changed is its receipt.
    update(record, {
      checkInId: id,
      schedule: { kind: "cron", expression: "30 8 * * MON-FRI", timeZone: NY },
    });
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    const phone = update(record, {
      checkInId: id,
      deliver: { chat: true, phone: true },
      proposal: press(record, taskId, { time: "08:30" }, 1),
    });
    expect(phone.events.map((event) => event.kind)).toEqual([
      "checkin.changed",
      "brief.proposal.receipt",
    ]);
    expect(lineOf(record, taskId, 1).line.receipt).toMatchObject({ did: "changed", time: "08:30" });
    // The first card's receipt is as it was.
    expect(lineOf(record, taskId).line.receipt).toMatchObject({ time: "08:30", did: "changed" });
  });

  it("#3807: a save refused, its routine changed since, leaves no receipt", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const id = briefRoutine(record, taskId);
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    const refused = update(record, {
      checkInId: id,
      schedule: { kind: "cron", expression: "30 8 * * 1-5", timeZone: NY },
      ifChange: "not-the-last",
      proposal: press(record, taskId, { time: "08:30" }),
    });
    expect(refused.receipt.status).toBe("refused");
    expect(lineOf(record, taskId).line.receipt).toBeNull();
  });
});
