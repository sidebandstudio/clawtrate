// The keyboard takes the app's appearance in every field that opens one, and follows it when the
// appearance changes while the field is open: the composer's field and a question card's own
// answer in a task's chat, and the address screen's two fields. Rendered over the real core
// client and bridge session against the in-memory gateway, as questions-with-actions.test.ts
// draws the chat; the appearance is the theme's scheme (`themeFor`).

import { AttachmentStore, createBridgeSession, type ClawtrateClient } from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import { memoryStorage, until } from "../../../packages/core/test/fake-gateway.ts";
import { askUserQuestionId } from "../../../packages/core/src/action-feed.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { Address, SetupCodeEntry, Welcome } from "../src/screens/Connect.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    Image: "Image",
    ActivityIndicator: "ActivityIndicator",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: () => {},
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Saturday",
  preview: null,
  updatedAt: null,
  status: "idle" as const,
  unread: false,
};
const RUN = "run-q";
const ASKED = askUserQuestionId(RUN, "call_ask");
const RECORD = {
  id: ASKED,
  questions: [
    {
      questionId: "route",
      header: "Route",
      question: "Which route should I plan for Saturday?",
      options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
      isOther: true,
    },
  ],
  agentId: "otto",
  sessionKey: KEY,
  runId: RUN,
  createdAtMs: 1,
  expiresAtMs: 9_000_000_000_000,
  status: "pending",
};

/** A task whose run asks a question with an answer of the person's own. */
async function asked() {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: [], hasMore: false });
  gateway.handlers["question.list"] = () => ({ questions: [RECORD] });
  const opened = await openTask({ gateway });
  gateway.emit("agent", agentEvent(RUN, 1, "lifecycle", { phase: "start" }));
  gateway.emit("question.requested", RECORD);
  await until(() => opened.transcript().questions[0]?.status === "pending");
  return opened;
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
/** What each test drew and opened: put away after it, also when an assertion failed. */
const live = { renderers: [] as ReactTestRenderer[], clients: [] as ClawtrateClient[] };
afterEach(async () => {
  for (const renderer of live.renderers.splice(0)) {
    try {
      await act(async () => renderer.unmount());
    } catch {
      // A test that unmounted it already.
    }
  }
  for (const client of live.clients.splice(0)) client.stop();
  vi.unstubAllGlobals();
});

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? {
        scrollTo: () => {},
        scrollToEnd: () => {},
        measureInWindow: (done: (...at: number[]) => void) => done(0, 0, 390, 700),
      }
    : element.type === "TextInput"
      ? { focus: () => {} }
      : { measureInWindow: (done: (...at: number[]) => void) => done(0, 300, 390, 48) };

/** A screen over the app's runtime, in an appearance that can change while it is drawn. */
async function draw(
  client: ClawtrateClient,
  screen: () => ReactElement,
  extras: Pick<Runtime, "setupCodes"> = {},
) {
  const store = new AttachmentStore({ newId: () => "held-file" });
  const session = createBridgeSession(client, { attachments: store });
  const runtime = {
    ...extras,
    client,
    send: session.apply.bind(session),
    redact: (text: string) => text,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(store, { read: async () => "", remove: () => {} }),
  } as unknown as Runtime;
  const tree = (scheme: "light" | "dark") =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor(scheme) }, screen()),
    );
  live.clients.push(client);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree("light"), { createNodeMock });
  });
  live.renderers.push(renderer);
  return {
    renderer,
    appearance: (scheme: "light" | "dark") => act(async () => renderer.update(tree(scheme))),
  };
}

/** Each field's keyboard appearance, by its test id. */
const keyboards = (renderer: ReactTestRenderer, ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => {
      const fields = renderer.root.findAll(
        (node: ReactTestInstance) =>
          (node.type as unknown) === "TextInput" && node.props.testID === id,
      );
      expect(fields, id).toHaveLength(1);
      return [id, fields[0]!.props.keyboardAppearance as unknown];
    }),
  );

describe("the keyboard and the app's appearance", () => {
  it("the composer's field and a question card's own answer take the appearance, and follow it while open", async () => {
    const { client } = await asked();
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(Chat, {
        state,
        bot: BOT,
        task: TASK,
        now: 0,
        onBack: () => {},
        onRead: () => {},
      });
    }
    const drawn = await draw(client, () => createElement(Live));
    const ids = ["composer-field", "question-own"];
    expect(keyboards(drawn.renderer, ids)).toEqual({
      "composer-field": "light",
      "question-own": "light",
    });
    await drawn.appearance("dark");
    expect(keyboards(drawn.renderer, ids)).toEqual({
      "composer-field": "dark",
      "question-own": "dark",
    });
    client.stop();
  });

  it("the address screen's fields take the appearance, and follow it while open", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, () =>
      createElement(Address, { connection: client.state.connection, onBack: () => {} }),
    );
    const ids = ["address-field", "token-field"];
    expect(keyboards(drawn.renderer, ids)).toEqual({
      "address-field": "light",
      "token-field": "light",
    });
    await drawn.appearance("dark");
    expect(keyboards(drawn.renderer, ids)).toEqual({
      "address-field": "dark",
      "token-field": "dark",
    });
    client.stop();
  });

  it("F-507: holds the setup code in a secure field, clears it on submit, and follows appearance", async () => {
    const { client } = await openTask();
    const drawn = await draw(client, () =>
      createElement(SetupCodeEntry, {
        source: "paste",
        onBack: () => {},
        onAdvanced: () => {},
        onConnect: () => {},
        onFailure: () => {},
      }),
    );
    const id = "setup-code-field";
    const field = () =>
      drawn.renderer.root.find(
        (node) => (node.type as unknown) === "TextInput" && node.props.testID === id,
      );
    expect(keyboards(drawn.renderer, [id])).toEqual({ [id]: "light" });
    await drawn.appearance("dark");
    expect(keyboards(drawn.renderer, [id])).toEqual({ [id]: "dark" });
    expect(field().props).toMatchObject({
      secureTextEntry: true,
      autoCapitalize: "none",
      autoCorrect: false,
      spellCheck: false,
      autoComplete: "off",
      textContentType: "none",
    });
    await act(async () => field().props.onChangeText("test input"));
    expect(field().props.value).toBe("test input");
    await act(async () => field().props.onSubmitEditing());
    expect(field().props.value).toBe("");
  });

  it("F-230 F-507: Add gateway offers Scan and Paste before Advanced", async () => {
    const { client } = await openTask();
    const onCode = vi.fn();
    const onBack = vi.fn();
    const onConnect = vi.fn();
    const { renderer } = await draw(client, () =>
      createElement(Welcome, { connection: client.state.connection, onCode, onBack, onConnect }),
    );
    const buttons = renderer.root.findAll(
      (node) => (node.type as unknown) === "Pressable" && node.props.testID,
    );
    expect(buttons.map((button) => button.props.testID)).toEqual([
      "scan-setup-code",
      "paste-setup-code",
      "connect-a-gateway",
      "add-gateway-back",
    ]);
    for (const button of buttons) await act(async () => button.props.onPress({ nativeEvent: {} }));
    expect(onCode.mock.calls).toEqual([["scan"], ["paste"]]);
    expect(onConnect).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
    client.stop();
  });

  it("F-507: Cancel discards the reviewed code before returning to the setup choices", async () => {
    const { client } = await openTask();
    const onBack = vi.fn();
    const discard = vi.fn();
    const redeem = vi.fn(async () => {});
    const { renderer } = await draw(
      client,
      () =>
        createElement(SetupCodeEntry, {
          source: "paste",
          onBack,
          onAdvanced: () => {},
          onConnect: () => {},
          onFailure: () => {},
        }),
      {
        setupCodes: {
          inspect: () => ({
            review: {
              url: "wss://gateway.example",
              expiresAtMs: Date.now() + 60_000,
              discard,
              redeem,
            },
          }),
          cancel: vi.fn(),
        },
      },
    );
    const element = (type: string, id: string) =>
      renderer.root.find((node) => (node.type as unknown) === type && node.props.testID === id);
    await act(async () => element("TextInput", "setup-code-field").props.onChangeText("input"));
    await act(async () =>
      element("Pressable", "review-setup-code").props.onPress({ nativeEvent: {} }),
    );
    await act(async () =>
      element("Pressable", "cancel-setup-code").props.onPress({ nativeEvent: {} }),
    );
    expect(discard).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
    expect(redeem).not.toHaveBeenCalled();
    client.stop();
  });

  it("F-507: reviews only the address and expiry before Connect", async () => {
    const { client } = await openTask();
    const candidate = "input accepted by the stand-in";
    const redeem = vi.fn(async () => {});
    const onConnect = vi.fn();
    const inspect = vi.fn(() => ({
      review: { url: "wss://gateway.example/", expiresAtMs: Date.now() + 60_000, redeem },
    }));
    const { renderer } = await draw(
      client,
      () =>
        createElement(SetupCodeEntry, {
          source: "paste",
          onBack: () => {},
          onAdvanced: () => {},
          onConnect,
          onFailure: () => {},
        }),
      { setupCodes: { inspect, cancel: vi.fn() } },
    );
    const element = (type: string, id: string) =>
      renderer.root.find((node) => (node.type as unknown) === type && node.props.testID === id);
    await act(async () => element("TextInput", "setup-code-field").props.onChangeText(candidate));
    await act(async () =>
      element("Pressable", "review-setup-code").props.onPress({ nativeEvent: {} }),
    );
    expect(inspect).toHaveBeenCalledWith(candidate);
    expect(redeem).not.toHaveBeenCalled();
    expect(onConnect).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer.toJSON())).not.toContain(candidate);
    expect(element("Text", "setup-code-address").children.join("")).toContain("gateway.example");
    expect(element("Text", "setup-code-expiry").children.join("")).toMatch(/^Expires at /);
    await act(async () =>
      element("Pressable", "connect-setup-code").props.onPress({ nativeEvent: {} }),
    );
    expect(onConnect).toHaveBeenCalledOnce();
    expect(redeem).toHaveBeenCalledOnce();
  });
});
