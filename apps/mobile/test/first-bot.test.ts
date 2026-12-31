import {
  AttachmentStore,
  botMainConversation,
  encodeAvatarChoice,
  firstChoice,
  initialState,
  STARTER_BOTS,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayAccount,
  type EngineAgent,
} from "@clawtrate/core";
import { OutcomeUnknownError } from "@clawtrate/engine-client";
import { impactAsync, notificationAsync } from "expo-haptics";
import { createElement } from "react";
import { AccessibilityInfo, Linking } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAttached } from "../src/attached.ts";
import { NavBarScreen, type NavBarScreenValue } from "../src/components/NavBar.tsx";
import { FirstBot } from "../src/screens/FirstBot.tsx";
import { StarterCard } from "../src/components/StarterCard.tsx";
import { createDrafts, draftKey, DRAFTS_KEY, MAX_DRAFTS } from "../src/drafts.ts";
import { questionKey } from "../src/question-drafts.ts";
import { useFirstBot } from "../src/presentation/first-bot.ts";
import { randomLook } from "../src/presentation/new-bot.ts";
import { createSetupAsks } from "../src/setup-asks.ts";
import { creaturePng } from "./fixtures/creature-png.ts";
import { creates, engineCreates } from "./fixtures/engine-creates.ts";
import { plainBot } from "./fixtures/plain-state.ts";
import { memoryStorage } from "./fixtures/waits.ts";

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  AccessibilityInfo: { announceForAccessibilityWithOptions: vi.fn() },
  Linking: { openURL: vi.fn(async () => {}) },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  Keyboard: {
    addListener: () => ({ remove: () => {} }),
    metrics: () => undefined,
    dismiss: vi.fn(),
  },
  useWindowDimensions: () => ({ scale: 3, fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/CreaturePicker.tsx", () => ({
  PictureForCapture: "PictureForCapture",
  CreaturePicker: "CreaturePicker",
  capturePicture: async () => creaturePng,
}));
const runtime = vi.hoisted(() => vi.fn());
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));
const settings = new Map<string, string>();
vi.mock("../src/reads-store.ts", () => ({
  READS_STORE: {
    get: (key: string) => settings.get(key) ?? null,
    set: (key: string, value: string) => settings.set(key, value),
  },
}));
const text = "What is taking up disk space?";
const account = (provider: string): GatewayAccount => ({
  id: provider + ":plan",
  provider,
  label: "Personal",
  title: provider === "codex" ? "Your ChatGPT plan" : "Your Claude plan",
  kind: "subscription",
  made: null,
  type: null,
  status: "ok",
  expiresAt: null,
  keptBy: null,
  logoutSupported: false,
});

async function phone(
  providers = ["codex"],
  gatewayId = "garden",
  bar?: NavBarScreenValue,
  {
    kept,
    storage = memoryStorage(kept && Object.fromEntries(kept.data)),
    pairingId,
    cant = [],
  }: {
    kept?: ReturnType<typeof memoryStorage>;
    storage?: ReturnType<typeof memoryStorage>;
    pairingId?: string;
    cant?: string[];
  } = {},
) {
  const stamp = { gatewayId, target: 1, connectedAt: 3 };
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...stamp,
      ...(pairingId && { pairingId }),
      engine: true,
      computer: "Garden Mac",
      status: "connected",
      canManage: true,
      canOperate: true,
    },
    discovery: { ...initialState.discovery, status: "ready", botsRead: stamp, tasksRead: stamp },
    accounts: {
      ...initialState.accounts,
      readOn: stamp,
      status: "ready",
      modelsStatus: "ready",
      accounts: providers.map((provider) => ({
        ...account(provider),
        ...(cant.includes(provider) && { asksNotYet: true as const }),
      })),
      models: providers.map((provider) => ({
        provider,
        id: "model",
        name: null,
        available: true,
        levels: [],
        defaultLevel: null,
      })),
    },
  };
  const read = () => state;
  // As the app's: following the client's state, so a message that went is no longer kept.
  const drafts = createDrafts(storage, { get: read, subscribe: () => () => {} });
  await drafts.ready;
  const key = drafts.place(state.connection, "first-bot").key;

  const failed = new Set<string>();
  const bot = (id: string) => {
    const listed = state.bots.find((each) => each.id === id);
    return (
      listed && {
        ...listed,
        agent: "codex",
        subscription: "plan",
        createdAt: 1,
        status: failed.has(id) ? "failed" : "ready",
      }
    );
  };
  const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "readBotDelete")
      return {
        botId: command.botId,
        name: bot(command.botId)?.name,
        seen: 8,
        createdAt: 1,
        listed: true,
        sharedWith: [],
        stamp,
      };
    if (command.type === "deleteBot") {
      state = { ...state, bots: state.bots.filter((each) => each.id !== command.botId) };
      failed.delete(command.botId);
      return { kind: "answered" };
    }
    if (command.type === "createBot") {
      const botId = command.name.toLowerCase();
      state = {
        ...state,
        bots: [...state.bots, plainBot(botId, command.name)],
      };
      return { botId, missing: [] };
    }
    return { messageId: "sent" };
  });
  runtime.mockReturnValue({
    work: { bot },
    client: { store: { get: read, subscribe: () => () => {} } },
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
    drafts,
    send,
    redact: (value: string) => value.replaceAll("held-code", "••••"),
    engine: true,
  });
  const asks = createSetupAsks(read, send as Parameters<typeof createSetupAsks>[1], vi.fn());
  let flow!: ReturnType<typeof useFirstBot>;
  function Screens({ layout }: { layout: string }) {
    flow = useFirstBot(state, asks.created);
    if (flow.first)
      return createElement(FirstBot, { key: layout, state, first: flow.first, active: true });
    return flow.starters && createElement(StarterCard, { key: layout, starters: flow.starters });
  }
  let view!: ReactTestRenderer;
  await act(async () => {
    const screens = createElement(Screens, { layout: "phone" });
    view = create(bar ? createElement(NavBarScreen.Provider, { value: bar }, screens) : screens);
  });
  onTestFinished(async () => {
    await act(async () => view.unmount());
  });
  const host = (id: string) =>
    view.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  const press = (id: string) => act(async () => host(id).props.onPress({ nativeEvent: {} }));
  if (!kept) await act(async () => host("composer-field").props.onChangeText(text));
  const redraw = () => act(async () => view.update(createElement(Screens, { layout: "folded" })));
  const capture = async () => creaturePng;
  return {
    get flow() {
      return flow;
    },
    send,
    host,
    failed,
    press,
    read,
    redraw,
    capture,
    revise: (patch: Partial<ClawtrateState>) => {
      state = { ...state, ...patch };
      return redraw();
    },
    submit: () => press("send"),
    words: () => drafts.get(key),
    ask: () => asks.forTask(botMainConversation("juniper", undefined), state),
    drafts,
    storage,
  };
}

/** iOS ends the app: the next launch's drafts, over a copy of what `storage` kept by then. */
async function relaunch(storage: ReturnType<typeof memoryStorage>) {
  const kept = memoryStorage(Object.fromEntries(storage.data));
  const drafts = createDrafts(kept);
  await drafts.ready;
  return { drafts, kept };
}

it("F-005: only a current empty engine roster with manage access offers a first bot", async () => {
  const p = await phone();
  const { connection, discovery } = p.read();
  expect(p.flow.first?.name).toBe("Juniper");
  await p.revise({ discovery: { ...discovery, botsRead: null } });
  expect(p.flow.first).toBeNull();
  await p.revise({ discovery, connection: { ...connection, canManage: false } });
  expect(p.flow.first).toBeNull();
  await p.revise({ connection, bots: [plainBot("ada", "ada")] });
  expect(p.flow.first).toBeNull();
  expect(p.flow.starters).toBeNull();
});

it("#5795: under Home's navigation bar, the first bot's message box measures its room for the keyboard in the window", async () => {
  const keyboardRoom = (p: Awaited<ReturnType<typeof phone>>) => {
    let node = p.host("composer-field");
    while (node.type !== ("KeyboardAvoidingView" as never)) node = node.parent!;
    return node.props.automaticOffset;
  };
  // Home's content starts below the bar: measured from there, the keyboard covered the box.
  expect(
    keyboardRoom(await phone(["codex"], "garden", { setOptions: vi.fn(), holdBack: vi.fn() })),
  ).toBe(true);
  expect(keyboardRoom(await phone())).toBe(false);
});

it("F-005: Runs on offers two radio pills only when both agents are ready and names the chosen plan", async () => {
  const p = await phone(["codex", "claude"]);
  const groups = () => p.host("home").findAllByProps({ accessibilityRole: "radiogroup" });
  const group = groups()[0]!;
  expect(group.props.accessibilityLabel).toBe("Runs on");
  expect(group.props.style.flexDirection).toBe("row");
  const radios = () => group.findAllByProps({ accessibilityRole: "radio" });
  expect(radios().map((radio) => radio.props.accessibilityLabel)).toEqual(["Claude Code", "Codex"]);
  const checked = () => radios().map((radio) => radio.props.accessibilityState.checked);
  expect(checked()).toEqual([false, false]);
  await p.press("first-bot-codex");
  expect(checked()).toEqual([false, true]);
  expect(p.host("first-bot-plan").props.children).toBe("Your ChatGPT plan");
  await p.press("first-bot-claude");
  expect(checked()).toEqual([true, false]);
  expect(p.host("first-bot-plan").props.children).toBe("Your Claude plan");
  const { accounts } = p.read();
  await p.revise({ accounts: { ...accounts, accounts: [account("codex")] } });
  expect(groups()).toHaveLength(0);
  expect(p.flow.first?.account).toBe("codex:plan");
});

it("F-005: the first bot starts from a random look, as New bot does", async () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0.7);
  onTestFinished(() => random.mockRestore());
  const p = await phone(["claude"]);
  expect(p.flow.first?.picture).toEqual(randomLook(() => 0.7));
});

it("F-005: two ready agents need a choice and a fold keeps the picture, name, choice and message", async () => {
  const p = await phone(["claude", "codex"]);
  expect(p.flow.first?.disabled).toBe("Choose what this bot runs on.");
  await p.submit();
  expect(p.host("send").props.disabled).toBe(true);
  expect(p.send.mock.calls.every(([cmd]) => cmd.type === "refreshAccounts")).toBe(true);
  const picture = firstChoice("clawling", "green");
  expect(p.host("composer-field").props.autoFocus).toBe(true);
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  await p.press("first-bot-claude");
  await p.press("first-bot-picture");
  await act(async () => p.flow.first!.patch({ picture }));
  await p.redraw();
  expect(p.flow.first).toMatchObject({
    name: "Pip",
    picture,
    account: "claude:plan",
    disabled: null,
  });
  expect(p.host("composer-field").props.value).toBe(text);
  await p.submit();
  expect(p.send).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Pip", account: "claude:plan" }),
  );
});

it("#8387: a held credential in the first bot's name stays in memory only", async () => {
  const p = await phone();
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip held-code"));
  expect(p.flow.first?.name).toBe("Pip held-code");
  expect(p.storage.data.get(DRAFTS_KEY)).not.toContain("held-code");
  const back = await phone(["codex"], "garden", undefined, { kept: p.storage });
  expect(back.flow.first?.name).toBe("Juniper");
  expect(back.words()).toBe(text);
});

it("#8387: a failed Keychain read leaves first bot setup usable and recovery keeps the new name", async () => {
  const storage = memoryStorage();
  const read = vi.spyOn(storage, "get").mockRejectedValue(new Error("Unavailable"));
  const p = await phone([], "garden", undefined, { storage });
  const row = { agent: "codex", state: "not-signed-in", canSignIn: true } as EngineAgent;
  await p.revise({ engineAgents: [row] });
  expect(p.flow.first?.setup?.rows).toEqual([row]);
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  expect(p.flow.first?.name).toBe("Pip");
  expect(storage.data.size).toBe(0);
  read.mockRestore();
  await act(async () => p.drafts.reload());
  const back = await phone(["codex"], "garden", undefined, { kept: storage });
  expect(back.flow.first?.name).toBe("Pip");
});

it("#8313: naming the first bot without a message leaves all fifty message drafts on disk", async () => {
  const p = await phone(["codex"], "garden", undefined, { kept: memoryStorage() });
  for (let i = 0; i < MAX_DRAFTS; i++) p.drafts.set(`garden|task-${i}`, "Draft");
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  const back = await phone(["codex"], "garden", undefined, { kept: p.storage });
  expect(back.flow.first?.name).toBe("Pip");
  for (let i = 0; i < MAX_DRAFTS; i++) expect(back.drafts.get(`garden|task-${i}`)).toBe("Draft");
});

it("#8313: opening an older first message leaves it first to give way to the next draft", async () => {
  const kept = memoryStorage();
  const drafts = createDrafts(kept);
  await drafts.ready;
  drafts.set("garden|first-bot", text);
  for (let i = 1; i < MAX_DRAFTS; i++) drafts.set(`garden|task-${i}`, "Draft");
  await drafts.saveBeforePairing();
  const p = await phone(["codex"], "garden", undefined, { kept, pairingId: "phone" });
  expect(p.host("composer-field").props.value).toBe(text);
  await act(async () => p.drafts.set("garden|next", "Next"));
  const back = await relaunch(p.storage);
  expect(back.drafts.get("garden|task-1")).toBe("Draft");
  expect(back.drafts.get("garden|first-bot")).toBe("");
});

it("#8313: the previous app can still read a paired phone's first message", async () => {
  const p = await phone(["codex"], "garden", undefined, { pairingId: "phone" });
  const back = await relaunch(p.storage);
  expect(back.drafts.get("garden|first-bot")).toBe(text);
});

it("#8313: saving the first bot leaves the stored messages, chips, files and questions untouched", async () => {
  const p = await phone(["codex"], "garden", undefined, { kept: memoryStorage() });
  const key = "garden|agent:otto:main";
  p.drafts.set(key, "Tomorrow", {
    kind: "skill",
    name: "notes",
    insert: "/notes",
    description: "",
  });
  p.drafts.setFiles(key, [
    { copy: "copy", name: "note.txt", mimeType: "text/plain", bytes: 5, at: 1 },
  ]);
  p.drafts.questions.update(questionKey(key, "ask_1"), (entry) => ({
    ...entry,
    keepOwn: true,
    choices: { route: { picked: [], own: "Via town" } },
  }));
  await p.drafts.saveBeforePairing();
  const stored = () => JSON.parse(p.storage.data.get(DRAFTS_KEY)!);
  const before = stored();
  expect(before).toMatchObject({
    cards: expect.any(Array),
    chips: expect.any(Object),
    files: expect.any(Object),
  });
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  expect(stored()).toEqual({ ...before, firstBots: expect.any(Object) });
});

it("#8313: a space after the name keeps a Create in doubt under its own id", async () => {
  const p = await phone();
  p.send.mockImplementation(engineCreates(p.send.getMockImplementation()!));
  await p.submit();
  await act(async () => p.host("first-bot-name").props.onChangeText("Juniper "));
  expect(p.flow.first?.name).toBe("Juniper ");
  await p.submit();
  const [first, again] = creates(p.send);
  expect(again!.commandId).toBe(first!.commandId);
  expect(p.read().bots.map((bot) => bot.name)).toEqual(["Juniper"]);
  expect(p.ask()).toMatchObject({ firstMessage: text });
});

it.each([false, true])(
  "#8313: after an uncertain Create a changed name survives restart, including after a refusal (%s)",
  async (refused) => {
    const p = await phone();
    p.send.mockRejectedValueOnce(new OutcomeUnknownError());
    await p.submit();
    await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
    if (refused) {
      p.send.mockRejectedValueOnce(new Error("Refused"));
      await p.submit();
    }
    await p.revise({ bots: [plainBot("juniper", "Juniper")] });
    expect(p.ask()).toBeNull();
    const back = await phone(["codex"], "garden", undefined, { kept: p.storage });
    expect(back.flow.first?.name).toBe("Pip");
    expect(back.words()).toBe(text);
  },
);

it("#8313: the first bot and its message reopen on the same computer and pairing until Create succeeds", async () => {
  const providers = ["codex", "opencode"];
  const options = { pairingId: "phone", cant: ["opencode"] };
  const p = await phone(providers, "garden", undefined, options);
  const picture = firstChoice("clawling", "green");
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  await act(async () => p.flow.first!.patch({ picture }));
  await p.press("first-bot-opencode");
  await p.press("first-bot-full");
  const restart = (kept = p.storage, gateway = "garden", pairingId = "phone") =>
    phone(providers, gateway, undefined, { ...options, kept, pairingId });
  const other = await restart(p.storage, "shed");
  expect(other.host("composer-field").props.value).toBe("");
  expect(other.flow.first).toMatchObject({ name: "Juniper", account: null, full: false });
  const paired = await restart(p.storage, "garden", "new");
  expect(paired.host("composer-field").props.value).toBe(text);
  expect(paired.flow.first).toMatchObject({ name: "Juniper", account: null, full: false });
  // Its new picture is kept with the message, in place of the earlier pairing's form.
  expect(JSON.parse(paired.storage.data.get(DRAFTS_KEY)!).firstBots["garden|first-bot"]).toEqual({
    picture: encodeAvatarChoice(paired.flow.first!.picture),
    pairingId: "new",
    name: "Juniper",
    account: null,
    full: false,
  });
  const back = await restart();
  const { accounts } = back.read();
  await back.revise({ accounts: { ...accounts, readOn: null } });
  expect(back.flow.first).toMatchObject({ account: null, full: false });
  await back.revise({ accounts });
  expect(back.host("composer-field").props.value).toBe(text);
  expect(back.flow.first).toMatchObject({
    name: "Pip",
    picture,
    account: "opencode:plan",
    full: true,
  });
  await back.submit();
  expect(creates(back.send)).toMatchObject([
    { name: "Pip", account: "opencode:plan", permissions: "full" },
  ]);
  const empty = await restart(back.storage);
  expect(empty.host("composer-field").props.value).toBe("");
  expect(empty.flow.first).toMatchObject({ name: "Juniper", account: null, full: false });
});

it("#8313: permission to work without asking belongs only to the offered account that still needs it", async () => {
  const cant = ["codex", "opencode"];
  const p = await phone(["opencode"], "garden", undefined, { cant });
  await p.press("first-bot-full");
  const kept = p.storage;
  const back = await phone(cant, "garden", undefined, { kept, cant });
  expect(back.flow.first).toMatchObject({ account: "opencode:plan", full: true });
  await back.press("first-bot-codex");
  expect(back.flow.first).toMatchObject({ account: "codex:plan", full: false });
  expect(back.host("send").props.disabled).toBe(true);
  const canAsk = await phone(cant, "garden", undefined, { kept });
  expect(canAsk.flow.first).toMatchObject({ account: "opencode:plan", full: false });
  await canAsk.revise({ accounts: back.read().accounts });
  expect(canAsk.flow.first?.full).toBe(false);
  const gone = await phone(["codex", "claude"], "garden", undefined, { kept, cant });
  expect(gone.flow.first).toMatchObject({ account: null, full: false });
  await gone.revise({ accounts: back.read().accounts });
  expect(gone.flow.first?.account).toBeNull();
});

it("#8313: a refused first bot stays even if its message is cleared, but an uncertain Create can be retried only in this launch", async () => {
  const p = await phone();
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  p.send.mockRejectedValueOnce(new Error("Refused"));
  await p.submit();
  await act(async () => p.host("composer-field").props.onChangeText(""));
  const back = await phone(["codex"], "garden", undefined, { kept: p.storage });
  expect(back.flow.first?.name).toBe("Pip");
  await act(async () => back.host("composer-field").props.onChangeText(text));
  back.send.mockRejectedValueOnce(new OutcomeUnknownError());
  await back.submit();
  expect(back.flow.first?.name).toBe("Pip");
  const restarted = await phone(["codex"], "garden", undefined, { kept: back.storage });
  expect(restarted.flow.first?.name).toBe("Juniper");
});

it("where the agent's bots can't ask before changes yet, the first bot waits for the person's choice and is made with it", async () => {
  const p = await phone(["opencode"]);
  const { accounts } = p.read();
  const cant = accounts.accounts.map((each) => ({ ...each, asksNotYet: true as const }));
  await p.revise({ accounts: { ...accounts, accounts: cant } });
  const fact = "Asking before changes doesn't work with OpenCode on Windows yet.";
  const line = `${fact} Choose another agent, or give Juniper full access.`;
  expect(p.flow.first?.disabled).toBe(line);
  expect(p.host("first-bot-asks-not-yet").props.children).toBe(line);
  await p.submit();
  expect(p.send.mock.calls.some(([cmd]) => cmd.type === "createBot")).toBe(false);
  await p.press("first-bot-full");
  expect(p.host("first-bot-asks-not-yet").props.children).toBe(fact);
  await p.submit();
  expect(p.send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "createBot", name: "Juniper", permissions: "full" }),
  );
  // Starter bots would ask, so none is offered.
  expect(p.flow.starters).toBeNull();
});

it("F-005: with nothing ready, Read again keeps the text until a subscription can answer", async () => {
  const p = await phone();
  const { accounts } = p.read();
  await p.revise({
    accounts: { ...accounts, accounts: [{ ...account("codex"), status: "missing" }] },
  });
  expect(p.host("send").props.disabled).toBe(true);
  await p.press("first-bot-refresh");
  expect(p.send).toHaveBeenLastCalledWith({ type: "refreshAccounts", named: true });
  await p.revise({ accounts });
  expect(p.host("composer-field").props.value).toBe(text);
  expect(p.host("send").props.disabled).toBe(false);
});

it("F-005: a bot arriving during picture capture prevents a second first bot", async () => {
  const p = await phone();
  const first = p.flow.first!;
  await p.revise({ bots: [plainBot("pip", "pip")] });
  await act(async () => first.submit(text, p.capture));
  expect(p.send.mock.calls.every(([cmd]) => cmd.type === "refreshAccounts")).toBe(true);
  expect(p.words()).toBe(text);
});

it("F-005 F-052: a refused create keeps the message and offers Send again", async () => {
  const p = await phone();
  p.send.mockRejectedValueOnce(new Error("Refused"));
  await p.submit();
  expect(p.flow.first?.note).toBe("Couldn't create Juniper. Refused");
  expect(p.words()).toBe(text);
  expect(p.ask()).toBeNull();
  await p.submit();
  expect(p.ask()?.state).toBe("send");
});

it("#5572: a refused first bot says the engine's reason, in the desktop's words", async () => {
  const p = await phone();
  p.send.mockRejectedValueOnce(new Error("Another bot is already called Juniper."));
  await p.submit();
  expect(p.flow.first?.note).toBe(
    "Couldn't create Juniper. Another bot is already called Juniper.",
  );
});

it("#8954: VoiceOver hears that the first bot is being made, then why it wasn't", async () => {
  const said = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
  const p = await phone();
  said.mockClear();
  p.send.mockRejectedValueOnce(new Error("Another bot is already called Juniper."));
  await p.submit();
  await p.redraw();
  expect(said.mock.calls.map(([words]) => words)).toContain(
    "Couldn't create Juniper. Another bot is already called Juniper.",
  );
});

it.each([["juniper"], [undefined]])(
  "F-005: a lost create reply with ID %s offers the draft once in the reconnected chat",
  async (id) => {
    const p = await phone();
    const { connection, discovery } = p.read();
    p.send.mockRejectedValueOnce(new OutcomeUnknownError(undefined, id ? [id] : undefined));
    await p.submit();
    expect(p.words()).toBe(text);
    await p.revise({
      connection: { ...connection, status: "disconnected" },
      bots: [plainBot("juniper", "Juniper")],
    });
    expect(p.ask()).toBeNull();
    await p.revise({ connection: { ...connection, connectedAt: 4 } });
    expect(p.words()).toBe(text);
    await p.revise({
      discovery: { ...discovery, botsRead: { ...discovery.botsRead!, connectedAt: 4 } },
    });
    expect(p.ask()).toMatchObject({ state: "unasked", firstMessage: text });
    expect(p.words()).toBe("");
    await p.ask()!.ask();
    await p.redraw();
    expect(p.ask()).toBeNull();
    expect(p.send.mock.calls.filter(([cmd]) => cmd.type === "sendSetupMessage")).toHaveLength(1);
  },
);

it("#1430: Send pressed again after a lost answer goes under the same id and opens the bot made", async () => {
  const p = await phone();
  p.send.mockImplementation(engineCreates(p.send.getMockImplementation()!));
  await p.submit();
  expect(p.flow.first?.note).toBe("Could not create the bot. Please try again.");
  await p.submit();
  const [first, again] = creates(p.send);
  expect(first!.commandId).toEqual(expect.any(String));
  expect(again!.commandId).toBe(first!.commandId);
  expect(p.read().bots.map((bot) => bot.name)).toEqual(["Juniper"]);
  expect(p.ask()).toMatchObject({ state: "send", firstMessage: text });
});

it("#1430: in first setup a Send after the form changed is a new Create, under a new id", async () => {
  const p = await phone();
  p.send.mockImplementation(engineCreates(p.send.getMockImplementation()!));
  await p.submit();
  await act(async () => p.host("first-bot-name").props.onChangeText("Pip"));
  await p.submit();
  const [first, other] = creates(p.send);
  expect(other).toMatchObject({ name: "Pip", commandId: expect.any(String) });
  expect(other!.commandId).not.toBe(first!.commandId);
});

it("F-005: a bot with the same name but a different reserved ID cannot take the message", async () => {
  const p = await phone();
  p.send.mockRejectedValueOnce(new OutcomeUnknownError(undefined, ["juniper-2"]));
  await p.submit();
  await p.revise({ bots: [plainBot("juniper", "Juniper")] });
  expect(p.ask()).toBeNull();
  expect(p.words()).toBe(text);
});

it("F-005: one Send makes the bot once, then a refusal leaves the person's message in its chat for Retry", async () => {
  const p = await phone();
  p.send.mockClear();
  vi.mocked(impactAsync).mockClear();
  vi.mocked(notificationAsync).mockClear();
  const first = p.flow.first!;
  await act(async () => {
    await Promise.all([first.submit(text, p.capture), first.submit(text, p.capture)]);
  });
  expect(p.send.mock.calls.map(([c]) => c.type)).toEqual(["createBot"]);
  expect(p.send.mock.calls[0]![0]).toMatchObject({
    name: "Juniper",
    provider: "codex",
    account: "codex:plan",
    avatar: expect.stringContaining("data:image/png"),
  });
  expect(p.send.mock.calls[0]![0]).not.toHaveProperty("job");
  expect(p.words()).toBe("");
  const ask = p.ask()!;
  p.send.mockRejectedValueOnce(new Error("Refused"));
  await ask.ask();
  expect(impactAsync).toHaveBeenCalledExactlyOnceWith("light");
  expect(notificationAsync).toHaveBeenCalledExactlyOnceWith("error");
  expect(p.ask()).toMatchObject({ state: "unasked", firstMessage: text });
  expect(p.read().bots).toHaveLength(1);
  await p.ask()!.ask();
  expect(p.send.mock.calls.slice(1).map(([c]) => c)).toEqual(
    [1, 2].map(() => expect.objectContaining({ type: "sendSetupMessage", text })),
  );
});

it("#5927: a first message not in its chat yet when iOS ends the app comes back once to the bot's main chat box", async () => {
  const p = await phone();
  await p.submit();
  expect(p.words()).toBe("");
  expect(p.ask()).toMatchObject({ state: "send", firstMessage: text });
  const box = draftKey(p.read().connection, botMainConversation("juniper", undefined).key);
  // iOS ends the app before the main chat has loaded and sent it.
  const back = await relaunch(p.storage);
  expect(back.drafts.get(box)).toBe(text);
  expect(back.drafts.returned(box)).toBe(true);
  // Once: the launch after that has it as the box's draft, not twice.
  expect((await relaunch(back.kept)).drafts.get(box)).toBe(text);

  // Refused, it is offered again in the chat, and still kept.
  p.send.mockRejectedValueOnce(new Error("Refused"));
  await p.ask()!.ask();
  expect(p.ask()).toMatchObject({ state: "unasked", firstMessage: text });
  expect((await relaunch(p.storage)).drafts.get(box)).toBe(text);
  // In the chat, nothing of it comes back.
  await p.ask()!.ask();
  expect(p.ask()).toBeNull();
  expect((await relaunch(p.storage)).drafts.get(box)).toBe("");
});

it("#5927: words typed in the bot's main chat before its first message is offered there stay in its box, after it", async () => {
  const p = await phone();
  const { connection, discovery } = p.read();
  p.send.mockRejectedValueOnce(new OutcomeUnknownError(undefined, ["juniper"]));
  await p.submit();
  await p.revise({
    connection: { ...connection, status: "disconnected" },
    bots: [plainBot("juniper", "Juniper")],
  });
  await p.revise({ connection: { ...connection, connectedAt: 4 } });
  // Listed before this connection's bot list is read: its main chat can be written in meanwhile.
  const box = draftKey(connection, botMainConversation("juniper", undefined).key);
  p.drafts.set(box, "And the logs.");
  await p.revise({
    discovery: { ...discovery, botsRead: { ...discovery.botsRead!, connectedAt: 4 } },
  });
  expect(p.ask()).toMatchObject({ state: "unasked", firstMessage: text });
  expect(p.drafts.get(box)).toBe("And the logs.");
  expect((await relaunch(p.storage)).drafts.get(box)).toBe(`${text}\nAnd the logs.`);
});

it("F-714: starters begin unticked, run in order on the first subscription, and retry only the failed row", async () => {
  const p = await phone();
  await p.submit();
  p.send.mockClear();
  const starters = () => p.flow.starters!;
  expect(starters().ticked).toEqual([]);
  expect(p.host("starters-add").props.disabled).toBe(true);
  await p.press("starter-patch");
  await p.press("starter-scout");
  expect(starters().ticked).toEqual(["scout", "patch"]);
  const gate = Promise.withResolvers<string>();
  p.send.mockRejectedValueOnce(new Error("Refused"));
  let adding!: Promise<void>;
  await act(async () => {
    adding = starters().add(() => gate.promise);
  });
  expect(starters().rows.scout?.at).toBe("creating");
  await act(async () => {
    gate.resolve(creaturePng);
    await adding;
  });
  expect(starters().rows).toMatchObject({ scout: { at: "failed" }, patch: { at: "added" } });
  await act(async () => starters().add(p.capture, "scout"));
  expect(starters().rows.scout?.at).toBe("added");
  expect(p.send.mock.calls.map(([c]) => c)).toEqual(
    [0, 2, 0].map((i) =>
      expect.objectContaining({
        type: "createBot",
        name: STARTER_BOTS[i]!.name,
        job: STARTER_BOTS[i]!.job,
        account: "codex:plan",
        model: "model",
      }),
    ),
  );
});

it("F-714: a starter that finished after losing the reply is Added without another create", async () => {
  const p = await phone();
  await p.submit();
  await p.press("starter-scout");
  p.send.mockRejectedValueOnce(new OutcomeUnknownError(undefined, ["scout-2"]));
  await act(async () => p.flow.starters!.add(p.capture));
  p.send.mockClear();
  await p.revise({
    bots: [...p.read().bots, plainBot("scout-2", "Scout")],
  });
  expect(p.flow.starters!.rows.scout?.at).toBe("added");
  expect(p.send).not.toHaveBeenCalled();
});

it.each(["failed", "unconfirmed"])(
  "F-714: retry requires confirmation before replacing a %s starter reservation",
  async (outcome) => {
    const p = await phone();
    await p.submit();
    await p.press("starter-scout");
    p.send.mockRejectedValueOnce(
      outcome === "failed"
        ? Object.assign(new Error("The bot was not made."), { made: ["scout-2"] })
        : new OutcomeUnknownError(),
    );
    await act(async () => p.flow.starters!.add(p.capture));
    p.send.mockClear();
    p.failed.add("scout-2");
    await p.revise({
      bots: [...p.read().bots, plainBot("scout-2", "Scout")],
    });
    expect(p.send).not.toHaveBeenCalled();
    expect(p.host("starter-retry-scout").props.disabled).toBe(true);
    await act(async () => p.host("starter-confirm-scout").props.onChangeText("Scout"));
    await p.press("starter-retry-scout");
    expect(p.send.mock.calls.map(([cmd]) => cmd.type)).toEqual([
      "readBotDelete",
      "deleteBot",
      "createBot",
    ]);
    expect(p.send.mock.calls[1]![0]).toMatchObject({
      botId: "scout-2",
      deleteFiles: false,
      typed: "Scout",
      seen: 8,
    });
    expect(p.flow.starters!.rows.scout?.at).toBe("added");
  },
);

it("F-714: Not now stays on this phone for this machine alone", async () => {
  const p = await phone(["codex"], "studio");
  await p.submit();
  await p.press("starters-dismiss");
  expect(p.flow.starters).toBeNull();
  const again = await phone(["codex"], "studio");
  await again.submit();
  expect(again.flow.starters).toBeNull();
  const other = await phone(["codex"], "second");
  await other.submit();
  expect(other.flow.starters).not.toBeNull();
});

/** A first bot with only OpenCode on the computer, which waits for its free models to be chosen. */
async function onlyFree() {
  const p = await phone(["opencode"]);
  const { accounts } = p.read();
  const openCode = { ...account("opencode"), status: "unknown", freeModels: "offered" } as const;
  await p.revise({ accounts: { ...accounts, accounts: [openCode] } });
  const words = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(words).join("");
  return { ...p, free: () => words(p.host("first-bot-free-models")) };
}

it("#5740: a first bot with only OpenCode offers Use free models under the line on what they may do with chats, and only that press chooses them", async () => {
  const p = await onlyFree();
  expect(p.free()).toBe(
    "The companies behind these models may use your chats to improve them. Don't send anything private.Use free models",
  );
  expect(p.flow.first?.disabled).toBe(
    "OpenCode isn't set up on Garden Mac, so it can't run this bot.",
  );
  expect(p.host("send").props.disabled).toBe(true);
  expect(p.send.mock.calls.map(([cmd]) => cmd.type)).not.toContain("useFreeModels");
  await p.press("first-bot-free-models-use");
  expect(p.send).toHaveBeenLastCalledWith({ type: "useFreeModels" });
});

it("#5740: on a first bot only the owner can choose OpenCode's free models; anyone else reads why", async () => {
  const p = await onlyFree();
  await p.revise({ connection: { ...p.read().connection, cantRunComputer: true } });
  expect(p.free()).toBe("Not set up. Only the owner can do this.");
  expect(() => p.host("first-bot-free-models-use")).toThrow();
});

it("#8262: the first bot keeps its message, name and picture across the browser and a reconnect, and sends the pasted code once", async () => {
  const p = await phone(["claude"]);
  const { accounts, connection } = p.read();
  const row = { agent: "claude", state: "not-signed-in", canSignIn: true } as EngineAgent;
  await p.revise({
    accounts: {
      ...accounts,
      accounts: [{ ...account("claude"), id: "claude:claude", status: "missing" }],
    },
    engineAgents: [row],
  });
  const picture = firstChoice("clawling", "green");
  await act(async () => p.flow.first!.patch({ name: "Pip", picture }));
  const url = "https://example.invalid/sign-in";
  p.send.mockResolvedValueOnce({
    result: "started",
    id: "s1",
    url,
    way: "paste",
    expiresAt: Date.now() + 60_000,
  });
  await p.press("setup-sign-in-claude");
  expect(p.send).toHaveBeenLastCalledWith({ type: "signInAgent", agent: "claude", away: true });
  expect(Linking.openURL).toHaveBeenCalledWith(url);
  await p.revise({ connection: { ...connection, status: "disconnected" } });
  expect(p.flow.first).toBeNull();
  await p.revise({ connection });
  await act(async () => p.host("setup-paste").props.onChangeText(" code-123 "));
  const button = p.host("setup-send");
  await act(async () => {
    button.props.onPress({ nativeEvent: {} });
    button.props.onPress({ nativeEvent: {} });
  });
  expect(p.send.mock.calls.filter(([cmd]) => cmd.type === "sendAgentSignInCode")).toEqual([
    [{ type: "sendAgentSignInCode", agent: "claude", code: "code-123" }],
  ]);
  await p.revise({
    accounts,
    engineAgents: [{ ...row, state: "ready", lastSignIn: "finished", lastSignInId: "s1" }],
  });
  expect(p.flow.first).toMatchObject({
    name: "Pip",
    picture,
    account: "claude:plan",
    disabled: null,
  });
  expect(p.host("composer-field").props.value).toBe(text);
  expect(p.host("send").props.disabled).toBe(false);
  expect(p.send.mock.calls.some(([cmd]) => cmd.type === "stopAgentSignIn")).toBe(false);
});

it("#8657: on a first bot, what to do after a Check again that found nothing goes when the iPhone moves to another computer", async () => {
  const p = await phone();
  const { accounts, connection, discovery } = p.read();
  const missing = { ...account("codex"), id: "codex:codex", status: "not-found" } as const;
  await p.revise({
    accounts: { ...accounts, accounts: [missing] },
    engineAgents: [
      {
        agent: "opencode",
        state: "not-found",
        canInstall: false,
        installCommand: "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
      },
    ] as EngineAgent[],
  });
  expect(p.flow.first?.setup?.missedNow).toBe(false);
  await p.press("setup-check");
  await p.redraw();
  expect(p.flow.first?.setup?.missedNow).toBe(true);
  const stamp = { gatewayId: "another", target: 2, connectedAt: 4 };
  await p.revise({
    connection: { ...connection, ...stamp },
    discovery: { ...discovery, botsRead: stamp, tasksRead: stamp },
    accounts: { ...accounts, accounts: [missing], readOn: stamp },
  });
  expect(p.host("setup-check")).toBeDefined();
  expect(p.flow.first?.setup?.missedNow).toBe(false);
});

it("#8262: the first bot waits for its device sign-in even when another agent becomes ready", async () => {
  const p = await phone(["codex", "claude"]);
  const { accounts } = p.read();
  const row = { agent: "codex", state: "not-signed-in", canSignIn: true } as EngineAgent;
  const codex = { ...account("codex"), id: "codex:codex", status: "missing" } as const;
  await p.revise({ accounts: { ...accounts, accounts: [codex] }, engineAgents: [row] });
  p.send.mockResolvedValueOnce({
    result: "started",
    id: "s1",
    way: "device",
    code: "ABCD-5678",
    url: "https://example.invalid/code",
    expiresAt: Date.now() + 60_000,
  });
  await p.press("setup-sign-in-codex");
  await p.revise({
    accounts: { ...accounts, accounts: [codex, account("claude")] },
    engineAgents: [{ ...row, signingIn: true }],
  });
  expect(p.flow.first?.setup?.doing).toMatchObject({ step: "device", code: "ABCD-5678" });
  expect(p.host("send").props.disabled).toBe(true);
  await p.revise({
    accounts,
    engineAgents: [{ ...row, state: "ready", lastSignIn: "finished", lastSignInId: "s1" }],
  });
  expect(p.flow.first?.choices).toHaveLength(2);
  expect(p.flow.first?.setup).toBeNull();
});

it("#8492: the first bot can be made on the agent that is ready, and keeps it once the other is checked", async () => {
  const p = await phone(["codex", "claude"]);
  const { accounts } = p.read();
  await p.revise({
    accounts: {
      ...accounts,
      status: "loading",
      accounts: accounts.accounts.map((each) =>
        each.provider === "claude" ? { ...each, status: null } : each,
      ),
    },
  });
  expect(p.flow.first).toMatchObject({ account: "codex:plan", disabled: null });
  expect(p.host("first-bot-checking").props.children).toBe("Still checking the other agents…");
  await p.revise({ accounts });
  expect(p.flow.first).toMatchObject({ account: "codex:plan", disabled: null });
  expect(() => p.host("first-bot-checking")).toThrow();
  await p.submit();
  expect(creates(p.send)).toMatchObject([{ account: "codex:plan" }]);
});

it("#8491: a starter bot with the first bot's name can't be ticked, and its row says why", async () => {
  const p = await phone();
  await act(async () => p.host("first-bot-name").props.onChangeText("Scout"));
  await p.submit();
  const row = () => p.host("starter-scout");
  expect(row().props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  expect(row().props.accessibilityLabel).toContain("Another bot is already called Scout.");
  await p.press("starter-patch");
  expect(p.flow.starters!.ticked).toEqual(["patch"]);
});
