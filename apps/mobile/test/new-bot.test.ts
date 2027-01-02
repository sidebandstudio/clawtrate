import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_PARTS,
  botMainConversation,
  choiceFromPicture,
  gatewayStamp,
  jobDigest,
  firstChoice,
  initialAccountsState,
  initialState,
  BOT_PROPOSAL_ANSWERED,
  JOB_TOO_LONG,
  NEEDS_A_JOB,
  setupMessage,
  type AvatarChoice,
  type Bot,
  type BotCreationState,
  type BotMade,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayAccount,
  type EngineAgent,
} from "@clawtrate/core";
import { defaultModelName, OutcomeUnknownError } from "@clawtrate/engine-client";
import * as Clipboard from "expo-clipboard";
import { AccessibilityInfo } from "react-native";
import { createElement, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentModels } from "../../../packages/engine-client/src/fold/accounts.ts";
import { KNOWN_AGENTS } from "../../../packages/engine/src/wire/frames.ts";
import { createSetupAsks } from "../src/setup-asks.ts";
import { GATEWAY_CHOICE } from "../../../packages/ui/src/bots/words.ts";
import { MADE_SETUP_ASK } from "../../../packages/ui/src/bots/setup-ask.ts";
import { COLOR_WORDS } from "../../../packages/ui/src/bots/avatar-words.ts";
import {
  accountPlan,
  drawBotPicture,
  newBotSetup,
  NO_ACCOUNTS_POINTER,
  READ_ACCOUNTS_AGAIN,
  READING_ACCOUNTS,
  randomLook,
  STARTER,
  useNewBotDraft,
} from "../src/presentation/new-bot.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { createDrafts, DRAFTS_KEY, MAX_DRAFTS } from "../src/drafts.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { creaturePng } from "./fixtures/creature-png.ts";
import { creates, engineCreates } from "./fixtures/engine-creates.ts";
import { plainBot } from "./fixtures/plain-state.ts";
import { NewBotSheet } from "../src/screens/NewBot.tsx";
import { Creature } from "../src/components/Creature.tsx";
import { keepSheetMotion } from "../src/components/motion.ts";
import { BotJob } from "../src/components/BotJob.tsx";
import { BotJobInput } from "../src/components/BotJobInput.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const chooser = vi.hoisted(() => vi.fn());
const dimensions = vi.hoisted(() => ({ scale: 3, fontScale: 1 }));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Linking: { openURL: vi.fn(async () => {}) },
  ActionSheetIOS: { showActionSheetWithOptions: chooser, dismissActionSheet: vi.fn() },
  StyleSheet: { hairlineWidth: 1 },
  AccessibilityInfo: {
    announceForAccessibilityWithOptions: vi.fn(),
    sendAccessibilityEvent: vi.fn(),
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => false,
  },
  Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
  Animated: {
    View: "AnimatedView",
    Value: class {
      setValue() {}
    },
    timing: () => ({ start: () => {} }),
  },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  Modal: "Modal",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => dimensions,
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: () => null }));
vi.mock("../src/components/CreaturePicker.tsx", async (actual) => ({
  ...(await actual()),
  capturePicture: async () => (await import("./fixtures/creature-png.ts")).creaturePng,
}));
vi.mock("../src/components/icons.tsx", () => ({
  BackIcon: () => null,
  CheckIcon: () => null,
  ChevronIcon: () => null,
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
const JOB = "Keeps my reading list.";
/** The card of a bot's suggestion New bot is opened from. */
const SUGGESTION = { messageId: "m-maple", proposalId: "p-maple" };
// The look New bot starts from is random: each check starts from the first of every list.
beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(async () => {
  await act(async () => drawn.splice(0).forEach((renderer) => renderer.unmount()));
  dimensions.fontScale = 1;
  vi.restoreAllMocks();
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

  it("#5922: a subscription with its own models gives the new bot its model and effort from that list, not its agent's", () => {
    const listed = { provider: "openai", name: null, available: true };
    const accounts = {
      ...initialAccountsState,
      status: "ready" as const,
      modelsStatus: "ready" as const,
      labels: true,
      accounts: [
        { ...account, models: [{ ...listed, id: "model", levels: ["low"], defaultLevel: "low" }] },
      ],
      models: [{ ...listed, id: "model", levels: ["low", "medium", "high"], defaultLevel: "high" }],
    };
    expect(accountPlan(accounts, "openai:work")).toMatchObject({ model: "model", effort: "low" });
  });
});

function setupState(): ClawtrateState {
  return {
    ...initialState,
    connection: { ...initialState.connection, ...stamp, status: "connected" },
    bots: [plainBot("first", "first"), plainBot("second", "second")],
    discovery: { ...initialState.discovery, botsRead: stamp },
  };
}

async function sheet(
  defaultModel: string | null,
  admin = true,
  options?: {
    storage?: ReturnType<typeof memoryStorage>;
    receipt?: BotMade;
    redact?: Runtime["redact"];
    accounts?: GatewayAccount[];
    models?: ClawtrateState["accounts"]["models"];
    labels?: boolean;
    engine?: true;
    simulator?: true;
    nodes?: (node: ReactElement) => object | null;
    connection?: Partial<ClawtrateState["connection"]>;
    engineAgents?: ClawtrateState["engineAgents"];
    bots?: Bot[];
    accountsStatus?: ClawtrateState["accounts"]["status"];
  },
) {
  let state: ClawtrateState = {
    ...initialState,
    ...(options?.engineAgents && { engineAgents: options.engineAgents }),
    ...(options?.bots && { bots: options.bots }),
    connection: {
      ...initialState.connection,
      ...stamp,
      status: "connected",
      // A protected address: the only kind at which the phone asks for admin.
      gatewayUrl: "wss://gateway.example",
      canOperate: true,
      canManage: admin,
      ...(options?.engine && { engine: true, computer: "Garden Mac" }),
      ...options?.connection,
    },
    accounts: {
      ...initialAccountsState,
      readOn: stamp,
      status: options?.accountsStatus ?? "ready",
      modelsStatus: "ready",
      accounts: options?.accounts ?? [
        account,
        { ...account, id: "openai:private", keptBy: "another-bot" },
      ],
      labels: options?.labels ?? true,
      defaultModel,
      models: options?.models ?? [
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
  let creation: Promise<{ botId: string; missing: BotCreationState["missing"] }> = Promise.resolve({
    botId: "test-bot",
    missing: [],
  });
  let refreshResult: Promise<void> | null = null;
  const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "readBotMade") return options?.receipt ?? { kind: "unread" };
    if (command.type === "createBot" || command.type === "finishBot") return creation;
    if (command.type === "refreshAccounts" && refreshResult) return refreshResult;
    return undefined;
  });
  const created = vi.fn();
  const focus = vi.fn();
  let drafts!: ReturnType<typeof useNewBotDraft>;
  const kept = createDrafts(options?.storage ?? memoryStorage());
  const runtime = {
    drafts: kept,
    send,
    redact: options?.redact ?? ((text: string) => text),
    client: { store: { get: () => state } },
    ...(options?.engine ? { engine: true } : {}),
    ...(options?.simulator && { simulator: true }),
  } as unknown as Runtime;
  function Screens() {
    const draftState = useNewBotDraft(state.connection, runtime);
    drafts = draftState;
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
    renderer = create(element(), {
      createNodeMock: (node) =>
        options?.nodes?.(node) ??
        ((node.props as { testID?: string }).testID === "new-bot-job" ? { focus } : null),
    });
  });
  drawn.push(renderer);
  const revise = () => act(async () => renderer.update(element()));
  const host = (id: string) =>
    renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    kept,
    send,
    created,
    focus,
    /** The sheet's large creature: the picker's are still. */
    face: () =>
      renderer.root.find((node) => node.type === Creature && node.props.animate !== false).props,
    picture: () =>
      renderer.root.find((node) => node.type === Creature && node.props.animate !== false).props
        .choice as AvatarChoice,
    creatureOptions: () =>
      renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID?.startsWith("creature-"),
      ),
    /** Fills the form as Next takes it: a name too, where none is there. */
    job: (text = JOB) =>
      act(async () => {
        if (host("new-bot-name").props.value === "")
          host("new-bot-name").props.onChangeText("Fern");
        host("new-bot-job").props.onChangeText(text);
      }),
    host,
    press: (id: string) => act(async () => host(id).props.onPress({ nativeEvent: {} })),
    text: () => JSON.stringify(renderer.toJSON()),
    labelled: (label: string) =>
      renderer.root.find(
        (node) => typeof node.type === "string" && node.props.accessibilityLabel === label,
      ),
    radio: (label: string) =>
      renderer.root.find(
        (node) =>
          (node.type as unknown) === "Pressable" &&
          node.props.accessibilityRole === "radio" &&
          node.props.accessibilityLabel.startsWith(label),
      ),
    type: (name: string) => act(async () => void host("new-bot-name").props.onChangeText(name)),
    setOpen: (next: boolean) => {
      open = next;
      return revise();
    },
    creation: (next: Promise<{ botId: string; missing: BotCreationState["missing"] }>) => {
      creation = next;
    },
    status: (status: "connected" | "disconnected") => {
      state = { ...state, connection: { ...state.connection, status } };
      return revise();
    },
    reconnect: (gatewayId: string) => {
      const connection = { ...state.connection, gatewayId, target: state.connection.target + 1 };
      state = {
        ...state,
        connection,
        accounts: { ...state.accounts, readOn: { ...stamp, ...gatewayStamp(connection) } },
      };
      return revise();
    },
    coreCreation: (next: BotCreationState | null) => {
      state = { ...state, accounts: { ...state.accounts, creation: next } };
      return revise();
    },
    setAccounts: (
      next: GatewayAccount[],
      engineAgents = state.engineAgents,
      status = state.accounts.status,
    ) => {
      state = {
        ...state,
        ...(engineAgents && { engineAgents }),
        accounts: { ...state.accounts, accounts: next, status },
      };
      return revise();
    },
    refreshResult: (next: Promise<void> | null) => {
      refreshResult = next;
    },
    /** "Set it up" on a bot's suggestion, which opens New bot. */
    suggest: async (suggested: Parameters<typeof drafts.suggest>[0]) => {
      await act(async () => drafts.suggest(suggested));
      open = true;
      await revise();
    },
    /** New bot is left, as the stack says when its screen goes. */
    leave: async () => {
      open = false;
      await act(async () => drafts.leave());
      await revise();
    },
  };
}

describe("New bot after a restart", () => {
  const open = async (
    storage: ReturnType<typeof memoryStorage>,
    options?: Parameters<typeof sheet>[2],
  ) => {
    await act(async () => drawn.pop()?.unmount());
    return sheet("openai/model", true, { engine: true, storage, ...options });
  };
  const fill = async (storage: ReturnType<typeof memoryStorage>) => {
    const ui = await open(storage);
    await ui.type("Fern");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-ask-first-full");
    return ui;
  };

  it.each(["Next", "Create"])(
    "#8387: a full Keychain at %s warns and the last saved draft already has the receipt id",
    async (at) => {
      const storage = memoryStorage();
      const ui = await open(storage);
      await ui.type("Fern");
      await ui.job();
      if (at === "Create") await ui.press("new-bot-next");
      vi.spyOn(storage, "set").mockRejectedValue(new Error("Full"));
      if (at === "Next") await ui.press("new-bot-next");
      ui.send.mockImplementation(engineCreates(ui.send.getMockImplementation()!));
      await ui.press("new-bot-create");
      const commandId = creates(ui.send)[0]!.commandId;
      expect(ui.text()).toContain("Couldn't save");
      const back = await open(storage, { receipt: { kind: "none" } });
      expect(back.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "readBotMade", commandId }),
      );
      if (at === "Next") await back.press("new-bot-next");
      await back.press("new-bot-create");
      expect(creates(back.send)).toMatchObject([{ commandId }]);
    },
  );

  it("#8387: the fields wait for the Keychain and opening a card meanwhile preserves the personal draft", async () => {
    const storage = memoryStorage();
    await fill(storage);
    const read = Promise.withResolvers<string>();
    vi.spyOn(storage, "get").mockReturnValueOnce(read.promise);
    const ui = await open(storage);
    expect(ui.text()).not.toContain("new-bot-name");
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await act(async () => {
      read.resolve(storage.data.get(DRAFTS_KEY)!);
      await ui.kept.ready;
    });
    expect(ui.host("new-bot-name").props.value).toBe("Maple");
    await ui.leave();
    const back = await open(storage);
    await back.press("new-bot-back");
    expect(back.host("new-bot-name").props.value).toBe("Fern");
  });

  it("#8387: repeated Keychain read failures still let Create reach the computer", async () => {
    const storage = memoryStorage();
    vi.spyOn(storage, "get").mockRejectedValue(new Error("Unavailable"));
    const ui = await open(storage);
    await ui.type("Fern");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(creates(ui.send)).toMatchObject([{ name: "Fern" }]);
    expect(ui.created).toHaveBeenCalledOnce();
    expect(storage.data.size).toBe(0);
  });

  it("#8387: a successful Keychain read saves edits made while it was unavailable without another edit", async () => {
    const storage = memoryStorage();
    const read = vi.spyOn(storage, "get").mockRejectedValue(new Error("Unavailable"));
    const ui = await open(storage);
    await ui.type("Fern");
    await ui.job();
    expect(storage.data.size).toBe(0);
    read.mockRestore();
    await act(async () => ui.kept.reload());
    const back = await open(storage);
    expect(back.host("new-bot-name").props.value).toBe("Fern");
    expect(back.host("new-bot-job").props.value).toBe(JOB);
  });

  it("#8387: a credential in one card leaves another card and the personal draft on disk", async () => {
    const storage = memoryStorage();
    const ui = await open(storage, { redact: (text) => text.replaceAll("held-code", "••••") });
    await ui.type("Fern");
    const card = { name: "Maple", job: JOB, proposal: SUGGESTION };
    await ui.suggest(card);
    await ui.type("Rowan");
    await ui.leave();
    await ui.suggest({ ...card, proposal: { ...SUGGESTION, proposalId: "other" } });
    await ui.job("Check held-code");
    expect(storage.data.get(DRAFTS_KEY) ?? "").not.toContain("held-code");
    const back = await open(storage);
    expect(back.host("new-bot-name").props.value).toBe("Fern");
    await back.suggest(card);
    expect(back.host("new-bot-name").props.value).toBe("Rowan");
  });

  it("#8387: a lost answer is checked after the request ends and again on reconnect", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    const answer = Promise.withResolvers<never>();
    ui.creation(answer.promise);
    await ui.press("new-bot-create");
    const commandId = creates(ui.send)[0]!.commandId;
    const read = expect.objectContaining({ type: "readBotMade", commandId });
    expect(ui.send).not.toHaveBeenCalledWith(read);
    await act(async () => answer.reject(new OutcomeUnknownError()));
    expect(ui.send).toHaveBeenCalledWith(read);
    await ui.status("disconnected");
    const send = ui.send.getMockImplementation()!;
    ui.send.mockImplementation(async (command) =>
      command.type === "readBotMade" ? { kind: "made", botId: "fern" } : send(command),
    );
    await ui.status("connected");
    expect(ui.host("new-bot-name").props.value).toBe("");
    expect(storage.data.size).toBe(0);
  });

  it("#8387: refused suggestions stay bounded and never displace the personal draft", async () => {
    const storage = memoryStorage();
    const ui = await open(storage);
    await ui.type("Fern");
    for (let i = 0; i <= MAX_DRAFTS; i++) {
      await ui.suggest({
        name: "Maple " + i,
        job: JOB,
        proposal: { ...SUGGESTION, proposalId: String(i) },
      });
      await ui.press("new-bot-next");
      ui.send.mockRejectedValueOnce(new Error(BOT_PROPOSAL_ANSWERED));
      await ui.press("new-bot-create");
      await ui.leave();
    }
    const kept = storage.data.get(DRAFTS_KEY)!;
    expect(kept).toContain("Fern");
    expect(kept).not.toContain('"Maple 0"');
    const back = await open(storage);
    await back.press("new-bot-back");
    expect(back.host("new-bot-name").props.value).toBe("Maple " + MAX_DRAFTS);
  });

  it("#8387: New bot keeps the step, name, job, look, account and permissions only on its computer and pairing", async () => {
    const storage = memoryStorage();
    const connection = { pairingId: "phone" };
    const ui = await open(storage, { connection });
    await ui.type("Fern");
    await ui.job();
    await ui.press("new-bot-picture");
    await ui.press("creature-teal");
    const picture = ui.picture();
    await ui.press("new-bot-next");
    await ui.press("new-bot-ask-first-full");
    await ui.leave();
    for (const other of [{ ...connection, gatewayId: "shed" }, { pairingId: "again" }]) {
      const away = await open(storage, { connection: other });
      expect(away.host("new-bot-name").props.value).toBe("");
    }
    const back = await open(storage, {
      connection,
      accounts: [account, { ...account, id: "openai:other", label: "Other" }],
    });
    expect(back.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
    expect(back.radio("Let it work without asking").props.accessibilityState.checked).toBe(true);
    await back.press("new-bot-back");
    expect(back.host("new-bot-name").props.value).toBe("Fern");
    expect(back.host("new-bot-job").props.value).toBe(JOB);
    expect(back.picture()).toEqual(picture);
  });

  it("#8387: only a chosen picture starts a draft, and making its bot clears it", async () => {
    const storage = memoryStorage();
    const ui = await open(storage);
    expect(storage.data.size).toBe(0);
    await ui.press("new-bot-picture");
    await ui.press("creature-teal");
    const picture = ui.picture();
    const back = await open(storage);
    expect(back.picture()).toEqual(picture);
    await back.job();
    await back.press("new-bot-next");
    await back.press("new-bot-create");
    expect(back.created).toHaveBeenCalledOnce();
    expect(storage.data.size).toBe(0);
    expect((await open(storage)).picture()).not.toEqual(picture);
  });

  it("#8387: a suggestion keeps its edits on its card and making it uncovers the earlier draft", async () => {
    const storage = memoryStorage();
    const ui = await open(storage);
    await ui.type("Fern");
    const suggestion = { name: "Maple", job: JOB, proposal: SUGGESTION };
    await ui.suggest(suggestion);
    await ui.type("Willow");
    await ui.leave();
    const back = await open(storage);
    await back.suggest(suggestion);
    expect(back.host("new-bot-name").props.value).toBe("Willow");
    const active = await open(storage);
    await active.press("new-bot-next");
    await active.press("new-bot-create");
    expect(creates(active.send)).toMatchObject([{ name: "Willow", proposal: SUGGESTION }]);
    const own = await open(storage);
    expect(own.host("new-bot-name").props.value).toBe("Fern");
    await own.suggest(suggestion);
    expect(own.host("new-bot-name").props.value).toBe("Maple");
  });

  it("#8387: a Create still waiting when the phone closes is checked by id and cleared when made", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    ui.creation(new Promise(() => {}));
    await ui.press("new-bot-create");
    const back = await open(storage, { receipt: { kind: "made", botId: "fern" } });
    expect(back.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "readBotMade",
        commandId: creates(ui.send)[0]!.commandId,
      }),
    );
    expect(creates(back.send)).toEqual([]);
    expect(back.host("new-bot-name").props.value).toBe("");
    expect(storage.data.size).toBe(0);
  });

  it("#8387: a lost answer with no receipt yet retries under the original Create id after restart", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    ui.send.mockImplementation(engineCreates(ui.send.getMockImplementation()!));
    await ui.press("new-bot-create");
    const back = await open(storage, {
      receipt: { kind: "none" },
      accounts: [{ ...account, id: "openai:another" }],
    });
    await back.press("new-bot-create");
    expect(creates(back.send)).toMatchObject([{ commandId: creates(ui.send)[0]!.commandId }]);
    expect(storage.data.size).toBe(0);
  });

  it("#8387: a refused Create leaves the words for a fresh try", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    ui.send.mockRejectedValueOnce(new Error("Name taken."));
    await ui.press("new-bot-create");
    const back = await open(storage);
    await back.press("new-bot-create");
    expect(creates(back.send)[0]!.name).toBe("Fern");
    expect(creates(back.send)[0]!.commandId).not.toBe(creates(ui.send)[0]!.commandId);
  });

  it.each(["account", "program"])(
    "#8387: a vanished %s takes its permission with it",
    async (gone) => {
      const storage = memoryStorage();
      await fill(storage);
      const other = { ...account, id: "openai:other", label: "Other" };
      const accounts = gone === "account" ? [other] : [other, { ...account, status: "not-found" }];
      const back = await open(storage, { accounts });
      expect(back.radio("OpenAI · Other").props.accessibilityState.checked).toBe(true);
      expect(back.radio("Ask me first").props.accessibilityState.checked).toBe(true);
      await back.press("new-bot-create");
      expect(creates(back.send)).toMatchObject([{ account: other.id, permissions: "ask" }]);
    },
  );

  it("#8387: forgetting a computer removes its draft and its suggestions", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.leave();
    const back = await open(storage);
    expect(back.text()).toContain("new-bot-create");
    await act(async () => back.kept.forgetGateway(stamp.gatewayId));
    expect(storage.data.size).toBe(0);
    expect((await open(storage)).host("new-bot-name").props.value).toBe("");
  });

  it("#8387: damaged and older forms leave New bot usable and other drafts intact", async () => {
    const storage = memoryStorage();
    const ui = await fill(storage);
    await act(async () => ui.kept.set("gateway-1|chat", "Earlier"));
    const kept = storage.data.get(DRAFTS_KEY)!;
    expect(kept).toContain("Fern");
    for (const broken of [kept.replace('"Fern"', "42"), kept.replace('"step"', '"oldStep"')]) {
      storage.data.set(DRAFTS_KEY, broken);
      const back = await open(storage);
      expect(back.host("new-bot-name").props.value).toBe("");
      expect(back.kept.get("gateway-1|chat")).toBe("Earlier");
      await back.type("Oak");
    }
  });

  it("#8387: New bot keeps only the account id and leaves a credential in memory only", async () => {
    const storage = memoryStorage();
    const ui = await open(storage, { accounts: [{ ...account, label: "Private label" }] });
    await ui.type("Fern");
    await ui.job();
    await ui.press("new-bot-next");
    expect(storage.data.get(DRAFTS_KEY)).toContain(account.id);
    expect(storage.data.get(DRAFTS_KEY)).not.toContain("Private label");
    const back = await open(storage, { redact: (text) => text.replaceAll("held-code", "••••") });
    await back.press("new-bot-back");
    await back.job("Check held-code");
    expect(back.host("new-bot-job").props.value).toBe("Check held-code");
    expect(storage.data.size).toBe(0);
  });

  it("#8387: a full store still lets the person edit and create a restored bot", async () => {
    const storage = memoryStorage();
    await fill(storage);
    const back = await open(storage);
    vi.spyOn(storage, "set").mockRejectedValue(new Error("Full"));
    await back.press("new-bot-back");
    await back.type("Oak");
    await back.press("new-bot-next");
    await back.press("new-bot-create");
    expect(creates(back.send)).toMatchObject([{ name: "Oak" }]);
    expect(back.created).toHaveBeenCalledOnce();
  });
});

describe("New bot on iPhone", () => {
  it("F-035: a random look can be any creature, part and colour the picker offers", () => {
    // A seeded Lehmer generator: the same thousand looks every run.
    let seed = 1;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const looks = Array.from({ length: 1000 }, () => randomLook(next));
    expect(randomLook(() => 0)).toEqual(firstChoice("clawling", AVATAR_ALL_COLOR_NAMES[0]!));
    expect(new Set(looks.map((look) => look.color))).toEqual(new Set(AVATAR_ALL_COLOR_NAMES));
    for (const [family, parts] of Object.entries<Record<string, readonly string[]>>(AVATAR_PARTS)) {
      const ofFamily = looks.filter((look) => look.family === family);
      expect(ofFamily.length).toBeGreaterThan(0);
      for (const [part, values] of Object.entries(parts)) {
        const seen = new Set(ofFamily.map((look) => look[part as keyof AvatarChoice]));
        expect(seen, `${family} ${part}`).toEqual(new Set(values));
      }
      for (const look of ofFamily)
        expect(Object.keys(look).sort()).toEqual([...Object.keys(parts), "family", "color"].sort());
    }
  });

  it("F-035: New bot opens on a random look with its parts folded behind Change picture; the Simulator's opens on the starter", async () => {
    vi.mocked(Math.random).mockReturnValue(0.7);
    const ui = await sheet("openai/model");
    expect(ui.picture()).toEqual(randomLook(() => 0.7));
    expect(ui.picture()).not.toEqual(STARTER);
    expect(ui.creatureOptions()).toHaveLength(0);
    const toggle = () => ui.host("new-bot-picture").props;
    expect(toggle()).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "Change picture",
      accessibilityState: { expanded: false },
    });
    await ui.press("new-bot-picture");
    expect(toggle().accessibilityState).toEqual({ expanded: true });
    expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
    await ui.press("new-bot-picture");
    expect(ui.creatureOptions()).toHaveLength(0);
    const simulator = await sheet("openai/model", true, { simulator: true });
    expect(simulator.picture()).toEqual(STARTER);
  });

  it("F-035: the parts chosen under Change picture stay when it folds and the sheet reopens, and Create sends them", async () => {
    const ui = await sheet("openai/model");
    await ui.press("new-bot-picture");
    await ui.press("creature-shellfolk");
    await ui.press("creature-shell-turret");
    await ui.press("creature-teal");
    const chosen: AvatarChoice = { family: "shellfolk", shell: "turret", color: "teal" };
    await ui.press("new-bot-picture");
    expect(ui.picture()).toEqual(chosen);
    await ui.press("new-bot-close");
    await ui.setOpen(false);
    vi.mocked(Math.random).mockReturnValue(0.9);
    await ui.setOpen(true);
    expect(ui.picture()).toEqual(chosen);
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-gateway-choice");
    await ui.press("new-bot-create");
    const made = ui.send.mock.calls.find(([command]) => command.type === "createBot")![0];
    expect(choiceFromPicture((made as { avatar: string }).avatar)).toEqual(chosen);
  });

  it("F-035: at accessibility text sizes New bot leaves the picker clear of the keyboard", async () => {
    const standard = await sheet("openai/model");
    expect(standard.host("new-bot-name").props.autoFocus).toBe(true);
    dimensions.fontScale = 3;
    const large = await sheet("openai/model");
    expect(large.host("new-bot-name").props.autoFocus).toBe(false);
  });

  // React Native's font scale for iOS's largest standard size (XXXL) and the first accessibility size (AX1).
  it.each([
    [1.353, true],
    [1.786, false],
  ])("#1837: at font scale %s Name opens the keyboard: %s", async (fontScale, focused) => {
    dimensions.fontScale = fontScale;
    const ui = await sheet("openai/model");
    expect(ui.host("new-bot-name").props.autoFocus).toBe(focused);
  });

  it("#4815: a long job's last line ends above the buttons once still, however fast its lines come and before its scrolls say where they went", async () => {
    // In the window the sheet's scroll runs from 100 to the buttons at 400. In its content the job
    // field starts at 200. Each line it grows by comes once the layout has the last scroll, but
    // before the sheet's scroll events have said where it went: they say nothing here.
    let bottom = 430;
    let at = 0;
    const ui = await sheet("openai/model", true, {
      nodes: (node) => {
        if (node.type === "ScrollView")
          return {
            measureInWindow: (done: (...at: number[]) => void) => done(0, 100, 390, 300),
            getInnerViewRef: () => ({}),
            scrollTo: ({ y }: { y: number }) => void (at = y),
          };
        return (node.props as { testID?: string }).testID === "new-bot-job"
          ? {
              isFocused: () => true,
              measureInWindow: (done: (...at: number[]) => void) =>
                done(0, 300 - at, 390, bottom - 200),
              measureLayout: (_content: object, done: (...at: number[]) => void) =>
                done(0, 200, 390, bottom - 200),
            }
          : null;
      },
    });
    for (const _line of [1, 2, 3]) {
      bottom += 50;
      await act(async () => ui.host("new-bot-job").props.onContentSizeChange());
    }
    expect(100 + bottom - at).toBeLessThanOrEqual(400);
  });

  it("#9383: Next without a job brings what it says under the field above the buttons", async () => {
    // In the window the page runs from 100 to the buttons at 400. The question, the empty field and
    // the error under it, 30 points with its gap, end at 410 before anything scrolls.
    let at = 0;
    let said = false;
    const ui = await sheet("openai/model", true, {
      nodes: (node) => {
        const { testID } = node.props as { testID?: string };
        if (node.type === "ScrollView")
          return {
            measureInWindow: (done: (...at: number[]) => void) => done(0, 100, 390, 300),
            getInnerViewRef: () => ({}),
            scrollTo: ({ y }: { y: number }) => void (at = y),
          };
        if (testID === "new-bot-job-group")
          return {
            measureInWindow: (done: (...at: number[]) => void) =>
              done(0, 250 - at, 390, said ? 160 : 130),
          };
        return testID === "new-bot-job"
          ? {
              focus: () => {},
              isFocused: () => true,
              measureInWindow: (done: (...at: number[]) => void) => done(0, 280 - at, 390, 100),
              measureLayout: (_content: object, done: (...at: number[]) => void) =>
                done(0, 180, 390, 100),
            }
          : null;
      },
    });
    await ui.type("Fern");
    await ui.press("new-bot-next");
    said = true;
    await act(async () => ui.host("new-bot-job-error").props.onLayout());
    expect(410 - at).toBeLessThanOrEqual(400);
  });

  it.each([
    [true, false],
    [false, true],
  ])(
    "#8956: with Reduce Motion %s, the job field's focus sweeps the page to it %s",
    async (reduce, animated) => {
      vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(reduce);
      const stop = keepSheetMotion();
      const scrollTo = vi.fn();
      const ui = await sheet("openai/model", true, {
        nodes: (node) => {
          if (node.type === "ScrollView")
            return {
              measureInWindow: (done: (...at: number[]) => void) => done(0, 100, 390, 300),
              getInnerViewRef: () => ({}),
              scrollTo,
            };
          return (node.props as { testID?: string }).testID === "new-bot-job"
            ? {
                isFocused: () => true,
                measureInWindow: (done: (...at: number[]) => void) => done(0, 300, 390, 250),
                measureLayout: (_content: object, done: (...at: number[]) => void) =>
                  done(0, 200, 390, 250),
              }
            : null;
        },
      });
      await act(async () => ui.host("new-bot-job").props.onFocus());
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ animated }));
      stop();
      vi.mocked(AccessibilityInfo.isReduceMotionEnabled).mockRestore();
    },
  );

  it("#7848: Change picture shows Color and gives VoiceOver the same group name", async () => {
    const ui = await sheet("openai/model");
    await ui.press("new-bot-picture");
    const group = drawn
      .at(-1)!
      .root.findByProps({ accessibilityRole: "radiogroup", accessibilityLabel: "Color" });
    expect(group.findByProps({ accessibilityRole: "header" }).props.children).toBe("Color");
  });

  it("F-035: each family offers its own parts and fourteen colors in order, and every choice reaches the live picture", async () => {
    const ui = await sheet("openai/model");
    expect(ui.face()).toMatchObject({ size: 104, centred: true });
    await ui.press("new-bot-picture");
    const families = ["clawling", "shellfolk", "lantern"] as const;
    expect(AVATAR_ALL_COLOR_NAMES).toHaveLength(14);
    for (const family of families) {
      let expected = firstChoice(family, ui.picture().color);
      await ui.press(`creature-${family}`);
      expect(ui.picture()).toEqual(expected);
      const parts = Object.entries<readonly string[]>(AVATAR_PARTS[family]);
      const ids = [
        ...families,
        ...parts.flatMap(([part, values]) => values.map((value) => `${part}-${value}`)),
        ...AVATAR_ALL_COLOR_NAMES,
      ];
      expect(ui.creatureOptions().map((node) => node.props.testID)).toEqual(
        ids.map((id) => `creature-${id}`),
      );
      const selected = (ids: readonly string[]) =>
        ids.filter((id) => ui.host(`creature-${id}`).props.accessibilityState.checked);
      expect(selected(families)).toEqual([family]);
      for (const [part, values] of parts) {
        for (const value of values) {
          const id = `${part}-${value}`;
          await ui.press(`creature-${id}`);
          expected = { ...expected, [part]: value };
          expect(ui.picture()).toEqual(expected);
          expect(selected(values.map((v) => `${part}-${v}`))).toEqual([id]);
        }
      }
      for (const color of AVATAR_ALL_COLOR_NAMES) {
        expect(ui.host(`creature-${color}`).props.accessibilityLabel).toBe(COLOR_WORDS[color]);
        await ui.press(`creature-${color}`);
        expected = { ...expected, color };
        expect(ui.picture()).toEqual(expected);
        expect(selected(AVATAR_ALL_COLOR_NAMES)).toEqual([color]);
      }
    }
    expect(ui.send.mock.calls.map(([command]) => command.type)).not.toContain("createBot");
  });
  it.each(["light", "dark"] as const)(
    "F-627: the job input uses the %s theme and a Done key",
    async (scheme) => {
      const theme = themeFor(scheme);
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          createElement(ThemeContext.Provider, {
            value: theme,
            children: createElement(BotJobInput, {
              id: "job",
              label: "What is it for?",
              value: JOB,
              onChange: vi.fn(),
            }),
          }),
        );
      });
      drawn.push(renderer);
      const input = renderer.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "job",
      );
      expect(input.props).toMatchObject({
        returnKeyType: "done",
        submitBehavior: "blurAndSubmit",
        style: { backgroundColor: theme.c["bg-inset"], color: theme.c.text },
      });
    },
  );

  it("F-627: refuses a job that cleans to empty, focuses the field and announces the refusal", async () => {
    const ui = await sheet("openai/model");
    await ui.job("  #  ");
    await ui.press("new-bot-next");
    expect(ui.host("new-bot-job").props.accessibilityLabel).toBe("What is it for?");
    expect(ui.text()).toContain(NEEDS_A_JOB);
    expect(ui.focus).toHaveBeenCalledOnce();
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
      NEEDS_A_JOB,
      { queue: true },
    );
    expect(ui.text()).not.toContain("new-bot-create");
    await ui.job();
    expect(ui.text()).not.toContain(NEEDS_A_JOB);
  });

  it("#8490: a long job stays whole on iPhone and is said, and Next waits until it fits", async () => {
    const ui = await sheet("openai/model");
    const long = "Sorts my mail. ".repeat(40);
    await ui.job(long);
    expect(ui.host("new-bot-job").props.maxLength).toBeUndefined();
    expect(ui.host("new-bot-job").props.value).toBe(long);
    expect(ui.host("new-bot-job-too-long").props.children).toBe(JOB_TOO_LONG);
    await ui.press("new-bot-next");
    expect(ui.focus).toHaveBeenCalledOnce();
    expect(ui.text()).not.toContain("new-bot-create");
    await ui.job();
    expect(ui.text()).not.toContain(JOB_TOO_LONG);
    await ui.press("new-bot-next");
    expect(ui.text()).toContain("new-bot-create");
  });

  it("#8491: on iPhone, Next says that a bot needs a name, and that another bot has it, until the name is edited", async () => {
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [account],
      bots: [plainBot("moss", "Moss")],
    });
    await ui.job();
    for (const [name, problem] of [
      [" ", "A bot needs a name."],
      ["moss", "Another bot is already called Moss."],
    ] as const) {
      await ui.type(name);
      expect(ui.text()).not.toContain("new-bot-name-error");
      await ui.press("new-bot-next");
      expect(ui.host("new-bot-name-error").props.children).toBe(problem);
      expect(ui.text()).not.toContain("new-bot-create");
    }
    await ui.type("Fern");
    expect(ui.text()).not.toContain("new-bot-name-error");
    await ui.press("new-bot-next");
    expect(ui.text()).toContain("new-bot-create");
  });

  it("#8492: on iPhone, New bot takes a ready account while another is still being checked, and keeps it", async () => {
    const slow = { ...account, id: "openai:home", label: "Home", status: null } as GatewayAccount;
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [account, slow],
      accountsStatus: "loading",
    });
    await ui.job();
    await ui.press("new-bot-next");
    // Not chosen for the person: the one still being checked may be the one they want.
    expect(ui.radio("OpenAI · Work").props.accessibilityState.checked).toBe(false);
    expect(ui.radio("OpenAI · Home").props.accessibilityState).toMatchObject({ disabled: true });
    expect(ui.radio("OpenAI · Home").props.accessibilityLabel).toContain("Checking…");
    await act(async () => ui.radio("OpenAI · Work").props.onPress({ nativeEvent: {} }));
    expect(ui.host("new-bot-create").props.disabled).toBeFalsy();
    await ui.setAccounts([account, { ...slow, status: "ok" }], undefined, "ready");
    expect(ui.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
    expect(ui.radio("OpenAI · Home").props.accessibilityState.disabled).toBeFalsy();
  });

  it.each([true, false])(
    "F-627: a replacement bot cannot inherit the removed bot's setup (automatic: %s)",
    async (automatic) => {
      const task = botMainConversation("first", undefined);
      const other = botMainConversation("second", undefined);
      const original = setupState();
      let state = original;
      const send = vi.fn().mockResolvedValue({ messageId: "queued-id" });
      const asks = createSetupAsks(() => state, send, vi.fn());
      asks.created(task.botId, newBotSetup(task.botId, JOB, stamp, automatic));
      asks.created(other.botId, newBotSetup(other.botId, "Sorts books.", stamp, false));
      const stale = asks.forTask(task, state)!;

      state = { ...original, bots: [], discovery: { ...original.discovery, botsRead: null } };
      asks.reconcile();
      expect(asks.forTask(task, state)).toBeNull();
      await stale.ask();
      state = original;
      expect(asks.forTask(task, state)?.state).toBe(automatic ? "send" : "unasked");

      state = { ...original, bots: original.bots.filter((bot) => bot.id !== task.botId) };
      asks.reconcile();
      state = { ...original, bots: original.bots.map((bot) => ({ ...bot })) };
      asks.reconcile();
      expect(asks.forTask(task, state)).toBeNull();
      await stale.ask();
      expect(send).not.toHaveBeenCalled();
      expect(asks.forTask(other, state)?.state).toBe("unasked");
    },
  );

  it("F-627: completing another creation with the same ID and no setup retires the old button", async () => {
    const state = setupState();
    const task = botMainConversation("first", undefined);
    const send = vi.fn();
    const asks = createSetupAsks(() => state, send, vi.fn());
    asks.created(task.botId, newBotSetup(task.botId, JOB, stamp, true));
    const stale = asks.forTask(task, state)!;
    asks.created(task.botId);
    await stale.ask();
    expect(send).not.toHaveBeenCalled();
    expect(asks.forTask(task, state)).toBeNull();
  });

  it("F-627: an unsent setup follows the listed main key and a stale button sends nothing", async () => {
    const fallback = botMainConversation("first", undefined);
    const listed = { ...fallback, key: "agent:first:primary", sessionId: "listed-session" };
    let state = setupState();
    const send = vi.fn().mockResolvedValue({ messageId: "queued-id" });
    const asks = createSetupAsks(() => state, send, vi.fn());
    asks.created("first", newBotSetup("first", JOB, stamp, true));
    const early = asks.forTask(fallback, state)!;
    state = { ...state, tasksByBot: { first: [listed] } };
    await early.ask();
    expect(send).not.toHaveBeenCalled();
    expect(asks.forTask(fallback, state)).toBeNull();
    const current = asks.forTask(listed, state);
    expect(current?.state).toBe("send");
    await current!.ask();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "sendSetupMessage",
      key: listed.key,
      text: setupMessage(JOB),
      stamp,
      id: expect.any(String),
    });
  });

  it("F-627: a pre-queue refusal ignores presses from a stale task or another gateway", async () => {
    const task = { ...botMainConversation("first", undefined), sessionId: "original" };
    let state = {
      ...setupState(),
      tasksByBot: { first: [task] },
    };
    const send = vi.fn().mockRejectedValue(new Error("Access refused"));
    const asks = createSetupAsks(() => state, send, vi.fn());
    asks.created(task.botId, newBotSetup(task.botId, JOB, stamp, true));
    await asks.forTask(task, state)!.ask();
    const retry = asks.forTask(task, state)!;
    expect(retry.state).toBe("unasked");
    expect(asks.forTask({ ...task, isMain: false }, state)).toBeNull();
    const original = state;
    for (const swapped of [
      { ...original, connection: { ...original.connection, gatewayId: "other" } },
      { ...original, connection: { ...original.connection, target: stamp.target + 1 } },
      { ...original, tasksByBot: { first: [{ ...task, sessionId: "another" }] } },
      { ...original, tasksByBot: { first: [{ ...task, key: "another" }] } },
    ]) {
      state = swapped;
      expect(asks.forTask(task, state)).toBeNull();
      await retry.ask();
    }
    expect(send).toHaveBeenCalledTimes(1);
    state = original;
    await retry.ask();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({
      type: "sendSetupMessage",
      key: task.key,
      text: setupMessage(JOB),
      stamp,
      id: expect.any(String),
    });
  });

  it("F-627: after a pre-queue refusal only a fresh press can send to a replacement main conversation", async () => {
    const original = { ...botMainConversation("first", undefined), sessionId: "original-session" };
    const replacement = { ...original, key: "agent:first:primary", sessionId: "new-session" };
    let state = {
      ...setupState(),
      tasksByBot: { first: [original] },
    };
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("Access refused"))
      .mockResolvedValue({ messageId: "queued-id" });
    const asks = createSetupAsks(() => state, send, vi.fn());
    asks.created(original.botId, newBotSetup(original.botId, JOB, stamp, true));
    await asks.forTask(original, state)!.ask();
    const stale = asks.forTask(original, state)!;
    state = { ...state, tasksByBot: { first: [replacement] } };
    asks.reconcile();
    await stale.ask();
    expect(send).toHaveBeenCalledTimes(1);
    const button = asks.forTask(replacement, state);
    expect(button?.state).toBe("unasked");
    await Promise.all([button!.ask(), button!.ask()]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({
      type: "sendSetupMessage",
      key: replacement.key,
      text: setupMessage(JOB),
      stamp,
      id: expect.any(String),
    });
  });

  it("F-035 F-520: sends no untouched picture and embeds a chosen creature in a PNG", async () => {
    const capture = vi.fn(async () => creaturePng);
    expect(await drawBotPicture(null, capture)).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    const choice = firstChoice("shellfolk", "black");
    expect(choiceFromPicture(await drawBotPicture(choice, capture))).toEqual(choice);
  });

  it("F-472: starts without a choice when the default model names no shared account", async () => {
    for (const model of ["openai/model", "openai/model@openai:private"]) {
      const ui = await sheet(model);
      await ui.job();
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

  it("on the engine: the one account that can answer is chosen with no line, several ask to choose one, and the gateway's choice is gone", async () => {
    const opened = async (accounts: GatewayAccount[]) => {
      const ui = await sheet(null, true, { engine: true, accounts });
      await ui.job();
      await ui.press("new-bot-next");
      expect(ui.text()).not.toMatch(/Let the gateway choose|on your gateway|gateway's default/);
      return ui;
    };
    const one = await opened([account]);
    expect(one.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
    expect(one.text()).not.toContain("Choose an account");
    const two = await opened([account, { ...account, id: "openai:home", label: "Home" }]);
    expect(two.radio("OpenAI · Work").props.accessibilityState.checked).toBe(false);
    expect(two.text()).toContain("Choose an account.");
  });

  it("on the engine at the accessibility sizes: the note to choose an account is left out, and a note that adds to the page's sentence stays", async () => {
    const opened = async (accounts: GatewayAccount[]) => {
      const ui = await sheet(null, true, { engine: true, accounts });
      await ui.job();
      await ui.press("new-bot-next");
      return ui;
    };
    const home = { ...account, id: "openai:home", label: "Home" };
    const notHere = { ...home, status: "not-found" } as GatewayAccount;
    // The largest standard size (23/17) keeps it; the first accessibility size (28/17) doesn't.
    dimensions.fontScale = 23 / 17;
    expect((await opened([account, home])).text()).toContain("Choose an account.");
    dimensions.fontScale = 28 / 17;
    expect((await opened([account, home])).text()).not.toContain("Choose an account");
    expect(
      (await opened([{ ...account, status: "missing" } as GatewayAccount, notHere])).text(),
    ).toContain("Sign in to OpenAI on Garden Mac first, in Clawtrate on your computer.");
  });

  it("on the engine: only an account that can answer is chosen for you; with none that can, nothing is, Create stays off and the line says where to set one up", async () => {
    const opened = async (accounts: GatewayAccount[]) => {
      const ui = await sheet(null, true, { engine: true, accounts });
      await ui.job();
      await ui.press("new-bot-next");
      return ui;
    };
    const home = { ...account, id: "openai:home", label: "Home" };
    const notHere = { ...home, status: "not-found" } as GatewayAccount;
    // In either order: the account that can answer is chosen, not the first one.
    for (const order of [
      [account, notHere],
      [notHere, account],
    ]) {
      const mixed = await opened(order);
      expect(mixed.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
      expect(mixed.radio("OpenAI · Home").props.accessibilityState.checked).toBe(false);
    }
    for (const status of ["unchecked", "not-found", "missing"] as const) {
      const none = await opened([{ ...account, status } as GatewayAccount, notHere]);
      expect(none.radio("OpenAI · Work").props.accessibilityState.checked).toBe(false);
      expect(none.host("new-bot-create").props.disabled).toBe(true);
      expect(none.text()).toContain(
        status === "not-found"
          ? "Set up an agent on Garden Mac first, in Clawtrate on your computer."
          : "Sign in to OpenAI on Garden Mac first, in Clawtrate on your computer.",
      );
    }
  });

  it("F-472: chooses the shared account named by the gateway and sends its model and effort", async () => {
    const ui = await sheet("openai/model@openai:work");
    await ui.job();
    await ui.press("new-bot-next");
    expect(ui.radio("OpenAI · Work").props.accessibilityState.checked).toBe(true);
    expect(ui.text()).toContain("Chosen because the gateway's default model names it.");
    await ui.press("new-bot-create");
    expect(ui.send).toHaveBeenCalledWith({
      type: "createBot",
      name: "Fern",
      avatar: expect.stringMatching(/^data:image\/png;base64,/),
      job: JOB,
      account: account.id,
      provider: "openai",
      model: "model",
      effort: "high",
      stamp: { gatewayId: stamp.gatewayId, target: stamp.target },
    });
    expect(ui.created).toHaveBeenCalledExactlyOnceWith(
      "test-bot",
      newBotSetup("test-bot", JOB, { gatewayId: stamp.gatewayId, target: stamp.target }, true),
    );
  });

  it("#3829: New bot shows each agent's default model by name and sends its id", async () => {
    const models = KNOWN_AGENTS.flatMap((agent) =>
      agentModels(agent, { sequence: 0, bots: [], tasks: [], subscriptions: [] }),
    );
    for (const provider of KNOWN_AGENTS) {
      const ui = await sheet(null, true, {
        engine: true,
        accounts: [{ ...account, id: `${provider}:work`, provider }],
        models,
      });
      await ui.job();
      await ui.press("new-bot-next");
      expect(ui.text()).toContain(defaultModelName(provider));
      await ui.press("new-bot-create");
      expect(ui.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "createBot", provider, model: "default" }),
      );
    }
  });

  it("#3747: on the engine New bot asks first unless the person lets it work without asking", async () => {
    const made = async (choose?: string) => {
      const ui = await sheet("openai/model", true, { engine: true });
      await ui.job();
      await ui.press("new-bot-next");
      expect(ui.radio("Ask me first").props.accessibilityState.checked).toBe(true);
      expect(ui.radio("Let it work without asking").props.accessibilityState.checked).toBe(false);
      if (choose) await ui.press(choose);
      await ui.press("new-bot-create");
      return ui.send.mock.calls.find(([command]) => command.type === "createBot")![0];
    };
    expect(await made()).toMatchObject({ permissions: "ask" });
    expect(await made("new-bot-ask-first-full")).toMatchObject({ permissions: "full" });
    // On a gateway nothing keeps it, and nothing is offered.
    const gateway = await sheet("openai/model");
    await gateway.job();
    await gateway.press("new-bot-next");
    expect(gateway.text()).not.toContain("Ask me first");
  });

  it("where the agent's bots can't ask before changes yet, New bot keeps the choice in sight and off, says why, and chooses nothing", async () => {
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [{ ...account, id: "opencode:work", provider: "opencode", asksNotYet: true }],
      models: agentModels("opencode", { sequence: 0, bots: [], tasks: [], subscriptions: [] }),
    });
    await ui.job();
    await ui.press("new-bot-next");
    const ask = ui.radio("Ask me first").props;
    expect(ask.disabled).toBe(true);
    expect(ask.accessibilityState.checked).toBe(false);
    const free = ui.radio("Let it work without asking");
    expect(free.props.accessibilityState.checked).toBe(false);
    const inkOf = (choice: typeof free) =>
      (choice.find((node) => String(node.type) === "Text").props.style as { color?: string }[])[0];
    expect(inkOf(ui.radio("Ask me first"))?.color).not.toBe(inkOf(free)?.color);
    expect(ui.text()).toContain(
      "Asking before changes doesn't work with OpenCode on Windows yet. Choose another agent, or give",
    );
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    await ui.press("new-bot-ask-first-full");
    expect(ui.text()).not.toContain("Choose another agent");
    await ui.press("new-bot-create");
    expect(ui.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "createBot", permissions: "full" }),
    );
  });

  it("#5616: on an agent that decides by itself when it asks, New bot says so in the place of Ask before changes", async () => {
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [{ ...account, id: "kiro:work", provider: "kiro" }],
      models: agentModels("kiro", { sequence: 0, bots: [], tasks: [], subscriptions: [] }),
      engineAgents: [{ agent: "kiro", canAskFirst: false }] as ClawtrateState["engineAgents"],
    });
    await ui.job();
    await ui.press("new-bot-next");
    expect(ui.host("new-bot-decides-itself").props.children).toBe("Kiro decides this itself.");
    expect(ui.text()).toContain("Ask before changes");
    expect(ui.text()).not.toContain("Ask me first");
    await ui.press("new-bot-create");
    expect(ui.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "createBot", provider: "kiro", permissions: "full" }),
    );
  });

  it("#1430: Create pressed again after a lost answer goes under the same id and opens the bot made", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    ui.send.mockImplementation(engineCreates(ui.send.getMockImplementation()!));
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(ui.text()).toContain("Could not create the bot. Please try again.");
    await ui.press("new-bot-create");
    const [first, again] = creates(ui.send);
    expect(first!.commandId).toEqual(expect.any(String));
    expect(again!.commandId).toBe(first!.commandId);
    expect(ui.created).toHaveBeenCalledExactlyOnceWith(
      "test-bot",
      newBotSetup(
        "test-bot",
        JOB,
        { gatewayId: stamp.gatewayId, target: stamp.target },
        true,
        true,
      ),
    );
  });

  it("#1430: a Create after the form changed is a new Create, under a new id", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    ui.send.mockImplementation(engineCreates(ui.send.getMockImplementation()!));
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    await ui.press("new-bot-back");
    await ui.type("Other bot");
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    const [first, other] = creates(ui.send);
    expect(other).toMatchObject({ name: "Other bot", commandId: expect.any(String) });
    expect(other!.commandId).not.toBe(first!.commandId);
    expect(ui.created).toHaveBeenCalledOnce();
  });

  it("#5572: on the engine a refused Create says the engine's reason, in the desktop's words", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    const answer = ui.send.getMockImplementation()!;
    ui.send.mockImplementation(async (command) => {
      if (command.type === "createBot") throw new Error("Another bot is already called Test bot.");
      return answer(command);
    });
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(ui.text()).toContain(
      "Couldn't create Test bot. Another bot is already called Test bot.",
    );
    expect(ui.text()).not.toContain("Could not create the bot.");
    expect(ui.host("new-bot-create").props.disabled).toBe(false);
  });

  it("#8522: an account you added is checked as New bot opens, and Create turns on once it is", async () => {
    const work = { ...account, id: "openai:work", title: "Work" };
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [{ ...work, ownSignIn: "unchecked" }],
    });
    expect(ui.send).toHaveBeenCalledWith({ type: "refreshAccounts", named: true });
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    expect(ui.text()).toContain("hasn't been checked yet, so it can't run this bot.");
    await ui.setAccounts([{ ...work, ownSignIn: "ready" }]);
    expect(ui.host("new-bot-create").props.disabled).toBe(false);
    expect(ui.text()).not.toContain("hasn't been checked yet");
  });

  it("#5572: on the engine an account whose agent can't answer says why on its row and can't be chosen, and one chosen that stops answering keeps Create off and says why", async () => {
    const plan = (provider: string, status: string) => ({
      ...account,
      id: `${provider}:plan`,
      provider,
      label: "Personal",
      status,
    });
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [plan("codex", "ok"), plan("claude", "missing")],
      models: ["codex", "claude"].map((provider) => ({
        provider,
        id: "model",
        name: null,
        available: true,
        levels: [],
        defaultLevel: null,
      })),
    });
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    const codex = () => ui.radio("Codex · Personal").props;
    const claude = () => ui.radio("Claude · Personal").props;
    expect(claude().accessibilityLabel).toContain("Not signed in");
    expect(claude()).toMatchObject({ disabled: true, accessibilityState: { checked: false } });
    expect(codex()).toMatchObject({ disabled: false, accessibilityState: { checked: true } });
    expect(ui.host("new-bot-create").props.disabled).toBe(false);
    // Codex signs out while it is chosen; Claude Code goes from the computer.
    await ui.setAccounts([plan("codex", "missing"), plan("claude", "not-found")]);
    expect(claude().accessibilityLabel).toContain("Not on Garden Mac");
    expect(codex()).toMatchObject({ disabled: true, accessibilityState: { checked: true } });
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    expect(ui.host("new-bot-cant-run").props.children).toBe(
      "Codex isn't signed in on Garden Mac, so it can't run this bot.",
    );
  });

  it("#5572: on the engine an OpenCode too old or on version 2 says so on its row and can't be chosen, and one chosen says the desktop's line under Create", async () => {
    const plan = (label: string, more: object = {}) => ({
      ...account,
      id: `opencode:${label}`,
      provider: "opencode",
      label,
      status: "ok",
      ...more,
    });
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [
        plan("Work"),
        plan("Old", { programNeeds: "runs" }),
        plan("New", { programUntried: 2 }),
      ],
      models: [
        {
          provider: "opencode",
          id: "model",
          name: null,
          available: true,
          levels: [],
          defaultLevel: null,
        },
      ],
    });
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    const row = (label: string) => ui.radio(`OpenCode · ${label}`).props;
    expect(row("Old").accessibilityLabel).toContain("Needs an update");
    expect(row("New").accessibilityLabel).toContain("Version 2 doesn't work yet");
    expect(row("Old")).toMatchObject({ disabled: true, accessibilityState: { checked: false } });
    expect(row("New")).toMatchObject({ disabled: true, accessibilityState: { checked: false } });
    expect(row("Work")).toMatchObject({ disabled: false, accessibilityState: { checked: true } });
    expect(ui.host("new-bot-create").props.disabled).toBe(false);
    // The one chosen goes to version 2, then is too old for a run.
    await ui.setAccounts([plan("Work", { programUntried: 2 })]);
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    expect(ui.host("new-bot-cant-run").props.children).toBe("OpenCode 2 can't run this bot yet.");
    await ui.setAccounts([plan("Work", { programNeeds: "runs" })]);
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    expect(ui.host("new-bot-cant-run").props.children).toBe(
      "OpenCode on Garden Mac needs an update, so it can't run this bot.",
    );
  });

  it.each([
    ["a gateway", undefined],
    ["the engine", true],
  ] as const)("Create and set up's ask on %s", async (_, engine) => {
    // Nearly the most a bot's job keeps.
    const long = `Keeps my reading list. ${"Notes every book. ".repeat(20)}`.trim();
    const ui = await sheet("openai/model", true, engine ? { engine } : undefined);
    await ui.type("Test bot");
    await ui.job(long);
    await ui.press("new-bot-next");
    // On the engine its one account is chosen already, and there is no gateway to choose.
    if (!engine) await ui.press("new-bot-gateway-choice");
    await ui.press("new-bot-create");
    const [, ask] = ui.created.mock.lastCall!;
    if (engine) {
      // Its job is already the bot's own instructions: the ask doesn't repeat it.
      expect(ask.text).toBe(MADE_SETUP_ASK);
      expect(ask.text).not.toContain("Keeps my reading list.");
    } else {
      expect(ask.text).toBe(setupMessage(long));
      expect(ask.text).toContain(long);
    }
    expect(ask).toMatchObject({
      botId: "test-bot",
      stamp: { gatewayId: stamp.gatewayId, target: stamp.target },
      state: "send",
    });
  });

  it("F-034: the foot follows creating, the slow notice, failure and a successful retry", async () => {
    const ui = await sheet("openai/model");
    await ui.type("Test bot");
    await ui.job();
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
      "The gateway didn't confirm whether it made your bot. Create and set up checks before trying again.",
    );
    expect(ui.text()).not.toContain("Could not create the bot.");
    expect(ui.radio("Let the gateway choose").props.accessibilityState.checked).toBe(true);
    ui.creation(Promise.resolve({ botId: "test-bot", missing: [] }));
    await ui.press("new-bot-create");
    expect(ui.created).toHaveBeenCalledExactlyOnceWith(
      "test-bot",
      newBotSetup("test-bot", JOB, { gatewayId: stamp.gatewayId, target: stamp.target }, true),
    );
  });

  it.each([
    { gatewayId: stamp.gatewayId, botId: "test-bot", match: true },
    { gatewayId: "another-gateway", botId: "test-bot", match: false },
    { gatewayId: stamp.gatewayId, botId: "another-bot", match: false },
  ])(
    "F-627: Finish identifies the submitted job after reconnecting to $gatewayId with $botId",
    async ({ gatewayId, botId, match }) => {
      const ui = await sheet("openai/model");
      await ui.type("Test bot");
      await ui.job();
      const editDraft = ui.host("new-bot-job").props.onChangeText;
      await ui.press("new-bot-next");
      await ui.press("new-bot-gateway-choice");
      const partial: BotCreationState = {
        name: "Test bot",
        botId: "test-bot",
        missing: ["job"],
        status: "partial",
        error: null,
        slow: false,
        uncertain: false,
      };
      ui.creation(Promise.resolve({ botId: "test-bot", missing: ["job"] }));
      await ui.press("new-bot-create");
      await ui.coreCreation(partial);
      await ui.setOpen(false);
      await act(async () => editDraft("Changed since Create."));
      await ui.reconnect(gatewayId);
      await ui.coreCreation({ ...partial, botId });
      await ui.setOpen(true);
      expect(ui.text()).not.toContain("new-bot-back");
      expect(ui.text()).not.toContain("new-bot-job");
      ui.creation(Promise.resolve({ botId, missing: [] }));
      await ui.press("new-bot-finish");
      const ask = match
        ? newBotSetup("test-bot", JOB, { gatewayId, target: stamp.target + 1 }, false)
        : undefined;
      expect(ui.created).toHaveBeenCalledExactlyOnceWith(botId, ask);
    },
  );

  it("F-034 F-035: Back and reopening keep the draft. A successful Create clears it", async () => {
    const ui = await sheet("openai/model");
    await ui.type("Test bot");
    await ui.press("new-bot-picture");
    await ui.press("creature-lantern");
    await ui.press("creature-pink");
    await ui.job();
    await ui.press("new-bot-next");
    await ui.press("new-bot-gateway-choice");
    await ui.press("new-bot-back");
    await ui.press("new-bot-close");
    await ui.setOpen(false);
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Test bot");
    await ui.press("new-bot-picture");
    expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
    expect(ui.host("creature-pink").props.accessibilityState.checked).toBe(true);
    await ui.job();
    await ui.press("new-bot-next");
    expect(ui.radio("Let the gateway choose").props.accessibilityState.checked).toBe(true);
    // Select the first creature with its colours again in a fresh draft after Create.
    // The native capture is checked separately, so create with an untouched picture here.
    const untouched = await sheet("openai/model");
    await untouched.type("Test bot");
    await untouched.job();
    await untouched.press("new-bot-next");
    await untouched.press("new-bot-gateway-choice");
    await untouched.press("new-bot-create");
    expect(untouched.host("new-bot-name").props.value).toBe("");
  });

  it("#5777: New bot opened from a bot's suggestion is filled in, and its Create names the card", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    expect(ui.host("new-bot-name").props.value).toBe("Maple");
    expect(ui.host("new-bot-job").props.value).toBe(JOB);
    expect(ui.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "createBot" }));
    await ui.type("Willow");
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(creates(ui.send)).toEqual([
      expect.objectContaining({ name: "Willow", job: JOB, proposal: SUGGESTION }),
    ]);
  });

  it("#5777: with the card used elsewhere meanwhile, New bot says the engine's sentence and keeps what is there, and the next press makes an ordinary bot", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    const answer = ui.send.getMockImplementation()!;
    ui.send.mockImplementation(async (command) => {
      if (command.type === "createBot" && command.proposal) throw new Error(BOT_PROPOSAL_ANSWERED);
      return answer(command);
    });
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(ui.text()).toContain(BOT_PROPOSAL_ANSWERED);
    expect(ui.text()).not.toContain("Could not create the bot");
    expect(ui.created).not.toHaveBeenCalled();
    await ui.press("new-bot-back");
    expect(ui.host("new-bot-name").props.value).toBe("Maple");
    expect(ui.host("new-bot-job").props.value).toBe(JOB);
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    const [refused, ordinary] = creates(ui.send);
    expect(refused).toMatchObject({ name: "Maple", proposal: SUGGESTION });
    expect(ordinary).toMatchObject({ name: "Maple", job: JOB });
    expect(ordinary).not.toHaveProperty("proposal");
    expect(ordinary!.commandId).not.toBe(refused!.commandId);
    expect(ui.created).toHaveBeenCalledOnce();
  });

  it("#8274: reopening New bot resumes a refused suggestion before the draft it put aside", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    await ui.type("Fern");
    await ui.job("Tends the orchard.");
    await ui.leave();
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.type("Willow");
    await ui.job("Plans the week.");
    await ui.press("new-bot-next");
    ui.send.mockRejectedValueOnce(new Error(BOT_PROPOSAL_ANSWERED));
    await ui.press("new-bot-create");
    expect(ui.text()).toContain(BOT_PROPOSAL_ANSWERED);
    await ui.leave();
    await ui.setOpen(true);
    await ui.press("new-bot-create");
    const retry = creates(ui.send).at(-1);
    expect(retry).toMatchObject({ name: "Willow", job: "Plans the week." });
    expect(retry).not.toHaveProperty("proposal");
    await ui.leave();
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
    expect(ui.host("new-bot-job").props.value).toBe("Tends the orchard.");
  });

  it("#8274: creating an ordinary bot after a suggestion is refused restores my own New bot draft", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    await ui.type("Fern");
    await ui.job("Tends the orchard.");
    await ui.leave();
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.press("new-bot-next");
    ui.send.mockRejectedValueOnce(new Error(BOT_PROPOSAL_ANSWERED));
    await ui.press("new-bot-create");
    expect(ui.text()).toContain(BOT_PROPOSAL_ANSWERED);
    await ui.press("new-bot-create");
    expect(ui.created).toHaveBeenCalledOnce();
    await ui.leave();
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
    expect(ui.host("new-bot-job").props.value).toBe("Tends the orchard.");
  });

  it("#5777: a suggestion goes when New bot is left or makes its bot, and the person's own draft is there again", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    await ui.type("Fern");
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    expect(ui.host("new-bot-name").props.value).toBe("Maple");
    await ui.leave();
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(ui.created).toHaveBeenCalledOnce();
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
    // The person's own stays when New bot is left.
    await ui.leave();
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
  });

  it("#5864: what was typed over a bot's suggestion is there again when its card is set up after New bot was left, until its bot is made", async () => {
    const ui = await sheet("openai/model", true, { engine: true });
    await ui.type("Fern");
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    await ui.type("Willow");
    await ui.job("Keeps my reading list and my notes.");
    await ui.leave();
    await ui.setOpen(true);
    expect(ui.host("new-bot-name").props.value).toBe("Fern");
    await ui.leave();
    // Another card starts from its own words.
    await ui.suggest({
      name: "Birch",
      job: JOB,
      proposal: { messageId: "m-birch", proposalId: "p" },
    });
    expect(ui.host("new-bot-name").props.value).toBe("Birch");
    await ui.leave();
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    expect(ui.host("new-bot-name").props.value).toBe("Willow");
    expect(ui.host("new-bot-job").props.value).toBe("Keeps my reading list and my notes.");
    await ui.press("new-bot-next");
    await ui.press("new-bot-create");
    expect(creates(ui.send)).toEqual([
      expect.objectContaining({ name: "Willow", proposal: SUGGESTION }),
    ]);
    await ui.leave();
    await ui.suggest({ name: "Maple", job: JOB, proposal: SUGGESTION });
    expect(ui.host("new-bot-name").props.value).toBe("Maple");
  });

  it("F-692: with no accounts, points to desktop Settings › Accounts and reads accounts again in place", async () => {
    const ui = await sheet(null, true, { accounts: [] });
    await ui.type("Test bot");
    await ui.job();
    await ui.press("new-bot-next");
    expect(ui.text()).toContain("No accounts yet");
    expect(ui.host("new-bot-no-accounts-pointer").props.children).toBe(NO_ACCOUNTS_POINTER);
    expect(NO_ACCOUNTS_POINTER).toContain("Settings › Accounts");
    expect(ui.host("new-bot-refresh-accounts").props.accessibilityLabel).toBe(READ_ACCOUNTS_AGAIN);
    expect(ui.radio("Let the gateway choose").props.accessibilityLabel).toContain(
      "No fixed account. The gateway picks an account for each run, as its account order allows.",
    );

    ui.send.mockClear();
    const reading = Promise.withResolvers<void>();
    ui.refreshResult(reading.promise);
    await ui.press("new-bot-refresh-accounts");
    expect(ui.send).toHaveBeenCalledExactlyOnceWith({
      type: "refreshAccounts",
      named: true,
    });
    expect(ui.host("new-bot-refresh-accounts").props.accessibilityLabel).toBe(READING_ACCOUNTS);
    expect(ui.host("new-bot-refresh-accounts").props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    // A second press while reading sends nothing more.
    await ui.press("new-bot-refresh-accounts");
    expect(ui.send).toHaveBeenCalledOnce();

    ui.refreshResult(null);
    await act(async () => reading.resolve());
    expect(ui.host("new-bot-refresh-accounts").props.accessibilityLabel).toBe(READ_ACCOUNTS_AGAIN);

    await ui.setAccounts([account]);
    expect(ui.text()).not.toContain("No accounts yet");
    expect(ui.text()).not.toContain(NO_ACCOUNTS_POINTER);
    expect(ui.radio("OpenAI · Work").props.accessibilityLabel).not.toContain("openai:work");
  });
});

it("F-627: the phone reads the job, and saves in place on the read's stamp", async () => {
  let connection: ClawtrateState["connection"] = {
    ...initialState.connection,
    ...stamp,
    status: "connected",
    gatewayUrl: "wss://gateway.example",
    canOperate: true,
    canManage: false,
  };
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "setBotJob" ? { job: command.job } : undefined,
  );
  const load = vi.fn(async () => ({ job: JOB, stamp }));
  const runtime = {
    send,
    drafts: createDrafts(memoryStorage()),
    redact: (text: string) => text,
    client: {
      store: {
        get: () => ({ connection, discovery: { botsRead: stamp }, bots: [{ id: "test-bot" }] }),
      },
    },
  } as unknown as Runtime;
  const bot = { id: "test-bot", name: "Test bot" } as Bot;
  const element = () =>
    createElement(RuntimeContext.Provider, {
      value: runtime,
      children: createElement(BotJob, { bot, connection, scope: "read-1", load }),
    });
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element());
  });
  drawn.push(renderer);
  const find = (id: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  const press = (id: string) => act(async () => find(id)[0]!.props.onPress({ nativeEvent: {} }));
  expect(load).toHaveBeenCalledOnce();
  expect(find("bot-job-value")[0]!.props.children).toBe(JOB);
  expect(find("bot-job-change")).toHaveLength(0);
  expect(find("bot-job-access")[0]?.props.accessibilityLabel).toBe(
    "Admin access needed. Creating a bot changes the gateway's settings.",
  );

  connection = { ...connection, canManage: true };
  await act(async () => renderer.update(element()));
  await press("bot-job-change");
  const field = find("bot-job-field")[0]!;
  expect(field.props.accessibilityLabel).toBe("What Test bot is for");
  await act(async () => field.props.onChangeText(" ## "));
  await press("bot-job-save");
  expect(JSON.stringify(renderer.toJSON())).toContain(NEEDS_A_JOB);
  expect(send).not.toHaveBeenCalled();
  // #8490: never the first 400 characters of it.
  await act(async () => field.props.onChangeText("Keeps my notes. ".repeat(40)));
  await press("bot-job-save");
  expect(find("bot-job-field-too-long")[0]!.props.children).toBe(JOB_TOO_LONG);
  expect(send).not.toHaveBeenCalled();
  await act(async () => field.props.onChangeText("  Keeps my notes.  "));
  await press("bot-job-save");
  expect(send).toHaveBeenLastCalledWith({
    type: "setBotJob",
    botId: bot.id,
    job: "Keeps my notes.",
    expected: jobDigest(JOB),
    stamp,
  });
  expect(find("bot-job-value")[0]!.props.children).toBe("Keeps my notes.");
});

it("F-627: Save writes nothing until the job is changed, and a masked job opens empty so its dots are never saved", async () => {
  const secret = "sk-test-0123456789abcdefghijklmnop";
  const connection: ClawtrateState["connection"] = {
    ...initialState.connection,
    ...stamp,
    status: "connected",
    gatewayUrl: "wss://gateway.example",
    canOperate: true,
    canManage: true,
  };
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "setBotJob" ? { job: command.job } : undefined,
  );
  const draw = async (job: string) => {
    const runtime = {
      send,
      drafts: createDrafts(memoryStorage()),
      redact: (text: string) => text.replaceAll(secret, "••••"),
      client: {
        store: {
          get: () => ({ connection, discovery: { botsRead: stamp }, bots: [{ id: "test-bot" }] }),
        },
      },
    } as unknown as Runtime;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(RuntimeContext.Provider, {
          value: runtime,
          children: createElement(BotJob, {
            bot: { id: "test-bot", name: "Test bot" } as Bot,
            connection,
            scope: "read-1",
            load: async () => ({ job, stamp }),
          }),
        }),
      );
    });
    drawn.push(renderer);
    const find = (id: string) =>
      renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    await act(async () => find("bot-job-change")[0]!.props.onPress({ nativeEvent: {} }));
    return find;
  };

  const plain = await draw(JOB);
  expect(plain("bot-job-field")[0]!.props.value).toBe(JOB);
  expect(plain("bot-job-masked")).toHaveLength(0);
  await act(async () => plain("bot-job-save")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send).not.toHaveBeenCalled();

  const masked = await draw(`Posts with ${secret} each morning.`);
  expect(masked("bot-job-field")[0]!.props.value).toBe("");
  expect(masked("bot-job-masked")).toHaveLength(1);
  await act(async () => masked("bot-job-save")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send).not.toHaveBeenCalled();
  await act(async () => masked("bot-job-field")[0]!.props.onChangeText("Posts each morning."));
  await act(async () => masked("bot-job-save")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "setBotJob",
    botId: "test-bot",
    job: "Posts each morning.",
    expected: jobDigest(`Posts with ${secret} each morning.`),
    stamp,
  });
  expect(JSON.stringify(send.mock.calls)).not.toContain("••••");
});

describe("#5740: OpenCode's free models in New bot on iPhone", () => {
  const LINE =
    "The companies behind these models may use your chats to improve them. Don't send anything private.";
  const openCode: GatewayAccount = {
    ...account,
    id: "opencode:opencode",
    provider: "opencode",
    label: null,
    status: "unknown",
    freeModels: "offered",
  };
  const words = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(words).join("");
  const opened = async (connection?: Partial<ClawtrateState["connection"]>) => {
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [openCode],
      ...(connection && { connection }),
    });
    await ui.job();
    await ui.press("new-bot-next");
    return ui;
  };

  it("#5740: under OpenCode, while it can't be used yet, New bot says what its free models may do with chats above Use free models, and nothing chooses them by itself", async () => {
    const ui = await opened();
    expect(words(ui.host("new-bot-free-models-opencode:opencode"))).toBe(`${LINE}Use free models`);
    // The only agent there, and still not chosen, nor its free models; no sign-in is asked for.
    expect(ui.radio("OpenCode").props.accessibilityState.checked).toBe(false);
    expect(ui.text()).toContain("OpenCode isn't set up on Garden Mac, so it can't run this bot.");
    expect(ui.text()).not.toContain("Sign in to OpenCode");
    expect(ui.send.mock.calls.map(([command]) => command.type)).not.toContain("useFreeModels");
    await ui.press("new-bot-free-models-opencode:opencode-use");
    expect(ui.send).toHaveBeenLastCalledWith({ type: "useFreeModels" });
  });

  it("#5740: in New bot only the owner can choose OpenCode's free models; anyone else reads why", async () => {
    const ui = await opened({ cantRunComputer: true });
    expect(words(ui.host("new-bot-free-models-opencode:opencode"))).toBe(
      "Not set up. Only the owner can do this.",
    );
    expect(ui.text()).not.toContain("Use free models");
  });
});

describe("Setting up an agent in New bot", () => {
  const codex = { ...account, id: "codex:codex", provider: "codex", status: "not-found" } as const;
  const missing = {
    agent: "codex",
    state: "not-found",
    canInstall: true,
    installCommand: "install codex",
  } as EngineAgent;
  const open = async (engineAgents: EngineAgent[], connection = {}) => {
    const ui = await sheet(null, true, {
      engine: true,
      accounts: [codex],
      engineAgents,
      connection,
      models: [
        {
          provider: "codex",
          id: "model",
          name: null,
          available: true,
          levels: [],
          defaultLevel: null,
        },
      ],
    });
    await ui.type("Pip");
    await ui.job();
    const face = ui.picture();
    await ui.press("new-bot-next");
    return { ...ui, face };
  };

  it("#8262: choosing Claude after setup keeps that choice when only Codex can answer later", async () => {
    const ui = await open([missing]);
    const ready = { ...codex, status: "ok" } as const;
    const claude = { ...ready, id: "claude:claude", provider: "claude" };
    await ui.setAccounts([ready, claude]);
    await act(async () => ui.radio("Claude").props.onPress({ nativeEvent: {} }));
    expect(ui.radio("Claude").props.accessibilityState.checked).toBe(true);
    await ui.setAccounts([ready, { ...claude, status: "missing" }]);
    expect(ui.radio("Claude").props.accessibilityState.checked).toBe(true);
    expect(ui.radio("Codex").props.accessibilityState.checked).toBe(false);
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
  });

  it("#8262: New bot keeps the device code when another agent becomes ready during sign-in", async () => {
    const row = { ...missing, state: "not-signed-in", canSignIn: true } as const;
    const ui = await open([row]);
    ui.send.mockResolvedValueOnce({
      result: "started",
      way: "device",
      id: "s1",
      code: "ABCD-5678",
      url: "https://example.invalid/code",
      expiresAt: Date.now() + 60_000,
    });
    await ui.press("setup-sign-in-codex");
    const claude = { ...codex, id: "claude:claude", provider: "claude", status: "ok" } as const;
    await ui.setAccounts([{ ...codex, status: "missing" }, claude], [{ ...row, signingIn: true }]);
    expect(ui.text()).toContain("ABCD-5678");
    await ui.setAccounts(
      [{ ...codex, status: "ok" }, claude],
      [{ ...row, state: "ready", lastSignInId: "s1", lastSignIn: "finished" }],
    );
    expect(ui.text()).not.toContain("ABCD-5678");
    expect(ui.radio("Claude").props.accessibilityState.checked).toBe(false);
  });

  it("#8262: losing the reply to a pasted code stops that sign-in by reference and offers a fresh start without resending the code", async () => {
    const row = { agent: "claude", state: "not-signed-in", canSignIn: true } as EngineAgent;
    const ui = await open([row], { clientId: "phone" });
    const start = {
      result: "started",
      way: "paste",
      id: "s1",
      url: "https://example.invalid/sign-in",
      expiresAt: Date.now() + 60_000,
    };
    ui.send.mockResolvedValueOnce(start);
    await ui.press("setup-sign-in-claude");
    const sent = (type: BridgeCommand["type"]) =>
      ui.send.mock.calls.map(([cmd]) => cmd).filter((cmd) => cmd.type === type);
    const first = sent("signInAgent")[0]!;
    expect(first).toMatchObject({ agent: "claude", away: true, ref: expect.any(String) });
    await ui.setAccounts(
      [{ ...codex, provider: "claude", id: "claude:claude", status: "missing" }],
      [{ ...row, signingIn: true, signingInId: "s1" }],
    );
    await act(async () => ui.host("setup-paste").props.onChangeText("code-456"));
    const reply = Promise.withResolvers<unknown>();
    ui.send.mockImplementationOnce(() => reply.promise);
    await ui.press("setup-send");
    await ui.status("disconnected");
    await act(async () => reply.reject(new Error("Connection lost")));
    await ui.status("connected");
    expect(sent("stopAgentSignIn")).toEqual([{ ...first, type: "stopAgentSignIn" }]);
    expect(ui.host("setup-sign-in-claude").props.disabled).toBe(false);
    ui.send.mockResolvedValueOnce({ ...start, id: "s2" });
    await ui.press("setup-sign-in-claude");
    expect(sent("signInAgent")).toHaveLength(2);
    expect(ui.host("setup-paste").props.value).toBe("");
    expect(sent("sendAgentSignInCode")).toEqual([
      { type: "sendAgentSignInCode", agent: "claude", code: "code-456" },
    ]);
  });

  it("#8262: New bot installs once, signs in by device code and continues with the same name, job and picture only once ready", async () => {
    const ui = await open([missing]);
    expect(ui.text()).not.toContain("in Clawtrate on your computer");
    const install = ui.host("setup-install-codex");
    expect(install.props.accessibilityLabel).toBe("Install Codex on Garden Mac");
    const answer = Promise.withResolvers<unknown>();
    ui.send.mockImplementationOnce(() => answer.promise);
    await act(async () => {
      install.props.onPress({ nativeEvent: {} });
      install.props.onPress({ nativeEvent: {} });
    });
    expect(ui.send.mock.calls.filter(([cmd]) => cmd.type === "installAgent")).toEqual([
      [{ type: "installAgent", agent: "codex" }],
    ]);
    await act(async () => answer.resolve({ result: "installed" }));
    expect(ui.send).toHaveBeenLastCalledWith({ type: "refreshAccounts", fresh: true });
    const found = { ...missing, state: "not-signed-in", canSignIn: true } as const;
    await ui.setAccounts([{ ...codex, status: "missing" }], [found]);
    ui.send.mockResolvedValueOnce({
      result: "started",
      way: "device",
      id: "s1",
      url: "https://example.invalid/code",
      code: "ABCD-1234",
      expiresAt: Date.now() + 60_000,
    });
    const signIn = ui.host("setup-sign-in-codex");
    await act(async () => {
      signIn.props.onPress({ nativeEvent: {} });
      signIn.props.onPress({ nativeEvent: {} });
    });
    expect(ui.send.mock.calls.filter(([cmd]) => cmd.type === "signInAgent")).toEqual([
      [{ type: "signInAgent", agent: "codex", away: true }],
    ]);
    expect(ui.text()).toContain("ABCD-1234");
    expect(ui.host("new-bot-create").props.disabled).toBe(true);
    await ui.setAccounts(
      [{ ...codex, status: "ok" }],
      [{ ...found, state: "ready", lastSignInId: "s1", lastSignIn: "finished" }],
    );
    expect(ui.text()).not.toContain("ABCD-1234");
    expect(ui.radio("Codex").props.accessibilityState.checked).toBe(true);
    await ui.press("new-bot-create");
    const [made] = creates(ui.send);
    expect(made).toMatchObject({ name: "Pip", job: JOB, account: "codex:codex" });
    expect(choiceFromPicture(made!.avatar)).toEqual(ui.face);
  });

  it("#8262: Kiro asks which account to sign in with and never starts it on a different computer", async () => {
    const rows = [
      {
        agent: "kiro",
        state: "not-signed-in",
        signsInBy: "code",
        signInAccounts: ["github", "google"],
      } as EngineAgent,
    ];
    const ui = await open(rows);
    await ui.press("setup-sign-in-kiro");
    const [sheet, choose] = chooser.mock.calls.at(-1)!;
    expect(sheet.options).toEqual(["GitHub", "Google", "Cancel"]);
    await ui.reconnect("another");
    await act(async () => choose(0));
    expect(ui.send.mock.calls.some(([cmd]) => cmd.type === "signInAgent")).toBe(false);
    const back = await open(rows);
    await back.press("setup-sign-in-kiro");
    back.send.mockResolvedValueOnce({ result: "failed", reason: "other", line: "Try later." });
    await act(async () => chooser.mock.calls.at(-1)![1](1));
    expect(back.send).toHaveBeenLastCalledWith({
      type: "signInAgent",
      agent: "kiro",
      away: true,
      account: "google",
    });
    expect(back.text()).toContain("Try later.");
  });

  it("#8262: choosing free models in setup goes once and only to the computer that offered them", async () => {
    const row = { agent: "opencode", state: "unknown", freeModels: "offered" } as EngineAgent;
    const ui = await open([row]);
    await ui.setAccounts([
      {
        ...codex,
        provider: "opencode",
        id: "opencode:opencode",
        status: "unknown",
        freeModels: "offered",
      },
    ]);
    const use = ui.host("setup-free-models-use").props;
    await act(async () => {
      use.onPress({ nativeEvent: {} });
      use.onPress({ nativeEvent: {} });
    });
    await ui.reconnect("another");
    await act(async () => use.onPress({ nativeEvent: {} }));
    expect(ui.send.mock.calls.filter(([cmd]) => cmd.type === "useFreeModels")).toHaveLength(1);
  });

  it("#8931: free models that take one press come before the agents still to install", async () => {
    const ui = await open([
      missing,
      { agent: "opencode", state: "unknown", freeModels: "offered" } as EngineAgent,
    ]);
    await ui.setAccounts([
      {
        ...codex,
        provider: "opencode",
        id: "opencode:opencode",
        status: "unknown",
        freeModels: "offered",
      },
    ]);
    const text = ui.text();
    expect(text).toContain("setup-install-codex");
    expect(text.indexOf("setup-free-models")).toBeLessThan(text.indexOf("setup-install-codex"));
  });

  it("#8262: manual setup names the computer, offers both commands and checks again, while a manager sees who can set it up", async () => {
    dimensions.fontScale = 3;
    const rows = [
      { ...missing, canInstall: false },
      { agent: "kiro", state: "not-signed-in", signInCommand: "kiro-cli login" } as EngineAgent,
    ];
    const ui = await open(rows);
    expect(ui.text()).not.toContain("setup-install-codex");
    expect(ui.text()).not.toContain("setup-sign-in-kiro");
    await ui.press("setup-other-ways-kiro");
    await ui.press("setup-other-ways-codex");
    expect(ui.host("setup-copy-kiro").props.accessibilityLabel).toBe("Copy kiro-cli login");
    expect(ui.host("setup-copy-codex").props.accessibilityLabel).toBe("Copy install codex");
    await ui.press("setup-check");
    expect(ui.send).toHaveBeenLastCalledWith({ type: "refreshAccounts", fresh: true });
    for (const access of [{ cantRunComputer: true }, { canManage: false }, { onlyReads: true }]) {
      const other = await open([missing], access);
      expect(other.text()).toContain("Only the owner can do this.");
      expect(other.text()).not.toContain("setup-install-codex");
    }
  });

  it("#5684: setup on iPhone says that a PC's Codex can't be started, with the maker's command and Check again", async () => {
    const row = { ...missing, canInstall: false };
    const ui = await open([{ ...row, launcherRefused: true }]);
    expect(ui.text()).toContain(
      "Clawtrate found Codex on Garden Mac but can't start this copy. Install Codex from OpenAI, then press Check again.",
    );
    expect(ui.text()).not.toContain("can't install it on");
    expect(ui.text()).not.toContain("setup-install-codex");
    await ui.press("setup-other-ways-codex");
    expect(ui.host("setup-copy-codex").props.accessibilityLabel).toBe("Copy install codex");
    expect(ui.host("setup-check").props.disabled).toBeFalsy();
    const without = await open([row]);
    expect(without.text()).toContain("Clawtrate can't install it on Garden Mac.");
  });

  it("#8988: a PC's missing Claude Code and Codex lead with the command on iPhone, and say which program it is", async () => {
    for (const [agent, name, app, command] of [
      ["claude", "Claude Code", "Claude", "irm https://claude.ai/install.ps1 | iex"],
      ["codex", "Codex", "ChatGPT", "irm https://chatgpt.com/codex/install.ps1 | iex"],
    ] as const) {
      const row = { ...missing, agent, canInstall: false, installCommand: command } as EngineAgent;
      const ui = await open([row]);
      expect(ui.text()).toContain(`Install ${name}`);
      expect(ui.text()).toContain("Clawtrate can't install it on Garden Mac.");
      expect(ui.text()).toContain(
        `Clawtrate uses ${name}, not the ${app} desktop app. Run this in PowerShell, then press Check again.`,
      );
      expect(ui.host(`setup-copy-${agent}`).props.accessibilityLabel).toBe(`Copy ${command}`);
      expect(ui.text()).not.toContain(`setup-other-ways-${agent}`);
      const refused = await open([{ ...row, launcherRefused: true }]);
      expect(refused.text()).toContain(
        `Clawtrate found ${name} on Garden Mac but can't start this copy.`,
      );
      expect(refused.text()).not.toContain(`Install ${name} from`);
    }
  });

  it("#8989: a Claude Code that doesn't start says so on iPhone, with the command that installs it again, and Check again that finds the same copy says so", async () => {
    for (const [command, where] of [
      ["irm https://claude.ai/install.ps1 | iex", "PowerShell"],
      ["curl -fsSL https://claude.ai/install.sh | bash", "Terminal"],
    ] as const) {
      const row = {
        ...{ agent: "claude", state: "unchecked", doesntStart: true, sameCopy: true },
        ...{ canInstall: false, installCommand: command },
      } as EngineAgent;
      const ui = await open([row]);
      expect(ui.text()).toContain("Claude Code is installed, but it doesn't start.");
      expect(ui.text()).toContain(
        `Run this in ${where} to install it again, then press Check again.`,
      );
      expect(ui.host("setup-copy-claude").props.accessibilityLabel).toBe(`Copy ${command}`);
      expect(ui.text()).not.toContain("Couldn't check");
      expect(ui.text()).not.toContain("still finds the old copy");
      await ui.press("setup-check");
      expect(ui.text()).toContain("Clawtrate still finds the old copy first.");
    }
  });

  it("#8714: setting up an agent on iPhone leads with its button, and a command stands only under Other ways, closed", async () => {
    const ui = await open([
      { ...missing, installUnfinished: true },
      { agent: "claude", state: "not-found", canInstall: false, installCommand: "install claude" },
      { agent: "kiro", state: "not-signed-in", signInCommand: "kiro-cli login" },
    ] as EngineAgent[]);
    expect(ui.host("setup-install-codex").props.accessibilityLabel).toBe(
      "Install Codex on Garden Mac",
    );
    expect(ui.text()).toContain("Clawtrate can't install it on Garden Mac.");
    expect(ui.text()).toContain("Kiro isn't signed in on Garden Mac.");
    for (const [agent, maker, command] of [
      ["codex", "OpenAI", "install codex"],
      ["claude", "Anthropic", "install claude"],
      ["kiro", "Kiro", "kiro-cli login"],
    ]) {
      const line = `Run ${maker}'s command in Terminal, then press Check again.`;
      const ways = () => ui.host(`setup-other-ways-${agent}`).props;
      expect(ways().accessibilityState).toEqual({ expanded: false });
      expect(ui.text()).not.toContain(line);
      expect(ui.text()).not.toContain(`setup-copy-${agent}`);
      await ui.press(`setup-other-ways-${agent}`);
      expect(ways().accessibilityState).toEqual({ expanded: true });
      expect(ui.text()).toContain(line);
      expect(ui.host(`setup-copy-${agent}`).props.accessibilityLabel).toBe(`Copy ${command}`);
    }
  });

  it("#6986: signing in to pi on iPhone says to type /login in pi, and installing it keeps the usual line", async () => {
    const ui = await open([
      { agent: "pi", state: "not-signed-in", signInCommand: "pi" } as EngineAgent,
      {
        ...missing,
        agent: "opencode",
        state: "not-found",
        canInstall: false,
        installCommand: "curl -fsSL https://opencode.ai/install | bash",
      },
    ]);
    await ui.press("setup-other-ways-pi");
    expect(ui.text()).toContain(
      "Run this in Terminal, type /login and choose a provider, then press Check again.",
    );
    expect(ui.text()).not.toContain("Run pi's command in Terminal");
    expect(ui.host("setup-copy-pi").props.accessibilityLabel).toBe("Copy pi");
    await ui.press("setup-other-ways-opencode");
    expect(ui.text()).toContain("Run OpenCode's command in Terminal, then press Check again.");
  });

  it("#8657: npm's command for a Windows computer names Node.js and PowerShell, and copies exactly", async () => {
    const command = "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1";
    const ui = await open([
      { agent: "opencode", state: "not-found", canInstall: false, installCommand: command },
      { agent: "claude", state: "not-found", canInstall: false, installCommand: "install claude" },
    ] as EngineAgent[]);
    // OpenCode's row leads with it: nothing to open first.
    expect(ui.text()).toContain("Install OpenCode");
    expect(ui.text()).not.toContain("setup-other-ways-opencode");
    expect(ui.text()).toContain(
      "If you don't have Node.js, install it from nodejs.org first. Then run OpenCode's command in PowerShell and press Check again.",
    );
    expect(ui.host("setup-copy-opencode").props.accessibilityLabel).toBe(`Copy ${command}`);
    await ui.press("setup-other-ways-claude");
    expect(ui.text().match(/Node\.js/gu)).toHaveLength(1);
  });

  it("#8657: each command for a Windows computer names PowerShell, a sign-in's too, and Terminal for any other", async () => {
    const says = async (installCommand: string, state: string) => {
      const ui = await open([
        { ...missing, state, canInstall: false, installCommand, signInCommand: "codex login" },
      ] as EngineAgent[]);
      // On Windows a missing Codex leads with its command: nothing to open first.
      if (ui.text().includes("setup-other-ways-codex")) await ui.press("setup-other-ways-codex");
      return ui.text();
    };
    for (const [state, line] of [
      [
        "not-found",
        "Clawtrate uses Codex, not the ChatGPT desktop app. Run this in PowerShell, then press Check again.",
      ],
      ["not-signed-in", "Run OpenAI's command in PowerShell, then press Check again."],
    ] as const) {
      expect(await says("irm https://chatgpt.com/codex/install.ps1 | iex", state)).toContain(line);
      expect(await says("curl -fsSL https://chatgpt.com/codex/install.sh | sh", state)).toContain(
        "Run OpenAI's command in Terminal, then press Check again.",
      );
    }
  });

  it("#8657: Check again that finds nothing on a Windows computer names the Clawtrate to open again, and only then", async () => {
    const command = "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1";
    const openCode = {
      agent: "opencode",
      state: "not-found",
      canInstall: false,
      installCommand: command,
    } as EngineAgent;
    const ui = await open([openCode, missing]);
    const line = "If you just installed it, quit Clawtrate on Garden Mac and open it again.";
    expect(ui.text()).not.toContain(line);
    await ui.press("setup-check");
    expect(ui.text()).toContain(line);
    // One of them is there now: it isn't said of the other.
    await ui.setAccounts([codex], [openCode, { ...missing, state: "not-signed-in" }]);
    expect(ui.text()).not.toContain(line);
    // An engine from before gave npm's line on a Mac too.
    const older = { ...openCode, installCommand: "npm install -g opencode-ai@1" };
    for (const rows of [[missing], [older, missing]]) {
      const mac = await open(rows);
      await mac.press("setup-check");
      expect(mac.text()).not.toContain("If you just installed it");
    }
  });

  it("#8657: npm's line from an older engine on a Mac leaves OpenCode's row on the iPhone as it was, and names Terminal", async () => {
    const command = "npm install -g opencode-ai@1";
    const ui = await open([
      { agent: "opencode", state: "not-found", canInstall: false, installCommand: command },
    ] as EngineAgent[]);
    expect(ui.text()).not.toMatch(/Install OpenCode|Node\.js/u);
    await ui.press("setup-other-ways-opencode");
    expect(ui.text()).toContain("Run OpenCode's command in Terminal, then press Check again.");
    expect(ui.host("setup-copy-opencode").props.accessibilityLabel).toBe(`Copy ${command}`);
  });

  describe("after Check again on a Windows computer", () => {
    const LINE = "If you just installed it, quit Clawtrate on Garden Mac and open it again.";
    const openCode = {
      agent: "opencode",
      state: "not-found",
      canInstall: false,
      installCommand: "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
    } as EngineAgent;
    const claude = { agent: "claude", state: "not-signed-in", canSignIn: true } as EngineAgent;
    const looking = (row: EngineAgent): EngineAgent => ({ ...row, state: "looking" });

    it("#8657: pressed while the agents were already being looked at, the first press says it, also with Claude Code there all along", async () => {
      const ui = await open([claude, openCode]);
      await ui.setAccounts([codex], [looking(claude), looking(openCode)]);
      await ui.press("setup-check");
      expect(ui.text()).not.toContain(LINE);
      await ui.setAccounts([codex], [claude, openCode]);
      expect(ui.text()).toContain(LINE);
    });

    it("#8657: a Check again that got no answer says nothing", async () => {
      const ui = await open([openCode]);
      ui.send.mockRejectedValueOnce(new Error("Connection lost"));
      await ui.press("setup-check");
      expect(ui.send).toHaveBeenLastCalledWith({ type: "refreshAccounts", fresh: true });
      expect(ui.text()).not.toContain(LINE);
      await ui.press("setup-check");
      expect(ui.text()).toContain(LINE);
    });

    it("#8657: VoiceOver reads it once, as it comes", async () => {
      const read = () =>
        vi
          .mocked(AccessibilityInfo.announceForAccessibilityWithOptions)
          .mock.calls.filter(([words]) => words === LINE);
      const before = read().length;
      const ui = await open([openCode]);
      expect(read()).toHaveLength(before);
      await ui.press("setup-check");
      await ui.setAccounts([codex], [{ ...openCode }]);
      expect(read()).toHaveLength(before + 1);
      expect(read().at(-1)).toEqual([LINE, { queue: true }]);
    });
  });

  it("#8657: the long sign-in line wraps in full above Copy at the iPhone's largest text, and Copy takes it as one line", async () => {
    dimensions.fontScale = 3.1;
    for (const [agent, command] of [
      ["opencode", 'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& opencode auth login"'],
      ["copilot", 'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& copilot login"'],
    ] as const) {
      const ui = await open([
        {
          ...{ agent, state: "not-signed-in", canSignIn: false, signInCommand: command },
          installCommand: "npm.cmd install -g made-up@1",
        } as EngineAgent,
      ]);
      await ui.press(`setup-other-ways-${agent}`);
      const drawn = ui.labelled(command);
      expect(Object.assign({}, ...[drawn.props.style].flat(9))).toMatchObject({
        alignSelf: "stretch",
      });
      for (const cut of ["numberOfLines", "ellipsizeMode", "maxFontSizeMultiplier"])
        expect(drawn.props[cut], cut).toBeUndefined();
      expect([drawn.props.children].flat().join("").replaceAll("\u2060", "")).toBe(command);
      await ui.press(`setup-copy-${agent}`);
      expect(vi.mocked(Clipboard.setStringAsync)).toHaveBeenLastCalledWith(command);
    }
  });

  it("#8262: setup follows an install elsewhere, offers Update before sign-in and leaves a late press on its original computer", async () => {
    const ui = await open([{ ...missing, installStep: "download" }]);
    expect(ui.text()).toContain("Downloading Codex");
    expect(ui.text()).not.toContain("setup-install-codex");
    await ui.setAccounts(
      [codex],
      [
        {
          ...missing,
          state: "not-signed-in",
          canSignIn: true,
          programNeeds: "runs",
          canUpdate: true,
        },
      ],
    );
    expect(ui.host("update-codex").props.disabled).toBe(false);
    expect(ui.text()).not.toContain("setup-sign-in-codex");
    await ui.setAccounts([codex], [missing]);
    const install = ui.host("setup-install-codex").props;
    ui.send.mockResolvedValueOnce({ result: "failed", reason: "download-failed" });
    await ui.press("setup-install-codex");
    expect(ui.text()).toContain("The download didn't finish.");
    await ui.press("setup-other-ways-codex");
    expect(ui.text()).toContain("Copy install codex");
    await ui.reconnect("other");
    ui.send.mockClear();
    await act(async () => install.onPress({ nativeEvent: {} }));
    expect(ui.send).not.toHaveBeenCalled();
  });
});
