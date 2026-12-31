// An interactive page whose runtime failed to load: Try again loads it again, and the page starts.
// And one that is only slow: it says it hasn't started yet, and is drawn once it does (#4288).
// And what stays of what was set on a page once its frame is gone (#3925). Mounted through the real component; the runtime's chunk is a stand-in whose first load fails.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import type {
  AppLink,
  AppSummary,
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  PageValues,
} from "@clawtrate/core";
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
  async function open(result: string, onEdited = (_edited: boolean) => {}, more: object = {}) {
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
          onEdited,
          onClose: () => {},
          onHeight: () => {},
          ...more,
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

  it("#8163: Refresh leaves with a failed frame and Try again starts a clean page", async () => {
    loads.failing = 0;
    const { AppSurface } = await import("../src/apps/AppSurface.tsx");
    const { BridgeProvider } = await import("../src/bridge.tsx");
    const app = { id: "budget", name: "Budget", version: 1, changed: 0 } as AppSummary;
    const state = {
      connection: { status: "connected", gatewayId: "home", target: 1 },
      apps: [app],
    };
    const subscribers = new Set<(next: typeof state) => void>();
    const bridge = {
      getState: () => state,
      subscribe(listener: (next: typeof state) => void) {
        subscribers.add(listener);
        return () => subscribers.delete(listener);
      },
      async invoke(command: BridgeCommand) {
        if (command.type === "readAppSource") return { source: "<p>Budget</p>", collections: [] };
        return { values: [["count", String(app.changed)]] };
      },
    } as unknown as ClawtrateBridge;
    const frame = { postMessage() {} };
    const say = (data: object) =>
      act(async () => {
        for (const listener of [...hearing])
          listener({ source: frame, data: { clawtratePage: true, ...data } });
      });
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(AppSurface, { app }),
        }),
        { createNodeMock: () => ({ contentWindow: frame }) },
      );
    });
    await act(() => vi.dynamicImportSettled());
    await say({ listening: true });
    await say({ edited: true });
    await act(async () => {
      app.changed++;
      for (const listener of subscribers) listener(state);
    });
    const buttons = () => all((node) => node.type === "button");
    expect(buttons().map(text)).toEqual(["Refresh"]);
    await say({ error: "Stopped" });
    expect(buttons().map(text)).toEqual(["Try again"]);
    expect(all((node) => node.type === "iframe")).toHaveLength(0);
    await act(async () => (buttons()[0]!.props.onClick as () => void)());
    expect(all((node) => node.type === "iframe")).toHaveLength(1);
    expect(buttons()).toHaveLength(0);
  });

  it("#7316: the design follows only this frame's edit flag and lets go on restart", async () => {
    const changes: boolean[] = [];
    const frame = await open("design", (edited) => changes.push(edited));
    await frame.say({ edited: true });
    expect(changes.at(-1)).toBe(true);
    await frame.say({ listening: true });
    expect(changes.at(-1)).toBe(false);
    await frame.say({ edited: true });
    await leave();
    expect(changes.at(-1)).toBe(false);
    await frame.say({ edited: true });
    expect(changes.at(-1)).toBe(false);
  });

  it("#7011: a frame holds an idle update until cleared or closed, at most three days from the first edit", async () => {
    const { followUnsent, useUnsentHere } = await import("../src/unsent-here.ts");
    const { restartWaitingMessages } = await import("../src/update-restart.ts");
    const told: (boolean | number)[] = [];
    const stop = followUnsent((value) => told.push(value), new EventTarget() as Document);
    const hour = 3600000;
    const start = 500000 * hour;
    vi.useFakeTimers();
    vi.setSystemTime(start);
    const Warning = () =>
      createElement(
        "output",
        {},
        restartWaitingMessages({ bots: [], tasksByBot: {}, transcripts: {} }, useUnsentHere()),
      );
    let prompt!: Renderer;
    await act(async () => {
      prompt = create(createElement(Warning));
    });
    const details = () => prompt.root.findAll((node) => node.type === "output").map(text);
    try {
      const first = await open("workout");
      await first.say({ edited: "yes" });
      expect(told).toEqual([false]);
      await first.say({ edited: true });
      expect(told).toEqual([false, start]);
      expect(details()).toEqual(["Restarting discards changes on 1 page."]);
      vi.setSystemTime(start + 23 * hour);
      await first.say({ edited: true });
      expect(told.at(-1)).toBe(start + 23 * hour);
      vi.setSystemTime(start + 71 * hour);
      await first.say({ edited: true });
      // Main waits 24 hours past the hour reported, even if a frame keeps reporting edits.
      expect(told.at(-1)).toBe(start + 48 * hour);
      await first.say({ edited: false });
      expect(details()).toEqual([""]);
      expect(told.at(-1)).toBe(false);
      await first.say({ edited: true });
      expect(told.at(-1)).toBe(start + 71 * hour);
      await first.say({ listening: true });
      expect(told.at(-1)).toBe(false);
      await first.say({ edited: true });
      await leave();
      expect(told.at(-1)).toBe(false);
      const next = await open("another");
      await first.say({ edited: true });
      expect(told.at(-1)).toBe(false);
      await next.say({ edited: true });
      expect(details()[0]).toContain("Restarting");
      await next.say({ error: "Stopped" });
      expect(told.at(-1)).toBe(false);
    } finally {
      stop();
      await act(async () => prompt.unmount());
    }
  });

  it("#8196: a new start drops what was typed until the page itself has stored it", async () => {
    let elsewhere: [string, string][] = [["music", "on"]];
    const app = {
      ...{ keepsValues: true, state: { connected: true }, values: () => elsewhere },
      open: () => ({ receive() {}, close() {} }),
    };
    let drops: boolean | undefined;
    const onTyped = (_typed: unknown, unstored: readonly unknown[] | null) =>
      void (drops = unstored === null || unstored.length > 0);
    const page = await open("", undefined, { result: undefined, app, onTyped });
    expect(drops).toBe(false);
    await page.say({ typed: [["Rain", "On", true]] });
    expect(drops).toBe(true);
    // The same choice made on another device isn't this page's own.
    elsewhere = [...elsewhere, ["sun", "on"]];
    await page.say({ typed: [["Rain", "On", true]] });
    expect(drops).toBe(true);
    await page.say({
      kept: [
        ["music", "on"],
        ["rain", "on"],
      ],
    });
    expect(drops).toBe(false);
    await page.say({ typed: [["Note", "beans", false]] });
    expect(drops).toBe(true);
    await page.say({ typed: [] });
    expect(drops).toBe(false);
    await page.say({ typed: "more than can be told" });
    expect(drops).toBe(true);
  });

  it("#8498: Refresh names the saved field another device replaces, even after an earlier offer", async () => {
    const { createAppSession } = await import("@clawtrate/core");
    let saved: PageValues = [];
    const link = {
      values: async () => saved,
      write: async () => ({ outcome: "taken" }),
    } as unknown as AppLink;
    const app = createAppSession({ appId: "trip", gatewayId: "home", values: saved, link });
    let changed = 0;
    const follow = (values: PageValues) =>
      act(async () => {
        saved = values;
        app.follow({
          connection: { status: "connected", gatewayId: "home" },
          apps: [{ id: "trip", changed: ++changed }],
        } as unknown as ClawtrateState);
      });
    await follow([]);
    const onTyped = vi.fn();
    const onRefresh = vi.fn();
    const page = await open("", undefined, { result: undefined, app, onTyped, onRefresh });
    const note = ["Note", "milk", false];
    const typed = [note, ["Day", "Friday", false]];
    await page.say({ edited: true });
    await page.say({ typed });
    saved = [
      ["note", "milk"],
      ["day", "Friday"],
    ];
    await page.say({ kept: saved });
    expect(onTyped).toHaveBeenLastCalledWith(typed, []);
    await follow([...saved, ["other", "milk"]]);
    expect(onRefresh).toHaveBeenLastCalledWith(expect.any(Function));
    expect(onTyped).toHaveBeenLastCalledWith(typed, []);
    await follow([
      ["note", "tea"],
      ["day", "Friday"],
      ["other", "milk"],
    ]);
    expect(onTyped).toHaveBeenLastCalledWith(typed, [note]);
    await follow([["day", "Friday"]]);
    expect(onTyped).toHaveBeenLastCalledWith(typed, [note]);
    await follow([
      ["note", "milk"],
      ["day", "Friday"],
    ]);
    expect(onTyped).toHaveBeenLastCalledWith(typed, []);
    app.close();
  });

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

it("#7011: only a person's edits reach the host, until the fields are cleared or removed", () => {
  const script = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
  const told: object[] = [];
  const typed: unknown[] = [];
  const context = {
    tell: (message: object) =>
      "typed" in message ? typed.push(message.typed) : told.push(message),
  };
  // The display's field tracking in isolation, with the browser's controls standing in.
  const from = script.indexOf("  const originalFields =");
  const to = script.indexOf("  function draw(", from);
  expect(from).toBeGreaterThan(0);
  const { observeField, editField, checkFields } = runInNewContext(
    script.slice(from, to) + "\n({ observeField, editField, checkFields })",
    context,
  ) as {
    observeField(field: object): void;
    editField(event: object): void;
    checkFields(): void;
  };
  const label = (name: string) => ({ getAttribute: () => name });
  const note = { ...label("Note"), localName: "textarea", isConnected: true, value: "" };
  const toggle = {
    ...{ ...label("Rain"), localName: "input", type: "checkbox" },
    ...{ isConnected: true, checked: false },
  };
  const input = (target: object, inputType: string, isTrusted = true) =>
    editField({ type: "input", isTrusted, target, inputType });
  observeField(note);
  observeField(toggle);
  note.value = "page filled this in";
  observeField(note);
  input(note, "insertText", false);
  checkFields();
  expect([told, typed]).toEqual([[], []]);
  note.value = "private paste";
  input(note, "insertFromPaste");
  note.value = "dictated words";
  input(note, "insertText");
  toggle.checked = true;
  input(toggle, "");
  expect(typed.at(-1)).toEqual([
    ["Note", "dictated words", false],
    ["Rain", "On", true],
  ]);
  note.value = "";
  checkFields();
  expect(typed.at(-1)).toEqual([["Rain", "On", true]]);
  expect(told).toEqual([{ edited: true }, { edited: true }, { edited: true }]);
  toggle.checked = false;
  input(toggle, "");
  expect(told.at(-1)).toEqual({ edited: false });
  expect(typed.at(-1)).toEqual([]);
  note.value = "more";
  input(note, "insertText");
  note.isConnected = false;
  checkFields();
  expect(told.slice(-2)).toEqual([{ edited: true }, { edited: false }]);
  // A partly typed number such as "-" or "1e" has no value until the number is complete.
  const amount = {
    ...label("Amount"),
    localName: "input",
    type: "number",
    isConnected: true,
    value: "",
    validity: { badInput: false },
  };
  observeField(amount);
  amount.validity.badInput = true;
  input(amount, "insertText");
  checkFields();
  expect(told.at(-1)).toEqual({ edited: true });
  amount.validity.badInput = false;
  input(amount, "deleteContentBackward");
  expect(told.at(-1)).toEqual({ edited: false });
  let on = "false";
  const button = { isConnected: true, getAttribute: () => on };
  observeField(button);
  editField({ type: "click", isTrusted: true, target: { closest: () => button } });
  on = "true";
  checkFields();
  expect(told.at(-1)).toEqual({ edited: true });
  on = "false";
  checkFields();
  expect(told.at(-1)).toEqual({ edited: false });
});

const textField = (id: string, value = "") => ({
  id,
  value,
  isConnected: true,
  localName: "input",
  type: "text",
  matches: () => false,
  getAttribute: (): string | null => null,
});

it.each([false, true])(
  "#7993: typing 4,001 letters without a redraw keeps the title readable, password present %s",
  (password) => {
    const script = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
    const tracking = script.slice(
      script.indexOf("  const originalFields ="),
      script.indexOf("  function draw("),
    );
    const { observeField, editField, entryOf } = runInNewContext(
      tracking + "\ncopyLimit = 1000000; ({ observeField, editField, entryOf })",
      {
        tell() {},
        getComputedStyle: (field: { id: string }) => ({
          webkitTextSecurity: field.id === "Code" ? "disc" : "none",
        }),
      },
    ) as {
      observeField(field: object): void;
      editField(event: object): void;
      entryOf(ops: object[]): { fields: unknown[] };
    };
    const type = (label: string, text: string) => {
      const field = { ...textField(label), getAttribute: () => label };
      observeField(field);
      for (const letter of text) {
        field.value += letter;
        editField({ type: "input", isTrusted: true, target: field });
      }
      return field.value;
    };
    const title = type("Title", "Work");
    const secret = password ? { code: type("Code", "covered") } : {};
    const note = type("Note", "a".repeat(4001));
    const { fields } = entryOf([{ op: "add", values: { title, ...secret, note } }]);
    expect(fields[0]).toEqual(["Title", "Work", false]);
    if (password) expect(fields[1]).toEqual(["Code", "covered", false, true]);
    expect(fields.at(-1)).toEqual(["Note", note, false]);
  },
);

function part(code: string, first: string, last: string) {
  const start = code.indexOf(first);
  const end = code.indexOf(last, start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return code.slice(start, end);
}

it.each([
  ["a promise beside them", "sets.add({ exercise: field.value, date: Promise.resolve('Monday') })"],
  ["a promise that never ends", "sets.add({ exercise: field.value, date: new Promise(() => {}) })"],
  ["a promise that fails", "sets.add({ exercise: field.value, date: Promise.reject(Error()) })"],
  ["a promise of them", "sets.add({ exercise: Promise.resolve(field.value) })"],
  ["a promise of the entry", "sets.add(Promise.resolve({ exercise: field.value }))"],
  ["a function", "sets.add({ exercise: field.value, date: () => 1 })"],
  ["the field itself", "sets.add({ exercise: field })"],
  ["a list", "sets.add({ exercise: [field.value] })"],
  ["an object", "sets.add({ exercise: { text: field.value } })"],
  ["a map", "sets.add(new Map([['exercise', field.value]]))"],
  ["the words alone", "sets.add(field.value)"],
  ["a loop", "(() => { const all = [field.value]; all.push(all); return sets.add({ all }); })()"],
  ["a change with a promise", "sets.update('row', { exercise: field.value, date: field.later })"],
  ["a change of a missing entry", "sets.update(undefined, { exercise: field.value })"],
])("#8221: an app that clears its form keeps the typed words of %s", async (_, save) => {
  const display = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
  const runtime = readFileSync(new URL("../../engine/pages/worker.js", import.meta.url), "utf8");
  const told: { appRefusal?: string; appEntry?: { fields: unknown[] }; appWrite?: object }[] = [];
  // The worker's records API on the display's refusal, with what a browser can copy between them.
  const saving = runInNewContext(
    [
      "class Node {}",
      part(display, "  const MAX_APP_OPS", "  const body ="),
      part(display, "  const originalFields =", "  function draw("),
      part(runtime, "let told =", "const rectOf ="),
      "copyLimit = 1000000; let writes = 0;",
      "const worker = { postMessage: (data) => told(data) };",
      "function send(message) {",
      "const msg = structuredClone(message);",
      part(
        display,
        "      if (asApp && Number.isSafeInteger(msg.appWrite",
        "      if (!resting && msg.focus)",
      ),
      "}",
      "const field = Object.assign(new Node(), typedField, { later: Promise.resolve('Monday') });",
      "observeField(field);",
      "field.value = 'Sow beans';",
      "editField({ isTrusted: true, type: 'input', target: field });",
      "const sets = env.app.records('sets');",
      `const saving = ${save};`,
      "field.value = '';",
      "saving",
    ].join("\n"),
    {
      asApp: true,
      typedField: { ...textField("note"), getAttribute: () => "Note" },
      nodes: new Map(),
      edits: new WeakMap(),
      env: {},
      invalidate() {},
      structuredClone,
      TextEncoder,
      setTimeout: (done: () => void) => setTimeout(done, 0),
      tell: (data: (typeof told)[number]) => told.push(data),
    },
  ) as Promise<unknown>;
  await expect(saving).rejects.toMatchObject({ name: "TypeError" });
  const refusals = () => told.filter((data) => data.appRefusal);
  await vi.waitFor(() => expect(refusals()).toHaveLength(1));
  expect(refusals()[0]!.appRefusal).toBe("invalid");
  expect(refusals()[0]!.appEntry!.fields).toContainEqual(["Note", "Sow beans", false]);
  expect(told.some((data) => data.appWrite)).toBe(false);
});

function pageFields(...fields: object[]) {
  const display = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
  const runtime = readFileSync(new URL("../../engine/pages/worker.js", import.meta.url), "utf8");
  const flags: boolean[] = [];
  const writes: number[] = [];
  const edits = new WeakMap<object, number>();
  // Run the worker's event dispatch and records API, then the display's write and reply paths.
  const { input, save, reply, checkFields, redraw, click } = runInNewContext(
    [
      part(display, "  const MAX_APP_OPS", "  const body ="),
      part(display, "  const originalFields =", "  function draw("),
      part(runtime, "let told =", "const rectOf ="),
      "const worker = { postMessage: data => told(data) }; let writes = 0;",
      "function send(msg) {",
      part(
        display,
        "      if (asApp && Number.isSafeInteger(msg.appWrite",
        "      if (!resting && msg.focus)",
      ),
      "}",
      "function reply(data) {",
      part(display, "    if (Array.isArray(data.pins))", "    // Marking and pins"),
      "}",
      "function save(data) {",
      "const node = {dispatchEvent: () => env.app.records('sets').add({done:true}).catch(() => {})};",
      part(runtime, "  const bubbles = !/^(mouseenter", "\n});"),
      "}",
      "function input(target) { edits.set(target,(edits.get(target) ?? 0)+1); editField({isTrusted:true,type:'input',target}); }",
      "for (const field of nodes.values()) observeField(field);",
      // Run the display's reconciliation around a draw that replaces the field.
      "let serial = nodes.size;",
      "function redraw(...fields) {",
      "const sheet = {}, styles = '', root = {}, identity = new WeakMap(), next = new Map();",
      "const document = {getElementById: id => fields.find(field => field.id === id)};",
      "function visit() {",
      "  for (const old of nodes.values()) old.isConnected = false;",
      "  for (const field of fields) { next.set(++serial, field); identity.set(field, serial); observeField(field); }",
      "}",
      part(display, "    if (sheet.textContent !== styles)", "    looked = false;"),
      "}",
      // The worker receives a click after the browser has sent input for a native toggle.
      "function click(control, child = control) {",
      " const type = 'click', event = {type, target: child, isTrusted:true};",
      " const identity = new WeakMap(Array.from(nodes, ([id, field]) => [field, id]));",
      " if (child !== control) identity.set(child, 99);",
      " const worker = { postMessage(data) { if (control.localName === 'input') input(control); save(data); } };",
      " editField(event);",
      part(
        display,
        "        const target = event.target;",
        "\n      },\n      // The conversation scrolls",
      ),
      "}",
      "({ input, save, reply, checkFields, redraw, click })",
    ].join("\n"),
    {
      asApp: true,
      fills: true,
      synced: false,
      edit() {},
      sendGiven() {},
      nodes: new Map(fields.map((field, i) => [i + 1, field])),
      edits,
      TextEncoder,
      env: { dispatchEvent() {} },
      lift() {},
      invalidate() {},
      HostEvent: Event,
      kindOf: () => Event,
      tell: (data: { edited?: boolean; appWrite?: { n: number } }) => {
        if (data.edited !== undefined) flags.push(data.edited);
        if (data.appWrite) writes.push(data.appWrite.n);
      },
    },
  ) as {
    click(control: object, child?: object): void;
    redraw(...fields: object[]): void;
    input(target: object): void;
    save(data: object): void;
    reply(data: object): void;
    checkFields(saved?: object, reset?: object): void;
  };
  return { input, save, reply, checkFields, redraw, flags, writes, click };
}

it.each(["save", "reset", "restore"])(
  "#7316: clearing a prefilled note stays an edit through a redraw until %s",
  (finish) => {
    const note = textField("note", "Tea");
    const { input, save, reply, redraw, flags, checkFields } = pageFields(note);
    note.value = "";
    input(note);
    if (finish === "save") save({ type: "input", id: 1, edit: 1 });
    const next = { ...textField("note"), form: {} };
    redraw(next);
    expect(flags).toEqual([true]);
    if (finish === "save") reply({ appReply: { n: 1, ids: ["row"] } });
    else if (finish === "reset") checkFields(undefined, next.form);
    else {
      next.value = "Tea";
      input(next);
    }
    expect(flags.at(-1)).toBe(false);
  },
);

const redrawBeforeReply = [
  "redrawn text",
  "redrawn while saving",
  "different choice on redraw",
  "edited after redraw",
  "failed after redraw",
];
const saveCases = [
  "tick",
  "choice",
  "button",
  "another field",
  "failure",
  "later edit",
  "redrawn after saving",
  ...redrawBeforeReply,
];
it.each(saveCases)(
  "#7011: a field releases the update only after its own write succeeds (%s)",
  (kind) => {
    const button = kind === "button" || kind === "redrawn text";
    const choice = kind === "choice" || kind === "different choice on redraw";
    const field = {
      ...textField("entry"),
      localName: choice ? "select" : "input",
      type: button ? "text" : choice ? "select-one" : "checkbox",
      checked: false,
      ...(choice && { selectedOptions: [] }),
    };
    const other = textField("other");
    const { input, save, reply, checkFields, redraw, flags, writes } = pageFields(field, other);
    field.checked = true;
    field.value = "A";
    input(field);
    if (kind === "another field") {
      other.value = "B";
      input(other);
    }
    const id = kind === "another field" ? 2 : button ? 3 : 1;
    save({ type: button ? "click" : "change", id, edit: 1 });
    expect(writes).toEqual([1]);
    expect(flags.at(-1)).toBe(true);
    if (kind === "later edit") input(field);
    const replacement = { ...field };
    if (redrawBeforeReply.includes(kind)) {
      if (kind === "different choice on redraw") replacement.value = "B";
      redraw(replacement);
      expect(flags.at(-1)).toBe(true);
      if (kind === "edited after redraw") input(replacement);
    }
    const failed = kind === "failure" || kind === "failed after redraw";
    reply({ appReply: failed ? { n: 1, error: "Not saved" } : { n: 1, ids: ["row"] } });
    if (kind === "redrawn after saving") {
      expect(flags.at(-1)).toBe(false);
      redraw(replacement);
    }
    checkFields();
    expect(flags.at(-1)).toBe(
      !["tick", "choice", "redrawn while saving", "redrawn after saving"].includes(kind),
    );
    if (button) {
      (field.isConnected ? field : replacement).value = "";
      checkFields();
      expect(flags.at(-1)).toBe(false);
    }
  },
);

it.each(["new id", "swapped ids", "reordered list"])(
  "#7011: a pending save follows a unique redrawn note (%s)",
  (change) => {
    const note = textField("a", "First");
    const other = textField("b", "Second");
    const { input, save, redraw, reply, flags } = pageFields(note, other);
    note.value = "Draft";
    input(note);
    save({ type: "input", id: 1, edit: 1 });
    const moved = textField(
      change === "new id" ? "c" : change === "swapped ids" ? "b" : "a",
      "Draft",
    );
    redraw(textField(change === "swapped ids" ? "a" : "b", "Second"), moved);
    expect(flags.at(-1)).toBe(true);
    reply({ appReply: { n: 1, ids: ["row"] } });
    expect(flags.at(-1)).toBe(false);
  },
);

it("#7011: a moved note keeps its first value until the person restores it", () => {
  const note = textField("a", "First");
  const { input, redraw, flags } = pageFields(note, textField("b"));
  note.value = "Draft";
  input(note);
  const moved = textField("c", "Draft");
  redraw(textField("a"), moved);
  expect(flags.at(-1)).toBe(true);
  moved.value = "First";
  input(moved);
  expect(flags.at(-1)).toBe(false);
});

it.each(["equal before", "equal after", "equal both times"])(
  "#7011: one pending save cannot clear indistinguishable notes (%s)",
  (when) => {
    const note = textField("a");
    const { input, save, redraw, reply, flags } = pageFields(
      note,
      textField("b", when === "equal after" ? "Other" : "Draft"),
    );
    note.value = "Draft";
    input(note);
    save({ type: "input", id: 1, edit: 1 });
    const left = textField("a", "Draft");
    const right = textField("b", when === "equal before" ? "Other" : "Draft");
    redraw(left, right);
    reply({ appReply: { n: 1, ids: ["row"] } });
    expect(flags.at(-1)).toBe(true);
    left.value = "";
    input(left);
    expect(flags.at(-1)).toBe(when !== "equal before");
    right.value = "";
    input(right);
    // A distinguishable second row started at "Other". Clearing it is a new edit.
    if (when === "equal before") {
      expect(flags.at(-1)).toBe(true);
      right.value = "Other";
      input(right);
    }
    expect(flags.at(-1)).toBe(false);
  },
);

it("#7011: saving one unticked box cannot clear three alike after a redraw", () => {
  const tick = { ...textField("a"), type: "checkbox", checked: true };
  const { input, save, redraw, reply, flags } = pageFields(tick);
  tick.checked = false;
  input(tick);
  save({ type: "change", id: 1, edit: 1 });
  const boxes = ["a", "b", "c"].map((id) => ({ ...tick, id }));
  redraw(...boxes);
  reply({ appReply: { n: 1, ids: ["row"] } });
  for (const box of boxes) {
    expect(flags.at(-1)).toBe(true);
    box.checked = true;
    input(box);
  }
  expect(flags.at(-1)).toBe(false);
});

it("#7011: a tick replacing a note with the same id does not inherit its edit", () => {
  const note = textField("a");
  const { input, redraw, flags } = pageFields(note);
  note.value = "Draft";
  input(note);
  redraw({ ...note, type: "checkbox", checked: false });
  expect(flags.at(-1)).toBe(false);
});

it.each(["new edit", "changed value"])(
  "#7011: a redrawn note ignores a stale answer after a %s",
  (change) => {
    const note = textField("a");
    const { input, save, redraw, reply, flags } = pageFields(note);
    note.value = "Draft";
    input(note);
    save({ type: "input", id: 1, edit: 1 });
    if (change === "new edit") input(note);
    else note.value = "Changed";
    redraw(textField("b", note.value));
    reply({ appReply: { n: 1, ids: ["row"] } });
    expect(flags.at(-1)).toBe(true);
  },
);

it.each(["checkbox", "radio", "switch"])(
  "#7011: clicking a %s releases its edit only once its own write succeeds",
  (type) => {
    let on = "false";
    const custom = type === "switch";
    const control = {
      ...textField("toggle"),
      type,
      checked: false,
      localName: custom ? "button" : "input",
      matches: () => custom,
      getAttribute: () => on,
    };
    const child = { closest: () => control };
    const { click, reply, checkFields, flags, writes } = pageFields(control);
    control.checked = true;
    click(control, custom ? child : control);
    on = "true";
    checkFields();
    expect(writes).toEqual([1]);
    expect(flags.at(-1)).toBe(true);
    reply({ appReply: { n: 1, ids: ["row"] } });
    expect(flags.at(-1)).toBe(false);
  },
);

it("#7011: a separate button and a failed click save leave the tick unfinished", () => {
  const tick = { ...textField("tick"), type: "checkbox", checked: false };
  const button = { localName: "button", getAttribute: () => null };
  const { click, reply, flags } = pageFields(tick, button);
  tick.checked = true;
  click(tick);
  reply({ appReply: { n: 1, error: "Failed" } });
  click(button);
  reply({ appReply: { n: 2, ids: ["row"] } });
  expect(flags.at(-1)).toBe(true);
});

it("#7011: an older reply cannot clear a later click on the same switch", () => {
  let on = "false";
  const control = {
    isConnected: true,
    localName: "button",
    matches: () => true,
    getAttribute: () => on,
  };
  const child = { closest: () => control };
  const { click, reply, checkFields, flags } = pageFields(control);
  for (const value of ["true", "false", "true"]) {
    click(control, child);
    on = value;
    checkFields();
  }
  reply({ appReply: { n: 1, ids: ["row"] } });
  expect(flags.at(-1)).toBe(true);
  reply({ appReply: { n: 3, ids: ["row"] } });
  expect(flags.at(-1)).toBe(false);
});

it("#7011: a removed row cannot claim a moved note that now has its id", () => {
  const old = textField("a", "Draft");
  const note = textField("b");
  const { input, redraw, flags } = pageFields(old, note);
  old.value = "Other";
  input(old);
  note.value = "Draft";
  input(note);
  const moved = textField("a", "Draft");
  redraw(moved);
  expect(flags.at(-1)).toBe(true);
  moved.value = "";
  input(moved);
  expect(flags.at(-1)).toBe(false);
});

it("#7011: fifty rows can redraw twice and save in reverse order without a gap in the hold", () => {
  const rows = Array.from({ length: 50 }, (_, i) => textField(String(i)));
  const { input, save, reply, redraw, flags, writes } = pageFields(...rows);
  rows.forEach((row, i) => {
    row.value = "Note " + i;
    input(row);
    save({ type: "input", id: i + 1, edit: 1 });
  });
  expect(writes).toHaveLength(rows.length);
  redraw(...rows.map((row, i) => textField("moved" + i, row.value)).reverse());
  redraw(...rows.map((row, i) => textField("new" + i, row.value)));
  for (let n = rows.length; n > 0; --n) {
    expect(flags.at(-1)).toBe(true);
    reply({ appReply: { n, ids: ["row"] } });
  }
  expect(flags.filter((flag) => !flag)).toHaveLength(1);
  expect(flags.at(-1)).toBe(false);
});

it("#7011: redrawing after every key keeps later text through the first key's save", () => {
  let note = textField("a", "First");
  const { input, save, reply, redraw, flags } = pageFields(note);
  for (const value of ["D", "Dr", "Dra", "Draf", "Draft"]) {
    note.value = value;
    input(note);
    if (value === "D") save({ type: "input", id: 1, edit: 1 });
    note = textField(value, value);
    redraw(note);
    if (value === "Dr") reply({ appReply: { n: 1, ids: ["row"] } });
  }
  expect(flags).not.toContain(false);
  note.value = "First";
  input(note);
  expect(flags.at(-1)).toBe(false);
});
