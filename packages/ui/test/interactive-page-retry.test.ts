// An interactive page whose runtime failed to load: Try again loads it again, and the page starts.
// Mounted through the real component; the runtime's chunk is a stand-in whose first load fails.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const loads = vi.hoisted(() => ({ failing: 1, count: 0 }));
vi.mock("../src/work/page-runtime.ts", () => {
  loads.count += 1;
  if (loads.failing > 0) {
    loads.failing -= 1;
    throw new Error("Failed to fetch dynamically imported module");
  }
  return { pageRuntime: { frame: "<!doctype html><title>frame</title>", worker: "worker" } };
});

// What the started page's effect touches, in a test without a browser.
const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, {
  window: { ...listeners, matchMedia: () => ({ ...listeners }) },
  document: { documentElement: {} },
  getComputedStyle: () => ({ colorScheme: "dark", getPropertyValue: () => "" }),
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const all = (test: (node: Instance) => boolean) => tree!.root.findAll(test);
const text = (node: Instance): string =>
  [node.props.children]
    .flat()
    .map((child) =>
      typeof child === "string"
        ? child
        : child && typeof child === "object"
          ? text(child as Instance)
          : "",
    )
    .join("");

describe("an interactive page whose runtime didn't load", () => {
  it("loads it again on Try again, and starts the page", async () => {
    const { PageSurface } = await import("../src/work/InteractivePage.tsx");
    await act(async () => {
      tree = create(
        createElement(PageSurface, {
          source: "<p>Hi</p>",
          title: "Trail map",
          onClose: () => {},
          onHeight: () => {},
        }),
        { createNodeMock: () => ({ contentWindow: { postMessage() {} } }) },
      );
    });
    await settle();
    const status = all((node) => node.props.role === "status");
    expect(status.map(text)).toEqual(["The page didn’t start. Try again"]);
    expect(all((node) => node.type === "iframe")).toHaveLength(0);
    const retry = all((node) => node.type === "button")[0]!;
    await act(async () => (retry.props.onClick as () => void)());
    await settle();
    expect(loads.count).toBe(2);
    expect(all((node) => node.props.role === "status")).toHaveLength(0);
    const frame = all((node) => node.type === "iframe");
    expect(frame.map((node) => node.props.title)).toEqual(["Trail map"]);
  });
});
