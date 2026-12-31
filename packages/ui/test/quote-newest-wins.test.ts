// A sent quote whose original is in an earlier page waits for that page. Jump to latest, a send or
// the reader's own scrolling meanwhile is newer: when the page comes, nothing goes to the quote
// (#3401). Every text is invented.

import { createRequire } from "node:module";
import type { ReplyQuote, Transcript } from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteNavigation, SentReplyQuotes } from "../src/ReplyQuotes.tsx";

type Node = {
  props: Record<string, unknown>;
  findAll(test: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { root: Node; update(element: unknown): void; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};
const QUOTE: ReplyQuote = {
  messageId: "m-old",
  at: 0,
  text: "Clear the transcode cache.",
  comment: "",
  from: "Otto",
};
const LATER = { id: "i-later", messageId: "m-later" };
const EARLIER = { id: "i-old", messageId: "m-old" };

const frames = () => act(() => new Promise((done) => setTimeout(done, 5)));

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  vi.stubGlobal("CSS", { escape: (text: string) => text });
});
const shown: { unmount(): void }[] = [];
afterEach(async () => {
  await act(() => {
    for (const renderer of shown.splice(0)) renderer.unmount();
  });
  vi.unstubAllGlobals();
});

/**
 * A chat with a sent quote whose original isn't loaded, opened, and its page asked for and on its
 * way. `looked` is every look into the transcript for a message after that.
 */
async function quoteWaiting() {
  type Moved = { type: string; target: unknown; key?: string };
  const listeners = new Map<string, (event: Moved) => void>();
  const looked: string[] = [];
  const scroll = {
    querySelector: (selector: string) => {
      looked.push(selector);
      return null;
    },
    addEventListener: (kind: string, listener: (event: Moved) => void) =>
      listeners.set(kind, listener),
    removeEventListener: (kind: string) => listeners.delete(kind),
  };
  const askEarlier = vi.fn(() => true);
  const draw = ({
    items = [LATER],
    loadingEarlier = false,
    jumps = 0,
    outbox = [] as { id: string }[],
  } = {}) =>
    createElement(QuoteNavigation, {
      transcript: {
        items,
        hasMore: true,
        status: "ready",
        outbox,
      } as unknown as Transcript,
      loadingEarlier,
      askEarlier,
      onOpen: () => {},
      jumps,
      children: createElement(SentReplyQuotes, { messageKey: "sent-1", quotes: [QUOTE] }),
    });
  let renderer!: ReturnType<typeof create>;
  await act(() => {
    renderer = create(draw());
  });
  shown.push(renderer);
  const button = renderer.root.findAll(
    (node) => node.props["data-quote-anchor"] === "sent-1:0",
  )[0]!;
  await act(() =>
    (button.props.onClick as (event: unknown) => void)({
      currentTarget: { closest: () => scroll, getBoundingClientRect: () => ({ top: 200 }) },
    }),
  );
  await frames();
  expect(askEarlier).toHaveBeenCalledWith("quote");
  await act(() => renderer.update(draw({ loadingEarlier: true })));
  const said = () =>
    renderer.root
      .findAll((node) => node.props.role === "status")
      .map((node) => node.props.children);
  expect(said()).toEqual(["Loading earlier messages…"]);
  looked.length = 0;
  /** The earlier page comes in, with whatever else the chat now has. */
  const pageArrives = async (rest: Parameters<typeof draw>[0] = {}) => {
    await act(() => renderer.update(draw({ items: [EARLIER, LATER], ...rest })));
    await frames();
  };
  return { renderer, draw, listeners, looked, said, pageArrives };
}

describe("a quote still waiting for its page", () => {
  it("#3401: Jump to latest before the page comes leaves the quote unvisited and unsaid", async () => {
    const { renderer, draw, looked, said, pageArrives } = await quoteWaiting();
    await act(() => renderer.update(draw({ loadingEarlier: true, jumps: 1 })));
    await pageArrives({ jumps: 1 });
    expect(looked).toEqual([]);
    expect(said()).toEqual([]);
  });

  it("#3401: a send before the page comes leaves the quote unvisited and unsaid", async () => {
    const { renderer, draw, looked, said, pageArrives } = await quoteWaiting();
    // The composer in this window also jumps to the latest message on send.
    const sent = { jumps: 1, outbox: [{ id: "out-1" }] };
    await act(() => renderer.update(draw({ loadingEarlier: true, ...sent })));
    await pageArrives(sent);
    expect(looked).toEqual([]);
    expect(said()).toEqual([]);
  });

  it("#7452: a message queued on another device leaves the jump to a quote in place", async () => {
    const { renderer, draw, looked, said, pageArrives } = await quoteWaiting();
    const outbox = [{ id: "from-phone", status: "queued" }];
    await act(() => renderer.update(draw({ loadingEarlier: true, outbox })));
    expect(said()).toEqual(["Loading earlier messages…"]);
    await pageArrives({ outbox });
    expect(looked).toEqual([':is(.msg-unit, .call-line)[data-message="m-old"]']);
  });

  it.each(["wheel", "touchmove"])(
    "#3401: the reader's own %s before the page comes leaves the quote unvisited and unsaid",
    async (kind) => {
      const { listeners, looked, said, pageArrives } = await quoteWaiting();
      await act(() => listeners.get(kind)!({ type: kind, target: null }));
      await pageArrives();
      expect(looked).toEqual([]);
      expect(said()).toEqual([]);
    },
  );

  it("#3401: a key that scrolls counts as the reader's move; one that doesn't, and a press on a message, don't", async () => {
    const { listeners, looked, pageArrives } = await quoteWaiting();
    await act(() => listeners.get("keydown")!({ type: "keydown", target: null, key: "a" }));
    await act(() => listeners.get("pointerdown")!({ type: "pointerdown", target: {} }));
    await pageArrives();
    expect(looked).toEqual([':is(.msg-unit, .call-line)[data-message="m-old"]']);

    const next = await quoteWaiting();
    await act(() =>
      next.listeners.get("keydown")!({ type: "keydown", target: null, key: "PageUp" }),
    );
    await next.pageArrives();
    expect(next.looked).toEqual([]);
  });

  it("#3401: with nothing done meanwhile, the quote is looked for once its page comes", async () => {
    const { looked, pageArrives } = await quoteWaiting();
    await pageArrives();
    expect(looked).toEqual([':is(.msg-unit, .call-line)[data-message="m-old"]']);
  });
});
