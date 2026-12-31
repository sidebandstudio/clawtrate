// A chat open on iPhone that another device settles or deletes (#8479), rendered: the real chat
// over a real engine in this process (fixtures/engine-chat.ts), and a second device on it. With
// anything unsent it stays, and says what happened. Every name and text is invented.

import { reviewOf, type ClawtrateState } from "@clawtrate/core";
import { RETRY_FIRST_MS } from "@clawtrate/engine-client";
import { act, createElement } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";
import { connected, peer, stamp } from "../../../packages/engine-client/test/engine.ts";
import { quotesAt, bringBack } from "../../../packages/ui/src/quotes.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { useHeldChats } from "../src/held-chats.ts";
import { useLeftWords } from "../src/left-words.ts";
import { questionKey } from "../src/question-drafts.ts";
import { useRuntime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { HeldChat } from "../src/screens/DeletedChat.tsx";
import { drawOver, engineChat, type EngineChat, type ScriptStep } from "./fixtures/engine-chat.ts";
import { waitForScreen as wait } from "./fixtures/render.ts";
import { memoryStorage, sleep } from "./fixtures/waits.ts";

const native = vi.hoisted(() => ({
  announced: [] as string[],
  copied: [] as string[],
  fontScale: 1,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./swipe-back-native.ts")).swipeBackNative();
  return {
    ...motion,
    Alert: { alert: () => {} },
    View: "View",
    Text: "Text",
    Image: "Image",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Switch: "Switch",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: {
      addListener: () => ({ remove: () => {} }),
      metrics: () => undefined,
      isVisible: () => false,
      dismiss: () => {},
    },
    useWindowDimensions: () => ({
      ...{ width: 390, height: 844, scale: 3 },
      fontScale: native.fontScale,
    }),
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => void native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
    return true;
  },
}));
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
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const WORDS = "A long message about the garden plan";

beforeEach(() => {
  native.announced = [];
  native.copied = [];
  native.fontScale = 1;
});

type Seen = { shown: boolean; left: string | null; backs: number };

/** The chat as the app keeps it on the screen, and Home once it isn't there. */
function Phone({ state, chat, seen }: { state: ClawtrateState; chat: EngineChat; seen: Seen }) {
  const runtime = useRuntime();
  const { lists, held } = useHeldChats(runtime, state, () =>
    seen.shown ? [{ botId: chat.botId, key: chat.key }] : [],
  );
  const bot = lists.bots.find((each) => each.id === chat.botId);
  const task = lists.tasksByBot[chat.botId]?.find((each) => each.key === chat.key);
  const shown = seen.shown && bot && task;
  if (!shown) seen.shown = false;
  seen.left = useLeftWords(runtime, state, !shown).place?.taskKey ?? null;
  if (!shown) return null;
  const screen = { state, onBack: () => void (seen.backs += 1), backLabel: "Back", covered: false };
  return createElement(HeldChat, {
    ...screen,
    taskKey: task.key,
    held: held.get(task.key) ?? null,
    children: (gone) =>
      createElement(Chat, { ...screen, bot, task, gone, now: 0, onRead: () => {} }),
  });
}

/** The chat open on the phone, and a Mac on the same engine. */
async function opened(turns: ScriptStep[][] = []) {
  const chat = await engineChat(turns);
  const mac = await peer(chat.address);
  await connected(mac.client);
  const gatewayId = chat.me.client.state.connection.gatewayId!;
  const runtime = chat.runtime({ drafts: createDrafts(memoryStorage(), chat.me.client.store) });
  const box = draftKey({ gatewayId, target: 0 }, chat.key);
  const seen: Seen = { shown: true, left: null, backs: 0 };
  const renderer = await drawOver(chat, (state) => createElement(Phone, { state, chat, seen }), {
    runtime,
  });
  const send = (text: string) =>
    chat.session.apply({
      ...{ type: "sendMessage", key: chat.key, text, mode: "auto", attachmentIds: [] },
    });
  return {
    ...{ chat, mac, gatewayId, runtime, box, seen, renderer, send },
    settle: () =>
      mac.apply({ type: "archiveTask", key: chat.key, stop: true, stamp: stamp(mac.client) }),
    remove: () => mac.apply({ type: "deleteTask", key: chat.key, stamp: stamp(mac.client) }),
    away: async () => {
      await wait(
        () => !chat.me.client.state.tasksByBot[chat.botId]?.some(({ key }) => key === chat.key),
      );
      // The news may be here before the wait began: the screen draws it first.
      await act(async () => {});
    },
  };
}

const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const type = (renderer: ReactTestRenderer, text: string) =>
  act(async () => one(renderer, "composer-field").props.onChangeText(text));

it("#8479: a chat settled on the Mac keeps its words, and sends them once Reopen puts it back", async () => {
  const { chat, renderer, settle } = await opened([[{ type: "say", pieces: ["Noted."] }]]);
  await type(renderer, WORDS);
  await settle();
  await wait(() => all(renderer, "settled-elsewhere").length === 1);
  const line = "This chat was settled on another device. Reopen this chat to send your message.";
  expect(textOf(one(renderer, "settled-elsewhere"))).toContain(line);
  expect(native.announced).toContain(line);
  expect(one(renderer, "composer-field").props.value).toBe(WORDS);

  await press(one(renderer, "send"));
  await act(() => sleep(50));
  expect(chat.sent("message.send")).toEqual([]);

  const reopen = one(renderer, "settled-reopen");
  expect(Object.assign({}, ...[reopen.props.style({ pressed: false })].flat(9)).minHeight).toBe(44);
  await press(reopen);
  await wait(() => all(renderer, "settled-elsewhere").length === 0);
  expect(native.announced).toContain("Reopened Disk space.");
  await wait(() => chat.sent("message.send").length === 1);
});

const styleOf = (node: ReactTestInstance) => Object.assign({}, ...[node.props.style].flat(9));

it("#8743: at the largest text sizes Reopen stands under its line, and what is over the message box scrolls before the box or Send leaves the screen", async () => {
  for (const large of [false, true]) {
    native.fontScale = large ? 3.12 : 1;
    const { renderer, settle } = await opened();
    await type(renderer, WORDS);
    const fieldMost = () => styleOf(one(renderer, "composer-field")).maxHeight as number;
    const before = fieldMost();
    await settle();
    await wait(() => all(renderer, "settled-reopen").length === 1);
    // The box gives the line room for its words.
    expect(fieldMost() < before).toBe(large);
    const line = one(renderer, "settled-elsewhere");
    expect(styleOf(line).flexDirection).toBe(large ? "column" : "row");
    if (!large) continue;
    expect(styleOf(line).flexShrink).toBe(1);
    expect(styleOf(one(renderer, "settled-elsewhere-words"))).toEqual({
      flexGrow: 0,
      flexShrink: 1,
    });
    expect(styleOf(one(renderer, "composer-above"))).toMatchObject({ flexGrow: 0, flexShrink: 1 });
    // From the box's line up to the foot, each may be made smaller by the one around it.
    const foot = renderer.root.find((node) => (node.type as unknown) === "KeyboardStickyView");
    for (let at = line.parent!; at !== foot; at = at.parent!)
      if (typeof at.type === "string") expect(styleOf(at).flexShrink).toBe(1);
    const box = one(renderer, "composer");
    expect(styleOf(box).flexShrink ?? 0).toBe(0);
    expect(styleOf(foot).maxHeight).toBeUndefined();
  }
});

it("#8743: what is over the message box leaves a line of the chat to read, but never at the cost of the box, Send or Reopen", async () => {
  for (const fontScale of [1, 3.12]) {
    native.fontScale = fontScale;
    const { renderer, settle } = await opened();
    await type(renderer, WORDS);
    await settle();
    await wait(() => all(renderer, "settled-reopen").length === 1);
    const laid = (node: ReactTestInstance, height: number) =>
      act(async () => node.props.onLayout({ nativeEvent: { layout: { height } } }));
    const list = all(renderer, "transcript")[0]!;
    const foot = renderer.root.find((node) => (node.type as unknown) === "KeyboardStickyView");
    const most = () => styleOf(foot).maxHeight as number;
    const line = one(renderer, "settled-elsewhere");
    let button = one(renderer, "settled-reopen");
    while (!button.props.onLayout) button = button.parent!;
    // Beside the words the whole line stands; under them only the button does, and its padding.
    const fixed = 60 + 8 + (fontScale === 1 ? 50 : 50 + 24);
    await laid(one(renderer, "composer"), 60);
    await laid(fontScale === 1 ? line : button, 50);
    await laid(list, 500);
    await laid(foot, 100);
    const room = most() + Math.max(44, 24 * fontScale);
    expect(room).toBeLessThanOrEqual(600);
    // The keyboard and a large text leave less: the chat's line goes first, never the box.
    await laid(list, 500 - (room - fixed) + 10);
    expect(most()).toBeCloseTo(fixed);
    await laid(list, 500 - (room - fixed) - 10);
    expect(most()).toBeCloseTo(fixed - 10);
  }
});

it("#8744: Send says at once why it waits in a chat that just left the list", async () => {
  const { renderer, runtime, settle, away } = await opened();
  const { send } = runtime;
  runtime.send = ((command) =>
    command.type === "listArchived" ? new Promise(() => {}) : send(command)) as typeof send;
  await type(renderer, WORDS);
  await settle();
  await away();
  expect(all(renderer, "settled-elsewhere")).toHaveLength(0);
  await press(one(renderer, "send"));
  const why = "This chat isn’t in the list any more. Sending waits until it’s clear why.";
  expect(textOf(renderer.root).split(why)).toHaveLength(2);
  expect(native.announced.filter((words) => words === why)).toHaveLength(1);
});

it("#8744: Send in a chat whose fate isn't known, or that was settled, says why it waits once", async () => {
  for (const settled of [false, true]) {
    const { renderer, runtime, settle } = await opened();
    if (!settled) {
      const { send } = runtime;
      runtime.send = ((command) =>
        command.type === "listArchived" ? new Promise(() => {}) : send(command)) as typeof send;
    }
    await type(renderer, WORDS);
    await settle();
    await wait(() => all(renderer, "settled-elsewhere").length === 1);
    await press(one(renderer, "send"));
    expect(all(renderer, "composer-waits")).toHaveLength(0);
    const why = settled ? "to send your message" : "Sending waits until it’s clear why.";
    expect(textOf(renderer.root).split(why)).toHaveLength(2);
    expect(one(renderer, "composer-field").props.value).toBe(WORDS);
  }
});

it("#8479: a chat deleted on the Mac says so and keeps what was typed, to copy or discard", async () => {
  const { chat, renderer, remove, runtime, box, gatewayId, seen } = await opened();
  await type(renderer, WORDS);
  await act(async () => {
    bringBack(
      { gatewayId, taskKey: chat.key },
      [],
      [{ messageId: "m1", at: 0, text: "Two beds", comment: "Three?" } as never],
    );
    runtime.attached.add(box, [
      { uri: "file:///notes.txt", name: "notes.txt", mimeType: "text/plain", bytes: 4 },
    ]);
  });
  await remove();
  await wait(() => all(renderer, "deleted-chat").length > 0);
  const screen = textOf(renderer.root);
  for (const words of [
    "This chat was deleted on another device.",
    "Your unsent message is still here.",
    "Files you attached",
    "notes.txt",
  ])
    expect(screen).toContain(words);
  expect(native.announced).toContain("This chat was deleted on another device.");
  expect(all(renderer, "composer-field")).toHaveLength(0);

  await press(one(renderer, "unsent-copy"));
  expect(native.copied).toEqual([`> Two beds\n\nThree?\n\n${WORDS}`]);
  expect(runtime.drafts.get(box)).toBe(WORDS);

  await press(one(renderer, "unsent-discard"));
  expect(seen.backs).toBe(1);
  expect(runtime.drafts.get(box)).toBe("");
  expect(runtime.attached.get(box)).toEqual([]);
  expect(quotesAt({ gatewayId, taskKey: chat.key })).toEqual([]);
});

it("#8479: a chat with nothing unsent closes as it is deleted on the Mac", async () => {
  const { remove, seen } = await opened();
  await remove();
  await wait(() => !seen.shown);
});

it("#8479: a chat whose bot is deleted on the Mac names the bot, and is itself again once Undo brings it back", async () => {
  const { chat, mac, renderer } = await opened();
  await type(renderer, WORDS);
  const read = await mac.apply({ type: "readBotDelete", botId: chat.botId });
  await mac.apply({
    ...{ type: "deleteBot", botId: chat.botId, stamp: read.stamp, reviewed: reviewOf(read) },
    ...{ typed: read.confirm.text, deleteFiles: false },
  });
  await wait(() => all(renderer, "deleted-chat").length > 0);
  expect(textOf(renderer.root)).toContain(
    "Otto was deleted on another device, and this chat with it.",
  );
  expect(textOf(one(renderer, "unsent-words"))).toBe(WORDS);

  await mac.apply({ type: "restoreBot", botId: chat.botId, stamp: read.stamp });
  await wait(() => all(renderer, "deleted-chat").length === 0);
  expect(one(renderer, "composer-field").props.value).toBe(WORDS);
});

it("#8479: a private answer in a deleted chat is let go, never shown or copied, and an ordinary one is kept", async () => {
  for (const secret of [true, false]) {
    const { chat, renderer, remove, runtime, box, send } = await opened([
      [{ type: "ask", id: "q", kind: "question", prompt: "Which?", ...(secret && { secret }) }],
    ] as never);
    await act(() => send("Ask me"));
    const card = () => chat.me.client.state.transcripts[chat.key]?.questions[0];
    await wait(() => card()?.status === "pending");
    expect(card()!.questions.some((item) => item.secret === true)).toBe(secret);
    await act(async () => {
      runtime.drafts.set(box, "blue heron", null, [], {
        answer: card()!.id,
        aside: WORDS,
        ...(secret && { secret }),
      });
    });
    await act(() => remove());
    await wait(() => all(renderer, "deleted-chat").length > 0);
    const words = textOf(one(renderer, "unsent-words"));
    expect(words).toContain(WORDS);
    expect(textOf(renderer.root).includes("blue heron")).toBe(!secret);
    if (secret) expect(runtime.drafts.get(box)).toBe(WORDS);
    await press(one(renderer, "unsent-copy"));
    expect(native.copied.at(-1)).toBe(words);
  }
});

it("#8479: a private answer typed in a question card keeps a settled chat open", async () => {
  const { renderer, settle, runtime, box } = await opened();
  await act(async () =>
    runtime.drafts.questions.update(questionKey(box, "q"), (entry) => ({
      ...entry,
      choices: { q: { picked: [], own: "blue heron" } },
    })),
  );
  await settle();
  await wait(() => all(renderer, "settled-elsewhere").length === 1);
  expect(textOf(renderer.root)).not.toContain("blue heron");
});

it("#8479: a chat settled while the phone was away keeps its words, and is never said to be deleted", async () => {
  const { chat, renderer, settle } = await opened();
  await type(renderer, WORDS);
  const { store } = chat.me.client;
  await act(async () => chat.me.sockets.at(-1)!.socket.terminate());
  await wait(() => store.get().connection.status !== "connected");
  await settle();
  const said = () => {
    const words = textOf(renderer.root);
    expect(words).not.toContain("deleted");
    expect(one(renderer, "composer-field").props.value).toBe(WORDS);
    return words.includes("This chat was settled on another device.");
  };
  expect(said()).toBe(false);
  await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
  await wait(said);
  expect(store.get().connection.status).toBe("connected");
  await act(async () => chat.me.sockets.at(-1)!.socket.terminate());
  await wait(() => store.get().connection.status !== "connected");
  expect(said()).toBe(true);
});

it("#8479: words in a chat deleted while it wasn't open are offered, those of a settled one are not", async () => {
  for (const how of ["settle", "remove"] as const) {
    const { chat, renderer, runtime, box, seen, away, ...on } = await opened();
    seen.shown = false;
    await act(async () => runtime.drafts.set(box, WORDS));
    await on[how]();
    await away();
    await act(() => sleep(100));
    expect(renderer.toJSON()).toBeNull();
    expect(chat.commands.filter(({ type }) => type === "missingTasks").length).toBeGreaterThan(0);
    expect(seen.left).toBe(how === "remove" ? chat.key : null);
    await act(async () => runtime.drafts.set(box, ""));
    expect(seen.left).toBeNull();
  }
});

it("#8479: a settled chat's words are offered once the chat is deleted on the Mac", async () => {
  const { chat, runtime, box, seen, away, settle, remove } = await opened();
  seen.shown = false;
  await act(async () => runtime.drafts.set(box, WORDS));
  await settle();
  await away();
  await act(() => sleep(100));
  expect(seen.left).toBeNull();
  await remove();
  await wait(() => seen.left === chat.key);
});

it("#8479: a passage alone, with what was said about it, is offered once its chat is deleted", async () => {
  const { chat, gatewayId, seen, away, remove } = await opened();
  seen.shown = false;
  await act(async () => {
    bringBack(
      { gatewayId, taskKey: chat.key },
      [],
      [{ messageId: "m1", at: 0, text: "Two beds", comment: "Three?" } as never],
    );
  });
  await remove();
  await away();
  await wait(() => seen.left === chat.key);
});

it("#8479: what can't be shown, a link to a chat that is gone too, can still be discarded", async () => {
  const { renderer, runtime, box, seen, remove } = await opened();
  await type(renderer, WORDS);
  await remove();
  await wait(() => all(renderer, "deleted-chat").length > 0);
  await act(async () => runtime.drafts.set(box, "", null, ["gone-too"]));
  expect(all(renderer, "unsent-words")).toHaveLength(0);
  await press(one(renderer, "unsent-discard"));
  expect(seen.backs).toBe(1);
  expect(runtime.drafts.taskKeys(box)).toEqual([]);
});
