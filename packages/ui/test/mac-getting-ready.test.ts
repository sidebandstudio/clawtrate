// What a bot's request to use this Mac shows once the person allows it, while the engine checks the
// app on the Mac. The transcript is the engine client's fold of an engine request and what became
// of it; the conversation draws it as it would on the desktop. Every name and text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionStatus,
  type HostInfo,
  type Task,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Node = { type: string; props: Record<string, unknown> };
type Instance = Node & {
  parent: Instance | null;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(element: Node): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/reading-line.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  scrollToMessage: () => {},
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));
const element = () => ({
  style: {},
  dataset: {},
  setAttribute() {},
  removeAttribute() {},
  append() {},
  appendChild() {},
  removeChild() {},
  remove() {},
  addEventListener() {},
  removeEventListener() {},
});
vi.stubGlobal("window", {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  setTimeout,
  clearTimeout,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
const page = {
  documentElement: element(),
  body: element(),
  head: element(),
  activeElement: null as unknown,
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};
vi.stubGlobal("document", page);
const { BridgeProvider } = await import("../src/bridge.tsx");
const { Conversation } = await import("../src/Conversation.tsx");
const { cardDomId } = await import("../src/cards/placement.ts");
const { focusPending } = await import("../src/cards/TranscriptCards.tsx");

const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const otto = { id: "otto", name: "Otto", role: "", status: "working" } as unknown as Bot;
const task = {
  key: "t-otto",
  id: "t-otto",
  botId: "otto",
  title: "Notes",
  kind: "direct",
  status: "waiting",
} as unknown as Task;

const READY = "Getting this Mac ready…";
const request = { turnId: "a", requestId: "computer-1" };
const action = {
  kind: "access",
  computer: "consent",
  installClawtrate: true,
  macAccess: "checking",
};

/** Where the request and its turn stand, after the person's answer. */
type After =
  | "asked"
  | "checking"
  | "granted"
  | "closed"
  | "stopping"
  | "stopped"
  | "finished"
  | "failed"
  | "restarted"
  | "not loaded";

/** Otto's request on a Mac that isn't ready, as an engine asks it. */
const waits = (macBlocked: string) => ({
  prompt: "This Mac isn't ready.",
  action: { kind: "access", macBlocked },
  options: [
    { id: "check_again", label: "Check again" },
    { id: "decline", label: "Not now" },
  ],
});

/** Otto's turn asking to use this Mac, and what the engine recorded after. */
function transcript(
  after: After,
  reinstall = false,
  waiting?: ReturnType<typeof waits>,
  macLevel?: "view",
) {
  const event = (sequence: number, kind: string, payload: Record<string, unknown>) => ({
    taskId: task.key,
    sequence,
    occurredAt: 1000 + sequence,
    kind,
    payload,
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    task,
    sequence: 0,
    messages: [],
    turns: [],
    requests: [],
    items: [],
    earlier: false,
  } as never);
  const asked = {
    ...action,
    ...(reinstall && { reinstallFor: "Otto" }),
    ...(macLevel && { macLevel }),
  };
  const events = [
    event(1, "message.sent", {
      messageId: "m",
      role: "person",
      text: "Write a note in TextEdit",
      ordinal: 1,
      startsTurn: "a",
    }),
    event(2, "turn.began", { turnId: "a", subscriptionId: "codex" }),
    event(3, "request.changed", {
      ...request,
      kind: "approval",
      prompt: "Otto wants to use this Mac",
      action: asked,
      options: reinstall
        ? [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Stop" },
          ]
        : [
            { id: "allow_once", label: "Allow for this task" },
            { id: "always_allow", label: "Always allow" },
          ],
      ...waiting,
      status: "open",
    }),
  ];
  if (after !== "asked")
    events.push(event(4, "request.answered", { ...request, answer: { optionId: "allow_once" } }));
  if (after === "granted")
    events.push(
      event(5, "request.changed", {
        ...request,
        status: "answered",
        action: { ...asked, macAccess: "granted" },
      }),
    );
  if (after === "closed") events.push(event(5, "request.closed", request));
  if (after === "stopping" || after === "stopped")
    events.push(event(5, "turn.stopping", { turnId: "a" }));
  if (after === "stopped") events.push(event(6, "turn.ended", { turnId: "a", status: "stopped" }));
  if (after === "finished" || after === "failed")
    events.push(event(5, "turn.ended", { turnId: "a", status: after }));
  if (after === "restarted")
    events.push(
      event(5, "turn.ended", {
        turnId: "a",
        status: "stopped",
        failureKind: "engine-restarted",
      }),
    );
  const record = applyEvents(empty, events as never);
  return transcriptOf(
    task.key,
    after === "not loaded" ? { ...record, turns: [] } : record,
    1000 + events.length,
  );
}

let state: ClawtrateState;
const sent: unknown[] = [];
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: async () => {},
  invoke: async (command: unknown) => void sent.push(command),
} as unknown as ClawtrateBridge;

function view(
  after: After,
  {
    reinstall = false,
    status = "connected",
    paired = false,
    waiting,
    macLevel,
  }: {
    reinstall?: boolean;
    status?: ConnectionStatus;
    paired?: boolean;
    waiting?: ReturnType<typeof waits>;
    macLevel?: "view" | undefined;
  } = {},
) {
  const tr = transcript(after, reinstall, waiting, macLevel);
  state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status,
      engine: true,
      canWrite: true,
      canApprove: true,
      canAnswer: true,
      computer: paired ? "studio" : "this Mac",
      scopes: ["read", "manage", "operate", ...(paired ? [] : ["owner"])],
      ...(paired && waiting && { macComputer: true }),
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [task] },
    transcripts: { [task.key]: tr },
  } as ClawtrateState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Conversation, {
      task,
      bot: otto,
      taskCount: 1,
      discovery: state.discovery,
      transcript: tr,
      openError: null,
      panelOpen: false,
      onTogglePanel: () => {},
      onOpenPanel: () => {},
      onBack: () => {},
      onReload: () => {},
      strip: null,
      refreshNote: false,
      interactive: true,
      connection: state.connection,
      online: status === "connected",
      current: true,
      machine: "engine-a",
    }),
  });
}

/** A drawn line, as focusing it gives it to the page: the line it was, then the page's focus. */
type Focused = { element: Node; focus(): void };
const focusable = (node: Node): Focused | null =>
  node.type === "p" && node.props.className === "request-ended"
    ? {
        element: node,
        focus() {
          page.activeElement = this;
        },
      }
    : null;

let tree: Renderer | undefined;
const show = (element: unknown) =>
  act(() => {
    if (tree === undefined) tree = create(element, { createNodeMock: focusable });
    else tree.update(element);
  });
/** The words an element's children say. */
const words = (node: unknown): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join(" ")
      : words((node as { props?: { children?: unknown } } | null)?.props?.children ?? "");
/** The card's status lines, as drawn. */
const lines = () =>
  tree!.root.findAll(
    (node) => node.type === "p" && node.props.className === "request-ended",
  ) as Array<Instance & { _fiber: object & { alternate: object | null } }>;
/** The card's status lines, each by its words. */
const shown = () => lines().map((line) => words(line));
/**
 * Whether two drawings of a line are the one element, its words changed in place: React keeps an
 * element across commits as a fiber and its alternate, and gives one drawn again a new fiber.
 */
const same = (a: ReturnType<typeof lines>[number], b: ReturnType<typeof lines>[number]) =>
  a._fiber === b._fiber || a._fiber === b._fiber.alternate;
/** Every element on the page whose own words are `text`. */
const saying = (text: string) =>
  tree!.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      (node.props.children === text ||
        (Array.isArray(node.props.children) && node.props.children.includes(text))),
  );

afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  page.activeElement = null;
  sent.length = 0;
});

it.each([
  [true, "Otto wants to use studio"],
  [false, "Otto wants to use this Mac"],
])(
  "#4445: a screen reader hears the waiting request as its card says it (on another device: %s)",
  async (paired, title) => {
    await show(view("not loaded", { paired }));
    await show(view("asked", { paired }));
    const [status] = tree!.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === "announcer",
    );
    expect(words(status)).toBe(title);
    const [heading] = tree!.root.findAll((node) => node.type === "h2");
    expect(words(heading)).toBe(title);
  },
);

describe("a bot allowed to use this Mac, while the engine checks it", () => {
  for (const end of ["granted", "closed"] as const) {
    it(`#4292: the line says the Mac is getting ready from the answer until the engine ${end === "granted" ? "records the access" : "closes the card"}, as one status line said once`, async () => {
      await show(view("asked"));
      expect(shown()).toEqual([]);

      await show(view("checking"));
      expect(shown()).toEqual([READY]);
      const [line] = lines();
      expect(line!.props.role).toBe("status");
      expect(saying(READY)).toHaveLength(1);

      await show(view(end));
      expect(shown()).toEqual([
        end === "granted"
          ? "Otto was allowed in Clawtrate to use this Mac for this task."
          : "Otto's request to use this Mac is closed.",
      ]);
      // The same element changed its words: one live region, each line announced once.
      expect(same(lines()[0]!, line!)).toBe(true);
      expect(saying(READY)).toHaveLength(0);
    });
  }

  it("#4292: focus that was in the card goes to the getting-ready line and stays on it", async () => {
    await show(view("asked"));
    const [card] = tree!.root.findAll(
      (node) => node.type === "section" && node.props["data-testid"] === "approval-card",
    );
    const [allow] = card!.findAll(
      (node) => node.type === "button" && words(node) === "Allow for this task",
    );
    page.activeElement = allow;
    await act(() => (card!.props.onFocus as () => void)());
    await act(() => (allow!.props.onClick as () => void)());
    expect(sent).toMatchObject([
      { type: "resolveApproval", decision: "allow-once", installClawtrate: true },
    ]);

    await show(view("checking"));
    const focused = page.activeElement as Focused | null;
    expect(focused?.element.type).toBe("p");
    expect(words(focused?.element)).toBe(READY);
    const [line] = lines();

    // Nothing takes focus from it, and the element that holds it stays as its words change.
    await show(view("granted"));
    expect(page.activeElement).toBe(focused);
    expect(shown()).toEqual(["Otto was allowed in Clawtrate to use this Mac for this task."]);
    expect(same(lines()[0]!, line!)).toBe(true);
  });

  it("#4292: the getting-ready line never outlives the turn that asked, or the engine", async () => {
    for (const after of [
      "stopping",
      "stopped",
      "finished",
      "failed",
      "restarted",
      "not loaded",
    ] as const) {
      await show(view(after));
      expect(shown(), after).toEqual([]);
    }
    for (const status of ["reconnecting", "connecting"] as const) {
      await show(view("checking", { status }));
      expect(shown(), status).toEqual([]);
    }
    await show(view("checking"));
    expect(shown()).toEqual([READY]);
  });

  it("#4292: a card that installs Clawtrate again says the Mac is getting ready, then that it was installed", async () => {
    await show(view("checking", { reinstall: true }));
    expect(shown()).toEqual([READY]);
    const [line] = lines();
    await show(view("granted", { reinstall: true }));
    expect(shown()).toEqual([
      "Clawtrate was installed on this Mac again. Otto could already use it in every task.",
    ]);
    expect(same(lines()[0]!, line!)).toBe(true);
  });

  it.each([
    ["View and control", undefined, "Otto could already use it in every task."],
    ["View only", "view", "Otto could already see it in every task."],
  ] as const)(
    "#6487: on %s, the installed-again line says what the bot could do then, not that it still can",
    async (_, macLevel, could) => {
      await show(view("granted", { reinstall: true, macLevel }));
      expect(shown()).toEqual([`Clawtrate was installed on this Mac again. ${could}`]);
    },
  );
});

describe("a bot that waits for a Mac that isn't ready", () => {
  /** Whether a node is what one step of a selector names: a tag, classes, attributes, `:enabled`. */
  const is = (node: Instance, step: string) =>
    typeof node.type === "string" &&
    (step.match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]|:enabled/gu) ?? []).every((part) => {
      if (part === ":enabled") return node.props.disabled !== true;
      if (part.startsWith("."))
        return String(node.props.className ?? "")
          .split(" ")
          .includes(part.slice(1));
      const [, name, value] = /^\[([\w-]+)(?:="(.*)")?\]$/u.exec(part) ?? [];
      if (name === undefined) return node.type === part;
      return value === undefined ? name in node.props : String(node.props[name]) === value;
    });
  const matches = (node: Instance, selector: string): boolean =>
    selector.split(", ").some((each) => {
      const [step, over] = each.split(" > ").reverse();
      if (!is(node, step!)) return false;
      if (over === undefined) return true;
      // A direct child selector sees only DOM parents, not the components rendering them.
      let parent = node.parent;
      while (parent && typeof parent.type !== "string") parent = parent.parent;
      return parent !== null && is(parent, over);
    });
  /** Goes to the waiting request, as Review and ⌘J do, and says which control has the keyboard. */
  const review = () => {
    const [card] = tree!.root.findAll(
      (node) => node.type === "section" && node.props["data-testid"] === "approval-card",
    );
    const id = cardDomId({ kind: "approval", id: "a:computer-1" });
    expect(card!.props.id).toBe(id);
    const onPage = (node: Instance): object => ({
      matches: (selector: string) => matches(node, selector),
      querySelector: (selector: string) => {
        const [first] = node.findAll((each) => each !== node && matches(each, selector));
        return first ? onPage(first) : null;
      },
      focus: () => void (page.activeElement = node),
    });
    const found = vi
      .spyOn(page, "getElementById")
      .mockImplementation(((of: string) => (of === id ? onPage(card!) : null)) as () => null);
    focusPending({ kind: "approval", id: "a:computer-1" });
    found.mockRestore();
    const focused = page.activeElement as Instance;
    return focused.props["aria-label"] ?? words(focused);
  };
  const lineOf = () =>
    words(tree!.root.findAll(({ props }) => String(props.className).includes("mac-away"))[0]);
  const about = () => words(tree!.root.findAll(({ props }) => props.role === "note")[0]);

  it.each([
    ["this Mac", false],
    ["another device", true],
  ])("#6631: Review and ⌘J reach Check again on %s, and press nothing", async (_, paired) => {
    await show(view("asked", { paired, waiting: waits("copies") }));
    expect(review()).toBe("Check again");
    expect(sent).toEqual([]);
  });

  it("#6631: a lost connection on the Mac itself says what is shown is the last found, and coming back checks nothing", async () => {
    const waiting = waits("locked");
    await show(view("asked", { waiting }));
    expect(lineOf()).toBe("Unlock it, then check again.");
    for (const status of ["reconnecting", "error", "disconnected"] as const) {
      await show(view("asked", { waiting, status }));
      expect(lineOf(), status).toBe(
        "Clawtrate isn't connected, so this shows the last it found on this Mac.",
      );
      const [check] = tree!.root.findAll(
        (node) => node.type === "button" && words(node) === "Check again",
      );
      expect(check!.props.disabled).toBe(true);
    }
    await show(view("asked", { waiting }));
    expect(lineOf()).toBe("Unlock it, then check again.");
    expect(sent).toEqual([]);
  });

  it.each(["locked", "copies"])(
    "#6631: on a Mac found %s the card says a check allows nothing, and that Otto asks separately if it still has to",
    async (block) => {
      await show(view("asked", { waiting: waits(block) }));
      expect(about()).toContain("Check again only looks at this Mac and allows nothing.");
      expect(about()).toContain("If Otto still needs your OK, it asks separately.");
    },
  );
});
