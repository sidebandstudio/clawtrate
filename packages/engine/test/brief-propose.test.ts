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
