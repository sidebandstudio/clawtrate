// Whether a team's lead works on its own or asks first, on the team's page and in Set roles
// (#6490): the bot's own setting, said and changed there after a question. How it looks is in
// visual/; a team that works through it is in e2e-engine/lead-permission.spec.ts.
import {
  CONNECTION_CHANGED,
  initialState,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";

vi.mock("react-dom", async (original) => ({
  ...(await original<object>()),
  createPortal: (children: unknown) => children,
}));

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const OWN = "Work on its own";
const ASK = "Ask me first";
const bot = (id: string, name: string, more: Partial<Bot> = {}) =>
  ({ id, name, theme: null, permissions: "ask", ...more }) as Bot;
const PIP = bot("pip", "Pip");
const JUNE = bot("june", "June");
const OTTO = bot("otto", "Otto", { permissions: "full" });
const TEAM: BotTeam = {
  ...{ id: "homes", name: "Homes", goal: null, example: null, leadBotId: "pip", revision: 1 },
  ...{ route: "lead", chatKey: null },
  members: [
    { botId: "pip", role: "Decides" },
    { botId: "june", role: "" },
  ],
};

let tree: Renderer | null = null;
beforeEach(() => {
  const none = () => null;
  vi.stubGlobal("document", {
    ...{ activeElement: null, body: null, querySelector: none, getElementById: () => ({}) },
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  // A sheet a check left open with changes would open again on them.
  forgetSheets("engine-1");
  vi.unstubAllGlobals();
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The page over an engine that keeps what it is sent and, unless told, changes nothing by itself. */
async function show(
  bots: Bot[],
  {
    answer = () => Promise.resolve() as Promise<unknown>,
    more = {} as Partial<ClawtrateState>,
  } = {},
) {
  const read = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  let state = {
    ...initialState,
    bots,
    botTeams: [TEAM],
    accounts: {
      ...initialState.accounts,
      bindings: bots.map(({ id }) => ({ botId: id, provider: "claude", account: null })),
    },
    discovery: { ...initialState.discovery, botsRead: read },
    connection: {
      ...initialState.connection,
      ...read,
      ...{ status: "connected", engine: true, computer: "studio", botTeams: true },
      ...{ scopes: ["read", "operate", "manage"], canOperate: true, canManage: true },
    },
    ...more,
  } as unknown as ClawtrateState;
  const sent: BridgeCommand[] = [];
  const watchers = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watcher: () => void) => (watchers.add(watcher), () => watchers.delete(watcher)),
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => (sent.push(command), answer()),
  } as unknown as ClawtrateBridge;
  const page = createElement(BotTeamsSection, { announce: () => {}, onOpenTask: null });
  await act(
    () => void (tree = create(createElement(BridgeProvider, { bridge, children: page as never }))),
  );
  const all = (test: (node: Instance) => boolean) =>
    tree!.root.findAll((node) => typeof node.type === "string" && test(node));
  const byId = (id: string) => all((node) => node.props["data-testid"] === id);
  /** The control in Set roles while that is open, else the page's. */
  const control = () => byId("lead-permission").at(-1);
  const options = () => control()?.findAll((node) => node.props.role === "radio") ?? [];
  const option = (name: string) => options().find((node) => node.props["aria-label"] === name)!;
  const press = (node: Instance | undefined, detail = 1) =>
    act(async () => {
      if (node!.props.disabled) return;
      (node!.props.onClick as (event: object) => void)({ detail, preventDefault() {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const buttons = (within: Instance | undefined) =>
    within?.findAll((node) => node.type === "button") ?? [];
  const question = () => byId("confirm")[0];
  return {
    ...{ sent, control, options, option, press, question, byId },
    /** The question's own button as it is drawn now, to be pressed once that has gone. */
    held: () => {
      const { onClick } = buttons(question()).at(-1)!.props;
      return () => act(() => (onClick as (event: object) => void)({ detail: 1 }));
    },
    say: () => (control() ? textOf(control()!) : null),
    chosen: () => options().find((node) => node.props["aria-checked"])?.props["aria-label"],
    answer: (name: string, detail?: number) =>
      press(
        buttons(question()).find((node) => textOf(node) === name),
        detail,
      ),
    button: (name: string) => press(buttons(tree!.root).find((node) => textOf(node) === name)),
    nameTeam: (value: string) =>
      act(() => {
        const [label] = all((node) => node.type === "label" && textOf(node) === "Team name");
        const [input] = label!.findAll((node) => node.type === "input");
        (input!.props.onChange as (event: object) => void)({ target: { value } });
      }),
    field: (name: string) =>
      all((node) => node.type === "textarea").find((node) =>
        String(node.props.placeholder).includes(name),
      )!,
    submit: () =>
      act(async () => {
        const [form] = all((node) => node.type === "form");
        (form!.props.onSubmit as (event: object) => void)({ preventDefault() {} });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
    now: (next: (state: ClawtrateState) => Partial<ClawtrateState>) =>
      act(() => {
        state = { ...state, ...next(state) };
        for (const watcher of watchers) watcher();
      }),
  };
}
type Shown = Awaited<ReturnType<typeof show>>;

const setTo = (id: string, more: Partial<Bot>) => (state: ClawtrateState) => ({
  bots: state.bots.map((each) => (each.id === id ? { ...each, ...more } : each)),
});
const roles = async (page: Shown) => {
  await page.button("Edit team");
  await page.submit();
};
const permissionsSent = ({ sent }: Shown) =>
  sent.filter(({ type }) => type === "setBotPermissions");
const STAMP = { gatewayId: "engine-1", target: 1 };

it("#6490: a lead that asks first is let work on its own only after a question that says it is for every task, files and commands", async () => {
  const page = await show([PIP, JUNE, OTTO]);
  expect(page.chosen()).toBe(ASK);
  expect(page.say()).toContain("you'll get a card before each message it sends to the team");
  await page.press(page.option(OWN));
  expect(page.sent).toEqual([]);
  const asked = textOf(page.question()!);
  for (const said of ["Let Pip work on its own?", "every task", "edit files", "run commands"])
    expect(asked).toContain(said);
  await page.answer("Cancel");
  expect(page.question()).toBeUndefined();
  expect(page.sent).toEqual([]);

  await page.press(page.option(OWN));
  await page.answer(OWN);
  expect(page.sent).toEqual([
    { type: "setBotPermissions", botId: "pip", permissions: "full", stamp: STAMP },
  ]);
  // What is shown is the engine's record, not the press.
  expect(page.chosen()).toBe(ASK);
  await page.now(setTo("pip", { permissions: "full" }));
  expect(page.chosen()).toBe(OWN);
  expect(page.say()).toContain("Pip messages the team without asking you.");
});

it("#6490: a lead that works on its own is set to ask first, after its question", async () => {
  const page = await show([bot("pip", "Pip", { permissions: "full" }), JUNE]);
  expect(page.chosen()).toBe(OWN);
  await page.press(page.option(ASK));
  expect(textOf(page.question()!)).toContain("every task");
  await page.answer(ASK);
  expect(page.sent).toEqual([
    { type: "setBotPermissions", botId: "pip", permissions: "ask", stamp: STAMP },
  ]);
});

it.each([
  ["opencode", "runs a command."],
  ["codex", "runs a command that changes something, unless that was already allowed."],
  ["claude", "runs a command that changes something, unless that was already allowed."],
  // Not known yet: only what every agent asks about.
  [null, "runs a command that changes something."],
])(
  "#7001: the question whether a lead asks first says which commands it asks about on %s",
  async (provider, commands) => {
    const bindings = provider === null ? [] : [{ botId: "pip", provider, account: null }];
    const page = await show([bot("pip", "Pip", { permissions: "full" }), JUNE], {
      more: { accounts: { ...initialState.accounts, bindings } } as never,
    });
    await page.press(page.option(ASK));
    expect(textOf(page.question()!)).toContain(
      `Pip asks before it messages a bot, edits a file or ${commands}`,
    );
  },
);

it.each([
  [OWN, "ask", "full", ASK],
  [ASK, "full", "ask", OWN],
] as const)(
  "#6490: %s explains when it applies, Cancel sends nothing and discarding New team keeps the confirmed choice",
  async (choice, from, to, previous) => {
    const page = await show([{ ...PIP, permissions: from }, JUNE], { more: { botTeams: [] } });
    const start = async () => {
      await page.button("New team");
      await page.nameTeam("Trips");
      await page.button("Select all");
      await page.submit();
    };
    await start();
    await page.press(page.option(choice));
    const question = textOf(page.question()!);
    expect(question).toContain("This takes effect now for Pip in every task");
    expect(question).toContain("Canceling team setup won't undo it.");
    expect(question).toContain("Runs in progress may keep the old setting.");
    await page.answer("Cancel");
    expect(page.question()).toBeUndefined();
    expect(page.chosen()).toBe(previous);
    expect(page.sent).toEqual([]);

    await page.press(page.option(choice));
    await page.answer(choice);
    const change = { type: "setBotPermissions", botId: "pip", permissions: to, stamp: STAMP };
    expect(page.sent).toEqual([change]);
    await page.now(setTo("pip", { permissions: to }));
    expect(page.chosen()).toBe(choice);

    await page.button("Back");
    await page.button("Cancel");
    await page.answer("Discard");
    expect(page.byId("bot-team-sheet")).toHaveLength(0);
    expect(page.control()).toBeUndefined();
    expect(page.sent).toEqual([change]);
    await start();
    expect(page.chosen()).toBe(choice);
    expect(page.question()).toBeUndefined();
  },
);

it("#6490: changing the lead in Set roles keeps the role being written, and saving the team changes no permission", async () => {
  const page = await show([PIP, JUNE, OTTO]);
  await roles(page);
  await act(() =>
    (page.field("June").props.onChange as (event: object) => void)({
      target: { value: "Reads the listings" },
    }),
  );
  await page.press(page.option(OWN));
  await page.answer(OWN);
  await page.now(setTo("pip", { permissions: "full" }));
  expect(page.chosen()).toBe(OWN);
  expect(page.field("June").props.value).toBe("Reads the listings");
  expect(page.sent.map(({ type }) => type)).toEqual(["setBotPermissions"]);
  await page.submit();
  expect(page.sent.map(({ type }) => type)).toEqual(["setBotPermissions", "updateBotTeam"]);
});

it("#6490: saving a team whose lead asks first gives it nothing", async () => {
  const page = await show([PIP, JUNE, OTTO]);
  await roles(page);
  await page.submit();
  expect(page.sent.map(({ type }) => type)).toEqual(["updateBotTeam"]);
  expect(page.question()).toBeUndefined();
});

it("#6490: a refused change says so and leaves the setting as the engine has it", async () => {
  const page = await show([PIP, JUNE], {
    answer: () => Promise.reject(new Error("The engine couldn't save that.")),
  });
  await page.press(page.option(OWN));
  await page.answer(OWN);
  expect(page.question()).toBeUndefined();
  expect(page.chosen()).toBe(ASK);
  expect(page.say()).toContain("The engine couldn't save that.");
  // It was kept after all, or another device made it: the refusal is no longer true.
  await page.now(setTo("pip", { permissions: "full" }));
  expect(page.say()).not.toContain("couldn't save");
});

it("#6490: a question left open while the connection goes sends nothing, and the choice waits", async () => {
  const page = await show([PIP, JUNE]);
  await page.press(page.option(OWN));
  const stale = page.held();
  await page.now((state) => ({
    connection: { ...state.connection, status: "connecting", gatewayId: null } as never,
  }));
  expect(page.question()).toBeUndefined();
  expect(page.say()).toContain(CONNECTION_CHANGED);
  expect(page.say()).toContain("Reconnect to change this.");
  expect(page.option(OWN).props.disabled).toBe(true);
  await stale();
  expect(page.sent).toEqual([]);
});

it("#6490: a question asked on one computer never changes the bot of the same id on another", async () => {
  const page = await show([PIP, JUNE]);
  await page.press(page.option(OWN));
  const stale = page.held();
  const read = { gatewayId: "engine-2", target: 2, connectedAt: 2 };
  await page.now((state) => ({
    connection: { ...state.connection, ...read },
    discovery: { ...state.discovery, botsRead: read },
  }));
  expect(page.question()).toBeUndefined();
  await stale();
  expect(page.sent).toEqual([]);
  // The next one is that computer's.
  await page.press(page.option(OWN));
  await page.answer(OWN);
  expect(page.sent).toMatchObject([{ botId: "pip", stamp: { gatewayId: "engine-2", target: 2 } }]);
});

it("#6490: a question goes when the setting changes elsewhere, and its old button does nothing", async () => {
  const page = await show([PIP, JUNE]);
  await page.press(page.option(OWN));
  const stale = page.held();
  await page.now(setTo("pip", { permissions: "full" }));
  expect(page.question()).toBeUndefined();
  await stale();
  expect(page.sent).toEqual([]);
});

it.each(["on the team's page", "in Set roles of a new team"])(
  "#6490: a question about a lead never lets another bot made under its id work on its own, %s",
  async (where) => {
    const fresh = where !== "on the team's page";
    const page = await show([{ ...PIP, createdAt: 1 }, JUNE], {
      more: fresh ? { botTeams: [] } : {},
    });
    if (fresh) {
      await page.button("New team");
      await page.nameTeam("Trips");
      await page.button("Select all");
      await page.submit();
    }
    await page.press(page.option(OWN));
    const stale = page.held();
    // The same id, name and setting, on the same connection.
    await page.now(setTo("pip", { createdAt: 2 }));
    expect(page.question()).toBeUndefined();
    await stale();
    expect(page.sent).toEqual([]);
    await page.press(page.option(OWN));
    await page.answer(OWN);
    expect(page.sent).toEqual([
      { type: "setBotPermissions", botId: "pip", permissions: "full", createdAt: 2, stamp: STAMP },
    ]);
  },
);

it("#6490: the second press of a double one never answers the question", async () => {
  const page = await show([PIP, JUNE]);
  await page.press(page.option(OWN));
  await page.answer(OWN, 2);
  expect(page.sent).toEqual([]);
  expect(page.question()).toBeDefined();
});

it("#6490: with another bot made the lead, a question about the last one goes and the choice is the new one's", async () => {
  const page = await show([PIP, JUNE, OTTO]);
  await page.press(page.option(OWN));
  expect(page.question()).toBeDefined();
  await page.now((state) => ({
    botTeams: [{ ...TEAM, leadBotId: "june" }],
    ...setTo("june", { permissions: "full" })(state),
  }));
  expect(page.question()).toBeUndefined();
  expect(page.say()).toContain("How June works");
  await page.press(page.option(ASK));
  await page.answer(ASK);
  expect(permissionsSent(page)).toMatchObject([{ botId: "june", permissions: "ask" }]);
});

const MESSAGE = "mcp__clawtrate__message_bot";
const denying = (pattern: string) => ({ deny: [pattern], status: { deny: {} } });
it.each([
  ["a tool asked about each time", { askFirst: [MESSAGE] }, {}, "Pip's rules still have it ask"],
  ["the whole server asked about", { askFirst: ["mcp__clawtrate"] }, {}, "rules still have it ask"],
  ["messaging turned off", { rules: denying(MESSAGE) }, {}, "Pip's rules stop it from messaging"],
  ["the server turned off", { rules: denying("mcp__clawtrate") }, {}, "Pip's rules stop it"],
  ["everyone closed to it", {}, { closedTo: ["pip"] }, "can't message the other bots on this team"],
  ["everyone closed to all", {}, { closedTo: "all" }, "can't message the other bots on this team"],
  ["it works elsewhere", { worksOn: "mini" }, {}, "can't message the other bots on this team"],
] as const)(
  "#6490: a lead that works on its own is never said to message freely with %s",
  async (_what, lead, mate, said) => {
    const page = await show([
      { ...PIP, permissions: "full", ...lead } as Bot,
      { ...JUNE, ...mate } as Bot,
    ]);
    expect(page.say()).toContain(said);
    expect(page.say()).not.toContain("without asking you");
  },
);

it("#6490: letting a lead work on its own sends the one setting and none of its rules", async () => {
  const page = await show([{ ...PIP, askFirst: [MESSAGE], rules: denying("shell") } as Bot, JUNE]);
  await page.press(page.option(OWN));
  expect(textOf(page.question()!)).toContain("unless its rules say otherwise");
  await page.answer(OWN);
  expect(page.sent).toEqual([
    { type: "setBotPermissions", botId: "pip", permissions: "full", stamp: STAMP },
  ]);
});

it("#6490: only the teammate that takes no messages of the lead's is named", async () => {
  const team = { ...TEAM, members: [...TEAM.members, { botId: "otto", role: "" }] };
  const page = await show([{ ...PIP, permissions: "full" }, JUNE, { ...OTTO, closedTo: ["pip"] }], {
    more: { botTeams: [team] },
  });
  expect(page.say()).toContain("messages the team without asking you, but can't message Otto.");
});

it("#6490: an agent that decides by itself when it asks has no choice to make", async () => {
  const page = await show([PIP, JUNE], {
    more: { engineAgents: [{ agent: "claude", canAskFirst: false }] as never },
  });
  expect(page.say()).toContain("Claude Code decides by itself when it asks.");
  expect(page.options()).toEqual([]);
});

it("#6490: an agent that can't ask yet can be let work on its own, never set to ask", async () => {
  const accounts = {
    ...initialState.accounts,
    accounts: [{ id: "a", provider: "claude", asksNotYet: true }],
    bindings: [{ botId: "pip", provider: "claude", account: "a" }],
  };
  const page = await show([{ ...PIP, permissions: "full" }, JUNE], {
    more: { accounts } as never,
  });
  expect(page.say()).toContain("doesn't work with Claude Code on Windows yet");
  expect(page.option(ASK).props.disabled).toBe(true);
  await page.now(setTo("pip", { permissions: "ask" }));
  expect(page.option(OWN).props.disabled).toBe(false);
});

describe("#6595: the choice that can be made is reachable by keyboard", () => {
  const cantAsk = (asksNotYet: boolean) => ({
    accounts: {
      ...initialState.accounts,
      accounts: [{ id: "a", provider: "claude", ...(asksNotYet && { asksNotYet }) }],
      bindings: [{ botId: "pip", provider: "claude", account: "a" }],
    } as never,
  });
  /** The choices that Tab stops at: a browser passes over a disabled one. */
  const stops = (page: Shown) =>
    page
      .options()
      .filter(({ props }) => props.tabIndex === 0 && !props.disabled)
      .map(({ props }) => props["aria-label"]);
  const key = (page: Shown, name: string) =>
    act(() => {
      const [group] = page.control()!.findAll((node) => node.props.role === "radiogroup");
      (group!.props.onKeyDown as (event: object) => void)({ key: name, preventDefault() {} });
    });

  it("#6595: with the current choice turned off, Tab stops at the other one, which still asks first", async () => {
    const page = await show([PIP, JUNE], { more: cantAsk(true) });
    expect(page.option(ASK).props.disabled).toBe(true);
    expect(stops(page)).toEqual([OWN]);
    expect(page.chosen()).toBe(ASK);
    // The arrows don't choose the one that is off.
    for (const name of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "End"]) {
      await key(page, name);
      expect(page.question(), name).toBeUndefined();
    }
    // Enter and Space press a button with no click of a mouse.
    await page.press(page.option(OWN), 0);
    expect(textOf(page.question()!)).toContain("Let Pip work on its own?");
    await page.answer("Cancel", 0);
    expect(page.question()).toBeUndefined();
    expect(page.sent).toEqual([]);
    expect(page.chosen()).toBe(ASK);
    expect(stops(page)).toEqual([OWN]);

    await page.press(page.option(OWN), 0);
    await page.answer(OWN, 0);
    expect(page.sent).toEqual([
      { type: "setBotPermissions", botId: "pip", permissions: "full", stamp: STAMP },
    ]);
  });

  it("#6595: with every choice turned off Tab stops at none, and at the current one once they are back", async () => {
    const page = await show([PIP, JUNE], { more: cantAsk(true) });
    await page.now((state) => ({
      connection: { ...state.connection, status: "connecting", gatewayId: null } as never,
    }));
    expect(page.options().map(({ props }) => props.disabled)).toEqual([true, true]);
    expect(stops(page)).toEqual([]);
    expect(page.chosen()).toBe(ASK);
    await page.now((state) => ({
      connection: { ...state.connection, status: "connected", gatewayId: "engine-1" },
    }));
    expect(stops(page)).toEqual([OWN]);
    await page.now(() => cantAsk(false));
    expect(stops(page)).toEqual([ASK]);
    expect(page.sent).toEqual([]);
  });
});

it("#6490: an engine that doesn't say how the bot works shows nothing of it", async () => {
  const { permissions: _none, ...older } = PIP;
  const page = await show([older, JUNE]);
  expect(page.control()).toBeUndefined();
});

it("#6490: a Member is told a lead that works on its own still asks about what they ask for", async () => {
  const page = await show([{ ...PIP, permissions: "full" }, JUNE]);
  await page.now((state) => ({
    connection: { ...state.connection, canManage: false, cantRunComputer: true },
  }));
  expect(page.options()).toEqual([]);
  expect(page.say()).toContain("Works on its own");
  expect(page.say()).toContain("Pip still asks before changes in what you ask it for.");
  expect(page.say()).not.toContain("without asking you");
});

it("#6490: who can't change the bot is told how it works, with nothing to press", async () => {
  const page = await show([PIP, JUNE]);
  await page.now((state) => ({ connection: { ...state.connection, canManage: false } }));
  expect(page.options()).toEqual([]);
  expect(page.say()).toContain("Asks first");
});
