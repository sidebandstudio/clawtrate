// Make routine on the Mac (#5961): a message's More menu offers it on the person's own plain message
// where they may make routines, and it opens the routine editor with the chat's bot and the
// message's words. Mounted on a made-up bridge; every name and message is made up.
import {
  emptyActivity,
  initialRoutinesState,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { forgetSheets } from "../src/kept-sheets.ts";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { routineWords } from "../src/message-words.ts";
import { act, create, setUpRailWorld, type Instance, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/bots/Dialog.tsx", async (actual) => {
  const react = await import("react");
  return {
    ...(await actual<object>()),
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const getElementById = () => ({ scrollIntoView: () => {} });
  Object.assign(globalThis.document, { createElement: element, getElementById });
  Object.assign(globalThis, { innerHeight: 900, cancelAnimationFrame: () => {} });
});

const KEY = "task-1";
const T0 = 1_795_000_000_000;
const ASK = "Water the tomatoes and tell me how dry the soil is.";
const OTTO = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const TASK = { key: KEY, botId: "otto", title: "Garden", status: "idle", updatedAt: T0 } as Task;

const item = (id: string, text: string, extra: Partial<TranscriptItem> = {}) =>
  ({
    id,
    messageId: id,
    role: "user",
    timestamp: T0,
    model: null,
    blocks: [{ kind: "text", text }],
    ...extra,
  }) as TranscriptItem;
const ITEMS: TranscriptItem[] = [
  item("mine", ASK, { directInstruction: true }),
  item("unmarked", "Look at the roses."),
  item("filed", "Read this.", {
    directInstruction: true,
    attachments: [{ name: "beds.txt", mimeType: "text/plain", size: 4 }] as never,
  }),
  item("quoted", '> Quoting "beds.txt":\n> Row three\n\nDo this again.', {
    directInstruction: true,
  }),
  item("linked", "Like that chat.", {
    directInstruction: true,
    links: [{ key: "task-2", name: "Seeds" }] as never,
  }),
  {
    ...item("theirs", "The soil is dry.", {}),
    role: "assistant",
    blocks: [{ kind: "text", text: "The soil is dry.", messageId: "theirs" }],
  },
];

function stateFor(canManage: boolean): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canOperate: true,
      canManage,
      connectedAt: T0,
    },
    bots: [OTTO],
    tasksByBot: { otto: [TASK] },
    routines: { ...initialRoutinesState, status: "loaded" },
  };
}

let shown: Renderer | null = null;
let asked: BridgeCommand[] = [];
async function mount(
  state: ClawtrateState,
  task = TASK,
  items = ITEMS,
  open: React.ContextType<typeof OpenTaskContext> = null,
  pending?: Promise<{ key: string }>,
) {
  asked = [];
  const transcript = {
    ...emptyActivity,
    ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: task.key, status: "ready" },
    ...{ items, runs: [], outbox: [], error: null, hasMore: false, live: null },
    loadedAt: T0,
  } as unknown as Transcript;
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: (command: BridgeCommand) => {
      asked.push(command);
      if (command.type === "branchTask") return pending ?? Promise.resolve({ key: "new" });
      if (command.type === "readRoutineFiles") {
        const file = { name: "beds.txt", type: "text/plain", size: 4, at: T0, by: "person" };
        const id = command.key === KEY ? "garden-file" : "main-file";
        return Promise.resolve({ uses: [{ ...file, id }], choose: [] });
      }
      if (command.type !== "createRoutine") return new Promise(() => {});
      const { input } = command;
      return Promise.resolve({ status: "saved", routine: { id: "r-1", ...input } as Routine });
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          OpenTaskContext.Provider,
          { value: open },
          createElement(Conversation, {
            ...{ task, bot: OTTO, taskCount: 1, discovery: state.discovery, transcript },
            ...{ openError: null, panelOpen: false, strip: null, refreshNote: false },
            ...{ interactive: true, connection: state.connection, online: true, current: true },
            ...{ onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
          } as never),
        ),
      }),
    );
  });
}
afterEach(async () => {
  vi.useRealTimers();
  forgetSheets("files");
  await act(() => shown?.unmount());
  shown = null;
});

const click = (node: Instance) =>
  act(async () => {
    (node.props.onClick as (event: unknown) => void)({
      detail: 1,
      currentTarget: { getBoundingClientRect: () => ({}), isConnected: true, focus() {} },
    });
  });
/** What the More menu of the message `id` offers, the menu left open. */
async function more(id: string): Promise<MenuEntry[]> {
  const [unit] = shown!.root.findAllByProps({ "data-message": id });
  const [button] = unit!.findAll(
    (node) =>
      node.type === "button" && String(node.props["aria-label"] ?? "").startsWith("More for"),
  );
  await click(button!);
  const menus = shown!.root.findAll((node) => node.type === Menu);
  return menus.at(-1)!.props.entries as MenuEntry[];
}
const labels = (entries: MenuEntry[]) =>
  entries.flatMap((each) => ("label" in each ? [each.label] : []));
const choose = (entries: MenuEntry[], label: string) =>
  act(async () => {
    const entry = entries.find((each) => "label" in each && each.label === label);
    (entry as { onSelect(): void }).onSelect();
  });
const editors = () => shown!.root.findAllByProps({ "data-testid": "routine-editor" });
const byId = (id: string) =>
  shown!.root.findAll((node) => typeof node.type === "string" && node.props.id === id)[0]!;
const button = (label: string) =>
  shown!.root.findAll((node) => node.type === "button" && textOf(node) === label)[0]!;
const textOf = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : ((node as Instance & { children: (Instance | string)[] }).children ?? [])
        .map(textOf)
        .join("");

describe("#5961: Make routine from your own message on the Mac", () => {
  it("#5961: only your own plain message offers Make routine, and only where you may make routines", async () => {
    await mount(stateFor(true));
    const offered: Record<string, boolean> = {};
    const words: Record<string, string[]> = {};
    for (const { id } of ITEMS) {
      const said = labels(await more(id));
      words[id] = said;
      offered[id] = said.includes("Make routine");
    }
    expect(offered).toEqual({
      mine: true,
      unmarked: false,
      filed: false,
      quoted: false,
      linked: false,
      theirs: false,
    });
    // The technical item stays last.
    expect(words.mine).toEqual(["Copy text", "Make routine", "Copy message ID"]);
    await mount(stateFor(false));
    expect(labels(await more("mine"))).not.toContain("Make routine");
  });

  it("#5961: a message that leans on a reply, an answer, a handoff or a cut has no routine words", () => {
    const plain = item("p", ASK, { directInstruction: true });
    expect(routineWords(plain)).toBe(ASK);
    expect(routineWords(item("p", ASK))).toBeNull();
    for (const extra of [
      { replyTo: { id: "a", text: "Earlier", sender: null } },
      { answers: { id: "q", question: "Which bed?" } },
      { handedTo: { botId: "pip", taskKey: "t", state: "open" } },
      { cut: ["blocks[0].text"] },
      { pictures: [{}] },
    ])
      expect(routineWords({ ...plain, ...extra } as TranscriptItem)).toBeNull();
  });

  it("#5961: Make routine opens the routine editor for the chat's bot with the message's words; Cancel leaves the draft and the routines as they were", async () => {
    writeDraft(`|${KEY}`, "Half a thought");
    await mount(stateFor(true));
    await choose(await more("mine"), "Make routine");
    expect(editors()).toHaveLength(1);
    expect(byId("e-text").props.value).toBe(ASK);
    expect(byId("e-name").props.value).toBe("");
    const [bot] = shown!.root.findAll(
      (node) => (node.props.field as { id?: string } | undefined)?.id === "e-bot",
    );
    expect(bot!.props.value).toBe("otto");
    await click(button("Cancel"));
    expect(editors()).toHaveLength(0);
    expect(readDraft(`|${KEY}`)).toBe("Half a thought");
    expect(asked.filter(({ type }) => type.includes("Routine"))).toEqual([]);
    writeDraft(`|${KEY}`, "");
  });

  it("#5912: Bot settings in the sheet asks, and Discard closes it with nothing kept, as no page closes under it here", async () => {
    const opened: string[] = [];
    const stop = setBotSettingsOpener((botId) => opened.push(botId));
    const state = stateFor(true);
    await mount({ ...state, connection: { ...state.connection, gatewayId: "e1" } });
    const type = (value: string) =>
      act(async () =>
        (byId("e-text").props.onChange as (event: unknown) => void)({ target: { value } }),
      );
    await choose(await more("mine"), "Make routine");
    await type("Water only bed three.");
    await click(button("Bot settings"));
    await click(button("Keep editing"));
    expect(byId("e-text").props.value).toBe("Water only bed three.");
    expect(opened).toEqual([]);
    await click(button("Bot settings"));
    await click(button("Discard"));
    expect(editors()).toHaveLength(0);
    expect(opened).toEqual(["otto"]);
    await choose(await more("mine"), "Make routine");
    expect(byId("e-text").props.value).toBe(ASK);
    // With nothing changed it goes at once.
    await click(button("Bot settings"));
    expect(editors()).toHaveLength(0);
    expect(opened).toEqual(["otto", "otto"]);
    stop();
    forgetSheets("e1");
  });

  const main: Task = { ...TASK, key: "main", isMain: true };
  const openFrom = async (tasks: Task[], task = TASK, routineFiles = true) => {
    if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const state = stateFor(true);
    await mount(
      {
        ...state,
        connection: { ...state.connection, gatewayId: "files", routineFiles },
        tasksByBot: { otto: tasks },
      },
      task,
      [item("mine", "Check beds.txt", { directInstruction: true })],
    );
    await choose(await more("mine"), "Make routine");
    await act(async () => void vi.advanceTimersByTime(400));
  };
  const nameIt = () =>
    act(async () =>
      (byId("e-name").props.onChange as (event: unknown) => void)({ target: { value: "Check" } }),
    );

  it("#7348: Make routine takes the named file and edits from the message's chat alone", async () => {
    await openFrom([main, TASK], main);
    expect(asked.filter(({ type }) => type === "readRoutineFiles")).toMatchObject([
      { key: "main", text: "Check beds.txt" },
    ]);
    await nameIt();
    await act(() => shown!.unmount());
    await openFrom([main, TASK]);
    expect(byId("e-name").props.value).toBe("");
    expect(asked.filter(({ type }) => type === "readRoutineFiles")).toMatchObject([
      { key: KEY, text: "Check beds.txt" },
    ]);
    await nameIt();
    await click(button("Create routine"));
    expect(asked.filter(({ type }) => type === "createRoutine")).toMatchObject([
      { input: { files: [{ name: "beds.txt", id: "garden-file" }] } },
    ]);
  });

  it("#7348: an engine without routine files shows no warning about the original chat", async () => {
    await openFrom([main, TASK], TASK, false);
    expect(textOf(editors()[0]!)).not.toContain("Couldn't look for files in the original chat.");
    expect(asked.some(({ type }) => type === "readRoutineFiles")).toBe(false);
  });

  it.each(["gone", "read only"])(
    "#7348: Make routine says the message's chat is unavailable and takes no other file (%s)",
    async (how) => {
      await openFrom(how === "gone" ? [main] : [main, { ...TASK, cantWrite: true }]);
      expect(textOf(editors()[0]!)).toContain("Couldn't look for files in the original chat.");
      expect(asked.some(({ type }) => type === "readRoutineFiles")).toBe(false);
      await nameIt();
      await click(button("Create routine"));
      const created = asked.find(({ type }) => type === "createRoutine");
      expect(created).toBeDefined();
      expect(created).not.toHaveProperty("input.files");
    },
  );

  it("#5961: Create makes exactly one routine for the chat's bot and runs nothing", async () => {
    await mount(stateFor(true));
    await choose(await more("mine"), "Make routine");
    await act(async () =>
      (byId("e-name").props.onChange as (event: unknown) => void)({
        target: { value: "Tomato check" },
      }),
    );
    await click(button("Create routine"));
    expect(editors()).toHaveLength(0);
    const writes = asked.filter(({ type }) => type.includes("Routine") || type.includes("send"));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      type: "createRoutine",
      input: { botId: "otto", name: "Tomato check", text: ASK },
    });
  });
});

it("#8156: More offers New task from here on a finished reply only with engine support and opens its new task for typing", async () => {
  const state = stateFor(true);
  const items = ITEMS.map((item) =>
    item.role === "assistant" ? { ...item, branchable: true as const } : item,
  );
  const open = vi.fn();
  await mount(state, TASK, items, open);
  const label = "New task from here";
  expect(labels(await more("theirs"))).not.toContain(label);
  await act(() => shown?.unmount());
  await mount(
    { ...state, connection: { ...state.connection, branchTask: true } },
    TASK,
    items,
    open,
  );
  expect(labels(await more("mine"))).not.toContain(label);
  await choose(await more("theirs"), label);
  expect(asked).toContainEqual({ type: "branchTask", key: KEY, messageId: "theirs" });
  expect(open).toHaveBeenCalledWith("otto", "new", "compose");
});

it("#8156: pressing New task from here twice while waiting sends a single Mac command", async () => {
  const state = stateFor(true);
  const items = ITEMS.map((item) =>
    item.role === "assistant" ? { ...item, branchable: true as const } : item,
  );
  const pending = Promise.withResolvers<{ key: string }>();
  const open = vi.fn();
  await mount(
    { ...state, connection: { ...state.connection, branchTask: true } },
    TASK,
    items,
    open,
    pending.promise,
  );
  const entries = await more("theirs");
  await choose(entries, "New task from here");
  await choose(entries, "New task from here");
  expect(asked.filter((c) => c.type === "branchTask")).toHaveLength(1);
  await act(async () => pending.resolve({ key: "made" }));
  expect(open).toHaveBeenCalledTimes(1);
});
