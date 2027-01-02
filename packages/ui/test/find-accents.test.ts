// Find in the open chat (Command+F), drawn over a chat's page.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldedMatches } from "../src/find-history.ts";
import { FindBar } from "../src/Find.tsx";
import { foundWords } from "../src/search/found.tsx";

const require = createRequire(import.meta.url);
const { parseHTML } = require("../../engine/node_modules/linkedom") as {
  parseHTML(html: string): { document: Document };
};
type Drawn = { props: Record<string, unknown>; findByProps(props: object): Drawn };
const { create, act } = require("../../../apps/mobile/node_modules/react-test-renderer") as {
  create(element: unknown): { root: Drawn; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

class TestRange {
  startContainer!: Node;
  endContainer!: Node;
  setStart(node: Node) {
    this.startContainer = node;
  }
  setEnd(node: Node) {
    this.endContainer = node;
  }
  getBoundingClientRect() {
    return { top: 0, bottom: 0 };
  }
}
const kindOf = (is: (node: Node) => boolean) => ({ [Symbol.hasInstance]: is });
let page: Document;

beforeEach(() => {
  page = parseHTML(
    '<html><body><section><div class="transcript"><div class="transcript-inner"><div class="msg-unit"><div class="msg" data-role="assistant"><div class="bubble"><div class="md" data-markdown=""><p>Meet José at the Café on Friday.</p></div></div></div></div></div></div></section></body></html>',
  ).document;
  for (const each of page.querySelectorAll("*"))
    Object.assign(each, { getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) });
  vi.stubGlobal("NodeFilter", {
    ...{ SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    ...{ FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  });
  for (const [name, is] of [
    ["Text", (node: Node) => node.nodeType === 3],
    ["Element", (node: Node) => node.nodeType === 1],
    ["HTMLBRElement", (node: Node) => node.nodeName === "BR"],
    ["HTMLDetailsElement", (node: Node) => node.nodeName === "DETAILS"],
  ] as const)
    vi.stubGlobal(name, kindOf(is));
  vi.stubGlobal("getComputedStyle", () => ({ display: "block", paddingTop: "0" }));
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("document", {
    createRange: () => new TestRange(),
    createTreeWalker: (root: Node, show: number) => page.createTreeWalker(root, show),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** What Find says of `typed` in the chat. */
async function findSays(typed: string) {
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(
      createElement(FindBar, {
        scope: { current: page.querySelector<HTMLElement>("section") },
        history: "complete",
        connectedAt: 1,
        first: "m1",
        readEarlier: async () => {},
        onSearch: undefined,
        onClose: () => {},
      }),
    );
  });
  await act(() =>
    (tree.root.findByProps({ type: "text" }).props.onChange as (event: object) => void)({
      target: { value: typed },
    }),
  );
  const said = tree.root.findByProps({ className: "find-count" }).props.children;
  await act(() => tree.unmount());
  return said;
}

it("#9455: Find in a chat finds a word typed with or without its accents, as Search does", async () => {
  for (const typed of ["café", "cafe", "jose", "friday"])
    expect(await findSays(typed), typed).toBe("1 of 1");
  expect(await findSays("cafes")).toBe("No matches");
  expect(foundWords(page.querySelector(".msg-unit")!, "cafe")).toHaveLength(1);
});

it("#9455: a word in the end of a long block of code is counted without its accents too", () => {
  const code = Array.from({ length: 80 }, (_, at) => `line ${at}`).join("\n") + "\n// Café";
  expect(foldedMatches(code, "cafe")).toBe(1);
  expect(foldedMatches(code, "café")).toBe(1);
});
