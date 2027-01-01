// A chat link that launched the app, taken by the real Rail through the real held link, while
// another computer's engine is still connecting. The window's states are made up and stepped by
// hand: the host lists a computer whose engine hasn't said its id yet with none, as on a cold launch.
import {
  deliverChatLink,
  initialState,
  OPEN_LINK,
  type Bot,
  type BotHome,
  type BridgeCommand,
  type ChatLinkDelivery,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineUpdateState,
  type Task,
} from "@clawtrate/core";
import { createElement, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ChatOrigin, useChatOrigin } from "../src/chat-origin.ts";
import { LINK_WORDS } from "../src/chat-links.ts";
import { onLinkWords, takeLinkWords } from "../src/link-words.ts";
import { OtherComputerSheetProvider } from "../src/OtherComputer.tsx";
import { Rail, type FoundAway } from "../src/Rail.tsx";
import * as rowDrag from "../src/row-drag.ts";
import { OpenUnfinished, type OpenCopy } from "../src/settings-close.ts";
import { MoveSheet } from "../src/setup/MoveBots.tsx";
import { writePreference } from "../src/preferences.ts";
import { listKey, useSelection } from "../src/selection.ts";
import { IDENTITY_WAIT_MS } from "../src/stamp.ts";
import { act, create, setUpRailWorld, storage, textOf, type Renderer } from "./rail-harness.ts";

// No page here: what goes over the window is drawn in place, in a "portal" of its own.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: ReactNode) => createElement("portal", null, children),
}));

setUpRailWorld();

const HERE = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const LAB = "55555555-5555-4555-8555-555555555555";
const STUDIO_TASK = "33333333-3333-4333-8333-333333333333";

const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const task = (key: string, botId: string, title: string, isMain = false): Task => ({
  key,
  botId,
  sessionId: null,
  title,
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
  isMain,
});
// The same bot id on both machines: a link for one never opens the other's.
const hereTasks = { otto: [task("agent:otto:main", "otto", "Main", true)] };
const studioTasks = {
  otto: [
    task("agent:otto:main", "otto", "Main", true),
    task(STUDIO_TASK, "otto", "Studio storage"),
  ],
};
const ottoHere = bot("otto", "Otto");
const ottoStudio = bot("otto", "Otto");

type Machine = "connecting" | "connected" | "ended" | "removed";

/** The window on `on`, with Studio (and Lab, when listed) as the host lists them. */
function windowOn(
  on: "here" | "studio",
  studio: Machine,
  lab: Machine | null = null,
  connectedAt = 1,
): ClawtrateState {
  const gatewayId = on === "here" ? HERE : STUDIO;
  const target = on === "here" ? 1 : 2;
  const read = { gatewayId, target, connectedAt };
  const other = (id: string, name: string, engine: string, machine: Machine): BotHome[] =>
    machine === "removed"
      ? []
      : [
          {
            id,
            name,
            kind: "code",
            current: on === id,
            connected: machine === "connected",
            ...(machine === "connected" && { tasksRead: true as const }),
            gatewayId: machine === "connected" ? engine : null,
            ...(machine === "ended" && { ended: true as const }),
            bots: machine === "connected" ? [ottoStudio] : [],
            tasksByBot: machine === "connected" ? studioTasks : {},
          },
        ];
  return {
    ...initialState,
    botHomeId: on,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId,
      target,
      connectedAt,
      canOperate: true,
      canAnswer: true,
      canApprove: true,
      canManage: true,
    },
    discovery: {
      ...initialState.discovery,
      status: "ready",
      botsRead: read,
      tasksRead: read,
    },
    bots: [on === "here" ? ottoHere : ottoStudio],
    tasksByBot: on === "here" ? hereTasks : studioTasks,
    botHomes: [
      {
        id: "here",
        name: "This PC",
        kind: "here",
        current: on === "here",
        connected: true,
        gatewayId: HERE,
        tasksRead: true,
        bots: [ottoHere],
        tasksByBot: hereTasks,
      },
      ...other("studio", "Studio", STUDIO, studio),
      ...(lab ? other("lab", "Lab", LAB, lab) : []),
    ],
  };
}

/** What a test makes of each state the host moves the window to. */
let moved = (state: ClawtrateState) => state;

/** A host whose state the test steps, which moves the window to a machine when asked. */
function scriptedHost(first: ClawtrateState) {
  let state = first;
  const listeners = new Set<(state: ClawtrateState) => void>();
  let giveLink: ((delivery: ChatLinkDelivery) => void) | null = null;
  let unreached: ((homeId: string) => void) | null = null;
  const commands: BridgeCommand[] = [];
  const set = (next: ClawtrateState) => {
    state = next;
    for (const listener of listeners) listener(state);
  };
  let reply: Promise<unknown> | undefined;
  const run = async (command: BridgeCommand) => {
    commands.push(command);
    if (command.type === "newTask") return reply ?? { key: "new-chat" };
    if (command.type === "restoreTask") return reply;
    if (command.type === "archiveTask") {
      const remaining = state.tasksByBot.otto!.filter((each) => each.key !== command.key);
      set({ ...state, tasksByBot: { otto: remaining } });
      return { stoppedRun: false };
    }
    if (command.type === "useBotHome" && command.homeId === "studio") {
      const studio = state.botHomes?.find((home) => home.id === "studio");
      if (!studio?.connected) return false;
      const lab = state.botHomes?.find((home) => home.id === "lab");
      const labIs = lab ? (lab.connected ? "connected" : "connecting") : null;
      set(moved(windowOn("studio", "connected", labIs)));
      return true;
    }
    return undefined;
  };
  const bridge = {
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (command: BridgeCommand) => {
      await run(command);
    },
    invoke: run,
    onChatLink: (listener: (delivery: ChatLinkDelivery) => void) => {
      giveLink = listener;
      return () => (giveLink = null);
    },
    notifications: {
      get: () => new Promise(() => {}),
      subscribe: () => () => {},
      onUnreached: (listener: (homeId: string) => void) => {
        unreached = listener;
        return () => (unreached = null);
      },
    },
    info: { kind: "desktop", version: "0.0.0-test" },
  } as unknown as ClawtrateBridge;
  return {
    bridge,
    commands,
    holdReply: (answer: Promise<unknown>) => {
      reply = answer;
    },
    state: () => state,
    step: (next: ClawtrateState) => act(async () => set(next)),
    link: (id: number, raw: string) =>
      act(async () => {
        giveLink!(deliverChatLink(id, raw));
      }),
    /** A notification the person chose waited for that computer in vain. */
    unreached: (homeId: string) => act(async () => unreached!(homeId)),
    /** Another computer's setup link, as the host hands it on. */
    pair: (id: number) =>
      act(async () => {
        giveLink!({ id, status: "pair", link: PAIR_LINK });
      }),
  };
}

const waitingShown = vi.fn(() => true);
const openedChat = vi.fn();
/** The request the chat about to open is told to go to. */
const cardShown = vi.fn();
/** The sidebar is inert, as under the Work drawer or a whole-window file. Read as Rail draws. */
let railInert = false;
/** The window shows one pane at a time, as on a phone. */
let railOnePane = false;
/** Bots can be worked with from the sidebar. */
let railInteractive = true;

/** Presses a result of Search on another computer. */
let find: (at: FoundAway) => void = () => {};

function RailOnState() {
  const [foundAway, setFoundAway] = useState<FoundAway | null>(null);
  find = setFoundAway;
  const state = useClawtrateState();
  const selection = useSelection(state, true);
  const capture = useChatOrigin(selection.bot?.id, selection.task?.key, "chat");
  const openCopy = useRef<OpenCopy | null>(null);
  const rail = createElement(Rail, {
    openCopy,
    botHomes: state.botHomes,
    botHomeId: state.botHomeId,
    foundAway,
    bots: selection.listed,
    knownBotIds: state.bots.map((each) => each.id),
    tasksByBot: state.tasksByBot,
    discovery: state.discovery,
    connection: state.connection,
    catchingUp: false,
    selection,
    onePane: railOnePane,
    onOpen: openedChat,
    onShowList: () => {},
    onShowWaiting: waitingShown,
    onShowCard: cardShown,
    onOpenSettings: () => {},
    onNewBot: () => {},
    inert: railInert,
    interactive: railInteractive,
    sidebar: state.sidebar,
  });
  return createElement(
    ChatOrigin.Provider,
    { value: capture },
    createElement(
      OpenUnfinished.Provider,
      { value: openCopy },
      rail,
      state.engineWork?.move && createElement(MoveSheet, { here: "This PC", onClose() {} }),
    ),
  );
}

/** What the person does in the window reaches these listeners, as it does the page's. */
const page = new Map<string, Set<EventListener>>();
const listenersOn = () => ACTS.reduce((sum, type) => sum + (page.get(type)?.size ?? 0), 0);
const ACTS = ["pointerdown", "click", "input", "drop", "blur"];
const touch = (type = "pointerdown", key?: string) =>
  act(async () => {
    const event = Object.assign(new Event(type), key === undefined ? {} : { key });
    for (const listener of page.get(type) ?? []) listener(event);
  });

/** The words the window hands out, listened to only for the app launched last. */
let stopListening = () => {};

async function launch(first: ClawtrateState, options?: unknown, info?: ClawtrateBridge["info"]) {
  const host = scriptedHost(first);
  if (info) host.bridge.info = info;
  const handed: { gatewayId: string; taskKey: string; text: string }[] = [];
  stopListening();
  stopListening = onLinkWords(() => {
    for (const [gatewayId, taskKey] of [
      [STUDIO, STUDIO_TASK],
      [STUDIO, "agent:otto:main"],
      [HERE, "agent:otto:main"],
    ] as const) {
      const words = takeLinkWords(gatewayId, taskKey);
      if (words) handed.push({ gatewayId, taskKey, text: words.text });
    }
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: host.bridge,
        children: createElement(OtherComputerSheetProvider, {
          here: "this PC",
          children: createElement(RailOnState),
        }),
      }),
      options,
    );
  });
  const notices = () =>
    tree.root.findAllByProps({ "data-testid": "rail-notice" }).map((node) => textOf(node));
  /** What the sidebar's announcer says now. */
  const said = () =>
    tree.root
      .findAllByProps({ className: "visually-hidden", role: "status" })
      .map((node) => textOf(node))
      .join("");
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  /** Presses a button of the link's notice. */
  const press = (name: string) =>
    act(async () => {
      const button = tree.root
        .findAllByProps({ "data-testid": "rail-notice" })
        .flatMap((notice) => notice.findAll((node) => node.type === "button"))
        .find((node) => textOf(node) === name || node.props["aria-label"] === name);
      (button!.props.onClick as () => void)();
    });
  return { ...host, tree, handed, notices, said, settle, wait, press };
}

const link = (gateway: string, rest: string) =>
  `clawtrate://chat?bot=otto&gateway=${gateway}&${rest}`;
/** Nothing but the window's move to Studio went: no message, no draft written. */
const onlyMoves = (commands: BridgeCommand[]) =>
  commands.filter((command) => command.type !== "useBotHome" || command.homeId !== "studio");

const PAIR_LINK = "clawtrate://pair?host=studio.example.net&code=ABCDEFGHIJKLMNOPQRST";
/** A bot's page, in its own frame, as the element that has the window's keyboard. */
const FRAME = { tagName: "IFRAME", matches: () => false };
const keyboardIn = (element: object | null) =>
  void ((document as unknown as { activeElement: object | null }).activeElement = element);
const WAITING = LINK_WORDS.waiting(null);
const READY = LINK_WORDS.ready("Studio") + LINK_WORDS.open;
const TASK_LINK = link(STUDIO, `task=${STUDIO_TASK}&text=Check%20the%20backups`);
const moves = (commands: BridgeCommand[]) =>
  commands.filter((command) => command.type === "useBotHome").length;
/** This PC, on screen, dropped: its id and its bots are the ones it had. */
const hereOffline = (studio: Machine): ClawtrateState => {
  const state = windowOn("here", studio);
  return {
    ...state,
    connection: { ...state.connection, status: "reconnecting" },
    discovery: { ...state.discovery, botsRead: null, tasksRead: null },
    botHomes: state.botHomes!.map((home) => (home.current ? { ...home, connected: false } : home)),
  };
};

/** Otto's main task asks the person something: the one thing that waits. */
const asking = (state: ClawtrateState): ClawtrateState => ({
  ...state,
  tasksByBot: {
    otto: state.tasksByBot.otto!.map((each) =>
      each.isMain
        ? {
            ...each,
            status: "waiting" as const,
            asking: { requestId: "q-1", kind: "question" as const, prompt: "Done?", createdAt: 1 },
          }
        : each,
    ),
  },
});

describe("A result of Search on another computer", () => {
  /** Whether the row of that chat is the one open. */
  const isOpen = (tree: Renderer, key: string) =>
    tree.root
      .findAllByProps({ "data-testid": "task", "data-key": key })
      .some(({ props }) => props["aria-current"] !== undefined);
  afterEach(() => stopListening());

  it("#7325: opens the chat on its own computer, once, as a press on its row does", async () => {
    const app = await launch(windowOn("here", "connected"));
    await act(async () => find({ homeId: "studio", botId: "otto", key: STUDIO_TASK }));
    await act(async () => {});
    expect(app.state().botHomeId).toBe("studio");
    expect([moves(app.commands), onlyMoves(app.commands)]).toEqual([1, []]);
    expect(isOpen(app.tree, STUDIO_TASK)).toBe(true);
    // The window drawn again opens nothing more.
    await app.step(windowOn("studio", "connected", null, 2));
    expect(moves(app.commands)).toBe(1);
  });

  it("#7325: a bot found there opens there too, though this computer has one of the same id", async () => {
    const app = await launch(windowOn("here", "connected"));
    await act(async () => find({ homeId: "studio", botId: "otto" }));
    await act(async () => {});
    expect([app.state().botHomeId, moves(app.commands)]).toEqual(["studio", 1]);
  });

  it("#7325: a chat that is gone by then, or a computer that dropped, says so and moves nothing", async () => {
    const app = await launch(windowOn("here", "connected"));
    await act(async () => find({ homeId: "studio", botId: "otto", key: "gone" }));
    expect(app.notices().join(" ")).toContain("Couldn't open Studio.");
    await app.step(windowOn("here", "connecting"));
    await act(async () => find({ homeId: "studio", botId: "otto", key: STUDIO_TASK }));
    expect(app.notices().join(" ")).toContain("Couldn't open Studio.");
    expect([app.state().botHomeId, moves(app.commands)]).toEqual(["here", 0]);
  });
});

describe("A chat link taken while another computer connects", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    storage.clear();
    page.clear();
    waitingShown.mockClear();
    openedChat.mockClear();
    cardShown.mockClear();
    railInert = false;
    railOnePane = false;
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: unknown) => {
      page.set(type, (page.get(type) ?? new Set()).add(listener as EventListener));
    });
    vi.spyOn(window, "removeEventListener").mockImplementation(
      (type: string, listener: unknown) => void page.get(type)?.delete(listener as EventListener),
    );
    (window as { dispatchEvent?: unknown }).dispatchEvent = (event: Event) => {
      for (const listener of page.get(event.type) ?? []) listener(event);
      return true;
    };
  });
  afterEach(() => {
    moved = (state) => state;
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as { dispatchEvent?: unknown }).dispatchEvent;
    keyboardIn(null);
    stopListening();
  });

  const listEvent = (tree: Renderer, name: string) =>
    act(async () => {
      const list = tree.root.findAllByProps({ "data-testid": "bot-list" })[0]!;
      (list.props[name] as (event: unknown) => void)({ pointerType: "mouse" });
    });
  const offlineRows = (tree: Renderer) => tree.root.findAllByProps({ className: "rail-offline" });

  it("#7077: a computer going offline announces it at once but moves no row until the pointer leaves", async () => {
    const boxes: { height: string }[] = [];
    const app = await launch(windowOn("here", "connected"), {
      createNodeMock({ props }: { props: Record<string, unknown> }) {
        if (props.className !== "bot-chats") return null;
        const style = { height: "" };
        boxes.push(style);
        return { style, firstElementChild: { getBoundingClientRect: () => ({ height: 96 }) } };
      },
    });
    await listEvent(app.tree, "onPointerMove");
    const dropped = { ...hereOffline("connected"), bots: [], tasksByBot: {} };
    await app.step(dropped);
    expect(offlineRows(app.tree)).toHaveLength(0);
    expect(app.said()).toContain("This PC offline");
    expect(boxes[0]?.height).toBe("96px");
    const otto = app.tree.root.findAllByProps({ "data-testid": "bot" })[0]!;
    expect(otto.props["aria-disabled"]).toBe(true);
    await listEvent(app.tree, "onPointerLeave");
    expect(boxes[0]?.height).toBe("");
    expect(offlineRows(app.tree)).toHaveLength(1);
    expect(app.tree.root.findAllByProps({ "aria-label": "Retry this PC" })).toHaveLength(1);
  });

  it("#7077: a reconnected computer keeps its space but no live Retry until the next key", async () => {
    const app = await launch(windowOn("here", "connecting"));
    expect(offlineRows(app.tree)).toHaveLength(1);
    await listEvent(app.tree, "onPointerMove");
    await app.step(windowOn("here", "connected"));
    const [space] = offlineRows(app.tree);
    expect(space?.props.inert).toBe(true);
    expect(space?.findAllByProps({ "aria-label": "Retry Studio" })[0]?.props.disabled).toBe(true);
    await listEvent(app.tree, "onKeyDownCapture");
    expect(offlineRows(app.tree)).toHaveLength(0);
    await app.step(windowOn("here", "connecting"));
    expect(offlineRows(app.tree)).toHaveLength(1);
  });

  it("#7077: two pending rows stay put when the pointer has just moved to another bot", async () => {
    const app = await launch(windowOn("here", "connected"));
    await listEvent(app.tree, "onPointerMove");
    await app.step(windowOn("here", "connecting"));
    await app.wait(1400);
    await app.step(windowOn("here", "connecting", "connecting"));
    await listEvent(app.tree, "onPointerMove");
    await app.wait(100);
    expect(offlineRows(app.tree)).toHaveLength(0);
    await listEvent(app.tree, "onPointerLeave");
    expect(offlineRows(app.tree)).toHaveLength(2);
  });

  it("#7563: a resting drag holds the Retry row until the bot is put down", async () => {
    // The rail stays mounted after the spy is restored, so keep its hooks in the same order.
    const real = rowDrag.useRowDrag;
    let lifted: rowDrag.RowDrag | null = { id: "otto", group: "list" };
    vi.spyOn(rowDrag, "useRowDrag").mockImplementation((options) => ({
      ...real(options),
      drag: lifted,
    }));
    const app = await launch(windowOn("here", "connected"));
    await listEvent(app.tree, "onPointerMove");
    await app.step(windowOn("here", "connecting"));
    await app.wait(2000);
    expect(offlineRows(app.tree)).toHaveLength(0);
    await listEvent(app.tree, "onPointerLeave");
    expect(offlineRows(app.tree)).toHaveLength(0);
    lifted = null;
    await app.step(windowOn("here", "connecting"));
    expect(offlineRows(app.tree)).toHaveLength(1);
  });

  it("#7077: an offline row appears even under a resting mouse and further updates do not defer it", async () => {
    const app = await launch(windowOn("here", "connected"));
    await listEvent(app.tree, "onPointerMove");
    await app.step(windowOn("here", "connecting"));
    expect(offlineRows(app.tree)).toHaveLength(0);
    await app.wait(1000);
    await app.step(windowOn("here", "connecting", "connecting"));
    await app.wait(500);
    expect(offlineRows(app.tree)).toHaveLength(2);
  });

  it("#8383: a late New task stays in the list without opening over another chat of the same bot", async () => {
    const state = windowOn("here", "removed");
    const other = task("other", "otto", "Watering");
    const tasks = [...hereTasks.otto, other];
    const app = await launch({ ...state, tasksByBot: { otto: tasks } });
    const pending = Promise.withResolvers<{ key: string }>();
    app.holdReply(pending.promise);
    const row = (key: string) =>
      app.tree.root.findAllByProps({ "data-testid": "task", "data-key": key })[0]!;
    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event("keydown"), { code: "KeyT", key: "t", metaKey: true }),
      );
    });
    expect(app.commands).toContainEqual({ type: "newTask", botId: "otto", label: null });
    await act(async () => (row("other").props.onClick as () => void)());
    expect(row("other").props["aria-current"]).toBe("true");
    openedChat.mockClear();
    await app.step({ ...state, tasksByBot: { otto: [...tasks, task("new", "otto", "New task")] } });
    await act(async () => pending.resolve({ key: "new" }));
    expect(row("new").props["aria-current"]).toBeUndefined();
    expect(row("other").props["aria-current"]).toBe("true");
    expect(openedChat).not.toHaveBeenCalled();
    await act(async () => app.tree.unmount());
  });

  it("#8383: Undo restores the settled row without reopening it over a chat chosen during the wait", async () => {
    const state = windowOn("here", "removed");
    const tasks = [
      ...hereTasks.otto,
      task("settle", "otto", "Beds"),
      task("next", "otto", "Seeds"),
    ];
    const listed = { ...state, tasksByBot: { otto: tasks } };
    const app = await launch(listed);
    const row = (key: string) =>
      app.tree.root.findAllByProps({ "data-testid": "task", "data-key": key })[0]!;
    await act(async () => (row("settle").props.onClick as () => void)());
    const circle = app.tree.root.findAllByProps({
      "data-testid": "task-settle",
      "data-current": true,
    })[0]!;
    await act(async () =>
      (circle.props.onClick as (event: unknown) => void)({ currentTarget: null }),
    );
    await act(async () => (row("next").props.onClick as () => void)());
    expect(row("next").props["aria-current"]).toBe("true");
    const pending = Promise.withResolvers<void>();
    app.holdReply(pending.promise);
    await app.press("Undo");
    expect(app.commands).toContainEqual({ type: "restoreTask", key: "settle" });
    const main = app.tree.root.findAllByProps({ "data-testid": "main-task" })[0]!;
    await act(async () => (main.props.onClick as () => void)());
    openedChat.mockClear();
    await app.step(listed);
    await act(async () => pending.resolve());
    expect(row("settle").props["aria-current"]).toBeUndefined();
    expect(openedChat).not.toHaveBeenCalled();
    await act(async () => app.tree.unmount());
  });

  it("#7181: New task uses the desktop's command key and leaves Option to text editors", async () => {
    const field = { closest: (selector: string) => (selector.includes("textarea") ? {} : null) };
    const editor = { isContentEditable: true };
    const press = async (modifier: string, target: object | null, code = "KeyT") => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), {
        code,
        key: code === "KeyT" ? (modifier === "altKey" ? "†" : "t") : code,
        [modifier]: true,
      });
      Object.defineProperty(event, "target", { value: target });
      await act(async () => {
        window.dispatchEvent(event);
      });
      return event.defaultPrevented;
    };
    const start = (platform: string | null) =>
      launch(windowOn("here", "connected"), undefined, {
        version: "test",
        ...(platform === null ? { kind: "web" } : { kind: "desktop", setup: { platform } }),
      });
    const mac = await start("darwin");
    expect(await press("altKey", field)).toBe(false);
    expect(await press("altKey", null)).toBe(false);
    expect(await press("ctrlKey", field)).toBe(false);
    expect(await press("altKey", editor, "ArrowDown")).toBe(false);
    expect(await press("altKey", editor, "ArrowUp")).toBe(false);
    expect(mac.commands).toEqual([]);
    expect(await press("metaKey", field)).toBe(true);
    expect(mac.commands).toMatchObject([{ type: "newTask" }]);
    await act(async () => mac.tree.unmount());

    const web = await start(null);
    expect(await press("metaKey", null)).toBe(false);
    expect(await press("ctrlKey", null)).toBe(false);
    expect(await press("altKey", field)).toBe(false);
    expect(await press("altKey", editor)).toBe(false);
    expect(web.commands).toEqual([]);
    expect(await press("altKey", null)).toBe(true);
    expect(web.commands).toMatchObject([{ type: "newTask" }]);
    await act(async () => web.tree.unmount());

    const pc = await start("win32");
    expect(await press("altKey", null)).toBe(false);
    expect(await press("ctrlKey", field)).toBe(true);
    expect(pc.commands).toMatchObject([{ type: "newTask" }]);
    expect(await press("altKey", null, "ArrowDown")).toBe(true);
    await act(async () => pc.tree.unmount());
  });

  describe("the unfinished copy after a move", () => {
    const copy = { ...bot("copy", "Otto"), createdAt: 100, arriving: true as const };
    const withCopy = (state: ClawtrateState, createdAt = copy.createdAt) => {
      for (const home of state.botHomes ?? []) {
        home.bots = [...home.bots, { ...copy, createdAt }];
        home.tasksByBot = { ...home.tasksByBot, copy: [task("copy-main", "copy", "Main", true)] };
        if (home.current) {
          state.bots = home.bots;
          state.tasksByBot = home.tasksByBot;
        }
      }
      return state;
    };
    const stopped = (studio: Machine, old = false) => {
      const state = withCopy(windowOn("here", studio, "connected"));
      state.engineWork = {
        joined: true,
        move: {
          id: "move",
          state: "stopped",
          moved: 0,
          bots: [{ id: "otto", name: "Otto" }],
          reason: "An unfinished copy of Otto is on Studio. Remove it there, then move Otto again.",
          ...(!old && {
            unfinished: { engineId: STUDIO, botId: copy.id, createdAt: copy.createdAt },
          }),
        },
      };
      return state;
    };
    it("#7270: Open unfinished bot chooses the copy by engine and bot id among identical names", async () => {
      const app = await launch(stopped("connected", true));
      const buttons = () => app.tree.root.findAllByProps({ "data-testid": "open-unfinished" });
      expect(buttons()).toHaveLength(0);
      await app.step(stopped("removed"));
      expect(buttons()).toHaveLength(0);
      await app.step(stopped("connected"));
      const press = buttons()[0]!.props.onClick as () => void;
      await app.step(windowOn("here", "connected"));
      await act(async () => press());
      expect(moves(app.commands)).toBe(0);
      moved = withCopy;
      await app.step(stopped("connected"));
      await act(async () => (buttons()[0]!.props.onClick as () => void)());
      await app.settle();
      expect(app.state().botHomeId).toBe("studio");
      expect(
        app.tree.root.findAllByProps({
          "data-testid": "bot",
          "data-row": listKey(copy.id, "studio"),
          "aria-current": "true",
        }),
      ).toHaveLength(1);
      expect(moves(app.commands)).toBe(1);
      expect(onlyMoves(app.commands)).toEqual([]);
    });

    it("#7270: a replacement or finished copy loses the button and the instruction to remove it", async () => {
      const app = await launch(stopped("connected"));
      const buttons = () => app.tree.root.findAllByProps({ "data-testid": "open-unfinished" });
      const reason = () =>
        textOf(app.tree.root.findAllByProps({ className: "form-error move-reason" })[0]!);
      const press = buttons()[0]!.props.onClick as () => void;
      expect(reason()).toContain("Remove it");
      const replaced = stopped("connected");
      const destination = (state: ClawtrateState) =>
        state
          .botHomes!.find((home) => home.id === "studio")!
          .bots.find((bot) => bot.id === copy.id)!;
      destination(replaced).createdAt = 200;
      await app.step(replaced);
      expect(buttons()).toHaveLength(0);
      expect(reason()).not.toContain("Remove it");
      await act(async () => press());
      expect(moves(app.commands)).toBe(0);

      const finished = stopped("connected");
      delete destination(finished).arriving;
      await app.step(finished);
      expect(buttons()).toHaveLength(0);
      expect(reason()).not.toContain("Remove it");
    });

    it("#7270: another unfinished copy under the same id stays closed after switching computers", async () => {
      // Studio remembers the earlier copy from a previous visit.
      writePreference("firstHome", "here");
      writePreference("bot:studio", copy.id);
      moved = (state) => withCopy(state, 200);
      const app = await launch(stopped("connected"));
      const button = app.tree.root.findAllByProps({ "data-testid": "open-unfinished" })[0]!;
      await act(async () => (button.props.onClick as () => void)());
      await app.settle();
      expect(app.state().botHomeId).toBe("studio");
      expect(app.notices().join(" ")).toContain("This unfinished copy is no longer on Studio.");
      expect(
        app.tree.root.findAllByProps({
          "data-testid": "bot",
          "data-row": listKey(copy.id, "studio"),
          "aria-current": "true",
        }),
      ).toHaveLength(0);
    });

    it("#7270: Studio does not reopen a remembered copy that finished during the switch", async () => {
      writePreference("firstHome", "here");
      writePreference("bot:studio", copy.id);
      moved = (state) => {
        withCopy(state);
        delete state.bots.find((bot) => bot.id === copy.id)!.arriving;
        return state;
      };
      const app = await launch(stopped("connected"));
      const button = app.tree.root.findAllByProps({ "data-testid": "open-unfinished" })[0]!;
      await act(async () => (button.props.onClick as () => void)());
      await app.settle();
      expect(app.notices().join(" ")).toContain("no longer waiting for the move to finish");
      expect(
        app.tree.root.findAllByProps({
          "data-testid": "bot",
          "data-row": listKey(copy.id, "studio"),
        })[0]!.props["aria-current"],
      ).toBeUndefined();
    });

    it("#7270: a replacement that is the only bot stays closed until picked by hand", async () => {
      moved = (state) => {
        withCopy(state, 200);
        const studio = state.botHomes!.find((home) => home.current)!;
        state.bots = studio.bots = studio.bots.filter((bot) => bot.id === copy.id);
        return state;
      };
      const app = await launch(stopped("connected"));
      const button = app.tree.root.findAllByProps({ "data-testid": "open-unfinished" })[0]!;
      await act(async () => (button.props.onClick as () => void)());
      await app.settle();
      const row = () =>
        app.tree.root.findAllByProps({
          "data-testid": "bot",
          "data-row": listKey(copy.id, "studio"),
        })[0]!;
      expect(app.notices().join(" ")).toContain("This unfinished copy is no longer on Studio.");
      expect(row().props["aria-current"]).toBeUndefined();
      await act(async () => (row().props.onClick as () => void)());
      expect(row().props["aria-current"]).toBe("true");
      expect(onlyMoves(app.commands)).toEqual([]);
    });
  });

  it("#103: a link for a computer still connecting at launch opens on it once it connects, once and unsent", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, link(STUDIO, `task=${STUDIO_TASK}&text=Check%20the%20backups`));
    await app.settle();
    expect(app.notices(), "said at once").toEqual([WAITING]);
    expect(app.handed).toEqual([]);
    expect(app.commands).toEqual([]);

    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId, "on Studio, the machine the link names").toBe("studio");
    expect(app.handed).toEqual([
      { gatewayId: STUDIO, taskKey: STUDIO_TASK, text: "Check the backups" },
    ]);
    expect(app.notices().join(" ")).toContain(LINK_WORDS.added);
    expect(onlyMoves(app.commands), "nothing sent, no draft replaced").toEqual([]);

    // Later changes never open it again.
    await app.step(windowOn("studio", "connected", null, 2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IDENTITY_WAIT_MS * 2);
    });
    expect(app.handed).toHaveLength(1);
    expect(app.commands.filter((command) => command.type === "useBotHome")).toHaveLength(1);
  });

  it("#103: a newer link replaces one still waiting, and only the newer opens", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, link(STUDIO, `task=${STUDIO_TASK}&text=First`));
    await app.settle();
    await app.link(2, link(STUDIO, "text=Second"));
    await app.settle();
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.handed).toEqual([{ gatewayId: STUDIO, taskKey: "agent:otto:main", text: "Second" }]);
  });

  it("#103: a link waits no longer than a press does, says what it can't open, and a computer connecting later opens nothing", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, link(STUDIO, "text=Hi"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IDENTITY_WAIT_MS - 1);
    });
    expect(app.notices()).toEqual([WAITING]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(app.notices(), "it may be Studio's, which never said its id").toEqual([
      LINK_WORDS.unknown,
    ]);

    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId, "the link is gone: nothing takes the window").toBe("here");
    expect(app.handed).toEqual([]);
    expect(app.commands).toEqual([]);
  });

  it("#103: a link for a computer whose session ended or that was removed says so at once, and never opens the same bot here", async () => {
    const ended = await launch(windowOn("here", "ended"));
    await ended.link(1, link(STUDIO, "text=Hi"));
    await ended.settle();
    expect(ended.notices().join(" ")).toContain(LINK_WORDS.notPaired);

    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, link(STUDIO, "text=Hi"));
    await app.settle();
    await app.step(windowOn("here", "removed"));
    await app.settle();
    expect(app.notices().join(" ")).toContain(LINK_WORDS.notPaired);
    expect(app.handed, "This PC's Otto is another bot").toEqual([]);
    expect(app.commands).toEqual([]);
  });

  it("#103: a computer that connects as another engine opens nothing for the link, and says so", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, link(LAB, "text=Hi"));
    await app.settle();
    expect(app.notices()).toEqual([WAITING]);
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.notices().join(" ")).toContain(LINK_WORDS.notPaired);
    expect(app.state().botHomeId).toBe("here");
    expect(app.handed).toEqual([]);
  });

  it("#103: a computer still connecting never holds up a link for one that is connected", async () => {
    const app = await launch(windowOn("here", "connected", "connecting"));
    await app.link(1, link(STUDIO, `task=${STUDIO_TASK}&text=Now`));
    await app.settle();
    expect(app.state().botHomeId).toBe("studio");
    expect(app.handed).toEqual([{ gatewayId: STUDIO, taskKey: STUDIO_TASK, text: "Now" }]);

    const home = await launch(windowOn("here", "connecting", "connecting"));
    await home.link(1, link(HERE, "text=Here"));
    await home.settle();
    expect(home.state().botHomeId).toBe("here");
    expect(home.handed).toEqual([{ gatewayId: HERE, taskKey: "agent:otto:main", text: "Here" }]);
  });

  it("#103: a press while a link waits keeps the window where it is, and Open then opens the chat once", async () => {
    // A screen reader or switch control presses with a click alone.
    for (const kind of ["pointerdown", "click", "input", "drop"]) {
      const app = await launch(windowOn("here", "connecting"));
      const listening = listenersOn();
      await app.link(1, TASK_LINK);
      await app.settle();
      await touch(kind);
      await app.step(windowOn("here", "connected"));
      await app.settle();
      expect(app.state().botHomeId, kind).toBe("here");
      expect(app.commands, kind).toEqual([]);
      expect(app.handed).toEqual([]);
      expect(app.notices(), "offered, and it stays").toEqual([READY]);
      expect(listenersOn(), "it listens no longer").toBe(listening);
      await app.wait(IDENTITY_WAIT_MS * 4);
      expect(app.notices()).toEqual([READY]);

      await app.press(LINK_WORDS.open);
      await app.settle();
      expect(app.state().botHomeId).toBe("studio");
      expect(app.handed).toEqual([
        { gatewayId: STUDIO, taskKey: STUDIO_TASK, text: "Check the backups" },
      ]);
      expect(app.notices()).toEqual([LINK_WORDS.added]);
      expect(onlyMoves(app.commands), "nothing sent").toEqual([]);
      await app.wait(IDENTITY_WAIT_MS * 2);
      expect(moves(app.commands)).toBe(1);
      expect(app.handed).toHaveLength(1);
      app.tree.unmount();
    }
  });

  it("#103: a press before a link came, or after one opened, holds no link back", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await touch();
    await app.link(1, link(STUDIO, "text=First"));
    await app.settle();
    await app.step(windowOn("here", "connected"));
    await app.settle();
    await touch();
    await app.link(2, link(STUDIO, "text=Second"));
    await app.settle();
    expect(app.handed.map((words) => words.text)).toEqual(["First", "Second"]);
  });

  it("#103: the same link again goes on with the same wait: its time, and what the person did", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.wait(10_000);
    await app.link(2, TASK_LINK);
    await app.wait(IDENTITY_WAIT_MS - 10_001);
    expect(app.notices()).toEqual([WAITING]);
    await app.wait(1);
    expect(app.notices(), "15 seconds from the first press").toEqual([LINK_WORDS.unknown]);
    await app.wait(60_000);
    expect(app.notices(), "still there to read").toEqual([LINK_WORDS.unknown]);

    // Pressed again after its refusal, it waits anew.
    await app.link(3, TASK_LINK);
    await app.settle();
    expect(app.notices()).toEqual([WAITING]);
    await touch();
    await app.link(4, TASK_LINK);
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId).toBe("here");
    expect(app.notices()).toEqual([READY]);

    // Pressed once more now that its chat is there, it opens, once.
    await app.link(5, TASK_LINK);
    await app.settle();
    expect(app.state().botHomeId).toBe("studio");
    expect(app.handed).toHaveLength(1);
    expect(app.notices()).toEqual([LINK_WORDS.added]);
  });

  it("#103: a newer link takes the place of one offered, and starts its own wait", async () => {
    const app = await launch(windowOn("here", "connecting", "connecting"));
    await app.link(1, link(STUDIO, "text=First"));
    await app.settle();
    await touch();
    await app.step(windowOn("here", "connected", "connecting"));
    await app.settle();
    expect(app.notices()).toEqual([READY]);

    await app.link(2, link(LAB, "text=Second"));
    await app.settle();
    expect(app.notices(), "the first is gone, with its Open").toEqual([WAITING]);
    await app.wait(IDENTITY_WAIT_MS - 1);
    await touch();
    await app.step(windowOn("here", "connected", "connected"));
    await app.settle();
    expect(app.notices()).toEqual([LINK_WORDS.ready("Lab") + LINK_WORDS.open]);
    // A third, for a chat that is there, opens at once, and is the only one that does.
    await app.link(3, link(STUDIO, "text=Third"));
    await app.settle();
    expect(app.handed.map((words) => words.text)).toEqual(["Third"]);
    expect(moves(app.commands)).toBe(1);
    expect(app.notices()).toEqual([LINK_WORDS.added]);
  });

  it("#103: Open looks the chat up as it is then: a computer or task gone since opens nothing", async () => {
    const offer = async () => {
      const app = await launch(windowOn("here", "connecting"));
      await app.link(1, TASK_LINK);
      await app.settle();
      await touch();
      await app.step(windowOn("here", "connected"));
      await app.settle();
      expect(app.notices()).toEqual([READY]);
      return app;
    };
    const studioIs = (state: ClawtrateState, change: Partial<BotHome>): ClawtrateState => ({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.id === "studio" ? { ...home, ...change } : home,
      ),
    });
    const ready = windowOn("here", "connected");
    for (const [now, refusal] of [
      [studioIs(ready, { connected: false }), LINK_WORDS.offline("Studio")],
      [windowOn("here", "removed"), LINK_WORDS.notPaired],
      [
        studioIs(ready, { tasksByBot: { otto: [studioTasks.otto[0]!] } }),
        LINK_WORDS.noTask("Studio"),
      ],
    ] as const) {
      const app = await offer();
      await app.step(now);
      const listed = now.botHomes!.some((home) => home.id === "studio");
      expect(app.notices()).toEqual([LINK_WORDS.ready(listed ? "Studio" : null) + LINK_WORDS.open]);
      await app.press(LINK_WORDS.open);
      await app.settle();
      expect(app.notices()).toEqual([refusal]);
      await app.step(ready);
      await app.settle();
      expect(app.state().botHomeId, "nothing opens after a refusal").toBe("here");
      expect(app.commands).toEqual([]);
      expect(app.handed).toEqual([]);
      app.tree.unmount();
    }
  });

  it("#103: a link pressed aside, or still unanswered in time, opens nothing and leaves nothing behind", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.settle();
    // The rail's foot waits this long before it says that the computer isn't there.
    await app.wait(2000);
    const listening = listenersOn();
    const timers = vi.getTimerCount();
    await app.link(1, TASK_LINK);
    await app.settle();
    expect(listenersOn()).toBeGreaterThan(listening);
    await app.press("Dismiss notice");
    expect(app.notices()).toEqual([]);
    // The announcer's line, which said the link waits, clears itself.
    await app.wait(2000);
    expect([listenersOn(), vi.getTimerCount()]).toEqual([listening, timers]);

    await app.link(2, TASK_LINK);
    await app.settle();
    await touch();
    await app.wait(IDENTITY_WAIT_MS);
    expect(app.notices(), "nothing to open, so no Open").toEqual([LINK_WORDS.unknown]);
    await app.step(windowOn("here", "connected"));
    await app.wait(60_000);
    expect(app.commands).toEqual([]);
    expect(app.handed).toEqual([]);
    await app.press("Dismiss notice");
    expect(app.notices()).toEqual([]);
    expect(listenersOn()).toBe(listening);
  });

  it("#103: with the computer on screen offline, a link for another opens and one for it is refused in time", async () => {
    const other = await launch(hereOffline("connected"));
    await other.link(1, TASK_LINK);
    await other.wait(IDENTITY_WAIT_MS);
    expect(other.state().botHomeId).toBe("studio");
    expect(other.handed).toHaveLength(1);

    const cold = await launch(hereOffline("connecting"));
    await cold.link(1, TASK_LINK);
    await cold.wait(5000);
    await cold.step(hereOffline("connected"));
    await cold.settle();
    expect(cold.state().botHomeId, "once it connects").toBe("studio");

    const own = await launch(hereOffline("connected"));
    await own.link(1, link(HERE, "text=Hi"));
    await own.settle();
    expect(own.notices()).toEqual([LINK_WORDS.waiting("this PC")]);
    await own.wait(IDENTITY_WAIT_MS);
    expect(own.notices()).toEqual([LINK_WORDS.offline("This PC")]);
    await own.step(windowOn("here", "connected"));
    await own.settle();
    expect(own.handed, "refused, so nothing opens later").toEqual([]);

    // One computer: there is no list of them.
    const { botHomes: _, ...alone } = hereOffline("removed");
    const only = await launch(alone);
    await only.link(1, link(HERE, "text=Hi"));
    await only.wait(IDENTITY_WAIT_MS);
    expect(only.notices()).toEqual([LINK_WORDS.offline("This computer")]);
  });

  const onStudio = (state: ClawtrateState) => ({
    ...state,
    botHomes: state.botHomes!.map((home) =>
      home.id === "studio" ? { ...home, tasksByBot: asking(state).tasksByBot } : home,
    ),
  });
  const needs = (app: Awaited<ReturnType<typeof launch>>) =>
    app.tree.root.findAllByProps({ "data-testid": "rail-need" });

  it("#7560: a summary pressed while another computer opens shows Needs you once after the move", async () => {
    const app = await launch(onStudio(windowOn("here", "connected")));
    const answer = Promise.withResolvers<boolean>();
    const invoke = app.bridge.invoke;
    app.bridge.invoke = ((command: BridgeCommand) =>
      command.type === "useBotHome" ? answer.promise : invoke(command)) as typeof invoke;
    const [studio] = app.tree.root.findAllByProps({
      "data-row": JSON.stringify(["studio", "otto"]),
      "data-testid": "bot",
    });
    await act(async () => (studio!.props.onClick as () => void)());
    await app.link(1, OPEN_LINK);
    expect(waitingShown).not.toHaveBeenCalled();
    await app.step(asking(windowOn("studio", "connected")));
    expect(waitingShown).not.toHaveBeenCalled();
    await act(async () => answer.resolve(true));
    await app.settle();
    expect(waitingShown).toHaveBeenCalledTimes(1);
  });

  it("#6432: Studio's row shows at once while this computer is offline and opens only on press", async () => {
    const app = await launch(onStudio(hereOffline("connected")));
    await app.link(1, OPEN_LINK);
    expect(waitingShown).toHaveBeenCalledWith();
    expect(needs(app).map(textOf).join(" ")).toContain("Studio");
    expect(app.commands).toEqual([]);
    await act(async () => (needs(app)[0]!.props.onClick as () => void)());
    expect(app.state().botHomeId).toBe("studio");
  });

  it("#7423: a row of another computer held under the pointer still opens there when pressed", async () => {
    const app = await launch(onStudio(windowOn("here", "connected")));
    const list = app.tree.root.findAllByProps({ "data-testid": "bot-list" })[0]!;
    await act(async () =>
      (list.props.onPointerMove as (event: object) => void)({ pointerType: "mouse" }),
    );
    // Answered elsewhere: Studio sends its chats anew, and the row stays for a moment.
    await app.step(windowOn("here", "connected"));
    expect(needs(app)).toHaveLength(1);
    await act(async () => (needs(app)[0]!.props.onClick as () => void)());
    expect(app.state().botHomeId).toBe("studio");
  });

  it("#6447: a row of Needs you opens its chat at the very request it names, also on another computer", async () => {
    const here = await launch(asking(windowOn("here", "connected")));
    await act(async () => (needs(here)[0]!.props.onClick as () => void)());
    expect(here.commands).toEqual([]);
    expect(cardShown.mock.calls).toEqual([["agent:otto:main", "q-1"]]);
    expect(openedChat).toHaveBeenCalledTimes(1);
    cardShown.mockClear();
    openedChat.mockClear();

    // The chat of the same key here is never told of Studio's request.
    const app = await launch(onStudio(windowOn("here", "connected")));
    let told = 0;
    moved = (state) => {
      told = cardShown.mock.calls.length;
      return state;
    };
    try {
      await act(async () => (needs(app)[0]!.props.onClick as () => void)());
      await app.settle();
    } finally {
      moved = (state) => state;
    }
    expect(told).toBe(0);
    expect(app.state().botHomeId).toBe("studio");
    expect(cardShown.mock.calls).toEqual([["agent:otto:main", "q-1"]]);
    expect(openedChat).toHaveBeenCalledTimes(1);
  });

  it("#6432: one request shows the list and a late computer adds its own row with the same id", async () => {
    const app = await launch(asking(windowOn("here", "connecting")));
    await app.link(1, OPEN_LINK);
    expect(needs(app)).toHaveLength(1);
    await app.step(onStudio(asking(windowOn("here", "connected"))));
    expect(needs(app)).toHaveLength(2);
    expect(waitingShown).toHaveBeenCalledTimes(1);
    expect(app.commands).toEqual([]);
  });

  it("#6432: typing before Studio answers leaves the open chat alone when its row arrives", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, OPEN_LINK);
    vi.stubGlobal("KeyboardEvent", Event);
    try {
      await touch("keydown", "A");
    } finally {
      vi.unstubAllGlobals();
    }
    await app.step(onStudio(windowOn("here", "connected")));
    expect(needs(app)).toHaveLength(1);
    expect(waitingShown).not.toHaveBeenCalled();
    expect(openedChat).not.toHaveBeenCalled();
    expect(app.commands).toEqual([]);
  });

  it("#6432: a request answered elsewhere just before the link leaves the chat alone", async () => {
    const app = await launch(onStudio(windowOn("here", "connected")));
    expect(needs(app)).toHaveLength(1);
    await app.step(windowOn("here", "connected"));
    await app.link(1, OPEN_LINK);
    expect(waitingShown).not.toHaveBeenCalled();
    expect(needs(app)).toHaveLength(0);
    expect(openedChat).not.toHaveBeenCalled();
    expect(app.commands).toEqual([]);
  });

  it("#103: a link to what waits replaces a chat link that waits or is offered: only what waits opens, and no notice stays", async () => {
    for (const offered of [false, true]) {
      const app = await launch(asking(windowOn("here", "connecting")));
      const listening = listenersOn();
      await app.link(1, TASK_LINK);
      await app.settle();
      expect(app.notices()).toEqual([WAITING]);
      if (offered) {
        await touch();
        await app.step(asking(windowOn("here", "connected")));
        await app.settle();
        expect(app.notices()).toEqual([READY]);
      }
      await app.link(2, OPEN_LINK);
      await app.settle();
      expect(waitingShown).toHaveBeenCalledWith();
      expect(app.notices(), "the chat link's notice goes with it").toEqual([]);

      await app.step(asking(windowOn("here", "connected")));
      await app.wait(IDENTITY_WAIT_MS * 2);
      expect(moves(app.commands), "the chat link never opens").toBe(0);
      expect(app.handed).toEqual([]);
      expect(app.notices()).toEqual([]);
      expect(listenersOn(), "nothing listens for it").toBe(listening);
      app.tree.unmount();
      waitingShown.mockClear();
    }
  });

  it("#103: a chat link replaces a link to what waits that is still held, and only the chat link opens", async () => {
    const unread = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      discovery: { ...state.discovery, tasksRead: null },
    });
    const app = await launch(unread(asking(windowOn("here", "connecting"))));
    await app.link(1, OPEN_LINK);
    await app.settle();
    expect(waitingShown).not.toHaveBeenCalled();
    await app.link(2, TASK_LINK);
    await app.settle();
    expect(app.notices()).toEqual([WAITING]);

    await app.step(asking(windowOn("here", "connected")));
    await app.settle();
    expect(app.state().botHomeId).toBe("studio");
    expect(app.handed).toEqual([
      { gatewayId: STUDIO, taskKey: STUDIO_TASK, text: "Check the backups" },
    ]);
    await app.wait(IDENTITY_WAIT_MS * 2);
    expect(waitingShown).not.toHaveBeenCalled();
    expect(moves(app.commands)).toBe(1);
  });

  it("#103: a modifier key held as the window comes forward isn't using it, and any other key is", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    for (const key of ["Control", "Shift", "Alt", "Meta"]) await touch("keydown", key);
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId, "it opens by itself").toBe("studio");
    expect(app.handed).toHaveLength(1);
    app.tree.unmount();

    const typed = await launch(windowOn("here", "connecting"));
    await typed.link(1, TASK_LINK);
    await typed.settle();
    await touch("keydown", "Shift");
    await touch("keydown", "C");
    await typed.step(windowOn("here", "connected"));
    await typed.settle();
    expect(typed.state().botHomeId).toBe("here");
    expect(typed.notices()).toEqual([READY]);
  });
  it("#103: the keyboard going into a bot's page while a link waits is using the window, and going to another app isn't", async () => {
    // Pressed in the page, the keyboard goes to its frame: the window sees it go, and nothing else.
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    keyboardIn(FRAME);
    await touch("blur");
    keyboardIn(null);
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId).toBe("here");
    expect(app.notices()).toEqual([READY]);
    app.tree.unmount();

    const away = await launch(windowOn("here", "connecting"));
    await away.link(1, TASK_LINK);
    await away.settle();
    await touch("blur");
    await away.step(windowOn("here", "connected"));
    await away.settle();
    expect(away.state().botHomeId, "it opens by itself").toBe("studio");
    expect(away.handed).toHaveLength(1);
  });

  it("#103: a bot's page that has the keyboard as a link starts or stops waiting keeps the window where it is", async () => {
    for (const when of ["starts", "stops"]) {
      if (when === "starts") keyboardIn(FRAME);
      const app = await launch(windowOn("here", "connecting"));
      await app.link(1, TASK_LINK);
      await app.settle();
      // The page takes the keyboard by itself, or gives it back, and the window is told nothing.
      keyboardIn(when === "starts" ? null : FRAME);
      await app.step(windowOn("here", "connected"));
      await app.settle();
      expect(app.state().botHomeId, when).toBe("here");
      expect(app.commands, when).toEqual([]);
      expect(app.notices(), when).toEqual([READY]);
      app.tree.unmount();
      keyboardIn(null);
    }
  });

  it("#103: a setup link while a link waits keeps the window for its sheet, and the link is offered", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    await app.pair(2);
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.state().botHomeId).toBe("here");
    expect(
      app.commands.map((command) => command.type),
      "the sheet reads its link",
    ).toEqual(["otherComputerRead"]);
    expect(app.handed).toEqual([]);
    expect(app.notices()).toEqual([READY]);
  });

  it("#103: the sidebar says once that a link waits, and once that it is offered", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    expect(app.said()).toBe(WAITING);
    await app.wait(2000);
    expect(app.said()).toBe("");
    // The same link again goes on with its wait, which was said already.
    await app.link(2, TASK_LINK);
    await app.settle();
    expect(app.said()).toBe("");

    await touch();
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.said()).toBe(LINK_WORDS.ready("Studio"));
    await app.wait(2000);
    await app.step(windowOn("here", "connected", null, 2));
    await app.settle();
    expect(app.said()).toBe("");
    expect(app.notices()).toEqual([READY]);
    // The announcer is the one that says it: the line beside the bots isn't a live region too.
    const line = app.tree.root.findAllByProps({ "data-testid": "rail-notice" })[0]!;
    expect(line.props.role, "the offer's line").toBeUndefined();
  });

  it("#103: a link offered under an inert sidebar is said once as the sidebar comes back", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    expect(app.said()).toBe(WAITING);
    const line = () =>
      app.tree.root.findAllByProps({ "data-testid": "rail-notice" })[0]!.props.role;
    expect(line(), "the wait's line").toBeUndefined();
    await app.wait(2000);

    // Work opens as a drawer over the sidebar, and Studio connects under it.
    await touch();
    railInert = true;
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.notices()).toEqual([READY]);
    expect(app.said(), "not where it can't be heard").toBe("");

    railInert = false;
    await app.step(windowOn("here", "connected", null, 2));
    await app.settle();
    expect(app.said()).toBe(LINK_WORDS.ready("Studio"));
    await app.wait(2000);
    // Inert and back again, it was said already.
    railInert = true;
    await app.step(windowOn("here", "connected", null, 3));
    railInert = false;
    await app.step(windowOn("here", "connected", null, 4));
    await app.settle();
    expect(app.said()).toBe("");
  });

  it("#4977: in one pane, a link's wait and its offer are each said once, and one offered under Work as Work closes", async () => {
    railOnePane = true;
    const app = await launch(windowOn("here", "connecting"));
    await app.link(1, TASK_LINK);
    await app.settle();
    expect(app.said()).toBe(WAITING);
    // The announcer floats with the line, outside a sidebar that isn't drawn beside a chat.
    const floating = app.tree.root.findAll((node) => node.type === "portal");
    expect(
      floating.flatMap((card) =>
        card.findAllByProps({ className: "visually-hidden", role: "status" }),
      ),
    ).toHaveLength(1);
    const line = () =>
      app.tree.root.findAllByProps({ "data-testid": "rail-notice" })[0]!.props.role;
    expect(line(), "the wait's line").toBeUndefined();
    await app.wait(2000);

    // Work covers the chat, and Studio connects under it.
    await touch();
    railInert = true;
    await app.step(windowOn("here", "connected"));
    await app.settle();
    expect(app.notices()).toEqual([READY]);
    expect(app.said(), "not where it can't be heard").toBe("");
    expect(line(), "the offer's line").toBeUndefined();

    railInert = false;
    await app.step(windowOn("here", "connected", null, 2));
    await app.settle();
    expect(app.said()).toBe(LINK_WORDS.ready("Studio"));
    await app.wait(2000);
    await app.step(windowOn("here", "connected", null, 3));
    await app.settle();
    expect(app.said()).toBe("");
  });

  it("#4977: a newer link that waits for another computer is said, and so is a link's wait after one was dismissed", async () => {
    // Lab said its engine's id before, and is offline now.
    const state = windowOn("here", "connecting", "connecting");
    const app = await launch({
      ...state,
      botHomes: state.botHomes!.map((home) =>
        home.id === "lab" ? { ...home, gatewayId: LAB } : home,
      ),
    });
    await app.link(1, TASK_LINK);
    await app.settle();
    expect(app.said()).toBe(WAITING);
    await app.wait(2000);

    await app.link(2, link(LAB, "text=Second"));
    await app.settle();
    expect(app.notices()).toEqual([LINK_WORDS.waiting("Lab")]);
    expect(app.said()).toBe(LINK_WORDS.waiting("Lab"));
    await app.wait(2000);

    await app.press("Dismiss notice");
    expect(app.notices()).toEqual([]);
    await app.link(3, TASK_LINK);
    await app.settle();
    expect(app.notices()).toEqual([WAITING]);
    expect(app.said()).toBe(WAITING);
  });
});

describe("This computer's name in the sidebar", () => {
  afterEach(() => stopListening());

  /** `state` as the host names the computers: this one "this Mac", and Studio as its person did. */
  const named = (state: ClawtrateState): ClawtrateState => ({
    ...state,
    botHomes: state.botHomes!.map((home) => ({
      ...home,
      name: home.kind === "here" ? "this Mac" : "this old Mac",
    })),
  });
  /** Every name and tooltip the sidebar gives a computer in. */
  const labels = (tree: Renderer) =>
    tree.root
      .findAll((node) => typeof node.type === "string")
      .flatMap((node) => [node.props["aria-label"], node.props.title])
      .filter((label): label is string => typeof label === "string" && / Mac\b/.test(label));

  it("#5163: it has a capital under a bot and in each label, and a name a person gave stays as it is", async () => {
    const garden = [...hereTasks.otto, task("garden", "otto", "Garden plan")];
    const state = named({ ...windowOn("here", "connected"), tasksByBot: { otto: garden } });
    const { tree } = await launch(state);
    const said = labels(tree);
    expect(said).toContain("Otto's chats, This Mac");
    expect(said).toContain("Otto's tasks, This Mac");
    expect(said).toContain("New task with Otto, This Mac");
    expect(said).toContain("More for Otto, This Mac");
    expect(said.filter((label) => label.includes("Garden plan"))).toEqual([
      "Garden plan, This Mac",
      "Settle Garden plan, This Mac",
      "More for Garden plan, This Mac",
    ]);
    expect(said).toContain("Otto's chats, this old Mac");
    expect(said.filter((label) => /, this Mac|This old Mac/.test(label))).toEqual([]);
    const under = tree.root.findAllByProps({ className: "bot-machine" }).map(textOf);
    expect(new Set(under)).toEqual(new Set(["This Mac", "this old Mac"]));
  });

  it("#5163: it has a capital where it begins the line that says it is offline, and none inside a sentence", async () => {
    const app = await launch(named(hereOffline("connected")));
    const row = app.tree.root.findAllByProps({ className: "rail-offline" })[0]!;
    expect(textOf(row)).toContain("This Mac offline");
    const retry = row.findAll((node) => node.type === "button")[0]!;
    expect(retry.props.title).toBe("This Mac offline. Retry");
    expect(retry.props["aria-label"]).toBe("Retry this Mac");
    // A name the person gave this Mac's background engine, the one in use alone there.
    const state = hereOffline("connected");
    const old = (home: BotHome) =>
      home.kind === "here" ? { ...home, name: "this old Mac" } : home;
    const given = await launch({ ...state, botHomes: state.botHomes!.map(old) });
    const line = given.tree.root.findAllByProps({ className: "rail-offline" })[0]!;
    expect(textOf(line)).toContain("this old Mac offline");
  });
});

describe("A computer that restarts on its update, in the list of bots", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.useRealTimers();
    stopListening();
  });

  /** Studio away with its bots still listed, in use or not. */
  const away = (current: boolean, engineUpdate: EngineUpdateState): ClawtrateState => {
    const state = windowOn(current ? "studio" : "here", "connected");
    return {
      ...state,
      engineUpdate,
      ...(current && {
        connection: {
          ...state.connection,
          engine: true,
          status: "reconnecting" as const,
          computer: "Studio",
          otherComputer: { name: "Studio", host: "studio", current: true, here: "this PC" },
        },
      }),
      botHomes: state.botHomes!.map((home) =>
        home.id === "studio" ? { ...home, connected: false, engineUpdate } : home,
      ),
    };
  };

  it.each([true, false])(
    "#6441: it and its bots say that it restarts, with no Retry, until that wait is over (in use: %s)",
    async (current) => {
      const app = await launch(away(current, { phase: "restarting" }));
      const line = () => app.tree.root.findAllByProps({ className: "rail-offline" })[0]!;
      const under = () =>
        app.tree.root.findAllByProps({ className: "bot-machine" }).map((node) => textOf(node));
      expect(textOf(line())).toBe("Restarting Clawtrate on Studio…");
      expect(line().findAll((node) => node.type === "button")).toEqual([]);
      expect(under()).toContain("Studio · Restarting…");
      expect(under().join()).not.toContain("Offline");
      await app.step(away(current, { phase: "failed", reason: "not-running", asked: true }));
      expect(textOf(line())).toBe("Studio offlineRetry");
      expect(under()).toContain("Studio · Offline");
    },
  );
});

describe("A press on a computer listed beside this Mac's own bots", () => {
  /** All the window says now: its rows, its notices and what is announced. */
  const words = (tree: Renderer) =>
    tree.root
      .findAll((node) => typeof node.type === "string")
      .map(textOf)
      .join("\n");
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.useRealTimers();
    stopListening();
    moved = (state) => state;
    railInteractive = true;
  });

  /** This Mac's background engine beside the app's own, and one the person called "This Mac". */
  const COMPUTERS = [
    [{ name: "This Mac", thisMac: true as const }, "this Mac"],
    [{ name: "This Mac", called: "This Mac" }, "This Mac"],
    [{ name: "this old Mac", called: "this old Mac" }, "this old Mac"],
  ] as const;

  it.each(COMPUTERS)("#5163: %o is %s in each line that says it can't", async (names, said) => {
    const named = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      botHomes: state.botHomes!.map((home) => ({
        ...home,
        ...(home.kind === "here" ? { name: "This Mac, while Clawtrate is open" } : names),
      })),
    });
    /** The window on the app's own bots, and a press on the last of the other computer's buttons. */
    const pressed = async (labels: string[], change: (state: ClawtrateState) => ClawtrateState) => {
      moved = (state) => named(change(state));
      const app = await launch(named(windowOn("here", "connected")));
      for (const label of labels) {
        const [button] = app.tree.root.findAll(
          (node) =>
            node.type === "button" && node.props["aria-label"] === `${label}, ${names.name}`,
        );
        const event = { currentTarget: {}, preventDefault() {}, stopPropagation() {} };
        await act(async () => (button!.props.onClick as (event: object) => void)(event));
      }
      return app;
    };
    const shown = async (app: Awaited<ReturnType<typeof launch>>) => {
      await app.settle();
      return words(app.tree);
    };
    const create = ["New task with Otto"];

    const noBot = await pressed(create, (state) => ({ ...state, bots: [], tasksByBot: {} }));
    expect(await shown(noBot)).toContain(`Otto is no longer on ${said}.`);
    const noTask = await pressed(["Otto's chats", "Settle Studio storage"], (state) => ({
      ...state,
      tasksByBot: hereTasks,
    }));
    expect(await shown(noTask)).toContain(`That task is no longer on ${said}.`);
    const closed = await pressed(create, (state) => {
      railInteractive = false;
      return state;
    });
    expect(await shown(closed)).toContain(`Can't make changes on ${said}.`);
    railInteractive = true;

    const still = { ...windowOn("studio", "connected").discovery, tasksRead: null };
    const late = await pressed(create, (state) => ({ ...state, discovery: still }));
    await late.wait(IDENTITY_WAIT_MS);
    expect(await shown(late)).toContain(`Couldn't open ${said}.`);
    const gone = await pressed(create, (state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) => ({ ...home, connected: home.kind === "here" })),
    }));
    expect(await shown(gone)).toContain(`Couldn't open ${said}.`);
  });

  it.each(COMPUTERS)(
    "#5163: %o offline is %s on Retry, and when that fails",
    async (names, said) => {
      const state = windowOn("here", "connected");
      const app = await launch({
        ...state,
        botHomes: state.botHomes!.map((home) =>
          home.kind === "here" ? home : { ...home, ...names, connected: false },
        ),
      });
      app.bridge.send = () => Promise.reject(new Error("no answer"));
      const row = app.tree.root.findAllByProps({ className: "rail-offline" })[0]!;
      const retry = row.findAll((node) => node.type === "button")[0]!;
      expect(retry.props["aria-label"]).toBe(`Retry ${said}`);
      await act(async () => (retry.props.onClick as () => void)());
      await app.settle();
      expect(words(app.tree)).toContain(`Couldn't reconnect to ${said}`);
    },
  );
});

describe("a notification whose computer didn't come back in time", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  const OFFLINE = LINK_WORDS.offline("Studio");
  /** Studio, connected, with its tasks read or not. */
  const back = (tasksRead: boolean): ClawtrateState => {
    const state = windowOn("here", "connected");
    return {
      ...state,
      botHomes: state.botHomes!.map((home) => {
        const { tasksRead: _read, ...unread } = home;
        return home.id === "studio" && !tasksRead ? unread : home;
      }),
    };
  };

  it("#7103: the sidebar says that the computer isn't connected, until it is and its chats are read, and moves nobody", async () => {
    const app = await launch(windowOn("here", "connecting"));
    expect(app.notices()).toEqual([]);
    await app.unreached("studio");
    expect(app.notices()).toEqual([OFFLINE]);
    expect(app.said()).toBe(OFFLINE);
    await app.wait(IDENTITY_WAIT_MS);
    expect(app.notices()).toEqual([OFFLINE]);
    await app.step(back(false));
    expect(app.notices()).toEqual([LINK_WORDS.unread("Studio")]);
    await app.step(back(true));
    expect(app.notices()).toEqual([]);
    // Lost once more, it isn't said again: nobody chose anything since.
    await app.step(windowOn("here", "connecting"));
    expect(app.notices()).toEqual([]);
    expect(app.commands).toEqual([]);
  });

  it("#7103: it goes once dismissed or with its computer removed, and isn't said of one that is back or gone", async () => {
    const app = await launch(windowOn("here", "connecting"));
    await app.unreached("studio");
    await app.press("Dismiss notice");
    expect(app.notices()).toEqual([]);
    await app.unreached("studio");
    await app.step(windowOn("here", "removed"));
    expect(app.notices()).toEqual([]);
    await app.unreached("studio");
    expect(app.notices()).toEqual([]);
    await app.step(back(true));
    await app.unreached("studio");
    expect(app.notices()).toEqual([]);
  });

  it("#7103: with one computer, it is said of this one", async () => {
    const { botHomes: _, ...only } = hereOffline("removed");
    const app = await launch(only);
    await app.unreached("here");
    expect(app.notices()).toEqual([LINK_WORDS.offline("This computer")]);
  });
});
