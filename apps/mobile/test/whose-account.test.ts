// A person's message from Slack or Discord names the account it came from on iPhone (#4187), in the
// desktop's words (`writtenBy`): over it in a chat, whether it has arrived or still waits, and in
// what a reply to it names. Search is in search-view.test.ts. Every name is invented.
import type { OutgoingMessage, PersonShown, Task, TranscriptItem } from "@clawtrate/core";
import { expect, it } from "vitest";
import { replyTarget } from "../src/presentation/message-actions.ts";
import { outgoingRow, withTeam, type ShownRow } from "../src/presentation/outbox.ts";
import { chatRows } from "../src/transcript.ts";

const SAM: PersonShown = { name: "Sam" };
const TASK: Task = {
  key: "task-1",
  botId: "ada",
  sessionId: null,
  title: "Garden",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};

const said = (text: string, sent: Pick<TranscriptItem, "from" | "via"> = {}): TranscriptItem =>
  ({
    id: text,
    messageId: text,
    role: "user",
    timestamp: null,
    blocks: [{ kind: "text", text }],
    ...sent,
  }) as TranscriptItem;

const transcript = (items: TranscriptItem[]) =>
  ({
    status: "ready",
    items,
    runs: [],
    outbox: [],
    interSession: [],
    hasMore: false,
  }) as unknown as Parameters<typeof chatRows>[1];

/** Each person's message, by its words, with the line over it, or null for none. */
const names = (rows: ShownRow[]) =>
  rows.flatMap((row) =>
    row.kind === "user" || row.kind === "outgoing" ? [[row.text, row.named ?? null]] : [],
  );

it("#5155: each message from Slack or Discord in a chat has its account over it, and one from Clawtrate has none", () => {
  const items = [
    said("Water the roses", { via: "slack" }),
    said("And the tulips", { via: "slack" }),
    said("Done here", {}),
    said("Is the shed locked?", { from: { unknown: true }, via: "discord" }),
  ];
  const rows = chatRows(TASK, transcript(items), "Ada", 0, { connected: true, closed: false });
  expect(names(withTeam(rows, {}))).toEqual([
    ["Water the roses", "Your Slack account"],
    ["And the tulips", "Your Slack account"],
    ["Done here", null],
    ["Is the shed locked?", "A Discord account"],
  ]);
});

it("#5155: a message from Slack that still waits has its account over it", () => {
  const waiting: OutgoingMessage = {
    id: "m1",
    text: "Feed the fish",
    mode: "new",
    status: "queued",
    runId: null,
    messageSeq: null,
    leftAt: null,
    createdAt: 1,
    error: null,
    attachments: [],
    from: SAM,
    via: "slack",
  };
  expect(names(withTeam([outgoingRow(waiting, true)], {}))).toEqual([
    ["Feed the fish", "Sam's Slack account"],
  ]);
});

it("#5155: a reply to a message from Discord names the account it came from", () => {
  const history = transcript([said("Is the shed locked?", { from: SAM, via: "discord" })]);
  expect(replyTarget(history, "Is the shed locked?", "Ada")?.sender).toBe("Sam's Discord account");
});
