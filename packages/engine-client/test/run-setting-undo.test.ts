// A bot's own change to how hard it thinks, undone while the app is open: the line names the level
// the engine says applies from the Undo, live as in a snapshot taken after, and keeps the one it
// named where an engine from before says none.
import type { Message, ServerFrame, StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

const LINE = {
  kind: "run-setting-changed",
  botId: "pip",
  changeId: "c1",
  setting: "effort",
  from: null,
  fromShown: "medium",
  to: "high",
  undone: false,
};

const snapshot = (line: object) =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 10,
    task: { id: "t1", botId: "pip", title: "Plan", status: "idle", createdAt: 1, updatedAt: 2 },
    messages: [
      {
        id: "m1",
        taskId: "t1",
        role: "system",
        text: "Pip changed how hard it thinks from Medium to High.",
        status: "whole",
        turnId: null,
        fromBot: null,
        file: null,
        files: [],
        links: [],
        checkInId: null,
        line,
        reactions: [],
        commandId: null,
        createdAt: 50,
        ordinal: 1,
      } as unknown as Message,
    ],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  } as unknown as Snapshot);

const undone = (more: object): StoredEvent => ({
  sequence: 11,
  eventId: "e11",
  commandId: "u1",
  taskId: "t1",
  kind: "bot.run-setting.undone",
  occurredAt: 100,
  payload: { changeId: "c1", messageId: "m1", ...more },
});

const drawn = (record: ReturnType<typeof fromSnapshot>) =>
  transcriptOf("t1", record, 0).items.find((item) => item.engineLine !== undefined)?.engineLine;

describe("Undo of a bot's own effort in an open task", () => {
  it("#4240: names the level that applies from the Undo, live and in a later snapshot, and an older engine's Undo keeps the one it named", () => {
    const open = snapshot(LINE);
    expect(drawn(open)).toMatchObject({ from: "medium", undone: false });
    const low = { from: "low", to: "high", undone: true };
    expect(drawn(applyEvents(open, [undone({ fromShown: "low" })]))).toMatchObject(low);
    expect(drawn(snapshot({ ...LINE, fromShown: "low", undone: true }))).toMatchObject(low);
    // No level applies where the model offers none now.
    for (const record of [
      applyEvents(open, [undone({ fromShown: null })]),
      snapshot({ ...LINE, fromShown: null, undone: true }),
    ]) {
      expect(drawn(record)).toMatchObject({ undone: true });
      expect(drawn(record)).not.toHaveProperty("from");
    }
    expect(drawn(applyEvents(open, [undone({})]))).toMatchObject({ from: "medium", undone: true });
  });

  it("#4279: the line says which level Undo sets, and none where none was set", () => {
    expect(drawn(snapshot({ ...LINE, from: "max", fromShown: "max" }))).toMatchObject({
      from: "max",
      back: "max",
    });
    expect(drawn(snapshot(LINE))).not.toHaveProperty("back");
  });

  it("#4240: the engine's own mark of a newer change never reaches the drawn line", () => {
    expect(drawn(snapshot({ ...LINE, replacedBy: "c2" }))).toEqual({
      kind: "run-setting-changed",
      botId: "pip",
      changeId: "c1",
      setting: "effort",
      from: "medium",
      to: "high",
      undone: false,
    });
  });
});
