// With several people on the engine, Settings and the controls beside it leave out what the engine
// says this person can't change: its computer, programs and subscriptions (`cantRunComputer`), what
// is its owner's alone (`ownersAlone`), and a device they can't rename or remove (`cantChange`).
// What informs stays. With one person every page has all it had. The pages are mounted on the state
// the engine's client folds from a shell; every name is made up.
import {
  emptyActivity,
  initialAccountsState,
  initialState,
  newRun,
  noDesktopUpdates,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import type * as React from "react";
import { cloneElement, createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { foldShell } from "../../engine-client/src/fold/shell.ts";
import { AllowedSection } from "../src/bots/AllowedSection.tsx";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import { useProvidersSection } from "../src/bots/ProvidersSection.tsx";
import { AddedLine, SettingChangeLine, SettingLine } from "../src/bots/SettingLine.tsx";
import { WORKS_ON_WORDS } from "../src/bots/works-on-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { engineCard, engineCheckDue } from "../src/engine-update.ts";
import { SearchPalette } from "../src/search/SearchPalette.tsx";
import { Settings, type SettingsSection } from "../src/Settings.tsx";
import { computerUseGone, computerUseShown } from "../src/settings/ComputerUsePage.tsx";
import { UpdatesPage } from "../src/settings/UpdatesPage.tsx";
import { useEngineMachines } from "../src/setup/MachinesSection.tsx";
import { Shell } from "../src/Shell.tsx";
import { UpdateButton } from "../src/TitleBar.tsx";
import { useDesktopUpdateSnapshot } from "../src/update-reading.ts";
import { InstructionsTab } from "../src/work/InstructionsTab.tsx";
import { WorkPanel } from "../src/WorkPanel.tsx";
import {
  act,
  create,
  setUpRailWorld,
  storage,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/bots/Dialog.tsx", async (actual) => {
  const react = await import("react");
  return {
    ...(await actual<object>()),
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  const getElementById = () => ({ scrollIntoView: () => {} });
  Object.assign(globalThis.document, { createElement: element, getElementById });
  Object.assign(globalThis, { innerHeight: 900, cancelAnimationFrame: () => {} });
});

const MANAGES = ["read", "operate", "manage"];
/** Each person's app: what their device may do, and the words the engine's shell has for them. */
const WHO = {
  one: { scopes: MANAGES, told: {} },
  second: { scopes: MANAGES, told: { ownersAlone: true } },
  manager: { scopes: MANAGES, told: { cantRunComputer: true, ownersAlone: true } },
  member: { scopes: ["read", "operate"], told: { cantRunComputer: true, ownersAlone: true } },
  nobody: { scopes: MANAGES, told: { onlyReads: true, ownersAlone: true } },
} as const;
type Who = keyof typeof WHO;
const EVERYONE = Object.keys(WHO) as Who[];

const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
const bot = (id: string, name: string, more: object = {}) => ({
  ...{ id, name, label: null, createdAt: 1, checkIns: 0, nextCheckInAt: null, picture: null },
  ...{ agent: "codex", model: null, effort: null, fast: false, permissions: "ask" },
  ...{ subscription: "codex", status: "ready", failure: null, nameBy: null, previousName: null },
  ...{ renameId: null, commandsRev: 0, pictureRev: 0 },
  ...more,
});
const sub = (id: string, name: string, more: object = {}) => ({
  ...{ id, agent: "codex", name, isDefault: id === "codex", limits: null, out: null },
  ...more,
});
/** Pip works on the engine's computer and may use its Mac; Otto works on the MacBook Air. */
const SHELL = {
  ...{ t: "shell", sequence: 1, tasks: [], botsElsewhere: true },
  bots: [bot("pip", "Pip", { canUseMac: true }), bot("otto", "Otto", { worksOn: "air" })],
  machines: [{ id: "air", name: "MacBook Air", createdAt: 1, lastSeenAt: 1, connected: true }],
  subscriptions: [
    sub("codex", "Codex", { startsHere: true }),
    sub("side", "Side", { state: "not-signed-in" }),
  ],
  agents: [
    {
      ...{ agent: "codex", state: "ready", canInstall: true, canSignIn: true },
      ...{ installCommand: null, installing: false, installUnfinished: false, signingIn: false },
      ...{ lastSignIn: null, modelsListed: true, models: [] },
    },
  ],
};

function stateFor(who: Who, more: object = {}): ClawtrateState {
  const { scopes, told } = WHO[who];
  const connection = {
    ...initialState.connection,
    ...{ status: "connected", gatewayUrl: "ws://127.0.0.1:1/ws", ...read, hello: 1 },
    ...{ engine: true, computer: "studio", serverVersion: "0.1.0" },
    ...{ canOperate: true, canManage: scopes.some((scope) => scope === "manage"), scopes },
    otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
  } as unknown as ConnectionState;
  const shell = { ...SHELL, ...told, ...more } as unknown as Parameters<typeof foldShell>[1];
  const state = foldShell({ ...initialState, connection }, shell, read as never);
  const { accounts } = foldAccounts(state, shell, read, 9);
  return { ...state, accounts: { ...initialAccountsState, ...accounts, status: "ready" } };
}

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;
let shown: Renderer | null = null;
let asked: string[] = [];
/** Draws what `mount` drew on another state, as the engine's client gives it. */
let becomes: (state: ClawtrateState, child: React.ReactElement) => Promise<void>;
async function mount(
  state: ClawtrateState,
  child: React.ReactElement,
  answers: Record<string, unknown> = {},
) {
  await act(() => shown?.unmount());
  asked = [];
  let now = state;
  const listeners = new Set<() => void>();
  const bridge = {
    info,
    getState: () => now,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      asked.push(command.type);
      return command.type in answers
        ? Promise.resolve(answers[command.type])
        : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: child }));
  });
  becomes = (next, drawn) =>
    act(async () => {
      now = next;
      for (const listener of listeners) listener();
      shown!.update(createElement(BridgeProvider, { bridge, children: drawn }));
    });
}
afterEach(async () => {
  await act(() => shown?.unmount());
  shown = null;
});

type Drawn = Instance & { children: (Drawn | string)[] };
const textOf = (node: Drawn | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown!.root as Drawn);
const parts = (testId: string) =>
  shown!.root.findAll(
    (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
  ) as Drawn[];
const nameOf = (node: Instance) =>
  // A subscription's name keeps no-break spaces: read here as plain ones.
  ((node.props["aria-label"] as string | undefined) ?? textOf(node as Drawn)).replaceAll(
    "\u00a0",
    " ",
  );
const buttons = () => shown!.root.findAll((node) => node.type === "button");
/** Which of `names` can be pressed: a control's name starts with it. */
const offers = (names: readonly string[]) =>
  names.filter((name) => buttons().some((node) => nameOf(node).startsWith(name)));
const press = (label: string) =>
  act(async () => {
    const found = buttons().find((node) => nameOf(node).startsWith(label));
    (found!.props.onClick as (event: object) => void)({});
  });
/** What `each` gives for every person's app. */
async function byPerson<T>(each: (who: Who) => Promise<T> | T): Promise<Record<Who, T>> {
  const all: Partial<Record<Who, T>> = {};
  for (const who of EVERYONE) all[who] = await each(who);
  return all as Record<Who, T>;
}

// The pages Settings lists -----------------------------------------------------------

const T3_WHY = "Only the owner can change this.";
function settings(state: ClawtrateState, initialSection: SettingsSection | null) {
  return createElement(Settings, {
    ...{ connection: state.connection, info, accounts: state.accounts, bots: state.bots },
    ...{ waitingMessages: "", initialSection, updateReading: {} as never, onClose: () => {} },
  });
}
const listed = (names: readonly string[]) =>
  names.filter((name) =>
    shown!.root
      .findAll((node) => node.type === "nav")
      .some((nav) =>
        nav
          .findAll((node) => node.type === "button")
          .some((node) => textOf(node as Drawn) === name),
      ),
  );

it("#3617: Computer use is in Settings and its search for who may change it, and a link to it still opens it", async () => {
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(state, settings(state, "computer-use"));
    return {
      list: listed(["Computer use"]).length === 1,
      search: computerUseShown(state, {}),
      page: text().includes("Let bots use studio"),
      gone: computerUseGone(state, {}),
    };
  });
  const whole = { list: true, search: true, page: true, gone: false };
  const linked = { ...whole, list: false, search: false };
  expect(seen).toEqual({
    ...{ one: whole, second: whole },
    ...{ manager: linked, member: linked, nobody: linked },
  });
});

it("#3617: Connections isn't listed for T3 Code's row alone where only the engine's owner turns it, and a link to it still says so", async () => {
  const look = (why?: string) => ({ lookT3Code: { found: true, ...(why && { why }) } });
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(state, settings(state, "access"), look(T3_WHY));
    return { list: listed(["Connections"]), says: text().includes(T3_WHY) };
  });
  // With one person the row says why, as on a phone nobody marked, and its page stays listed.
  expect(seen.one).toEqual({ list: ["Connections"], says: true });
  for (const who of ["second", "manager"] as const)
    expect(seen[who], who).toEqual({ list: [], says: true });
  // A Member's is listed all the same: it says who connects an account.
  expect(seen.member).toEqual({ list: ["Connections"], says: true });
  const state = stateFor("one");
  await mount(state, settings(state, "access"), look());
  expect(listed(["Connections"])).toEqual(["Connections"]);
});

it("#7179: returning to Connections after installing T3 Code replaces the install hint with its switch and ignores older looks", async () => {
  const events = new EventTarget();
  vi.stubGlobal("window", {
    ...window,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  });
  try {
    const state = stateFor("one");
    const owner: ClawtrateState = {
      ...state,
      connection: { ...state.connection, google: { groups: ["mail"], disconnect: true } },
      connections: { reviewed: 1, accounts: [] },
    };
    const answers: Record<string, unknown> = { lookT3Code: { found: false } };
    const focus = () => act(async () => void events.dispatchEvent(new Event("focus")));
    const looks = () => asked.filter((type) => type === "lookT3Code").length;
    await mount(owner, settings(owner, "access"), answers);
    await press("Add an app");
    expect(parts("t3-code-missing")).toHaveLength(1);
    const slow = Promise.withResolvers<{ found: boolean }>();
    answers.lookT3Code = slow.promise;
    await focus();
    answers.lookT3Code = { found: true };
    await focus();
    expect(parts("t3-code-missing")).toHaveLength(0);
    expect(parts("t3-code-switch")).toHaveLength(1);
    await act(async () => slow.resolve({ found: false }));
    expect(parts("t3-code-switch")).toHaveLength(1);
    expect(looks()).toBe(3);
    expect(asked).not.toContain("setT3Code");

    const close = parts("connections-add")[0]!.findAll(
      (node) => node.type === "button" && nameOf(node) === "Close",
    )[0]!;
    await act(() => (close.props.onClick as () => void)());
    await press("General");
    await focus();
    expect(looks()).toBe(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

/** App.tsx gives Settings a way to open a bot's chat, for a person in any role. */
const inApp = (state: ClawtrateState, section: SettingsSection, onOpenBot: (id: string) => void) =>
  cloneElement(settings(state, section), { onOpenBot });
const OTHER_APP = "Looking for another app?";

it("#6561: beside T3 Code a Member isn't sent to a bot's chat they can't write in, and others are", async () => {
  const look = { lookT3Code: { found: true, why: T3_WHY } };
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    const opened: string[] = [];
    await mount(
      state,
      inApp(state, "access", (id) => opened.push(id)),
      look,
    );
    const offered = offers([OTHER_APP]).length === 1;
    if (offered) await press(OTHER_APP);
    return { offered, opened, t3: text().includes(T3_WHY) };
  });
  const sent = { offered: true, opened: ["pip"], t3: true };
  expect(seen.member).toEqual({ offered: false, opened: [], t3: true });
  for (const who of ["one", "second", "manager"] as const) expect(seen[who], who).toEqual(sent);
});

const ASK_OWNER = (bot: string) =>
  `Ask the owner to connect an account, such as Gmail, and choose what ${bot} can do with it.`;

it("#6561: a Member finds in Settings and on a bot's page who connects an account, with nothing to turn on", async () => {
  const look = { lookT3Code: { found: false } };
  const ofT3 = { lookT3Code: { found: true, why: T3_WHY } };
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(state, settings(state, "access"), look);
    const list = listed(["Connections"]).length === 1;
    const says = text().includes(ASK_OWNER("each bot"));
    const adds = offers(["Add an app", "Add app", "Set up a task"]);
    await mount(state, settings(state, "access"), ofT3);
    const besideT3 = text().includes(ASK_OWNER("each bot"));
    await mount(
      state,
      createElement(BotSettings, {
        ...{ bot: state.bots[0]!, accounts: state.accounts, bots: state.bots },
        ...{ tasks: [], transcripts: {}, connection: state.connection },
        ...{ visible: true, announce: () => {} },
      }),
    );
    const onBot = parts("bot-owner-connects").map(textOf);
    return { list, says, adds, besideT3, onBot };
  });
  const none = { list: false, says: false, adds: [], besideT3: false, onBot: [] };
  expect(seen).toEqual({
    ...{ one: none, second: none, manager: none, nobody: none },
    member: {
      ...{ list: true, says: true, adds: [], besideT3: true },
      onBot: [`Connections${ASK_OWNER("Pip")}`],
    },
  });
});

/** Whether search offers Connections for `value`, where T3 Code isn't installed. */
const find = async (state: ClawtrateState, value: string) => {
  await mount(
    state,
    createElement(SearchPalette, { state, mac: true, onOpen: () => {}, onClose: () => {} }),
    { lookT3Code: { found: false } },
  );
  const field = shown!.root.findAll((node) => node.type === "input")[0]!;
  await act(() => (field.props.onChange as (event: object) => void)({ target: { value } }));
  return shown!.root
    .findAll((node) => typeof node.type === "string" && node.props.role === "option")
    .some((row) => textOf(row as Drawn).startsWith("Connections"));
};

it("#6561: search finds Connections on this Mac's background bots while Settings lists it to say why it has no accounts", async () => {
  const { connection, ...rest } = stateFor("one");
  const { otherComputer: _, ...here } = connection;
  for (const googleAccounts of [false, true]) {
    const state = {
      ...rest,
      connection: { ...here, googleAccounts, backgroundEngine: { state: "open", app: "on" } },
    } as unknown as ClawtrateState;
    await mount(state, settings(state, "general"), { lookT3Code: { found: false } });
    expect(listed(["Connections"]).length === 1).toBe(!googleAccounts);
    expect(await find(state, "Connections")).toBe(!googleAccounts);
    expect(await find(state, "Gmail")).toBe(!googleAccounts);
  }
});

it("#6561: Settings' search finds Connections by Gmail, email and Google Calendar where it is listed", async () => {
  const words = ["Connections", "Gmail", "email", "Google Calendar"];
  const owner = stateFor("one");
  const google = { groups: ["mail", "calendar"], disconnect: true };
  const offered = { ...owner, connection: { ...owner.connection, google } } as ClawtrateState;
  for (const word of words) {
    expect(await find(stateFor("member"), word), `member: ${word}`).toBe(true);
    expect(await find(offered, word), `owner: ${word}`).toBe(true);
    expect(await find(stateFor("manager"), word), `manager: ${word}`).toBe(false);
  }
});

it("#3617: Settings' search finds the way to connect a phone for who may let one in", async () => {
  const found = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(
      state,
      createElement(SearchPalette, { state, mac: true, onOpen: () => {}, onClose: () => {} }),
    );
    const field = shown!.root.findAll((node) => node.type === "input")[0]!;
    await act(() =>
      (field.props.onChange as (event: object) => void)({ target: { value: "your phone" } }),
    );
    return shown!.root
      .findAll((node) => typeof node.type === "string" && node.props.role === "option")
      .some((row) => textOf(row as Drawn).includes("Computers"));
  });
  const [may, told] = [true, false];
  expect(found).toEqual({ one: may, second: told, manager: told, member: told, nobody: told });
});

// The controls on each page -------------------------------------------------------------

function Providers({ state, account }: { state: ClawtrateState; account: string | null }) {
  const view = useProvidersSection({
    ...{ accounts: state.accounts, bots: state.bots, connection: state.connection },
    ...{ announce: () => {}, toNav: null, shown: true, initialShown: account },
    ...{ onClose: () => {}, onUsage: () => {} },
  } as never);
  return createElement("main", null, view.title, view.actions, view.body);
}

it("#3617: Providers says what the bots run on to everyone, and adds, signs in, names and removes for who may", async () => {
  const list = ["Codex, 2 bots", "Codex · Side", "Add account", "Sign in"];
  const page = ["Name", "Sign in", "Remove"];
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(state, createElement(Providers, { state, account: null }));
    const words = text().includes("Default") && text().includes("Signed out");
    const onList = offers(list);
    await mount(state, createElement(Providers, { state, account: "codex:side" }));
    return {
      ...{ onList, words, onPage: offers(page) },
      name: text().includes("NameSide"),
      startsHere: shown!.root.findAll((node) => node.props["data-bs"] === "starts-here").length,
    };
  });
  const whole = { onList: list, words: true, onPage: page, name: true, startsHere: 1 };
  const told = { ...whole, onList: list.slice(0, 2), onPage: [], startsHere: 0 };
  expect(seen).toEqual({
    ...{ one: whole, second: whole },
    ...{ manager: told, member: told, nobody: told },
  });
});

it("#3617: with no subscription Providers offers to set an agent up to who may, and says there is none to the rest", async () => {
  const seen = await byPerson(async (who) => {
    const state = stateFor(who, { subscriptions: [] });
    await mount(state, createElement(Providers, { state, account: null }));
    return [...offers(["Set up Codex"]), text().includes("No subscriptions yet.")];
  });
  const [may, told] = [["Set up Codex", false], [true]];
  expect(seen).toEqual({ one: may, second: may, manager: told, member: told, nobody: told });
});

it("#3617: Allowed without asking says who may use the Mac, with Remove for who may take it away", async () => {
  const REMOVE = "Remove one and that bot asks again.";
  const allows = async (who: Who, state: ClawtrateState) => {
    const { bots, connection } = state;
    const props = { bots, connection, announce: () => {} };
    await mount(state, createElement(AllowedSection, props as never));
    return [
      text().includes("Use studio"),
      offers(["Remove from Pip: Use studio"]).length,
      text().includes("Answered with Always allow."),
      text().includes(REMOVE),
    ];
  };
  const [may, told] = [
    [true, 1, true, true],
    [true, 0, true, false],
  ];
  const seen = await byPerson((who) => allows(who, stateFor(who)));
  expect(seen).toEqual({ one: may, second: may, manager: told, member: told, nobody: told });
  // Another bot's row has a Remove: what it does is said.
  const allowed = [{ kind: "command", command: "git status" }];
  const both = [SHELL.bots[0], { ...SHELL.bots[1], allowed, allowedAt: [1] }];
  const beside = await byPerson(async (who) => [
    ...(await allows(who, stateFor(who, { bots: both }))),
    offers(["Remove from Otto: Run a command"]).length,
  ]);
  const [every, others] = [
    [...may, 1],
    [true, 0, true, true, 1],
  ];
  expect(beside).toEqual({
    ...{ one: every, second: every },
    ...{ manager: others, member: others, nobody: others },
  });
});

function Computers({ state }: { state: ClawtrateState }) {
  const view = useEngineMachines({
    ...{ active: true, connection: state.connection, hereState: null, toNav: null },
    ...{ onClose: () => {}, phoneAsk: 0, onPhone: () => {} },
  });
  return createElement("main", null, view.body);
}
/** Their own two devices, another person's and the engine's owner's, as the engine lists them for `who`. */
const PAIRED = (who: Who) => ({
  kind: "listed",
  self: "mine",
  stamp: { gatewayId: "gw", target: 1, hello: 1, list: 1 },
  devices: (["mine", "phone", "tablet", "owners"] as const).map((id) => ({
    ...{ id, name: id, createdAt: 1, lastSeenAt: 1, connected: true },
    ...((who === "manager" || (who === "second" && id === "owners")) && { cantChange: true }),
    ...(who === "manager" && id === "phone" && { mayRemove: true }),
  })),
});
const computers = (who: Who, paired: unknown = PAIRED(who)) =>
  mount(stateFor(who), createElement(Computers, { state: stateFor(who) }), {
    ...{ pairedDevices: paired, machinesFound: [], importHomes: [] },
  });

it("#3617: a computer's page offers what changes it to who may, and says its state to everyone", async () => {
  const every = [
    "What your bots run on",
    "Bring your bots over",
    "Let a computer bring its bots",
    "Make a code",
  ];
  // This app's own entry of that computer is everyone's.
  const own = ["Details", "Remove studio from this Mac"];
  const seen = await byPerson(async (who) => {
    await computers(who);
    await press("studio");
    return {
      offered: offers([...every, ...own]),
      phones: text().includes("Phones and other computers"),
      ownerAdds: text().includes("An Owner can add another device for you."),
      state: text().includes("Connected"),
      asksForBots: asked.includes("importHomes"),
    };
  });
  const whole = {
    ...{ offered: [...every, ...own], phones: true, state: true, asksForBots: true },
    ownerAdds: false,
  };
  const told = { ...whole, offered: own, phones: false, asksForBots: false };
  expect(seen).toEqual({
    one: whole,
    // A computer with bots may join by its Owners' word; a phone's code is the original owner's.
    second: {
      ...whole,
      offered: whole.offered.filter(
        (name) => !["Bring your bots over", "Make a code"].includes(name),
      ),
      ...{ phones: false, asksForBots: false },
    },
    ...{ manager: told, nobody: told },
    // A Member lists no people, so where a phone's code would be it says who adds one for them.
    member: { ...told, phones: true, ownerAdds: true },
  });
});

it("#3617: paired devices are listed for who may read them, each with Rename and Remove where the engine takes them", async () => {
  const each = ["mine", "phone", "tablet", "owners"].flatMap((id) => [
    `Rename ${id}`,
    `Remove ${id}`,
  ]);
  const seen = await byPerson(async (who) => {
    await computers(who);
    await press("studio");
    return {
      list: parts("paired-device").length,
      section: parts("paired-devices").length,
      offered: offers(each),
      told: text().includes("Remove any you don't know."),
      unmarked: text().includes(
        "This device isn't marked as yours, so it can't show these. Mark it in Settings › Computers on studio.",
      ),
    };
  });
  const all = each.filter((name) => name !== "Remove mine");
  const none = { list: 0, section: 0, offered: [], told: false, unmarked: false };
  expect(seen).toEqual({
    one: { ...none, list: 4, section: 1, offered: all, told: true },
    second: {
      ...{ ...none, list: 4, section: 1, told: true },
      offered: all.filter((name) => !name.endsWith("owners")),
    },
    manager: { ...none, list: 4, section: 1, offered: ["Remove phone"] },
    member: none,
    // A device nobody marked keeps the section, which says how it comes to show them.
    nobody: { ...none, section: 1, unmarked: true },
  });
});

/** What a bot's page says to who can't change it: a Member, and a device nobody marked. */
const UNMARKED =
  "This device isn't marked as yours, so it can't change this. Mark it in Settings › Computers on studio.";
const onList = (who: Who) => {
  const state = stateFor(who);
  const discovery = { ...state.discovery, status: "ready", botsRead: read };
  return { ...state, discovery } as ClawtrateState;
};

it("#3617: a bot's instructions say on a device nobody marked how it comes to change them", async () => {
  const file = { name: "AGENTS.md", missing: false, hash: "0", guide: "", tooLong: false };
  const files = [{ ...file, text: "Waters the beds.", lines: 1, updatedAt: null }];
  const seen = await byPerson(async (who) => {
    const state = onList(who);
    await mount(
      state,
      createElement(InstructionsTab, {
        ...{ botId: "pip", name: "Pip", file: "AGENTS.md", connection: state.connection },
        ...{ visible: true, announce: () => {}, onBack: () => {}, preview: false },
      }),
      { readBotInstructions: files },
    );
    const lock = shown!.root.findAll((node) => node.props.className === "ins-lock") as Drawn[];
    return lock.map(textOf);
  });
  const member = ["Read only. Changing Pip's instructions needs admin access."];
  const nobody = [`Read only. ${UNMARKED}`];
  expect(seen).toEqual({ one: [], second: [], manager: [], member, nobody });
});

it("#3617: a bot's name says on a device nobody marked how it comes to change it", async () => {
  const seen = await byPerson(async (who) => {
    const state = onList(who);
    const { accounts, bots, connection, transcripts } = state;
    await mount(
      state,
      createElement(WorkPanel, {
        ...{ bot: bots[0]!, task: null, transcript: undefined, drawer: false, tab: "files" },
        ...{ closeRef: { current: null }, panelRef: { current: null }, online: true },
        ...{ onClose: () => {}, onTab: () => {}, onFilePath: () => {}, onShowQuestion: () => {} },
        ...{ connectedAt: 9, fileRequest: null, onShowInChat: null, onShowStep: null },
        ...{ computer: undefined, interactive: true, onRequestAccess: null, tasks: [] },
        ...{ accounts, bots, connection, transcripts },
      } as never),
    );
    const why = shown!.root.findAll(
      (node) => typeof node.type === "string" && node.props.id === "work-hero-admin",
    );
    return (why as Drawn[]).map(textOf);
  });
  const member = ["Changing Pip's name and label needs admin access."];
  expect(seen).toEqual({ one: [], second: [], manager: [], member, nobody: [UNMARKED] });
});

it("#3617: Computers' list has what is paired for who may read it, and the way to connect a phone for who may let one in", async () => {
  const rows = (paired: unknown) =>
    byPerson(async (who) => {
      await computers(who, paired);
      return parts("settings-your-phone").map((row) =>
        textOf(row).startsWith("Your iPhone") ? "connect" : "paired",
      );
    });
  const listedTo = { ...PAIRED("one") };
  expect(await rows(listedTo)).toEqual({
    ...{ one: ["paired"], second: ["paired"], manager: ["paired"] },
    ...{ member: [], nobody: [] },
  });
  expect(await rows({ ...listedTo, devices: [] })).toEqual({
    ...{ one: ["connect"], second: [], manager: [], member: [], nobody: [] },
  });
  // The page's one sentence stands either way.
  expect(text()).toContain("Open a computer to check its connection or switch to it.");
});

it("#3617: a computer that runs the engine's bots shows its state and bots to everyone, and is added and removed by who may", async () => {
  const seen = await byPerson(async (who) => {
    await computers(who);
    await press("MacBook Air");
    const page = text();
    const removes = offers(["Remove MacBook Air"]).length;
    await computers(who);
    await press("Add computer");
    // Without a code to make, Add goes on to what the app itself does.
    const code = text().includes("Run your bots on another computer");
    return { bots: page.includes("Otto"), state: page.includes("Connected"), removes, code };
  });
  const may = { bots: true, state: true, removes: 1, code: true };
  const told = { ...may, removes: 0, code: false };
  expect(seen).toEqual({
    ...{ one: may, second: may },
    ...{ manager: told, member: told, nobody: told },
  });
});

it("#3617: a bot's page says where it works to everyone, and lets who may move it", async () => {
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    const { accounts, bots, connection } = state;
    const says: unknown[] = [];
    for (const [id, where] of [
      ["pip", "studio"],
      ["otto", "MacBook Air"],
    ] as const) {
      await mount(
        state,
        createElement(BotSettings, {
          bot: bots.find((each) => each.id === id)!,
          ...{ accounts, bots, tasks: [], transcripts: {}, connection },
          ...{ visible: true, announce: () => {} },
        }),
      );
      says.push(text().includes(`Works on${where}`), offers(["Works on", "Runs on"]));
    }
    // Otto's agent there, and on a line of its own its sign-in: a row that opens nothing for the rest.
    const rows = shown!.root.findAll((node) => node.props.className === "b-open-body b-runs-on");
    return [...says, rows.map((row) => (row as Drawn).children.map(textOf))];
  });
  const runsOn = [["Runs on", "Codex", WORKS_ON_WORDS.notReported("MacBook Air")]];
  const may = [true, ["Works on", "Runs on"], true, ["Works on", "Runs on"], runsOn];
  // On the engine's computer the subscription is a Manager's to choose; elsewhere choosing it moves the bot.
  const told = [true, ["Runs on"], true, [], runsOn];
  expect(seen).toEqual({ one: may, second: may, manager: told, member: told, nobody: told });
});

it("#3617: what is open for an Owner closes as they become a Manager, and stays closed", async () => {
  const providers = (state: ClawtrateState) =>
    createElement(Providers, { state, account: "codex:side" });
  const list = (state: ClawtrateState) => createElement(Computers, { state });
  const page = ({ accounts, bots, connection }: ClawtrateState) =>
    createElement(BotSettings, {
      ...{ bot: bots.find(({ id }) => id === "otto")!, accounts, bots, connection },
      ...{ tasks: [], transcripts: {}, visible: true, announce: () => {} },
    });
  const field = () => shown!.root.findAll((node) => node.type === "input").length;
  const sheet = (testId: string) => () => parts(testId).length;
  const answers = { pairedDevices: PAIRED("second"), machinesFound: [], importHomes: [] };
  // What draws it, the presses that open it, whether it is open, and what stands there after.
  for (const [drawn, presses, open, after] of [
    [providers, ["Name"], field, "NameSide"],
    [providers, ["Remove"], sheet("confirm"), "NameSide"],
    [list, ["Add computer"], sheet("work-code"), "Add computer"],
    [list, ["MacBook Air", "Remove MacBook Air"], sheet("work-machine-remove"), "Connected"],
    [page, ["Runs on"], sheet("move-bot"), "Works onMacBook Air"],
  ] as const) {
    const [owner, manager] = [stateFor("second"), stateFor("manager")];
    await mount(owner, drawn(owner), answers);
    for (const name of presses) await press(name);
    expect(open(), presses.at(-1)).toBe(1);
    await becomes(manager, drawn(manager));
    expect(open(), presses.at(-1)).toBe(0);
    expect(text()).toContain(after);
    await becomes(owner, drawn(owner));
    expect(open(), presses.at(-1)).toBe(0);
  }
});

// The engine's update ------------------------------------------------------------------

it("#3617: everyone sees that the engine is older, and who may update it is asked and offered to", async () => {
  const NOW = { phase: "available", current: "0.1.0", newest: "1.0.0" } as const;
  function Update() {
    const { connection, engineUpdate } = current;
    const reading = useDesktopUpdateSnapshot(noDesktopUpdates, connection, HOST, engineUpdate);
    return createElement(
      "main",
      null,
      createElement(UpdateButton, { reading, waitingMessages: "", onOpenUpdates: () => {} }),
      createElement(UpdatesPage, { ...reading, waitingMessages: "", onOpenComputer: () => {} }),
    );
  }
  // An app that keeps no updates of its own: its version is the host's.
  const HOST = { kind: "web", version: "1.0.0" } as const;
  let current!: ClawtrateState;
  const seen = await byPerson(async (who) => {
    current = stateFor(who);
    await mount(current, createElement(Update));
    const [version, older] = [text().includes("0.1.0"), text().includes("Older than this app")];
    const checks = asked.includes("checkEngineUpdate");
    current = { ...current, engineUpdate: NOW };
    await mount(current, createElement(Update));
    return {
      version,
      older,
      checks,
      offered: offers(["Update studio", "Update Clawtrate on studio"]),
    };
  });
  const may = {
    ...{ version: true, older: true, checks: true },
    offered: ["Update studio", "Update Clawtrate on studio"],
  };
  const told = { ...may, checks: false, offered: [] };
  expect(seen).toEqual({
    ...{ one: may, second: may },
    ...{ manager: told, member: told, nobody: told },
  });
  const behind = { computer: "studio", version: "0.1.0", app: "1.0.0" };
  for (const who of EVERYONE) {
    const state = stateFor(who);
    const may = who === "one" || who === "second";
    expect(engineCheckDue(behind, state), who).toBe(may);
    expect(engineCard(behind, state) !== null, who).toBe(may);
    expect(engineCard(behind, { ...state, engineUpdate: { phase: "restarting" } }) !== null).toBe(
      may,
    );
  }
});

// In the chat and the first run ----------------------------------------------------------

it("#3617: a run its agent couldn't start says why to everyone, with Sign in for who may", async () => {
  const task = { key: "t1", botId: "pip", title: "Plan", status: "idle", updatedAt: 5 } as Task;
  const seen = await byPerson(async (who) => {
    const run = newRun(
      "r1",
      {
        ...{ state: "failed", origin: "user", endedAt: 5 },
        error: { kind: "not-signed-in", message: "Signed out.", subscription: "codex" } as never,
      } as never,
      5,
    );
    const transcript = {
      ...{ ...emptyActivity, linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: "t1" },
      ...{ status: "ready", items: [], runs: [run], outbox: [], error: null, hasMore: false },
      ...{ live: null, loadedAt: 5 },
    } as unknown as Transcript;
    const state = {
      ...stateFor(who),
      ...{ tasksByBot: { pip: [task] }, transcripts: { t1: transcript } },
    };
    await mount(
      state,
      createElement(Conversation, {
        ...{ task, bot: state.bots[0], taskCount: 1, discovery: state.discovery, transcript },
        ...{ openError: null, panelOpen: false, strip: null, refreshNote: false },
        ...{ interactive: true, connection: state.connection, online: true, current: true },
        ...{ granted: false, onTogglePanel() {}, onOpenPanel() {}, onBack() {}, onReload() {} },
      } as never),
    );
    const [card] = parts("agent-missing");
    return [textOf(card!).includes("isn't signed in"), offers(["Sign in"]).length];
  });
  const [may, told] = [
    [true, 1],
    [true, 0],
  ];
  expect(seen).toEqual({ one: may, second: may, manager: told, member: told, nobody: told });
});

it("#3617: a bot's change to what is the engine owner's keeps its line for everyone, with Undo for who may", async () => {
  const added = {
    kind: "subscription-added" as const,
    ...{ subscriptionId: "side", addId: "a1", agent: "codex", name: "Side", undone: false },
  };
  const change = { changeId: "c1", undone: false } as never;
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    await mount(state, createElement(AddedLine, { line: added, bot: "Pip" }));
    const line = [text().includes("Side"), ...offers(["Sign in", "Undo"])];
    await mount(state, createElement(SettingChangeLine, { change, text: "Pip set it." }));
    return [line, [text().includes("Pip set it."), ...offers(["Undo"])]];
  });
  const told = [[true], [true]];
  expect(seen).toEqual({
    one: [
      [true, "Sign in", "Undo"],
      [true, "Undo"],
    ],
    second: [[true, "Sign in"], [true]],
    ...{ manager: told, member: told, nobody: told },
  });
});

it("#3617: a bot's change to only look at the Mac keeps its line for everyone, with Undo for who may change that", async () => {
  const line = { kind: "mac-view-only", botId: "pip", changeId: "c1", undone: false } as const;
  const seen = await byPerson(async (who) => {
    const state = stateFor(who);
    const connection = { ...state.connection, macComputer: true };
    await mount({ ...state, connection }, createElement(SettingLine, { line, bot: "Pip" }));
    return [text().includes("Pip"), ...offers(["Undo"])];
  });
  const [may, told] = [[true, "Undo"], [true]];
  expect(seen).toEqual({ one: may, second: may, manager: told, member: told, nobody: told });
});

it("#3617: with no bots the page of agents opens for who may set one up, its offer to bring bots over for the engine's owner, and a Manager still has New bot", async () => {
  const seen = await byPerson(async (who) => {
    storage.clear();
    const state = {
      ...stateFor(who, { bots: [] }),
      discovery: { ...initialState.discovery, status: "ready", partial: false },
    } as ClawtrateState;
    await mount(
      state,
      createElement(Shell, {
        ...{ state, info, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
      { importHomes: [] },
    );
    const page = parts("first-run").length;
    return { page, asksForBots: asked.includes("importHomes"), starts: offers(["Get started"]) };
  });
  const starts = ["Get started"];
  expect(seen).toEqual({
    one: { page: 1, asksForBots: true, starts },
    second: { page: 1, asksForBots: false, starts },
    manager: { page: 0, asksForBots: false, starts },
    ...{ member: { page: 0, asksForBots: false, starts: [] } },
    ...{ nobody: { page: 0, asksForBots: false, starts: [] } },
  });
});
