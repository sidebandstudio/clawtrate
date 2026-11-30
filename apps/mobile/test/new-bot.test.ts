import {
  choiceFromPicture,
  firstChoice,
  initialAccountsState,
  initialState,
  type BotCreationState,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GATEWAY_CHOICE } from "../../../packages/ui/src/bots/words.ts";
import { accountPlan, drawBotPicture, useNewBotDraft } from "../src/presentation/new-bot.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { NewBotSheet } from "../src/screens/NewBot.tsx";

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: vi.fn() },
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ scale: 3 }),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: () => null }));
vi.mock("../src/components/icons.tsx", () => ({
  BackIcon: () => null,
  CheckIcon: () => null,
  CloseIcon: () => null,
  EyeIcon: () => null,
}));
vi.mock("../src/host/index.ts", () => ({}));

const account: GatewayAccount = {
  id: "openai:work",
  provider: "openai",
  label: "Work",
  kind: "subscription",
  made: "sign-in",
  type: "oauth",
  status: "ok",
  expiresAt: null,
  keptBy: null,
  logoutSupported: true,
};
const stamp = { gatewayId: "gateway-1", target: 4, connectedAt: 35 };
const drawn: ReactTestRenderer[] = [];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  await act(async () => drawn.splice(0).forEach((renderer) => renderer.unmount()));
});

describe("the account a new bot runs on", () => {
  it("F-472: a shared account waits for the models read; letting the gateway choose doesn't", () => {
    const accounts = {
      ...initialAccountsState,
      status: "ready" as const,
      modelsStatus: "loading" as const,
      accounts: [account],
      labels: true,
      defaultModel: "openai/model",
      models: [
        {
          provider: "openai",
          id: "model",
          name: null,
          available: true,
          levels: ["low", "medium", "high"],
          defaultLevel: "high",
        },
      ],
    };
    expect(accountPlan(accounts, "openai:work")).toBeNull();
    expect(accountPlan({ ...accounts, modelsStatus: "ready" }, "openai:work")).toMatchObject({
      account: "openai:work",
      provider: "openai",
      model: "model",
    });
    expect(accountPlan(accounts, GATEWAY_CHOICE)).toMatchObject({
      account: null,
      provider: "openai",
      model: "model",
    });
  });
});

async function sheet(defaultModel: string, admin = true) {
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...stamp,
      status: "connected",
      // A protected address: the only kind at which the phone asks for admin.
      gatewayUrl: "wss://gateway.example",
      canWrite: true,
      canAdmin: admin,
    },
    accounts: {
      ...initialAccountsState,
      readOn: stamp,
      status: "ready",
      modelsStatus: "ready",
      accounts: [account, { ...account, id: "openai:private", keptBy: "another-bot" }],
      labels: true,
      defaultModel,
      models: [
        {
          provider: "openai",
          id: "model",
          name: null,
          available: true,
          levels: ["low", "medium", "high"],
          defaultLevel: "high",
        },
      ],
    },
  };
  let open = true;
  let creation: Promise<{ botId: string; missing: [] }> = Promise.resolve({
    botId: "test-bot",
    missing: [],
  });
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "createBot" ? creation : undefined,
  );
  const created = vi.fn();
  const runtime = {
    send,
    redact: (text: string) => text,
    client: { store: { get: () => state } },
  } as unknown as Runtime;
  function Screens() {
    const draftState = useNewBotDraft(state.connection.gatewayId);
    return open
      ? createElement(NewBotSheet, {
          state,
          draftState,
          onClose: () => {
            open = false;
          },
          onCreated: created,
        })
      : null;
  }
  const element = () =>
    createElement(RuntimeContext.Provider, { value: runtime }, createElement(Screens));
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element());
  });
  drawn.push(renderer);
  const revise = () => act(async () => renderer.update(element()));
  const host = (id: string) =>
    renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    send,
    created,
    host,
    press: (id: string) => act(async () => host(id).props.onPress({ nativeEvent: {} })),
    text: () => JSON.stringify(renderer.toJSON()),
    radio: (label: string) =>
      renderer.root.find(
        (node) =>
          (node.type as unknown) === "Pressable" &&
          node.props.accessibilityRole === "radio" &&
          node.props.accessibilityLabel.startsWith(label),
      ),
    type: (name: string) => act(async () => host("new-bot-name").props.onChangeText(name)),
    setOpen: (next: boolean) => {
      open = next;
      return revise();
    },
    creation: (next: Promise<{ botId: string; missing: [] }>) => {
      creation = next;
    },
    coreCreation: (next: BotCreationState | null) => {
      state = { ...state, accounts: { ...state.accounts, creation: next } };
      return revise();
    },
  };
}

describe("New bot on iPhone", () => {
  it("F-035 F-520: sends no untouched picture and embeds a chosen creature in a PNG", async () => {
    // A 128 px PNG, as returned by the native capture callback.
    const capture = vi.fn(
      async () =>
        "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAABSklEQVR4nO3SMQEAAAiAMPuX1hgebAk4mCVtvgP4ZYA4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0CcAeIMEGeAOAPEGSDOAHEGiDNAnAHiDBBngDgDxBkgzgBxBogzQJwB4gwQZ4A4A8QZIM4AcQaIM0DcAa0TDvKxsgmiAAAAAElFTkSuQmCC",
    );
    expect(await drawBotPicture(null, capture)).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    const choice = firstChoice("shellfolk", "pink");
    expect(choiceFromPicture(await drawBotPicture(choice, capture))).toEqual(choice);
  });

  it("F-472: starts without a choice when the default model names no shared account", async () => {
    for (const model of ["openai/model", "openai/model@openai:private"]) {
      const ui = await sheet(model);
      await ui.press("new-bot-next");
      expect(ui.radio("OpenAI · Work").props.accessibilityState.checked).toBe(false);
      expect(ui.radio("Let the gateway choose").props.accessibilityState.checked).toBe(false);
      expect(ui.host("new-bot-create").props.disabled).toBe(true);
      expect(ui.text()).toContain("Choose an account, or let the gateway choose.");
      expect(ui.text()).not.toContain("openai:private");
      await ui.press("new-bot-gateway-choice");
      expect(ui.host("new-bot-create").props.disabled).toBe(false);
    }
  });

  it("F-472: chooses the shared account named by the gateway and sends its model and effort", async () => {
    const ui = await sheet("openai/model@openai:work");
    await ui.press("new-bot-next");
    expect(ui.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
    expect(ui.text()).toContain("Chosen because the gateway's default model names it.");
    await ui.press("new-bot-create");
    expect(ui.send).toHaveBeenCalledWith({
      type: "createBot",
      name: "",
      avatar: null,
      account: account.id,
      provider: "openai",
      model: "model",
      effort: "high",
      stamp: { gatewayId: stamp.gatewayId, target: stamp.target },
    });
    expect(ui.created).toHaveBeenCalledExactlyOnceWith("test-bot");
  });

  it("F-034: the foot follows creating, the slow notice, failure and a successful retry", async () => {
    const ui = await sheet("openai/model");
    await ui.type("Test bot");
    await ui.press("new-bot-next");
    await ui.press("new-bot-gateway-choice");
    const slow = Promise.withResolvers<{ botId: string; missing: [] }>();
    ui.creation(slow.promise);
    await ui.press("new-bot-create");
    expect(ui.text()).toContain("Creating…");
    expect(ui.text()).not.toContain("Still creating.");
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    const creating: BotCreationState = {
      name: "Test bot",
      status: "creating",
      slow: true,
      botId: null,
      error: null,
      missing: [],
      uncertain: false,
    };
    await ui.coreCreation(creating);
    expect(ui.text()).toContain("Still creating. What you entered is kept.");
    await act(async () => slow.reject(new Error("Create failed")));
    await ui.coreCreation({ ...creating, status: "failed", slow: false });
    expect(ui.text()).toContain("Could not create the bot. Please try again.");
    expect(ui.host("new-bot-create").props.disabled).toBe(false);
    // An answer that didn't settle whether the bot was made says so, in the desktop's words.
    await ui.coreCreation({ ...creating, status: "failed", slow: false, uncertain: true });
    expect(ui.text()).toContain(
      "The gateway didn't confirm whether it made your bot. Create checks before trying again.",
    );
    expect(ui.text()).not.toContain("Could not create the bot.");
    expect(ui.radio("Let the gateway choose").props.accessibilityState.checked).toBe(true);
    ui.creation(Promise.resolve({ botId: "test-bot", missing: [] }));
    await ui.press("new-bot-create");
    expect(ui.created).toHaveBeenCalledExactlyOnceWith("test-bot");
  });

  it("F-034 F-035: Back and reopening keep the draft. A successful Create clears it", async () => {
    const ui = await sheet("openai/model");
    await ui.type("Test bot");
    await ui.press("creature-lantern");
    await ui.press("creature-pink");
    await ui.press("new-bot-next");
    await ui.press("new-bot-gateway-choice");
    await ui.press("new-bot-back");
    await ui.press("new-bot-close");
    await ui.setOpen(false);
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Test bot");
    expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
    expect(ui.host("creature-pink").props.accessibilityState.checked).toBe(true);
    await ui.press("new-bot-next");
    expect(ui.radio("Let the gateway choose").props.accessibilityState.checked).toBe(true);
    // Select the first creature with its colours again in a fresh draft after Create.
    // The native capture is checked separately, so create with an untouched picture here.
    const untouched = await sheet("openai/model");
    await untouched.type("Test bot");
    await untouched.press("new-bot-next");
    await untouched.press("new-bot-gateway-choice");
    await untouched.press("new-bot-create");
    expect(untouched.host("new-bot-name").props.value).toBe("");
  });

  it("F-034: places the admin request where Create goes and holds the draft while asking", async () => {
    const ui = await sheet("openai/model", false);
    await ui.type("Test bot");
    await ui.press("new-bot-next");
    expect(ui.radio("Let the gateway choose").props.disabled).toBe(true);
    expect(ui.text()).not.toContain("new-bot-create");
    await ui.press("new-bot-access-ask");
    expect(ui.send).toHaveBeenCalledWith({ type: "requestAccess", tier: "admin" });
    await ui.press("new-bot-back");
    expect(ui.host("new-bot-name").props.value).toBe("Test bot");
  });
});
