// Opening the task a draft links and coming Back continues where the person was typing, and Send
// pressed with the keyboard gives it back to the message box (#6488). Through the real window, with
// a stand-in for each message box that takes what is typed only while it has the keyboard. The same
// in a browser is in visual/thread-links.visual.spec.ts.
import {
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { draftScopeOf } from "../src/legacy-drafts.ts";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, storage, type Renderer } from "./rail-harness.ts";

let tree: Renderer & { unstable_flushSync(work: () => void): void };
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
  flushSync: (work: () => void) => tree.unstable_flushSync(work),
}));
setUpRailWorld();

/** What the page has of an element here. */
class Part extends EventTarget {
  parentElement = null;
  firstElementChild = null;
  lastElementChild = null;
  isConnected = true;
  contains(_: unknown): boolean {
    return false;
  }
  closest(_: string): unknown {
    return null;
  }
  querySelector(_: string): unknown {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  getClientRects() {
    return [{}];
  }
  checkVisibility() {
    return true;
  }
  getBoundingClientRect() {
    return { top: 0, bottom: 400, height: 400, width: 600 };
  }
  focus() {
    Object.assign(document, { activeElement: this });
  }
}
/** A message box: its words, and the selection in them. */
class Box extends Part {
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection = "none";
  value: string;
  constructor(value: string) {
    super();
    this.value = value;
  }
  setSelectionRange(start: number, end: number, direction = "none") {
    this.selectionStart = Math.min(start, this.value.length);
    this.selectionEnd = Math.min(end, this.value.length);
    this.selectionDirection = direction;
  }
}
/** The chat's place in the window: the box drawn there now, and what in it has the keyboard. */
let box: Box | null = null;
/** The chat's words, at their end. */
const inChat = Object.assign(new Part(), { scrollHeight: 400, scrollTop: 0, clientHeight: 400 });
const conversation = Object.assign(new Part(), {
  contains: (each: unknown) => each === box || each === inChat,
});
const main = Object.assign(new Part(), {
  querySelector: (selector: string) =>
    ({ ".composer-input": box, ".conversation": conversation, ".transcript": inChat })[selector] ??
    null,
});
const keys = new Set<(event: object) => void>();
let dialog: Part | null = null;

beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, {
    createElement: element,
    querySelectorAll: () => [],
    querySelector: (selector: string) => (selector === '[aria-modal="true"]' ? dialog : null),
  });
  Object.assign(globalThis.window, {
    dispatchEvent: () => true,
    addEventListener: (type: string, listener: (event: object) => void) =>
      type === "keydown" && keys.add(listener),
    removeEventListener: (_: string, listener: (event: object) => void) => keys.delete(listener),
  });
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("HTMLElement", Part);
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("HTMLTextAreaElement", Box);
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      read: (entries: { contentRect: { width: number } }[]) => void;
      constructor(read: (entries: { contentRect: { width: number } }[]) => void) {
        this.read = read;
      }
      observe(node: unknown) {
        if (node === main) this.read([{ contentRect: main.getBoundingClientRect() }]);
      }
      disconnect() {}
    },
  );
});
beforeEach(() => {
  dialog = null;
  Object.assign(document, { activeElement: null });
});

const WORDS = "Save Saturday for dinner.";
const task = (key: string, title: string) => ({
  ...{ key, botId: "otto", sessionId: key, title, preview: null, updatedAt: 1 },
  ...{ status: "idle", unread: false, isMain: false },
});

let engines = 0;
afterEach(async () => {
  await act(() => tree.unmount());
  storage.clear();
  keys.clear();
});

/** The window on Otto's task "Plan", its draft `WORDS` linking the task "Menu". */
async function plan(panel?: Part) {
  const on = { gatewayId: `caret-${++engines}`, target: 1, connectedAt: 9 };
  const ready = (key: string) => ({
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: key, status: "ready" },
    ...{ items: [], error: null, hasMore: false, live: null, loadedAt: 100 },
  });
  const state = {
    ...initialState,
    connection: {
      ...{ ...initialState.connection, ...on, status: "connected", serverVersion: "1.5.0" },
      ...{ gatewayUrl: "ws://engine.example/ws", canOperate: true, canAnswer: true },
      ...{ engine: true, computer: "this Mac" },
    },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: on, botsRead: on },
    bots: [
      {
        ...{ id: "otto", name: "Otto", emoji: null, avatarUrl: null, theme: null, model: null },
        ...{ isDefault: false, createdAt: 5 },
      },
    ],
    tasksByBot: { otto: [task("plan", "Plan"), task("menu", "Menu")] },
    transcripts: { plan: ready("plan"), menu: ready("menu") },
  } as unknown as ClawtrateState;
  const scope = draftScopeOf(state.connection);
  const home = (key: string) => `${scope}|${key}`;
  writeDraft(home("plan"), WORDS);
  writeDraft(home("menu"), "Bring tea.");
  storage.set(`clawtrate.draft-tasks.${home("plan")}`, JSON.stringify(["menu"]));
  const sent: string[] = [];
  const invoke = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listArchived") return { tasks: [], more: false };
    if (command.type === "readComposerMenu") return [];
    if (command.type === "linkTasks")
      return command.keys.map((key) => ({ link: { gateway: on.gatewayId, key }, title: "Menu" }));
    if (command.type === "sendMessage") {
      sent.push(command.text);
      return { messageId: "m1" };
    }
    return new Promise(() => {});
  };
  const bridge = {
    ...{ send: async () => {}, invoke, getState: () => state, subscribe: () => () => {} },
    info: { kind: "desktop", readOnly: false },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Shell, {
          ...{ state, info: { readOnly: false }, theme: "dark", bubbles: "on" },
          ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
        } as never),
      }),
      {
        createNodeMock: ({ props }: { props: Record<string, unknown> }) => {
          if (props.className === "main-pane") return main;
          if (props["data-testid"] === "work-panel") return panel ?? null;
          // What the way back from a look is drawn over.
          if (props.className === "transcript-wrap") return new Part();
          if (props["data-testid"] !== "composer-input") return null;
          return (box = new Box(props.value as string));
        },
      },
    ) as typeof tree;
  });
  const field = () => tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
  const button = (label: string) =>
    tree.root.findAll(
      ({ type, props }) =>
        type === "button" && (props["aria-label"] === label || props.title === label),
    )[0]!;
  /** The row of "Plan" in the sidebar. */
  const row = async () => {
    const [plan] = tree.root.findAll(
      ({ type, props }) =>
        type === "button" && props["data-testid"] === "task" && props["aria-label"] === "Plan",
    );
    await act(async () => (plan!.props.onClick as (event: object) => void)({ detail: 1 }));
  };
  await row();
  expect(box!.value).toBe(WORDS);
  return {
    sent,
    row,
    draft: (key: string) => readDraft(home(key)),
    write: (key: string, words: string, secret = false) => writeDraft(home(key), words, secret),
    /** A press of the keyboard on `label`, which has it until its control goes. */
    async press(label: string, from?: Part, detail = 0) {
      const pressed = button(label);
      expect(pressed, label).toBeDefined();
      Object.assign(document, { activeElement: from ?? pressed });
      const click = pressed.props.onClick as (event: object) => void;
      await act(async () => click({ currentTarget: pressed, detail }));
      if (document.activeElement === (pressed as unknown))
        Object.assign(document, { activeElement: document.body });
    },
    async back() {
      const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
      const step = mac ? { key: "[", metaKey: true } : { key: "ArrowLeft", altKey: true };
      const event = { ...step, preventDefault: () => {}, target: null };
      await act(async () => [...keys].forEach((listener) => listener(event)));
    },
    /** Words typed where the keyboard is: nowhere, unless that is the message box. */
    async type(words: string) {
      if (document.activeElement !== (box as unknown)) return;
      // Drawn with other words since, a box has the caret at their end.
      const drawn = field().props.value as string;
      if (box!.value !== drawn) {
        box!.value = drawn;
        box!.setSelectionRange(drawn.length, drawn.length);
      }
      const { value, selectionStart, selectionEnd } = box!;
      box!.value = value.slice(0, selectionStart) + words + value.slice(selectionEnd);
      box!.setSelectionRange(selectionStart + words.length, selectionStart + words.length);
      const change = field().props.onChange as (event: object) => void;
      await act(async () => change({ target: box, nativeEvent: { inputType: "insertText" } }));
    },
  };
}

it("#7183: Tab reaches the folder filter both ways when no file matches in the drawer", async () => {
  const stop = (tag: string) =>
    Object.assign(new Part(), { tag, tabIndex: 0, matches: () => false });
  const first = stop("button");
  const refresh = stop("button");
  const filter = stop("input");
  const controls = [first, refresh, filter];
  const panel = Object.assign(new Part(), {
    contains: (node: unknown) => controls.some((each) => each === node),
    querySelectorAll: (selector: string) =>
      controls.filter((each) => selector.split(/,\s*/).includes(each.tag)),
  });
  await plan(panel);
  const press = async (key: string, shiftKey = false) => {
    const preventDefault = vi.fn();
    const event = { key, shiftKey, metaKey: key !== "Tab", preventDefault, target: null };
    await act(async () => [...keys].forEach((listener) => listener(event)));
    return preventDefault;
  };
  await press("\\");
  expect(tree.root.findAllByProps({ "data-testid": "work-panel" })[0]?.props.role).toBe("dialog");
  refresh.focus();
  // Between the controls, native Tab moves the keyboard. Only the ends wrap.
  expect(await press("Tab")).not.toHaveBeenCalled();
  filter.focus();
  expect(await press("Tab", true)).not.toHaveBeenCalled();
  await press("Tab");
  expect(document.activeElement).toBe(first);
  await press("Tab", true);
  expect(document.activeElement).toBe(filter);
});

it.each([
  ["caret", 18, "none", "an early "],
  ["selection", 14, "backward", "for an early "],
])(
  "#6488: Back from the task a draft links goes on typing at the %s",
  async (_, start, direction, words) => {
    const at = await plan();
    box!.setSelectionRange(start, 18, direction);
    await at.press("Open Menu");
    expect(box!.value).toBe("Bring tea.");
    await at.back();
    await at.type(words);
    expect(at.draft("plan")).toBe("Save Saturday for an early dinner.");
    expect(at.draft("menu")).toBe("Bring tea.");
    expect(at.sent).toEqual([]);
  },
);

it("#6488: of a secret answer in the box nothing is kept for the way back, so its caret is at the end", async () => {
  const at = await plan();
  const kept = vi.spyOn(Map.prototype, "set");
  at.write("plan", WORDS, true);
  box!.setSelectionRange(4, 4);
  kept.mockClear();
  await at.press("Open Menu");
  const holding = kept.mock.calls.filter(([, value]) => value?.value === WORDS);
  kept.mockRestore();
  expect(holding).toEqual([]);
  await at.back();
  expect([box!.value, box!.selectionStart]).toEqual([WORDS, WORDS.length]);
  expect(document.activeElement).not.toBe(box);
});

it.each([
  ["unchanged", WORDS, "Save Saturday for an early dinner."],
  ["changed meanwhile", "Save Sunday for ", "Save Sunday for an early "],
])(
  "#6479 #6488: Back to the draft, pressed over the task it links, goes on typing in a draft %s",
  async (_, words, typed) => {
    const at = await plan();
    box!.setSelectionRange(18, 18);
    await at.press("Open Menu");
    // The task opened has the keyboard, to be read.
    expect(document.activeElement).toBe(inChat);
    at.write("plan", words);
    // The button is over the chat's words.
    await at.press("Back to Plan", inChat);
    expect(document.activeElement).toBe(box);
    await at.type("an early ");
    expect(at.draft("plan")).toBe(typed);
    expect(at.sent).toEqual([]);
  },
);

it("#6488: words changed meanwhile keep the end of the draft, where it opens", async () => {
  const at = await plan();
  box!.setSelectionRange(4, 4);
  await at.press("Open Menu");
  at.write("plan", "Save Saturday for lunch.");
  await at.back();
  await at.type(" Bring tea.");
  expect(at.draft("plan")).toBe("Save Saturday for lunch. Bring tea.");
});

it("#6488: Back leaves the keyboard on another control or in a dialog, and the place in the draft", async () => {
  for (const what of ["control", "dialog"]) {
    const at = await plan();
    box!.setSelectionRange(14, 18, "backward");
    await at.press("Open Menu");
    const next = new Part();
    if (what === "dialog") dialog = next;
    next.focus();
    await at.back();
    expect(document.activeElement).toBe(next);
    expect([box!.value, box!.selectionStart, box!.selectionEnd]).toEqual([WORDS, 14, 18]);
    dialog = null;
    if (what === "control") await act(() => tree.unmount());
  }
});

it("#6488: opened from its row a chat starts at the end of its draft, and so does a later Back", async () => {
  const at = await plan();
  box!.setSelectionRange(4, 4);
  await at.press("Open Menu");
  await at.row();
  expect([box!.value, box!.selectionStart]).toEqual([WORDS, WORDS.length]);
  expect(document.activeElement).not.toBe(box);
  // Two steps back: Menu, then the same chat again.
  await at.back();
  await at.back();
  expect([box!.value, box!.selectionStart]).toEqual([WORDS, WORDS.length]);
});

it("#6488: Send pressed with the keyboard gives it to the message box, and sends once", async () => {
  const at = await plan();
  await at.press("Send");
  await at.type("Next");
  expect(at.sent).toHaveLength(1);
  expect(at.sent[0]).toContain(WORDS);
  expect(at.draft("plan")).toBe("Next");
});

it("#6488: Send takes the keyboard from no other control, nor when the pointer pressed it", async () => {
  for (const detail of [0, 1]) {
    const at = await plan();
    const next = new Part();
    await at.press("Send", next, detail);
    expect(document.activeElement).toBe(next);
    expect(at.sent).toHaveLength(1);
    if (detail === 0) await act(() => tree.unmount());
  }
});
