// The joining screens on an engine, rendered with the app's appearance:
// the welcome's title and hint, an engine code's review without a time, its problems in their own
// words on the same page, the ended session's two buttons, and Forget's one confirm; then the rest.

import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStore,
  initialState,
  type ClawtrateState,
  type ConnectionState,
  type JoinWait,
} from "@clawtrate/core";
import { BackIcon } from "../src/components/icons.tsx";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { createDrafts } from "../src/drafts.ts";
import { createOpenApps } from "../src/open-apps.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import {
  EngineConnection,
  ForgetComputer,
  Protocol,
  SessionEnded,
  SetupCodeEntry,
  Welcome,
} from "../src/screens/Connect.tsx";
import { engineConnectView } from "../src/navigation.ts";
import { ATTACH_WORDS } from "../src/presentation/attachments.ts";
import { ENGINE_CODE_WORDS, SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import { accessWords, engineVersionWords } from "../src/presentation/gateway-state.ts";
import { parseEngineLink } from "../src/engine-link.ts";
import {
  engineCodes as realCodes,
  type SetupCodeProblem,
  type SetupCodes,
} from "../src/engine-join.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

/** A dotted address from its parts: test spellings, never a real computer's. */
const dotted = (...parts: (string | number)[]) => parts.join(".");

const sheets = vi.hoisted(() => ({
  shown: [] as { options: Record<string, unknown>; chosen: (index: number) => void }[],
}));
/** Each address the app asked the system to open. */
const opened = vi.hoisted(() => [] as string[]);
const appChanges = vi.hoisted(() => new Set<(state: string) => void>());
/** What went on the clipboard. */
const copied = vi.hoisted(() => [] as string[]);
const announced = vi.hoisted(() => [] as string[]);

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const native = (await import("./swipe-back-native.ts")).swipeBackNative();
  return {
    ...native,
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
    Linking: { openURL: async (url: string) => void opened.push(url) },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (
        options: Record<string, unknown>,
        chosen: (index: number) => void,
      ) => void sheets.shown.push({ options, chosen }),
      dismissActionSheet: () => {},
    },
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, changed: (state: string) => void) => {
        appChanges.add(changed);
        return { remove: () => appChanges.delete(changed) };
      },
    },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => void announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    copied.push(text);
    return true;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  SetupCodeScanner: "SetupCodeScanner",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const HOST = "127.0.0.1:4410";
// As the engine's `pairLink` writes it (packages/engine/src/serve.ts).
const LINK = `clawtrate://pair?${new URLSearchParams({ host: HOST, code: "ABCDEFGHIJKLMNOPQRST" })}`;
const drawn: ReactTestRenderer[] = [];
const redeemed = vi.fn();

afterEach(() => {
  for (const renderer of drawn.splice(0)) act(() => renderer.unmount());
  sheets.shown = [];
  announced.length = 0;
  redeemed.mockClear();
});

async function draw(screen: ReactElement, runtime: Partial<Runtime>) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        {
          value: {
            redact: (text: string) => text,
            drafts: createDrafts(memoryStorage()),
            openApps: { waitingEntries: async () => 0 },
            ...runtime,
          } as Runtime,
        },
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
        redeem: async () => {
          redeemed();
          return outcome;
        },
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
    }),
    { setupCodes: engineCodes(outcome), engine: true, prepareScan: async () => "ready" },
  );
  await scanned(renderer, LINK);
  return renderer;
}
const scanned = (renderer: ReactTestRenderer, value: string, count = 1) =>
  act(async () =>
    renderer.root
      .find((node) => (node.type as unknown) === "SetupCodeScanner")
      .props.onCode({ nativeEvent: { count, value } }),
  );

/** The paste page, on an engine or on a gateway, with the link pasted and reviewed. */
async function pasteAndReview(
  outcome: SetupCodeProblem | "paired",
  { engine = true, host }: { engine?: boolean; host?: string } = {},
) {
  const renderer = await draw(
    createElement(SetupCodeEntry, {
      source: "paste",
      onBack: () => {},
    }),
    { setupCodes: engineCodes(outcome, host), ...(engine && { engine: true as const }) },
  );
  const ids = buttons(renderer).map((button) => button.props.testID);
  await pasteLink(renderer);
  return { renderer, pasteButtons: ids };
}

async function pasteLink(renderer: ReactTestRenderer) {
  const field = renderer.root.find(
    (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
  );
  await act(async () => field.props.onChangeText(LINK));
  await press(renderer, "review-setup-code");
}

/** Every button's name, as VoiceOver reads it. */
const labels = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as unknown) === "Pressable")
    .map((node) => node.props.accessibilityLabel as string);
const ids = (renderer: ReactTestRenderer) => buttons(renderer).map((button) => button.props.testID);

describe("joining an engine, on screen", () => {
  it("#3718: setup links to privacy without pairing and explains AI sharing before both ways to connect", async () => {
    const welcome = await draw(
      createElement(Welcome, { onCode: () => {}, onSample: () => {} }),
      {},
    );
    const pasted = (await pasteAndReview("paired")).renderer;
    const scanned = await scanAndReview("paired");
    for (const screen of [welcome, pasted, scanned]) {
      const link = screen.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.testID === "privacy-policy",
      );
      expect(link.props).toMatchObject({ accessibilityRole: "link", children: "Privacy policy" });
      opened.length = 0;
      await act(async () => link.props.onPress({ nativeEvent: {} }));
      expect(opened).toEqual(["https://clawtrate.dev/privacy/#iphone"]);
    }
    for (const screen of [pasted, scanned]) {
      const words = spoken(screen);
      expect(words).toContain("Your messages and files go to this computer.");
      expect(words).toContain(
        "Allow its bots to share them and task results with their AI provider, such as OpenAI or Anthropic?",
      );
      expect(labels(screen)).toContain("Allow and connect");
      await press(screen, "setup-code-back");
      expect(ids(screen)).not.toContain("connect-setup-code");
    }
    expect(redeemed).not.toHaveBeenCalled();
    const accepted = (await pasteAndReview("paired")).renderer;
    await press(accepted, "connect-setup-code");
    expect(redeemed).toHaveBeenCalledTimes(1);
  });

  it("asks to connect to your computer on the first screen, and to another machine from one in use", async () => {
    const first = await draw(createElement(Welcome, { onCode: () => {}, onSample: () => {} }), {});
    expect(texts(first)).toEqual(
      expect.arrayContaining([
        "Your agents, orchestrated.",
        "Connect to your computer",
        "Make a code in Clawtrate on your computer: Settings › Computers › Connect a phone or computer.",
        "Made-up bots to look around with. Nothing to connect.",
      ]),
    );
    const another = await draw(createElement(Welcome, { onCode: () => {}, onBack: () => {} }), {
      engine: true,
    });
    expect(texts(another)).not.toContain("Connect to your computer");
    expect(texts(another)).toContain("Connect to another computer");
    expect(texts(another)).toContain(SETUP_CODE_WORDS.hint);
    expect(ids(another)).toEqual(["add-gateway-back", "scan-setup-code", "paste-setup-code"]);
  });

  it("F-684: the first screen says where to get Clawtrate for Mac, and its link opens the download page", async () => {
    const first = await draw(createElement(Welcome, { onCode: () => {}, onSample: () => {} }), {});
    const line = first.root.find(
      (node) => node.props.testID === "get-mac" && (node.type as unknown) === "Text",
    );
    expect(line.props.children).toEqual(["Get Clawtrate for your Mac at ", expect.anything(), "."]);
    const link = first.root.find(
      (node) => node.props.testID === "get-mac-link" && (node.type as unknown) === "Text",
    );
    expect(link.props).toMatchObject({ accessibilityRole: "link", children: "clawtrate.dev" });
    opened.length = 0;
    await act(async () => link.props.onPress({ nativeEvent: {} }));
    expect(opened).toEqual(["https://clawtrate.dev/download/mac/"]);
    // A person adding another machine already has Clawtrate on a computer.
    const another = await draw(createElement(Welcome, { onCode: () => {}, onBack: () => {} }), {
      engine: true,
    });
    expect(another.root.findAll((node) => node.props.testID === "get-mac")).toEqual([]);
  });

  it("lifts the paste page's form with the keyboard, by how much the keyboard covers it (#2060, #2209, #2265)", async () => {
    const renderer = await draw(
      createElement(SetupCodeEntry, {
        source: "paste",
        onBack: () => {},
      }),
      { setupCodes: engineCodes("paired"), engine: true },
    );
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(
      padding.findAll((node) => node.props.testID === "setup-code-field").length,
    ).toBeGreaterThan(0);
    expect(padding.findByType("KeyboardAvoidingView" as never).props.behavior).toBe("padding");
  });

  it("offers no Advanced on the Welcome or the paste page", async () => {
    const welcome = await draw(
      createElement(Welcome, { onCode: () => {}, onSample: () => {} }),
      {},
    );
    expect(ids(welcome)).not.toContain("connect-a-gateway");
    expect(texts(welcome)).not.toContain("Advanced");
    for (const engine of [false, true]) {
      const { pasteButtons } = await pasteAndReview("paired", { engine });
      expect(pasteButtons).not.toContain("setup-code-advanced");
    }
  });

  it("F-507: the review has one way back, the round Back at the top, and centres its words as the paste page does", async () => {
    const { renderer } = await pasteAndReview("paired");
    const back = renderer.root.find(
      (node) => (node.type as unknown) === "Pressable" && node.props.testID === "setup-code-back",
    );
    // The round Back, as on the paste page, and no Cancel beside Connect.
    expect(back.findAllByType(BackIcon)).toHaveLength(1);
    expect(ids(renderer)).toEqual(["setup-code-back", "connect-setup-code"]);
    const centred = (label: string) =>
      Object.assign(
        {},
        ...[
          renderer.root.find(
            (node) =>
              (node.type as unknown) === "Text" &&
              (node.props.accessibilityLabel ?? node.props.children) === label,
          ).props.style,
        ].flat(Infinity),
      );
    expect(centred("Connect to your computer?")).toMatchObject({ textAlign: "center" });
    expect(centred(`This code leads to ${HOST}, on this device.`)).toMatchObject({
      textAlign: "center",
    });
    await press(renderer, "setup-code-back");
    expect(ids(renderer)).toContain("review-setup-code");
  });

  it.each(["ready", "camera-off"] as const)(
    "#1399: Back from review returns to Paste after leaving Scan in the %s state",
    async (status) => {
      const prepareScan = vi.fn(async () => status);
      const renderer = await draw(
        createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }),
        { engine: true, setupCodes: engineCodes("paired"), prepareScan },
      );
      if (status === "ready") await press(renderer, "scan-setup-code-paste");
      await pasteLink(renderer);
      expect(ids(renderer)).toContain("connect-setup-code");
      await press(renderer, "setup-code-back");
      expect(ids(renderer)).toEqual(["setup-code-back", "review-setup-code"]);
      expect(prepareScan).toHaveBeenCalledOnce();
      expect(redeemed).not.toHaveBeenCalled();
    },
  );

  it("#8489: with the camera refused, Scan's paste page opens iPhone Settings", async () => {
    for (const status of ["ready", "camera-off"] as const) {
      const renderer = await draw(
        createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }),
        { engine: true, setupCodes: engineCodes("paired"), prepareScan: async () => status },
      );
      if (status === "ready") await press(renderer, "scan-setup-code-paste");
      expect(ids(renderer).includes("open-iphone-settings")).toBe(status === "camera-off");
      if (status === "ready") continue;
      opened.length = 0;
      await press(renderer, "open-iphone-settings");
      expect(opened).toEqual(["app-settings:"]);
    }
  });

  it("#8746: Scan's page says the camera is off as a chat does, centred under its title", async () => {
    const renderer = await draw(
      createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }),
      { engine: true, setupCodes: engineCodes("paired"), prepareScan: async () => "camera-off" },
    );
    const note = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "setup-code-camera-note",
    );
    const off = ATTACH_WORDS.cameraOff.split(". ")[0]!;
    expect(texts(renderer)).toContain(`${off}. Paste a setup code instead.`);
    expect(Object.assign({}, ...[note.props.style].flat(9)).textAlign).toBe("center");
  });

  it("#8716: back from iPhone Settings with the camera on, Scan opens again, and a code already typed stays", async () => {
    const back = () =>
      act(async () => {
        for (const change of [...appChanges]) change("active");
      });
    for (const typed of [false, true]) {
      const prepareScan = vi.fn<Runtime["prepareScan"]>(async () => "camera-off");
      const renderer = await draw(
        createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }),
        { engine: true, setupCodes: engineCodes("paired"), prepareScan },
      );
      const field = () =>
        renderer.root.findAll(
          (node) => typeof node.type === "string" && node.props.testID === "setup-code-field",
        );
      if (typed) await act(async () => field()[0]!.props.onChangeText("half a code"));
      await press(renderer, "open-iphone-settings");
      await back();
      expect(prepareScan).toHaveBeenCalledTimes(typed ? 1 : 2);
      expect(ids(renderer)).toContain("open-iphone-settings");
      prepareScan.mockResolvedValue("ready");
      await press(renderer, "open-iphone-settings");
      await back();
      expect(ids(renderer).includes("scan-setup-code-paste")).toBe(!typed);
      if (typed) expect(field()[0]!.props.value).toBe("half a code");
    }
  });

  it("#1399: Back from review returns to Scan for a scanned code", async () => {
    const renderer = await scanAndReview("paired");
    await press(renderer, "setup-code-back");
    expect(ids(renderer)).toContain("scan-setup-code-paste");
    expect(redeemed).not.toHaveBeenCalled();
  });

  it("#1399: VoiceOver reads the fixed scan feedback once each time it changes", async () => {
    const scan = await draw(createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }), {
      engine: true,
      setupCodes: { ...engineCodes("paired"), inspect: () => ({ problem: "invalid" }) },
      prepareScan: async () => "ready",
    });
    await scanned(scan, "unreadable");
    await scanned(scan, "another unreadable code");
    await scanned(scan, "", 2);
    await scanned(scan, "", 2);
    await scanned(scan, "");
    expect(announced).toEqual([
      SETUP_CODE_WORDS.unreadable,
      SETUP_CODE_WORDS.severalCodes,
      SETUP_CODE_WORDS.unreadable,
    ]);
  });

  it("#3748: reviews an engine's code as Connect to your computer?, with its address on a grey line, no time, and no approval", async () => {
    const { renderer } = await pasteAndReview("paired");
    expect(spoken(renderer)).toEqual(
      expect.arrayContaining([
        "Connect to your computer?",
        `This code leads to ${HOST}, on this device.`,
      ]),
    );
    expect(spoken(renderer).filter((text) => text.includes(HOST))).toHaveLength(1);
    expect(
      renderer.root.findAll((node) => node.props.testID === "setup-code-address")[0]!.props.color,
    ).toBe("text-muted");
    expect(texts(renderer).some((text) => text.includes("encrypted"))).toBe(false);
    expect(texts(renderer).some((text) => text.startsWith("Expires at"))).toBe(false);
    expect(ids(renderer)).toEqual(["setup-code-back", "connect-setup-code"]);
    await press(renderer, "connect-setup-code");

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
    expect(texts(renderer)).toContain(`This code leads to ${at}, over an encrypted connection.`);
    expect(spoken(renderer)).toContain(`This code leads to ${host}, over an encrypted connection.`);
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
    // #8954: VoiceOver hears it too.
    expect(announced).toEqual([words]);
    expect(ids(renderer)).toContain("review-setup-code");
    expect(ids(renderer)).not.toContain("setup-code-advanced");
  });

  it.each([
    ["join-declined", "The request to connect was turned down."],
    ["join-expired", "No one answered in time."],
    ["join-closed", "The connection closed before anyone answered."],
  ] as const)(
    "#4124: a wait for a yes that ended as %s says how, and under it that the code is used up",
    async (problem, line) => {
      const { renderer } = await pasteAndReview(problem);
      await press(renderer, "connect-setup-code");
      expect(
        renderer.root.find(
          (node) => (node.type as unknown) === "Text" && node.props.testID === "setup-code-problem",
        ).children,
      ).toEqual([`${line}\nThat code is used up. Make a new one on your computer.`]);
      expect(ids(renderer)).toContain("review-setup-code");
    },
  );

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

  it("#4364: a link for a newer Clawtrate, scanned or pasted, says to update where a bad code says it can't be used", async () => {
    const newer = "This code needs a newer Clawtrate. Update Clawtrate, then try again.";
    const setupCodes = realCodes({
      open: () => {
        throw new Error("nothing is dialled");
      },
      deviceModel: () => null,
      loopback: true,
      joined: async () => {},
      learn: () => {},
    });
    const line = (renderer: ReactTestRenderer, id: string) =>
      renderer.root.find((node) => (node.type as unknown) === "Text" && node.props.testID === id)
        .children;

    const scan = await draw(createElement(SetupCodeEntry, { source: "scan", onBack: () => {} }), {
      setupCodes,
      prepareScan: async () => "ready",
    });
    await scanned(scan, "not a code at all");
    expect(line(scan, "scan-status")).toEqual([SETUP_CODE_WORDS.unreadable]);
    await scanned(scan, "clawtrate://enroll?v=9");
    expect(line(scan, "scan-status")).toEqual([newer]);
    // The camera stays on, so today's code still works after it.
    await scanned(scan, LINK);
    expect(ids(scan)).toContain("connect-setup-code");

    const paste = await draw(createElement(SetupCodeEntry, { source: "paste", onBack: () => {} }), {
      setupCodes,
    });
    const enter = async (value: string) => {
      const field = paste.root.find(
        (node) =>
          (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
      );
      await act(async () => field.props.onChangeText(value));
      await press(paste, "review-setup-code");
    };
    await enter("not a code at all");
    expect(line(paste, "setup-code-problem")).toEqual([SETUP_CODE_WORDS.problems.invalid]);
    await enter("clawtrate://enroll?v=9");
    expect(line(paste, "setup-code-problem")).toEqual([newer]);
    expect(ids(paste)).not.toContain("connect-setup-code");
    await enter(LINK);
    expect(ids(paste)).toContain("connect-setup-code");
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
        named: true,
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
            named: true,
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

  /** Engine codes whose one join waits as `join` says until Cancel, which uses its code up. */
  function waitingCodes(join: JoinWait) {
    const cancelled = vi.fn();
    const engine = linkTo(HOST);
    const codes: SetupCodes = {
      inspect: () => ({
        review: {
          url: engine.url,
          engine,
          expiresAtMs: Date.now() + 60_000,
          redeem: (waiting) =>
            new Promise((resolve) => {
              waiting?.(join);
              codes.cancel = async () => {
                cancelled();
                resolve("join-cancelled");
                return true;
              };
            }),
        },
      }),
      cancel: async () => {},
    };
    return { codes, cancelled };
  }

  async function waitingPage(join: JoinWait) {
    const { codes, cancelled } = waitingCodes(join);
    const renderer = await draw(
      createElement(SetupCodeEntry, { source: "paste", onBack: () => {} }),
      {
        setupCodes: codes,
        engine: true,
      },
    );
    const field = renderer.root.find(
      (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-code-field",
    );
    await act(async () => field.props.onChangeText(LINK));
    await press(renderer, "review-setup-code");
    await press(renderer, "connect-setup-code");
    return { renderer, cancelled };
  }

  it("#4647: the waiting page says it waits for a yes on another device, with the administrator's command to copy, and without that line when the engine sent none", async () => {
    const command = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
    const told = (await waitingPage({ expiresAt: Date.now() + 600_000, command })).renderer;
    expect(spoken(told)).toEqual([
      "Waiting for your yes on another device.",
      "No other device? Run this in Terminal on your bots' computer:",
      command,
      "Copy command",
      "Cancel",
    ]);
    // Drawn whole between its words, never broken after a hyphen or a slash (design rule 25).
    expect(texts(told)[2]).toBe(command.replace(/[-/]/g, "$&\u2060"));
    expect(labels(told)).toEqual(["Copy command", "Cancel"]);
    copied.length = 0;
    const copy = told.root.find(
      (node) =>
        (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === "Copy command",
    );
    await act(async () => copy.props.onPress({ nativeEvent: {} }));
    // Copy loads the clipboard's module when first pressed.
    await vi.waitFor(() => expect(copied).toEqual([command]), { timeout: 5_000 });

    const untold = (await waitingPage({ expiresAt: Date.now() + 600_000 })).renderer;
    expect(texts(untold)).toEqual(["Waiting for your yes on another device.", "Cancel"]);
    expect(labels(untold)).toEqual(["Cancel"]);
  });

  it("#4124: Cancel on the waiting page ends the join, and the code entry says only that the code is used up", async () => {
    const { renderer, cancelled } = await waitingPage({ expiresAt: Date.now() + 600_000 });
    await press(renderer, "setup-code-waiting-cancel");
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(ids(renderer)).toContain("review-setup-code");
    expect(
      renderer.root.find(
        (node) => (node.type as unknown) === "Text" && node.props.testID === "setup-code-problem",
      ).children,
    ).toEqual(["That code is used up. Make a new one on your computer."]);
  });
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
      ["Use another computer"],
    ]);
    await press(renderer, "use-another-machine");
    expect(onAnother).toHaveBeenCalledOnce();
    expect(forget).not.toHaveBeenCalled();
    expect(labels(await screen({ name: "your computer" }))).toEqual([]);
  });

  it("can't reach: Clawtrate keeps trying, what to check by the route, and Try now dials at once", async () => {
    const card = (gatewayUrl: string, status = "reconnecting") =>
      screen({ connection: { ...connection, gatewayUrl, status }, cantReach: true });
    const tailscale = await card(`wss://${tailnet}/ws`);
    expect(texts(tailscale).slice(2)).toEqual([
      "Can't reach Garden Mac",
      "Clawtrate keeps trying.",
      "Check that Garden Mac is on and connected to your private network (Tailscale).",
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
        machine: "Garden Mac",
        onAnother: () => {},
      }),
      engine,
    );
    expect(texts(renderer)).toEqual([
      "This iPhone and Garden Mac are on different versions",
      "Update Clawtrate on both, then press Try again.",
      "Try again",
      "Use another computer",
      `${tailnet} · Clawtrate 0.4.0 on Garden Mac · iPhone 0.1.0`,
    ]);
    await press(renderer, "protocol-retry");
    expect(send).toHaveBeenCalledWith({ type: "retry" });
  });

  it.each([
    [
      false,
      "1 unsaved app entry will be deleted from this iPhone. To keep any, go back and copy them first.",
    ],
    [
      true,
      "3 unsaved app entries will be deleted from this iPhone. To keep any, go back and copy them first.",
    ],
  ])(
    "#7835: Forget counts this computer's waiting entries before connecting (%s)",
    async (destructive, warning) => {
      const entry = { id: "one", change: { before: [], values: [["name", "Squ"]] } };
      const sets = { writes: JSON.stringify([entry]) };
      const keychain = memoryStorage({
        "engine.apps.here": JSON.stringify({
          sets,
          draft: { drafts: [["name", "Squ"]] },
          ...(destructive && {
            books: { writes: JSON.stringify([entry, { ...entry, id: "two", refused: "Changed" }]) },
          }),
        }),
        "engine.apps.there": JSON.stringify({ sets }),
      });
      const openApps = createOpenApps(
        keychain,
        { store: createStore(at("disconnected")) },
        send as Runtime["send"],
        "here",
      );
      const renderer = await draw(
        createElement(ForgetComputer, { computer: "Garden Mac", destructive }),
        { ...engine, openApps },
      );
      await press(renderer, "forget-computer");
      const message = destructive
        ? "This iPhone disconnects from Garden Mac. Your bots keep running there. To connect again, scan a new code from Clawtrate on your computer."
        : "This iPhone will need a new setup code to connect again.";
      expect(sheets.shown[0]!.options.message).toBe(message + " " + warning);
      expect(forget).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(keychain.data.size).toBe(2);
    },
  );

  it("#8529: Forget says that unsent words and files in this computer's chats go with it", async () => {
    const kept = memoryStorage();
    const before = createDrafts(kept);
    await before.ready;
    before.set("engine-1|beds", "Water at dawn");
    before.setFiles("engine-1|beds", [
      { copy: "plan", name: "plan.txt", mimeType: "text/plain", bytes: 4, at: 1 },
    ]);
    before.setFiles("engine-1|paths", [
      { copy: "map", name: "map.txt", mimeType: "text/plain", bytes: 4, at: 1 },
    ]);
    before.set("engine-1|empty", "");
    await before.saveBeforePairing();
    // After a relaunch, before the computer answers.
    const drafts = createDrafts(kept);
    const renderer = await draw(createElement(ForgetComputer, { computer: "Garden Mac" }), {
      ...engine,
      drafts,
      openApps: { waitingEntries: async () => 1 } as unknown as Runtime["openApps"],
    });
    await press(renderer, "forget-computer");
    expect(sheets.shown[0]!.options.message).toBe(
      "This iPhone will need a new setup code to connect again. Unsent words or files in 2 chats and 1 unsaved app entry will be deleted from this iPhone. To keep any, go back and copy them first.",
    );
    expect(forget).not.toHaveBeenCalled();

    await drafts.forget();
    expect(await drafts.unsent()).toEqual({ chats: 0, unsaved: false });
  });

  it("#8529: Forget says unsent words may go while the kept ones can't be read", async () => {
    const locked = memoryStorage();
    vi.spyOn(locked, "get").mockRejectedValue(new Error("locked"));
    const renderer = await draw(createElement(ForgetComputer, { computer: "Garden Mac" }), {
      ...engine,
      drafts: createDrafts(locked),
    });
    await press(renderer, "forget-computer");
    expect(sheets.shown[0]!.options.message).toBe(
      "This iPhone will need a new setup code to connect again. You may lose unsent words.",
    );
  });

  it("#7835: Forget on an ended session omits entries already removed from this iPhone", async () => {
    const writes = JSON.stringify([{ id: "one", change: { values: [] } }]);
    const keychain = memoryStorage({ "engine.apps.": JSON.stringify({ sets: { writes } }) });
    const openApps = createOpenApps(
      keychain,
      { store: createStore(at("disconnected")) },
      send as Runtime["send"],
    );
    expect(await openApps.waitingEntries()).toBe(1);
    await openApps.forget();
    expect(keychain.data.size).toBe(0);
    const renderer = await draw(createElement(ForgetComputer, { computer: "Garden Mac" }), {
      ...engine,
      openApps,
    });
    await press(renderer, "forget-computer");
    expect(sheets.shown[0]!.options.message).toBe(
      "This iPhone will need a new setup code to connect again.",
    );
  });

  it.each(["locked", "damaged", "partly damaged"])(
    "#7835: Forget warns when the count cannot be read (%s)",
    async (why) => {
      const writes =
        why === "partly damaged"
          ? JSON.stringify([{ id: "one", change: { values: [] } }, {}])
          : "[";
      const keychain = memoryStorage({ "engine.apps.": JSON.stringify({ sets: { writes } }) });
      if (why === "locked") vi.spyOn(keychain, "get").mockRejectedValue(new Error("locked"));
      const openApps = createOpenApps(
        keychain,
        { store: createStore(at("disconnected")) },
        send as Runtime["send"],
      );
      const renderer = await draw(createElement(ForgetComputer, { computer: "Garden Mac" }), {
        ...engine,
        openApps,
      });
      await press(renderer, "forget-computer");
      expect(sheets.shown[0]!.options.message).toBe(
        "This iPhone will need a new setup code to connect again. You may lose app entries waiting to be saved.",
      );
      expect(forget).not.toHaveBeenCalled();
    },
  );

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
});
