// Where a bot works, on the iPhone (F-046), in the Mac's words and by its rule: the profile's Works
// on menu and Runs on, the sheet that moves a bot, the line of a bot that needs a subscription
// here, and what a chat and Home say while its machine isn't connected. The machines, accounts and
// bots are made up, as the engine's client folds them; a move's answer is the test's.
import {
  DEFAULT_MODEL,
  initialState,
  MAX_WORK_MACHINES,
  type Bot,
  type BotBinding,
  type BridgeCommand,
  type CatalogModel,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type OutgoingMessage,
  type Run,
  type Task,
  type Transcript,
  type WorkMachine,
} from "@clawtrate/core";
import { createElement, Fragment } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUNS_ON_WORDS } from "../../../packages/ui/src/bots/runs-on-words.ts";
import {
  moveSheet,
  seenWords,
  WORKS_ON_WORDS as W,
} from "../../../packages/ui/src/bots/works-on-words.ts";
import {
  MoveSheet,
  NeedsSubscriptionLine,
  useWhereItWorks,
} from "../src/components/WhereItWorks.tsx";
import { homeWork } from "../src/lists.ts";
import { endingRows } from "../src/presentation/endings.ts";
import { OUTBOX_WORDS, spokenState, withOutgoing } from "../src/presentation/outbox.ts";
import { stripFor } from "../src/presentation/strip.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { run as runOf, transcript as transcriptOf } from "./fixtures/run-model.ts";

const alerts = vi.hoisted(() =>
  vi.fn<(title: string, text: string, buttons: { text: string; onPress?: () => void }[]) => void>(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  Alert: { alert: alerts },
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Modal: "Modal",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), dismiss: vi.fn() },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    send,
    redact: (text: string) => text,
    redactExcerpt: (text: string) => text,
  }),
}));

const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>(async () => undefined);
const NOW = Date.UTC(2026, 11, 22, 17, 40);
const SEEN = NOW - 9 * 60_000;

const MACHINES: WorkMachine[] = [
  {
    id: "m-air",
    name: "Spare laptop",
    connected: true,
    lastSeenAt: NOW,
    agents: [
      { agent: "claude", state: "ready" },
      { agent: "codex", state: "not-signed-in" },
    ],
  },
  {
    id: "m-mini",
    name: "Mac mini",
    connected: true,
    lastSeenAt: NOW,
    agents: [
      { agent: "claude", state: "ready" },
      { agent: "codex", state: "ready" },
    ],
  },
  // On an older build: linked, and it hasn't said what is signed in there.
  { id: "m-old", name: "Old laptop", connected: true, lastSeenAt: NOW },
  { id: "m-pro", name: "Studio", connected: false, lastSeenAt: SEEN },
];

const account = (id: string, label: string | null = null) =>
  ({
    id,
    provider: id.split(":")[0]!,
    label,
    status: "ok",
    kind: "subscription",
  }) as GatewayAccount;
const bound = (provider: string, account: string) =>
  ({ botId: "pip", provider, account }) as BotBinding;

/** Pip at home on Codex; this engine's computer has Codex and a named Claude Code sign-in. */
function stateWith(change: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      computer: "Garden Mac",
      canManage: true,
      gatewayId: "engine-a",
      target: 3,
    },
    bots: [
      {
        id: "pip",
        name: "Pip",
        emoji: null,
        avatarUrl: null,
        theme: null,
        model: null,
        isDefault: false,
      },
    ],
    workMachines: MACHINES,
    botsElsewhere: true,
    accounts: {
      ...initialState.accounts,
      status: "ready",
      // "claude" here shares its kind's name with the machines' own: it never chooses there.
      accounts: [account("codex:codex"), account("claude:work", "Work")],
      bindings: [bound("codex", "codex:codex")],
    },
    ...change,
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  send.mockClear();
  alerts.mockClear();
});

async function draw(element: ReturnType<typeof createElement>) {
  await act(async () => {
    view = create(createElement(ThemeContext.Provider, { value: themeFor("dark") }, element));
  });
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const found = (testID: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
const byId = (testID: string) => found(testID)[0]!;
const header = (testID: string) =>
  view!.root.find(
    (node) =>
      node.type === ("Pressable" as ReactTestInstance["type"]) && node.props.testID === testID,
  );
const labelOf = (node: ReactTestInstance) =>
  (node.props.modifiers as { modifier: string; args: unknown[] }[]).find(
    (each) => each.modifier === "accessibilityLabel",
  )?.args[0];
/**
 * Where it works as the profile places it: its section in the form, Runs on alone in the Model
 * group, its sheet beside them.
 */
function WhereItWorks({ bot, state }: { bot: Bot; state: ClawtrateState }) {
  const { section, runsOn, sheet } = useWhereItWorks(bot, state, { header: null, modifiers: [] });
  return createElement(Fragment, null, section, runsOn, sheet);
}
const moves = () => send.mock.calls.filter(([command]) => command.type === "moveBot");
const changes = () => send.mock.calls.filter(([command]) => command.type === "changeBotAccount");

describe("F-046: the move sheet's rule", () => {
  const pip = stateWith().bots[0]!;
  const sheet = (to: string | null, picked?: string | null, change: Partial<ClawtrateState> = {}) =>
    moveSheet({
      bot: { ...pip, ...change.bots?.[0] },
      to,
      machines: change.workMachines ?? MACHINES,
      accounts: stateWith().accounts,
      connection: stateWith().connection,
      picked,
    });

  it("F-046: on iPhone, one sign-in there is chosen already, several wait for a pick, and a sign-in here with a matching name never chooses one there", () => {
    const one = sheet("m-air");
    expect(one.choices).toEqual([
      { account: "claude:claude", agent: "claude", name: "Claude Code" },
    ]);
    expect(one).toMatchObject({ chosen: "claude:claude", canMove: true, states: [] });
    expect(one.title).toBe(W.moveTitle("Pip", "Spare laptop"));
    expect(one.confirm).toBe(W.moveTo("Spare laptop"));
    const several = sheet("m-mini");
    expect(several.choices.map(({ account }) => account)).toEqual(["claude:claude", "codex:codex"]);
    expect(several).toMatchObject({ chosen: null, canMove: false });
    expect(sheet("m-mini", "codex:codex")).toMatchObject({ chosen: "codex:codex", canMove: true });
  });

  it("F-046: on iPhone, a choice that goes away before Move leaves the move uncommitted and says why; a machine away or that hasn't said takes none", () => {
    const signedOut = MACHINES.map((each) =>
      each.id === "m-mini"
        ? { ...each, agents: [{ agent: "claude", state: "ready" as const }] }
        : each,
    );
    const gone = sheet("m-mini", "codex:codex", { workMachines: signedOut });
    expect(gone).toMatchObject({
      chosen: null,
      canMove: false,
      states: [W.notSignedIn("Codex", "Mac mini")],
    });
    expect(sheet("m-old")).toMatchObject({
      choices: [],
      canMove: false,
      states: [W.notReported("Old laptop")],
    });
    expect(W.notReported("Old laptop")).toBe("Old laptop hasn't said what is signed in there");
    expect(sheet("m-pro")).toMatchObject({
      choices: [],
      canMove: false,
      states: [`Studio isn't connected · last seen ${seenWords(SEEN)}`],
    });
  });
});

describe("F-046: on iPhone, a bot's profile", () => {
  it("F-046: on iPhone, only a connection that manages sees Where it works, once a machine works for the engine", async () => {
    const pip = stateWith().bots[0]!;
    await draw(
      createElement(WhereItWorks, {
        bot: pip,
        state: stateWith({ connection: { ...stateWith().connection, canManage: false } }),
      }),
    );
    expect(view!.toJSON()).toBeNull();
    await draw(createElement(WhereItWorks, { bot: pip, state: stateWith({ workMachines: [] }) }));
    expect(found("works-on")).toEqual([]);
    await draw(createElement(WhereItWorks, { bot: pip, state: stateWith() }));
    expect(found("works-on")).toHaveLength(1);
  });

  it("#2535: on iPhone, Works on shows only on an engine that says its bots can work on another computer; one that says nothing, as every release so far, shows none", async () => {
    const { botsElsewhere: _yes, ...silent } = stateWith();
    const pip = silent.bots[0]!;
    await draw(createElement(WhereItWorks, { bot: pip, state: silent }));
    expect(found("works-on")).toEqual([]);
    await draw(createElement(WhereItWorks, { bot: pip, state: stateWith() }));
    expect(found("works-on")).toHaveLength(1);
    expect(found("profile-runs-on")).toHaveLength(1);
  });

  it("#5819: on iPhone, with one computer and two subscriptions signed in there, Runs on stands alone and moves the bot onto the other; with nothing else to choose, or to a connection that doesn't manage, it isn't offered", async () => {
    const single = (change: Partial<ClawtrateState> = {}) =>
      stateWith({ workMachines: [], ...change });
    const pip = single().bots[0]!;
    await draw(createElement(WhereItWorks, { bot: pip, state: single() }));
    expect(found("works-on")).toEqual([]);
    expect(labelOf(byId("profile-runs-on"))).toBe("Runs on, Your ChatGPT plan");
    await act(async () => byId("profile-runs-on").props.onPress({ nativeEvent: {} }));
    expect(textOf(byId("move-bot-title"))).toBe(RUNS_ON_WORDS.sheetTitle("Pip"));
    expect(header("move-bot-confirm").props.disabled).toBe(true);
    await act(async () => byId("move-bot-choice-claude").props.onPress({ nativeEvent: {} }));
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
    // The Mac's Runs on command: another agent starts on its own default model.
    expect(moves()).toEqual([]);
    expect(changes()).toEqual([
      [
        {
          type: "changeBotAccount",
          botId: "pip",
          account: "claude:work",
          provider: "claude",
          model: "",
          effort: null,
          stamp: { gatewayId: "engine-a", target: 3 },
        },
      ],
    ]);

    const alone = { ...single().accounts, accounts: [account("codex:codex")] };
    const signedOut = {
      ...single().accounts,
      accounts: [account("codex:codex"), { ...account("claude:claude"), status: "missing" }],
    } as ClawtrateState["accounts"];
    for (const state of [
      single({ accounts: alone }),
      single({ accounts: signedOut }),
      single({ connection: { ...single().connection, canManage: false } }),
    ]) {
      await draw(createElement(WhereItWorks, { bot: pip, state }));
      expect(found("profile-runs-on")).toEqual([]);
    }
  });

  it("#8362: on iPhone, Move names only skills in the bot's folder and given files it still has", async () => {
    const state = stateWith();
    const bot = state.bots[0]!;
    const base = W.moveLead("Pip", "Spare laptop", "Garden Mac");
    for (const [skills, files, sentence] of [
      [true, true, " Its skills and the files you gave it stay where they are."],
      [true, false, " Its skills stay where they are."],
      [false, true, " The files you gave it stay where they are."],
      [false, false, ""],
    ] as const) {
      send.mockResolvedValueOnce({
        own: skills ? [{ name: "tides" }] : [],
        agent: [{ name: "plan" }],
      });
      send.mockResolvedValueOnce({ files: [{ name: "trip.txt", missing: !files }] });
      await draw(createElement(MoveSheet, { bot, to: "m-air", state, onClose: vi.fn() }));
      expect(textOf(byId("move-bot-lead"))).toBe(base + sentence);
    }
  });

  it("#7845: changing agents warns which chats go back to the bot's model before Move", async () => {
    const bot = { ...stateWith().bots[0]!, ownModels: { chats: 1 } };
    const state = stateWith({ bots: [bot] });
    await draw(createElement(MoveSheet, { bot, to: "m-mini", state, onClose: vi.fn() }));
    expect(found("move-bot-models")).toEqual([]);
    await act(async () => byId("move-bot-choice-claude").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot-models").map(textOf)).toEqual([
      "1 chat has its own model. It goes back to Pip's.",
    ]);
    expect(moves()).toEqual([]);
    await act(async () => byId("move-bot-choice-codex").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot-models")).toEqual([]);
  });

  it("#7845: Runs on omits the model warning for a subscription the bot cannot use with Google", async () => {
    const bot = {
      ...stateWith().bots[0]!,
      ownModels: { chats: 1 },
      google: { choice: "Choose a model that works with Google." },
    };
    const state = stateWith({ bots: [bot] });
    state.accounts.accounts[1]!.noGoogle = true;
    await draw(createElement(MoveSheet, { bot, to: null, state, onClose: vi.fn() }));
    await act(async () => byId("move-bot-choice-claude").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot-models")).toEqual([]);
  });

  it.each(["the agent", "all models", "one model"])(
    "#7845: Works on checks Google access on the destination when it rules out %s",
    async (blocked) => {
      const why = "Choose a model that works with Google.";
      const bot = {
        ...stateWith().bots[0]!,
        ownModels: { chats: 1 },
        google: { choice: why, ...(blocked === "the agent" && { agents: { claude: why } }) },
      };
      const model = {
        provider: "claude",
        id: "small",
        name: null,
        available: true,
        levels: [],
        defaultLevel: null,
      };
      const machine = { ...MACHINES[0]! };
      if (blocked !== "the agent") {
        machine.models = [{ ...model, noGoogle: true }];
        if (blocked === "one model") machine.models.push({ ...model, id: "large" });
      }
      const state = stateWith({ bots: [bot], workMachines: [machine] });
      await draw(createElement(MoveSheet, { bot, to: machine.id, state, onClose: vi.fn() }));
      expect(found("move-bot-models")).toHaveLength(blocked === "one model" ? 1 : 0);
    },
  );

  it("#7845: Runs on counts chats with their own effort too", async () => {
    const bot = { ...stateWith().bots[0]!, ownModels: { chats: 2, effort: true as const } };
    const state = stateWith({ bots: [bot], workMachines: [] });
    await draw(createElement(MoveSheet, { bot, to: null, state, onClose: vi.fn() }));
    await act(async () => byId("move-bot-choice-claude").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot-models").map(textOf)).toEqual([
      "2 chats have their own model or effort. They go back to Pip's.",
    ]);
    expect(changes()).toEqual([]);
  });

  it("#5920: on iPhone, Runs on says another subscription counts from the next message on, in existing chats too, and under the list what a new program reads", async () => {
    const state = stateWith({ workMachines: [] });
    await draw(
      createElement(MoveSheet, { bot: state.bots[0]!, to: null, state, onClose: vi.fn() }),
    );
    const lead =
      "Pip uses this from the next message on, also in the chats you already have. What's running now finishes where it started.";
    expect(textOf(byId("move-bot-lead"))).toBe(lead);
    expect(found("move-bot-reads")).toEqual([]);
    await act(async () => byId("move-bot-choice-claude").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot-models")).toEqual([]);
    // Under the list, so the list stays put under the finger.
    expect(textOf(byId("move-bot-lead"))).toBe(lead);
    expect(textOf(byId("move-bot-reads"))).toBe(
      "Claude Code then reads the earlier messages of a chat you continue.",
    );
  });

  it("#2535: on iPhone, a bot already set to work on another computer keeps Works on where the engine says nothing, with only that computer and the way back here", async () => {
    const { botsElsewhere: _yes, ...silent } = stateWith({
      bots: [{ ...stateWith().bots[0]!, worksOn: "m-mini" }],
    });
    await draw(createElement(WhereItWorks, { bot: silent.bots[0]!, state: silent }));
    expect(labelOf(byId("works-on"))).toBe("Works on, Mac mini");
    const items = () => view!.root.findAll((node) => node.type === ("Toggle" as never));
    expect(items().map((item) => textOf(item))).toEqual([
      `Garden Mac${W.home}`,
      `Mac mini${W.connected}`,
    ]);
    await act(async () => items()[0]!.props.onIsOnChange(true));
    expect(textOf(byId("move-bot-title"))).toBe(W.moveTitle("Pip", "Garden Mac"));
  });

  it("F-046: on iPhone, Works on is the system's menu of this engine's computer and each machine, never the iPhone; choosing one opens the move sheet, and only Move moves the bot", async () => {
    const state = stateWith();
    const pip = state.bots[0]!;
    await draw(createElement(WhereItWorks, { bot: pip, state }));
    expect(labelOf(byId("works-on"))).toBe("Works on, Garden Mac");
    const items = () => view!.root.findAll((node) => node.type === ("Toggle" as never));
    expect(items().map((item) => item.props.isOn)).toEqual([true, false, false, false, false]);
    expect(items().map((item) => textOf(item))).toEqual([
      `Garden Mac${W.home}`,
      `Spare laptop${W.connected}`,
      `Mac mini${W.connected}`,
      `Old laptop${W.connected}`,
      `Studio${W.lastSeen(seenWords(SEEN))}`,
    ]);
    // Runs on, at home: its subscription here.
    expect(labelOf(byId("profile-runs-on"))).toBe("Runs on, Your ChatGPT plan");

    await act(async () => items()[1]!.props.onIsOnChange(true));
    expect(textOf(byId("move-bot-title"))).toBe("Move Pip to Spare laptop?");
    expect(textOf(byId("move-bot-lead"))).toBe(W.moveLead("Pip", "Spare laptop", "Garden Mac"));
    expect(labelOf(byId("move-bot-choice-claude"))).toBe(
      "Claude Code, Signed in on Spare laptop, Selected",
    );
    expect(moves()).toEqual([]);
    // Cancel moves nothing, and the menu marks where it works again.
    await act(async () => header("move-bot-cancel").props.onPress({ nativeEvent: {} }));
    expect(found("move-bot")).toHaveLength(0);
    expect(items().map((item) => item.props.isOn)).toEqual([true, false, false, false, false]);
    expect(moves()).toEqual([]);

    await act(async () => items()[1]!.props.onIsOnChange(true));
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
    expect(moves()).toEqual([
      [
        {
          type: "moveBot",
          botId: "pip",
          worksOn: "m-air",
          account: "claude:claude",
          stamp: { gatewayId: "engine-a", target: 3 },
        },
      ],
    ]);
    expect(textOf(byId("moved-note"))).toBe(W.movedNote("Pip", "Spare laptop"));
  });

  it("#3617: on iPhone, Works on says where a bot works with nothing to press for a person kept from the engine's computer, and is a menu for one who runs it", async () => {
    const pip = { ...stateWith().bots[0]!, worksOn: "m-pro" };
    const items = () => view!.root.findAll((node) => node.type === ("Toggle" as never));
    for (const kept of [{ cantRunComputer: true }, { onlyReads: true }] as const) {
      const state = stateWith({ bots: [pip], connection: { ...stateWith().connection, ...kept } });
      await draw(createElement(WhereItWorks, { bot: pip, state }));
      expect(textOf(byId("works-on-value"))).toBe("Studio");
      expect(found("works-on")).toEqual([]);
      expect(items()).toEqual([]);
    }
    await draw(createElement(WhereItWorks, { bot: pip, state: stateWith({ bots: [pip] }) }));
    expect(labelOf(byId("works-on"))).toBe("Works on, Studio");
    expect(items()).toHaveLength(5);
  });

  it("#3617: on iPhone, Runs on says what a bot runs on with nothing to press for a person kept from the engine's computer, and opens its sheet for one who runs it", async () => {
    const pip = stateWith().bots[0]!;
    for (const kept of [{ cantRunComputer: true }, { onlyReads: true }] as const) {
      const state = stateWith({ connection: { ...stateWith().connection, ...kept } });
      await draw(createElement(WhereItWorks, { bot: pip, state }));
      expect(textOf(view!.root)).toContain(`${RUNS_ON_WORDS.row}Your ChatGPT plan`);
      expect(found("profile-runs-on")).toEqual([]);
    }
    await draw(createElement(WhereItWorks, { bot: pip, state: stateWith() }));
    await act(async () => byId("profile-runs-on").props.onPress({ nativeEvent: {} }));
    expect(textOf(byId("move-bot-title"))).toBe(RUNS_ON_WORDS.sheetTitle("Pip"));
  });

  it("F-046: on iPhone, Runs on of a bot on a machine names that machine's own sign-in, and with several there Move stays off until one is picked; the engine's refusal is said", async () => {
    const state = stateWith({
      bots: [{ ...stateWith().bots[0]!, worksOn: "m-mini" }],
      accounts: { ...stateWith().accounts, bindings: [bound("claude", "claude:claude")] },
    });
    await draw(createElement(WhereItWorks, { bot: state.bots[0]!, state }));
    expect(labelOf(byId("works-on"))).toBe("Works on, Mac mini");
    expect(labelOf(byId("profile-runs-on"))).toBe(
      `Runs on, Claude Code, ${W.signedInOn("Mac mini")}`,
    );
    await act(async () => byId("profile-runs-on").props.onPress({ nativeEvent: {} }));
    expect(textOf(byId("move-bot-title"))).toBe(RUNS_ON_WORDS.sheetTitle("Pip"));
    expect(header("move-bot-confirm").props.disabled).toBe(true);
    send.mockRejectedValueOnce(
      new Error("Codex isn't signed in on Mac mini now, so Pip stayed where it was."),
    );
    await act(async () => byId("move-bot-choice-codex").props.onPress({ nativeEvent: {} }));
    expect(header("move-bot-confirm").props.disabled).toBe(false);
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
    // Another computer's sign-in is a move, which the engine judges on what is signed in there.
    expect(moves()).toEqual([
      [expect.objectContaining({ worksOn: "m-mini", account: "codex:codex" })],
    ]);
    expect(changes()).toEqual([]);
    expect(textOf(byId("move-bot-error"))).toBe(
      "Codex isn't signed in on Mac mini now, so Pip stayed where it was.",
    );
    expect(found("move-bot")).toHaveLength(1);
  });

  it("#5004: on iPhone, before a move to a program that can't ask first about a tool on the bot's list, the sheet says what would stop the bot", async () => {
    const asking = {
      tools: ["message_bot"],
      on: { claude: ["own", "connected"], codex: ["own"] },
    };
    const state = (askFirst?: typeof asking) =>
      stateWith({
        connection: { ...stateWith().connection, ...(askFirst && { askFirst }) },
        bots: [{ ...stateWith().bots[0]!, askFirst: ["mcp__mail__send"] }],
        accounts: { ...stateWith().accounts, bindings: [bound("claude", "claude:work")] },
      });
    await draw(
      createElement(MoveSheet, {
        bot: state(asking).bots[0]!,
        to: null,
        state: state(asking),
        onClose: vi.fn(),
      }),
    );
    const line =
      "Codex can't ask before mail's send. Pip won't run until you change that in Rules.";
    expect(found("move-bot-cant-ask").map(textOf)).toEqual([line]);
    expect(labelOf(byId("move-bot-choice-codex"))).toBe(
      `Your ChatGPT plan, ${W.signedInOn("Garden Mac")}, ${line}`,
    );
    // An engine that doesn't say what each program can ask about says nothing.
    await draw(
      createElement(MoveSheet, {
        bot: state().bots[0]!,
        to: null,
        state: state(),
        onClose: vi.fn(),
      }),
    );
    expect(found("move-bot-cant-ask")).toEqual([]);
  });
});

describe("#8891: on iPhone, a move to a plan that doesn't list the bot's model", () => {
  const model = (id: string, name: string, more: Partial<CatalogModel> = {}): CatalogModel => ({
    ...{ provider: "claude", id, name, available: true },
    ...{ levels: ["low", "medium"], defaultLevel: "medium", ...more },
  });
  const own = model("default", "Claude Code picks", { today: "Sonnet" });
  const sonnet = model("sonnet", "Sonnet");
  const opus = model("opus", "Opus", { levels: ["low", "high"] });
  const withPlans = (models: CatalogModel[], bot: Partial<BotBinding> = {}) =>
    stateWith({
      accounts: {
        ...stateWith().accounts,
        models: [own, opus, sonnet],
        accounts: [account("claude:claude"), { ...account("claude:work", "Work"), models }],
        bindings: [{ ...bound("claude", "claude:claude"), model: "opus", effort: "high", ...bot }],
      },
    });
  const pick = async (state: ClawtrateState) => {
    await draw(
      createElement(MoveSheet, { bot: state.bots[0]!, to: null, state, onClose: vi.fn() }),
    );
    const choice = view!.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        node.props.testID === "move-bot-choice-claude" &&
        String(labelOf(node)).includes("Work"),
    )[0]!;
    await act(async () => choice.props.onPress({ nativeEvent: {} }));
  };
  const move = () => act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));

  it("#8891: on iPhone, Runs on says which model the bot uses on a plan without its own, and moves it onto that one", async () => {
    await pick(withPlans([own, sonnet]));
    expect(textOf(byId("move-bot-model"))).toBe(
      "Your Claude plan\u00a0·\u00a0Work doesn't list Opus, so Pip will use Sonnet there.",
    );
    await move();
    expect(changes()).toEqual([
      [expect.objectContaining({ account: "claude:work", model: "default", effort: "medium" })],
    ]);
  });

  it("#8891: on iPhone, a model the plan lists, one typed by hand and a plan with no list yet keep the bot's own", async () => {
    for (const state of [
      withPlans([own, sonnet, opus]),
      withPlans([own, sonnet], { model: "typed-model" }),
      withPlans([own]),
    ]) {
      send.mockClear();
      await pick(state);
      expect(found("move-bot-model")).toEqual([]);
      await move();
      const { model: kept } = state.accounts.bindings[0]!;
      expect(changes()).toEqual([[expect.objectContaining({ model: kept, effort: "high" })]]);
    }
  });
});

describe("#9372: on iPhone, a move says what it changes before Move", () => {
  const pick = async (state: ClawtrateState, agent: string, to: string | null = null) => {
    await draw(createElement(MoveSheet, { bot: state.bots[0]!, to, state, onClose: vi.fn() }));
    await act(async () => byId(`move-bot-choice-${agent}`).props.onPress({ nativeEvent: {} }));
  };
  const onCodex = (models: CatalogModel[]) =>
    stateWith({
      accounts: {
        ...stateWith().accounts,
        models,
        accounts: [account("codex:codex"), account("opencode:opencode")],
        bindings: [{ ...bound("codex", "codex:codex"), model: "garden" }],
      },
    });
  const paid: CatalogModel = {
    ...{ provider: "opencode", id: "anthropic/big", name: "Big", available: true },
    ...{ levels: [], defaultLevel: null, note: "Paid through Anthropic." },
  };

  it("#9372: on iPhone, a move to another program names the model the bot starts on there, and sends that one", async () => {
    await pick(onCodex([paid]), "opencode");
    expect(textOf(byId("move-bot-starts"))).toBe("Model: Big. Paid through Anthropic.");
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
    expect(changes()).toEqual([
      [expect.objectContaining({ provider: "opencode", model: "anthropic/big" })],
    ]);
  });

  it("#9372: on iPhone, a move to a program that has listed no model names none", async () => {
    await pick(onCodex([]), "opencode");
    expect(found("move-bot-starts")).toEqual([]);
  });

  it("#9372: on iPhone, a move to a program that picks its model itself names the listed model that is", async () => {
    const own: CatalogModel = { ...paid, id: DEFAULT_MODEL, name: "OpenCode's default" };
    await pick(onCodex([{ ...own, startingModelId: paid.id }, paid]), "opencode");
    expect(textOf(byId("move-bot-starts"))).toBe("Model: Big. Paid through Anthropic.");
    // Nothing is made up for a model that isn't listed.
    await pick(onCodex([{ ...own, startingModelId: "anthropic/gone" }, paid]), "opencode");
    expect(found("move-bot-starts")).toEqual([]);
  });

  it("#9372: on iPhone, a move says it ends a message that waits to be tried again, here and on another computer", async () => {
    const task = { key: "pip-1", waitsForReset: true } as Task;
    for (const [to, agent] of [
      [null, "opencode"],
      ["m-mini", "codex"],
    ] as const) {
      const state = { ...onCodex([paid]), tasksByBot: { pip: [task] } };
      await pick(state, agent, to);
      expect(textOf(byId("move-bot-ends"))).toBe(
        "One chat has a message waiting to be tried again. It won't be tried after this change.",
      );
      await pick({ ...state, tasksByBot: {} }, agent, to);
      expect(found("move-bot-ends")).toEqual([]);
    }
  });
});

describe("#5616: on iPhone, a move to an agent that decides by itself when it asks", () => {
  /** Pip here on Codex, set to ask before changes or not, with Kiro signed in beside it. */
  const withKiro = (permissions: "ask" | "full") =>
    stateWith({
      bots: [{ ...stateWith().bots[0]!, permissions }],
      engineAgents: [
        { agent: "codex", canAskFirst: true },
        { agent: "kiro", canAskFirst: false },
      ] as EngineAgent[],
      accounts: {
        ...stateWith().accounts,
        accounts: [...stateWith().accounts.accounts, account("kiro:kiro")],
      },
    });
  const moveToKiro = async (permissions: "ask" | "full") => {
    const state = withKiro(permissions);
    await draw(
      createElement(MoveSheet, { bot: state.bots[0]!, to: null, state, onClose: vi.fn() }),
    );
    await act(async () => byId("move-bot-choice-kiro").props.onPress({ nativeEvent: {} }));
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
  };

  it("#5616: Move asks first for a bot that asks before changes, in the Mac's words; Change to Kiro sends the yes to Kiro", async () => {
    await moveToKiro("ask");
    expect(moves()).toEqual([]);
    const [title, text, buttons] = alerts.mock.lastCall!;
    expect(title).toBe("Pip won't be held to asking first on Kiro.");
    expect(text).toBe("Kiro decides by itself when it asks.");
    expect(buttons.map((each) => each.text)).toEqual(["Cancel", "Change to Kiro"]);
    await act(async () => buttons[1]!.onPress!());
    expect(changes()).toEqual([
      [
        {
          type: "changeBotAccount",
          botId: "pip",
          account: "kiro:kiro",
          provider: "kiro",
          model: "",
          effort: null,
          withoutAsking: "kiro",
          stamp: { gatewayId: "engine-a", target: 3 },
        },
      ],
    ]);
  });

  it("#5616: a bot that works without asking moves on the first press, with no question", async () => {
    await moveToKiro("full");
    expect(alerts).not.toHaveBeenCalled();
    expect(changes()).toEqual([
      [
        {
          type: "changeBotAccount",
          botId: "pip",
          account: "kiro:kiro",
          provider: "kiro",
          model: "",
          effort: null,
          stamp: { gatewayId: "engine-a", target: 3 },
        },
      ],
    ]);
  });
});

describe("F-046: on iPhone, a chat", () => {
  it("F-046: on iPhone, a bot with no subscription confirmed here says so above the composer, and Choose… opens its Runs on with none kept as chosen", async () => {
    const state = stateWith({
      bots: [{ ...stateWith().bots[0]!, needsSubscription: true }],
    });
    await draw(createElement(NeedsSubscriptionLine, { bot: state.bots[0]!, state }));
    expect(textOf(byId("needs-subscription-line"))).toContain(
      "Pip needs a subscription on Garden Mac before it can work",
    );
    await act(async () => header("needs-subscription-choose").props.onPress({ nativeEvent: {} }));
    expect(textOf(byId("move-bot-title"))).toBe(RUNS_ON_WORDS.sheetTitle("Pip"));
    // What it was left on is no choice: naming it chooses it.
    await act(async () => byId("move-bot-choice-codex").props.onPress({ nativeEvent: {} }));
    await act(async () => header("move-bot-confirm").props.onPress({ nativeEvent: {} }));
    expect(changes()).toEqual([
      [expect.objectContaining({ account: "codex:codex", provider: "codex" })],
    ]);
    // Only a connection that manages chooses.
    const reads = stateWith({
      bots: state.bots,
      connection: { ...state.connection, canManage: false },
    });
    await draw(createElement(NeedsSubscriptionLine, { bot: reads.bots[0]!, state: reads }));
    expect(found("needs-subscription-choose")).toHaveLength(0);
    // A bot with one chosen here moves only onto another.
    await draw(
      createElement(MoveSheet, {
        bot: stateWith().bots[0]!,
        to: null,
        state: stateWith(),
        onClose: () => {},
      }),
    );
    expect(header("move-bot-confirm").props.disabled).toBe(true);
  });

  it("#3617: on iPhone, a bot with no subscription here says so to everyone, and offers Choose… only to a person who runs the engine's computer", async () => {
    const bots = [{ ...stateWith().bots[0]!, needsSubscription: true as const }];
    for (const kept of [{ cantRunComputer: true }, { onlyReads: true }] as const) {
      const state = stateWith({ bots, connection: { ...stateWith().connection, ...kept } });
      await draw(createElement(NeedsSubscriptionLine, { bot: bots[0]!, state }));
      expect(textOf(byId("needs-subscription-line"))).toContain(
        "Pip needs a subscription on Garden Mac before it can work",
      );
      expect(found("needs-subscription-choose")).toEqual([]);
    }
    await draw(createElement(NeedsSubscriptionLine, { bot: bots[0]!, state: stateWith({ bots }) }));
    expect(found("needs-subscription-choose")).toHaveLength(1);
  });

  it("F-046: on iPhone, while its machine isn't connected, its chat's strip says so with nothing to press, Home's Recent row says Waiting, and a run cut off says only the engine's line", () => {
    const task: Task = {
      key: "task-1",
      botId: "pip",
      sessionId: null,
      title: "Plan the launch",
      preview: "Plan the launch",
      updatedAt: NOW,
      status: "queued",
      unread: false,
      waitsFor: "m-pro",
    };
    const state = stateWith({
      bots: [{ ...stateWith().bots[0]!, worksOn: "m-pro" }],
      tasksByBot: { pip: [task] },
      discovery: { ...initialState.discovery, status: "ready" },
    });
    expect(stripFor(state, "none", "task-1")).toEqual({
      tone: "off",
      text: "Studio isn't connected",
      more: `last seen ${seenWords(SEEN)}`,
      action: null,
      countdown: false,
    });
    expect(stripFor(state, "none", null)).toBeNull();

    const recent = homeWork(state, {}, new Map()).recent;
    expect(recent.map(({ badge }) => badge)).toEqual([W.waiting]);
    const back = stateWith({
      ...state,
      workMachines: MACHINES.map((each) => ({ ...each, connected: true })),
    });
    expect(homeWork(back, {}, new Map()).recent.map(({ badge }) => badge)).toEqual([null]);

    const cut: Run = runOf("r1", {
      state: "failed",
      startedAt: SEEN - 60_000,
      endedAt: SEEN,
      error: {
        kind: "machine-away",
        message:
          "Studio disconnected. We couldn't confirm how this run ended. Check what Pip did before you send it again.",
      },
    } as Partial<Run>);
    const transcript: Transcript = transcriptOf("task-1", [], { runs: [cut] });
    const ended = endingRows(cut, transcript, "Pip", true, [], "Garden Mac");
    expect(ended.map((row) => row.kind)).not.toContain("turn-error");
    expect(ended[0]).toMatchObject({
      kind: "ending",
      text: "Studio disconnected. We couldn't confirm how this run ended. Check what Pip did before you send it again.",
    });
  });

  it("#4485 F-046: on iPhone, a queued message says its computer was removed only when the engine's list confirms it", () => {
    const queued: OutgoingMessage = {
      id: "m1",
      text: "Plan the launch",
      status: "queued",
      mode: "queue",
      runId: null,
      messageSeq: null,
      leftAt: null,
      createdAt: NOW,
      error: null,
      attachments: [],
      waitsFor: "m-pro",
    };
    const transcript = transcriptOf("task-1", [], { outbox: [queued] });
    const message = (machines?: WorkMachine[]) =>
      withOutgoing([], transcript, true, "Pip", true, false, [], "Garden Mac", true, machines).find(
        (row) => row.kind === "outgoing",
      );
    const removed =
      "That computer is no longer in your list. Edit this message to send it where the bot works now, or cancel it.";
    expect(message([])).toMatchObject({
      caption: removed,
      status: removed,
      actions: [{ command: "takeBackMessage" }, { command: "cancelQueued" }],
    });
    expect(spokenState(queued, true, null, true, false, "Garden Mac", [])).toBe(removed);
    expect(
      spokenState({ ...queued, replyToId: "prior" }, true, null, true, false, "Garden Mac", []),
    ).toBe(
      "That computer is no longer in your list, so this can't be sent. Cancel it and write it again.",
    );
    expect(message([MACHINES[0]!])).toMatchObject({ caption: removed });
    expect(message(MACHINES)).toMatchObject({ caption: W.waitingFor("Studio") });
    expect(message(MACHINES.map((each) => ({ ...each, connected: true })))).toMatchObject({
      caption: OUTBOX_WORDS.queued,
    });
    expect(message()).toMatchObject({ caption: OUTBOX_WORDS.queued });
    expect(message(Array(MAX_WORK_MACHINES).fill(MACHINES[0]))).toMatchObject({
      caption: OUTBOX_WORDS.queued,
    });
  });
});
