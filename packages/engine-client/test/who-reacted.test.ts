// Everyone's reactions on a message, as this client counts and names them from what the engine says.
import { enforce } from "../../core/src/bounds.ts";
import { draftDiscarded } from "../../core/src/drafts.ts";
import {
  MAX_REACTION_NAMES,
  MAX_REACTIONS_PER_MESSAGE,
  TRANSCRIPT,
} from "../../core/src/state-bounds.ts";
import { expect, it } from "vitest";
import type { Message, StoredEvent } from "../../engine/src/wire/frames.ts";
import { applyEvents } from "../src/fold/record.ts";
import type { TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const YOU = { name: "Ana", you: true as const };
const SAM = { name: "Sam" };

const holding = (told: Partial<Message>): TaskRecord => {
  const message = { id: "m1", taskId: "t1", role: "bot", status: "whole", text: "Done." };
  const blank = {
    files: [],
    links: [],
    reactions: [],
    checkInId: null,
    fromBot: null,
    line: null,
    file: null,
  };
  return {
    sequence: 1,
    task: { botId: "otto" },
    messages: [{ ...message, ...blank, turnId: null, createdAt: 1, ordinal: 1, ...told }],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
  } as unknown as TaskRecord;
};
const shown = (record: TaskRecord) => transcriptOf("t1", record, 1).reactions!.m1;
const reacted = (record: TaskRecord, payload: object) =>
  applyEvents(record, [
    {
      sequence: record.sequence + 1,
      eventId: "e1",
      taskId: "t1",
      kind: "message.reacted",
      payload: { messageId: "m1", ...payload },
      occurredAt: 2,
    } as unknown as StoredEvent,
  ]);

it("#3617: with a team a reaction counts everyone who gave it, says whether one's own is among them, and names the others", () => {
  const record = holding({
    reactions: ["👍"],
    reactedBy: [
      { emoji: "👍", by: [SAM, YOU] },
      { emoji: "🎉", by: [{ owner: true }, SAM, { name: "Kit" }, { name: "Bo" }, {}] },
    ],
  });
  const all = [
    { emoji: "👍", count: 2, mine: true, others: [SAM] },
    { emoji: "🎉", count: 5, mine: false, others: [{ owner: true }, SAM, { name: "Kit" }] },
  ];
  expect(shown(record)).toEqual(all);
  expect(all[1]!.others).toHaveLength(MAX_REACTION_NAMES);
  const { reactions } = enforce(TRANSCRIPT, { reactions: { m1: all } });
  expect(reactions).toEqual({ m1: all });
});

it("#3617: a reaction given or taken off as the chat is open changes who is named, and the last one leaves none", () => {
  const sams = reacted(holding({}), { reactions: [], reactedBy: [{ emoji: "👍", by: [SAM] }] });
  expect(shown(sams)).toEqual([{ emoji: "👍", count: 1, mine: false, others: [SAM] }]);
  const both = { reactions: ["👍"], reactedBy: [{ emoji: "👍", by: [SAM, YOU] }] };
  expect(shown(reacted(sams, both))).toEqual([
    { emoji: "👍", count: 2, mine: true, others: [SAM] },
  ]);
  expect(shown(reacted(sams, { reactions: [], reactedBy: [] }))).toBeUndefined();
});

it("#3617: a draft folds only for who put it away", () => {
  const told = (reactions: string[], by: object[]) =>
    shown(holding({ reactions, reactedBy: [{ emoji: "🗑️", by }] } as Partial<Message>));
  const sams = told([], [SAM]);
  expect(sams).toHaveLength(1);
  expect(draftDiscarded(sams)).toBe(false);
  const both = told(["🗑️"], [SAM, YOU]);
  expect(both).toMatchObject([{ count: 2 }]);
  expect(draftDiscarded(both)).toBe(true);
});

it("#3617: of more reactions than a message keeps, one's own stays and then the newest", () => {
  const emoji = [..."😀😁😂🤣😃😄😅😆😉😊😋😎😍😘🥰"];
  const reactedBy = emoji.map((each, at) => ({ emoji: each, by: at === 1 ? [SAM, YOU] : [SAM] }));
  const all = shown(holding({ reactions: ["😁"], reactedBy }))!;
  expect(all).toHaveLength(MAX_REACTIONS_PER_MESSAGE);
  expect(all.map((each) => each.emoji)).toEqual(["😁", ...emoji.slice(-11)]);
  expect(enforce(TRANSCRIPT, { reactions: { m1: all } }).reactions).toEqual({ m1: all });
});

it("#3617: with one person on the engine, or one from before, each reaction is that person's, with nobody named", () => {
  const own = [
    { emoji: "👍", count: 1, mine: true },
    { emoji: "🎉", count: 1, mine: true },
  ];
  expect(shown(holding({ reactions: ["👍", "🎉"] }))).toEqual(own);
  expect(shown(reacted(holding({}), { reactions: ["👍", "🎉"] }))).toEqual(own);
  // With a team, a reaction nobody else gave is the same.
  const reactedBy = own.map(({ emoji }) => ({ emoji, by: [YOU] }));
  expect(shown(holding({ reactions: ["👍", "🎉"], reactedBy }))).toEqual(own);
});
