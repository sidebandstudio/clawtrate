// Where a finished run's calls are drawn when no history row holds them, with commands shown: on
// the engine, whose rows never hold a call, in the run's line (#4730); on a gateway, whose row lost them, after its rows as before,
// since an absent call says nothing of where it was. The run is the engine client's fold of a turn
// it saw happen. Every name and text is invented.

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

// The machine the engine names, or none on a gateway: what the feed asks of the connection.
const on = vi.hoisted(() => ({ machine: undefined as string | undefined }));
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => on.machine,
}));

const KEY = "t1";
const REPLY = "The beds want water.";
const NARRATION = "First I read the notes.";
const COMMAND = "cat AGENTS.md";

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

/** One event of a turn's work, its kind and payload, numbered in the turn's order (`turn`). */
type Work = [kind: string, payload: Record<string, unknown>];

/** A turn that did `work`, then ended, as this client saw it happen. */
function turn(work: Work[]): Transcript {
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
      text: "Read them",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ...work.map(([kind, payload]) => event(kind, payload)),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return transcriptOf(KEY, record, 5);
}

const ran = (itemId: string, title: string): Work => [
  "item.changed",
  {
    turnId: "u1",
    itemId,
    kind: "command",
    status: "completed",
    title,
    detail: "# Ada",
  },
];

/** A bot message that came into the turn after `callsBefore` of its items, as the engine keeps it. */
const said = (messageId: string, text: string, ordinal: number, callsBefore: number): Work => [
  "bot.message",
  { messageId, turnId: "u1", text, status: "whole", ordinal, callsBefore },
];

/** A turn that ran a command, then replied. */
const replied = () => turn([ran("i1", COMMAND), said("b1", REPLY, 2, 1)]);

/** History's rows drawn with the feed, then the run's line, on the engine or on a gateway. */
function draw(transcript: Transcript, engine: boolean): string {
  on.machine = engine ? "this Mac" : undefined;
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

describe("a finished run's calls that no row holds", () => {
  const LINE = `data-testid="run-line"`;

  it("#4730: are in the run's line on the engine, none before the reply", () => {
    const html = draw(replied(), true);
    const order = [REPLY, LINE, COMMAND].map((words) => html.indexOf(words));
    expect(order[0]).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("#4730: made between two messages, are in the run's line under both", () => {
    const html = draw(
      turn([said("b1", NARRATION, 2, 0), ran("i1", COMMAND), said("b2", REPLY, 3, 1)]),
      true,
    );
    const order = [NARRATION, REPLY, LINE, COMMAND].map((words) => html.indexOf(words));
    expect(order[0]).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("stay after the rows on a gateway, as before", () => {
    // A gateway's rows never say which call a message followed: only the engine's record does.
    const engine = replied();
    const items = engine.items.map(({ followsCall: _, ...item }) => item);
    const html = draw({ ...engine, items }, false);
    expect(html.indexOf(REPLY)).toBeGreaterThan(-1);
    expect(html.indexOf(COMMAND)).toBeGreaterThan(html.indexOf(REPLY));
    expect(html.indexOf(COMMAND)).toBeLessThan(html.indexOf(LINE));
  });
});
