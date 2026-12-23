// Settings › Computers' list: where the bots live, each computer with how it is reached, its bots
// and its state, then what is paired with the computer in use. Every name is made up.
import {
  initialState,
  type Bot,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type PairedDevicesRead,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  AddComputer,
  botsLine,
  botsOf,
  ComputersList,
  computersWords as W,
} from "../src/settings/ComputersPage.tsx";
import { machinesOf, type Machine } from "../src/setup/MachinesSection.tsx";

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
    // Connected with no bots: there are none yet.
    expect(botsOf(box, [], [home("box", { kind: "ssh", bots: [] })], true)).toEqual([]);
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
    expect(list.text(list.row())).toBe(`Phones and other appsPip's phone, Desk${W.paired}`);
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
