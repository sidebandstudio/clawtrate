// Get help's repairs on the iPhone (#1649): each check comes from the engine client's own words
// (`engineHelpChecks`), and the sheet offers the repair the phone can make, says who can or where
// in place of one it can't, and checks again as the connection comes and goes. The engine's answers
// are the test's; the bot, its computer and its subscriptions are made up.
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
import { HELP_WORDS, OUTCOME_WORDS } from "../../../packages/ui/src/help-prompt.ts";
import { FIRST_RUN_WORDS as W } from "../../../packages/ui/src/setup/first-run-words.ts";
import { HelpSheet } from "../src/components/HelpSheet.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { sleep } from "./fixtures/waits.ts";

const native = vi.hoisted(() => ({ opened: [] as string[], announced: [] as string[] }));

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Modal: "Modal",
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
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/runtime.ts", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRuntime: () => ({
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
  native.opened.length = 0;
  native.announced.length = 0;
});

async function open(checks: HelpCheck[]) {
  store.set({ ...BASE, help: ready(checks) });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(HelpSheet, { subject: SUBJECT, onClose }),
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
