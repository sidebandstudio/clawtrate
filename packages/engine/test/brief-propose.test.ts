import { describe, expect, it } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import {
  PROPOSAL_REFUSED,
  PROPOSE_BAD_TIME,
  PROPOSE_BAD_ZONE,
  PROPOSE_NO_DAYS,
  PROPOSE_NOT_HERE,
  weeklyOf,
} from "../src/briefs/propose.ts";
import { DatabaseSync } from "node:sqlite";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";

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

  it("#3890 review: a press whose proposal isn't one for this brief is refused whole, and nothing is written", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5] }));
    // Another chat's proposal, and an ordinary message of this one.
    const otherTask = taskIdOf(createTask(record, "create-other"));
    propose(record, proposal(otherTask));
    record.commit({
      id: `said-${++next}`,
      kind: "message.send",
      payload: { taskId, text: "Hello" },
      at: 5500,
    });
    const said = record
      .view((state) => state.messages(taskId))
      .find((each) => each.line === undefined || each.line === null)!;
    const presses = [
      press(record, taskId, { proposalId: "not-this-card" }),
      { messageId: said.id, proposalId: "none" },
      "not a press",
    ];
    for (const pressed of [...presses, press(record, otherTask)]) {
      const made = create(record, taskId, pressed);
      expect(made.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
      expect(made.events).toEqual([]);
    }
    expect(record.view((state) => state.briefOfTask(taskId))).toBeUndefined();
    expect(lineOf(record, taskId).line.receipt).toBeNull();
    // A guarded save naming any of them changes nothing either: not its name, not its schedule.
    const id = briefRoutine(record, otherTask);
    const before = record.view((state) => state.checkIn(id));
    const change = record.view((state) => state.changeOf(id));
    for (const pressed of [press(record, taskId), ...presses]) {
      const saved = update(record, {
        checkInId: id,
        name: "Renamed",
        ifChange: change,
        proposal: pressed,
      });
      expect(saved.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
    }
    expect(record.view((state) => state.checkIn(id))).toEqual(before);
    expect(record.view((state) => state.changeOf(id))).toBe(change);
  });

  it("#3890 review: a save naming another bot's proposal is refused whole, and the routine is as it was", () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    try {
      db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
               VALUES ('bot-2', 'Other', 'null', 'codex', 'full', 0, 'ready')`);
    } finally {
      db.close();
    }
    const theirs = taskIdOf(
      record.commit({
        id: "their-chat",
        kind: "task.create",
        payload: { botId: "bot-2", title: "Their chat" },
        at: 1000,
      }),
    );
    expect(propose(record, proposal(theirs, { botId: "bot-2" })).receipt.status).toBe("accepted");
    const taskId = taskIdOf(createTask(record));
    const id = briefRoutine(record, taskId);
    const before = record.view((state) => state.checkIn(id));
    const change = record.view((state) => state.changeOf(id));
    const saved = update(record, {
      checkInId: id,
      name: "Renamed",
      ifChange: change,
      proposal: press(record, theirs),
    });
    expect(saved.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
    expect(saved.events).toEqual([]);
    expect(record.view((state) => state.checkIn(id))).toEqual(before);
    expect(record.view((state) => state.changeOf(id))).toBe(change);
    expect(lineOf(record, theirs).line.receipt).toBeNull();
  });

  it.each([
    ["2026-03-07T22:00:00Z", NY, "02:30"],
    ["2026-10-31T22:00:00Z", NY, "01:30"],
    ["2026-03-28T22:00:00Z", "Europe/London", "01:30"],
  ])(
    "#3890 review: a Turn on the night the clocks change at %s keeps its receipt",
    (now, zone, time) => {
      const record = testRecord();
      const taskId = taskIdOf(createTask(record));
      propose(record, proposal(taskId, { days: [0, 1, 2, 3, 4, 5, 6], time, timeZone: zone }));
      const [hour, minute] = time.split(":").map(Number);
      const made = record.commit({
        id: `clock-${++next}`,
        kind: "checkin.create",
        at: Date.parse(now),
        payload: {
          botId: "bot-1",
          taskId,
          name: "Bot's brief",
          text: "Write my brief.",
          schedule: { kind: "cron", expression: `${minute} ${hour} * * *`, timeZone: zone },
          target: "one-task",
          purpose: "brief",
          reads: [{ kind: "tasks" }],
          deliver: { chat: true, phone: false },
          proposal: press(record, taskId),
        },
      });
      expect(made.events.map((event) => event.kind)).toEqual([
        "checkin.created",
        "brief.proposal.receipt",
      ]);
      expect(lineOf(record, taskId).line.receipt).toEqual({
        did: "turned-on",
        days: [0, 1, 2, 3, 4, 5, 6],
        time,
        timeZone: zone,
      });
    },
  );

  it("#3890 review: the receipt says what the write left, a time zone chosen by another of its names included", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const id = briefRoutine(record, taskId);
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    const saved = update(record, {
      checkInId: id,
      schedule: { kind: "cron", expression: "30 8 * * 1-5", timeZone: "US/Eastern" },
      ifChange: record.view((state) => state.changeOf(id)),
      proposal: press(record, taskId, { time: "08:30", timeZone: "US/Eastern" }),
    });
    expect(saved.events.map((event) => event.kind)).toEqual([
      "checkin.changed",
      "brief.proposal.receipt",
    ]);
    expect(lineOf(record, taskId).line.receipt).toEqual({
      did: "changed",
      days: [1, 2, 3, 4, 5],
      time: "08:30",
      timeZone: "US/Eastern",
    });
  });

  it("#3890 review: reads a weekly schedule however its days are written, and no other", () => {
    const weekly = (expression: string) => weeklyOf({ kind: "cron", expression, timeZone: NY });
    const weekdays = { days: [1, 2, 3, 4, 5], time: "08:30", timeZone: NY };
    expect(weekly("30 8 * * 1-5")).toEqual(weekdays);
    expect(weekly("30 8 * * MON-FRI")).toEqual(weekdays);
    expect(weekly("30 8 * * 1,2,3,4,5")).toEqual(weekdays);
    expect(weekly("0 7 * * *")?.days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(weekly("0 7 * * 7")?.days).toEqual([0]);
    for (const other of ["*/5 * * * *", "0 7 1 * *", "0 7 * 2 *", "0 25 * * 1", "0 7 * * 5-1"])
      expect(weekly(other)).toBeUndefined();
    expect(weeklyOf({ kind: "once", at: 1 })).toBeUndefined();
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
    // A second save from that card, already answered, is refused whole.
    const later = update(record, {
      checkInId: id,
      deliver: { chat: true, phone: false },
      proposal: press(record, taskId, { time: "08:30" }),
    });
    expect(later.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
    expect(record.view((state) => state.checkIn(id))?.deliver).toEqual({ chat: true, phone: true });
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

  it("#3890: a change proposed for one brief is refused whole for any other brief of its chat, whatever guard it carries", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const named = briefRoutine(record, taskId);
    propose(record, proposal(taskId, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    expect(lineOf(record, taskId).line.routineId).toBe(named);
    // The brief it named is removed, and another is made in the same chat.
    const removed = record.commit({
      id: `remove-${++next}`,
      kind: "checkin.remove",
      payload: { checkInId: named },
      at: 6500,
    });
    expect(removed.receipt.status).toBe("accepted");
    const other = briefRoutine(record, taskId);
    expect(other).not.toBe(named);
    const before = record.view((state) => state.checkIn(other));
    const change = record.view((state) => state.changeOf(other));
    for (const guard of [{ ifChange: change }, {}]) {
      const saved = update(record, {
        checkInId: other,
        schedule: { kind: "cron", expression: "30 8 * * 1-5", timeZone: NY },
        ...guard,
        proposal: press(record, taskId, { time: "08:30" }),
      });
      expect(saved.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
      expect(saved.events).toEqual([]);
    }
    expect(record.view((state) => state.checkIn(other))).toEqual(before);
    expect(record.view((state) => state.changeOf(other))).toBe(change);
    expect(lineOf(record, taskId).line.receipt).toBeNull();
    // A new brief proposed is never a change either, to a brief made since in its chat.
    const fresh = taskIdOf(createTask(record, "create-fresh"));
    propose(record, proposal(fresh, { days: [1, 2, 3, 4, 5], time: "08:30" }));
    const since = briefRoutine(record, fresh);
    const taken = update(record, {
      checkInId: since,
      schedule: { kind: "cron", expression: "30 8 * * 1-5", timeZone: NY },
      ifChange: record.view((state) => state.changeOf(since)),
      proposal: press(record, fresh, { time: "08:30" }),
    });
    expect(taken.receipt).toMatchObject({ status: "refused", error: PROPOSAL_REFUSED });
    expect(lineOf(record, fresh).line.receipt).toBeNull();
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
