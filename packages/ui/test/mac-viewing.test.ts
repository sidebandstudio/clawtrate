// The one reader of the Mac's picture and its full view (#7267): one question at a time, nothing
// asked for what nobody sees, and a view with control that outlives its connection. The window, its
// dialog and the Mac's answers are stand-ins.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type MacView,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { MacComputer } from "../src/work/MacComputer.tsx";
import {
  macKey,
  macViewer,
  useMacRun,
  useMacWatch,
  type MacTarget,
} from "../src/work/mac-watch.ts";
import { MacViewing, STANDS_MS } from "../src/work/MacViewing.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(element: { type: unknown }): unknown },
  ): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

type Ask = {
  full: boolean;
  view: string | undefined;
  answer(view: Partial<MacView>, older?: boolean): Promise<void>;
};
const body = {};
let tree: Renderer | null = null;
/** Settles each question the Mac was asked in the test. */
const open: (() => void)[] = [];
/** What has the keyboard: the body once what had it is gone. */
let focused: unknown = body;
beforeEach(() => {
  vi.useFakeTimers();
  focused = body;
  vi.stubGlobal("document", {
    ...{ body, hidden: false, documentElement: { dataset: { motion: "reduce" } } },
    ...{ addEventListener() {}, removeEventListener() {} },
    getElementById: () => null,
    get activeElement() {
      return focused;
    },
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
});
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
    // As a connection that ends does: no question is left open for the next one to wait on.
    for (const settle of open.splice(0)) settle();
    await vi.advanceTimersByTimeAsync(0);
  });
  tree = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const target = (more: Partial<MacTarget> = {}): MacTarget => ({
  ...{ name: "Studio Mac", mode: "paired", botName: "Otto", taskKey: "t1" },
  stamp: { gatewayId: "e1", target: 1, hello: 1 },
  ...more,
});

/** The chat's row, as far as the viewer knows it. */
function ChatRow({ of }: { of: string }) {
  useMacRun("turn-1");
  const { press } = useMacWatch("chat", of);
  return createElement("button", {
    className: "mac-row",
    onClick: (event: { currentTarget: HTMLElement }) => press(event.currentTarget, "chat"),
  });
}

/** A row, the Computer tab's or the chat's, and the viewer, on a Mac whose every answer the test gives. */
async function viewing(place: "tab" | "chat" = "tab", first = target(), take?: Promise<boolean>) {
  const asks: Ask[] = [];
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    invoke(command: BridgeCommand) {
      sent.push(command);
      if (command.type === "controlMac")
        return command.take && take ? take : Promise.resolve(command.take);
      if (command.type !== "viewMac") return new Promise(() => {});
      return new Promise((resolve, reject) => {
        open.push(() => reject(new Error("The connection ended.")));
        asks.push({
          full: command.full,
          view: command.view,
          answer: (view, older) =>
            act(async () => {
              const frame = { status: "frame", jpeg: "p", working: true, control: false };
              resolve({ ...frame, ...(!older && { turnId: "turn-1" }), ...view });
              await vi.advanceTimersByTimeAsync(0);
            }),
        });
      });
    },
  } as unknown as ClawtrateBridge;
  const of = macKey(first.stamp, first.taskKey);
  const dialog = {
    querySelector: () => null,
    open: false,
    showModal: () => (dialog.open = true),
    close: () => shut(),
  };
  const display = { focus: () => (focused = display) };
  let now = { target: first as MacTarget | null, chatSeen: true, tabSeen: true, row: true };
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: [
        now.row &&
          (place === "tab"
            ? createElement(MacComputer, { key: "tab", name: "Studio Mac", watching: false, of })
            : createElement(ChatRow, { key: "chat", of })),
        createElement(MacViewing, { key: "viewer", ...now }),
      ] as never,
    });
  await act(() => {
    tree = create(element(), {
      createNodeMock: ({ type }) =>
        type === "dialog"
          ? dialog
          : type === "div"
            ? display
            : { focus() {}, contains: () => false },
    });
  });
  const find = (test: (node: Instance) => boolean) =>
    tree!.root.findAll((node) => typeof node.type === "string" && test(node));
  const shut = () => {
    dialog.open = false;
    (find((node) => node.type === "dialog")[0]!.props.onClose as () => void)();
  };
  const press = (name: string) =>
    act(async () => {
      const [button] = find((node) => node.type === "button" && textOf(node) === name);
      (button!.props.onClick as () => void)();
      await vi.advanceTimersByTimeAsync(0);
    });
  return {
    asks,
    sent,
    dialog,
    display,
    press,
    pictures: () => find((node) => node.type === "img").length,
    open: () =>
      act(async () => {
        const [row] = find((node) => node.props.className === "mac-row");
        (row!.props.onClick as (event: object) => void)({
          currentTarget: { querySelector: () => null },
        });
        await vi.advanceTimersByTimeAsync(0);
      }),
    back: () =>
      act(async () => {
        const [button] = find((node) => node.props["aria-label"] === "Back");
        (button!.props.onClick as () => void)();
        await vi.advanceTimersByTimeAsync(0);
      }),
    passes: (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))),
    now: (next: Partial<typeof now>) =>
      act(async () => {
        now = { ...now, ...next };
        tree!.update(element());
        await vi.advanceTimersByTimeAsync(0);
      }),
  };
}
const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

it("#7267: the full picture is asked for once the small one's answer is there, and the newest wish is next", async () => {
  const v = await viewing();
  expect(v.asks.map(({ full }) => full)).toEqual([false]);
  await v.open();
  await v.passes(500);
  // The Mac is still at the small one.
  expect(v.asks).toHaveLength(1);
  // Opened and closed while it was: the small one is wanted again, and no full one is asked for.
  await v.back();
  await v.open();
  await v.asks[0]!.answer({});
  expect(v.asks.map(({ full }) => full)).toEqual([false, true]);
  await v.back();
  await v.passes(500);
  expect(v.asks).toHaveLength(2);
  await v.asks[1]!.answer({});
  expect(v.asks.map(({ full }) => full)).toEqual([false, true, false]);
});

it("#7267: a picture nobody sees isn't asked for, and one that comes late is dropped", async () => {
  const v = await viewing();
  await v.asks[0]!.answer({});
  expect(v.pictures()).toBe(1);
  await v.passes(650);
  expect(v.asks).toHaveLength(2);
  // Settings covers the chat and Work while an answer is on its way.
  await v.now({ chatSeen: false, tabSeen: false });
  expect(v.pictures()).toBe(0);
  await v.asks[1]!.answer({ jpeg: "late" } as Partial<MacView>);
  await v.passes(10_000);
  expect(v.pictures()).toBe(0);
  expect(macViewer.now().view).toBeNull();
  expect(v.asks).toHaveLength(2);
  await v.now({ chatSeen: true, tabSeen: true });
  expect(v.asks).toHaveLength(3);
});

it("#7267: the picture goes with the last view of it", async () => {
  const v = await viewing();
  await v.asks[0]!.answer({});
  expect(macViewer.now().view).not.toBeNull();
  await v.now({ row: false });
  expect(macViewer.now().view).toBeNull();
  await v.passes(10_000);
  expect(v.asks).toHaveLength(1);
});

/** The person has control of the paired Mac in the full view, and its picture has the keyboard. */
async function controlling(place: "tab" | "chat" = "tab") {
  const v = await viewing(place);
  await v.asks[0]!.answer({});
  await v.open();
  await v.asks.at(-1)!.answer({});
  await v.press("Take control");
  await v.asks.at(-1)!.answer({ control: true, frameId: "f", validForMs: 1200 });
  focused = "the picture";
  return v;
}

it.each([
  ["the connection drops", null],
  ["it is back as another one", target({ stamp: { gatewayId: "e1", target: 1, hello: 2 } })],
  ["another chat is shown", target({ taskKey: "t2" })],
])(
  "#7267: with control held the view stays when %s: no picture, no input, and the keyboard in it",
  async (_, next) => {
    const v = await controlling();
    const asked = v.asks.length;
    const inputs = v.sent.filter(({ type }) => type === "inputMac").length;
    focused = body;
    const { view } = macViewer.now();
    await v.now({ target: next, row: false });
    expect(v.dialog.open).toBe(true);
    expect(v.pictures()).toBe(0);
    // Also not in a drawing that still finds the last picture, before it is dropped.
    await act(() => macViewer.put({ view }));
    expect(v.pictures()).toBe(0);
    await v.press("Watching");
    await v.press("Take control");
    expect(v.sent.filter(({ type }) => type === "controlMac").at(-1)).toMatchObject({
      take: false,
    });
    await act(() => macViewer.put({ view: null }));
    expect(macViewer.now().view).toBeNull();
    // Not a button: the next space would press it.
    expect(focused).toBe(v.display);
    await v.passes(10_000);
    expect(v.asks).toHaveLength(asked);
    expect(v.sent.filter(({ type }) => type === "inputMac")).toHaveLength(inputs);
    await v.back();
    expect(v.dialog.open).toBe(false);
    expect(macViewer.now()).toMatchObject({ open: false, kept: false });
  },
);

it("#7267: a view that only watches goes with its connection", async () => {
  const v = await viewing();
  await v.asks[0]!.answer({});
  await v.open();
  await v.now({ target: null, row: false });
  expect(tree!.root.findAll((node) => node.type === "dialog")).toEqual([]);
  expect(macViewer.now()).toMatchObject({ open: false, view: null });
});

it("#7267: even if only watching, the person closes the empty chat view after Stop", async () => {
  const v = await viewing("chat");
  await v.asks[0]!.answer({});
  await v.open();
  await v.asks.at(-1)!.answer({});
  expect(v.pictures()).toBe(1);
  await v.now({ row: false });
  expect(v.dialog.open).toBe(true);
  expect(v.pictures()).toBe(0);
  await v.back();
  expect(v.dialog.open).toBe(false);
});

it("#7267: a view from the chat releases control at the end of its run and keeps the keyboard", async () => {
  const v = await controlling("chat");
  expect(v.sent.filter((c) => c.type === "viewMac").map((c) => c.runId)).toEqual([
    "turn-1",
    "turn-1",
    "turn-1",
  ]);
  expect(v.sent.find((c) => c.type === "controlMac")).toMatchObject({
    take: true,
    remote: { runId: "turn-1" },
  });
  await v.passes(180);
  const late = v.asks.at(-1)!;
  focused = body;
  await v.now({ row: false });
  expect(v.dialog.open).toBe(true);
  expect(v.pictures()).toBe(0);
  expect(focused).toBe(v.display);
  expect(v.sent.at(-1)).toMatchObject({
    type: "controlMac",
    take: false,
    remote: { runId: "turn-1" },
  });
  const asked = v.asks.length;
  await late.answer({ control: true, frameId: "g", validForMs: 1200 });
  await v.passes(10_000);
  expect(v.asks).toHaveLength(asked);
  expect(macViewer.now().view).toBeNull();
  expect(v.pictures()).toBe(0);
  await v.back();
  expect(v.dialog.open).toBe(false);
});

it("#7267: locking a paired Mac clears a chat view without giving the keyboard to the chat", async () => {
  const v = await controlling("chat");
  await v.passes(180);
  focused = body;
  await v.asks.at(-1)!.answer({ status: "locked", control: false });
  expect(v.dialog.open).toBe(true);
  expect(v.pictures()).toBe(0);
  expect(focused).toBe(v.display);
  const asked = v.asks.length;
  await v.passes(10_000);
  expect(v.asks).toHaveLength(asked);
  expect(macViewer.now().view).toBeNull();
});

it("#7267: a lock reported while Take control is pending wins over its late answer", async () => {
  const gate = Promise.withResolvers<boolean>();
  const v = await viewing("chat", target(), gate.promise);
  await v.asks[0]!.answer({});
  await v.open();
  await v.asks.at(-1)!.answer({});
  await v.passes(180);
  await v.press("Take control");
  await v.asks.at(-1)!.answer({ status: "locked" });
  expect(v.pictures()).toBe(0);
  expect(v.dialog.open).toBe(true);
  expect(v.sent.at(-1)).toMatchObject({ type: "controlMac", take: false });
  const asked = v.asks.length;
  gate.resolve(true);
  await v.passes(5000);
  expect(v.asks).toHaveLength(asked);
  expect(macViewer.now().view).toBeNull();
});

it.each(["local", "paired"] as const)(
  "#7267: a %s chat cannot show or take control from an older engine while its task still says running",
  async (mode) => {
    const v = await viewing("chat", target({ mode }));
    await v.asks[0]!.answer({});
    await v.open();
    await v.asks.at(-1)!.answer({}, true);
    await v.press("Take control");
    expect(v.pictures()).toBe(0);
    expect(v.sent.some((c) => c.type === "controlMac")).toBe(false);
  },
);

it("#7267: the local chat names its turn when it pauses the Mac", async () => {
  const v = await viewing("chat", target({ mode: "local" }));
  await v.asks[0]!.answer({});
  await v.open();
  await v.asks.at(-1)!.answer({});
  await v.press("Take control");
  expect(v.sent.find((c) => c.type === "controlMac")).toMatchObject({
    take: true,
    chat: { key: "t1", runId: "turn-1" },
  });
});

it.each([
  ["chat", "local"],
  ["tab", "paired"],
  ["tab", "local"],
] as const)(
  "#7267: a lock clears the %s picture on a %s Mac before the pending handoff answers",
  async (place, mode) => {
    const gate = Promise.withResolvers<boolean>();
    const v = await viewing(place, target({ mode }), gate.promise);
    await v.asks[0]!.answer({});
    await v.open();
    await v.asks.at(-1)!.answer({});
    await v.passes(180);
    await v.press("Take control");
    await v.asks.at(-1)!.answer({ status: "locked" });
    expect(v.pictures()).toBe(0);
    gate.resolve(true);
    await v.passes(1);
    expect(v.pictures()).toBe(0);
    expect(macViewer.now().view?.frameId).toBeUndefined();
  },
);

it("#7267: a late task update cannot keep another run’s full frame or keyboard in the chat", async () => {
  const v = await controlling("chat");
  await v.passes(180);
  await v.asks.at(-1)!.answer({ turnId: "turn-2", control: true, frameId: "other" });
  expect(v.pictures()).toBe(0);
  expect(v.dialog.open).toBe(true);
  expect(v.sent.at(-1)).toMatchObject({ type: "controlMac", take: false });
});

it("#7267: a chat alone stops asking an older engine after its first unverified picture", async () => {
  const v = await viewing("chat");
  await v.asks[0]!.answer({}, true);
  await v.passes(10_000);
  expect(macViewer.now().view).toBeNull();
  expect(v.asks).toHaveLength(1);
});

it("#7267: the independent tab can still watch and take control on an older engine", async () => {
  const v = await viewing();
  await v.asks[0]!.answer({}, true);
  await v.open();
  await v.asks.at(-1)!.answer({}, true);
  expect(v.pictures()).toBeGreaterThan(0);
  await v.press("Take control");
  expect(v.sent.find((c) => c.type === "controlMac")).toMatchObject({ take: true });
});

it("#7267: a stalled read cannot leave the last picture on screen or bring it back late", async () => {
  const v = await viewing("chat");
  await v.asks[0]!.answer({});
  await v.passes(900);
  const late = v.asks.at(-1)!;
  expect(macViewer.now().view?.status).toBe("frame");
  await v.passes(STANDS_MS);
  expect(macViewer.now().view?.status).not.toBe("frame");
  await late.answer({});
  expect(macViewer.now().view?.status).not.toBe("frame");
});

it("#7267: a view opened from the Computer tab goes on watching after Stop, as before", async () => {
  const v = await controlling("tab");
  await v.asks.at(-1)!.answer({ control: false, working: false });
  await v.passes(180);
  await v.asks.at(-1)!.answer({ working: false });
  expect(v.pictures()).toBeGreaterThan(0);
});
