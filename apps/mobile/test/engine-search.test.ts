// Search on iPhone on the engine, rendered (docs/design/search.md, sections 9, 11 and 12): the
// screen over a real engine in this process (fixtures/engine-chat.ts), whose bots Otto and Pip
// have a task each and whose message search the engine answers itself (`messages.search`). The
// field and its hint, the phone's own groups at once and the engine asked once typing pauses,
// what VoiceOver hears once nothing is pending, a title's matched words drawn heavier, Bots asking
// the engine nothing, and no credential drawn. The rest of Search is in search-screen.test.ts.
// Every name and text is invented.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createStore,
  initialState,
  MAX_SEARCH_QUERY_CHARS,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle, stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot, stamp } from "../../../packages/engine-client/test/engine.ts";
import { PAUSE_MS, SAY_AFTER_MS } from "../../../packages/ui/src/search/rules.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createArrangements } from "../src/arrangements.ts";
import { countedHolds } from "../src/holds.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import type { Runtime } from "../src/runtime.ts";
import { Search, type SearchTarget } from "../src/screens/Search.tsx";
import { FONTS } from "../src/theme/index.ts";
import { drawOver, engineChat } from "./fixtures/engine-chat.ts";
import { sleep, until } from "./fixtures/waits.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as unknown[],
  reduceMotion: false,
  /** Fades started, each with its delay and what ends it. */
  fades: [] as Array<{ delay: number; end: () => void }>,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    findNodeHandle: (node: unknown) => (node ? 7 : null),
    AppState: motion.AppState,
    Easing: motion.Easing,
    Animated: {
      ...motion.Animated,
      View: "Animated.View",
      timing: (_value: unknown, config: { delay: number }) => ({
        start: (done: (result: { finished: boolean }) => void) =>
          native.fades.push({ delay: config.delay, end: () => done({ finished: true }) }),
        stop: () => {},
      }),
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      setAccessibilityFocus: (node: unknown) => native.focused.push(node),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => native.reduceMotion,
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/reads-store.ts", () => ({ READS_STORE: { get: () => null, set: () => {} } }));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const SECRET = "device-token-7f3a9c2e";
const ASK = "Is the disk full?";
const REPLY = "Clear the transcode cache in the grotto.";

beforeEach(() => {
  native.window.fontScale = 1;
  native.announced = [];
  native.focused = [];
  native.reduceMotion = false;
  native.fades = [];
  stubAnimationFrames();
});

/**
 * An engine with Otto's task "Disk almost full", where you asked and Otto answered, and Pip's "Plan
 * the week"; `more` is a message of yours sent there too. Search drawn over it, with the app's
 * counted holds and its scrubbing with SECRET known.
 */
async function searchOn(
  more?: string,
  names?: { name: string; label: string },
  others: readonly Runtime[] = [],
) {
  const chat = await engineChat([[{ type: "say", pieces: [REPLY] }], []], {
    label: "Disk almost full",
    ...names,
  });
  const send = (text: string) =>
    chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text,
      mode: "auto",
      attachmentIds: [],
    });
  await send(ASK);
  await until(() => chat.me.client.state.transcripts[chat.key]?.runs[0]?.state === "completed");
  if (more !== undefined) {
    await send(more);
    await until(() => chat.me.client.state.transcripts[chat.key]?.runs[1]?.state === "completed");
  }
  const pip = await bot(chat.me, "Pip", "Plans the week.");
  await chat.session.apply({ type: "newTask", botId: pip, label: "Plan the week" });
  await until(() => (chat.me.client.state.tasksByBot[pip]?.length ?? 0) > 1);
  const holds = countedHolds((command) => chat.session.apply(command));
  const secrets = createSecrets();
  secrets.learn("deviceToken:wss://test", JSON.stringify({ token: SECRET }));
  const arrangements = createArrangements({ get: () => null, set: () => {} });
  const runtime = chat.runtime({
    ...(others.length > 0 && {
      machines: others[0]!.machines,
      engineSession: { named: true, computer: "Studio" } as never,
    }),
    arrangements,
    send: ((command: BridgeCommand) => {
      chat.commands.push(command);
      return holds.apply(command);
    }) as never,
    handOver: holds.handOver,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
  });
  const cancelled: number[] = [];
  const opened: SearchTarget[] = [];
  const renderer = await drawOver(
    chat,
    (state) =>
      createElement(Search, {
        state,
        seen: {},
        kept: null,
        now: Date.now(),
        covered: false,
        others,
        onCancel: () => void cancelled.push(1),
        onOpen: (target) => void opened.push(target),
      }),
    { runtime, dark: true, createNodeMock },
  );
  /** The engine's message searches this phone asked for. */
  const searches = () => chat.sent("messages.search");
  return { chat, renderer, cancelled, searches, arrangements, opened };
}

/** Another computer, Forge, whose bot Moss has the task "Garden plan". */
function forge(task: Partial<Task>) {
  const connection = {
    ...initialState.connection,
    ...{ status: "connected" as const, computer: "Forge", gatewayId: "forge", canOperate: true },
  };
  const plan = { key: "plan", botId: "moss", title: "Garden plan", sessionId: null, preview: null };
  const moss = { id: "moss", name: "Moss", emoji: null, avatarUrl: null, theme: null };
  const store = createStore<ClawtrateState>({
    ...initialState,
    connection,
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [{ ...moss, model: null, isDefault: false }],
    tasksByBot: { moss: [{ ...plan, status: "idle", updatedAt: 1, unread: false, ...task }] },
  });
  const machines = createStore<readonly Runtime[]>([]);
  const other = {
    ...{ generation: -1, client: { store, state: store.get() }, machines },
    ...{ engineSession: { named: true, computer: "Forge" }, arrangements: { get: () => null } },
    ...{ redact: (text: string) => text, redactExcerpt: (text: string) => text },
  } as unknown as Runtime;
  machines.set([other]);
  return { store, other, machines };
}

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn(), measureInWindow: () => {} };
const field = { blur: vi.fn(), focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? field : {};

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const isHost = (node: ReactTestInstance) => typeof node.type === "string";
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const startsWith = (renderer: ReactTestRenderer, prefix: string) =>
  renderer.root.findAll(
    (node) =>
      isHost(node) && typeof node.props.testID === "string" && node.props.testID.startsWith(prefix),
  );
/** What VoiceOver reads for each result and action, in order. */
const options = (renderer: ReactTestRenderer) =>
  startsWith(renderer, "search-option-").map((node) => node.props.accessibilityLabel as string);
const type = (renderer: ReactTestRenderer, text: string) =>
  act(async () => one(renderer, "search-field").props.onChangeText(text));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));

describe("the search screen on the engine", () => {
  it("opens with its field named Search, the keyboard up, and a centered hint", async () => {
    const { renderer, cancelled } = await searchOn();
    const input = one(renderer, "search-field");
    expect(input.props).toMatchObject({
      accessibilityLabel: "Search",
      placeholder: "Search",
      autoFocus: true,
      maxLength: MAX_SEARCH_QUERY_CHARS,
      returnKeyType: "search",
      autoCorrect: false,
      autoComplete: "off",
    });
    const scopes = renderer.root.findByType("Picker" as never);
    expect(scopes.props.selection).toBe("all");
    expect(
      scopes
        .findAllByType("Text" as never)
        .map((each) => [each.props.children, each.props.modifiers]),
    ).toEqual([
      ["All", [{ modifier: "tag", args: ["all"] }]],
      ["Messages", [{ modifier: "tag", args: ["messages"] }]],
      ["Bots", [{ modifier: "tag", args: ["bots"] }]],
      ["Unread", [{ modifier: "tag", args: ["unread"] }]],
    ]);
    expect(startsWith(renderer, "search-group-")).toEqual([]);
    expect(all(renderer, "search-status")).toEqual([]);
    const hint = one(renderer, "search-empty");
    expect(textOf(hint)).toBe("Search bots, tasks, messages, files, links and routines.");
    expect(hint.props.style).toMatchObject({ flex: 1, justifyContent: "center" });
    // The hint centres in the room the keyboard leaves, and moves with it (#2060).
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === hint)).toHaveLength(1);
    await press(one(renderer, "search-cancel"));
    expect(cancelled).toEqual([1]);
  });

  it("#8228: All finds file paths and routine names and opens them without reading file contents", async () => {
    const { chat, renderer, opened } = await searchOn();
    const { botId, home, me } = chat;
    const folder = join(home, "bots", botId, "Plans");
    mkdirSync(folder);
    writeFileSync(join(folder, "garden.txt"), "Water the lawn.");
    writeFileSync(join(folder, "other.txt"), "Garden");
    let id = "";
    await act(async () => {
      const made = await chat.session.apply({
        type: "createRoutine",
        key: "draft",
        stamp: stamp(me.client),
        input: {
          botId,
          name: "Gárden check",
          text: "Water the lawn.",
          schedule: { kind: "every", everyMs: 3600000, expr: null, tz: null, at: null, name: null },
          target: "isolated",
          delivery: "none",
        },
      });
      if (made.status !== "saved") throw new Error("Routine not saved");
      id = made.routine.id;
    });
    await type(renderer, "garden");
    expect(chat.sent("bot.workspace.search")).toEqual([]);
    await settle(
      () =>
        all(renderer, "search-group-files").length === 1 &&
        all(renderer, "search-group-routines").length === 1,
    );
    expect(options(renderer)).toEqual([
      "File Plans/garden.txt, Otto",
      "Routine Gárden check, Otto, on. Opens routine.",
    ]);
    const file = one(renderer, `search-option-file:${botId}:Plans/garden.txt`);
    expect(textOf(file)).toBe("garden.txtPlans · Otto");
    await press(file);
    await press(one(renderer, `search-option-routine:${id}`));
    expect(opened).toEqual([
      { kind: "file", botId, path: "Plans/garden.txt" },
      { kind: "routine", botId, id },
    ]);
    expect(chat.sent("bot.workspace.file")).toEqual([]);
  });

  it("#8910: finds settled chats by name and by their messages, and reopens the one chosen", async () => {
    const { chat, renderer, opened } = await searchOn();
    const { botId, key, me, session } = chat;
    const settleChat = () =>
      act(async () => {
        await session.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
        await until(() => !me.client.state.tasksByBot[botId]?.some((task) => task.key === key));
      });
    const listed = () => me.client.state.tasksByBot[botId]!.some((task) => task.key === key);
    await act(async () => session.apply({ type: "closeSession", key }));
    await settleChat();

    await type(renderer, "almost full");
    const row = `search-option-task:${key}`;
    await settle(() => all(renderer, row).length === 1);
    expect(options(renderer)[0]).toMatch(/^Task Disk almost full, settled, Otto, /);
    expect(textOf(one(renderer, row))).toContain("Otto · Settled");
    expect(textOf(one(renderer, "search-group-tasks"))).toContain("Tasks · 1");
    // A touch alone reads nothing of it.
    const follow = vi.spyOn(me.client, "follow");
    await act(async () => one(renderer, row).props.onPressIn({ nativeEvent: {} }));
    expect(follow).not.toHaveBeenCalled();
    await press(one(renderer, row));
    await settle(() => opened.length === 1);
    expect(opened).toEqual([{ kind: "task", botId, key }]);
    expect(listed()).toBe(true);

    await settleChat();
    await type(renderer, "grotto");
    await settle(() => startsWith(renderer, "search-option-message:").length === 1);
    const [found] = startsWith(renderer, "search-option-message:");
    expect(found!.props.accessibilityLabel).toMatch(
      /^Message in Disk almost full, settled, from Otto, .+: Clear the transcode/,
    );
    expect(textOf(one(renderer, "search-results"))).not.toContain("weren't searched");
    await press(found!);
    await settle(() => opened.length === 2);
    expect(opened[1]).toMatchObject({ kind: "message", botId, key, query: "grotto" });
    expect(listed()).toBe(true);
  });

  it("#8911: finds bots and chats of the phone's other computers by name, and says whose messages were searched", async () => {
    const { store, other } = forge({ updatedAt: Date.now() });
    const { connection } = store.get();
    const { renderer, opened } = await searchOn(undefined, undefined, [other]);

    await type(renderer, "garden");
    await settle(() => all(renderer, "search-status").length === 1 && opened.length === 0);
    const row = "search-option-task:-1:plan";
    expect(options(renderer)).toEqual([expect.stringMatching(/^Task Garden plan, Moss on Forge/)]);
    expect(textOf(one(renderer, row))).toContain("Moss · Forge");
    await settle(() => !textOf(one(renderer, "search-status")).includes("Searching"));
    expect(textOf(one(renderer, "search-status"))).toBe(
      "Only messages, files and routines on Studio were searched.",
    );
    await press(one(renderer, row));
    expect(opened).toEqual([{ kind: "away", machine: other, botId: "moss", key: "plan" }]);

    await type(renderer, "moss");
    expect(options(renderer)).toEqual(["Bot Moss, on Forge"]);
    await press(one(renderer, "search-option-bot:-1:moss"));
    expect(opened[1]).toEqual({ kind: "away", machine: other, botId: "moss" });
    // Away, it can't be opened, so it isn't offered, nor is a press that came first taken.
    await act(async () => {
      const late = one(renderer, "search-option-bot:-1:moss").props.onPress;
      store.set({ ...store.get(), connection: initialState.connection });
      late({ nativeEvent: {} });
    });
    expect(opened).toHaveLength(2);
    expect(options(renderer)).toEqual([]);

    // Its last chats come: nothing in the lists has changed, but all of them were looked through.
    const discovery = { ...initialState.discovery, status: "loading", partial: true } as const;
    await act(async () => store.set({ ...store.get(), connection, discovery }));
    await type(renderer, "zebra");
    await act(() => sleep(PAUSE_MS + 500));
    expect(textOf(one(renderer, "search-status"))).toBe("Searching…");
    await act(async () =>
      store.set({ ...store.get(), discovery: { ...discovery, status: "ready", partial: false } }),
    );
    expect(textOf(one(renderer, "search-status"))).toContain("No results for “zebra”.");
  });

  it("#8911: another computer's results take its new name once one of the same name is forgotten", async () => {
    const { other, machines } = forge({});
    machines.set([{ ...other }, other]);
    const { renderer } = await searchOn(undefined, undefined, [other]);
    await type(renderer, "moss");
    expect(options(renderer)).toEqual(["Bot Moss, on Forge 2"]);
    machines.set([other]);
    await type(renderer, "Moss");
    expect(options(renderer)).toEqual(["Bot Moss, on Forge"]);
  });

  it("#8910: a settled chat that reopens after the words changed, or after Cancel, doesn't open", async () => {
    const { chat, renderer, opened } = await searchOn();
    const { botId, key, me, session } = chat;
    const listed = () => me.client.state.tasksByBot[botId]!.some((task) => task.key === key);
    const settleChat = () =>
      act(async () => {
        await session.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
        await until(() => !listed());
      });
    await act(async () => session.apply({ type: "closeSession", key }));
    const row = `search-option-task:${key}`;
    const command = me.client.command.bind(me.client);
    let go = () => {};
    vi.spyOn(me.client, "command").mockImplementation(async (kind, ...rest) => {
      if (kind === "task.restore") await new Promise<void>((resolve) => (go = resolve));
      return command(kind, ...rest);
    });
    for (const leave of [
      () => one(renderer, "search-field").props.onChangeText("almost fu"),
      () => one(renderer, "search-cancel").props.onPress({ nativeEvent: {} }),
    ]) {
      await settleChat();
      await type(renderer, "almost full");
      await settle(() => all(renderer, row).length === 1);
      await press(one(renderer, row));
      // In one act, so React hasn't drawn the change yet when the chat is back.
      await act(async () => {
        leave();
        go();
        await until(listed);
        await sleep(20);
      });
      expect(opened).toEqual([]);
    }
  });

  it("#8910: Show more settled chats shows them", async () => {
    const { chat, renderer } = await searchOn();
    const { botId, me } = chat;
    const page = (from: number, next: object | null) => ({
      tasks: [1, 2, 3, 4].map((n) => ({
        ...{ id: `old-${from + n}`, botId, title: `Attic ${from + n}` },
        ...{ archivedAt: 1, updatedAt: 1 },
      })),
      next,
    });
    const read = me.client.read.bind(me.client);
    vi.spyOn(me.client, "read").mockImplementation(async (kind, payload, ...rest) =>
      kind !== "tasks.archived"
        ? read(kind, payload, ...rest)
        : (payload as { after?: object }).after
          ? page(4, null)
          : page(0, { at: 1, id: "old-4" }),
    );
    await type(renderer, "attic");
    await settle(() => all(renderer, "search-option-tasks:more").length === 1);
    expect(startsWith(renderer, "search-option-task:")).toHaveLength(3);
    await press(one(renderer, "search-option-tasks:more"));
    await settle(() => startsWith(renderer, "search-option-task:").length === 8);
    expect(all(renderer, "search-option-tasks:all")).toEqual([]);
  });

  it("#8910: says why a settled chat didn't reopen, and tries again", async () => {
    const { chat, renderer, opened } = await searchOn();
    const { botId, key, me, session } = chat;
    await act(async () => {
      await session.apply({ type: "closeSession", key });
      await session.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
      await until(() => !me.client.state.tasksByBot[botId]?.some((task) => task.key === key));
    });
    await type(renderer, "almost full");
    const row = `search-option-task:${key}`;
    await settle(() => all(renderer, row).length === 1);
    const command = me.client.command.bind(me.client);
    const refused = vi
      .spyOn(me.client, "command")
      .mockImplementation((kind, ...rest) =>
        kind === "task.restore"
          ? Promise.reject(new Error("The disk is full."))
          : command(kind, ...rest),
      );
    await press(one(renderer, row));
    await settle(() => all(renderer, `${row}:retry`).length === 1);
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "Couldn't reopen Disk almost full. The disk is full.",
    );
    expect(opened).toEqual([]);
    refused.mockRestore();
    await press(one(renderer, `${row}:retry`));
    await settle(() => opened.length === 1);
    expect(opened).toEqual([{ kind: "task", botId, key }]);
  });

  it("#8921: Unread opens another computer's task there, and says when that one goes away", async () => {
    const { store, other } = forge({ unread: true });
    const { connection } = store.get();
    const { renderer, opened } = await searchOn(undefined, undefined, [other]);
    await act(async () =>
      renderer.root.findByType("Picker" as never).props.onSelectionChange("unread"),
    );
    const row = one(renderer, "search-option-task:-1:plan");
    expect(textOf(row)).toContain("Moss · Forge");
    expect(row.findByType("Avatar" as never).props.bot.name).toBe("Moss");
    expect(all(renderer, "search-empty")).toEqual([]);
    await press(row);
    expect(opened).toEqual([{ kind: "away", machine: other, botId: "moss", key: "plan" }]);
    await act(async () => {
      store.set({ ...store.get(), connection: { ...connection, status: "disconnected" } });
      row.props.onPress({ nativeEvent: {} });
    });
    expect(opened).toHaveLength(1);
    expect(textOf(one(renderer, "search-empty"))).toBe(
      "No unread tasks.\nUnread tasks on Forge aren't shown. Clawtrate isn't connected to it.",
    );
  });

  it("#6366: lifting off an unread result without opening it leaves its mark alone", async () => {
    const { chat, renderer, searches, arrangements } = await searchOn();
    const { key, me, session } = chat;
    await act(async () => {
      await session.apply({ type: "closeSession", key });
      await session.apply({
        type: "markTask",
        key,
        unread: true,
        opened: false,
        stamp: stamp(me.client),
      });
      await until(() => chat.task().unreadMarker != null);
    });
    const before = chat.sent("task.mark");
    const follow = vi.spyOn(me.client, "follow");
    await act(async () =>
      renderer.root.findByType("Picker" as never).props.onSelectionChange("unread"),
    );
    const id = `search-option-task:${key}`;
    const gateway = me.client.state.connection.gatewayId!;
    const hide = (hidden: boolean) =>
      act(async () => arrangements.change(gateway, { op: "hide", botId: chat.botId, hidden }));
    await hide(true);
    expect(all(renderer, id)).toHaveLength(0);
    await hide(false);
    await act(async () => one(renderer, id).props.onPressIn({ nativeEvent: {} }));
    expect(follow).toHaveBeenCalledWith(key, true);
    await press(one(renderer, "search-cancel"));
    expect(searches()).toEqual([]);
    expect(chat.sent("task.mark")).toEqual(before);
    expect(chat.task().unread).toBe(true);
  });

  it("filters bots and task titles at once, and asks the engine for messages once typing pauses", async () => {
    const { renderer, searches } = await searchOn();
    await type(renderer, "ott");
    expect(all(renderer, "search-empty")).toEqual([]);
    // The phone's own groups at once, and the engine not asked yet.
    expect(options(renderer)).toEqual(["Bot Otto"]);
    // With a query typed, the results keep the keyboard's room too (#2209).
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === one(renderer, "search-results"))).toHaveLength(1);
    expect(searches()).toEqual([]);
    expect(textOf(one(renderer, "search-status"))).toBe("Searching…");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, "search-group-messages").length === 1);
    expect(searches()).toHaveLength(1);
    expect(searches()[0]).toMatchObject({ text: "ott" });
    expect(options(renderer)).toEqual([
      "Bot Otto",
      expect.stringMatching(/^Message in Disk almost full, from Otto, .+: Clear the transcode/),
    ]);
  });

  it("says how many results of which kinds once nothing is pending, and only then", async () => {
    const { chat, renderer } = await searchOn();
    // What the engine answers waits until the check lets it.
    chat.held.hold();
    await type(renderer, "disk");
    // The task title is found at once, but the message search is still out: nothing is said.
    await act(() => sleep(PAUSE_MS + SAY_AFTER_MS + 100));
    // The settled chats' names go first, and the messages after their answer.
    expect(chat.sent("tasks.archived")).toHaveLength(1);
    expect(native.announced).toEqual([]);
    await act(() => chat.held.release());
    await settle(() => native.announced.length > 0);
    expect(native.announced).toEqual(["2 results: 1 task, 1 message."]);
    expect(all(renderer, "search-status")).toEqual([]);
  });

  it("F-693: draws matched task title text heavier than the rest of the title", async () => {
    const { chat, renderer } = await searchOn();
    await type(renderer, "almost");
    const row = one(renderer, `search-option-task:${chat.key}`);
    expect(row.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: expect.stringMatching(/^Task Disk almost full, Otto(?:,|$)/),
    });
    const title = row.find(
      (node) => String(node.type) === "Text" && textOf(node) === "Disk almost full",
    );
    const match = title.find((node) => String(node.type) === "Text" && textOf(node) === "almost");
    expect(Object.assign({}, ...title.props.style).fontFamily).toBe(FONTS.medium);
    expect(Object.assign({}, ...match.props.style).fontFamily).toBe(FONTS.strong);
  });

  it("#1985: large Search results wrap bot and task names at spaces and keep the match across words", async () => {
    native.window.fontScale = 3.1;
    const name = "Trail Watercolourillustrations";
    const label = `Check ${name}`;
    const { chat, renderer } = await searchOn(undefined, { name, label });
    await type(renderer, "ail water");

    for (const [key, title, weight] of [
      [`bot:${chat.botId}`, name, FONTS.medium],
      [`task:${chat.key}`, label, FONTS.strong],
    ] as const) {
      const row = one(renderer, `search-option-${key}`);
      expect(row.props.accessibilityRole).toBe("button");
      expect(row.props.accessibilityLabel).toContain(title);
      expect(row.findAll((node) => isHost(node) && node.props.accessible)).toHaveLength(0);
      const words = row.findAll(
        (node) => String(node.type) === "Text" && node.props.numberOfLines === 1,
      );
      expect(words.map(textOf)).toEqual(title.split(" "));
      for (const word of words) expect(word.props.ellipsizeMode).toBe("tail");
      const marks = row.findAll(
        (node) =>
          String(node.type) === "Text" &&
          Object.assign({}, ...node.props.style).fontFamily === weight,
      );
      expect(marks.map(textOf)).toEqual(["ail", "Water"]);
    }
  });

  it("Bots asks the engine nothing, and shows only bots", async () => {
    const { renderer, searches } = await searchOn();
    await act(async () =>
      renderer.root.findByType("Picker" as never).props.onSelectionChange("bots"),
    );
    await type(renderer, "o");
    await act(() => sleep(PAUSE_MS + 50));
    expect(searches()).toEqual([]);
    expect(startsWith(renderer, "search-group-").map((node) => node.props.testID)).toEqual([
      "search-group-bots",
    ]);
  });

  it("draws no credential the phone holds, in a snippet or anywhere else", async () => {
    const { renderer } = await searchOn(`My token is ${SECRET}`);
    await type(renderer, "token");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, "search-group-messages").length === 1);
    const drawn = JSON.stringify(renderer.toJSON());
    expect(drawn.includes(SECRET)).toBe(false);
    expect(drawn.includes(REDACTED)).toBe(true);
  });
});
