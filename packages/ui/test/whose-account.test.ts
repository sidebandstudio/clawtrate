// A person's message from Slack or Discord names the account it came from, in the same words
// everywhere (#4187): the words, and what a thread, a brief and Copy read of the message.
import type { ChatServiceName, ClawtrateState, PersonShown, Transcript } from "@clawtrate/core";
import { emptyActivity, initialState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { quoteOf } from "../src/brief/BriefReply.tsx";
import { messageOf } from "../src/message-words.ts";
import {
  isElses,
  messageOfWords,
  namedAfter,
  quotedAs,
  writtenBy,
  writtenByInside,
  type Sent,
} from "../src/whose.ts";

const SAM: PersonShown = { name: "Sam" };
const YOU: PersonShown = { name: "Robin", owner: true, you: true };
const OWNER: PersonShown = { owner: true };
const NOBODY: PersonShown = { unknown: true };

describe.each([
  ["slack", "Slack"],
  ["discord", "Discord"],
] as [ChatServiceName, string][])("from %s", (via, service) => {
  it.each([
    ["one's own", YOU, "Your", "your"],
    ["one's own, with no team", undefined, "Your", "your"],
    ["someone else's, by name", SAM, "Sam's", "Sam's"],
    ["the owner's, with no name known", OWNER, "The owner's", "the owner's"],
    ["one of an account nobody knows", NOBODY, "A", "a"],
  ] as const)(
    `#4187: a message from ${service} names the account it came from: %s`,
    (_, from, plain, inside) => {
      expect(writtenBy({ from, via })).toBe(`${plain} ${service} account`);
      expect(writtenByInside({ from, via })).toBe(`${inside} ${service} account`);
      expect(messageOfWords({ from, via })).toBe(`the message from ${inside} ${service} account`);
    },
  );
});

it("#4187: a message from Clawtrate names no account", () => {
  const said = (from?: PersonShown) => [
    writtenBy({ from }),
    writtenByInside({ from }),
    messageOfWords({ from }),
  ];
  expect(said()).toEqual([null, null, "your message"]);
  expect(said(YOU)).toEqual([null, null, "your message"]);
  expect(said(SAM)).toEqual(["Sam", "Sam", "Sam's message"]);
  expect(said(OWNER)).toEqual(["The owner", "the owner", "the owner's message"]);
  expect(said(NOBODY)).toEqual(["Someone else", "someone else", "someone else's message"]);
});

it("a message whose writer isn't known is never called the person's own, quoted, named or read aloud", () => {
  const label = { name: "OpenClaw didn't keep the name" };
  const unknown = { writerUnknown: true } as const;
  for (const sent of [unknown, { ...unknown, from: label }]) {
    expect([quotedAs(sent), messageOfWords(sent)]).toEqual(["Message", "message"]);
    const root = messageOf(transcript(sent), "u1")!;
    expect([quotedAs(root), messageOfWords(root)]).toEqual(["Message", "message"]);
    const state = { ...initialState, bots: [{ id: "ada", name: "Ada" }] } as ClawtrateState;
    const source = { kind: "message", messageId: "u1", taskId: KEY, botId: "ada" } as const;
    expect(quoteOf(state, source, transcript(sent)).head).toBe("Message");
  }
  // The label over the first of them stays.
  expect([writtenBy({ ...unknown, from: label }), writtenBy(unknown)]).toEqual([label.name, null]);
  expect([quotedAs({}), quotedAs({ from: SAM })]).toEqual(["You", "Sam"]);
});

it("#4187: each waiting message from Slack names its account, and the one from Clawtrate after it doesn't pass for one", () => {
  const over = (...all: Sent[]) => all.map((each, index) => namedAfter(each, all[index - 1]));
  const slack = { via: "slack" } as const;
  expect(over({}, slack, slack, {}, {})).toEqual([
    null,
    "Your Slack account",
    "Your Slack account",
    "You",
    null,
  ]);
  expect(over({ from: SAM }, { from: SAM, ...slack }, { from: SAM })).toEqual([
    "Sam",
    "Sam's Slack account",
    "Sam",
  ]);
  // With nothing from there, as ever.
  expect(over({ from: YOU }, { from: SAM }, { from: SAM }, { from: YOU })).toEqual([
    null,
    "Sam",
    null,
    null,
  ]);
});

const KEY = "task-1";
const transcript = (sent: Sent): Transcript =>
  ({
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    items: [
      {
        ...{ id: "u1", messageId: "u1", role: "user", timestamp: 1, model: null },
        blocks: [{ kind: "text", text: "Is the light on?" }],
        ...sent,
      },
    ],
  }) as unknown as Transcript;

it("#4187: one's own message from Slack is one's own, and someone else's isn't", () => {
  const elses = (from?: PersonShown) => isElses(transcript({ from, via: "slack" }), "u1");
  expect([elses(), elses(YOU), elses(SAM), elses(NOBODY)]).toEqual([false, false, true, true]);
});

it("#4187: the message a thread is on keeps the account it came from", () => {
  const root = messageOf(transcript({ from: SAM, via: "discord" }), "u1")!;
  expect(writtenBy(root)).toBe("Sam's Discord account");
  expect(messageOf(transcript({ from: SAM }), "u1")).not.toHaveProperty("via");
});

it("#4187: a brief's quote of a message from Slack names the account it came from", () => {
  const state = { ...initialState, bots: [{ id: "ada", name: "Ada" }] } as ClawtrateState;
  const source = { kind: "message", messageId: "u1", taskId: KEY, botId: "ada" } as const;
  const head = (sent: Sent) => quoteOf(state, source, transcript(sent)).head;
  expect(head({ via: "slack" })).toBe("Your Slack account");
  expect(head({ from: SAM, via: "slack" })).toBe("Sam's Slack account");
  expect([head({}), head({ from: SAM })]).toEqual(["You", "Sam"]);
});
