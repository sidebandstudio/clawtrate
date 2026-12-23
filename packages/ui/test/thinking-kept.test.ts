// A finished run on the engine, with Show thinking on, keeps its reasoning where it was in the
// run: history's rows hold only the bot's words, so the reasoning is drawn from the engine's
// record, in order: before the reply, or with the calls in the run's line where commands are shown
// (#4730). The run is the engine client's fold of a
// turn it saw happen. Every name and text is invented.

import {
  initialState,
  readingContextOf,
  type ClawtrateBridge,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { ActionScope, ItemFeed, RunLine } from "../src/actions/feed.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";

const shown = vi.hoisted(() => ({ commands: false }));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [shown.commands, () => {}],
  useShowThinking: () => [true, () => {}],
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
const FIRST = "The soil looks dry; check the beds first.";
const COMMAND = "ls beds";
const SECOND = "Both beds are listed; the north one is driest.";
const NARRATION = "The north bed first.";
const REPLY = "The beds are dry, so I watered them.";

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

const thought = (itemId: string, detail: string) =>
  event("item.changed", {
    turnId: "u1",
    itemId,
    kind: "thinking",
    status: "completed",
    title: "Thinking",
    detail,
  });

const reply = (messageId: string, text: string, ordinal: number, callsBefore?: number) =>
  event("bot.message", {
    messageId,
    turnId: "u1",
    text,
    status: "whole",
    ordinal,
    ...(callsBefore === undefined ? {} : { callsBefore }),
  });

/**
 * A turn that did `before`, by default reasoned, ran a command and reasoned again, then did `rest`,
 * each made after the events before it, and ended; by default it replied, as an engine from before
 * `callsBefore` sends a reply.
 */
function turn(
  rest = () => [reply("b1", REPLY, 2)],
  before = () => [
    thought("r1", FIRST),
    event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "command",
      status: "completed",
      title: COMMAND,
      detail: "north\nsouth",
    }),
    thought("r2", SECOND),
  ],
): Transcript {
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
  const record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Check the beds",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ...before(),
    ...rest(),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return transcriptOf(KEY, record, 5);
}

/** History's rows drawn with the feed, then the run's line, the run ended, so none is drawn from the engine's run. */
function draw(transcript: Transcript, commands: boolean): string {
  shown.commands = commands;
  const bridge = {
    invoke: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  const scope = createElement(ActionScope, {
    taskKey: KEY,
    transcript,
    engineRuns: [],
    lost: false,
    readOnly: true,
    ctx: readingContextOf(transcript),
    children: [
      ...transcript.items.map((item) => createElement(ItemFeed, { key: item.id, itemId: item.id })),
      ...transcript.runs.map((run) => createElement(RunLine, { key: `line-${run.id}`, run })),
    ],
  });
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardScope, { taskKey: KEY, transcript, children: scope }),
    }),
  );
}

describe("a finished run on the engine, with Show thinking on", () => {
  it("keeps its reasoning in order before the reply", () => {
    const html = draw(turn(), false);
    expect(html.indexOf(FIRST)).toBeGreaterThan(-1);
    expect(html.indexOf(FIRST)).toBeLessThan(html.indexOf(SECOND));
    expect(html.indexOf(SECOND)).toBeLessThan(html.indexOf(REPLY));
  });

  it("#4730: keeps each reasoning in order with the calls in the run's line, with Show commands on", () => {
    const html = draw(turn(), true);
    // The reasoning that led to the command is inside its card, which a markup render keeps closed.
    const card = html.indexOf('data-call="i1"');
    expect(card).toBeGreaterThan(-1);
    expect(html.indexOf(FIRST)).toBe(-1);
    expect(card).toBeLessThan(html.indexOf('data-thought="reasoning:r2"'));
    expect(html.indexOf(SECOND)).toBeGreaterThan(card);
    expect(html.indexOf(REPLY)).toBeGreaterThan(-1);
    expect(html.indexOf(REPLY)).toBeLessThan(html.indexOf(`data-testid="run-line"`));
    expect(html.indexOf(`data-testid="run-line"`)).toBeLessThan(card);
  });

  it("keeps the reasoning after a call before the message the engine placed after that call", () => {
    const narrated = () =>
      turn(() => [
        reply("b1", NARRATION, 2, 1),
        event("item.changed", {
          turnId: "u1",
          itemId: "i2",
          kind: "command",
          status: "completed",
          title: "water north",
          detail: "done",
        }),
        reply("b2", REPLY, 3, 2),
      ]);
    const inOrder = (html: string, words: string[]) => {
      const order = words.map((each) => html.indexOf(each));
      expect(order[0]).toBeGreaterThan(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    };
    inOrder(draw(narrated(), false), [SECOND, NARRATION, REPLY]);
    // With commands shown it is inside the call it led to, in the run's line (#4730).
    const html = draw(narrated(), true);
    inOrder(html, [NARRATION, REPLY, 'data-testid="run-line"', 'data-call="i1"', 'data-call="i2"']);
    expect(html).not.toContain(SECOND);
  });

  it("#4172: one reasoning before a reply is one Thought line right over it, never two", () => {
    for (const commands of [false, true]) {
      const html = draw(
        turn(
          () => [reply("b1", REPLY, 2, 0)],
          () => [thought("r1", FIRST)],
        ),
        commands,
      );
      expect(html.match(/<details class="thought"/g)).toHaveLength(1);
      expect(html.split(FIRST)).toHaveLength(2);
      // Raw comes with Show commands alone (7.11).
      expect(html.match(/>Raw</g) ?? []).toHaveLength(commands ? 1 : 0);
      expect(html).toMatch(
        /<details class="thought" data-place="reply" data-thought="reasoning:r1">.*?<\/details><div class="msg-unit" data-message="b1"/,
      );
    }
  });
});
