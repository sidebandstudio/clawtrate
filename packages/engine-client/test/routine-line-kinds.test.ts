// The kinds of schedule a bot's change of its routine moved between, on its line as the engine
// client draws it: kept when this build names them, left out when a newer engine names others, so
// the line says the change as before.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTask, sendMessage, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

describe("a routine line's kinds of schedule, on the engine", () => {
  it("#4168 #7496: routine lines keep their change ids and only known kinds of schedule", () => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send-1");
    const snapshot = record.snapshot(taskId);
    const held = fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...snapshot,
      task: snapshot.task ?? null,
    });
    const [first] = held.messages;
    const line = (n: number, kinds?: object) => ({
      ...first!,
      id: `line-${n}`,
      role: "system",
      text: 'Ada changed when the routine "Tides" runs.',
      ordinal: first!.ordinal + n,
      line: {
        kind: "routine-changed",
        botId: "bot-1",
        checkInId: "tides",
        name: "Tides",
        change: "schedule",
        changeId: `change-${n}`,
        ...(kinds === undefined ? {} : { kinds }),
        undone: false,
      },
    });
    const messages = [
      first!,
      line(1, { from: "once", to: "days" }),
      line(2, { from: "hourly", to: "days" }),
      line(3),
    ];
    // As a newer engine might send them: checked as they come, never trusted.
    const { items } = transcriptOf(taskId, { ...held, messages: messages as never }, null);
    const lines = items.flatMap((item) =>
      item.engineLine?.kind === "routine-changed" ? [item.engineLine] : [],
    );
    expect(lines.map((each) => each.messageId)).toEqual(["line-1", "line-2", "line-3"]);
    expect(lines.map((each) => each.changeId)).toEqual(["change-1", "change-2", "change-3"]);
    expect(lines[0]?.kinds).toEqual({ from: "once", to: "days" });
    expect(lines[1]).not.toHaveProperty("kinds");
    expect(lines[2]).not.toHaveProperty("kinds");
  });
});
