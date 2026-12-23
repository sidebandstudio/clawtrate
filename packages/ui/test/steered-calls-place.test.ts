// A finished turn's calls, with commands shown, each drawn once in the run's line, under the bot's
// messages (#4730), also when the person steered the turn before its first words: the steer then
// stands between the turn's message and the bot's, so each message is matched to its run
// by the run it names. The same when the turn ended stopped with no reply, and when the task is read
// again. The run is the engine client's fold of a turn it saw happen, or of a read of it. Every name
// and text is invented.

import {
  initialState,
  readingContextOf,
  type ClawtrateBridge,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { ActionScope, ItemFeed } from "../src/actions/feed.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import { buildLive } from "../src/Conversation.tsx";

vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [true, () => {}],
  useShowThinking: () => [false, () => {}],
}));

// What a card keeps open lives in the device's store, which a markup render has none of: closed.
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, initial: unknown) => [initial, () => {}],
}));

vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => "this Mac",
}));

const KEY = "t1";
const FIRST = "First I look at the notes.";
const SECOND = "Those are the notes; now the oldest one.";
const REPLY = "The oldest note is from March.";

let sequence = 0;
type StoredEvent = Parameters<typeof applyEvents>[1][number];
const event = (kind: string, payload: Record<string, unknown>): StoredEvent =>
  ({
    sequence: ++sequence,
    eventId: `e${sequence}`,
    commandId: `c${sequence}`,
    taskId: KEY,
    kind,
    occurredAt: 100 + sequence,
    payload,
  }) as StoredEvent;

const said = (messageId: string, text: string, ordinal: number, callsBefore: number) =>
  event("bot.message", { messageId, turnId: "u1", text, status: "whole", ordinal, callsBefore });

const ran = (itemId: string, title: string, status: string) =>
  event("item.changed", { turnId: "u1", itemId, kind: "command", status, title });

type Scene = { steer: boolean; ending: "replied" | "stopped"; reread: boolean };

/**
 * A turn that said something, ran a call, said more and ran a second call, then replied or was
 * stopped during that call; with `steer`, steered before its first words.
 */
function scene({ steer, ending, reread }: Scene): Transcript {
  sequence = 0;
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: 0,
    task: null,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const n = steer ? 1 : 0;
  const record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Read the notes",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    ...(steer
      ? [
          event("message.sent", {
            messageId: "s1",
            role: "person",
            text: "Start with the oldest",
            ordinal: 2,
            status: "steered",
            turnId: "u1",
            callsBefore: 0,
          }),
        ]
      : []),
    said("b1", FIRST, 2 + n, 0),
    ran("i1", "ls notes", "completed"),
    said("b2", SECOND, 3 + n, 1),
    ...(ending === "replied"
      ? [
          ran("i2", "cat notes/march.md", "completed"),
          said("b3", REPLY, 4 + n, 2),
          event("turn.ended", { turnId: "u1", status: "finished" }),
        ]
      : [
          ran("i2", "cat notes/march.md", "running"),
          event("turn.stopping", { turnId: "u1" }),
          event("turn.ended", { turnId: "u1", status: "stopped" }),
        ]),
  ]);
  if (!reread) return transcriptOf(KEY, record, 5);
  const read = fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: record.sequence,
    task: record.task,
    messages: [...record.messages],
    turns: [...record.turns],
    items: [...record.items],
    requests: [...record.requests],
    earlier: record.earlier,
  });
  return transcriptOf(KEY, read, 5);
}

/** The conversation's rows, as it places them: each message, and each run's ending before the next. */
function draw(transcript: Transcript): string {
  const parts = buildLive({ id: "ada", name: "Ada" } as never, { key: KEY } as never, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });
  const nodes: ReactNode[] = [];
  for (const item of transcript.items) {
    if (item.role === "user") nodes.push(...(parts.endingsBefore.get(item.id) ?? []));
    else nodes.push(createElement(ItemFeed, { key: item.id, itemId: item.id }));
  }
  nodes.push(...(parts.endingsBefore.get(null) ?? []), ...(parts.foot as ReactNode[]));
  const bridge = {
    invoke: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardScope, {
        taskKey: KEY,
        transcript,
        children: createElement(ActionScope, {
          taskKey: KEY,
          transcript,
          engineRuns: parts.engineRuns,
          lost: false,
          readOnly: false,
          ctx: readingContextOf(transcript),
          children: nodes,
        }),
      }),
    }),
  );
}

describe("a turn's calls between the bot's messages, commands shown (#4730)", () => {
  for (const steer of [true, false])
    for (const ending of ["replied", "stopped"] as const)
      for (const reread of [false, true])
        it(`are each drawn once, in order, in the run's line under its messages (${steer ? "steered first" : "no steer"}, ${ending}, ${reread ? "read again" : "as it ended"})`, () => {
          const html = draw(scene({ steer, ending, reread }));
          const calls = ['data-call="i1"', 'data-call="i2"'];
          for (const call of calls) expect(html.split(call)).toHaveLength(2);
          const order = [
            FIRST,
            SECOND,
            ...(ending === "replied" ? [REPLY] : []),
            `data-testid="run-line"`,
            ...calls,
          ];
          const at = order.map((words) => html.indexOf(words));
          expect(at.every((each) => each > -1)).toBe(true);
          expect(at).toEqual([...at].sort((a, b) => a - b));
        });
});
