// Find in an open chat goes to a match when the person asks for one, and leaves them where they read
// when it is the chat that changed (#7271). The real bar over a small page. Every text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FindBar } from "../src/Find.tsx";

type Drawn = {
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Drawn[];
};
const require = createRequire(import.meta.url);
const { parseHTML } = require("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};
const { create, act } = require("../../../apps/mobile/node_modules/react-test-renderer") as {
  create(element: unknown): { root: Drawn; update(element: unknown): void; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

/** The chat's height on screen, and the band at its top that a match keeps clear of. */
const HEIGHT = 600;
const BAND = 60;
/** Where a match gone to stands: a third of the way down what is left. */
const PLACED = BAND + (HEIGHT - BAND) / 3;
let page: Document;
let changed: ((changes: { target: Node }[]) => void) | null = null;

const kindOf = (is: (node: Node) => boolean) => ({ [Symbol.hasInstance]: is });
beforeEach(() => {
  page = parseHTML(
    '<html><body><section><div class="transcript"><div class="transcript-inner"></div></div></section></body></html>',
  ).document;
  vi.stubGlobal("NodeFilter", {
    ...{ SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    ...{ FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  });
  for (const [name, is] of [
    ["Text", (node: Node) => node?.nodeType === 3],
    ["Element", (node: Node) => node?.nodeType === 1],
    ["HTMLBRElement", (node: Node) => node?.nodeName === "BR"],
    ["HTMLDetailsElement", (node: Node) => node?.nodeName === "DETAILS"],
  ] as const)
    vi.stubGlobal(name, kindOf(is));
  vi.stubGlobal("getComputedStyle", () => ({ display: "block", paddingTop: `${BAND}px` }));
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: typeof changed) {
        changed = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("document", {
    createTreeWalker: (root: Node, show: number) => page.createTreeWalker(root, show),
    createRange: () => {
      const range = {
        startContainer: null as Node | null,
        setStart: (node: Node) => void (range.startContainer = node),
        setEnd: () => {},
        getBoundingClientRect: () => {
          const unit = range.startContainer!.parentElement!.closest<HTMLElement>("[data-top]")!;
          const top = Number(unit.dataset.top) - scroller().scrollTop;
          return { top, bottom: top + 20 };
        },
      };
      return range;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const scroller = () => page.querySelector<HTMLElement>(".transcript")!;
const inner = () => page.querySelector<HTMLElement>(".transcript-inner")!;

/** Find open over a chat of these messages, each so far down it. */
async function find(messages: [string, number][], history = "complete") {
  let at = 0;
  const add = (words: string, top: number, first = false) => {
    const unit = page.createElement("p");
    unit.setAttribute("data-message", `m${at++}`);
    unit.setAttribute("data-top", String(top));
    unit.textContent = words;
    if (first) inner().prepend(unit);
    else inner().append(unit);
  };
  for (const [words, top] of messages) add(words, top);
  Object.assign(scroller(), {
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, bottom: HEIGHT, height: HEIGHT }),
  });
  let props = { history, connectedAt: 1, first: "a" };
  const bar = () =>
    createElement(FindBar, {
      ...props,
      scope: { current: page.querySelector("section") },
      readEarlier: async () => {},
      onSearch: undefined,
      onClose: () => {},
    } as never);
  let tree!: ReturnType<typeof create>;
  await act(() => void (tree = create(bar())));
  const [input] = tree.root.findAllByProps({ "aria-label": "Find in conversation" });
  return {
    type: (value: string) =>
      act(() => (input!.props.onChange as (event: unknown) => void)({ target: { value } })),
    enter: (shiftKey = false) =>
      act(() => {
        const [keys] = tree.root.findAllByProps({ "data-testid": "find-bar" });
        const quiet = { preventDefault() {}, nativeEvent: {}, target: null };
        (keys!.props.onKeyDown as (event: unknown) => void)({ key: "Enter", shiftKey, ...quiet });
      }),
    /** Something in the chat changes: a clock in it, or with `words` a message that comes last. */
    change: (words?: string) =>
      act(() => {
        if (words) add(words, 9000);
        changed!([{ target: inner() }]);
      }),
    /** The page before the first message comes, with `words` in it. */
    earlier(words: string) {
      add(words, 100, true);
      props = { ...props, history: "complete", first: "b" };
      return act(() => tree.update(bar()));
    },
    async reconnect() {
      props = { ...props, history: "unavailable" };
      await act(() => tree.update(bar()));
      props = { ...props, history: "complete", connectedAt: 2 };
      await act(() => tree.update(bar()));
    },
    /** The person scrolls. */
    scroll: (top: number) => void (scroller().scrollTop = top),
    top: () => Math.round(scroller().scrollTop),
    count: () => tree.root.findAllByProps({ className: "find-count" })[0]!.props.children,
    close: () => act(() => tree.unmount()),
  };
}
/** Where the chat is scrolled to for a match `top` down it. */
const at = (top: number) => top - PLACED;

it("#7271: a change in the chat leaves a reader who scrolled on from a match where they are", async () => {
  const bar = await find([
    ["The compass is here.", 2000],
    ["Another compass.", 5000],
  ]);
  await bar.type("compass");
  expect([bar.top(), bar.count()]).toEqual([at(2000), "1 of 2"]);
  bar.scroll(3000);
  // The clock of a run at work, second after second, then a message with the word in it.
  await bar.change();
  await bar.change();
  expect(bar.top()).toBe(3000);
  await bar.change("A third compass.");
  expect([bar.top(), bar.count()]).toEqual([3000, "1 of 3"]);
  await bar.close();
});

it("#7271: a folded action stays closed through updates until Enter returns to its match", async () => {
  const bar = await find([["Reading the compass.", 2000]]);
  const action = page.createElement("details");
  action.append(inner().firstElementChild!);
  inner().append(action);
  await bar.type("compass");
  expect(action.open).toBe(true);
  action.open = false;
  bar.scroll(3200);
  await bar.change();
  expect(action.open).toBe(false);
  await bar.change("The compass points north.");
  expect([action.open, bar.top(), bar.count()]).toEqual([false, 3200, "1 of 2"]);
  await bar.enter();
  expect([action.open, bar.top(), bar.count()]).toEqual([false, at(9000), "2 of 2"]);
  await bar.enter(true);
  expect([action.open, bar.top(), bar.count()]).toEqual([true, at(2000), "1 of 2"]);
  await bar.close();
});

it("#7271: the next match, the one before and another word are gone to, and the only match again", async () => {
  const bar = await find([
    ["The compass is here.", 2000],
    ["Another compass.", 5000],
    ["One lamp.", 7000],
  ]);
  await bar.type("compass");
  await bar.change();
  await bar.enter();
  expect([bar.top(), bar.count()]).toEqual([at(5000), "2 of 2"]);
  bar.scroll(0);
  await bar.enter(true);
  expect([bar.top(), bar.count()]).toEqual([at(2000), "1 of 2"]);
  bar.scroll(0);
  await bar.change();
  await bar.type("lamp");
  expect([bar.top(), bar.count()]).toEqual([at(7000), "1 of 1"]);
  bar.scroll(0);
  await bar.enter();
  expect([bar.top(), bar.count()]).toEqual([at(7000), "1 of 1"]);
  await bar.close();
});

it("#7271: a chat that is back after a lost connection, with Find still open, is where it was read", async () => {
  const bar = await find([
    ["The compass is here.", 2000],
    ["Another compass.", 5000],
  ]);
  await bar.type("compass");
  bar.scroll(3000);
  await bar.reconnect();
  expect([bar.top(), bar.count()]).toEqual([3000, "1 of 2"]);
  await bar.enter();
  expect(bar.top()).toBe(at(5000));
  await bar.close();
});

it("#7271: a word found only in an earlier page is gone to as that page comes, once", async () => {
  const bar = await find([["The compass is here.", 2000]], "searching");
  await bar.type("kettle");
  bar.scroll(1500);
  await bar.earlier("The kettle is on.");
  expect([bar.top(), bar.count()]).toEqual([at(100), "1 of 1"]);
  bar.scroll(1500);
  await bar.change();
  expect(bar.top()).toBe(1500);
  await bar.close();
});
