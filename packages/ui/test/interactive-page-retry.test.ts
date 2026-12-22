// An interactive page whose runtime failed to load: Try again loads it again, and the page starts.
// And one that is only slow: it says it hasn't started yet, and is drawn once it does (#4288).
// And what stays of what was set on a page once its frame is gone (#3925). Mounted through the real component; the runtime's chunk is a stand-in whose first load fails.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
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

describe("a page still starting past its time, where it can't be seen", () => {
  const frame = { contentWindow: { postMessage() {} } };
  const say = (data: object) =>
    act(async () => {
      for (const heard of [...hearing])
        heard({ source: frame.contentWindow, data: { clawtratePage: true, ...data } });
    });
  const frames = () => all((node) => node.type === "iframe");
  const heights: number[] = [];
  const onHeight = (height: number) => void heights.push(height);
  const onLate = vi.fn();
  const onStarted = vi.fn();
  async function surface(away: boolean) {
    const { PageSurface } = await import("../src/work/InteractivePage.tsx");
    const element = createElement(PageSurface, {
      source: "<p>Hi</p>",
      title: "Trail map",
      away,
      onClose: () => {},
      onHeight,
      onLate,
      onStarted,
    });
    if (tree) return act(async () => tree!.update(element));
    await act(async () => {
      tree = create(element, { createNodeMock: () => frame });
    });
    await act(() => vi.dynamicImportSettled());
  }
  const startLate = async () => {
    loads.failing = 0;
    heights.length = 0;
    onLate.mockClear();
    onStarted.mockClear();
    vi.useFakeTimers();
    await surface(false);
    expect(frames().map((node) => node.props.inert)).toEqual([false]);
    await act(async () => void vi.advanceTimersByTime(10_000));
  };

  it("#4391: Tab doesn't reach a page still starting under the note that says so", async () => {
    await startLate();
    expect(all((node) => node.props.role === "status")).toHaveLength(1);
    expect(frames().map((node) => node.props.inert)).toEqual([true]);
    await say({ height: 300 });
    expect(frames().map((node) => node.props.inert)).toEqual([false]);
  });

  it("#4391: a revision past its time goes on starting under the version drawn in its place, and says how tall it is once it is drawn", async () => {
    await startLate();
    expect(onLate).toHaveBeenCalledTimes(1);
    await surface(true);
    expect(all((node) => node.props.role === "status")).toHaveLength(0);
    expect(frames().map((node) => node.props.inert)).toEqual([true]);
    await say({ height: 300 });
    await say({ started: true });
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(heights).toEqual([]);
    await surface(false);
    expect(heights).toEqual([300]);
    expect(frames().map((node) => node.props.inert)).toEqual([false]);
  });
});

describe("what was set on a page whose frame was removed", () => {
  /** A frame with the page of `result`, and what the app has said to it. */
  async function open(result: string) {
    loads.failing = 0;
    const { PageSurface } = await import("../src/work/InteractivePage.tsx");
    const told: { source?: string; kept?: unknown }[] = [];
    const frame = { postMessage: (message: object) => void told.push(message) };
    await act(async () => {
      tree = create(
        createElement(PageSurface, {
          source: "<p>Hi</p>",
          title: "Budget",
          result,
          onClose: () => {},
          onHeight: () => {},
        }),
        { createNodeMock: () => ({ contentWindow: frame }) },
      );
    });
    await act(() => vi.dynamicImportSettled());
    const say = (data: object) =>
      act(async () => {
        for (const listener of [...hearing])
          listener({ source: frame, data: { clawtratePage: true, ...data } });
      });
    await say({ listening: true });
    return { say, given: told.find((message) => message.source !== undefined)?.kept };
  }
  const leave = async () => {
    await act(async () => tree!.unmount());
    tree = null;
  };

  it("#3925 is given back when the page is met again, and the old frame never writes over it", async () => {
    const left = await open("task\nbudget");
    expect(left.given).toEqual([]);
    await left.say({ started: true });
    await left.say({ kept: [["deposit", "on"]] });
    await leave();
    await left.say({ kept: [["deposit", "late"]] });
    const back = await open("task\nbudget");
    expect(back.given).toEqual([["deposit", "on"]]);
    await back.say({ kept: [["deposit", "off"]] });
    await left.say({ kept: [["deposit", "on"]] });
    await leave();
    expect((await open("task\nbudget")).given).toEqual([["deposit", "off"]]);
  });

  it("#3925 is let go when the page had stopped, and stays when Try again started it", async () => {
    const first = await open("task\nplan");
    await first.say({ kept: [["bed", "north"]] });
    await first.say({ error: "Stopped" });
    const retry = all((node) => node.type === "button")[0]!;
    await act(async () => (retry.props.onClick as () => void)());
    await first.say({ listening: true });
    await first.say({ started: true });
    await leave();
    const again = await open("task\nplan");
    expect(again.given).toEqual([["bed", "north"]]);
    await again.say({ error: "Stopped" });
    await leave();
    expect((await open("task\nplan")).given).toEqual([]);
  });

  it("#3925 stays when the page was only slow: left under the note that says it hasn't started yet", async () => {
    const before = await open("task\nroute");
    await before.say({ started: true });
    await before.say({ kept: [["ferry", "early"]] });
    await leave();
    vi.useFakeTimers();
    const slow = await open("task\nroute");
    expect(slow.given).toEqual([["ferry", "early"]]);
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(all((node) => node.props.role === "status")).toHaveLength(1);
    await leave();
    expect((await open("task\nroute")).given).toEqual([["ferry", "early"]]);
  });
});
