// While a question waits, "held" puts the temporary row on the shelf. Its id is local
// until the engine's own message replaces it, so it has no actions (#2507).

import type { ClawtrateBridge, OutgoingMessage } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ShelfRow } from "../src/Composer.tsx";
import { keepSend, NO_ROOM } from "../src/kept-sends.ts";
import { OutgoingBubble } from "../src/LiveTurn.tsx";

const held = (extra: Partial<OutgoingMessage>): OutgoingMessage => ({
  id: "m-1",
  text: "Keep the yearly ones too.",
  mode: "queue",
  status: "held",
  runId: null,
  messageSeq: null,
  leftAt: null,
  createdAt: 1,
  error: null,
  attachments: [],
  ...extra,
});

const row = (message: OutgoingMessage, runsHeld = false) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(ShelfRow, {
        message,
        runsHeld,
        taskKey: "agent:otto:disk-space",
        stopping: false,
        asking: true,
        steers: true,
        engine: true,
        act: () => {},
        onTakenBack: () => {},
        onNotice: () => {},
      }),
    }),
  );

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

/** What a person reads of it. */
const wordsIn = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&#x27;", "'");

describe("a held message on the engine", () => {
  it("F-468: on its way, shows Sending with nothing to press", () => {
    const html = row(held({ id: "sending:1", onItsWay: true }));
    expect(html).toContain("Sending");
    expect(html).not.toContain("Held until you answer");
    expect(html).toContain("Keep the yearly ones too.");
    expect(buttons(html)).toEqual([]);
  });

  it("F-468: a lost confirmation leaves the row unconfirmed with nothing to press", () => {
    const html = row(held({ id: "sending:1", onItsWay: true, unanswered: true }));
    expect(html).toContain("Send unconfirmed");
    expect(buttons(html)).toEqual([]);
  });

  it("F-468: once the engine queues it, offers Edit and Cancel", () => {
    const html = row(held({ status: "queued" }));
    expect(html).toContain("Sends when it&#x27;s done");
    expect(buttons(html)).toEqual(["Edit", "Cancel"]);
  });
});

it("#6441: a message sent just after an engine's update says it waits for the update, not for a run", () => {
  const html = row(held({ status: "queued" }), true);
  expect(html).toContain("Sends after the update");
  expect(html).not.toContain("Sends when it");
  expect(buttons(html)).toEqual(["Edit", "Cancel"]);
});

/** The same message as a bubble in the chat. */
const bubble = (message: OutgoingMessage) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {} as ClawtrateBridge,
      children: createElement(OutgoingBubble, { message, taskKey: "t1", connected: true }),
    }),
  );

describe("a message on its way that the person takes back", () => {
  it("#6470: a message that went out before the disconnect has unconfirmed delivery in both rows", () => {
    const going = held({ id: "sending:1", onItsWay: true, carried: "waiting" });
    for (const html of [row(going), bubble({ ...going, mode: "new", status: "sending" })]) {
      expect(html).toContain("Send unconfirmed");
      expect(html).not.toContain("Sends when reconnected");
      expect(buttons(html)).toEqual(["Take back"]);
    }
  });

  it("#5864: its row says Taking it back, with nothing to press, until the engine has said", () => {
    const going = held({ id: "sending:1", onItsWay: true, carried: "waiting" });
    const both = (more: Partial<OutgoingMessage>) => [
      row({ ...going, ...more }),
      bubble({ ...going, mode: "new", status: "sending", ...more }),
    ];
    for (const html of both({})) {
      expect(html).not.toContain("Taking it back…");
      expect(buttons(html)).toEqual(["Take back"]);
    }
    for (const html of both({ takingBack: true })) {
      expect(html).toContain("Taking it back…");
      expect(html).not.toContain("Sends when reconnected");
      expect(buttons(html)).toEqual([]);
    }
  });
});

describe("a message this device has no room to keep", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("#5864: its row says so five seconds after the press, for as long as it is on its way", () => {
    vi.useFakeTimers();
    const full = () => {
      throw new Error("QuotaExceededError");
    };
    vi.stubGlobal("localStorage", { setItem: full, removeItem: () => {}, getItem: () => null });
    const none = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
    const send = { id: "sending:2", at: Date.now(), text: "Keep the yearly ones too.", ...none };
    const kept = keepSend("engine:e1|t1", send);
    const going = held({ id: "sending:2", onItsWay: true });
    const both = () => [row(going), bubble({ ...going, mode: "new", status: "sending" })];
    const says = () => both().map((html) => wordsIn(html).includes(NO_ROOM));
    vi.advanceTimersByTime(4_000);
    expect(says()).toEqual([false, false]);
    vi.advanceTimersByTime(2_000);
    expect(says()).toEqual([true, true]);
    // Another message's row doesn't, nor its own once the engine has it.
    expect(wordsIn(row(held({ id: "sending:3", onItsWay: true })))).not.toContain(NO_ROOM);
    kept.settled();
    expect(says()).toEqual([false, false]);
  });
});
