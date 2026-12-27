// Whom a chat waits for, as the person here reads it (#3617): from the engine's own record of an open
// card, through the engine client's fold, to the step, the line under the message, the bar's choice
// of card, the message box and what is spoken.
import {
  callFromStep,
  foldLineOf,
  lineOf,
  runWaits,
  waitsForWords,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { composerView } from "../../../apps/mobile/src/presentation/composer.ts";
import { ROUTINE_COMMANDS } from "../../engine-client/src/commands/routines.ts";
import type { TaskRecord } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import type { AgentRequest, Message, Turn, WorkItem } from "../../engine/src/wire/frames.ts";
import { receivedNote } from "../src/cards/model.ts";
import { openCards, pendingCards } from "../src/cards/placement.ts";
import {
  composerFor,
  currentRun,
  lifecycleWords,
  statusLineFor,
  statusLineName,
} from "../src/live.ts";

const AT = 1_800_000_000_000;
type Says = Pick<AgentRequest, "you" | "canAnswer">;
type Asks = Says & { kind?: "approval" | "question" };

const OTTO = { name: "Otto" };
/** What the engine says with several people. */
const MINE: Says = { you: { answer: true, decline: true, team: true } };
const NEITHER = { answer: false, decline: false, team: true } as const;
const ONLY_NO = { answer: false, decline: true, team: true } as const;
const ROBIN = { name: "Robin" };

/** The engine's record of Otto's chat, whose run waits on each of `asks`, as `chat` draws it. */
function recorded(...asks: Asks[]): TaskRecord {
  const turn: Turn = {
    ...{ id: "turn-1", taskId: "chat", messageId: "asked", status: "running" },
    ...{ canSteer: true, stopRequested: false, handed: true },
    ...{ createdAt: AT, startedAt: AT, endedAt: null },
    ...{ failureKind: null, failureMessage: null, resetsAt: null, stopReason: null },
  } as Turn;
  const asked = {
    ...{ id: "asked", taskId: "chat", role: "person", text: "Clean up", status: "whole" },
    ...{ turnId: null, fromBot: null, commandId: null, file: null, files: [], links: [] },
    ...{ checkInId: null, line: null, reactions: [], createdAt: AT, ordinal: 1 },
  } as Message;
  const requests = asks.map(({ kind = "approval", ...says }, at): AgentRequest => ({
    ...{ id: `ask-${at}`, taskId: "chat", turnId: "turn-1", kind, status: "open", answer: null },
    prompt: kind === "question" ? "Which day?" : "Run it?",
    options:
      kind === "question"
        ? []
        : [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
    createdAt: AT + at,
    ...(kind === "approval" && { itemId: `call-${at}` }),
    ...says,
  }));
  const items = requests.flatMap((request): WorkItem[] =>
    request.itemId === undefined
      ? []
      : [
          {
            ...{ id: request.itemId, turnId: "turn-1", taskId: "chat", kind: "command" },
            ...{ status: "running", title: "rm old.log", detail: "", ordinal: 1 },
          } as WorkItem,
        ],
  );
  const record = { sequence: 1, earlier: false, live: {} };
  return {
    ...{ ...record, messages: [asked], turns: [turn], items, requests },
    task: { botId: "otto" } as TaskRecord["task"],
  };
}

/** Otto's chat, whose run waits on each of `asks`, a command's step on each approval. */
const chat = (...asks: Asks[]) => transcriptOf("chat", recorded(...asks), AT) as Transcript;

const MAY = { canApprove: true, canAnswer: true };

/** All the person here reads of whom the chat waits for. */
function read(shown: Transcript, interactive = true) {
  const run = currentRun(shown)!;
  const view = statusLineFor(run, shown, { connected: true, interactive, engine: true });
  const calls = run.steps.map((step) => {
    const card = shown.approvals.find((each) => each.id === step.approvalId);
    const waits = card && waitsForWords(card);
    return { ...callFromStep(step, run)!, readOnly: !interactive, ...(waits && { waits }) };
  });
  const box = { bot: "Otto", connected: true, chosen: null, engine: true, canAnswer: true };
  return {
    line: view.phrase,
    looks: view.state,
    spoken: statusLineName(OTTO, view, false),
    said: lifecycleWords(OTTO, run, undefined, undefined, runWaits(run, shown)),
    ...(calls.length > 0 && {
      step: lineOf(calls[0]!).state,
      stepSpoken: lineOf(calls[0]!).spoken.split(", ").at(-1),
      foldSpoken: foldLineOf(calls).spoken.split(", ").at(-1),
    }),
    bar: pendingCards(shown, MAY).length,
    box: composerFor(shown, box).placeholder,
  };
}

const step = (word: string) => ({ type: "word", glyph: "waiting", word, tone: "warn" });
const YOU = {
  ...{ line: "Waiting for you", looks: "waiting", spoken: "Otto, waiting for you." },
  said: "Otto is waiting for you",
};
const YOUR_STEP = {
  step: step("Waiting for you"),
  ...{ stepSpoken: "waiting for you", foldSpoken: "waiting for you" },
};

describe("#3617: whom a chat waits for", () => {
  it("#3617: a routine's run opened from its page waits only where one of its cards is for the person here", async () => {
    const waiting = async (...asks: Asks[]) => {
      const record = recorded(...asks);
      record.messages = record.messages.map((each) => ({ ...each, checkInId: "morning" }));
      const client = {
        state: { connection: { status: "connected", hello: 1 } },
        ...{ follow: () => {}, unfollow: () => {}, store: { subscribe: () => () => {} } },
        ...{ record: () => record, hideOwn: (text: string) => text },
      };
      const read = await ROUTINE_COMMANDS.readRunConversation(
        { type: "readRunConversation", id: "morning", runId: "r", runAt: AT, sessionKey: "chat" },
        { client, signal: new AbortController().signal } as never,
      );
      return read.status === "kept" && read.waiting;
    };
    const robins = { you: ONLY_NO, canAnswer: [ROBIN] };
    expect(await waiting(robins)).toBe(false);
    expect(await waiting(robins, { kind: "question", ...MINE })).toBe(true);
    expect(await waiting({})).toBe(true);
  });

  it.each([
    ["with one person", {}],
    ["that takes their answer", MINE],
    // An email or a card for the owner alone, on one of the person's devices.
    ["with one person that this device can answer", { you: { answer: true, decline: true } }],
    ["with one person on a device that isn't marked", { you: { answer: false, decline: true } }],
    [
      "with one person on their other marked device, which can't answer it",
      { you: { answer: false, decline: true }, canAnswer: [{ owner: true, you: true }] },
    ],
  ] as [string, Says][])("#3617: a card %s waits for them", (_, says) => {
    const box = "Answer above, or message Otto";
    expect(read(chat(says))).toEqual({ ...YOU, ...YOUR_STEP, bar: 1, box });
    expect(read(chat({ kind: "question", ...says }))).toEqual({
      ...{ ...YOU, bar: 1, box: "Type your answer, or pick one above" },
    });
  });

  it.each([
    ["someone else's, by name", { you: NEITHER, canAnswer: [ROBIN, { name: "Kit" }] }, "Robin"],
    ["one they may only say no to", { you: ONLY_NO, canAnswer: [ROBIN] }, "Robin"],
    ["the owner's, with no name yet", { you: NEITHER, canAnswer: [{ owner: true }] }, "the owner"],
    ["nobody's by name, as on an unmarked phone", { you: ONLY_NO }, "an answer"],
    ["nobody's who could answer now", { you: NEITHER, canAnswer: [] }, "an answer"],
  ] as [string, Says, string][])(
    "#3617: a card that is %s says so everywhere, with no bar and a plain message box",
    (_, says, who) => {
      const theirs = {
        ...{ line: `Waiting for ${who}`, looks: "thinking" },
        ...{ spoken: `Otto, waiting for ${who}.`, said: `Otto is waiting for ${who}` },
        ...{ bar: 0, box: "Message Otto" },
      };
      const words = `waiting for ${who}`;
      const steps = { step: step(`Waiting for ${who}`), stepSpoken: words, foldSpoken: words };
      for (const interactive of [true, false]) {
        expect(read(chat(says), interactive)).toEqual({ ...theirs, ...steps });
        expect(read(chat({ kind: "question", ...says }), interactive)).toEqual(theirs);
      }
    },
  );

  it("#3617: with one person a chat reads the same whether or not the engine says what this device can do with its card", () => {
    const plain = [true, false].map((interactive) => read(chat({}), interactive));
    for (const says of [
      { you: { answer: false, decline: true } },
      { you: { answer: false, decline: true }, canAnswer: [{ owner: true, you: true }] },
      { you: { answer: true, decline: true } },
    ] as Says[])
      expect([true, false].map((interactive) => read(chat(says), interactive))).toEqual(plain);
  });

  it("#3617: with several people the owner's other device reads Waiting for you, with no bar and a plain message box", () => {
    const says = { you: ONLY_NO, canAnswer: [{ name: "Robin", owner: true, you: true }] } as Says;
    expect(read(chat(says))).toEqual({ ...YOU, ...YOUR_STEP, bar: 0, box: "Message Otto" });
  });

  it("#3617: beside someone else's card, one of theirs is what the chat waits for and the bar goes to", () => {
    const both = chat({ you: NEITHER, canAnswer: [ROBIN] }, { kind: "question", ...MINE });
    expect(read(both)).toMatchObject({ ...YOU, bar: 1, step: step("Waiting for Robin") });
    expect(pendingCards(both, MAY)).toEqual([{ kind: "question", id: both.questions[0]!.id }]);
    // A place that lists every card still has them all.
    expect(openCards(both)).toHaveLength(2);
  });

  it("#6447: two live approvals keep arrival order and an inaccessible question never redirects Review to an old one", () => {
    const both = chat(MINE, MINE, { kind: "question", you: NEITHER });
    const old = { ...both.questions[0]!, id: "old", runId: "before", createdAt: 1, ...MINE };
    const shown = {
      ...both,
      questions: [old, ...both.questions],
      runs: [{ ...both.runs[0]!, id: "before", state: "stopped" as const }, ...both.runs],
    };
    expect(pendingCards(shown, MAY)).toEqual(
      both.approvals.map(({ id }) => ({ kind: "approval", id })),
    );
    expect(pendingCards(shown, { ...MAY, canApprove: false })).toEqual([]);
    expect(pendingCards(shown, { ...MAY, canAnswer: false })).toHaveLength(2);
  });

  it("#3617: someone who may allow a card in another person's chat reads that it waits for them", () => {
    expect(read(chat(MINE), false)).toMatchObject({ ...YOU, ...YOUR_STEP, bar: 1 });
  });

  it("#3617: the card of the message that began the run says who it waits for", () => {
    const note = (shown: Transcript) =>
      receivedNote("waiting", "Otto", "approval", undefined, runWaits(currentRun(shown)!, shown));
    expect(note(chat({ you: NEITHER, canAnswer: [ROBIN] }))).toBe("Otto is waiting for Robin.");
    expect(note(chat(MINE))).toBe("Otto needs your approval below.");
    expect(note(chat({}))).toBe("Otto needs your approval below.");
  });

  it("#3617: the iPhone's message box, which goes by this app's exact words, says Answer above to those who can answer", () => {
    // `composerView` compares the whole sentence: with other words here it would show them as they are.
    expect(read(chat({})).box).toBe("Answer above, or message Otto");
    expect(composerView(chat({}), "Otto", true, true).placeholder).toBe(
      "Answer above, or ask Otto",
    );
    expect(composerView(chat(MINE), "Otto", true, true).placeholder).toBe(
      "Answer above, or ask Otto",
    );
    const theirs = chat({ you: NEITHER, canAnswer: [ROBIN] });
    expect(composerView(theirs, "Otto", true, true).placeholder).toBe("Ask Otto");
  });
});
