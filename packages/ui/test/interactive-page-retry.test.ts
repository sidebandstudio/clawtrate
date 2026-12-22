// An interactive page whose runtime failed to load: Try again loads it again, and the page starts.
// And one that is only slow: it says it hasn't started yet, and is drawn once it does (#4288).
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
const loads = vi.hoisted(() => ({ failing: 1, count: 0 }));
vi.mock("../src/work/page-runtime.ts", () => {
  loads.count += 1;
  if (loads.failing > 0) {
    loads.failing -= 1;
    throw new Error("Failed to fetch dynamically imported module");
  }
  return { pageRuntime: { frame: "<!doctype html><title>frame</title>", worker: "worker" } };
});

// What the started page's effect touches, in a test without a browser. What the frame says goes
// to the host's message listeners.
type Heard = (event: { source: unknown; data: unknown }) => void;
const hearing = new Set<Heard>();
const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, {
  window: {
    addEventListener: (type: string, listener: Heard) =>
      type === "message" && hearing.add(listener),
    removeEventListener: (_type: string, listener: Heard) => hearing.delete(listener),
    matchMedia: () => ({ ...listeners }),
  },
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
  vi.useRealTimers();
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

describe("an interactive page that starts after its time", () => {
  it("#4288: a page held past the limit says it hasn't started yet, and is drawn once it starts", async () => {
    loads.failing = 0;
    vi.useFakeTimers();
    const { PageSurface } = await import("../src/work/InteractivePage.tsx");
    const frame = { contentWindow: { postMessage() {} } };
    const say = (data: object) =>
      act(async () => {
        for (const heard of [...hearing])
          heard({ source: frame.contentWindow, data: { clawtratePage: true, ...data } });
      });
    const heights: number[] = [];
    const onStarted = vi.fn();
    const onFailed = vi.fn(() => undefined);
    await act(async () => {
      tree = create(
        createElement(PageSurface, {
          source: "<p>Hi</p>",
          title: "Trail map",
          onClose: () => {},
          onHeight: (height: number) => heights.push(height),
          onStarted,
          onFailed,
        }),
        { createNodeMock: () => frame },
      );
    });
    await act(() => vi.dynamicImportSettled());
    const frames = () => all((node) => node.type === "iframe");
    expect(frames()).toHaveLength(1);
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(all((node) => node.props.role === "status").map(text)).toEqual([
      "This page hasn’t started yet. Try again",
    ]);
    // Still starting at the size it had, so a start that comes later is this page's.
    expect(frames()).toHaveLength(1);
    expect(heights).toEqual([]);
    await say({ started: true });
    await say({ height: 300 });
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(heights).toEqual([300]);
    expect(all((node) => node.props.role === "status")).toHaveLength(0);
    expect(frames().map((node) => node.props.title)).toEqual(["Trail map"]);
    expect(onFailed).not.toHaveBeenCalled();
  });
});
