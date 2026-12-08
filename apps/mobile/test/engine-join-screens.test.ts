// The joining screens on an engine, drawn as keyboard-appearance.test.ts draws the setup screens:
// the welcome's title and hint, an engine code's review without a time, its problems in their own
// words on the same page, the ended session's two buttons, and Forget's one confirm.

import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState } from "@clawtrate/core";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { SessionEnded, SetupCodeEntry, Welcome } from "../src/screens/Connect.tsx";
import { ENGINE_CODE_WORDS, SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import type { SetupCodeProblem, SetupCodes } from "../src/setup-code.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const sheets = vi.hoisted(() => ({
  shown: [] as { options: Record<string, unknown>; chosen: (index: number) => void }[],
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    ...(await import("./swipe-back-native.ts")).swipeBackNative(),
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
    ActionSheetIOS: {
      showActionSheetWithOptions: (
        options: Record<string, unknown>,
        chosen: (index: number) => void,
      ) => void sheets.shown.push({ options, chosen }),
      dismissActionSheet: () => {},
    },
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
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  SetupCodeScanner: "SetupCodeScanner",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "127.0.0.1:4410";
const LINK = `clawtrate://pair?host=${HOST}#code=ABCDEFGHIJKLMNOPQRST`;
const drawn: ReactTestRenderer[] = [];

afterEach(() => {
  for (const renderer of drawn.splice(0)) act(() => renderer.unmount());
  sheets.shown = [];
});

async function draw(screen: ReactElement, runtime: Partial<Runtime>) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: { redact: (text: string) => text, ...runtime } as Runtime },
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, screen),
      ),
    );
  });
  drawn.push(renderer);
  return renderer;
}

const texts = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as unknown) === "Text")
    .map((node) => node.children.join(""));
const buttons = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => (node.type as unknown) === "Pressable" && node.props.testID);
const press = (renderer: ReactTestRenderer, id: string) =>
  act(async () =>
    renderer.root
      .find((node) => (node.type as unknown) === "Pressable" && node.props.testID === id)
      .props.onPress({ nativeEvent: {} }),
  );

/** Engine codes whose one review redeems to `outcome`. */
function engineCodes(outcome: SetupCodeProblem | "paired"): SetupCodes {
  return {
    inspect: () => ({
      review: {
        url: `ws://${HOST}/ws`,
        engine: true,
        expiresAtMs: Date.now() + 60_000,
        redeem: async () => outcome,
      },
    }),
    cancel: async () => {},
  };
}

async function pasteAndConnect(outcome: SetupCodeProblem | "paired", onConnect = vi.fn()) {
  const renderer = await draw(
    createElement(SetupCodeEntry, {
      source: "paste",
      onBack: () => {},
      onAdvanced: () => {},
      onConnect,
      onFailure: () => {},
    }),
    { setupCodes: engineCodes(outcome), engine: true },
  );
  const field = renderer.root.find(
    (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
  );
  await act(async () => field.props.onChangeText(LINK));
  await press(renderer, "review-setup-code");
  return renderer;
}

describe("joining an engine, on screen", () => {
  it("asks to connect to your computer, on both paths", async () => {
    const renderer = await draw(
      createElement(Welcome, {
        connection: initialState.connection,
        onCode: () => {},
        onConnect: () => {},
      }),
      {},
    );
    expect(texts(renderer)).toEqual(
      expect.arrayContaining([
        "Connect to your computer",
        "Make a setup code in Clawtrate on your computer, under Connect a phone.",
      ]),
    );
  });

  it("reviews an engine's code with no time, connects with no approval, and keeps Advanced away", async () => {
    const onConnect = vi.fn();
    const renderer = await pasteAndConnect("paired", onConnect);
    expect(texts(renderer)).toEqual(
      expect.arrayContaining([
        `Connect to ${HOST}?`,
        `This code leads to ${HOST}, over an encrypted connection.`,
      ]),
    );
    expect(texts(renderer).some((text) => text.startsWith("Expires at"))).toBe(false);
    expect(buttons(renderer).map((button) => button.props.testID)).toEqual([
      "setup-code-back",
      "connect-setup-code",
      "cancel-setup-code",
    ]);
    await press(renderer, "connect-setup-code");
    // No gateway setup is followed: the app moves onto the engine's session.
    expect(onConnect).not.toHaveBeenCalled();
  });

  it.each([
    ["code-refused", ENGINE_CODE_WORDS["code-refused"]],
    ["join-dropped", SETUP_CODE_WORDS.problems["join-dropped"]],
    ["unreachable", `Could not reach ${HOST} from your iPhone.`],
  ] as const)("says %s in the engine's words", async (problem, words) => {
    const renderer = await pasteAndConnect(problem);
    await press(renderer, "connect-setup-code");
    expect(
      renderer.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.testID === "setup-code-problem",
      ).children,
    ).toEqual([words]);
    expect(buttons(renderer).map((button) => button.props.testID)).not.toContain(
      "connect-a-gateway",
    );
  });

  it("shows an ended session with Scan and Forget, and forgets after one confirm", async () => {
    const forget = vi.fn(async () => {});
    const onScan = vi.fn();
    const renderer = await draw(createElement(SessionEnded, { computer: "Garden Mac", onScan }), {
      engine: true,
      engineSession: { computer: "Garden Mac", forget },
    });
    expect(texts(renderer)).toEqual(
      expect.arrayContaining([
        "This iPhone is no longer connected to Garden Mac.",
        "It was removed there, or went unused for 30 days. To use it again, scan a new setup code.",
      ]),
    );
    const shown = buttons(renderer);
    expect(shown.map((button) => [button.props.testID, button.props.accessibilityLabel])).toEqual([
      ["engine-ended-scan", "Scan a setup code"],
      ["forget-computer", "Forget this computer"],
    ]);
    await press(renderer, "engine-ended-scan");
    expect(onScan).toHaveBeenCalledOnce();

    await press(renderer, "forget-computer");
    expect(sheets.shown.map((sheet) => sheet.options)).toEqual([
      expect.objectContaining({
        title: "Forget Garden Mac?",
        message: "This iPhone will need a new setup code to connect again.",
        options: ["Forget", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      }),
    ]);
    await act(async () => sheets.shown[0]!.chosen(1));
    expect(forget).not.toHaveBeenCalled();
    await press(renderer, "forget-computer");
    await act(async () => sheets.shown[1]!.chosen(0));
    expect(forget).toHaveBeenCalledOnce();
  });
});
