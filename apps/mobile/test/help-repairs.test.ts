// Get help's repairs on the iPhone (#1649): each check comes from the engine client's own words
// (`engineHelpChecks`), and the sheet offers the repair the phone can make, says who can or where
// in place of one it can't, and checks again as the connection comes and goes. Under the checks, a
// bot that can answer is asked to fix the problem, as `helpAsk` decides. The engine's answers are
// the test's; the bot, its computer and its subscriptions are made up.
import {
  createStore,
  initialState,
  type BotBinding,
  type BridgeCommand,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type HelpCheck,
  type HelpState,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  engineCheck,
  engineHelpChecks,
  type HelpViewer,
} from "../../../packages/engine-client/src/commands/help.ts";
import { RUNS_ON_WORDS } from "../../../packages/ui/src/bots/runs-on-words.ts";
import { HELP_ASK_WORDS } from "../../../packages/ui/src/help-ask.ts";
import { HELP_WORDS, OUTCOME_WORDS } from "../../../packages/ui/src/help-prompt.ts";
import {
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS as W,
  INSTALL_ENDS,
} from "../../../packages/ui/src/setup/first-run-words.ts";
import { HelpSheet } from "../src/components/HelpSheet.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { sleep } from "./fixtures/waits.ts";

const native = vi.hoisted(() => ({
  opened: [] as string[],
  copy: vi.fn(async (_text: string) => true),
  share: vi.fn(async (_content: { message: string }) => {}),
  announced: [] as string[],
  sheet:
    vi.fn<
      (options: { title: string; options: string[] }, choose: (index: number) => void) => void
    >(),
}));

vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  Platform: { OS: "ios", Version: "18.2" },
  Share: { share: native.share },
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Modal: "Modal",
  ActionSheetIOS: { showActionSheetWithOptions: native.sheet, dismissActionSheet: () => {} },
  Linking: {
    openURL: async (url: string) => void native.opened.push(url),
  },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), dismiss: () => {} },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: native.copy }));
vi.mock("../src/host/index.ts", () => ({ APP_VERSION: "0.2.4" }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/runtime.ts", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRuntime: () => ({
      client: { store },
      send,
      redact: (text: string) => text,
      redactExcerpt: (text: string) => text,
    }),
    useClawtrateState: () =>
      useSyncExternalStore(
        (changed: () => void) => store.subscribe(changed),
        () => store.get(),
      ),
  };
});

const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>(async () => undefined);
const onClose = vi.fn();
const onOpenTask = vi.fn();
/** As a chat's run gives it: Change model is offered. */
const onModel = vi.fn();
const SUBJECT = { botId: "pip", run: { key: "task-1", runId: "run-1" } };
const COMPUTER = "Garden Mac";
/** The joined phone: it manages the engine, and isn't its owner's own app. */
const PHONE: HelpViewer = { computer: COMPUTER, manage: true, owner: false };

const account = (id: string, label: string | null = null) =>
  ({
    id,
    provider: id.split(":")[0]!,
    label,
    status: "ok",
    kind: "subscription",
  }) as GatewayAccount;

const BASE: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    computer: COMPUTER,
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
  accounts: {
    ...initialState.accounts,
    status: "ready",
    accounts: [account("codex:codex"), account("codex:shed", "Potting shed")],
    bindings: [{ botId: "pip", provider: "codex", account: "codex:shed" } as BotBinding],
  },
};
const store = createStore<ClawtrateState>(BASE);

/** The engine's answer about Pip, on its own subscription, with what `change` gives. */
type Answer = Parameters<typeof engineHelpChecks>[0];
const answer = (change: Partial<Answer> = {}, subscription: object = {}): Answer => ({
  agents: [{ agent: "codex", state: "ready", signInCommand: null }],
  bot: {
    id: "pip",
    folderMissing: false,
    subscription: {
      id: "shed",
      name: "Potting shed",
      homeChanged: false,
      out: null,
      ...subscription,
    },
  },
  lowOnSpace: false,
  ...change,
});
const ready = (checks: HelpCheck[], status: HelpState["status"] = "ready"): HelpState => ({
  status,
  origin: { gatewayId: null, target: 3 },
  checks,
  repair: null,
  checkedAt: 1,
  subject: SUBJECT,
  attempts: [],
});

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  store.set(BASE);
  send.mockReset();
  send.mockImplementation(async () => undefined);
  onClose.mockReset();
  onOpenTask.mockReset();
  onModel.mockReset();
  native.opened.length = 0;
  native.copy.mockReset();
  native.share.mockReset();
  native.announced.length = 0;
  native.sheet.mockReset();
});

async function open(checks: HelpCheck[], connection: Partial<ClawtrateState["connection"]> = {}) {
  store.set({ ...BASE, connection: { ...BASE.connection, ...connection }, help: ready(checks) });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(HelpSheet, { subject: SUBJECT, onClose, onModel, onOpenTask }),
      ),
    );
  });
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const all = (testID: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
const byId = (testID: string) => {
  const [found, ...more] = all(testID);
  if (!found || more.length > 0) throw new Error(`expected one ${testID}`);
  return found;
};
const press = (testID: string) => act(async () => byId(testID).props.onPress({ nativeEvent: {} }));
const sent = (type: BridgeCommand["type"]) =>
  send.mock.calls.map(([command]) => command).filter((command) => command.type === type);
const off = (testID: string) => modifierOf(byId(testID).props, "disabled") === true;
/** The engine's record of the bot's subscription's own sign-in, with what `change` gives. */
const ownSignIn = (change: Partial<GatewayAccount>) =>
  act(async () =>
    store.update((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) =>
          each.id === "codex:shed" ? { ...each, ...change } : each,
        ),
      },
    })),
  );
const notSignedIn = () =>
  answer({ agents: [{ agent: "codex", state: "not-signed-in", signInCommand: null }] });
/** Sign in on the bot's subscription, by a code pasted back, which the test then sends. */
async function pasteCode(id: string, expiresAt: number) {
  send.mockImplementation(async (command) =>
    command.type === "signInAgent"
      ? { result: "started", id, way: "paste", url: "https://auth.example.invalid/", expiresAt }
      : undefined,
  );
  await open(engineHelpChecks(notSignedIn(), PHONE));
  await press("help-program-fix");
  await act(async () => byId("help-sign-in-paste").props.onTextChange("code-4471"));
  await press("help-sign-in-send");
  expect(textOf(view!.root)).toContain(W.waitingFor("Codex"));
}

describe("Updating the bot's program in Get help", () => {
  const old = {
    agent: "codex",
    state: "ready",
    programNeeds: "runs",
    canUpdate: true,
    updateCommand: "update codex",
    updateLosesChats: true,
  } as EngineAgent;
  const show = (row: EngineAgent) =>
    act(async () => store.update((state) => ({ ...state, engineAgents: [row] })));

  it("#8258: Get help waits for this computer's bots, follows the update and rechecks once the program is new enough", async () => {
    const end = Promise.withResolvers<unknown>();
    send.mockImplementation(async (command) =>
      command.type === "updateAgent" ? end.promise : undefined,
    );
    await open(engineHelpChecks(answer(), PHONE));
    await show(old);
    expect(textOf(byId("help-program"))).not.toContain("Bots on it can answer.");
    expect(textOf(view!.root)).toContain(W.losesChats("Codex", COMPUTER));
    const update = byId("update-codex");
    expect(update.props.accessibilityLabel).toContain("Codex");
    await act(async () => {
      update.props.onPress({ nativeEvent: {} });
      update.props.onPress({ nativeEvent: {} });
    });
    expect(sent("updateAgent")).toEqual([{ type: "updateAgent", agent: "codex" }]);
    expect(textOf(view!.root)).not.toContain(W.losesChats("Codex", COMPUTER));
    await act(async () =>
      store.update((state) => ({
        ...state,
        engineAgents: [{ ...old, updateWaits: true }],
        tasksByBot: { pip: [{ status: "waiting" } as Task] },
      })),
    );
    const waiting = "Codex updates once Pip finishes. Pip is waiting for an answer.";
    expect(textOf(view!.root)).toContain(waiting);
    expect(native.announced).toContain(waiting);
    await show({ ...old, updating: true });
    expect(textOf(view!.root)).toContain(W.updating("Codex"));
    expect(all("update-codex")).toHaveLength(0);
    await act(async () => end.resolve({ result: "installed" }));
    await show({ agent: "codex", state: "ready" } as EngineAgent);
    expect(all("agent-update-codex")).toHaveLength(0);
    expect(sent("helpCheck")).toHaveLength(2);
    expect(native.announced).toContain("Codex no longer needs an update.");
  });

  it("#8258: Get help rechecks an updated program whose sign-in is not known", async () => {
    send.mockImplementation(async (command) =>
      command.type === "updateAgent" ? { result: "installed" } : undefined,
    );
    await open(
      engineHelpChecks(
        answer({ agents: [{ agent: "codex", state: "unknown", signInCommand: null }] }),
        PHONE,
      ),
    );
    await show({ ...old, state: "unknown" });
    await press("update-codex");
    await show({ agent: "codex", state: "unknown" } as EngineAgent);
    expect(sent("helpCheck")).toHaveLength(2);
  });
  it("#8258: Try again warns about lost chats after an update that another device started", async () => {
    await open(engineHelpChecks(answer(), PHONE));
    await show({ ...old, updateBroke: true });
    expect(textOf(byId("update-codex"))).toContain("Try again");
    expect(textOf(view!.root)).toContain(W.losesChats("Codex", COMPUTER));
  });
  it("#8258: Get help checks again when an update leaves no program", async () => {
    send.mockImplementation(async (command) =>
      command.type === "updateAgent" ? { result: "failed", reason: "installer-failed" } : undefined,
    );
    await open(engineHelpChecks(answer(), PHONE));
    await show(old);
    await press("update-codex");
    await show({ agent: "codex", state: "not-found" } as EngineAgent);
    expect(sent("helpCheck")).toHaveLength(2);
  });
  it("#8258: an update that waited when the connection dropped still says it is unconfirmed", async () => {
    const end = Promise.withResolvers<unknown>();
    send.mockImplementation(async (command) =>
      command.type === "updateAgent" ? end.promise : undefined,
    );
    await open(engineHelpChecks(answer(), PHONE));
    await show(old);
    await press("update-codex");
    await show({ ...old, updateWaits: true });
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...state.connection, status: "reconnecting" },
      })),
    );
    await act(async () => end.reject(Object.assign(new Error(), { name: "OutcomeUnknownError" })));
    await act(async () =>
      store.update((state) => ({ ...state, connection: BASE.connection, engineAgents: [old] })),
    );
    expect(textOf(byId("update-codex"))).toContain("Try again");
  });

  it("#8258: Get help limits Update to this bot's program here and the person allowed to change it", async () => {
    await open(engineHelpChecks(answer(), PHONE));
    await show(old);
    const press = byId("update-codex").props.onPress;
    for (const change of [
      { canManage: false },
      { cantRunComputer: true },
      { onlyReads: true },
      { target: 4 },
      { status: "disconnected" },
    ] as const) {
      await act(async () =>
        store.update((state) => ({ ...state, connection: { ...BASE.connection, ...change } })),
      );
      expect(all("update-codex")).toHaveLength(0);
      await act(async () => press({ nativeEvent: {} }));
    }
    await act(async () =>
      store.update((state) => ({
        ...state,
        connection: BASE.connection,
        bots: [{ ...BASE.bots[0]!, worksOn: "shed" }],
      })),
    );
    expect(all("update-codex")).toHaveLength(0);
    await act(async () => press({ nativeEvent: {} }));
    expect(sent("updateAgent")).toEqual([]);
  });
});

describe("#1649: Get help's repairs, on iPhone", () => {
  it("#1649: on iPhone, a check's sentence in place of a repair goes under its line and into the row's spoken label, with no button", async () => {
    const reader = { ...PHONE, manage: false };
    const moved = engineHelpChecks(answer({}, { homeChanged: true }), PHONE);
    const signedOut = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-signed-in", signInCommand: null }] }),
      reader,
    );
    await open([...moved.slice(0, 1), signedOut[1]!, moved[2]!]);

    const shown = [
      ["program", signedOut[1]!, "Only someone who can change this bot's settings can fix this."],
      ["subscription", moved[2]!, `Fix this on ${COMPUTER}.`],
    ] as const;
    for (const [id, check, instead] of shown) {
      expect(check.instead).toBe(instead);
      const row = byId(`help-${id}`);
      const from = HELP_WORDS.from(check.source);
      expect(textOf(row)).toBe(`${check.line}${instead}${check.reason}${from}`);
      expect(modifierOf(row.props, "accessibilityLabel")).toBe(
        `${OUTCOME_WORDS[check.outcome]}: ${check.line} ${instead} ${check.reason} ${from}`,
      );
      expect(all(`help-${id}-fix`)).toHaveLength(0);
    }
  });

  it("#1649: on iPhone, a moved folder offers no Confirm folder, which only the computer's own app makes", async () => {
    const checks = engineHelpChecks(answer({}, { homeChanged: true }), {
      ...PHONE,
      owner: true,
    });
    expect(checks[2]).toMatchObject({ fix: "confirm-folder", account: "codex:shed" });
    await open(checks);
    const row = byId("help-subscription");
    expect(textOf(row)).toBe(
      `${checks[2]!.line}${checks[2]!.reason}${HELP_WORDS.from(checks[2]!.source)}`,
    );
    expect(all("help-subscription-fix")).toHaveLength(0);
  });

  it("#1649: on iPhone, the space check comes after the folder's, drawn as the engine client says it", async () => {
    const checks = engineHelpChecks(answer({ lowOnSpace: true }), PHONE);
    await open(checks);
    expect(checks.map((each) => each.id)).toEqual([
      "engine",
      "program",
      "subscription",
      "folder",
      "space",
    ]);
    const space = checks[4]!;
    expect(space).toMatchObject({
      outcome: "problem",
      line: `${COMPUTER} is almost out of space.`,
    });
    expect(textOf(byId("help-space"))).toBe(
      `${space.line}${space.reason}${HELP_WORDS.from(space.source)}`,
    );
    expect(byId("help-space").find((node) => node.props.systemName).props.systemName).toBe(
      "exclamationmark.triangle.fill",
    );
    expect(all("help-space-fix")).toHaveLength(0);
  });

  it("#1649: on iPhone, Reconnect on a connection that isn't there sends the connection's own retry, and waits while it checks", async () => {
    await open([engineCheck("not-connected")]);
    expect(byId("help-engine-fix").props.label).toBe("Reconnect");
    await press("help-engine-fix");
    expect(sent("retry")).toEqual([{ type: "retry" }]);

    await act(async () =>
      store.update((state) => ({ ...state, help: ready(state.help!.checks, "checking") })),
    );
    expect(off("help-engine-fix")).toBe(true);
    await press("help-engine-fix");
    expect(sent("retry")).toHaveLength(1);
  });

  it("#1649: on iPhone, Install installs the program, says so while it runs, checks again once it's in, and says why it didn't finish", async () => {
    const checks = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-found", signInCommand: null }] }),
      PHONE,
    );
    let finish!: (end: unknown) => void;
    send.mockImplementation(async (command) =>
      command.type === "installAgent" ? new Promise((done) => (finish = done)) : undefined,
    );
    await open(checks);
    expect(byId("help-program-fix").props.label).toBe("Install Codex");
    await press("help-program-fix");
    expect(sent("installAgent")).toEqual([{ type: "installAgent", agent: "codex" }]);
    expect(textOf(view!.root)).toContain(W.installing("Codex"));
    expect(off("help-program-fix")).toBe(true);
    const checked = sent("helpCheck").length;
    await act(async () => finish({ result: "installed" }));
    expect(sent("helpCheck").slice(checked)).toEqual([{ type: "helpCheck" }]);
    expect(textOf(view!.root)).not.toContain(W.installing("Codex"));

    await press("help-program-fix");
    await act(async () => finish({ result: "failed", reason: "still-not-found" }));
    const why = `Codex didn't finish installing. The installer finished, but Codex still isn't on ${COMPUTER}.`;
    expect(textOf(view!.root)).toContain(why);
    expect(native.announced).toEqual([why]);
    expect(off("help-program-fix")).toBe(false);
  });

  it("#2109: on iPhone, a Windows computer's Install says before the press whose installer it downloads and runs, and from where", async () => {
    const checks = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-found", signInCommand: null }] }),
      PHONE,
    );
    const says = "Install downloads and runs OpenAI's own installer from";
    const engine = (installCommand: string) =>
      store.update((state) => ({
        ...state,
        engineAgents: [
          { agent: "codex", state: "not-found", canInstall: true, installCommand } as EngineAgent,
        ],
      }));
    await open(checks);
    await act(async () =>
      engine("$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex"),
    );
    expect(textOf(view!.root)).toContain(
      `${says} https://chatgpt.com/codex/install.ps1. It adds Codex's folder to your PATH, so codex works in a terminal.`,
    );
    expect(sent("installAgent")).toEqual([]);
    // A Mac's is as it was.
    await act(async () => engine("curl -fsSL https://chatgpt.com/codex/install.sh | sh"));
    expect(textOf(view!.root)).not.toContain(says);
  });

  it("#2109: on iPhone, an install after which the PATH isn't as Clawtrate left it says so, installed or not, whatever the checks find next", async () => {
    const checks = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-found", signInCommand: null }] }),
      PHONE,
    );
    const path =
      "Codex's installer or another program changed your PATH. Clawtrate left it as it is.";
    const why = `${W.didntInstall("Codex")} ${INSTALL_ENDS["installer-failed"]!("Codex", COMPUTER)}`;
    for (const [end, words] of [
      [{ result: "installed" }, [path]],
      [{ result: "failed", reason: "installer-failed" }, [why, path]],
    ] as const) {
      native.announced.length = 0;
      send.mockImplementation(async (command) =>
        command.type === "installAgent" ? { ...end, pathChanged: true } : undefined,
      );
      await open(checks);
      await press("help-program-fix");
      for (const each of words) expect(textOf(view!.root)).toContain(each);
      expect(native.announced).toEqual(words);
      // Ready, the program has no repair to press, and the line about the PATH is still there.
      await act(async () =>
        store.update((state) => ({ ...state, help: ready(engineHelpChecks(answer(), PHONE)) })),
      );
      expect(all("help-program-fix")).toHaveLength(0);
      expect(textOf(view!.root)).toContain(path);
      await act(async () => view!.unmount());
    }
  });

  it("#5405: on iPhone, an install another copy already runs is said as being installed, not as one that didn't finish", async () => {
    const checks = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-found", signInCommand: null }] }),
      PHONE,
    );
    send.mockImplementation(async (command) =>
      command.type === "installAgent" ? { result: "failed", reason: "busy" } : undefined,
    );
    await open(checks);
    await press("help-program-fix");
    const why = `${W.beingInstalled("Codex")} ${INSTALL_ENDS.busy!("Codex", COMPUTER)}`;
    expect(textOf(view!.root)).toContain(why);
    expect(textOf(view!.root)).not.toContain(W.didntInstall("Codex"));
    expect(native.announced).toEqual([why]);
  });

  it("#1649: on iPhone, Sign in signs in by code: the sign-in page opens, the code pasted goes once, and closing stops a sign-in still waiting", async () => {
    const checks = engineHelpChecks(
      answer({ agents: [{ agent: "codex", state: "not-signed-in", signInCommand: null }] }),
      PHONE,
    );
    const page = "https://auth.example.invalid/sign-in";
    send.mockImplementation(async (command) =>
      command.type === "signInAgent"
        ? { result: "started", id: "s-1", way: "paste", url: page, expiresAt: Date.now() + 600_000 }
        : undefined,
    );
    await open(checks);
    expect(byId("help-program-fix").props.label).toBe("Sign in");
    await press("help-program-fix");
    // The bot's named subscription signs in, away: what it needs comes to this sheet alone.
    expect(sent("signInAgent")).toEqual([
      { type: "signInAgent", agent: "codex", away: true, profileId: "codex:shed" },
    ]);
    expect(native.opened).toEqual([page]);
    expect(all("help-program-fix")).toHaveLength(0);
    expect(textOf(view!.root)).toContain(W.pasteLine("Codex"));
    expect(off("help-sign-in-send")).toBe(true);

    await act(async () => byId("help-sign-in-paste").props.onTextChange("  code-4471  "));
    await act(async () => {
      byId("help-sign-in-send").props.onPress({ nativeEvent: {} });
      byId("help-sign-in-send").props.onPress({ nativeEvent: {} });
    });
    expect(sent("sendAgentSignInCode")).toEqual([
      { type: "sendAgentSignInCode", agent: "codex", profileId: "codex:shed", code: "code-4471" },
    ]);
    expect(all("help-sign-in-paste")).toHaveLength(0);
    expect(textOf(view!.root)).toContain(W.waitingFor("Codex"));

    await press("help-close");
    expect(sent("stopAgentSignIn")).toEqual([
      { type: "stopAgentSignIn", agent: "codex", profileId: "codex:shed", away: true },
    ]);
    expect(sent("helpClose")).toHaveLength(1);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("#1649: on iPhone, a sign-in by a code to enter shows the code and its page until the code expires, and says why a sign-in didn't start", async () => {
    const checks = engineHelpChecks(
      answer({
        agents: [{ agent: "codex", state: "not-signed-in", signInCommand: null }],
        bot: { id: "pip", folderMissing: false, subscription: null },
      }),
      PHONE,
    );
    const page = "https://auth.example.invalid/device";
    let started: unknown = {
      result: "started",
      id: "s-2",
      way: "device",
      url: page,
      code: "WXYZ-1234",
      expiresAt: Date.now() + 150,
    };
    send.mockImplementation(async (command) =>
      command.type === "signInAgent" ? started : undefined,
    );
    await open(checks);
    await press("help-program-fix");
    // With no subscription of its own, the agent's own signs in.
    expect(sent("signInAgent")).toEqual([{ type: "signInAgent", agent: "codex", away: true }]);
    expect(native.opened).toEqual([]);
    expect(textOf(byId("help-sign-in-code"))).toBe("WXYZ-1234");
    expect(textOf(view!.root)).toContain(W.deviceLine);
    expect(textOf(view!.root)).toContain(W.waitingForEntry);
    // As on the Mac, Codex's code has no Cancel: only closing stops it.
    expect(all("help-sign-in-cancel")).toHaveLength(0);
    await press("help-sign-in-open");
    expect(native.opened).toEqual([page]);

    await act(() => sleep(250));
    expect(all("help-sign-in-code")).toHaveLength(0);
    expect(textOf(view!.root)).toContain(W.expired);
    expect(sent("stopAgentSignIn")).toEqual([
      { type: "stopAgentSignIn", agent: "codex", away: true },
    ]);
    expect(byId("help-program-fix").props.label).toBe("Sign in");

    started = { result: "failed", reason: "busy", line: "Codex is already signing in." };
    await press("help-program-fix");
    expect(textOf(view!.root)).toContain(`${W.signInDidnt} Codex is already signing in.`);
  });

  it("#1649: on iPhone, once the engine records a sign-in by a pasted code as finished, its steps go, the engine looks again, and its time running out says nothing", async () => {
    await pasteCode("s-3", Date.now() + 150);
    const checked = sent("helpCheck").length;
    await ownSignIn({ ownLastSignIn: "finished", ownLastSignInId: "s-3" });
    expect(textOf(view!.root)).not.toContain(W.waitingFor("Codex"));
    expect(sent("helpCheck").slice(checked)).toEqual([{ type: "helpCheck" }]);
    expect(byId("help-program-fix").props.label).toBe("Sign in");

    await act(() => sleep(250));
    expect(textOf(view!.root)).not.toContain(W.expired);
    expect(native.announced).toEqual([]);
    expect(sent("stopAgentSignIn")).toEqual([]);
  });

  it("#1649: on iPhone, once the engine records a sign-in by a code entered on the page as finished, the code goes, the engine looks again, and its time running out says nothing", async () => {
    send.mockImplementation(async (command) =>
      command.type === "signInAgent"
        ? {
            result: "started",
            id: "s-4",
            way: "device",
            url: "https://auth.example.invalid/device",
            code: "WXYZ-1234",
            expiresAt: Date.now() + 150,
          }
        : undefined,
    );
    await open(
      engineHelpChecks(
        { ...notSignedIn(), bot: { id: "pip", folderMissing: false, subscription: null } },
        PHONE,
      ),
    );
    await press("help-program-fix");
    const row = { agent: "codex", signingIn: true, lastSignIn: null } as EngineAgent;
    await act(async () => store.update((state) => ({ ...state, engineAgents: [row] })));
    expect(textOf(byId("help-sign-in-code"))).toBe("WXYZ-1234");
    const checked = sent("helpCheck").length;
    await act(async () =>
      store.update((state) => ({
        ...state,
        engineAgents: [{ ...row, signingIn: false, lastSignIn: "finished", lastSignInId: "s-4" }],
      })),
    );
    expect(all("help-sign-in-code")).toHaveLength(0);
    expect(sent("helpCheck").slice(checked)).toEqual([{ type: "helpCheck" }]);

    await act(() => sleep(250));
    expect(textOf(view!.root)).not.toContain(W.expired);
    expect(native.announced).toEqual([]);
    expect(sent("stopAgentSignIn")).toEqual([]);
  });

  it("#5776: on iPhone, the agent's own sign-in the engine records as not finished says to try again and press the button that opens its page, not to sign in inside the agent", async () => {
    let started: unknown = {
      result: "started",
      id: "s-6",
      way: "device",
      url: "https://auth.example.invalid/device",
      code: "WXYZ-1234",
      expiresAt: Date.now() + 600_000,
    };
    send.mockImplementation(async (command) =>
      command.type === "signInAgent" ? started : undefined,
    );
    await open(
      engineHelpChecks(
        { ...notSignedIn(), bot: { id: "pip", folderMissing: false, subscription: null } },
        PHONE,
      ),
    );
    const row = { agent: "codex", signingIn: false, lastSignIn: null } as EngineAgent;
    const ended = (id: string) =>
      act(async () =>
        store.update((state) => ({
          ...state,
          engineAgents: [{ ...row, lastSignIn: "not-finished", lastSignInId: id }],
        })),
      );
    await act(async () => store.update((state) => ({ ...state, engineAgents: [row] })));
    await press("help-program-fix");
    await ended("s-6");
    const byCode =
      "Sign-in didn't finish. Try again, then press Open the page and sign in with your ChatGPT account.";
    expect(textOf(view!.root)).toContain(byCode);
    expect(native.announced).toEqual([byCode]);
    expect(textOf(view!.root)).not.toContain("inside Codex itself");

    // By a code pasted back, the page opens from the sign-in's own button.
    started = {
      result: "started",
      id: "s-7",
      way: "paste",
      url: "https://auth.example.invalid/",
      expiresAt: Date.now() + 600_000,
    };
    await press("help-program-fix");
    expect(byId("help-sign-in-open").props.label).toBe(W.openSignInPage);
    await ended("s-7");
    expect(textOf(view!.root)).toContain(
      `${W.signInDidnt} ${W.signInDidntPress(W.openSignInPage, "ChatGPT account")}`,
    );
  });

  it("#1649: on iPhone, a pasted code the engine records as refused is said and spoken, and Sign in is offered again; an earlier sign-in's end is not taken for it", async () => {
    await pasteCode("s-5", Date.now() + 600_000);
    await ownSignIn({ ownLastSignIn: "code-refused", ownLastSignInId: "s-0" });
    expect(textOf(view!.root)).toContain(W.waitingFor("Codex"));
    expect(native.announced).toEqual([]);

    const checked = sent("helpCheck").length;
    await ownSignIn({ ownLastSignIn: "code-refused", ownLastSignInId: "s-5" });
    expect(textOf(view!.root)).not.toContain(W.waitingFor("Codex"));
    expect(textOf(view!.root)).toContain(W.codeRefused);
    expect(native.announced).toEqual([W.codeRefused]);
    expect(byId("help-program-fix").props.label).toBe("Sign in");
    expect(off("help-program-fix")).toBe(false);
    expect(sent("helpCheck").slice(checked)).toEqual([]);
    expect(sent("stopAgentSignIn")).toEqual([]);
  });

  it("#1649: on iPhone, Change subscription opens the bot's Runs on, and the sheet checks again once it closes", async () => {
    const checks = engineHelpChecks(answer({}, { out: { until: null } }), PHONE);
    await open(checks);
    expect(byId("help-subscription-fix").props.label).toBe("Change subscription");
    expect(all("move-bot")).toHaveLength(0);
    await press("help-subscription-fix");
    expect(textOf(byId("move-bot-title"))).toBe(RUNS_ON_WORDS.sheetTitle("Pip"));
    const checked = sent("helpCheck").length;
    await act(async () =>
      view!.root
        .findAll((node) => node.props.testID === "move-bot-cancel" && node.props.onPress)[0]!
        .props.onPress({ nativeEvent: {} }),
    );
    expect(all("move-bot")).toHaveLength(0);
    expect(sent("helpCheck").slice(checked)).toEqual([{ type: "helpCheck" }]);
  });

  it("#1649: on iPhone, the sheet checks again by itself when the connection goes or comes back, and when its checks are gone, until it closes", async () => {
    await open(engineHelpChecks(answer(), PHONE));
    const again = { type: "helpCheck", subject: SUBJECT };
    expect(sent("helpCheck")).toEqual([again]);
    const connection = (change: Partial<ClawtrateState["connection"]>) =>
      act(async () =>
        store.update((state) => ({ ...state, connection: { ...state.connection, ...change } })),
      );

    await connection({ status: "reconnecting" });
    expect(sent("helpCheck")).toEqual([again, again]);
    await connection({ status: "connected" });
    expect(sent("helpCheck")).toHaveLength(3);
    await connection({ target: 4 });
    expect(sent("helpCheck")).toHaveLength(4);
    await act(async () => store.update((state) => ({ ...state, help: null })));
    expect(sent("helpCheck")).toEqual([again, again, again, again, again]);
    // Nothing else the state does checks again.
    await act(async () => store.update((state) => ({ ...state, help: ready([]) })));
    expect(sent("helpCheck")).toHaveLength(5);

    await press("help-close");
    await connection({ status: "reconnecting" });
    expect(sent("helpCheck")).toHaveLength(5);
  });
});

describe("#1649: Get help asks a bot to fix the problem, on iPhone", () => {
  /** An engine whose bots can find out why another can't answer. */
  const CHECKS_BOTS = { checksBots: true };
  /** Pip can answer: the computer is almost out of space, which has no repair here. */
  const answerable = () => engineHelpChecks(answer({ lowOnSpace: true }), PHONE);
  const ASK = {
    type: "createTask",
    botId: "pip",
    text: HELP_ASK_WORDS.message("Pip"),
    label: null,
  } as const;
  /** createTask held until the test answers it. */
  function held() {
    const made: { answer: (key: string) => void; refuse: (error: Error) => void } = {
      answer: () => {},
      refuse: () => {},
    };
    send.mockImplementation(async (command) =>
      command.type === "createTask"
        ? new Promise((done, fail) => {
            made.answer = (key) => done({ key });
            made.refuse = fail;
          })
        : undefined,
    );
    return made;
  }

  it("#1649: on iPhone, two presses of Ask make one chat, and the button is off while it is made", async () => {
    held();
    await open(answerable(), CHECKS_BOTS);
    expect(byId("help-ask").props.label).toBe(HELP_ASK_WORDS.ask("Pip"));
    await act(async () => {
      byId("help-ask").props.onPress({ nativeEvent: {} });
      byId("help-ask").props.onPress({ nativeEvent: {} });
    });
    expect(sent("createTask")).toEqual([ASK]);
    expect(off("help-ask")).toBe(true);
    await press("help-ask");
    expect(sent("createTask")).toHaveLength(1);
  });

  it("#1649: on iPhone, the chat Ask made opens in the sheet's place, and nothing opens once the sheet was closed", async () => {
    let made = held();
    await open(answerable(), CHECKS_BOTS);
    await press("help-ask");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => made.answer("task-9"));
    expect(sent("helpClose")).toHaveLength(1);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith({ botId: "pip", key: "task-9" });

    await act(async () => view?.unmount());
    onClose.mockReset();
    onOpenTask.mockReset();
    made = held();
    await open(answerable(), CHECKS_BOTS);
    await press("help-ask");
    await press("help-close");
    await act(async () => made.answer("task-10"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  it("#1649: on iPhone, a refused Ask keeps the sheet open and says why in its status", async () => {
    const made = held();
    await open(answerable(), CHECKS_BOTS);
    expect(all("help-status")).toHaveLength(0);
    await press("help-ask");
    await act(async () => made.refuse(new Error("The engine refused a new chat.")));
    expect(textOf(byId("help-status"))).toBe("The engine refused a new chat.");
    expect(native.announced).toEqual(["The engine refused a new chat."]);
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenTask).not.toHaveBeenCalled();
    expect(off("help-ask")).toBe(false);
  });

  it("#1649: on iPhone, with no bot that can answer, the sheet says so, and to fix it here only where a check has a button", async () => {
    // A moved folder keeps Pip from answering, and is confirmed only on the computer.
    await open(engineHelpChecks(answer({}, { homeChanged: true }), PHONE), CHECKS_BOTS);
    expect(textOf(byId("help-ask-none"))).toBe(HELP_ASK_WORDS.none(false));
    expect(all("help-ask")).toHaveLength(0);

    await act(async () => view?.unmount());
    await open(engineHelpChecks(notSignedIn(), PHONE), CHECKS_BOTS);
    expect(byId("help-program-fix").props.label).toBe("Sign in");
    expect(textOf(byId("help-ask-none"))).toBe(HELP_ASK_WORDS.none(true));
    expect(all("help-ask")).toHaveLength(0);
  });

  it("#1649: on iPhone, no bot is offered and nothing is said where helpAsk gives none, as from an engine whose bots can't check another", async () => {
    await open(answerable());
    expect(all("help-ask")).toHaveLength(0);
    expect(all("help-ask-none")).toHaveLength(0);
  });

  it("#1649: on iPhone, Ask is the sheet's main button only when no check has a repair of its own", async () => {
    await open(answerable(), CHECKS_BOTS);
    expect(modifierOf(byId("help-ask").props, "buttonStyle")).toBe("borderedProminent");
    // Its label takes the colour of the person's own messages on the accent, readable in dark too.
    expect(modifierOf(byId("help-ask").props, "foregroundStyle")).toBe(
      themeFor("light").c["accent-on"],
    );

    await act(async () => view?.unmount());
    await open([engineCheck("not-connected"), ...answerable().slice(1)], CHECKS_BOTS);
    expect(byId("help-engine-fix").props.label).toBe("Reconnect");
    expect(modifierOf(byId("help-ask").props, "buttonStyle")).toBe("bordered");
    expect(modifierOf(byId("help-ask").props, "foregroundStyle")).toBeUndefined();
  });

  it("#1649: on iPhone, Change model is a repair of the sheet's own: Ask is the second button beside it, and with no bot to ask the sheet says to fix it here first", async () => {
    // Pip's agent wouldn't run its model, which keeps Pip from answering.
    const turn = { id: "run-1", status: "failed", failureKind: "model-refused", resetsAt: null };
    await open(engineHelpChecks(answer({ turn } as Partial<Answer>), PHONE), CHECKS_BOTS);
    expect(byId("help-attempt-fix").props.label).toBe("Change model");
    expect(all("help-ask")).toHaveLength(0);
    expect(textOf(byId("help-ask-none"))).toBe(HELP_ASK_WORDS.none(true));

    await act(async () =>
      store.update((state) => ({
        ...state,
        bots: [...state.bots, { ...state.bots[0]!, id: "otto", name: "Otto" }],
        accounts: {
          ...state.accounts,
          bindings: [
            ...state.accounts.bindings,
            { botId: "otto", provider: "codex", account: "codex:codex" } as BotBinding,
          ],
        },
      })),
    );
    expect(byId("help-ask").props.label).toBe(HELP_ASK_WORDS.ask("Otto"));
    expect(modifierOf(byId("help-ask").props, "buttonStyle")).toBe("bordered");
  });
});

describe("#5615: Get help signs in to Kiro on iPhone", () => {
  /** Kiro's row as an engine that starts its sign-in from the phone gives it. */
  const KIRO = {
    agent: "kiro",
    state: "not-signed-in",
    canInstall: false,
    canSignIn: false,
    signsInBy: "code",
    signInAccounts: ["google", "github", "builder-id"],
    signInCommand: "kiro-cli login",
  } as EngineAgent;
  const kiroChecks = () =>
    engineHelpChecks(
      answer({
        agents: [{ agent: "kiro", state: "not-signed-in", signInCommand: "kiro-cli login" }],
        bot: { id: "pip", folderMissing: false, subscription: null },
      }),
      PHONE,
    );
  const page = "https://device.example.invalid/kiro";
  const started = () => ({
    result: "started",
    id: "s-k",
    way: "device",
    url: page,
    code: "KIRO-2468",
    expiresAt: Date.now() + 600_000,
  });
  const withKiro = (row: EngineAgent) =>
    act(async () => store.update((state) => ({ ...state, engineAgents: [row] })));
  /** The system sheet's choice, by its button's words. */
  const choose = (words: string) => {
    const [options, chosen] = native.sheet.mock.calls[0]!;
    return act(async () => chosen(options.options.indexOf(words)));
  };

  it("#5615: on iPhone, Sign in asks how the person signs in to Kiro, sends the account chosen, and shows the code for Amazon's page; Cancel starts nothing", async () => {
    send.mockImplementation(async (command) =>
      command.type === "signInAgent" ? started() : undefined,
    );
    await open(kiroChecks());
    await withKiro(KIRO);
    expect(byId("help-program-fix").props.label).toBe("Sign in");
    await press("help-program-fix");
    expect(native.sheet).toHaveBeenCalledOnce();
    expect(native.sheet.mock.calls[0]![0]).toMatchObject({
      title: "How do you sign in to Kiro?",
      message: DEVICE_START.kiro,
      options: ["Google", "GitHub", "AWS Builder ID", "Cancel"],
      cancelButtonIndex: 3,
    });
    expect(sent("signInAgent")).toEqual([]);
    await choose("Cancel");
    expect(sent("signInAgent")).toEqual([]);
    expect(byId("help-program-fix").props.label).toBe("Sign in");

    native.sheet.mockReset();
    await press("help-program-fix");
    await choose("AWS Builder ID");
    expect(sent("signInAgent")).toEqual([
      { type: "signInAgent", agent: "kiro", away: true, account: "builder-id" },
    ]);
    expect(textOf(byId("help-sign-in-code"))).toBe("KIRO-2468");
    expect(textOf(view!.root)).toContain(DEVICE_LINE.kiro);
    expect(textOf(view!.root)).toContain(W.waitingForEntry);
    expect(all("help-program-fix")).toHaveLength(0);
    await press("help-sign-in-open");
    expect(native.opened).toEqual([page]);
  });

  it("#5615: on iPhone, Cancel beside Kiro's code stops its sign-in, and Sign in comes back once the engine has stopped it", async () => {
    const stopped = Promise.withResolvers<undefined>();
    send.mockImplementation(async (command) =>
      command.type === "signInAgent"
        ? started()
        : command.type === "stopAgentSignIn"
          ? stopped.promise
          : undefined,
    );
    await open(kiroChecks());
    await withKiro(KIRO);
    await press("help-program-fix");
    await choose("GitHub");
    expect(textOf(byId("help-sign-in-code"))).toBe("KIRO-2468");
    expect(byId("help-sign-in-cancel").props.label).toBe(W.cancel);

    await press("help-sign-in-cancel");
    expect(sent("stopAgentSignIn")).toEqual([
      { type: "stopAgentSignIn", agent: "kiro", away: true },
    ]);
    expect(all("help-sign-in-code")).toHaveLength(0);
    // Another starts only once that one is stopped.
    expect(off("help-program-fix")).toBe(true);
    await act(async () => stopped.resolve(undefined));
    expect(byId("help-program-fix").props.label).toBe("Sign in");
    expect(off("help-program-fix")).toBe(false);

    // Stopped already: closing stops nothing more.
    await press("help-close");
    expect(sent("stopAgentSignIn")).toHaveLength(1);
  });

  it("#5615: on iPhone, Sign in asks nothing where the engine's row lists no accounts, and sends none", async () => {
    send.mockImplementation(async (command) =>
      command.type === "signInAgent" ? started() : undefined,
    );
    await open(kiroChecks());
    const { signInAccounts: _, ...none } = KIRO;
    await withKiro(none);
    await press("help-program-fix");
    expect(native.sheet).not.toHaveBeenCalled();
    expect(sent("signInAgent")).toEqual([{ type: "signInAgent", agent: "kiro", away: true }]);
    expect(textOf(byId("help-sign-in-code"))).toBe("KIRO-2468");
  });

  it("#5776: on iPhone, a Kiro sign-in that didn't start keeps saying to sign in inside Kiro, which it starts by a code", async () => {
    send.mockImplementation(async (command) =>
      command.type === "signInAgent" ? { result: "failed", reason: "failed" } : undefined,
    );
    await open(kiroChecks());
    const { signInAccounts: _, ...none } = KIRO;
    await withKiro(none);
    await press("help-program-fix");
    expect(textOf(view!.root)).toContain(`${W.signInDidnt} ${W.signInDidntLine("Kiro")}`);
  });
});

it("#5792: on iPhone only a press copies, shares or opens the edited report, even after a new check", async () => {
  await open(
    engineHelpChecks(
      answer({
        agents: [{ agent: "codex", state: "ready", version: "0.8.1", signInCommand: null }],
        turn: { id: "run-1", status: "failed", failureKind: "busy", resetsAt: null },
      }),
      PHONE,
    ),
    { serverVersion: "0.2.8" },
  );
  await press("help-report");
  const field = byId("help-report-text");
  expect(field.props.text.value).toBe(
    "What happened\n\n\nRun: The agent was busy.\n\nClawtrate: 0.2.4\nEngine: 0.2.8\nSystem: iOS 18.2\nAgent: Codex 0.8.1",
  );
  expect(textOf(byId("help-report-notice"))).toContain(
    "GitHub reports are public. You need a GitHub account",
  );
  const edit = "My edit & nothing else";
  await act(async () => field.props.onTextChange(edit));
  await press("help-report-back");
  await press("help-report");
  expect(byId("help-report-text").props.text.value).toBe(edit);
  await act(async () =>
    store.update((state) => ({ ...state, help: ready([engineCheck("answered")]) })),
  );
  expect(native.copy).not.toHaveBeenCalled();
  expect(native.share).not.toHaveBeenCalled();
  expect(native.opened).toEqual([]);
  await press("help-report-copy");
  expect(native.copy).toHaveBeenCalledWith(edit);
  await press("help-report-share");
  expect(native.share).toHaveBeenCalledWith({ message: edit });
  await press("help-report-github");
  expect(native.opened).toEqual([
    "https://github.com/sidebandstudio/clawtrate/issues/new?template=bug.yml&what=" +
      encodeURIComponent(edit),
  ]);
  await press("help-report-back");
  expect(all("help-report")).toHaveLength(0);
  expect(onClose).not.toHaveBeenCalled();
});

it("#5792: on iPhone a long report must copy successfully before the blank form opens", async () => {
  await open([engineCheck("not-connected")]);
  await press("help-report");
  const long = "é".repeat(400);
  await act(async () => byId("help-report-text").props.onTextChange(long));
  expect(textOf(byId("help-report-notice"))).toContain("open a blank form");
  native.copy.mockResolvedValueOnce(false);
  await press("help-report-github");
  expect(native.opened).toEqual([]);
  await press("help-report-github");
  expect(native.copy).toHaveBeenLastCalledWith(long);
  expect(native.opened).toEqual([
    "https://github.com/sidebandstudio/clawtrate/issues/new?template=bug.yml",
  ]);
});
