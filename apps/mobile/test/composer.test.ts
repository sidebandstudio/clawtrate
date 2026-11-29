// Writing and sending on iPhone (#54, #56), rendered: the real chat and its composer over the
// real core client and bridge session, against the in-memory gateway core's own tests use.
// React Native's components are host elements that keep their props, as in settings.test.ts;
// the parts that draw files, markdown, avatars and the strip are left out. The tests find a
// control as VoiceOver does, by its role and name, or by its test id as the Simulator checks do.

import {
  createBridgeSession,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY, openTask, sentTexts } from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import { createDrafts, DRAFTS_KEY, draftKey, type Drafts } from "../src/drafts.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { fieldMaxHeight } from "../src/presentation/composer.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { NewTask } from "../src/screens/NewTask.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as unknown[],
}));
const build = vi.hoisted(() => ({ READ_ONLY: false }));

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  KeyboardAvoidingView: "KeyboardAvoidingView",
  useWindowDimensions: () => native.window,
  AccessibilityInfo: {
    announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
    sendAccessibilityEvent: (node: unknown, event: string) => {
      if (event === "focus") native.focused.push(node);
    },
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", () => ({ StatusStrip: "StatusStrip" }));
vi.mock("../src/read-only.ts", () => build);
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A credential the gateway echoes back: it is never shown. */
const SECRET = "device-token-7f3a9c2e";
const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const OTHER: Task = { ...TASK, key: "agent:otto:backups", title: "Backups" };

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.focused = [];
  build.READ_ONLY = false;
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

/** The app's runtime over a client: its bridge session, its scrubbing, and drafts. */
function runtimeOf(client: ClawtrateClient, drafts: Drafts) {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const runtime = {
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: () => null,
    drafts,
  } as unknown as Runtime;
  return { runtime, commands };
}

/** The scroll view's and the field's native parts: what the chat asks of them. */
const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn() };
const input = { focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? input : null;

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  drafts: Drafts;
  created: string[];
  update: (screen: Screen) => Promise<void>;
};
type Screen = {
  task?: Task;
  newTask?: boolean;
  dark?: boolean;
  state?: (state: ClawtrateState) => ClawtrateState;
};

/** The chat of a task (or a new task's), drawn from the client's state as it changes. */
async function draw(
  client: ClawtrateClient,
  screen: Screen = {},
  drafts: Drafts = createDrafts(memoryStorage()),
): Promise<Drawn> {
  const { runtime, commands } = runtimeOf(client, drafts);
  const created: string[] = [];
  function Live({ task, newTask, state: shape }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state = shape ? shape(live) : live;
    return newTask
      ? createElement(NewTask, {
          state,
          bot: BOT,
          onBack: () => {},
          onCreated: (key: string) => void created.push(key),
        })
      : createElement(Chat, {
          state,
          bot: BOT,
          task: task ?? TASK,
          now: 0,
          onBack: () => {},
          onRead: () => {},
        });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light") },
        createElement(Live, each),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(screen), { createNodeMock });
  });
  return {
    renderer,
    commands,
    drafts,
    created,
    update: (next) => act(async () => renderer.update(tree(next))),
  };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

/** The host elements with this test id. */
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** The buttons VoiceOver reads with this name. */
const buttons = (drawn: Drawn, name: string) =>
  drawn.renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      node.props.accessibilityRole === "button" &&
      ((node.props.accessibilityLabel as string | undefined) ?? textOf(node)) === name,
  );
const field = (drawn: Drawn) => one(drawn, "composer-field");
const type = (drawn: Drawn, text: string) => act(async () => field(drawn).props.onChangeText(text));
const press = (node: ReactTestInstance) => act(async () => node.props.onPress());
/** Type a message and press Send. */
async function sendText(drawn: Drawn, text: string) {
  await type(drawn, text);
  await press(one(drawn, "send"));
}
/** Wait, outside React, for the client to reach a state; React draws it as the wait ends. */
const settle = (check: () => boolean) => act(() => until(check));
/** The messages the chat shows as yours, outbox and history, in order, with how each is drawn. */
const yours = (drawn: Drawn) =>
  drawn.renderer.root
    .findAll(
      (node) =>
        typeof node.type === "string" &&
        ["outgoing-waiting", "outgoing-accepted", "turn-user"].includes(node.props.testID),
    )
    .map((node) => `${node.props.testID as string}: ${textOf(node)}`);

/** A gateway's history row for a message this client sent under `key`. */
const userRow = (text: string, key: string, seq: number) => ({
  role: "user",
  content: text,
  timestamp: 1_800_000_000_000 + seq,
  __openclaw: { id: `u-${seq}`, idempotencyKey: key, seq },
});

/** History holds every message the gateway took, as a real gateway's does. */
function keepsWhatItTook(gateway: FakeGateway) {
  gateway.handlers["chat.history"] = () => ({
    messages: (
      gateway.calls("chat.send") as Array<{ message: string; idempotencyKey: string }>
    ).map((sent, index) => userRow(sent.message, sent.idempotencyKey, index + 1)),
    hasMore: false,
  });
}

/** Everything drawn that a person can read or hear: text and accessible names. */
function shownWords(drawn: Drawn): string {
  const labels = drawn.renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  return [textOf(drawn.renderer.root), ...labels].join("\n");
}

describe("the composer at the foot of a task's chat (F-068)", () => {
  it("is the rounded bar with Ask Otto, multi-line, growing to a limit, with the Send arrow once there is text", async () => {
    const { client } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "read-only")).toHaveLength(0);
    expect(one(drawn, "composer").props.style).toMatchObject({
      minHeight: 48,
      borderRadius: 24,
      backgroundColor: LIGHT["bg-raised"],
      borderColor: LIGHT["border-strong"],
    });
    expect(field(drawn).props).toMatchObject({
      placeholder: "Ask Otto",
      accessibilityLabel: "Ask Otto",
      multiline: true,
      style: expect.objectContaining({ maxHeight: fieldMaxHeight(1, 844) }),
    });
    // No Send until there is text; blank is not text.
    expect(all(drawn, "send")).toHaveLength(0);
    await type(drawn, "   ");
    expect(all(drawn, "send")).toHaveLength(0);
    await type(drawn, "Is the disk full?");
    expect(buttons(drawn, "Send")).toHaveLength(1);
    // Focus outlines the bar in the accent line.
    await act(async () => field(drawn).props.onFocus());
    expect(one(drawn, "composer").props.style.borderColor).toBe(LIGHT["accent-line"]);
    client.stop();
  });

  it("Return adds a line, from the screen's keyboard or a hardware one: it never sends", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    expect(field(drawn).props).toMatchObject({ multiline: true, submitBehavior: "newline" });
    expect(field(drawn).props.onSubmitEditing).toBeUndefined();
    await type(drawn, "first line\nsecond line");
    expect(field(drawn).props.value).toBe("first line\nsecond line");
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });

  it("at the largest text size the field grows to under a third of the window, and the controls keep 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.12, scale: 3 };
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const most = field(drawn).props.style.maxHeight as number;
    expect(most).toBe(fieldMaxHeight(3.12, 844));
    expect(most).toBeLessThanOrEqual(844 * 0.3);
    // Still at least a line of the largest text.
    expect(most).toBeGreaterThanOrEqual(24 * 3.12);
    gateway.emit("agent", {
      runId: "run-x",
      seq: 1,
      stream: "lifecycle",
      ts: 1,
      sessionKey: KEY,
      data: { phase: "start" },
    });
    await settle(() => client.state.transcripts[KEY]!.runs.length === 1);
    await type(drawn, "Stop when you can");
    for (const id of ["send", "stop"]) {
      const control = one(drawn, id);
      const box = control.props.style({ pressed: false });
      expect(box.width + 2 * (control.props.hitSlop as number), id).toBeGreaterThanOrEqual(44);
    }
    client.stop();
  });

  it("in dark, the bar and Send take the dark palette", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, { dark: true });
    await type(drawn, "Hello");
    expect(one(drawn, "composer").props.style.backgroundColor).toBe(DARK["bg-raised"]);
    expect(one(drawn, "send").props.style({ pressed: false }).backgroundColor).toBe(
      DARK["bg-inverse"],
    );
    client.stop();
  });

  it("typing never moves the conversation; sending goes to the end, keeps the focus in the field and is announced", async () => {
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    input.focus.mockClear();
    const { client } = await openTask();
    const drawn = await draw(client);
    for (const text of ["W", "Wh", "Where", "Where is it?"]) await type(drawn, text);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    await press(one(drawn, "send"));
    expect(scroll.scrollToEnd).toHaveBeenCalledWith({ animated: true });
    expect(input.focus).toHaveBeenCalled();
    expect(native.focused).toEqual([input]);
    expect(native.announced).toEqual(["Sent"]);
    expect(field(drawn).props.value).toBe("");
    client.stop();
  });
});

describe("sending (F-075, F-106, F-287)", () => {
  it("F-106: the message shows at once from core's outbox, then in your colour, then as history holds it, exactly once", async () => {
    const { client, gateway, transcript } = await openTask();
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    const drawn = await draw(client);
    await sendText(drawn, "Check the disk");
    // At once, before the gateway answers: in the raised fill.
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    await settle(() => gateway.calls("chat.send").length === 1);
    expect(yours(drawn)).toEqual(["outgoing-waiting: Check the disk"]);
    answer.resolve({ runId: "run-1", status: "started" });
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(yours(drawn)).toEqual(["outgoing-accepted: Check the disk"]);
    expect(sentTexts(gateway)).toEqual(["Check the disk"]);
    // History holds it once the run ends: history's row stands in its place.
    const id = transcript().outbox[0]!.id;
    gateway.handlers["chat.history"] = () => ({
      messages: [
        userRow("Check the disk", id, 1),
        {
          role: "assistant",
          content: [{ type: "text", text: "It is 91% full." }],
          __openclaw: { id: "a-1", seq: 2 },
        },
      ],
      hasMore: false,
    });
    const run = transcript().runs.at(-1)!.id;
    gateway.emit("chat", { runId: run, sessionKey: KEY, seq: 2, state: "final" });
    await settle(() => transcript().outbox.length === 0);
    expect(yours(drawn)).toEqual(["turn-user: Check the disk"]);
    client.stop();
  });

  it("F-106: several quick sends all go, once each, in the order sent", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    for (const text of ["one", "two", "three"]) await sendText(drawn, text);
    expect(yours(drawn).map((row) => row.split(": ")[1])).toEqual(["one", "two", "three"]);
    await settle(() => transcript().outbox.every((m) => m.status === "sent"));
    await sleep(30);
    expect(sentTexts(gateway)).toEqual(["one", "two", "three"]);
    const keys = gateway
      .calls("chat.send")
      .map((p) => (p as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(3);
    client.stop();
  });

  it("F-287: written offline, it is marked to send after reconnect and sent exactly once when the connection returns", async () => {
    const { client, gateway, transcript } = await openTask();
    keepsWhatItTook(gateway);
    const drawn = await draw(client);
    gateway.refuseConnections = true;
    gateway.dropAll();
    await settle(() => client.state.connection.status !== "connected");
    // The composer keeps its place, in its offline form.
    expect(field(drawn).props.placeholder).toBe("Offline. Messages send when you reconnect.");
    await sendText(drawn, "While you were away");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Sends when reconnected"]);
    expect(gateway.calls("chat.send")).toEqual([]);
    gateway.refuseConnections = false;
    await settle(() => sentTexts(gateway).length === 1 && transcript().outbox.length === 0);
    await act(() => sleep(60));
    expect(sentTexts(gateway)).toEqual(["While you were away"]);
    expect(yours(drawn)).toEqual(["turn-user: While you were away"]);
    expect(texts(drawn, "outgoing-caption")).toEqual([]);
    expect(field(drawn).props.placeholder).toBe("Ask Otto");
    client.stop();
  });

  it("F-075: a refused send says Failed to send and why in the gateway's words, scrubbed, with Resend and Delete", async () => {
    const { client, gateway, transcript } = await openTask();
    let refuse = true;
    const accept = gateway.handlers["chat.send"]!;
    gateway.handlers["chat.send"] = (params) => {
      if (refuse)
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: `Budget exhausted for ${SECRET}`,
        });
      return accept(params);
    };
    const drawn = await draw(client);
    await sendText(drawn, "Try this");
    await settle(() => transcript().outbox[0]?.status === "failed");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Failed to send"]);
    expect(one(drawn, "outgoing-caption").props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: LIGHT.danger })]),
    );
    expect(texts(drawn, "outgoing-reason")).toEqual([`Budget exhausted for ${REDACTED}`]);
    expect(shownWords(drawn)).not.toContain(SECRET);
    expect(buttons(drawn, "Resend")).toHaveLength(1);
    expect(buttons(drawn, "Delete")).toHaveLength(1);
    // Resend goes again under the same key, so the gateway delivers it at most once.
    const id = transcript().outbox[0]!.id;
    refuse = false;
    await press(buttons(drawn, "Resend")[0]!);
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(
      gateway.calls("chat.send").map((p) => (p as { idempotencyKey: string }).idempotencyKey),
    ).toEqual([id, id]);
    expect(texts(drawn, "outgoing-caption")).toEqual([]);
    // Delete takes a failed one away.
    refuse = true;
    await sendText(drawn, "And this");
    await settle(() => transcript().outbox.some((m) => m.status === "failed"));
    await press(buttons(drawn, "Delete")[0]!);
    expect(transcript().outbox.map((m) => m.text)).toEqual(["Try this"]);
    expect(yours(drawn)).toEqual(["outgoing-accepted: Try this"]);
    client.stop();
  });

  it("words core refuses to send come back to the field, ahead of anything typed since, with why", async () => {
    const { client, gateway } = await openTask();
    const drawn = await draw(client);
    const long = "word ".repeat(7_000);
    await sendText(drawn, long);
    expect(field(drawn).props.value).toBe(long);
    expect(texts(drawn, "composer-notice")).toEqual([
      "Couldn't send this message.The message is too long.",
    ]);
    expect(gateway.calls("chat.send")).toEqual([]);
    expect(yours(drawn)).toEqual([]);
    client.stop();
  });

  it("a message sent while the bot works goes into the run as a steer, and says so", async () => {
    const { client, transcript } = await openTask();
    const drawn = await draw(client);
    await sendText(drawn, "Start");
    await settle(() => transcript().outbox[0]?.status === "sent");
    await sendText(drawn, "Also check the logs");
    await settle(() => transcript().outbox[1]?.status === "sent");
    expect(texts(drawn, "outgoing-caption")).toEqual(["Steer requested"]);
    client.stop();
  });
});

describe("drafts (F-073)", () => {
  it("are kept per task and per gateway, over a launch, and cleared once sent", async () => {
    const { client } = await openTask();
    client.openSession(OTHER.key);
    const storage = memoryStorage();
    let drafts = createDrafts(storage);
    let drawn = await draw(client, {}, drafts);
    await type(drawn, "Half a thought");
    drawn.renderer.unmount();
    // Another task has its own.
    drawn = await draw(client, { task: OTHER }, drafts);
    expect(field(drawn).props.value).toBe("");
    await type(drawn, "About the backups");
    drawn.renderer.unmount();
    // The same task on another gateway has none.
    drawn = await draw(
      client,
      {
        state: (state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: "another-gateway" },
        }),
      },
      drafts,
    );
    expect(field(drawn).props.value).toBe("");
    drawn.renderer.unmount();
    drawn = await draw(client, {}, drafts);
    expect(field(drawn).props.value).toBe("Half a thought");
    drawn.renderer.unmount();
    // A launch: a new app over the same store, which answers after the chat is drawn.
    await sleep(10);
    const read = deferred<void>();
    drafts = createDrafts({
      ...storage,
      get: async (key) => {
        await read.promise;
        return storage.get(key);
      },
    });
    drawn = await draw(client, {}, drafts);
    expect(field(drawn).props.value).toBe("");
    read.resolve();
    await act(() => drafts.ready);
    expect(field(drawn).props.value).toBe("Half a thought");
    // Words typed in another task before the read stay as typed.
    const early = createDrafts({
      ...storage,
      get: async (key) => {
        await read.promise;
        return storage.get(key);
      },
    });
    const otherDrawn = await draw(client, { task: OTHER }, early);
    await type(otherDrawn, "Typed at once");
    await act(() => early.ready);
    expect(field(otherDrawn).props.value).toBe("Typed at once");
    otherDrawn.renderer.unmount();
    // Sent, it is gone, here and from the store.
    await press(one(drawn, "send"));
    const key = draftKey(client.state.connection, KEY);
    expect(drafts.get(key)).toBe("");
    await sleep(10);
    expect(storage.data.get(DRAFTS_KEY)).not.toContain("Half a thought");
    expect(JSON.parse(storage.data.get(DRAFTS_KEY)!)).toEqual({
      [draftKey(client.state.connection, OTHER.key)]: "About the backups",
    });
    client.stop();
  });
});

describe("Stop (F-097)", () => {
  it("is beside Send while a run this device can stop goes on; pressed, it says Stopping at once, and the run's end shows as core says", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "stop")).toHaveLength(0);
    await sendText(drawn, "Take your time");
    await settle(() => transcript().outbox[0]?.status === "sent");
    expect(buttons(drawn, "Stop Otto")).toHaveLength(1);
    // Beside Send, before it, as the desktop places it.
    await type(drawn, "more");
    const bar = one(drawn, "composer");
    const order = bar.findAll(
      (node) => typeof node.type === "string" && ["stop", "send"].includes(node.props.testID),
    );
    expect(order.map((node) => node.props.testID)).toEqual(["stop", "send"]);
    await type(drawn, "");
    await press(one(drawn, "stop"));
    expect(texts(drawn, "stopping")).toEqual(["Stopping…"]);
    expect(all(drawn, "stop")).toHaveLength(0);
    expect(native.announced).toEqual(["Sent", "Stopping"]);
    await settle(() => gateway.calls("chat.abort").length === 1);
    const { runId } = gateway.calls("chat.abort")[0] as { runId: string };
    gateway.emit("chat", { runId, sessionKey: KEY, seq: 2, state: "aborted", stopReason: "rpc" });
    await settle(() => transcript().runs.at(-1)?.state === "stopped");
    expect(all(drawn, "stopping")).toHaveLength(0);
    expect(texts(drawn, "stop-note")).toEqual([
      expect.stringMatching(/^Stopped( after .+)?\. Completed actions are not undone\.$/),
    ]);
    client.stop();
  });

  it("typed as Stop now during a run, it stops and is not sent as words", async () => {
    const { client, gateway, transcript } = await openTask();
    const drawn = await draw(client);
    await sendText(drawn, "Take your time");
    await settle(() => transcript().outbox[0]?.status === "sent");
    await sendText(drawn, "Stop now");
    expect(texts(drawn, "stopping")).toEqual(["Stopping…"]);
    await settle(() => gateway.calls("chat.abort").length === 1);
    expect(sentTexts(gateway)).toEqual(["Take your time"]);
    client.stop();
  });
});

describe("a new task (F-282)", () => {
  it("opens with the composer ready, and its first message creates one task however often Send is pressed", async () => {
    const { client, gateway } = await openTask();
    gateway.handlers["sessions.create"] = () => ({
      ok: true,
      key: "agent:otto:fresh",
      sessionId: "s-1",
    });
    const drawn = await draw(client, { newTask: true });
    expect(field(drawn).props).toMatchObject({ placeholder: "Ask Otto", autoFocus: true });
    await type(drawn, "Start a report");
    const send = one(drawn, "send");
    await act(async () => {
      send.props.onPress();
      send.props.onPress();
    });
    await settle(() => drawn.created.length === 1);
    expect(drawn.created).toEqual(["agent:otto:fresh"]);
    expect(gateway.calls("sessions.create")).toHaveLength(1);
    await settle(() => sentTexts(gateway).length === 1);
    const [made] = gateway.calls("sessions.create") as Array<{ idempotencyKey: string }>;
    expect(gateway.calls("chat.send")).toMatchObject([
      {
        sessionKey: "agent:otto:fresh",
        message: "Start a report",
        idempotencyKey: made!.idempotencyKey,
      },
    ]);
    expect(drawn.drafts.get(draftKey(client.state.connection, "new:otto"))).toBe("");
    client.stop();
  });

  it("refused, the words come back with the gateway's reason, and Send asks again with the same key", async () => {
    const { client, gateway } = await openTask();
    let refuse = true;
    gateway.handlers["sessions.create"] = () => {
      if (refuse) throw new GatewayError({ code: "INVALID_REQUEST", message: "No room for tasks" });
      return { ok: true, key: "agent:otto:fresh", sessionId: "s-1" };
    };
    const drawn = await draw(client, { newTask: true });
    await sendText(drawn, "Start a report");
    await settle(() => gateway.calls("sessions.create").length === 1);
    await act(() => sleep(20));
    expect(field(drawn).props.value).toBe("Start a report");
    expect(texts(drawn, "composer-notice")).toEqual(["Couldn't start this task.No room for tasks"]);
    refuse = false;
    await press(one(drawn, "send"));
    await settle(() => drawn.created.length === 1);
    const keys = (gateway.calls("sessions.create") as Array<{ idempotencyKey: string }>).map(
      (p) => p.idempotencyKey,
    );
    expect(new Set(keys).size).toBe(1);
    client.stop();
  });
});

describe("a connection that only reads", () => {
  it("keeps the read-only line in the composer's place, with one button that asks for sending and says how it stands", async () => {
    const { client, gateway } = await openTask({ held: READ_SCOPES });
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    gateway.handlers["device.scopes.waitUpgrade"] = () => new Promise(() => {});
    const drawn = await draw(client);
    expect(all(drawn, "composer")).toHaveLength(0);
    expect(all(drawn, "read-only")).toHaveLength(1);
    expect(buttons(drawn, "Turn on sending")).toHaveLength(1);
    await press(one(drawn, "ask-to-send-button"));
    expect(drawn.commands.at(-1)).toEqual({ type: "requestAccess" });
    await settle(() => client.state.connection.upgrade.status === "pending");
    expect(texts(drawn, "ask-to-send-line")).toEqual(["Asked. Sending turns on here by itself."]);
    expect(one(drawn, "ask-to-send-button").props.disabled).toBe(true);
    // No words about approvals or permissions in what it adds.
    expect(textOf(one(drawn, "ask-to-send"))).not.toMatch(/approv|permission/i);
    client.stop();
  });

  it("in a build pinned to reading, the line stands alone", async () => {
    build.READ_ONLY = true;
    const { client } = await openTask();
    const drawn = await draw(client);
    expect(all(drawn, "composer")).toHaveLength(0);
    expect(all(drawn, "read-only")).toHaveLength(1);
    expect(all(drawn, "ask-to-send")).toHaveLength(0);
    client.stop();
  });
});

/** The text of each host element with this test id. */
function texts(drawn: Drawn, id: string): string[] {
  return all(drawn, id).map(textOf);
}
