// Where a finished run's calls are drawn when no history row holds them, with commands shown: on
// the engine, whose rows never hold a call, before the reply its record places after them; on a
// gateway, whose row lost them, after its rows as before, since an absent call says nothing of
// where it was. The run is the engine client's fold of a turn it saw happen. Every name and text
// is invented.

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
  useEngineMachine: () => on.machine,
}));

const KEY = "t1";
const REPLY = "The beds want water.";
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

/** A turn that ran a command, then replied, and ended, as this client saw it happen. */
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
      text: "Read them",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "command",
      status: "completed",
      title: COMMAND,
      detail: "# Ada",
    }),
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

/** History's rows drawn with the feed, on the engine or on a gateway. */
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

describe("a finished run's calls that no row holds", () => {
  it("are drawn before the reply on the engine", () => {
    const html = draw(turn(), true);
    expect(html.indexOf(COMMAND)).toBeGreaterThan(-1);
    expect(html.indexOf(COMMAND)).toBeLessThan(html.indexOf(REPLY));
  });

  it("stay after the rows on a gateway, as before", () => {
    const html = draw(turn(), false);
    expect(html.indexOf(REPLY)).toBeGreaterThan(-1);
    expect(html.indexOf(COMMAND)).toBeGreaterThan(html.indexOf(REPLY));
  });
});
