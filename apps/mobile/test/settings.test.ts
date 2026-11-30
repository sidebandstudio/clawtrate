// Settings' device switches, rendered (F-519, F-562). React Native's components are host
// elements that keep their props, as in React Native's own tests: Switch takes the "switch"
// role and Modal renders nothing while hidden, as React Native's do. The tests find a switch as
// VoiceOver does, by its role and name.

import { initialState, type BridgeCommand } from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import {
  DEVICE_SWITCHES,
  SETTINGS_WORDS,
  type DeviceSwitch,
} from "../src/presentation/gateway-state.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Settings } from "../src/screens/Settings.tsx";
import { Access } from "../src/components/Access.tsx";
import { CLEARTEXT_WORDS } from "../src/presentation/connect-words.ts";
import { createSwitchSaves } from "../src/switch-saves.ts";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Switch: ({
      accessibilityRole,
      onValueChange,
      ...props
    }: {
      accessibilityRole?: string;
      onValueChange?: (on: boolean) => void;
    }) =>
      createElement("RCTSwitch", {
        ...props,
        accessibilityRole: accessibilityRole ?? "switch",
        onChange: (event: { nativeEvent: { value: boolean } }) =>
          onValueChange?.(event.nativeEvent.value),
      }),
    Modal: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
      visible === false ? null : createElement("Modal", null, children),
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
// The address screens' parts Settings shows for a plain address and Use another gateway.
vi.mock("../src/screens/Connect.tsx", () => ({
  Cleartext: () => null,
  UseAnotherGateway: () => null,
}));
vi.mock("../src/host/index.ts", () => ({
  DEVICE_NAME: "Clawtrate iPhone",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FLOW: Record<DeviceSwitch["id"], string> = {
  "channel-chats": "F-519",
  "gateway-bot": "F-562",
};

type Shown = { showChannelChats: boolean; showGatewayBot: boolean };
const OFF: Shown = { showChannelChats: false, showGatewayBot: false };

/** Settings over the app's runtime, its switches as core reports them. */
function settings(
  send: (command: BridgeCommand) => Promise<unknown>,
  connection = initialState.connection,
) {
  const redact = (text: string) => text;
  const runtime = { send, redact, saves: createSwitchSaves(send, redact) } as unknown as Runtime;
  const sheet = (visible: boolean, shown: Shown) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(Settings, {
        state: { connection, ...shown },
        visible,
        onClose: () => {},
        onForget: () => {},
      }),
    );
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(sheet(true, OFF));
  });
  return {
    renderer,
    show: (visible: boolean, shown: Shown = OFF) =>
      act(() => renderer.update(sheet(visible, shown))),
  };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

/** Out of VoiceOver's reach: inside an element hidden from accessibility. */
function hidden(node: ReactTestInstance): boolean {
  for (let at: ReactTestInstance | null = node; at; at = at.parent)
    if (
      at.props.accessibilityElementsHidden === true ||
      at.props.importantForAccessibility === "no-hide-descendants"
    )
      return true;
  return false;
}

/** The elements VoiceOver reads with this role and name: its label, or else its text. */
function byRole(renderer: ReactTestRenderer, role: string, name: string): ReactTestInstance[] {
  return renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      node.props.accessibilityRole === role &&
      ((node.props.accessibilityLabel as string | undefined) ?? textOf(node)) === name &&
      !hidden(node),
  );
}

function theSwitch(renderer: ReactTestRenderer, name: string): ReactTestInstance {
  const found = byRole(renderer, "switch", name);
  expect(found, `one switch named "${name}"`).toHaveLength(1);
  return found[0]!;
}

async function flip(renderer: ReactTestRenderer, name: string, on: boolean) {
  const control = theSwitch(renderer, name);
  await act(async () => control.props.onChange({ nativeEvent: { value: on } }));
}

/** The row around a switch, which takes a tap anywhere on it. */
function rowOf(control: ReactTestInstance): ReactTestInstance {
  let at = control.parent;
  while (at && (at.type as string) !== "Pressable") at = at.parent;
  return at!;
}

function press(renderer: ReactTestRenderer, testID: string) {
  const button = renderer.root.find(
    (node) => (node.type as string) === "Pressable" && node.props.testID === testID,
  );
  act(() => button.props.onPress({ nativeEvent: {} }));
}

describe("Settings' device switches on iPhone", () => {
  it("F-562: Settings → Advanced has the switch, found by its role and name, off by default; turning it on asks core to show the gateway's own bot", async () => {
    const send = vi.fn((_command: BridgeCommand) => Promise.resolve());
    const { renderer, show } = settings(send);
    expect(byRole(renderer, "header", SETTINGS_WORDS.advanced)).toHaveLength(1);
    expect(theSwitch(renderer, SETTINGS_WORDS.gatewayBot).props).toMatchObject({
      value: false,
      disabled: false,
    });

    await flip(renderer, SETTINGS_WORDS.gatewayBot, true);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "setShowGatewayBot", on: true });
    expect(theSwitch(renderer, SETTINGS_WORDS.gatewayBot).props.value).toBe(true);
    // Core reports the choice kept: the switch shows it, and takes the next tap.
    show(true, { ...OFF, showGatewayBot: true });
    expect(theSwitch(renderer, SETTINGS_WORDS.gatewayBot).props).toMatchObject({
      value: true,
      disabled: false,
    });
    expect(byRole(renderer, "switch", SETTINGS_WORDS.channelChats)[0]!.props.value).toBe(false);
  });

  type View = ReturnType<typeof settings>;
  const away = [
    {
      way: "closing Settings and opening it again",
      leave: ({ show }: View) => show(false),
      back: ({ show }: View) => show(true),
    },
    {
      way: "opening Font licenses and going Back",
      leave: ({ renderer }: View) => press(renderer, "licenses-open"),
      back: ({ renderer }: View) => press(renderer, "licenses-back"),
    },
  ];
  for (const setting of DEVICE_SWITCHES)
    for (const { way, leave, back } of away)
      it(`${FLOW[setting.id]}: a save of "${setting.label}" still on its way after ${way} is shown, takes no second save, then shows its failure and goes back`, async () => {
        const save = Promise.withResolvers<void>();
        const send = vi.fn((_command: BridgeCommand) => save.promise);
        const view = settings(send);
        const { renderer } = view;
        await flip(renderer, setting.label, true);
        expect(send).toHaveBeenCalledExactlyOnceWith({ type: setting.command, on: true });

        leave(view);
        expect(byRole(renderer, "switch", setting.label)).toHaveLength(0);
        back(view);
        const reopened = theSwitch(renderer, setting.label);
        expect(reopened.props).toMatchObject({ value: true, disabled: true });
        expect(rowOf(reopened).props.disabled).toBe(true);
        // A tap on the switch or its row sends nothing while the first save is on its way.
        act(() => reopened.props.onChange({ nativeEvent: { value: false } }));
        act(() => rowOf(reopened).props.onPress({ nativeEvent: {} }));
        expect(send).toHaveBeenCalledTimes(1);

        await act(async () => save.reject(new Error("The Keychain could not keep the setting.")));
        expect(theSwitch(renderer, setting.label).props).toMatchObject({
          value: false,
          disabled: false,
        });
        expect(byRole(renderer, "alert", "The Keychain could not keep the setting.")).toHaveLength(
          1,
        );
      });

  for (const setting of DEVICE_SWITCHES)
    it(`${FLOW[setting.id]}: "${setting.label}" tapped again after its save and before core reports it shows the second choice, not the first save's`, async () => {
      const second = Promise.withResolvers<void>();
      const send = vi
        .fn((_command: BridgeCommand) => second.promise)
        .mockReturnValueOnce(Promise.resolve());
      const { renderer, show } = settings(send);
      await flip(renderer, setting.label, true);
      expect(theSwitch(renderer, setting.label).props).toMatchObject({
        value: true,
        disabled: false,
      });
      // Both taps fall inside one snapshot batch: core reports the first only after the second.
      await flip(renderer, setting.label, false);
      expect(send).toHaveBeenLastCalledWith({ type: setting.command, on: false });
      show(true, { ...OFF, [setting.stateKey]: true });
      expect(theSwitch(renderer, setting.label).props).toMatchObject({
        value: false,
        disabled: true,
      });

      await act(async () => second.resolve());
      show(true, OFF);
      expect(theSwitch(renderer, setting.label).props).toMatchObject({
        value: false,
        disabled: false,
      });
    });
});

describe("Settings' access on iPhone", () => {
  /** The host elements, as drawn, with this id. */
  const drawn = (renderer: ReactTestRenderer, testID: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
  const connected = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayUrl: "wss://gateway.example",
    paired: true,
  };

  it("on a connection that reads, says so and asks for access only when Request access is tapped", () => {
    const send = vi.fn((_command: BridgeCommand) => Promise.resolve());
    const { renderer } = settings(send, {
      ...connected,
      scopes: ["operator.read"],
      requestedScopes: ["operator.read"],
    });
    const [line] = drawn(renderer, "settings-access");
    expect(line!.props.accessibilityLabel).toBe("Read-only. You can follow your bots' work here.");
    expect(send).not.toHaveBeenCalled();
    press(renderer, "settings-access-ask");
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "requestAccess" });
  });

  it("on a connection that writes, shows no access line and nothing to ask", () => {
    const writes = ["operator.read", "operator.write", "operator.approvals", "operator.questions"];
    const { renderer } = settings(() => Promise.resolve(), {
      ...connected,
      scopes: writes,
      requestedScopes: writes,
      canWrite: true,
    });
    expect(drawn(renderer, "settings-access")).toEqual([]);
    expect(drawn(renderer, "settings-access-ask")).toEqual([]);
  });
});

describe("the access line, rendered", () => {
  const reads = (gatewayUrl: string, status: "connected" | "reconnecting" = "connected") => ({
    ...initialState.connection,
    status,
    gatewayUrl,
    paired: true,
    scopes: ["operator.read"],
    requestedScopes: ["operator.read"],
  });
  function line(connection: typeof initialState.connection, cleartextShown = false) {
    const runtime = { send: () => Promise.resolve(), redact: (text: string) => text };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtime as unknown as Runtime },
          createElement(Access, { connection, testID: "read-only", cleartextShown }),
        ),
      );
    });
    return drawn(renderer, "read-only-cleartext");
  }
  const drawn = (renderer: ReactTestRenderer, testID: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);

  it("says a waiting request changes by itself only while connected: offline it may be asked again", () => {
    const waiting = (status: "connected" | "reconnecting") => {
      const connection = {
        ...reads("wss://gateway.example", status),
        upgrade: {
          ...initialState.connection.upgrade,
          status: "pending" as const,
          requestId: "up-1234567890",
          approveCommand: "openclaw devices approve up-1234567890",
        },
      };
      const runtime = { send: () => Promise.resolve(), redact: (text: string) => text };
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          createElement(
            RuntimeContext.Provider,
            { value: runtime as unknown as Runtime },
            createElement(Access, { connection, testID: "read-only" }),
          ),
        );
      });
      return {
        wait: drawn(renderer, "read-only-wait").length,
        command: drawn(renderer, "read-only-command").length,
      };
    };
    expect(waiting("connected")).toEqual({ wait: 1, command: 1 });
    expect(waiting("reconnecting")).toEqual({ wait: 0, command: 0 });
  });

  it("has the Connect screen's notice beside Request access, off this device only, and only where the screen shows none", () => {
    const [notice] = line(reads("ws://gateway.local:18789"));
    expect(notice!.props.accessibilityLabel).toBe(
      `${CLEARTEXT_WORDS.title}. ${CLEARTEXT_WORDS.body}`,
    );
    expect(line(reads("ws://gateway.local:18789"), true)).toEqual([]);
    expect(line(reads("ws://127.0.0.1:18789"))).toEqual([]);
    expect(line(reads("wss://gateway.example"))).toEqual([]);
    // Offline there is nothing to ask, so nothing to warn about.
    expect(line(reads("ws://gateway.local:18789", "reconnecting"))).toEqual([]);
  });
});
