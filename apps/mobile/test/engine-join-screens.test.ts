// The joining screens on an engine, drawn as keyboard-appearance.test.ts draws the setup screens:
// the welcome's title and hint, an engine code's review without a time, its problems in their own
// words on the same page, the ended session's two buttons, and Forget's one confirm; then the rest.

import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import {
  Address,
  EngineConnection,
  ForgetComputer,
  Protocol,
  SessionEnded,
  Setup,
  SetupCodeEntry,
  Welcome,
} from "../src/screens/Connect.tsx";
import { GatewaysPage } from "../src/screens/Gateways.tsx";
import { engineConnectView } from "../src/navigation.ts";
import { ENGINE_CODE_WORDS, SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import { accessWords, engineVersionWords } from "../src/presentation/gateway-state.ts";
import { parseEngineLink } from "../src/engine-link.ts";
import type { SetupCodeProblem, SetupCodes } from "../src/setup-code.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

/** A dotted address from its parts: test spellings, never a real computer's. */
const dotted = (...parts: (string | number)[]) => parts.join(".");

const sheets = vi.hoisted(() => ({
  shown: [] as { options: Record<string, unknown>; chosen: (index: number) => void }[],
}));
/** Who listens for the keyboard to move. */
const keyboard = vi.hoisted(() => new Map<string, (event: object) => void>());
/** The keyboard's frame when it is already up, as `Keyboard.metrics()` reads it. */
const keyboardUp = vi.hoisted(() => ({ at: undefined as object | undefined }));
/** Each move Animated is asked for: to where, over how long, on which curve. */
const timings = vi.hoisted(() => [] as object[]);

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const native = (await import("./swipe-back-native.ts")).swipeBackNative();
  return {
    ...native,
    Animated: {
      ...native.Animated,
      timing: (...move: Parameters<typeof native.Animated.timing>) => {
        timings.push(move[1]);
        return native.Animated.timing(...move);
      },
    },
    // A curve named by its points, so a check can tell the keyboard's from an even speed.
    Easing: { ...native.Easing, bezier: (...points: number[]) => ({ bezier: points }) },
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
    Keyboard: {
      addListener: (event: string, listener: (event: object) => void) => {
        keyboard.set(event, listener);
        return { remove: () => keyboard.delete(event) };
      },
      metrics: () => keyboardUp.at,
    },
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
// As the engine's `pairLink` writes it (packages/engine/src/serve.ts).
const LINK = `clawtrate://pair?${new URLSearchParams({ host: HOST, code: "ABCDEFGHIJKLMNOPQRST" })}`;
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
/** What VoiceOver reads of each text: its label, else what it draws. */
const spoken = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as unknown) === "Text")
    .map((node) => (node.props.accessibilityLabel as string | undefined) ?? node.children.join(""));
const buttons = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => (node.type as unknown) === "Pressable" && node.props.testID);
const press = (renderer: ReactTestRenderer, id: string) =>
  act(async () =>
    renderer.root
      .find((node) => (node.type as unknown) === "Pressable" && node.props.testID === id)
      .props.onPress({ nativeEvent: {} }),
  );

/** An engine's link to `host`, as the phone reads it. */
const linkTo = (host: string) =>
  parseEngineLink(
    `clawtrate://pair?${new URLSearchParams({ host, code: "ABCDEFGHIJKLMNOPQRST" })}`,
  )!;

/** Engine codes whose one review, of a link to `host`, redeems to `outcome`. */
function engineCodes(outcome: SetupCodeProblem | "paired", host = HOST): SetupCodes {
  const engine = linkTo(host);
  return {
    inspect: () => ({
      review: {
        url: engine.url,
        engine,
        expiresAtMs: Date.now() + 60_000,
        redeem: async () => outcome,
      },
    }),
    cancel: async () => {},
  };
}

/** The scan page on an engine, prepared, with `LINK` scanned and reviewed. */
async function scanAndReview(outcome: SetupCodeProblem | "paired") {
  const renderer = await draw(
    createElement(SetupCodeEntry, {
      source: "scan",
      onBack: () => {},
      onConnect: () => {},
      onFailure: () => {},
    }),
    { setupCodes: engineCodes(outcome), engine: true, prepareScan: async () => "ready" },
  );
  await scanned(renderer, LINK);
  return renderer;
}
const scanned = (renderer: ReactTestRenderer, value: string) =>
  act(async () =>
    renderer.root
      .find((node) => (node.type as unknown) === "SetupCodeScanner")
      .props.onCode({ nativeEvent: { count: 1, value } }),
  );

/** The paste page, on an engine or on a gateway, with the link pasted and reviewed. */
async function pasteAndReview(
  outcome: SetupCodeProblem | "paired",
  {
    engine = true,
    host,
    onConnect = vi.fn(),
  }: { engine?: boolean; host?: string; onConnect?: () => void } = {},
) {
  const renderer = await draw(
    createElement(SetupCodeEntry, {
      source: "paste",
      onBack: () => {},
      onConnect,
      onFailure: () => {},
    }),
    { setupCodes: engineCodes(outcome, host), ...(engine && { engine: true as const }) },
  );
  const ids = buttons(renderer).map((button) => button.props.testID);
  const field = renderer.root.find(
    (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
  );
  await act(async () => field.props.onChangeText(LINK));
  await press(renderer, "review-setup-code");
  return { renderer, pasteButtons: ids };
}

/** Every button's name, as VoiceOver reads it. */
const labels = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as unknown) === "Pressable")
    .map((node) => node.props.accessibilityLabel as string);
const ids = (renderer: ReactTestRenderer) => buttons(renderer).map((button) => button.props.testID);

describe("joining an engine, on screen", () => {
  it("asks to connect to your computer on the first screen, and Add a gateway keeps its own hint", async () => {
    const first = await draw(
      createElement(Welcome, {
        connection: initialState.connection,
        onCode: () => {},
        onConnect: () => {},
        onSample: () => {},
      }),
      {},
    );
    expect(texts(first)).toEqual(
      expect.arrayContaining([
        "Your agents, orchestrated.",
        "Connect to your computer",
        "Make a code in Clawtrate on your computer: Settings, Machines, Connect a phone.",
        "Made-up bots to look around with. Nothing to connect.",
      ]),
    );
    const adding = await draw(
      createElement(Welcome, {
        connection: initialState.connection,
        onCode: () => {},
        onConnect: () => {},
        onBack: () => {},
      }),
      {},
    );
    expect(texts(adding)).toEqual(
      expect.arrayContaining([
        "Add a gateway",
        "Get a setup code from the gateway's owner, made on the gateway's computer.",
      ]),
    );
    expect(texts(adding)).not.toContain("Connect to your computer");
    const same = adding.root.findByType(Welcome).props as Parameters<typeof Welcome>[0];
    const another = await draw(createElement(Welcome, same), { engine: true });
    expect(texts(another)).toContain("Connect to another machine");
    expect(texts(another)).toContain(SETUP_CODE_WORDS.hint);
    expect(ids(another)).toEqual(["add-gateway-back", "scan-setup-code", "paste-setup-code"]);
  });

  it("lifts the paste page's form with the keyboard, on the keyboard's own curve, and follows a frame change while it stays up (#2060, #2209)", async () => {
    const renderer = await draw(
      createElement(SetupCodeEntry, {
        source: "paste",
        onBack: () => {},
        onConnect: () => {},
        onFailure: () => {},
      }),
      { setupCodes: engineCodes("paired"), engine: true },
    );
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(
      padding.findAll((node) => node.props.testID === "setup-code-field").length,
    ).toBeGreaterThan(0);
    const box = padding.children[0] as ReactTestInstance;
    const bottom = () => box.props.style[1].paddingBottom;
    await act(async () =>
      box.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }),
    );
    const up = { screenX: 0, screenY: 508, width: 390, height: 336 };
    timings.length = 0;
    await act(async () =>
      keyboard.get("keyboardWillShow")!({
        endCoordinates: up,
        duration: 250,
        easing: "keyboard",
      }),
    );
    expect(bottom().value).toBe(336);
    // A hardware keyboard leaves only the bar above it, with a frame change and no hide.
    await act(async () =>
      keyboard.get("keyboardWillChangeFrame")!({
        endCoordinates: { ...up, screenY: 789, height: 55 },
        duration: 250,
        easing: "keyboard",
      }),
    );
    expect(bottom().value).toBe(55);
    await act(async () =>
      keyboard.get("keyboardWillHide")!({
        endCoordinates: { ...up, screenY: 844 },
        duration: 250,
        easing: "keyboard",
      }),
    );
    expect(bottom().value).toBe(0);
    const rising = { bezier: [0.3, 0.95, 0.3, 0.95] };
    const falling = { bezier: [0.3, 0.55, 0.1, 1] };
    expect(timings).toEqual(
      [
        [336, rising],
        [55, falling],
        [0, falling],
      ].map(([toValue, easing]) => ({ toValue, duration: 250, easing, useNativeDriver: false })),
    );
  });

  it("puts the paste page's form above a keyboard that was up before it opened, and follows the keyboard's frame changes (#2265)", async () => {
    const up = { screenX: 0, screenY: 508, width: 390, height: 336 };
    keyboardUp.at = up;
    try {
      const renderer = await draw(
        createElement(SetupCodeEntry, {
          source: "paste",
          onBack: () => {},
          onConnect: () => {},
          onFailure: () => {},
        }),
        { setupCodes: engineCodes("paired"), engine: true },
      );
      const box = renderer.root.findByType(KeyboardPadding).children[0] as ReactTestInstance;
      const bottom = () => box.props.style[1].paddingBottom;
      await act(async () =>
        box.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }),
      );
      expect(bottom().value).toBe(336);
      await act(async () =>
        keyboard.get("keyboardWillChangeFrame")!({
          endCoordinates: { ...up, screenY: 789, height: 55 },
          duration: 250,
          easing: "keyboard",
        }),
      );
      expect(bottom().value).toBe(55);
    } finally {
      keyboardUp.at = undefined;
    }
  });

  it("offers no Advanced on the Welcome or the paste page; a development gateway's launch keeps the Welcome's", async () => {
    const welcome = (runtime: Partial<Runtime>) =>
      draw(
        createElement(Welcome, {
          connection: initialState.connection,
          onCode: () => {},
          onConnect: () => {},
          onSample: () => {},
        }),
        runtime,
      );
    expect(ids(await welcome({}))).not.toContain("connect-a-gateway");
    expect(texts(await welcome({}))).not.toContain(SETUP_CODE_WORDS.advanced);
    // A check's protected gateway isn't loopback, so the launch, not the accepted hint, decides.
    expect(ids(await welcome({ devGateway: null, devGatewayLaunch: true }))).toContain(
      "connect-a-gateway",
    );
    for (const engine of [false, true]) {
      const { pasteButtons } = await pasteAndReview("paired", { engine });
      expect(pasteButtons).not.toContain("setup-code-advanced");
    }
  });

  it("reviews an engine's code with no time and a true line, and connects with no approval", async () => {
    const onConnect = vi.fn();
    const { renderer } = await pasteAndReview("paired", { onConnect });
    expect(spoken(renderer)).toEqual(
      expect.arrayContaining([
        `Connect to ${HOST}?`,
        `This code leads to ${HOST}, on this device.`,
      ]),
    );
    expect(texts(renderer).some((text) => text.includes("encrypted"))).toBe(false);
    expect(texts(renderer).some((text) => text.startsWith("Expires at"))).toBe(false);
    expect(ids(renderer)).toEqual(["setup-code-back", "connect-setup-code", "cancel-setup-code"]);
    await press(renderer, "connect-setup-code");
    // No gateway setup is followed: the app moves onto the engine's session.
    expect(onConnect).not.toHaveBeenCalled();

    // Drawn as the link wrote it, which is the host it dials: never as a URL parser rewrites it.
    const away = await pasteAndReview("paired", { host: "studio.example.com:443" });
    expect(spoken(away.renderer)).toContain(
      "This code leads to studio.example.com:443, over an encrypted connection.",
    );
    expect(linkTo("studio.example.com:443").url).toBe("wss://studio.example.com:443/ws");
    // Another computer on a 127 address is not this device.
    const other = await pasteAndReview("paired", { host: `${dotted(127, 0, 0, 2)}:4410` });
    expect(spoken(other.renderer)).toContain(
      `This code leads to ${dotted(127, 0, 0, 2)}:4410, over an encrypted connection.`,
    );
    expect(linkTo(`${dotted(127, 0, 0, 2)}:4410`).url).toBe(
      `wss://${dotted(127, 0, 0, 2)}:4410/ws`,
    );
  });

  it("draws a long address so it may wrap only after a dot or the colon, never at its hyphen, and reads it as it is", async () => {
    // As long as a tailnet name, with a port.
    const host = "garden-mac.home.example.net:8443";
    const { renderer } = await pasteAndReview("paired", { host });
    const at = "garden-\u2060mac.\u200Bhome.\u200Bexample.\u200Bnet:\u200B8443";
    expect(texts(renderer)).toEqual(
      expect.arrayContaining([
        `Connect to ${at}?`,
        `This code leads to ${at}, over an encrypted connection.`,
      ]),
    );
    expect(spoken(renderer)).toEqual(
      expect.arrayContaining([
        `Connect to ${host}?`,
        `This code leads to ${host}, over an encrypted connection.`,
      ]),
    );
  });

  it("offers Scan a setup code once a scanned engine code is refused, which opens the scanner again", async () => {
    const renderer = await scanAndReview("code-refused");
    await press(renderer, "connect-setup-code");
    expect(texts(renderer)).toContain(ENGINE_CODE_WORDS["code-refused"]);
    const shown = labels(renderer);
    expect(shown).toContain(SETUP_CODE_WORDS.scan);
    expect(shown).not.toContain("Try again");
    await act(async () =>
      renderer.root
        .find(
          (node) =>
            (node.type as unknown) === "Pressable" &&
            node.props.accessibilityLabel === SETUP_CODE_WORDS.scan,
        )
        .props.onPress({ nativeEvent: {} }),
    );
    expect(
      renderer.root.findAll((node) => (node.type as unknown) === "SetupCodeScanner"),
    ).toHaveLength(1);
  });

  it("keeps Try again after a scan for a code a gateway refuses", async () => {
    const renderer = await draw(
      createElement(SetupCodeEntry, {
        source: "scan",
        onBack: () => {},
        onConnect: () => {},
        onFailure: () => {},
      }),
      {
        setupCodes: { inspect: () => ({ problem: "expired" }), cancel: async () => {} },
        prepareScan: async () => "no-camera",
      },
    );
    const field = renderer.root.find(
      (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
    );
    await act(async () => field.props.onChangeText("old code"));
    await press(renderer, "review-setup-code");
    expect(texts(renderer)).toContain(SETUP_CODE_WORDS.problems.expired);
    const shown = labels(renderer);
    expect(shown).toContain("Try again");
    expect(shown).not.toContain(SETUP_CODE_WORDS.scan);
  });

  it.each([
    ["code-refused", ENGINE_CODE_WORDS["code-refused"]],
    ["join-dropped", SETUP_CODE_WORDS.problems["join-dropped"]],
    ["unreachable", `Could not reach ${HOST} from your iPhone.`],
  ] as const)("says %s in the engine's words, with no Advanced", async (problem, words) => {
    const { renderer } = await pasteAndReview(problem);
    await press(renderer, "connect-setup-code");
    expect(
      renderer.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.testID === "setup-code-problem",
      ).children,
    ).toEqual([words]);
    expect(ids(renderer)).toContain("review-setup-code");
    expect(ids(renderer)).not.toContain("setup-code-advanced");
  });

  it("names the computer it couldn't reach as the review showed it, not as a URL parser rewrites it", async () => {
    // A parser would lower-case this host and drop its 443.
    const host = "Studio.example.com:443";
    const { renderer } = await pasteAndReview("unreachable", { host });
    await press(renderer, "connect-setup-code");
    expect(
      renderer.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.testID === "setup-code-problem",
      ).children,
    ).toEqual([`Could not reach ${host} from your iPhone.`]);
  });

  it("offers no Advanced after a code is refused, an engine's or not", async () => {
    // The runtime isn't on the engine until it joins.
    const { renderer } = await pasteAndReview("code-refused", { engine: false });
    await press(renderer, "connect-setup-code");
    expect(texts(renderer)).toContain(ENGINE_CODE_WORDS["code-refused"]);
    expect(ids(renderer)).toContain("review-setup-code");
    expect(ids(renderer)).not.toContain("setup-code-advanced");
    // A link in the engine's form it can't use, and a code it can't tell apart.
    for (const value of [LINK, "not a code at all"]) {
      const shown = await draw(
        createElement(SetupCodeEntry, {
          source: "paste",
          onBack: () => {},
          onConnect: () => {},
          onFailure: () => {},
        }),
        { setupCodes: { inspect: () => ({ problem: "invalid" }), cancel: async () => {} } },
      );
      const field = shown.root.find(
        (node) =>
          (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
      );
      await act(async () => field.props.onChangeText(value));
      await press(shown, "review-setup-code");
      expect(texts(shown)).toContain(SETUP_CODE_WORDS.problems.invalid);
      expect(ids(shown), value).not.toContain("setup-code-advanced");
    }
  });

  it("says what an engine session may do in plain words, and its version", () => {
    const at = (scopes: string[]) => ({
      ...initialState.connection,
      status: "connected" as const,
      scopes,
    });
    expect(accessWords(at(["read", "operate", "manage"]))).toBe("Everything");
    expect(accessWords(at(["read", "operate"]))).toBe("Read and send");
    expect(accessWords(at(["read"]))).toBe("Read only");
    expect(engineVersionWords("0.4.0")).toBe("Clawtrate 0.4.0");
  });

  it("shows an ended session with Scan and Forget, and forgets after one confirm", async () => {
    const forget = vi.fn(async () => {});
    const onScan = vi.fn();
    const renderer = await draw(createElement(SessionEnded, { computer: "Garden Mac", onScan }), {
      engine: true,
      engineSession: {
        computer: "Garden Mac",
        host: "garden.example.com:443",
        name: "iPhone 17",
        forget,
      },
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

  it.each([
    ["the ended session's", false, "Forget this computer"],
    ["the machine's page's", true, "Forget Garden Mac"],
  ])(
    "says a refused Forget left the computer saved, and %s Forget tries again (#2242)",
    async (_, destructive, label) => {
      let forgotten!: () => void;
      const forget = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error("The Keychain refused the delete."))
        .mockImplementationOnce(() => new Promise((resolve) => (forgotten = resolve)));
      const renderer = await draw(
        createElement(ForgetComputer, { computer: "Garden Mac", destructive }),
        {
          engine: true,
          engineSession: {
            computer: "Garden Mac",
            host: "garden.example.com:443",
            name: "iPhone 17",
            forget,
          },
        },
      );
      const failure = () => renderer.root.findAll((node) => node.props.testID === "forget-error");
      expect(failure()).toEqual([]);
      await press(renderer, "forget-computer");
      await act(async () => sheets.shown[0]!.chosen(0));
      expect(failure()).not.toEqual([]);
      expect(texts(renderer)).toEqual(
        expect.arrayContaining([
          "Could not forget this computer",
          `Garden Mac is still saved on this iPhone. Tap ${label} to try again.`,
        ]),
      );
      const again = buttons(renderer).find((button) => button.props.testID === "forget-computer");
      expect(again?.props.accessibilityLabel).toBe(label);
      await press(renderer, "forget-computer");
      await act(async () => sheets.shown[1]!.chosen(0));
      expect(forget).toHaveBeenCalledTimes(2);
      // The line goes while Forget tries again, and stays gone once it has forgotten.
      expect(failure()).toEqual([]);
      await act(async () => forgotten());
      expect(failure()).toEqual([]);
    },
  );
});

describe("the engine's connection screens", () => {
  const tailnet = ["garden", "example", "ts", "net"].join(".");
  const forget = vi.fn(async () => {});
  const send = vi.fn(async () => {});
  const engine = {
    engine: true as const,
    send,
    engineSession: { forget } as unknown as Runtime["engineSession"],
  } as Partial<Runtime>;
  const at = (status: ConnectionState["status"]) =>
    ({ ...initialState, connection: { ...initialState.connection, status } }) as ClawtrateState;
  const mismatch = { code: "PROTOCOL_MISMATCH", message: "Another protocol.", hint: null };
  const connection = {
    ...initialState.connection,
    status: "error" as const,
    gatewayUrl: `wss://${tailnet}/ws`,
    serverVersion: "0.4.0",
  };
  afterEach(() => vi.clearAllMocks());

  it("connects, then can't reach until it connects (a redial or Try now keeps the card), and different versions on a protocol refusal", () => {
    expect(engineConnectView(at("connecting"), null, false)).toBe("connecting");
    expect(engineConnectView(at("connected"), null, true)).toBe("connecting");
    expect(engineConnectView(at("reconnecting"), null, false)).toBe("cant-reach");
    expect(engineConnectView(at("connecting"), null, true)).toBe("cant-reach");
    expect(engineConnectView(at("reconnecting"), mismatch, false)).toBe("versions");
  });

  const screen = (props: object) =>
    draw(
      createElement(EngineConnection, {
        name: "Garden Mac",
        connection,
        cantReach: false,
        ...props,
      }),
      engine,
    );

  it("names the machine while connecting, with a quiet Use another machine that forgets nothing, and none without a code to join by", async () => {
    const onAnother = vi.fn();
    const renderer = await screen({ onAnother });
    expect([texts(renderer)[2], labels(renderer)]).toEqual([
      "Connecting to Garden Mac…",
      ["Use another machine"],
    ]);
    await press(renderer, "use-another-machine");
    expect(onAnother).toHaveBeenCalledOnce();
    expect(forget).not.toHaveBeenCalled();
    expect(labels(await screen({ name: "your machine" }))).toEqual([]);
  });

  it("can't reach: Clawtrate keeps trying, what to check by the route, and Try now dials at once", async () => {
    const card = (gatewayUrl: string, status = "reconnecting") =>
      screen({ connection: { ...connection, gatewayUrl, status }, cantReach: true });
    const tailscale = await card(`wss://${tailnet}/ws`);
    expect(texts(tailscale).slice(2)).toEqual([
      "Can't reach Garden Mac",
      "Clawtrate keeps trying. Your bots keep running there.",
      "Check that Garden Mac is on and connected to Tailscale.",
      "Try now",
    ]);
    await press(tailscale, "try-now");
    expect(send).toHaveBeenCalledWith({ type: "retry" });
    const wifi = await card(`wss://${dotted(192, 0, 2, 7)}:4410/ws`, "connecting");
    expect(texts(wifi)).toContain("Check that your phone is on the same Wi-Fi as Garden Mac.");
    expect(buttons(wifi)[0]!.props.disabled).toBe(true);
  });

  it("says this iPhone and the machine are on different versions, with Try again, Use another machine and its version", async () => {
    const renderer = await draw(
      createElement(Protocol, {
        connection,
        error: mismatch,
        machine: "Garden Mac",
        onAnother: () => {},
      }),
      engine,
    );
    expect(texts(renderer)).toEqual([
      "This iPhone and Garden Mac are on different versions",
      "Update Clawtrate on both, then press Try again.",
      "Try again",
      "Use another machine",
      `${tailnet} · Clawtrate 0.4.0 on Garden Mac · iPhone 0.1.0`,
    ]);
    await press(renderer, "protocol-retry");
    expect(send).toHaveBeenCalledWith({ type: "retry" });
  });

  it("forgets the machine from its page after one confirm, in the Mac's words, revoking this phone's session", async () => {
    const renderer = await draw(
      createElement(ForgetComputer, { computer: "Garden Mac", destructive: true }),
      engine,
    );
    expect(labels(renderer)).toEqual(["Forget Garden Mac"]);
    await press(renderer, "forget-computer");
    expect(sheets.shown[0]!.options).toEqual(
      expect.objectContaining({
        title: "Forget Garden Mac?",
        message:
          "This iPhone disconnects from Garden Mac. Your bots keep running there. To connect again, scan a new code from Clawtrate on your computer.",
        options: ["Forget", "Cancel"],
        destructiveButtonIndex: 0,
      }),
    );
    await act(async () => sheets.shown[0]!.chosen(1));
    expect(forget).not.toHaveBeenCalled();
    await press(renderer, "forget-computer");
    await act(async () => sheets.shown[1]!.chosen(0));
    expect(forget).toHaveBeenCalledOnce();
  });

  it("keeps a gateway's Use another gateway, Choose another gateway and address page as before", async () => {
    const [nothing, idle] = [[], { busy: false, problem: null }];
    const none = { subscribe: () => () => {}, entries: () => nothing };
    const status = () => idle;
    const gateway = {
      gateways: { store: none, subscribe: none.subscribe, status },
      client: { state: initialState },
    } as unknown as Partial<Runtime>;
    const discovery = initialState.discovery;
    const setup = await draw(
      createElement(Setup, {
        connection: { ...connection, status: "connecting" },
        discovery,
        onAnother: () => {},
      }),
      gateway,
    );
    expect(labels(setup)).toEqual(["Use another gateway"]);
    const protocol = await draw(
      createElement(Protocol, { connection, error: mismatch, onAnother: () => {} }),
      gateway,
    );
    expect([texts(protocol)[0], labels(protocol)]).toEqual([
      "This gateway speaks another protocol",
      ["Retry", "Choose another gateway"],
    ]);
    const address = await draw(createElement(Address, { connection, onBack: () => {} }), gateway);
    expect(texts(address)).toEqual(
      expect.arrayContaining(["Connect to your gateway", "Connect a gateway"]),
    );
    const list = await draw(
      createElement(GatewaysPage, { connection, onBack() {}, onSwitch() {}, onAdd() {} }),
      gateway,
    );
    expect(labels(list)).toContain("Add gateway");
  });

  it("F-003: a join that dropped shows no step under way, and a connecting step is drawn in the text colour", async () => {
    const none = { subscribe: () => () => {}, entries: () => [] };
    const gateway = {
      gateways: {
        store: none,
        subscribe: none.subscribe,
        status: () => ({ busy: false, problem: null }),
      },
      client: { state: initialState },
    } as unknown as Partial<Runtime>;
    const { c } = themeFor("dark");
    const steps = (renderer: ReactTestRenderer) =>
      [0, 1, 2].map((index) => {
        const row = renderer.root.findByProps({ testID: `setup-step-${index}` });
        const glyph = row.findAll((node) => (node.type as unknown) === "View")[1]!;
        return {
          label: row.props.accessibilityLabel as string,
          under: row.props.accessibilityState.selected as boolean,
          fill: (glyph.props.style as { backgroundColor?: string }).backgroundColor,
        };
      });
    const draws = (status: ConnectionState["status"], codeProblem?: SetupCodeProblem) =>
      draw(
        createElement(Setup, {
          connection: { ...connection, status },
          discovery: initialState.discovery,
          onAnother: () => {},
          onNewCode: () => {},
          ...(codeProblem && { codeProblem }),
        }),
        gateway,
      );
    const connecting = steps(await draws("connecting"));
    expect(connecting[0]).toMatchObject({ under: true, fill: c.text });
    const dropped = steps(await draws("error", "join-dropped"));
    expect(dropped.map((step) => step.under)).toEqual([false, false, false]);
    expect(dropped[0]!.label).toMatch(/^Connect to /);
    expect(dropped.map((step) => step.fill)).not.toContain(c.warn);
  });

  it("F-003: a typed address nobody answers keeps its step under way while it dials again, and says what happened", async () => {
    const gateway = {
      gateways: {
        store: { subscribe: () => () => {}, entries: () => [] },
        subscribe: () => () => {},
        status: () => ({ busy: false, problem: null }),
      },
      client: { state: initialState },
    } as unknown as Partial<Runtime>;
    const unanswered = {
      code: "UNREACHABLE",
      message: `Nothing answered at ${tailnet}.`,
      hint: "Check that the gateway is running and that the address is right.",
    };
    const draws = (status: ConnectionState["status"]) =>
      draw(
        createElement(Setup, {
          connection: { ...connection, status, error: unanswered, retryAt: null },
          discovery: initialState.discovery,
          onAnother: () => {},
        }),
        gateway,
      );
    const first = (renderer: ReactTestRenderer) =>
      renderer.root.findByProps({ testID: "setup-step-0" }).props as {
        accessibilityLabel: string;
        accessibilityState: { selected: boolean };
      };
    const dialling = await draws("connecting");
    expect(first(dialling)).toMatchObject({
      accessibilityLabel: `Connecting to ${tailnet}, trying again now`,
      accessibilityState: { selected: true },
    });
    expect(texts(dialling).join(" ")).toContain(`Nothing answered at ${tailnet}.`);
    const stopped = await draws("error");
    expect(first(stopped)).toMatchObject({
      accessibilityLabel: `Connect to ${tailnet}`,
      accessibilityState: { selected: false },
    });
  });
});
