// Where a run that couldn't start leads on the engine, mounted: "Change model" on its card and in
// Get help opens the menu of the model the run went by; a model that doesn't count where the bot
// runs now is chosen in neither menu, and can be chosen again; and a run whose agent was missing or
// signed out on another computer names that computer, with no way in to this one's setup.
import {
  emptyActivity,
  initialAccountsState,
  initialState,
  newRun,
  type Bot,
  type BotBinding,
  type CatalogModel,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HelpState,
  type HostInfo,
  type Run,
  type Task,
  type Transcript,
  unreadEvidence,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { HelpSheet } from "../src/GetHelp.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import {
  leaveTaskModelRequest,
  requestRunModel,
  setTaskModelOpener,
} from "../src/task-model-request.ts";
import { TaskModel } from "../src/TaskModel.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
  findAllByProps(props: Record<string, unknown>): Instance[];
  findAllByType(type: unknown): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
/** A menu of models, as it is drawn. */
type Menu = {
  value: string;
  choices: { value: string }[];
  rows: { label: string }[];
  onChoose: (id: string) => void;
  onKeep?: () => void;
};
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
// What the menus and the cards read of the page as they draw.
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);
vi.stubGlobal("requestAnimationFrame", (work: () => void) => {
  work();
  return 0;
});
/** What `document.getElementById` finds, by its id. */
const page: Record<string, unknown> = { "avatar-keyframes": {} };
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal("document", {
  body: {},
  activeElement: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  getElementById: (id: string) => page[id] ?? null,
  querySelector: () => null,
});

const NOW = Date.parse("2026-12-10T12:00:00Z");
const KEY = "t1";
const ADA: Bot = {
  id: "ada",
  name: "Ada",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
};
const model = (id: string): CatalogModel => ({
  provider: "opencode",
  id,
  name: id,
  available: true,
  levels: [],
  defaultLevel: null,
});
/** What the agent picks itself, as every agent's list begins, and the models it lists. */
const MODELS = [
  { ...model("default"), name: "OpenCode picks" },
  model("bravo/large"),
  model("bravo/small"),
];
/** Ada moved to OpenCode from another agent: she has no model, and one is needed. */
const MOVED = { binding: { model: "default", modelChoice: "needed" as const } };

/** Ada's one chat, on `bravo/large` as her bot has it, with a model of its own if `own` is given. */
function stateWith(
  { own, binding = {} }: { own?: string; binding?: Partial<BotBinding> } = {},
  more: Partial<ClawtrateState> = {},
): ClawtrateState {
  const task = {
    key: KEY,
    botId: "ada",
    sessionId: KEY,
    title: "Notes",
    inheritedModel: "opencode/bravo/large",
    ...(own === undefined ? {} : { modelOverride: own }),
  } as Task;
  return {
    ...initialState,
    connection,
    bots: [ADA],
    tasksByBot: { ada: [task] },
    discovery: {
      ...initialState.discovery,
      tasksRead: { gatewayId: "gw", target: 1, connectedAt: 9 },
    },
    accounts: {
      ...initialAccountsState,
      status: "ready",
      models: MODELS,
      bindings: [
        {
          botId: "ada",
          primary: null,
          provider: "opencode",
          model: "bravo/large",
          account: "opencode:opencode",
          mode: "account",
          fallbacks: null,
          suffixLost: false,
          accountMissing: false,
          effort: null,
          order: null,
          evidence: unreadEvidence,
          fallbacksUnwritten: false,
          ...binding,
        },
      ],
    },
    ...more,
  };
}

/** `child` mounted over `state`, with every command it sends; `set` puts another state in place. */
async function mounted(
  first: ClawtrateState,
  child: ReactElement | ((state: ClawtrateState) => ReactElement),
) {
  let state = first;
  const listeners = new Set<() => void>();
  const drawn = () =>
    createElement(BridgeProvider, {
      bridge,
      children: typeof child === "function" ? child(state) : child,
    });
  const sent: Record<string, unknown>[] = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo,
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: Record<string, unknown>) => {
      sent.push(command);
      return command.type === "listTaskModels"
        ? Promise.resolve({ status: "ready", models: state.accounts.models })
        : new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  let view!: Renderer;
  await act(async () => {
    view = create(drawn());
  });
  onTestFinished(() => act(() => view.unmount()));
  const text = (node: Instance | string): string =>
    typeof node === "string" ? node : node.children.map(text).join("");
  return {
    sent,
    set: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        for (const listener of [...listeners]) listener();
        view.update(drawn());
      }),
    root: view.root,
    said: () => text(view.root),
    buttons: () => view.root.findAllByType("button").map(text),
    press: async (name: string) => {
      const button = view.root.findAllByType("button").find((each) => text(each) === name)!;
      await act(async () => (button.props.onClick as (event: unknown) => void)({}));
    },
  };
}

/** Ada's chat's own model and effort, as Details draws them. */
const chatDetails = (state: ClawtrateState) =>
  createElement(TaskModel, {
    bot: ADA,
    task: state.tasksByBot["ada"]![0]!,
    transcript: undefined,
    connection: state.connection,
    interactive: true,
    visible: true,
    announce: () => {},
  });

/** Which menu is asked for: the bot's in its settings, or the chat's own in its Details. */
function asked(): string[] {
  const opened: string[] = [];
  onTestFinished(setBotSettingsOpener((botId) => void opened.push(`settings of ${botId}`)));
  onTestFinished(setTaskModelOpener((botId, key) => void opened.push(`${botId}'s chat ${key}`)));
  return opened;
}

/** The card of Ada's run that failed as `error` says. */
function card(error: Partial<NonNullable<Run["error"]>>, state: ClawtrateState) {
  const run = {
    ...newRun("run-1", { state: "running", origin: "local", bound: true }, NOW),
    state: "failed",
    outcomeKnown: true,
    endedAt: NOW + 300,
    error: { message: "", ...error },
  } as Run;
  const transcript = {
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    items: [],
    runs: [run],
    outbox: [],
    error: null,
    hasMore: false,
  } as unknown as Transcript;
  return mounted(
    state,
    createElement(RunEnding, {
      run,
      bot: ADA,
      transcript,
      taskKey: KEY,
      connection: state.connection,
    } as never),
  );
}

describe("Change model on a run its agent wouldn't run on its model", () => {
  const REFUSED = { kind: "model-refused", choice: "bravo/small" } as const;
  const help: HelpState = {
    status: "ready",
    origin: { gatewayId: "gw", target: 1 },
    checks: [
      {
        id: "attempt",
        outcome: "problem",
        line: "OpenCode wouldn't run this bot's model.",
        reason: "",
        source: "",
        words: null,
        fix: "model",
      },
    ],
    repair: null,
    checkedAt: 1,
    subject: { botId: "ada", run: { key: KEY, runId: "run-1" } },
    attempts: [],
  };

  it("#5230: opens the chat's own model where the chat has one, from its card and from Get help", async () => {
    const opened = asked();
    const state = stateWith({ own: "opencode/bravo/small" }, { help });
    await (await card(REFUSED, state)).press("Change model");
    expect(opened).toEqual(["ada's chat t1"]);
    await (
      await mounted(state, createElement(HelpSheet, { onClose: () => {} }))
    ).press("Change model");
    expect(opened).toEqual(["ada's chat t1", "ada's chat t1"]);
  });

  it("#4240: names the model as the computer the run was on does, where that was another one", async () => {
    const garden = { id: "m1", name: "Garden Mac", connected: true, lastSeenAt: 9 };
    const models = MODELS.map((each) => ({ ...each, name: `${each.id} there` }));
    const state = stateWith({}, { workMachines: [{ ...garden, models }] });
    expect((await card({ ...REFUSED, worksOn: "m1" }, state)).said()).toContain(
      "The agent wouldn't run bravo/small there for this turn.",
    );
    expect((await card(REFUSED, state)).said()).not.toContain("there for this turn");
  });

  it("#5230: opens the bot's model where the chat has none of its own, from both", async () => {
    const opened = asked();
    const state = stateWith({}, { help });
    await (await card(REFUSED, state)).press("Change model");
    await (
      await mounted(state, createElement(HelpSheet, { onClose: () => {} }))
    ).press("Change model");
    expect(opened).toEqual(["settings of ada", "settings of ada"]);
  });

  it.each([
    ["who may not change bots, on the bot's model", undefined, { canManage: false }, false],
    [
      "who may not change bots, on the chat's own",
      "opencode/bravo/small",
      { canManage: false },
      true,
    ],
    [
      "who only reads, on the chat's own",
      "opencode/bravo/small",
      { canManage: false, canOperate: false },
      false,
    ],
    ["in another person's chat, on that chat's own", "opencode/bravo/small", {}, false, true],
  ])(
    "#1718: is offered to a person %s: only where its menu can be used",
    async (_, own, may, offered, theirs = false) => {
      const state = stateWith(own === undefined ? {} : { own });
      if (theirs) state.tasksByBot.ada![0]!.cantChange = true;
      const shown = await card(REFUSED, { ...state, connection: { ...connection, ...may } });
      expect(shown.said()).toContain("didn't run");
      expect(shown.buttons().includes("Change model")).toBe(offered);
    },
  );
});

describe("a model that doesn't count where the bot runs now", () => {
  const NEEDED = { binding: { modelChoice: "needed" as const } };
  const MADE = { binding: { modelChoice: "made" as const } };
  const offered = (select: Menu) => select.choices.map((choice) => choice.value);

  /** The bot's own menu in its settings, as drawn, and the models it saved. */
  const settings = async (state: ClawtrateState) => {
    const view = await mounted(
      state,
      createElement(BotSettingsWithUsage, {
        bot: ADA,
        accounts: state.accounts,
        bots: [ADA],
        tasks: [],
        transcripts: {},
        connection,
        visible: true,
        announce: () => {},
        task: null,
      }),
    );
    const select = view.root.findAllByProps({ testId: "model-select" })[0]!.props as Menu;
    return {
      select,
      sent: () => view.sent.filter((each) => each.type === "setBotModel"),
      effort: () => view.root.findAllByProps({ testId: "effort-select" })[0]!.props as Menu,
      efforts: () => view.sent.filter((each) => each.type === "setBotEffort"),
    };
  };
  /** The chat's own menu in its Details, and what it saved. */
  const details = async (state: ClawtrateState) => {
    const view = await mounted(state, chatDetails(state));
    const select = view.root.findAllByProps({ testId: "task-model-select" })[0]!.props as Menu;
    return { select, sent: () => view.sent.filter((each) => each.type === "setTaskModel") };
  };

  it("#7346: choosing the effort shown saves it only when it replaces an unavailable level", async () => {
    for (const saved of ["high", "medium", null]) {
      const state = stateWith({ binding: { ...MADE.binding, effort: saved } });
      state.accounts.models = [
        { ...model("bravo/large"), levels: ["low", "medium"], defaultLevel: "medium" },
      ];
      const page = await settings(state);
      const menu = page.effort();
      expect(menu.value).toBe("medium");
      await act(async () => menu.onKeep?.());
      if (saved === "high") {
        expect(page.efforts()).toMatchObject([
          { botId: "ada", model: "bravo/large", effort: "medium", shownEffort: "high" },
        ]);
      } else expect(page.efforts()).toEqual([]);
    }
  });

  it("#7557: a chat previews and saves an offered effort when its next model refuses the old one", async () => {
    for (const from of ["chat", "bot", "supported", "unspecified", "unknown levels"]) {
      const state = stateWith({
        binding: { effort: from === "bot" || from === "supported" ? "high" : null },
      });
      if (from === "chat" || from === "unknown levels") state.tasksByBot.ada![0]!.effort = "high";
      if (from === "supported") state.tasksByBot.ada![0]!.effort = "low";
      state.accounts.models = [
        { ...model("bravo/large"), levels: ["low", "medium", "high"] },
        {
          ...model("bravo/small"),
          ...(from !== "unknown levels" && { levels: ["low", "medium"], defaultLevel: "medium" }),
          note: "Costs extra",
        },
      ];
      const { select, sent } = await details(state);
      const changes = from === "chat" || from === "bot";
      expect(select.choices).toContainEqual(
        expect.objectContaining({
          value: "bravo/small",
          note: changes ? "Costs extra · How hard it thinks changes to Medium" : "Costs extra",
        }),
      );
      expect(sent()).toEqual([]);
      await act(async () => select.onChoose("bravo/small"));
      expect(sent().map((request) => request.patch)).toEqual([
        { model: "opencode/bravo/small", ...(changes && { thinkingLevel: "medium" }) },
      ]);
    }
  });

  it("#5230: is not chosen in the bot's menu, and choosing it saves it", async () => {
    expect((await settings(stateWith(MADE))).select.value).toBe("bravo/large");
    const { select, sent } = await settings(stateWith(NEEDED));
    expect(select.value).toBe("Choose");
    await act(async () => select.onChoose("bravo/large"));
    expect(sent()).toMatchObject([{ botId: "ada", model: "bravo/large" }]);
  });

  it("#5230: is not chosen in a chat's menu either, unless the chat has one of its own", async () => {
    expect((await details(stateWith(MADE))).select.value).toBe("bravo/large");
    const own = await details(stateWith({ own: "opencode/bravo/small", ...NEEDED }));
    expect(own.select.value).toBe("bravo/small");
    // The bot's own would leave the chat with no model to run on.
    expect(own.select.rows).toEqual([]);
    const other = await details(stateWith({ own: "opencode/bravo/small", ...MADE }));
    expect(other.select.rows.map((row) => row.label)).toEqual(["Use Ada's own"]);
    const { select, sent } = await details(stateWith(NEEDED));
    expect(select.value).toBe("Choose");
    await act(async () => select.onChoose("bravo/large"));
    expect(sent()).toMatchObject([{ patch: { model: "opencode/bravo/large" } }]);
  });

  it("#5230: what the agent picks itself is in neither menu where it doesn't count, and stays where it does", async () => {
    const chosen = ["bravo/large", "bravo/small"];
    for (const menu of [settings, details]) {
      // A bot with no model, and one whose model counts: choosing that row would take it away.
      const moved = (await menu(stateWith(MOVED))).select;
      expect([moved.value, offered(moved)]).toEqual(["Choose", chosen]);
      expect(offered((await menu(stateWith(MADE))).select)).toEqual(chosen);
      expect(offered((await menu(stateWith())).select)).toEqual(["default", ...chosen]);
    }
  });
});

describe("Change model on a chat whose models can't be read", () => {
  it("#5230: puts focus on Details, and opens no menu once the connection is back", async () => {
    asked();
    const did: string[] = [];
    const menu = {
      focus: () => did.push("menu focused"),
      click: () => did.push("menu opened"),
    };
    let enabled = false;
    page["work-tabpanel-details"] = {
      querySelector: () => (enabled ? menu : null),
      focus: () => did.push("Details focused"),
    };
    onTestFinished(() => {
      delete page["work-tabpanel-details"];
    });
    const online = stateWith({ own: "opencode/bravo/small" });
    const away = { ...connection, status: "reconnecting" as const };
    const view = await mounted({ ...online, connection: away }, (state) => chatDetails(state));
    await act(async () => requestRunModel(online, "ada", KEY));
    expect(did).toEqual(["Details focused"]);

    enabled = true;
    await view.set(online);
    expect(view.sent.map((each) => each.type)).toContain("listTaskModels");
    expect(did).toEqual(["Details focused"]);

    // Connected, the same press opens it.
    await act(async () => requestRunModel(online, "ada", KEY));
    expect(did).toEqual(["Details focused", "menu focused", "menu opened"]);
  });

  it("#5230: is forgotten once the person leaves that chat's Details", async () => {
    asked();
    const state = stateWith({ own: "opencode/bravo/small" });
    const opens = async (left: string | null) => {
      let opened = false;
      page["work-tabpanel-details"] = {
        querySelector: () => ({ focus: () => {}, click: () => (opened = true) }),
        focus: () => {},
      };
      await act(async () => {
        requestRunModel(state, "ada", KEY);
        leaveTaskModelRequest(left);
      });
      await mounted(state, chatDetails(state));
      return opened;
    };
    onTestFinished(() => {
      delete page["work-tabpanel-details"];
    });
    // Still that chat's; Details closed; another chat's.
    expect([await opens(KEY), await opens(null), await opens("t2")]).toEqual([true, false, false]);
  });
});

describe("a run whose agent was missing or signed out on another computer", () => {
  const onCodex = (more: Partial<ClawtrateState> = {}) =>
    stateWith(
      { binding: { provider: "codex", account: "codex:codex" } },
      {
        workMachines: [{ id: "m1", name: "Spare laptop", connected: true, lastSeenAt: NOW }],
        // The engine's own computer's look says nothing of the other one's.
        engineAgents: [
          { agent: "codex", state: "ready", lookedAt: NOW + 900 },
        ] as unknown as NonNullable<ClawtrateState["engineAgents"]>,
        ...more,
      },
    );

  it("#7963: after a move the old computer still names the program that failed there", async () => {
    const here = onCodex();
    const original = { worksOn: "m1", subscription: "claude" };
    const missing = await card({ ...original, kind: "not-found" }, here);
    expect(missing.said()).toContain(
      "Claude Code was missing on Spare laptop when this run started.",
    );
    const out = await card({ ...original, kind: "not-signed-in" }, here);
    expect(out.said()).toContain("Claude Code isn't signed in on Spare laptop.");
    expect(out.buttons()).not.toContain("Sign in");
  });

  it("#7963: a rejected model keeps its name from the original computer and program", async () => {
    const models = MODELS.map((each) => ({ ...each, name: "Garden model" }));
    const here = onCodex({
      workMachines: [{ id: "m1", name: "Spare laptop", connected: true, lastSeenAt: NOW, models }],
    });
    const run = await card(
      { kind: "model-refused", worksOn: "m1", subscription: "opencode", choice: "bravo/small" },
      here,
    );
    expect(run.said()).toContain("The agent wouldn't run Garden model for this turn.");
  });

  it("#5230: names that computer, and offers no setup of this one", async () => {
    for (const [kind, line, way] of [
      ["not-found", "Codex isn't on Spare laptop.", "Set up"],
      ["not-signed-in", "Codex isn't signed in on Spare laptop.", "Sign in"],
    ] as const) {
      const there = await card({ kind, worksOn: "m1" }, onCodex());
      expect(there.said()).toContain(line);
      expect(there.said()).not.toContain("this Mac");
      expect(there.buttons()).not.toContain(way);
    }
  });

  it("#5230: says the other computer where its name isn't known", async () => {
    const there = await card({ kind: "not-found", worksOn: "m1" }, onCodex({ workMachines: [] }));
    expect(there.said()).toContain("the other computer");
    expect(there.said()).not.toContain("this Mac");
  });

  it("#5230: on the engine's own computer names it, and leads to its setup", async () => {
    const here = await card({ kind: "not-found" }, onCodex({ engineAgents: [] }));
    expect(here.said()).toContain("this Mac");
    expect(here.buttons()).toContain("Set up");
  });
});
