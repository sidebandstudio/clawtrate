// What a task's chat on iPhone shows while your message is on its way to the engine (#54), rendered
// over a real engine in this process whose frames to the phone the test holds and lets go
// (fixtures/engine-chat.ts): the bubble at once, replaced by the engine's message with no second
// copy; a refusal gives the words, files and links back ahead of a newer draft; a lost answer gives
// nothing back, and the message is in its chat once, a new task's too; a steer, a queued
// send and a held one in their places; and a closed task's row back when it opens again. A task
// with no messages opens on its empty chat before its record comes, and one touched in its bot's
// list opens on its messages, read as the row was touched. The "Sending" line is in
// status-line.test.ts. Every name and text is invented.

import { toBase64 } from "@clawtrate/core";
import { RETRY_FIRST_MS } from "@clawtrate/engine-client";
import { impactAsync, notificationAsync } from "expo-haptics";
import { act, createElement, type ReactElement } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { stubAnimationFrames } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connected, peer, stamp } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createAttached } from "../src/attached.ts";
import { ProfileTasks } from "../src/components/ProfileTasks.tsx";
import { draftKey } from "../src/drafts.ts";
import { linkedOn } from "../src/engine.ts";
import type { Picked, Pickers } from "../src/host/pickers.ts";
import { SEND_MENU_WORDS } from "../src/presentation/send-menu.ts";
import type { Runtime } from "../src/runtime.ts";
import {
  chatScreen,
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { addQuote, quotesAt } from "../../../packages/ui/src/quotes.ts";
import { until } from "./fixtures/waits.ts";

type Sheet = { options: { options: string[]; message?: string }; choose: (index: number) => void };
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  state: "active",
  listeners: new Set<(state: string) => void>(),
}));

const appGoes = (state: string) =>
  act(async () => {
    native.state = state;
    for (const listener of native.listeners) listener(state);
  });

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: {
      get currentState() {
        return native.state;
      },
      addEventListener: (_: string, listener: (state: string) => void) => {
        native.listeners.add(listener);
        return { remove: () => native.listeners.delete(listener) };
      },
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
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
vi.mock("../src/components/Markdown.tsx", () => ({
  Markdown: "Markdown",
  QuestionText: ({ text }: { text: string }) => text,
}));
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

beforeEach(() => {
  native.sheets = [];
  native.state = "active";
  vi.mocked(impactAsync).mockClear();
  vi.mocked(notificationAsync).mockClear();
  stubAnimationFrames();
});

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? { scrollTo: () => {}, scrollToEnd: () => {} }
    : element.type === "TextInput"
      ? { focus: () => {} }
      : { measureInWindow: (done: (...at: number[]) => void) => done(0, 300, 390, 48) };

const NEXT = "Check the gutters";
const NOTES = Uint8Array.from("Gutter notes\n", (char) => char.charCodeAt(0));
type Frame = Record<string, unknown>;
const isResult = (frame: Frame) => frame.t === "result";
const isEvents = (frame: Frame) => frame.t === "task.events";
/** The engine's answers and its task events. */
const answersAndEvents = (frame: Frame) => isResult(frame) || isEvents(frame);

/** The task's chat drawn over an engine whose agent plays `turns`, one for each message. */
async function drawn(turns: (readonly ScriptStep[])[], options?: Parameters<typeof engineChat>[1]) {
  const chat = await engineChat(turns, options);
  const pickers = {
    next: {
      status: "picked",
      files: [
        {
          uri: "file:///cache/notes.txt",
          name: "notes.txt",
          mimeType: "text/plain",
          bytes: NOTES.length,
        },
      ],
    } as Picked,
    files: async () => pickers.next,
    photos: async (): Promise<Picked> => ({ status: "cancelled" }),
    camera: async (): Promise<Picked> => ({ status: "cancelled" }),
    read: async () => toBase64(NOTES),
    write: async () => "file:///cache/Edited/notes",
    remove: () => {},
    sweep: () => {},
  };
  // The phone's client makes a chip's links from its own list (`engine.ts`).
  const client = Object.assign(chat.me.client, {
    linkTasks: (keys: readonly string[]) => linkedOn(chat.me.client, keys),
  });
  const runtime = chat.runtime({
    client: client as unknown as Runtime["client"],
    pickers: pickers as unknown as Pickers,
    attached: createAttached(chat.files, pickers),
  });
  const renderer = await drawOver(chat, chatScreen(chat), { runtime, createNodeMock });
  const transcript = () => chat.me.client.state.transcripts[chat.key]!;
  const draft = () => draftKey(chat.me.client.state.connection, chat.key);
  /** Words typed in the field and sent with Send. */
  const send = async (words: string) => {
    await act(async () => one(renderer, "composer-field").props.onChangeText(words));
    await press(one(renderer, "send"));
  };
  return { chat, renderer, runtime, transcript, draft, send };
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
const settle = (check: () => boolean) => act(() => until(check));
/** Your messages in the chat with these words, as drawn. */
const shown = (renderer: ReactTestRenderer, text: string) =>
  all(renderer, "turn-user").filter((node) => textOf(node).includes(text)).length;
/** The order of your messages, the bot's, the rows on their way and the line down the chat. */
const order = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["turn-user", "turn-bot", "outgoing", "running"].includes(node.props.testID as string),
    )
    .map((node) => node.props.testID as string);
/** The ids of every `message.send` this client sent, on every connection. */
const sendIds = (chat: EngineChat) =>
  chat.me.sockets.flatMap(({ sent }) => sent.filter((frame) => frame.kind === "message.send"));

/** The answer to the command waiting now is lost, with the client reconnecting. */
async function answerLost(chat: EngineChat) {
  await settle(() => chat.held.waiting().some(isResult));
  chat.held.drop();
  chat.me.sockets.at(-1)!.socket.terminate();
  await settle(() => chat.me.client.state.connection.status === "reconnecting");
}

/** After a lost answer: the client reconnects with nothing held, and the task loads again. */
async function reconnected(chat: EngineChat) {
  await act(() => chat.held.release());
  await act(async () => chat.me.clock.advance(2 * RETRY_FIRST_MS));
  await settle(() => chat.me.client.state.connection.status === "connected");
}

describe("a task's chat as it opens on the engine", () => {
  it.each([false, true])(
    "F-022 #6366: a reply under Control Center stays unread until the chat returns (marked on another device: %s)",
    async (marked) => {
      const pace = paced();
      const { chat, renderer, send } = await drawn([[PAUSE, { type: "say", pieces: ["Clear."] }]], {
        agent: { clock: pace.clock },
      });
      await send(NEXT);
      await settle(() => chat.task().status === "running");
      await act(async () => one(renderer, "composer-field").props.onChangeText("Next draft"));
      await appGoes("inactive");
      // The engine has processed every frame from this phone before the reply arrives.
      await chat.me.client.read("devices.list", {});
      await act(() => pace.next());
      await settle(() => chat.task().status === "done");
      expect(chat.sent("task.mark")).toEqual([]);
      expect(chat.task().unread).toBe(true);
      if (marked) {
        const other = await peer(chat.address);
        await connected(other.client);
        for (const unread of [false, true])
          await other.apply({
            type: "markTask",
            key: chat.key,
            unread,
            opened: false,
            stamp: stamp(other.client),
          });
        await settle(() => chat.task().unreadMarker != null);
      }
      await appGoes("active");
      if (!marked) await settle(() => chat.task().unread === false);
      expect(chat.task().unread).toBe(marked);
      expect(chat.sent("task.mark")).toHaveLength(marked ? 0 : 1);
      expect(chat.sent("task.unseen")).toEqual([
        { taskId: chat.key, unseen: true },
        { taskId: chat.key, unseen: false },
      ]);
      expect(chat.me.sockets).toHaveLength(1);
      expect(chat.me.sockets[0]!.sent).not.toContainEqual(
        expect.objectContaining({ t: "unfollow", taskId: chat.key }),
      );
      expect(one(renderer, "composer-field").props.value).toBe("Next draft");
    },
  );

  it("#3220: a task the engine lists with no messages opens on its empty chat, with no loading view before its record comes", async () => {
    const chat = await engineChat([[]]);
    await chat.session.apply({ type: "closeSession", key: chat.key });
    chat.held.hold((frame) => frame.t === "task.snapshot");
    const renderer = await drawOver(chat, chatScreen(chat), { createNodeMock });
    await settle(() => chat.held.waiting().length === 1);
    expect(all(renderer, "chat-loading")).toHaveLength(0);
    expect(textOf(one(renderer, "chat-empty"))).toContain("Nothing here yet");
    await act(() => chat.held.release());
    await settle(() => chat.me.client.state.transcripts[chat.key]?.status === "ready");
    expect(textOf(one(renderer, "chat-empty"))).toContain("Nothing here yet");
  });

  it("#3220: a task touched in its bot's list is read before its chat opens, so the chat slides in on its messages, not a loading view", async () => {
    const chat = await engineChat([[{ type: "say", pieces: ["The gutters are clear."] }]]);
    await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: NEXT,
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => (chat.me.client.state.transcripts[chat.key]?.items.length ?? 0) >= 2);
    await chat.session.apply({ type: "closeSession", key: chat.key });
    const list = await drawOver(chat, (state) =>
      createElement(ProfileTasks, {
        bot: chat.bot(),
        state,
        seen: {},
        now: 0,
        onOpen: () => {},
        onAll: () => {},
      }),
    );
    await act(async () =>
      one(list, `profile-task-${chat.key}`).props.onPressIn({ nativeEvent: {} }),
    );
    await settle(() => chat.me.client.state.transcripts[chat.key]?.status === "ready");
    // Touched, not opened: a reply there still counts as unread (#4268).
    expect(chat.sent("task.unseen").at(-1)).toEqual({ taskId: chat.key, unseen: true });
    // The chat's own read never comes: what it draws first is what the touch read.
    chat.held.hold((frame) => frame.t === "task.snapshot");
    const renderer = await drawOver(chat, chatScreen(chat), { createNodeMock });
    expect(all(renderer, "chat-loading")).toHaveLength(0);
    expect(shown(renderer, NEXT)).toBe(1);
    expect(all(renderer, "turn-bot")).toHaveLength(1);
  });
});

describe("your message on its way to the engine", () => {
  it.each(["its event first", "its answer first", "a reconnect's snapshot"] as const)(
    "F-081: shows at once and is replaced by the engine's message, one copy, with %s",
    async (how) => {
      let whole = false;
      const { chat, renderer, transcript, send } = await drawn([[]]);
      // Read again whole after the reconnect, so the engine's message comes in its snapshot.
      chat.held.rewrite = (frame) => {
        if (whole && frame.t === "follow" && frame.stream === "task") delete frame.after;
      };
      chat.held.hold(answersAndEvents);
      await send(NEXT);
      await settle(() => chat.held.waiting().some(isResult));
      expect(impactAsync).toHaveBeenCalledExactlyOnceWith("light");
      expect(one(renderer, "outgoing-waiting").props.accessibilityLabel).toBe(`${NEXT}, Sending`);
      expect(shown(renderer, NEXT)).toBe(0);
      if (how === "its event first") {
        await act(() => chat.held.let(isEvents));
        await settle(() => shown(renderer, NEXT) === 1);
        expect(all(renderer, "outgoing")).toHaveLength(0);
      } else if (how === "its answer first") {
        await act(() => chat.held.let(isResult));
        // The answer names the message: the row stays until the chat has it.
        expect(all(renderer, "outgoing")).toHaveLength(1);
        expect(shown(renderer, NEXT)).toBe(0);
      } else {
        chat.held.drop();
        chat.held.hold(isResult);
        whole = true;
        chat.me.sockets.at(-1)!.socket.terminate();
        await settle(() => chat.me.client.state.connection.status === "reconnecting");
        await act(async () => chat.me.clock.advance(RETRY_FIRST_MS));
        await settle(() => shown(renderer, NEXT) === 1);
        expect(all(renderer, "outgoing")).toHaveLength(0);
      }
      await act(() => chat.held.release());
      await settle(() => transcript().outbox.length === 0 && shown(renderer, NEXT) === 1);
      expect(all(renderer, "outgoing")).toHaveLength(0);
      const persons = chat.me.client.record(chat.key)!.messages.filter((m) => m.role === "person");
      expect(persons.map((message) => message.text)).toEqual([NEXT]);
      expect(impactAsync).toHaveBeenCalledTimes(1);
      expect(notificationAsync).not.toHaveBeenCalled();
      // Sent again after the reconnect only under its own id.
      expect(new Set(sendIds(chat).map((frame) => frame.id)).size).toBe(1);
    },
  );

  it("refused, gives the words, files and links back ahead of a draft typed since", async () => {
    const { chat, renderer, runtime, draft, send } = await drawn([[]]);
    const { key: other } = await act(() =>
      chat.session.apply({
        type: "newTask",
        botId: chat.botId,
        label: "Roof",
      }),
    );
    await act(async () => runtime.drafts.set(draft(), "", null, [other]));
    await act(async () =>
      one(renderer, "attach").props.onChoose({ nativeEvent: { id: "attach:files", offer: 0 } }),
    );
    await settle(() => all(renderer, "attached-file").length === 1);
    // The engine refuses it: the task it names is no task of its own.
    chat.held.rewrite = (frame) => {
      if (frame.kind === "message.send") (frame.payload as { taskId: string }).taskId = "gone";
    };
    chat.held.hold(isResult);
    await send(NEXT);
    await settle(() => chat.held.waiting().some(isResult));
    expect(all(renderer, "attached-file")).toHaveLength(0);
    expect(runtime.drafts.taskKeys(draft())).toEqual([]);
    expect(notificationAsync).not.toHaveBeenCalled();
    await act(async () => one(renderer, "composer-field").props.onChangeText("And the drains"));
    await act(() => chat.held.release());
    await settle(() => all(renderer, "composer-notice").length === 1);
    expect(one(renderer, "composer-field").props.value).toBe(`${NEXT}\nAnd the drains`);
    expect(all(renderer, "attached-file")).toHaveLength(1);
    expect(runtime.drafts.taskKeys(draft())).toEqual([other]);
    expect(impactAsync).toHaveBeenCalledExactlyOnceWith("light");
    expect(notificationAsync).toHaveBeenCalledExactlyOnceWith("error");
    expect(all(renderer, "outgoing")).toHaveLength(0);
  });

  async function takenBack() {
    const pace = paced();
    const screen = await drawn([[PAUSE], [], []], {
      agent: { clock: pace.clock },
    });
    const { chat, runtime, draft } = screen;
    const { session, key } = chat;
    await act(() =>
      session.apply({
        type: "sendMessage",
        key,
        text: "Plan Saturday",
        mode: "auto",
        attachmentIds: [],
      }),
    );
    await settle(() => chat.task().status === "running");
    const file = chat.files.add(
      { fileName: "notes.txt", mimeType: "text/plain" },
      NOTES.length,
      () => toBase64(NOTES),
    ).id;
    const { messageId } = await act(() =>
      session.apply({
        type: "sendMessage",
        key,
        text: "Read these",
        mode: "queue",
        attachmentIds: [file],
      }),
    );
    await settle(() => !!chat.me.client.record(key)?.messages.some((m) => m.id === messageId));
    const back = await act(() => session.apply({ type: "takeBackMessage", key, messageId }));
    const kept = back.attachments[0]!.id;
    await act(async () => runtime.attached.putBack(draft(), back.attachments));
    await act(() => pace.next());
    await settle(() => chat.task().status !== "running");
    return { ...screen, kept };
  }

  it("#6319: a file the engine kept from a message taken back is in the box as a file, and goes with the next message under the engine's id", async () => {
    const { chat, renderer, kept, send } = await takenBack();
    // No copy of it is here to preview.
    expect(textOf(one(renderer, "attached-file"))).toContain("notes.txt");
    expect(one(renderer, "attached-file").findAll((node) => "source" in node.props)).toEqual([]);
    await send(NEXT);
    await settle(() => chat.sent("message.send").length === 3);
    expect(chat.sent("message.send").at(-1)).toMatchObject({ text: NEXT, files: [kept] });
    await settle(() => all(renderer, "outgoing").length === 0);
    const sent = chat.me.client.record(chat.key)!.messages.find((m) => m.text === NEXT)!;
    expect(sent.files.map((each) => each.name)).toEqual(["notes.txt"]);
    expect(all(renderer, "attached-file")).toHaveLength(0);
  });

  it.each([true, false])(
    "#8326: a missing file taken back leaves a new file of the same name ready to retry (engine keeps uploads: %s)",
    async (keeps) => {
      const { chat, renderer, runtime, draft, kept, send } = await takenBack();
      await act(() => chat.me.client.call("file.drop", { fileId: kept }));
      if (!keeps)
        chat.held.rewrite = (frame) => {
          if (frame.kind === "file.keep") frame.kind = "file.keep.unknown";
        };
      await act(async () =>
        one(renderer, "attach").props.onChoose({ nativeEvent: { id: "attach:files", offer: 0 } }),
      );
      await settle(() => all(renderer, "attached-file").length === 2);
      await send(NEXT);
      await settle(() => all(renderer, "composer-notice").length === 1);
      expect(textOf(one(renderer, "attached-refused"))).toContain("Wasn't kept. Add it again.");
      const [old, added] = runtime.attached.get(draft());
      expect(old?.gone).toBe(true);
      const uploaded = (chat.sent("message.send").at(-1) as { files: string[] }).files[1];
      if (keeps) expect(added).toMatchObject({ uri: "", engine: { id: uploaded } });
      else expect(added?.uri).toBe("file:///cache/notes.txt");
      const puts = chat.sent("file.put.begin").length;
      await press(one(renderer, "send"));
      await settle(() => !!chat.me.client.record(chat.key)?.messages.some((m) => m.text === NEXT));
      const sent = chat.me.client.record(chat.key)!.messages.find((m) => m.text === NEXT)!;
      expect(sent.files.map((file) => file.name)).toEqual(["notes.txt"]);
      if (keeps) expect(sent.files[0]!.id).toBe(uploaded);
      expect(chat.sent("file.put.begin")).toHaveLength(puts + (keeps ? 0 : 1));
    },
  );

  it("whose answer is lost, keeps its row while it waits for the connection, and is in the chat once, with nothing given back", async () => {
    const { chat, renderer, runtime, transcript, draft, send } = await drawn([[]]);
    chat.held.hold(answersAndEvents);
    await send(NEXT);
    await answerLost(chat);
    await settle(() => transcript().outbox[0]?.carried === "waiting");
    expect(all(renderer, "outgoing")).toHaveLength(1);
    expect(textOf(one(renderer, "outgoing-caption"))).toBe("Sends when reconnected");
    expect(runtime.drafts.get(draft())).toBe("");

    await reconnected(chat);
    await settle(() => transcript().outbox.length === 0 && shown(renderer, NEXT) === 1);
    expect(one(renderer, "composer-field").props.value).toBe("");
    expect(all(renderer, "composer-notice")).toHaveLength(0);
    // The engine had taken it: it is found in the chat, and not sent again.
    expect(sendIds(chat)).toHaveLength(1);
  });

  it.each([
    ["a steer, after the reply it joins", true, ["turn-user", "turn-bot", "outgoing", "running"]],
    ["a queued send, after the reply", false, ["turn-user", "turn-bot", "outgoing", "running"]],
  ] as const)("F-081: %s, in its place, with no Sending line", async (_, canSteer, places) => {
    const pace = paced();
    const { chat, renderer, transcript, send } = await drawn(
      [[{ type: "say", pieces: ["Looking at them."] }, PAUSE], []],
      { agent: { clock: pace.clock, capabilities: { canSteer } } },
    );
    await act(() =>
      chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text: "Clean the gutters",
        mode: "auto",
        attachmentIds: [],
      }),
    );
    await settle(() => all(renderer, "turn-bot").length === 1);
    chat.held.hold(answersAndEvents);
    await send(NEXT);
    await settle(() => transcript().outbox.length === 1);
    expect(transcript().outbox[0]!.mode).toBe(canSteer ? "steer" : "queue");
    expect(order(renderer)).toEqual(places);
    expect(textOf(one(renderer, "running-text"))).not.toBe("Sending");
    await act(() => chat.held.release());
    await act(() => pace.next());
  });

  it("F-081: held while a question waits, where held messages show", async () => {
    const { chat, renderer, transcript } = await drawn([
      [{ type: "ask", id: "bed", kind: "question", prompt: "Which bed?" }],
      [],
    ]);
    await act(() =>
      chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text: "Plant the seeds",
        mode: "auto",
        attachmentIds: [],
      }),
    );
    await settle(() => all(renderer, "question-card").length === 1);
    chat.held.hold(answersAndEvents);
    // Sent from the session: a press of Send while the card waits answers it (F-067).
    const going = chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: NEXT,
      mode: "auto",
      attachmentIds: [],
    });
    await settle(() => transcript().outbox[0]?.status === "held");
    expect(textOf(one(renderer, "outgoing-caption"))).toBe("Held until you answer");
    expect(order(renderer).at(-1)).toBe("outgoing");
    expect(textOf(one(renderer, "running-text"))).not.toBe("Sending");
    await act(() => chat.held.release());
    await act(async () => {
      await going;
    });
    await settle(() =>
      chat.me.client.record(chat.key)!.messages.some((message) => message.text === NEXT),
    );
  });

  it("F-081: still on its way when its task closes, shows again as it opens, until the engine's message replaces it", async () => {
    const { chat, renderer, transcript, send } = await drawn([[]]);
    chat.held.hold((frame) => answersAndEvents(frame) || frame.t === "task.snapshot");
    await send(NEXT);
    await settle(() => all(renderer, "outgoing").length === 1);
    await act(async () => void (await chat.session.apply({ type: "closeSession", key: chat.key })));
    await act(async () => void (await chat.session.apply({ type: "openSession", key: chat.key })));
    await settle(() => transcript()?.outbox.length === 1);
    expect(one(renderer, "outgoing-waiting").props.accessibilityLabel).toBe(`${NEXT}, Sending`);
    await act(() => chat.held.release());
    await settle(() => transcript().outbox.length === 0 && shown(renderer, NEXT) === 1);
    expect(all(renderer, "outgoing")).toHaveLength(0);
  });

  it.each(["with a message of its own", "made with its message"] as const)(
    "F-282: Start as new task whose answer is lost starts one task, %s, with nothing given back and no notice",
    async (how) => {
      const { chat, renderer, runtime, draft } = await drawn([[]]);
      const alone = how === "with a message of its own";
      const before = chat.me.client.state.tasksByBot[chat.botId]!.length;
      // Made first, only the message's answer is lost; with a link, the one task.create's is.
      if (!alone) await act(async () => runtime.drafts.set(draft(), "", null, [chat.key]));
      const ids = () => new Set(sendIds(chat).map((frame) => frame.id));
      chat.held.hold((frame) =>
        alone
          ? isEvents(frame) || (isResult(frame) && ids().has(frame.id as string))
          : isResult(frame),
      );
      await act(async () => one(renderer, "composer-field").props.onChangeText(NEXT));
      await act(async () => one(renderer, "send").props.onLongPress({ nativeEvent: {} }));
      const sheet = native.sheets.at(-1)!;
      await act(async () => sheet.choose(sheet.options.options.indexOf(SEND_MENU_WORDS.newTask)));
      await answerLost(chat);
      await reconnected(chat);
      const tasks = () => chat.me.client.state.tasksByBot[chat.botId]!;
      await settle(() => tasks().length === before + 1);
      const first = () =>
        chat.me.sockets.flatMap(({ sent }) =>
          sent.filter(
            (frame) =>
              frame.kind === (alone ? "message.send" : "task.create") &&
              (frame.payload as { text?: string }).text?.includes(NEXT),
          ),
        );
      // With no chat to look in, the task.create goes again under its id: the engine runs it once.
      await settle(() => first().length === (alone ? 1 : 2));
      expect(new Set(first().map((frame) => frame.id)).size).toBe(1);
      // The client looks for idle on its own clock, and the test's moves only when told.
      let idle = false;
      void chat.me.client.idle().then(() => (idle = true));
      await settle(() => (chat.me.clock.advance(0), idle));
      expect(tasks()).toHaveLength(before + 1);
      expect(all(renderer, "composer-notice")).toHaveLength(0);
      expect(one(renderer, "composer-field").props.value).toBe("");
      expect(runtime.drafts.taskKeys(draft())).toEqual([]);
    },
  );
});

const SAID = "Clean the north gutter first.";

/** A chat with one reply, a passage of it quoted in the box as Quote puts it there. */
async function quotedChat(busy: boolean) {
  const pace = paced();
  const d = await drawn([[{ type: "say", pieces: [SAID] }], busy ? [PAUSE] : [], [], []], {
    agent: { clock: pace.clock, capabilities: { canSteer: false } },
  });
  const { chat, renderer, send } = d;
  await send("Which gutter?");
  await settle(() => all(renderer, "turn-bot").length === 1 && chat.task().status !== "running");
  if (busy) {
    await send("Start then");
    await settle(() => chat.task().status === "running");
  }
  const reply = chat.me.client.record(chat.key)!.messages.find((m) => m.role === "bot")!;
  const place = { gatewayId: chat.me.client.state.connection.gatewayId, taskKey: chat.key };
  await act(
    async () =>
      void addQuote(place, {
        title: "Ada",
        where: null,
        text: "north gutter",
        cut: false,
        reply: { messageId: reply.id, at: SAID.indexOf("north gutter"), comment: "" },
      }),
  );
  expect(all(renderer, "composer-quote")).toHaveLength(1);
  return { ...d, pace, place };
}

describe("a quote in the box", () => {
  it("#9368: Edit on a waiting message with a quote gives back its words and its quote", async () => {
    const { chat, renderer, send, place, pace } = await quotedChat(true);
    await send("What does this mean?");
    await settle(() => all(renderer, "outgoing-takeBackMessage").length === 1);
    expect(chat.sent("message.send").at(-1)).toMatchObject({ quotes: [{ text: "north gutter" }] });
    expect(quotesAt(place)).toHaveLength(0);
    await press(one(renderer, "outgoing-takeBackMessage"));
    await settle(() => one(renderer, "composer-field").props.value !== "");
    expect(all(renderer, "outgoing-note")).toHaveLength(0);
    expect(one(renderer, "composer-field").props.value).toBe("What does this mean?");
    expect(quotesAt(place).map(({ text }) => text)).toEqual(["north gutter"]);
    await settle(() => all(renderer, "outgoing-takeBackMessage").length === 0);
    await act(() => pace.next());
  });

  it("#9368: with a quote, Send's menu leaves out Start as new task and says why", async () => {
    const { renderer } = await quotedChat(false);
    await act(async () =>
      one(renderer, "composer-field").props.onChangeText("What does this mean?"),
    );
    await act(async () => one(renderer, "send").props.onLongPress({ nativeEvent: {} }));
    const { options } = native.sheets.at(-1)!;
    expect(options.options).not.toContain(SEND_MENU_WORDS.newTask);
    expect(options.message).toBe(SEND_MENU_WORDS.noQuotes);
  });
});
