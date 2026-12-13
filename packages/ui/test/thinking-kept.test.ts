// A finished run on the engine, with Show thinking on, keeps its reasoning where it was in the
// run: history's rows hold only the bot's words, so the reasoning is drawn from the engine's
// record, in order with the calls, before the reply. The run is the engine client's fold of a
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
import { ActionScope, ItemFeed } from "../src/actions/feed.tsx";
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
  useEngineMachine: () => "this Mac",
}));

const KEY = "t1";
const FIRST = "The soil looks dry; check the beds first.";
const COMMAND = "ls beds";
const SECOND = "Both beds are listed; the north one is driest.";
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

/** A turn that reasoned, ran a command, reasoned again, replied and ended. */
function turn(): Transcript {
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
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: REPLY,
      status: "whole",
      ordinal: 2,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return transcriptOf(KEY, record, 5);
}

/** History's rows drawn with the feed, the run ended, so none is drawn from the engine's run. */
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
    children: transcript.items.map((item) =>
      createElement(ItemFeed, { key: item.id, itemId: item.id }),
    ),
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

  it("keeps each reasoning between the calls it came between, with Show commands on", () => {
    const html = draw(turn(), true);
    // The reasoning that led to the command is inside its card, which a markup render keeps closed.
    const card = html.indexOf('data-call="i1"');
    expect(card).toBeGreaterThan(-1);
    expect(html.indexOf(FIRST)).toBe(-1);
    expect(card).toBeLessThan(html.indexOf('data-thought="reasoning:r2"'));
    expect(html.indexOf(SECOND)).toBeGreaterThan(card);
    expect(html.indexOf(SECOND)).toBeLessThan(html.indexOf(REPLY));
  });
});
