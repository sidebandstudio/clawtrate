// A comment on a quoted passage is written in a box that follows the passage. The passage can leave
// the view, as a chat at its end goes on to a new reply: the box then stays, and with it the
// keyboard (#7274). The real box over a small page. Every text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import type * as ReactDom from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuoteAction } from "../src/ReplyQuotes.tsx";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<typeof ReactDom>()),
  createPortal: (children: unknown) => children,
}));

type Drawn = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Drawn) => boolean): Drawn[];
};
const require = createRequire(import.meta.url);
const { parseHTML } = require("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};
const { create, act } = require("../../../apps/mobile/node_modules/react-test-renderer") as {
  create(element: unknown, options: object): { root: Drawn; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

/** The chat on screen, and the band at its top its header stands over. */
const SIGHT = { top: 100, bottom: 700, left: 0, right: 800, width: 800, height: 600 };
const CLEAR = 60;
const BOX = { offsetHeight: 120, offsetWidth: 320 };
/** Where the passage's one line is drawn. */
let line = 0;
let listeners: Record<string, (() => void)[]> = {};
const heard = (name: string, run: () => void) => void (listeners[name] ??= []).push(run);
const tell = (name: string) => act(() => listeners[name]!.forEach((run) => run()));
const kindOf = (is: (node: Node) => boolean) => ({ [Symbol.hasInstance]: is });

let wrap: HTMLElement;
beforeEach(() => {
  line = 300;
  listeners = {};
  const page = parseHTML(
    '<html><body><div id="wrap"><div class="transcript"><div class="transcript-inner"><div class="msg-unit" data-message="m1"><div class="msg" data-role="assistant"><div class="bubble"><div data-markdown><p>Water the beds twice.</p></div></div></div></div></div></div></div></body></html>',
  ).document;
  wrap = page.querySelector<HTMLElement>("#wrap")!;
  Object.assign(wrap, { getBoundingClientRect: () => SIGHT });
  for (const each of page.querySelectorAll("*"))
    Object.assign(each, { checkVisibility: () => true, getClientRects: () => [{}] });
  const words = page.querySelector("p")!.firstChild!;
  const range = () => ({
    ...{ startContainer: words, startOffset: 0, endContainer: words, endOffset: 5 },
    ...{ commonAncestorContainer: words, intersectsNode: () => true },
    ...{ setStart() {}, setEnd() {}, selectNodeContents() {} },
    getClientRects: () => [
      { ...{ top: line, bottom: line + 20, height: 20 }, ...{ left: 40, right: 140, width: 100 } },
    ],
  });
  const selected = range();
  vi.stubGlobal(
    "Range",
    kindOf((node) => (node as unknown) === selected),
  );
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1, SHOW_TEXT: 4 });
  for (const [name, is] of [
    ["Text", (node: Node) => node?.nodeType === 3],
    ["Element", (node: Node) => node?.nodeType === 1],
    ["HTMLBRElement", (node: Node) => node?.nodeName === "BR"],
  ] as const)
    vi.stubGlobal(name, kindOf(is));
  vi.stubGlobal("getComputedStyle", () => ({ scrollPaddingTop: `${CLEAR}px` }));
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal("Highlight", class {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const selection = {
    ...{ rangeCount: 1, isCollapsed: false },
    ...{ getRangeAt: () => selected, removeAllRanges() {} },
  };
  const events = { addEventListener: heard, removeEventListener() {} };
  vi.stubGlobal("window", { ...events, getSelection: () => selection });
  vi.stubGlobal("document", {
    ...{ ...events, activeElement: null, createRange: range },
    createTreeWalker: (root: Node, show: number) => page.createTreeWalker(root, show),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The passage marked, with its Quote button drawn. */
async function marked() {
  const box = { ...BOX, hidden: false, style: { top: "", left: "" }, contains: () => false };
  const field = { focus() {}, value: "" };
  const createNodeMock = ({ type, props }: { type: string; props: { className?: string } }) =>
    props.className === "quote-action" ? box : type === "textarea" ? field : null;
  const place = { gatewayId: "g", taskKey: "t1", sessionId: "s1" };
  const element = createElement(QuoteAction, {
    ...{ wrap, place, bot: "Ada", empty: true, full: false, send() {} },
  } as never);
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(element, { createNodeMock })));
  await tell("selectionchange");
  return {
    box,
    write: () =>
      act(() => {
        const [button] = tree.root.findAll(({ type }) => type === "button");
        (button!.props.onClick as () => void)();
      }),
    /** The passage is drawn at `top` now: the chat went on, or the person scrolled. */
    async moves(top: number) {
      line = top;
      await tell("scroll");
    },
    close: () => act(() => tree.unmount()),
  };
}

it("#7274: the box a comment is written in stays on screen as its passage leaves the view, and goes back to it", async () => {
  const at = await marked();
  await at.write();
  expect([at.box.hidden, at.box.style.top]).toEqual([false, "228px"]);
  // A long reply: the passage goes up and out of the view.
  await at.moves(-400);
  expect([at.box.hidden, at.box.style.top]).toEqual([false, `${CLEAR}px`]);
  // Scrolled up by the person, it is below the view.
  await at.moves(1500);
  expect([at.box.hidden, at.box.style.top]).toEqual([
    false,
    `${SIGHT.height - BOX.offsetHeight - 8}px`,
  ]);
  await at.moves(300);
  expect([at.box.hidden, at.box.style.top]).toEqual([false, "228px"]);
  await at.close();
});

it("#7274: the Quote button alone still goes with its passage", async () => {
  const at = await marked();
  expect(at.box.hidden).toBe(false);
  await at.moves(-400);
  expect(at.box.hidden).toBe(true);
  await at.moves(300);
  expect(at.box.hidden).toBe(false);
  await at.close();
});
