// What `watchOpenOverWindow` marks on the root, over a stand-in page: the elements open in it, and
// the observer's word as they come and go.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchOpenOverWindow } from "../src/open-over-window.ts";

class Node {
  readonly kind: "message" | "menu" | "dialog" | "drawer";
  constructor(kind: Node["kind"]) {
    this.kind = kind;
  }
  /** As the page's selectors find it: a menu lies over the window, only a dialog over the chat. */
  matches(selector: string) {
    if (this.kind === "message") return false;
    if (this.kind === "drawer") return !selector.includes(":not(#work-panel)");
    return this.kind === "dialog" || selector.includes('[role="menu"]');
  }
  querySelector = () => null;
}

let changed: (changes: object[]) => void;
beforeEach(() => {
  vi.stubGlobal("Element", Node);
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(listener: typeof changed) {
        changed = listener;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => void vi.unstubAllGlobals());

function page() {
  const open = new Set<Node>();
  const marks = new Set<string>();
  const stop = watchOpenOverWindow({
    documentElement: {
      toggleAttribute: (name: string, on: boolean) => (on ? marks.add(name) : marks.delete(name)),
      hasAttribute: (name: string) => marks.has(name),
      removeAttribute: (name: string) => marks.delete(name),
    },
    querySelector: (selector: string) => [...open].find((each) => each.matches(selector)) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  } as unknown as Document);
  const tell = (addedNodes: Node[], removedNodes: Node[]) =>
    changed([{ type: "childList", addedNodes, removedNodes }]);
  return {
    stop,
    marks: () => [...marks].sort(),
    add: (node: Node) => (open.add(node), tell([node], [])),
    remove: (node: Node) => (open.delete(node), tell([], [node])),
  };
}

it("#7267: only a dialog over the Work drawer covers the Computer tab inside it", () => {
  const { add, remove, marks, stop } = page();
  add(new Node("drawer"));
  expect(marks()).toEqual(["data-covered"]);
  const modal = new Node("dialog");
  add(modal);
  expect(marks()).toContain("data-chat-covered");
  remove(modal);
  expect(marks()).toEqual(["data-covered"]);
  stop();
});

const [MENU, DIALOG] = [new Node("menu"), new Node("dialog")];

it("#5276: a dialog covers the chat, also one that opens while a menu does, and a menu alone doesn't", () => {
  const { add, remove, marks, stop } = page();
  add(new Node("message"));
  expect(marks()).toEqual([]);
  add(MENU);
  expect(marks()).toEqual(["data-covered"]);
  add(DIALOG);
  expect(marks()).toEqual(["data-chat-covered", "data-covered"]);
  remove(MENU);
  expect(marks()).toEqual(["data-chat-covered", "data-covered"]);
  remove(DIALOG);
  expect(marks()).toEqual([]);
  add(DIALOG);
  stop();
  expect(marks()).toEqual([]);
});
