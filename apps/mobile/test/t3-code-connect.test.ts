import {
  initialState,
  initialT3Code,
  T3_USUAL_ADDRESS,
  type BridgeCommand,
  type T3CodeState,
  type T3CodeView,
  type T3StartAnswer,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { T3CodeConnect } from "../src/components/T3CodeConnect.tsx";
import { Dot, type DotTone } from "../src/components/ui.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";

vi.mock("react-native", async () => {
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    AccessibilityInfo: { ...motion.AccessibilityInfo, announceForAccessibility: vi.fn() },
    Keyboard: { dismiss: vi.fn() },
    Modal: "Modal",
    Pressable: "Pressable",
    ScrollView: "ScrollView",
    Text: "Text",
    TextInput: "TextInput",
    View: "View",
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({ T3ApprovalBrowser: "T3ApprovalBrowser" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const found = "https://gateway.example/mcp";
const saved: T3CodeView = {
  entry: "ours",
  url: T3_USUAL_ADDRESS,
  applied: true,
  receipts: true,
  on: false,
  windowAt: null,
  signedInAt: null,
  linkSignIn: true,
};

async function renderConnect(
  next: Partial<T3CodeState>,
  outcome: T3StartAnswer,
  first: Partial<T3CodeState> = {},
) {
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayId: "gateway",
    gatewayUrl: "wss://gateway.example:8443",
    target: 1,
    connectedAt: 1,
    canAdmin: true,
  };
  let state: T3CodeState = { ...initialT3Code, view: saved, ...first };
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "connectT3Code") {
      state = { ...state, ...next };
      return outcome;
    }
    if (command.type === "endT3SignIn") state = { ...state, waiting: false };
    return null;
  });
  const runtime = {
    client: { store: { get: () => ({ connection, t3Code: state }) } },
    send,
    t3Return: () => null,
  } as unknown as Runtime;
  const element = () =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(T3CodeConnect, { connection, state, now: 0 }),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element());
  });
  const nodes = (id: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    nodes,
    dot: () =>
      renderer.root.find((node) => node.type === Dot && node.props.testID === "t3-code-state-dot")
        .props.tone as DotTone,
    send,
    press: async (id = "t3-code-connect") => {
      await act(async () => nodes(id)[0]!.props.onPress({ nativeEvent: {} }));
      await act(async () => renderer.update(element()));
    },
    browser: () => renderer.root.findAll((node) => (node.type as unknown) === "T3ApprovalBrowser"),
    close: () => act(() => renderer.unmount()),
  };
}

it("F-655: the first press offers the gateway's host and opens approval at the attempt's address", async () => {
  const url = "https://t3.example/mcp";
  const link = "https://t3.example/approve";
  const phone = await renderConnect(
    { waiting: true, view: { ...saved, on: true, url: found } },
    { status: "link", link, url },
  );
  expect(phone.nodes("t3-code-address")).toHaveLength(0);
  await phone.press();
  expect(phone.send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "connectT3Code", address: found, remembered: true }),
  );
  expect(phone.browser()[0]?.props.page).toEqual({
    link,
    allowedOrigins: ["https://t3.example", "https://app.t3.codes"],
    callbackOrigin: null,
  });
  expect(phone.nodes("t3-code-address")).toHaveLength(0);
  phone.close();
});

it("F-655: a read that fails after T3 Code connected turns the row's dot off beside Couldn't read", async () => {
  const view = { ...saved, signedInAt: 0 };
  for (const [readFailed, words, tone] of [
    [null, "Connected", "connected"],
    ["The gateway didn't answer.", "Couldn't read", "off"],
  ] as const) {
    const phone = await renderConnect(
      {},
      { status: "link", link: found, url: found },
      { view, readFailed },
    );
    expect(phone.nodes("t3-code-state").map((node) => node.props.children)).toEqual([words]);
    expect(phone.dot()).toBe(tone);
    phone.close();
  }
});

it("F-655: a read that fails after the row said Update needed says Couldn't read instead", async () => {
  const phone = await renderConnect(
    {},
    { status: "link", link: found, url: found },
    { view: { ...saved, linkSignIn: false }, readFailed: "The gateway didn't answer." },
  );
  expect(phone.nodes("t3-code-state").map((node) => node.props.children)).toEqual([
    "Couldn't read",
  ]);
  expect(phone.dot()).toBe("off");
  phone.close();
});

it("F-659: the type-it answer shows an empty address field and its hint", async () => {
  const phone = await renderConnect({ away: true, tried: "" }, { status: "ended" });
  expect(phone.nodes("t3-code-address")).toHaveLength(0);
  await phone.press();
  expect(phone.nodes("t3-code-not-found")[0]?.props.children).toBe("Couldn't find T3 Code");
  expect(phone.nodes("t3-code-address")[0]?.props).toMatchObject({
    value: "",
    accessibilityHint: "Enter the address of T3 Code on the gateway's computer.",
  });
  expect(phone.nodes("t3-code-address-hint")[0]?.props.children).toBe(
    "Enter the address of T3 Code on the gateway's computer.",
  );
  await act(async () => phone.nodes("t3-code-address")[0]!.props.onChangeText(T3_USUAL_ADDRESS));
  await phone.press("t3-code-submit");
  expect(phone.nodes("t3-code-problem")[0]?.props.children).toBe(
    "Enter a reachable HTTPS address.",
  );
  expect(phone.nodes("t3-code-address")[0]?.props.value).toBe("");
  expect(
    phone.send.mock.calls.filter(([command]) => command.type === "connectT3Code"),
  ).toHaveLength(1);
  phone.close();
});

it("F-659: an incomplete remote sign-in offers its address for a typed retry", async () => {
  const phone = await renderConnect(
    { away: true, ended: "not-completed", tried: found },
    { status: "ended" },
  );
  await phone.press();
  expect(phone.nodes("t3-code-address")[0]?.props.value).toBe(found);
  const corrected = "https://other.example/mcp";
  await act(async () => phone.nodes("t3-code-address")[0]!.props.onChangeText(corrected));
  await phone.press("t3-code-submit");
  expect(phone.send.mock.calls.at(-1)?.[0]).toMatchObject({
    type: "connectT3Code",
    address: corrected,
  });
  expect(phone.send.mock.calls.at(-1)?.[0]).not.toHaveProperty("remembered");
  phone.close();
});

it("F-659: a loopback approval link closes the attempt without opening the browser", async () => {
  const link = "https://127.0.0.1/oauth/mcp/authorize";
  const phone = await renderConnect(
    { waiting: true, view: { ...saved, on: true, url: found } },
    { status: "link", link, url: "https://127.0.0.1/mcp" },
  );
  await phone.press();
  expect(phone.browser()).toHaveLength(0);
  expect(phone.send).toHaveBeenCalledWith(expect.objectContaining({ type: "endT3SignIn" }));
  phone.close();
});
