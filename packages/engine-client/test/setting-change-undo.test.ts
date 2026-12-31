// The line of a bot's change to one of the person's settings (#3873), as the app has it: its words
// and its Undo from the engine's record, live as in a snapshot taken after, and Undo sent to a real
// engine in this process.
import type { Message, ServerFrame, StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";
import { bot, engine, peer, stamp } from "./engine.ts";

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;
type Change = NonNullable<Message["change"]>;

const line = (changeId: string, text: string, more: Partial<Change> = {}) => ({
  id: `m-${changeId}`,
  taskId: "t1",
  role: "system",
  text,
  status: "whole",
  turnId: null,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  createdAt: 50,
  ordinal: Number(changeId.slice(1)),
  change: {
    changeId,
    setting: "new-bots-start:codex",
    botId: "ada",
    from: "codex",
    to: "work",
    undone: false,
    ...more,
  },
});
const WORK = [
  "New Codex bots now use Codex\u00a0·\u00a0Work.",
  "New Codex bots use Codex again.",
] as const;
const HOME = [
  "New Codex bots now use Codex\u00a0·\u00a0Home.",
  "New Codex bots use Codex\u00a0·\u00a0Work again.",
] as const;

const snapshot = (...messages: object[]) =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 10,
    task: { id: "t1", botId: "ada", title: "Plan", status: "idle", createdAt: 1, updatedAt: 2 },
    messages,
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  } as unknown as Snapshot);

const event = (
  sequence: number,
  kind: string,
  commandId: string,
  payload: Record<string, unknown>,
): StoredEvent => ({
  ...{ sequence, eventId: `e${sequence}`, commandId, taskId: "t1" },
  ...{ kind, occurredAt: 100, payload },
});

const drawn = (record: ReturnType<typeof fromSnapshot>) =>
  transcriptOf("t1", record, 0).items.map(({ blocks, settingChange }) => ({
    text: blocks.map((block) => (block.kind === "text" ? block.text : "")).join(""),
    ...settingChange,
  }));

describe("a bot's change to one of the person's settings, in an open task", () => {
  it("#3873: its line, sent while the task is open, has the engine's sentence and its Undo", () => {
    const { id: messageId, ...payload } = line("c1", WORK[0]);
    const sent = applyEvents(snapshot(), [
      event(11, "message.sent", "c1", { ...payload, messageId }),
    ]);
    const shown = [
      { text: WORK[0], changeId: "c1", setting: "new-bots-start", undone: false, replaced: false },
    ];
    expect(drawn(sent)).toEqual(shown);
    expect(drawn(snapshot(line("c1", WORK[0])))).toEqual(shown);
  });

  it("#3873: a change of an app's own setting says whether its Undo is this person's", () => {
    for (const yours of [true, false])
      expect(
        drawn(snapshot(line("c1", WORK[0], { setting: "app-setting:d1/theme", yours }))),
      ).toMatchObject([{ setting: "app-setting", yours }]);
  });

  it("#3873: a newer change of the setting takes Undo away, live and in a later snapshot", () => {
    const replaced = event(11, "setting.replaced", "p1", { messageId: "m-c1", by: "p1" });
    const shown = [
      { text: WORK[0], changeId: "c1", setting: "new-bots-start", undone: false, replaced: true },
    ];
    expect(drawn(applyEvents(snapshot(line("c1", WORK[0])), [replaced]))).toEqual(shown);
    expect(drawn(snapshot(line("c1", WORK[0], { replacedBy: "p1" })))).toEqual(shown);
  });

  it("#3873: once undone the line says what is back in place of its sentence, and the older change can be undone again", () => {
    const open = snapshot(line("c1", WORK[0], { replacedBy: "c2" }), line("c2", HOME[0]));
    const undone = applyEvents(open, [
      event(11, "setting.replaced", "u1", { messageId: "m-c2", by: "u1" }),
      event(12, "setting.undone", "u1", { changeId: "c2", messageId: "m-c2", undoneText: HOME[1] }),
    ]);
    const shown = [
      { text: WORK[0], changeId: "c1", setting: "new-bots-start", undone: false, replaced: false },
      { text: HOME[1], changeId: "c2", setting: "new-bots-start", undone: true, replaced: false },
    ];
    expect(drawn(undone)).toEqual(shown);
    const c2 = line("c2", HOME[0], { undone: true, undoneText: HOME[1] });
    expect(drawn(snapshot(line("c1", WORK[0]), c2))).toEqual(shown);
  });

  it("#3873: Undo names only the change to the engine, whose refusal it says", async () => {
    const { address } = await engine([]);
    const sent: unknown[] = [];
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "setting.undo") sent.push(frame.payload);
      },
    });
    // Connected once a bot is made: before that there is no engine for the stamp to name.
    await bot(me);
    await expect(
      me.apply({ type: "undoSetting", changeId: "gone", stamp: stamp(me.client) }),
    ).rejects.toThrow("There is nothing to undo.");
    expect(sent).toEqual([{ changeId: "gone" }]);
    const elsewhere = { ...stamp(me.client), target: -1 };
    await expect(
      me.apply({ type: "undoSetting", changeId: "gone", stamp: elsewhere }),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });
});

it("#8625: only a matching Ask again record carries the bot for Rules, live and on reload", () => {
  const msg = line("c1", "Another name", { setting: "asks-again:ada:0123456789abcdef" });
  const { id: messageId, ...payload } = msg;
  expect(drawn(snapshot(msg))[0]?.rulesBotId).toBe("ada");
  expect(
    drawn(applyEvents(snapshot(), [event(11, "message.sent", "c1", { ...payload, messageId })]))[0]
      ?.rulesBotId,
  ).toBe("ada");
  for (const setting of [
    "asks-again:bo:0123456789abcdef",
    "asks-again:ada:",
    "asks-first:ada:web",
  ]) {
    expect(drawn(snapshot(line("c1", "Ada", { setting })))[0]?.rulesBotId).toBeUndefined();
  }
});
