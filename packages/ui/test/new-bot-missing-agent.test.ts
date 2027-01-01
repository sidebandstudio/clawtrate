// New bot and an agent that isn't on the bots' computer (#6980), or isn't signed in there (#7752):
// its row has Set up or Sign in for a person who may, which opens that agent's row on the page that
// sets agents up, and closing the page comes back to New bot as it was left.
import {
  initialAccountsState,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type EngineAgent,
  type EngineAgentKind,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountChoices } from "../src/bots/AccountChoices.tsx";
import { remember } from "../src/bots/memory.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { engineCreateLine } from "../src/bots/words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { pageOf, setAgentsPageHandler, type AgentsPage } from "../src/setup/agents-page.ts";
import { FirstRun } from "../src/setup/FirstRun.tsx";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
const drawn: Renderer[] = [];
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(async () => {
  await act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
  remember("new-bot", null);
  vi.unstubAllGlobals();
});

const READ = { gatewayId: "gw", target: 1, connectedAt: 1 };
const CODEX = "codex:codex";
const OPENCODE = "opencode:opencode";

const account = (id: string, more: Partial<GatewayAccount> = {}): GatewayAccount => ({
  ...{ id, provider: id.split(":")[0]!, label: "Default", type: null, status: "ok" },
  ...{ expiresAt: null, kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...{ title: "Default", subscription: id.split(":")[1]! },
  ...more,
});
const agent = (kind: EngineAgentKind, state: EngineAgent["state"]): EngineAgent => ({
  ...{ agent: kind, state, canInstall: true, canSignIn: true, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
});
const model = (provider: string) => ({
  ...{ provider, id: "default", name: `${provider} picks`, available: true, levels: [] },
  defaultLevel: null,
});

/** Codex ready and OpenCode as `openCode` says, on `computer`, as the engine's client folds them. */
const stateOf = (
  openCode: "not-found" | "ready",
  computer = "this Mac",
  connection: Partial<ConnectionState> = {},
): ClawtrateState => ({
  ...initialState,
  connection: {
    ...{ ...initialState.connection, ...READ, status: "connected", gatewayUrl: "ws://e" },
    ...{ engine: true, computer, canOperate: true, canManage: true },
    ...connection,
  },
  engineAgents: [agent("codex", "ready"), agent("opencode", openCode)],
  accounts: {
    ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: READ },
    labels: true,
    accounts: [
      account(CODEX),
      account(OPENCODE, { status: openCode === "ready" ? "ok" : "not-found" }),
    ],
    models: ["codex", "opencode"].map(model),
  },
});

/** The words drawn in a control, its components' too. */
const words = (node: Instance) =>
  node
    .findAll((each) => typeof each.type === "string")
    .flatMap(({ props }) => [props.children].flat())
    .filter((each) => typeof each === "string")
    .join(" ");

/** New bot and the page that sets agents up, one in the other's place as the shell shows them. */
async function open(start: ClawtrateState, canSetUp = true, first = false) {
  let state = start;
  const asked: AgentsPage[] = [];
  const sent: BridgeCommand[] = [];
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: () => Promise.resolve(),
    invoke: (command: BridgeCommand) => {
      // New bot's own look at the subscriptions, which nobody presses (#7012).
      if (command.type !== "refreshAccounts") sent.push(command);
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  function Shown({ state }: { state: ClawtrateState }) {
    const [newBot, setNewBot] = useState(true);
    const [setUp, setAgent] = useState<EngineAgentKind | null>(null);
    const [page, setPage] = useState<AgentsPage | null>(null);
    useEffect(
      () =>
        setAgentsPageHandler((kind, from) => {
          const next = pageOf(kind, from, state.connection.gatewayId);
          asked.push(next);
          setPage(next);
        }),
      [state.connection.gatewayId],
    );
    if (page !== null)
      return createElement(FirstRun, {
        agents: state.engineAgents ?? [],
        accounts: state.accounts.accounts,
        computer: state.connection.computer ?? "",
        stamp: READ,
        hello: state.connection.hello,
        fromNewBot: page.from === "new-bot",
        first: false,
        opened: page.open,
        onStart: () => {},
        onClose: (agent) => {
          setAgent(agent);
          setPage(null);
          setNewBot(true);
        },
      });
    return newBot
      ? createElement(NewBot, {
          ...{ state, canSetUp, first, setUp, onCreated: () => {} },
          onClose: () => setNewBot(false),
        })
      : null;
  }
  const shown = () =>
    createElement(BridgeProvider, { bridge, children: createElement(Shown, { state }) });
  let tree!: Renderer;
  await act(async () => {
    tree = create(shown());
  });
  drawn.push(tree);
  const all = (is: (props: Instance["props"]) => boolean, type = "button") =>
    tree.root.findAll((node) => node.type === type && is(node.props));
  const press = async (node: Instance | undefined) => {
    expect(node).toBeDefined();
    await act(async () => (node!.props.onClick as () => void)());
  };
  const radio = (id: string) => all((props) => props["data-value"] === id)[0]!;
  return {
    pair: () =>
      tree.root.findAll(({ type }) => type === ModelPair)[0]!.props as unknown as Parameters<
        typeof ModelPair
      >[0],
    asked,
    sent,
    all,
    press,
    radio,
    setUp: () => all((props) => props["aria-label"] === "Set up OpenCode")[0],
    button: (words: string) =>
      tree.root.findAll((node) => node.type === "button" && textOf(node) === words)[0],
    rowText: () => words(radio(OPENCODE)),
    chosen: () =>
      all((props) => props["aria-checked"] === true).flatMap(
        (node) => node.props["data-value"] ?? [],
      ),
    /** The page's rows: whose they are. */
    rows: () =>
      all((props) => props["data-agent"] !== undefined, "li").map(
        (node) => node.props["data-agent"],
      ),
    now: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        tree.update(shown());
      }),
  };
}

/** What New bot kept of an earlier look: its name, job and choice typed, on Runs on. */
const typed = () =>
  remember("new-bot", {
    draft: {
      ...{ name: "Ada", job: "Plans trips.", picture: null, request: "Plan a walk." },
      ...{ account: CODEX, model: "default", effort: null, permissions: "ask", chosenOn: READ },
    },
    step: "account",
  });

it("#6980: on this Mac, an agent that isn't there has Set up, which opens its own row, unfolded", async () => {
  typed();
  const at = await open(stateOf("not-found"));
  expect(at.radio(OPENCODE).props["aria-label"]).toBe("OpenCode, Not on this Mac");
  expect(at.radio(OPENCODE).props["aria-disabled"]).toBe(true);
  expect(at.rowText()).toContain("Not on this Mac");
  await at.press(at.setUp());
  expect(at.asked).toEqual([{ open: "opencode", from: "new-bot", on: "gw" }]);
  expect(at.rows()).toEqual(["opencode"]);
  expect(at.button("Set up")).toBeUndefined();
  expect(at.sent).toEqual([]);
  await at.press(at.button("Install"));
  expect(at.sent).toEqual([
    { type: "installAgent", agent: "opencode", stamp: { gatewayId: "gw", target: 1, hello: 0 } },
  ]);
});

it("#7491: Set up opens just the chosen program's steps and Done returns without installing", async () => {
  typed();
  const state = stateOf("not-found");
  const at = await open({
    ...state,
    engineAgents: [...state.engineAgents!, agent("claude", "not-found")],
    accounts: {
      ...state.accounts,
      accounts: [...state.accounts.accounts, account("claude:claude", { status: "not-found" })],
    },
  });
  await at.press(at.all((props) => props["aria-label"] === "Set up Claude Code")[0]);
  expect(at.rows()).toEqual(["claude"]);
  expect(at.all((props) => props.className === "fr-steps", "ol")).toHaveLength(1);
  expect(at.button("Set up")).toBeUndefined();
  const row = () => at.all((props) => props["data-agent"] === "claude", "li")[0]!;
  expect(words(row()).match(/Needs a paid Claude plan/g)).toHaveLength(1);
  for (const [status, line] of [
    ["unchecked", "Couldn't check Claude Code."],
    ["needs-plan", "Needs a paid plan"],
  ] as const) {
    await at.now({ ...state, engineAgents: [...state.engineAgents!, agent("claude", status)] });
    expect(words(row())).toContain(line);
    expect(at.button("Check again")).toBeDefined();
    expect(at.all((props) => props.className === "fr-steps", "ol")).toHaveLength(0);
  }
  await at.press(at.button("Done"));
  expect(at.sent).toEqual([]);
  expect(at.chosen()).toEqual([CODEX]);
  expect(at.all((props) => props.value === "Plan a walk.", "textarea")).toHaveLength(1);
});

it("#6980: on another computer the row names that one, and Set up opens that computer's agents", async () => {
  typed();
  const at = await open(stateOf("not-found", "Studio"));
  expect(at.radio(OPENCODE).props["aria-label"]).toBe("OpenCode, Not on Studio");
  expect(at.rowText()).toContain("Not on Studio");
  await at.press(at.setUp());
  const page = at.all((props) => props["data-agent"] === "opencode", "li")[0]!;
  expect(words(page)).toContain("Not on Studio.");
  expect(words(page)).not.toContain("this Mac");
});

it("#6980: a person who may not install there reads that it isn't there, with nothing to press", async () => {
  typed();
  const may = await open(stateOf("not-found"));
  expect(may.setUp()).toBeDefined();
  const at = await open(stateOf("not-found"), false);
  expect(at.setUp()).toBeUndefined();
  expect(at.radio(OPENCODE).props["aria-label"]).toBe("OpenCode, Not on this Mac");
  expect(at.rowText()).toContain("Not on this Mac");
});

it("#6980: Set up goes while the computer is away, and where its setup page has no such agent", async () => {
  typed();
  const at = await open(stateOf("not-found"));
  expect(at.setUp()).toBeDefined();
  await at.now(stateOf("not-found", "this Mac", { status: "reconnecting" }));
  expect(at.setUp()).toBeUndefined();
  await at.now({ ...stateOf("not-found"), engineAgents: [agent("codex", "ready")] });
  expect(at.setUp()).toBeUndefined();
  await at.now(stateOf("not-found"));
  expect(at.setUp()).toBeDefined();
});

it("#8095: back from successful setup, Runs on selects that agent and keeps the rest of the draft", async () => {
  typed();
  const at = await open(stateOf("not-found"));
  const kept = () =>
    at.all((props) => props.value === "Plan a walk.", "textarea").length === 1 &&
    at.all((props) => props.role === "radio" && props["aria-checked"] === true).length;
  expect(at.chosen()).toEqual([CODEX]);
  const before = kept();
  expect(before).toBe(2);
  await at.press(at.setUp());
  expect(at.all((props) => props["data-value"] === CODEX)).toEqual([]);
  await at.now(stateOf("ready"));
  await at.press(at.button("Done"));
  expect(at.chosen()).toEqual([OPENCODE]);
  expect(kept()).toBe(before);
  expect(at.setUp()).toBeUndefined();
  expect(at.radio(OPENCODE).props["aria-disabled"]).toBeUndefined();
  // The name and the job, on the step before.
  await at.press(at.all((props) => props["aria-label"] === "Back to the picture")[0]);
  expect(at.all((props) => props.id === "b-name", "input")[0]!.props.value).toBe("Ada");
  expect(at.all((props) => props.id === "b-job", "textarea")[0]!.props.value).toBe("Plans trips.");
});

it("#8095: leaving setup unfinished keeps the previous choice even if the agent becomes ready later", async () => {
  typed();
  const at = await open(stateOf("not-found"));
  await at.press(at.setUp());
  await at.press(at.button("Done"));
  await at.now(stateOf("ready"));
  expect(at.chosen()).toEqual([CODEX]);
});

it("#8095: a late subscription list selects the agent just set up unless the person has chosen since", async () => {
  for (const manual of [false, true]) {
    typed();
    const start = stateOf("not-found");
    const ready = stateOf("ready");
    const at = await open(start);
    await at.press(at.setUp());
    await at.now({ ...ready, accounts: start.accounts });
    await at.press(at.button("Done"));
    expect(at.chosen()).toEqual([CODEX]);
    if (manual) await at.press(at.radio(CODEX));
    await at.now(ready);
    expect(at.chosen()).toEqual([manual ? CODEX : OPENCODE]);
  }
});

it.each([false, true])(
  "#8095: setup keeps Ask me first when the program decides for itself (late list %s)",
  async (late) => {
    typed();
    const start = stateOf("not-found");
    const ready = stateOf("ready");
    for (const state of [start, ready]) {
      const status = state === ready ? "ready" : "not-found";
      state.engineAgents = [
        agent("codex", "ready"),
        { ...agent("kiro", status), canAskFirst: false },
      ];
      state.accounts.accounts = [
        account(CODEX),
        account("kiro:kiro", { status: state === ready ? "ok" : "not-found" }),
      ];
      state.accounts.models = ["codex", "kiro"].map(model);
    }
    const at = await open(start);
    await at.press(at.all((props) => props["aria-label"] === "Set up Kiro")[0]);
    await at.now(late ? { ...ready, accounts: start.accounts } : ready);
    await at.press(at.button("Done"));
    if (late) await at.now(ready);
    expect(at.chosen()).toEqual([CODEX]);
    await at.press(at.radio("kiro:kiro"));
    expect(at.chosen()).toEqual(["kiro:kiro"]);
  },
);

it("#8095: setup keeps the previous choice when the program needs an update to ask first", async () => {
  typed();
  const at = await open(stateOf("not-found"));
  await at.press(at.setUp());
  const ready = stateOf("ready");
  ready.accounts.accounts = [account(CODEX), account(OPENCODE, { programNeeds: "asks" })];
  await at.now(ready);
  await at.press(at.button("Done"));
  expect(at.chosen()).toEqual([CODEX]);
});

it("#8095: the full setup list returns the program made ready in another row", async () => {
  typed();
  const start = stateOf("not-found");
  const claude = "claude:claude";
  // With no program ready, New bot offers the whole list as well as each program's own steps.
  const at = await open({
    ...start,
    engineAgents: [
      agent("codex", "not-found"),
      agent("opencode", "not-found"),
      agent("claude", "not-signed-in"),
    ],
    accounts: {
      ...start.accounts,
      accounts: start.accounts.accounts.map((each) => ({ ...each, status: "not-found" as const })),
    },
  });
  await at.press(at.button("Set up an agent"));
  expect(at.asked).toEqual([{ open: null, from: "new-bot", on: "gw" }]);
  expect(at.rows()).toEqual(expect.arrayContaining(["codex", "claude"]));
  await at.press(at.button("Sign in"));
  await at.now({
    ...start,
    engineAgents: [
      agent("codex", "ready"),
      agent("opencode", "not-found"),
      agent("claude", "ready"),
    ],
    accounts: {
      ...start.accounts,
      accounts: [...start.accounts.accounts, account(claude)],
      models: [...start.accounts.models, model("claude")],
    },
  });
  await at.press(at.button("Done"));
  expect(at.chosen()).toEqual([claude]);
});

it.each(["model", "effort"])(
  "#8095: changing the %s stops a late subscription from taking over",
  async (change) => {
    typed();
    const start = stateOf("not-found");
    const ready = stateOf("ready");
    const models = [
      { ...model("codex"), levels: ["low", "high"] },
      { ...model("codex"), id: "small" },
      model("opencode"),
    ];
    start.accounts.models = models;
    ready.accounts.models = models;
    const at = await open(start);
    await at.press(at.setUp());
    await at.now({ ...ready, accounts: start.accounts });
    await at.press(at.button("Done"));
    await act(async () => {
      if (change === "model") at.pair().onModel("small", models[1]);
      else at.pair().onEffort("high");
    });
    await at.now(ready);
    expect(at.chosen()).toEqual([CODEX]);
  },
);

it("#6980: an agent with several subscriptions has Set up once, and a screen that gives no way there has none", async () => {
  const state = stateOf("not-found");
  const list = [
    account(CODEX, { status: "not-found" }),
    account("codex:w1", { status: "not-found", label: "Work", title: "Work" }),
  ];
  const draw = async (installs?: readonly EngineAgentKind[]) => {
    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(AccountChoices, {
          ...{ label: "Subscriptions", list, accounts: { ...state.accounts, accounts: list } },
          ...{ bots: [], chosen: null, onChoose: () => {}, disabled: false, gatewayLine: "" },
          now: 0,
          engine: { computer: "this Mac", ...(installs && { installs, onSetUp: () => {} }) },
        }),
      );
    });
    drawn.push(tree);
    return tree.root
      .findAll((node) => node.type === "button")
      .map((node) => String(node.props["aria-label"]).replaceAll("\u00a0", " "));
  };
  const rows = ["Codex, Not on this Mac", "Codex · Work, Not on this Mac"];
  expect(await draw(["codex"])).toEqual([rows[0], "Set up Codex", rows[1]]);
  expect(await draw()).toEqual(rows);
});

/** The same with Codex signed out, and a subscription added for it beside. */
const WORK = "codex:w1";
const codexOut = (openCode: "not-found" | "ready", more: Partial<ConnectionState> = {}) => {
  const state = stateOf(openCode, "this Mac", more);
  const [codex, ...others] = state.accounts.accounts;
  return {
    ...state,
    engineAgents: [agent("codex", "not-signed-in"), ...state.engineAgents!.slice(1)],
    accounts: {
      ...state.accounts,
      accounts: [
        { ...codex!, status: "missing" as const },
        account(WORK, {
          ...{ status: "missing", ownSignIn: "not-signed-in", label: "Work", title: "Work" },
        }),
        ...others,
      ],
    },
  };
};
/** The Sign in buttons in the rows, by what a screen reader hears, and the one under Create. */
const signIns = (at: Awaited<ReturnType<typeof open>>) =>
  at
    .all((props) => /^Sign in/.test(String(props["aria-label"] ?? props.children)))
    .map((node) => String(node.props["aria-label"] ?? "under Create").replaceAll("\u00a0", " "));
const ROWS = ["Sign in to Codex", "Sign in to Codex · Work"];

for (const [first, ready] of [
  [true, false],
  [false, true],
] as const)
  it(`#7752: ${first ? "first setup with no agent ready" : "New bot with another agent ready"} has Sign in for one that is signed out, which opens its own row and comes back to what was typed`, async () => {
    if (first) remember("new-bot", null);
    else typed();
    const at = await open(codexOut(ready ? "ready" : "not-found"), true, first);
    if (!first) await at.press(at.radio(OPENCODE));
    if (first)
      await act(async () =>
        (
          at.all((props) => props.id === "b-job", "textarea")[0]!.props.onChange as (
            e: object,
          ) => void
        )({ target: { value: "Plans trips." } }),
      );
    expect(signIns(at)).toEqual(ROWS);
    expect(at.radio(CODEX).props["aria-label"]).toBe("Codex, Not signed in");
    expect(words(at.radio(CODEX))).toContain("Not signed in");
    await at.press(at.all((props) => props["aria-label"] === ROWS[0])[0]);
    expect(at.asked).toEqual([{ open: "codex", from: "new-bot", on: "gw" }]);
    expect(at.sent).toEqual([]);
    await at.now(stateOf(ready ? "ready" : "not-found"));
    await at.press(at.button("Done"));
    expect(at.radio(CODEX).props["aria-disabled"]).toBeUndefined();
    expect(signIns(at)).toEqual([]);
    expect(
      at.all((props) => props.value === (first ? "Plans trips." : "Plan a walk."), "textarea"),
    ).toHaveLength(1);
  });

it("#7752: a subscription added for an agent opens its own page to sign in", async () => {
  typed();
  const opened: string[] = [];
  const forget = setProvidersPageHandler((id) => void opened.push(id));
  const at = await open(codexOut("ready"));
  await at.press(at.radio(OPENCODE));
  await at.press(at.all((props) => /Work$/.test(String(props["aria-label"])) && !props.role)[0]);
  forget();
  expect(opened).toEqual([WORK]);
});

it("#7752: the one chosen has Sign in once, under Create", async () => {
  typed();
  const at = await open(codexOut("ready"));
  expect(at.chosen()).toEqual([CODEX]);
  expect(signIns(at)).toEqual([ROWS[1], "under Create"]);
});

it("#7752: a person who may not set agents up there, or whose computer is away, has no Sign in", async () => {
  typed();
  const at = await open(codexOut("ready"), false);
  expect(signIns(at)).toEqual([]);
  expect(at.radio(CODEX).props["aria-label"]).toBe("Codex, Not signed in");
  const away = await open(codexOut("ready"));
  await away.press(away.radio(OPENCODE));
  expect(signIns(away)).toEqual(ROWS);
  await away.now(codexOut("ready", { status: "reconnecting" }));
  expect(signIns(away)).toEqual([]);
});

it("#7464: an account with no paid plan named says so in New bot and can be chosen, as Claude Code doesn't always name one", async () => {
  typed();
  const state = stateOf("ready");
  const CLAUDE = "claude:claude";
  const at = await open({
    ...state,
    accounts: {
      ...state.accounts,
      accounts: [...state.accounts.accounts, account(CLAUDE, { namesNoPaidPlan: true })],
      models: [...state.accounts.models, model("claude")],
    },
  });
  expect(at.radio(CLAUDE).props["aria-label"]).toContain("Needs a paid plan");
  expect(at.radio(CLAUDE).props["aria-disabled"]).not.toBe(true);
  await at.press(at.radio(CLAUDE));
  expect(at.chosen()).toEqual([CLAUDE]);
  // And nothing under Create holds it.
  expect(engineCreateLine(account(CLAUDE, { namesNoPaidPlan: true }), true, "this Mac")).toBeNull();
});
