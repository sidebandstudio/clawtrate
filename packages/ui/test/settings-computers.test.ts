// Settings › Computers' list: where the bots live, each computer with how it is reached, its bots
// and its state, then what is paired with the computer in use. Every name is made up.
import {
  initialState,
  type Bot,
  type BotBinding,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GatewayAccount,
  type HostInfo,
  type PairedDevicesRead,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { OTHER_WORDS } from "../src/OtherComputer.tsx";
import {
  AddComputer,
  botsLine,
  botsOf,
  ComputerBots,
  ComputersList,
} from "../src/settings/ComputersPage.tsx";
import { computersWords as W } from "../src/settings/computers-words.ts";
import { MachinePage, machinesOf, type Machine } from "../src/setup/MachinesSection.tsx";

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

// A render that runs effects, as a window does, so the paired devices are read and a row pressed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): {
    root: { findAll(test: (node: { props: Record<string, unknown> }) => boolean): Node[] };
  };
  act(work: () => void | Promise<void>): Promise<void>;
};
type Node = { props: Record<string, unknown>; children: unknown[] };

const bot = (id: string, name: string): Bot => ({ id, name }) as Bot;
const PIP = bot("pip", "Pip");
const JUNE = bot("june", "June");
const OTTO = bot("otto", "Otto");

const home = (id: string, more: Partial<BotHome>): BotHome =>
  ({ id, name: id, current: false, connected: true, bots: [], tasksByBot: {}, ...more }) as BotHome;

const HOMES: BotHome[] = [
  home("here", { kind: "here", name: "this Mac", current: true, bots: [PIP, JUNE] }),
  home("box", { kind: "ssh", name: "homelab", bots: [OTTO] }),
  home("studio", { kind: "code", name: "studio", connected: false }),
];

/**
 * The list's state: this Mac's bots read on its connection, unless `answered` is false; `more`
 * changes the connection.
 */
function stateOf(
  homes: BotHome[] = HOMES,
  answered = true,
  more: Partial<ClawtrateState["connection"]> = {},
): ClawtrateState {
  const state: ClawtrateState = {
    ...initialState,
    bots: answered ? [PIP, JUNE] : [],
    botHomes: homes,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "engine-1",
      computer: "this Mac",
      scopes: ["read", "operate", "manage", "owner"],
      canManage: true,
      machine: {
        kept: { name: "homelab", current: false, revoked: false, removal: null },
        list: [
          {
            id: "box",
            name: "homelab",
            target: "homelab",
            current: false,
            revoked: false,
            removal: null,
          },
        ],
        run: null,
      },
      ...more,
    },
  };
  const { gatewayId, target, connectedAt } = state.connection;
  return answered
    ? { ...state, discovery: { ...state.discovery, botsRead: { gatewayId, target, connectedAt } } }
    : state;
}

const bridgeOf = (
  state: ClawtrateState,
  invoke: (command: BridgeCommand) => Promise<unknown> = () => new Promise(() => {}),
) =>
  ({
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke,
  }) as unknown as ClawtrateBridge;

const listOf = (
  state: ClawtrateState,
  homes: BotHome[],
  more: { onOpen?: (machine: Machine) => void; onPhone?: () => void } = {},
) =>
  createElement(ComputersList, {
    machines: machinesOf(state.connection, [], undefined, homes),
    here: "this Mac",
    work: [],
    hereState: null,
    phones: true,
    removed: null,
    onOpen: more.onOpen ?? (() => {}),
    onWork: () => {},
    onPhone: more.onPhone ?? (() => {}),
    add: null,
  });

function draw(homes: BotHome[] = HOMES, state = stateOf(homes)) {
  return renderToStaticMarkup(
    createElement(BridgeProvider, { bridge: bridgeOf(state), children: listOf(state, homes) }),
  )
    .replaceAll("&#x27;", "'")
    .replaceAll("<!-- -->", "");
}

/** The list drawn as in a window, the paired devices answered by `paired`; what was pressed. */
async function mount(
  paired: PairedDevicesRead | "refused",
  homes: BotHome[] = HOMES,
  state = stateOf(homes),
) {
  const asked: string[] = [];
  const opened: string[] = [];
  const invoke = (command: BridgeCommand) => {
    asked.push(command.type);
    return paired === "refused" ? Promise.reject(new Error("refused")) : Promise.resolve(paired);
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state, invoke),
        children: listOf(state, homes, {
          onOpen: (machine) => void opened.push(`page ${machine.name}`),
          onPhone: () => void opened.push("code"),
        }),
      }),
    );
    await Promise.resolve();
  });
  const text = (node: Node): string =>
    node.children.map((each) => (typeof each === "string" ? each : text(each as Node))).join("");
  const row = () =>
    tree.root.findAll((node) => node.props["data-testid"] === "settings-your-phone")[0]!;
  const groups = () =>
    tree.root
      .findAll((node) => node.props.className === "sp-group" && node.props.role === "group")
      .map(text);
  return { asked, opened, row, text, groups };
}

const STAMP = { gatewayId: "engine-1", target: 0, hello: 1, list: 1 };
const device = (id: string, name: string) => ({
  id,
  name,
  createdAt: 0,
  lastSeenAt: 0,
  connected: false,
});

describe("#4657: Settings › Computers' list", () => {
  it("#4657: groups the computers under where your bots live, then the phone of the one in use", () => {
    const html = draw();
    expect(html).toContain(W.live);
    expect(html.indexOf(W.live)).toBeLessThan(html.indexOf("Your iPhone"));
    // Nothing is known to be paired yet: the row makes a code, under no heading of its own.
    expect(html).not.toContain(W.pairedWith("this Mac"));
    expect(html).toContain("Your iPhone");
    expect(html).toContain("Connect a phone to this Mac");
    // Add computer stands beside the title now, not as a row of the list.
    expect(html).not.toContain("To run your bots, or over SSH");
  });

  it("#4657: each computer's row names its bots, as its own record last gave them", () => {
    const html = draw();
    expect(html).toContain("This device · Pip, June");
    expect(html).toContain("SSH · Otto");
    // One not connected whose bots aren't known names none.
    expect(html).toMatch(/Setup code<span class="mh-sub">/);
  });

  it("#4657: a computer's bots are the shown ones for the one in use, none known for one offline with none read", () => {
    const [here, box, studio] = machinesOf(
      { ...initialState.connection, engine: true },
      [],
      undefined,
      HOMES,
    ) as [Machine, Machine, Machine];
    expect(botsOf(here, [PIP], HOMES, true)).toEqual([PIP]);
    expect(botsOf(box, [PIP], HOMES, true)).toEqual([OTTO]);
    expect(botsOf(studio, [PIP], HOMES, true)).toBeNull();
    // Connected with an empty list read on this connection.
    expect(botsOf(box, [], [home("box", { kind: "ssh", tasksRead: true })], true)).toEqual([]);
    // Connected, its bots still being read: none known yet.
    expect(
      botsOf(box, [], [home("box", { kind: "ssh", bots: [], connecting: true })], true),
    ).toBeNull();
    // The one in use, until its engine has answered with its list: none known.
    expect(botsOf(here, [], HOMES, false)).toBeNull();
  });

  it("#4657: a computer with many bots names the first ones and says how many more", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ ...PIP, id: `b${i}`, name: `B${i}` }));
    expect(botsLine(many(6))).toBe(" · B0, B1, B2, B3, B4, B5");
    expect(botsLine(many(7))).toBe(" · B0, B1, B2, B3, B4 and 2 more");
    expect(botsLine([])).toBe(` · ${W.noBots}`);
    expect(botsLine(null)).toBeNull();
  });

  it("#4657: says this computer is this device and another is reached over SSH, then how a computer is opened", () => {
    const html = draw();
    expect(html).toContain(`${W.thisDevice} · Pip, June`);
    expect(html).toContain(`${W.ssh} · Otto`);
    expect(W.foot).toBe("Open a computer to check its connection or switch to it.");
    expect(html.indexOf(W.foot)).toBeGreaterThan(html.indexOf("Your iPhone"));
    expect(
      renderToStaticMarkup(createElement(AddComputer, { added: false, onAdd: () => {} })),
    ).toContain(`${W.add}</button>`);
    expect(W.add).toBe("Add computer");
  });

  it("#4657: names no bots of the computer in use while it connects, and says none only once it answered with none", () => {
    const connecting = stateOf(HOMES, false, { status: "connecting" });
    expect(draw(HOMES, connecting)).toContain("This device<");
    expect(draw(HOMES, connecting)).not.toContain(W.noBots);
    // Connected, but its engine never answered with a list.
    const silent = stateOf(HOMES, false);
    expect(draw(HOMES, silent)).not.toContain(W.noBots);
    expect(draw(HOMES, silent)).not.toContain("Pip");
    // It answered, with none.
    const none = { ...stateOf(HOMES), bots: [] };
    expect(draw(HOMES, none)).toContain(`This device · ${W.noBots}`);
  });
});

function computerBots(state: ClawtrateState, homeId: string) {
  const machine = machinesOf(state.connection, [], undefined, state.botHomes).find(
    (each) => each.homeId === homeId,
  )!;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: bridgeOf(state),
      children: createElement(ComputerBots, { machine }),
    }),
  ).replaceAll("\u00a0", " ");
}

it("#5505: the same bot id on two computers keeps each name and model, and the subscription stays on its own computer", () => {
  const state = stateOf([
    HOMES[0]!,
    home("box", { kind: "ssh", bots: [{ ...PIP, name: "Finch", model: "sample/blue" }] }),
  ]);
  state.bots = [{ ...PIP, model: "green" }];
  state.accounts = {
    ...state.accounts,
    readOn: state.discovery.botsRead!,
    bindings: [{ botId: "pip", account: "codex:work", provider: "codex" } as BotBinding],
    accounts: [{ id: "codex:work", provider: "codex", label: "Work" } as GatewayAccount],
  };
  const here = computerBots(state, "here");
  expect(here).toContain(">Pip</span>");
  expect(here).toContain("Codex · Work · green");
  expect(here).not.toContain("Last reported");
  const away = computerBots(state, "box");
  expect(away).toContain(">Finch</span>");
  expect(away).toContain(">blue</small>");
  expect(away).not.toMatch(/Codex|Work|green|Pip|sample/);

  // The bot still lives here when another computer runs it on its own sign-in.
  state.bots = [{ ...PIP, model: "green", worksOn: "office" }];
  expect(computerBots(state, "here")).toContain(">Codex · green</small>");
  state.bots = [{ ...PIP, needsSubscription: true }];
  expect(computerBots(state, "here")).toContain(">Needs a subscription</small>");

  state.bots = [{ ...PIP, model: "green" }];
  state.accounts.readOn = { ...state.discovery.botsRead!, gatewayId: "previous" };
  expect(computerBots(state, "here")).toContain(">green</small>");
});

it("#5505: a bot moved to a new subscription shows its model only once chosen there", () => {
  const state = stateOf();
  state.bots = [{ ...PIP, model: "bravo/large" }];
  const binding = {
    botId: "pip",
    provider: "opencode",
    model: "bravo/large",
    modelChoice: "needed",
  } as BotBinding;
  state.accounts = { ...state.accounts, readOn: state.discovery.botsRead!, bindings: [binding] };
  expect(computerBots(state, "here")).toContain(">OpenCode</small>");
  binding.modelChoice = "made";
  expect(computerBots(state, "here")).toContain(">OpenCode · large</small>");
});

it("#5505: switching computers keeps the previous subscription's model hidden on the first computer", () => {
  const first = stateOf();
  first.bots = [
    { ...PIP, model: "bravo/large", needsModel: true },
    { ...JUNE, model: "sample/green" },
  ];
  first.accounts = {
    ...first.accounts,
    readOn: first.discovery.botsRead!,
    bindings: [{ botId: "pip", provider: "opencode", modelChoice: "needed" } as BotBinding],
  };
  expect(computerBots(first, "here")).toContain(">OpenCode</small>");

  const here = home("here", { kind: "here", bots: first.bots });
  const box = home("box", { kind: "ssh", current: true, bots: [{ ...PIP, model: "blue" }] });
  const switched = stateOf([here, box], true, { gatewayId: "engine-2", computer: "box" });
  switched.bots = box.bots;
  expect(computerBots(switched, "box")).toContain(">blue</small>");
  const original = computerBots(switched, "here");
  expect(original).toContain(">Pip</span>");
  expect(original).not.toMatch(/large|blue/);
  expect(original).toContain(">green</small>");
});

it("#5505: after switching, the other computer reports the bot's program from its own tasks, without a subscription from here", () => {
  const away = home("box", {
    kind: "ssh",
    tasksRead: true,
    bots: [{ ...PIP, model: "blue" }],
    tasksByBot: {
      pip: [{ botId: "pip", inheritedModel: "claude/blue", modelOverride: "codex/green" } as Task],
    },
  });
  const state = stateOf([HOMES[0]!, away]);
  state.accounts = {
    ...state.accounts,
    readOn: state.discovery.botsRead!,
    bindings: [{ botId: "pip", account: "codex:work", provider: "codex" } as BotBinding],
    accounts: [{ id: "codex:work", provider: "codex", label: "Work" } as GatewayAccount],
  };
  const shown = computerBots(state, "box");
  expect(shown).toContain(">Claude Code · blue</small>");
  expect(shown).not.toMatch(/Codex|Work|green|Last reported/);
  delete away.tasksRead;
  expect(computerBots(state, "box")).toContain(">Claude Code · blue</small>");
  away.connected = false;
  away.tasksByBot = {};
  expect(computerBots(state, "box")).toContain(">blue</small>");
});

it("#5505: Last reported appears once in the Bots heading while the other computer's list is out of date", () => {
  const box = home("box", {
    kind: "ssh",
    bots: [
      { ...PIP, model: "blue" },
      { ...JUNE, model: "green" },
    ],
  });
  const state = stateOf([HOMES[0]!, box]);
  const stale = () => {
    const html = computerBots(state, "box");
    expect(html.match(/Last reported/g)).toHaveLength(1);
    expect(html).toMatch(/<h4[^>]*>Bots.*Last reported.*<\/h4>/);
    expect(html).toContain(">blue</small>");
    expect(html).toContain(">green</small>");
  };
  stale();
  box.tasksRead = true;
  expect(computerBots(state, "box")).not.toContain("Last reported");
  box.connected = false;
  stale();
});

it("#5505: another computer can connect before it reports that it has no bots", () => {
  const box = home("box", { kind: "ssh", connected: true, bots: [] });
  const state = stateOf([HOMES[0]!, box]);
  expect(computerBots(state, "box")).toBe("");
  box.tasksRead = true;
  expect(computerBots(state, "box")).toContain(W.noBots);
});

it("#5505: the computer page lists every bot and says none only after a list arrives", () => {
  const state = stateOf();
  expect(computerBots(stateOf(HOMES, false), "here")).toBe("");
  expect(computerBots(state, "studio")).toBe("");
  expect(computerBots({ ...state, bots: [] }, "here")).toContain(W.noBots);
  state.bots = Array.from({ length: 8 }, (_, i) => bot(String(i), `Bot ${i}`));
  expect(computerBots(state, "here").match(/role="listitem"/g)).toHaveLength(8);
});

/** This Mac's bots live on `homelab`: this Mac isn't in use, `here` changing its own record. */
const away = (here: Partial<BotHome> = {}): BotHome[] => [
  home("box", { kind: "ssh", name: "homelab", current: true, bots: [OTTO] }),
  home("here", { kind: "here", name: "this Mac", bots: [PIP, JUNE], ...here }),
  home("studio", { kind: "code", name: "studio", connected: false }),
];

/** This Mac's page, drawn as in a window; what it sent, answered only by `answer`. */
async function herePage(
  homes: BotHome[],
  more: Partial<ClawtrateState["connection"]> = {},
  pendingRemovals?: ClawtrateState["pendingRemovals"],
) {
  const sent: BridgeCommand[] = [];
  let answer!: () => void;
  const ask = (command: BridgeCommand) => {
    sent.push(command);
    return new Promise<unknown>((resolve) => {
      answer = () => resolve(true);
    });
  };
  const state = {
    ...stateOf(homes, true, more),
    engineAgents: [],
    ...(pendingRemovals && { pendingRemovals }),
  };
  const machine = machinesOf(state.connection, [], undefined, homes).find(
    ({ kind }) => kind === "here",
  )!;
  const element = createElement(BridgeProvider, {
    bridge: { ...bridgeOf(state, ask), send: ask } as unknown as ClawtrateBridge,
    children: createElement(MachinePage, {
      machine,
      connection: state.connection,
      here: "this Mac",
      hereState: "Running",
      other: null,
      onDetails: null,
      onRemove: () => {},
      onConnectAgain: () => {},
      onInstall: () => {},
      onTurnedAway: () => {},
      onGone: () => {},
      onClose: () => {},
      phoneAsk: 0,
      onPhoneAsked: () => {},
    }),
  });
  const html = renderToStaticMarkup(element).replaceAll("&#x27;", "'");
  let tree!: ReturnType<typeof create>;
  await act(() => {
    tree = create(element);
  });
  const buttons = () =>
    tree.root.findAll((node) => (node as unknown as { type: unknown }).type === "button");
  const press = (at: number) =>
    act(() => (buttons()[at]!.props.onClick as (event: object) => void)({}));
  return { html, sent, buttons, press, answer: () => act(async () => answer()) };
}

it("#6058: only a listed computer's own page says that its cancelled device still awaits removal", async () => {
  const homes = away({ name: "Studio", called: "Studio" });
  const pendingRemovals = [{ homeId: "here" }];
  const page = await herePage(homes, {}, pendingRemovals);
  expect(page.html).toContain(
    "This device wasn't removed yet. Clawtrate tries again when it next connects to Studio.",
  );
  expect(page.html).not.toContain("You can also remove it");
  expect(page.buttons()).toHaveLength(1);
  expect(draw(homes, { ...stateOf(homes), pendingRemovals })).not.toContain("wasn't removed");
  const other = await herePage(homes, {}, [{ homeId: "studio" }]);
  expect(other.html).not.toContain("wasn't removed");
});

it("#6058: Computers explains manual removal for an unlisted computer, also when its name is unknown", () => {
  const state = { ...stateOf(), pendingRemovals: [{ computer: "Studio" }, {}] };
  const list = draw(HOMES, state);
  for (const name of ["Studio", "that computer"]) {
    expect(list).toContain(
      `This device wasn't removed yet. Clawtrate tries again when it next connects to ${name}. You can also remove it on ${name}, in its list of devices.`,
    );
  }
  expect(draw()).not.toContain("wasn't removed");
});

it("#6985: Computers says the computers added last only until Clawtrate quits while no keyring keeps them", () => {
  const line =
    "This computer's keyring isn't available, so the computers you add are kept only until Clawtrate quits.";
  expect(W.noKeyring).toBe(line);
  const list = draw(HOMES, { ...stateOf(), noKeyring: true });
  expect(list).toContain(`<p class="settings-note" role="status">${line}</p>`);
  // Said once, above the list of computers.
  expect(list.split(line)).toHaveLength(2);
  expect(list.indexOf(line)).toBeLessThan(list.indexOf(W.live));
  expect(draw()).not.toContain("keyring");
});

describe("#4657: Switch is on each computer's own page", () => {
  it("#4657: no computer's row has Switch, each opens its page, and an offline one keeps Retry", async () => {
    const homes = away();
    const html = draw(homes);
    expect(html).not.toContain(">Switch<");
    expect(html.match(/class="mh-open sp-words"/g)).toHaveLength(3);
    expect(html.match(/mh-chev/g)).toHaveLength(3);
    expect(html.match(/aria-label="Retry [^"]*"/g)).toEqual(['aria-label="Retry studio"']);
    // This Mac offline too: its own Retry.
    expect(draw(away({ connected: false }))).toContain('aria-label="Retry this Mac"');
  });

  it("#4657: this Mac's page while the bots live elsewhere says until when its bots work, which they are and its state, with Switch alone", async () => {
    const page = await herePage(away(), {
      backgroundEngine: { state: "open", app: "on" } as never,
    });
    expect(page.html).toContain(">Bots here work while this Mac is awake.<");
    expect(page.html.match(/role="listitem"/g)).toHaveLength(2);
    expect(page.html).toContain(">Pip</span>");
    expect(page.html).toContain(">June</span>");
    expect(page.html).toContain(">Connected<");
    // Switch is all there is to press: no agents, bringing bots over, phones, details or Remove.
    expect(page.buttons().map(({ props }) => props["aria-label"])).toEqual(["Switch to this Mac"]);
    for (const left of ["Running", OTHER_WORDS.phones, "Remove", "Details"])
      expect(page.html).not.toContain(left);
  });

  it("#4657: this Mac's page names no bots while none are known", async () => {
    const page = await herePage(away({ connected: false, bots: [] }));
    expect(page.html).not.toContain("<small>");
    expect(page.html).toContain(">Offline<");
    await page.press(0);
    expect(page.sent).toEqual([{ type: "retryBotHome", homeId: "here" }]);
  });

  it("#4657: Switch on this Mac's page asks for this Mac once, however often it is pressed while it goes", async () => {
    const page = await herePage(away());
    await page.press(0);
    await page.press(0);
    expect(page.sent).toEqual([{ type: "useBotHome", homeId: "here" }]);
    // Answered, and still not in use: it can be pressed again.
    await page.answer();
    await page.press(0);
    expect(page.sent).toHaveLength(2);
  });

  it("#4657: back from a computer's page the keyboard is on its row, and on no other", () => {
    const homes = away();
    const state = stateOf(homes);
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: bridgeOf(state),
        children: createElement(ComputersList, {
          ...(listOf(state, homes).props as ComponentProps<typeof ComputersList>),
          from: "here",
        }),
      }),
    );
    expect(html.match(/autofocus=""/gi)).toHaveLength(1);
    expect(html).toMatch(/autofocus=""[^>]*><span class="sp-title">This Mac</i);
  });
});

describe("#4657: Settings › Computers' phone row", () => {
  it("#4657: with something paired, names it under the computer, and a press opens that computer's page", async () => {
    const list = await mount({
      kind: "listed",
      stamp: STAMP,
      devices: [device("me", "This app"), device("a", "Pip's phone"), device("b", "Desk")],
      self: "me",
    });
    expect(list.asked).toEqual(["pairedDevices"]);
    expect(list.groups().some((each) => each.startsWith(W.pairedWith("this Mac")))).toBe(true);
    expect(list.text(list.row())).toBe(`Phones and other computersPip's phone, Desk${W.paired}`);
    await act(() => (list.row().props.onClick as () => void)());
    expect(list.opened).toEqual(["page this Mac"]);
  });

  it("#4657: with nothing paired, or nothing read, Your iPhone makes a code, under no heading", async () => {
    for (const answer of [
      { kind: "listed", stamp: STAMP, devices: [device("me", "This app")], self: "me" },
      { kind: "failed" },
      "refused",
    ] as (PairedDevicesRead | "refused")[]) {
      const list = await mount(answer);
      expect(list.groups().some((each) => each.startsWith(W.pairedWith("this Mac")))).toBe(false);
      expect(list.text(list.row())).toBe("Your iPhoneConnect a phone to this Mac");
      await act(() => (list.row().props.onClick as () => void)());
      expect(list.opened).toEqual(["code"]);
    }
  });

  it("#4657: reads nothing where this app may not manage the devices there", async () => {
    const list = await mount({ kind: "failed" }, HOMES, stateOf(HOMES, true, { canManage: false }));
    expect(list.asked).toEqual([]);
    expect(list.text(list.row())).toContain("Your iPhone");
  });

  it("#4657: names this Mac in the heading while the bots live on its background engine, as the row does", async () => {
    const homes = [
      home("here", { kind: "here", name: "this Mac" }),
      home("engine", { kind: "code", name: "Clawtrate engine", thisMac: true, current: true }),
    ];
    const list = await mount(
      { kind: "listed", stamp: STAMP, devices: [device("a", "Pip's phone")], self: null },
      homes,
    );
    expect(list.groups().some((each) => each.startsWith(W.pairedWith("this Mac")))).toBe(true);
    expect(list.groups().some((each) => each.startsWith(W.pairedWith("Clawtrate engine")))).toBe(
      false,
    );
  });
});
