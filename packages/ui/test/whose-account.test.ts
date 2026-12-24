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
  writtenBy,
  writtenByInside,
  type Sent,
} from "../src/whose.ts";

const NAMAN: PersonShown = { name: "Naman" };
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
    ["someone else's, by name", NAMAN, "Naman's", "Naman's"],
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
  expect(said(NAMAN)).toEqual(["Naman", "Naman", "Naman's message"]);
  expect(said(OWNER)).toEqual(["The owner", "the owner", "the owner's message"]);
  expect(said(NOBODY)).toEqual(["Someone else", "someone else", "someone else's message"]);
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
  expect(over({ from: NAMAN }, { from: NAMAN, ...slack }, { from: NAMAN })).toEqual([
    "Naman",
    "Naman's Slack account",
    "Naman",
  ]);
  // With nothing from there, as ever.
  expect(over({ from: YOU }, { from: NAMAN }, { from: NAMAN }, { from: YOU })).toEqual([
    null,
    "Naman",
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
  expect([elses(), elses(YOU), elses(NAMAN), elses(NOBODY)]).toEqual([false, false, true, true]);
});

it("#4187: the message a thread is on keeps the account it came from", () => {
  const root = messageOf(transcript({ from: NAMAN, via: "discord" }), "u1")!;
  expect(writtenBy(root)).toBe("Naman's Discord account");
  expect(messageOf(transcript({ from: NAMAN }), "u1")).not.toHaveProperty("via");
});

it("#4187: a brief's quote of a message from Slack names the account it came from", () => {
  const state = { ...initialState, bots: [{ id: "ada", name: "Ada" }] } as ClawtrateState;
  const source = { kind: "message", messageId: "u1", taskId: KEY, botId: "ada" } as const;
  const head = (sent: Sent) => quoteOf(state, source, transcript(sent)).head;
  expect(head({ via: "slack" })).toBe("Your Slack account");
  expect(head({ from: NAMAN, via: "slack" })).toBe("Naman's Slack account");
  expect([head({}), head({ from: NAMAN })]).toEqual(["You", "Naman"]);
});
