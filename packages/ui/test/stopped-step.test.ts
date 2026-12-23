// A turn stopped while a call runs, before it said anything (#2611): no history row draws its run,
// so the engine's record does. With Show commands on the call shows as a stopped card and the run
// line counts what is shown; with it off (#3888) only the stop note says what happened. The run is
// the engine client's fold of a turn it saw happen. Every name and text is invented.

import { initialState, readingContextOf, type ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { ActionScope } from "../src/actions/feed.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import { buildLive } from "../src/Conversation.tsx";

const shown = vi.hoisted(() => ({ commands: false }));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [shown.commands, () => {}],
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

function stopped() {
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
      text: "Watch the build",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("item.changed", {
      turnId: "u1",
      itemId: "coder-watch",
      kind: "tool_call",
      status: "running",
      title: "coder: watch_build",
    }),
    event("turn.stopping", { turnId: "u1" }),
    event("turn.ended", { turnId: "u1", status: "stopped" }),
  ]);
  return transcriptOf(KEY, record, 5);
}

function draw(): string {
  const transcript = stopped();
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
  const nodes: ReactNode[] = [
    ...[...parts.endingsBefore.values()].flat(),
    ...(parts.foot as ReactNode[]),
  ];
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

describe("a call stopped mid-way, before the run said anything", () => {
  it("is drawn as a stopped card, and the run line counts it as shown (commands shown)", () => {
    shown.commands = true;
    const html = draw();
    expect(html.match(/data-testid="tool-call"/g)).toHaveLength(1);
    expect(html).toMatch(/data-status="stopped"[^>]*data-call="coder-watch"/);
    expect(html).toContain('aria-label="Stopped · 1 action · 1 stopped"');
    expect(html).not.toContain("shown</span>");
    expect(html).toContain('data-testid="stop-note"');
  });

  it("#3888: with commands hidden, the stop is still said, with no step card and no run line", () => {
    shown.commands = false;
    const html = draw();
    expect(html).toContain('data-testid="stop-note"');
    expect(html).toContain("Stopped after 0s.");
    expect(html).toContain("Completed actions are not undone.");
    expect(html).not.toContain('data-testid="tool-call"');
    expect(html).not.toContain('data-testid="run-line"');
  });
});
