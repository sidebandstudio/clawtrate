// A bot's Settings page is reused for every bot (#721, #3914): a switch pressed on one bot, its
// wait and the engine's refusal of it, stays with that bot when the page moves on to the next one.
// And its count of today's runs is read again as they come (#4319).
import {
  initialAccountsState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotAskFirst } from "../src/bots/AskFirstSwitch.tsx";
import { BotSettings } from "../src/bots/BotSettings.tsx";

type Instance = {
  children: (Instance | string)[];
  props: Record<string, unknown>;
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
  permissions: "full",
});
const ADA = bot("ada", "Ada");
const OTTO = bot("otto", "Otto");

const shellBot = (id: string, name: string) => ({
  id,
  name,
  picture: null,
  agent: "codex",
  model: null,
  effort: null,
  subscription: "codex",
  createdAt: 1,
  status: "ready",
  failure: null,
  nameBy: null,
});
/** Both bots on Codex, whose one model can run fast. */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [shellBot("ada", "Ada"), shellBot("otto", "Otto")],
  subscriptions: [
    { id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null, out: null },
  ],
  agents: [
    {
      agent: "codex",
      state: "ready",
      modelsListed: true,
      models: [{ id: "gpt-a", name: "GPT A", isDefault: true, efforts: [], fast: true }],
    },
  ],
} as unknown as Parameters<typeof foldAccounts>[1];

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;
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
const accounts = {
  ...initialAccountsState,
  ...foldAccounts(
    { ...initialState, connection },
    SHELL,
    { gatewayId: "gw", target: 1, connectedAt: 9 },
    9,
  ).accounts,
  status: "ready" as const,
};
const state: ClawtrateState = { ...initialState, connection, accounts, bots: [ADA, OTTO] };

// Each switch's write is refused at once; anything else the page asks waits.
const asked: string[] = [];
const REFUSED = "Ada's change was refused.";
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: () => new Promise(() => {}),
  invoke: (command: { type: string }) => {
    asked.push(command.type);
    return command.type === "setBotPermissions" || command.type === "setBotFastMode"
      ? Promise.reject(new Error(REFUSED))
      : new Promise(() => {});
  },
} as unknown as ClawtrateBridge;

const page = (shown: Bot, tasks: Task[] = [], on = connection) =>
  createElement(BridgeProvider, {
    bridge,
    children: createElement(BotSettings, {
      bot: shown,
      accounts,
      bots: [ADA, OTTO],
      tasks,
      transcripts: {},
      connection: on,
      visible: true,
      announce: () => {},
    }),
  });

beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null, getElementById: () => null });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("innerHeight", 900);
});

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const one = (testId: string) => tree!.root.findAllByProps({ "data-testid": testId })[0]!;

it.each([
  [
    "bot-ask-first",
    "Otto can change or delete files and run commands without checking with you. A change here applies from the next run.",
  ],
  ["bot-fast-mode", null],
])("#3914: %s refused on Ada says nothing on Otto's page", async (row, ottoLine) => {
  await act(async () => {
    tree = create(page(ADA));
  });
  await act(async () => {
    (one(`${row}-switch`).props.onClick as () => void)();
  });
  expect(text(one(`${row}-line`))).toContain(REFUSED);
  await act(async () => {
    tree!.update(page(OTTO));
  });
  const line = text(one(`${row}-line`));
  expect(line).not.toContain(REFUSED);
  if (ottoLine) expect(line).toBe(ottoLine);
  expect(one(`${row}-switch`).props.disabled).toBe(false);
});

it("#6492: the line under Ask before changes says what the switch means now, turned either way, refused and opened again", async () => {
  let write = Promise.withResolvers<void>();
  const save = vi.fn(() => write.promise);
  const show = (permissions: "ask" | "full") =>
    createElement(BotAskFirst, {
      ...{ name: "Ada", agent: "opencode", permissions, admin: true, changed: null, save },
    });
  const open = async (permissions: "ask" | "full") => {
    if (tree) await act(() => tree!.unmount());
    await act(() => {
      tree = create(show(permissions));
    });
  };
  const press = async () => {
    write = Promise.withResolvers<void>();
    await act(() => (one("bot-ask-first-switch").props.onClick as () => void)());
  };
  const shown = () => [
    one("bot-ask-first-switch").props["aria-checked"],
    text(one("bot-ask-first-line")),
  ];
  const on = [
    true,
    "Ada asks before it changes anything or runs a command. A change here applies from the next run.",
  ];
  const off = [
    false,
    "Ada can change or delete files and run commands without checking with you. A change here applies from the next run.",
  ];
  for (const [from, to, before, after] of [
    ["ask", "full", on, off],
    ["full", "ask", off, on],
  ] as const) {
    await open(from);
    expect(shown()).toEqual(before);
    await press();
    expect(shown()).toEqual(after);
    // Refused: the switch is back where the record has it, with why.
    await act(() => write.reject(new Error(REFUSED)));
    expect(shown()).toEqual([before[0], REFUSED]);
    await press();
    await act(() => {
      tree!.update(show(to));
      write.resolve();
    });
    expect(shown()).toEqual(after);
    await open(to);
    expect(shown()).toEqual(after);
  }
  expect(save.mock.calls).toEqual([["full"], ["full"], ["ask"], ["ask"]]);
});

it("#7412: Ask before changes names the next run and shows Stop only for this bot’s live run", async () => {
  const task = (botId: string, status: Task["status"], live = false) =>
    ({ key: `${botId}-1`, botId, status, asking: { live } }) as Task;
  const line = () => text(one("bot-ask-first-line"));
  const when = "A change here applies from the next run.";
  const stop = "To end a run, open its chat and press Stop.";
  await act(async () => {
    tree = create(page(ADA, [task("otto", "running")]));
  });
  expect(line()).toContain(when);
  expect(line()).not.toContain(stop);
  await act(async () => tree!.update(page(ADA, [task("ada", "running")])));
  expect(line()).toContain(`${when} ${stop}`);
  const on = { ...ADA, permissions: "ask" as const };
  await act(async () => tree!.update(page(on, [task("ada", "waiting", true)])));
  expect(line()).toContain(`${when} ${stop}`);
  await act(async () => tree!.update(page(on, [task("ada", "waiting")])));
  expect(line()).toContain(when);
  expect(line()).not.toContain(stop);
  await act(async () => tree!.update(page(on, [task("ada", "done")])));
  expect(line()).toContain(when);
  expect(line()).not.toContain(stop);
});

it("#4319: today's runs are read again when a task of the bot changes and on each connection", async () => {
  const limited: Bot = { ...OTTO, runsADay: 20 };
  const task = (botId: string, status: Task["status"]) =>
    ({ key: `${botId}-1`, botId, title: "Plan", status, updatedAt: 1 }) as Task;
  const reads = () => asked.filter((type) => type === "readBotRuns").length;
  const draw = (tasks: Task[], on = connection) =>
    act(async () => tree!.update(page(limited, tasks, on)));
  await act(async () => {
    tree = create(page(limited, [task("otto", "idle")]));
  });
  expect(reads()).toBe(1);
  await draw([task("otto", "running")]);
  expect(reads()).toBe(2);
  await draw([task("otto", "running"), task("ada", "running")]);
  expect(reads()).toBe(2);
  await draw([task("otto", "running")], { ...connection, connectedAt: 10 });
  expect(reads()).toBe(3);
});

it("#6492: with a rule to ask, what Ask before changes says follows the switch both ways, after a refused save and when opened again", async () => {
  let write = Promise.withResolvers<void>();
  const save = vi.fn(() => write.promise);
  const show = (permissions: "ask" | "full", ruled = true) =>
    createElement(BotAskFirst, {
      ...{ name: "Ada", agent: "opencode", permissions, admin: true, changed: null, ruled, save },
    });
  const press = async () => {
    write = Promise.withResolvers<void>();
    await act(() => (one("bot-ask-first-switch").props.onClick as () => void)());
  };
  const shown = () => {
    const { "aria-checked": on } = one("bot-ask-first-switch").props;
    return [on, text(one("bot-ask-first-line"))];
  };
  const asks =
    "Ada asks before it changes anything or runs a command. A change here applies from the next run.";
  const free =
    "Ada can change or delete files and run commands without checking with you. A rule can still make it ask. A change here applies from the next run.";
  await act(() => {
    tree = create(show("ask"));
  });
  expect(shown()).toEqual([true, asks]);
  await press();
  expect(shown()).toEqual([false, free]);
  // Refused: the switch is back where the record has it, with why.
  await act(() => write.reject(new Error(REFUSED)));
  expect(shown()).toEqual([true, REFUSED]);
  await press();
  await act(() => {
    tree!.update(show("full"));
    write.resolve();
  });
  expect(shown()).toEqual([false, free]);
  await act(() => tree!.unmount());
  await act(() => {
    tree = create(show("full"));
  });
  expect(shown()).toEqual([false, free]);
  await press();
  expect(shown()).toEqual([true, asks]);
  await act(() => write.reject(new Error(REFUSED)));
  expect(shown()).toEqual([false, REFUSED]);
  // Only the setting pressed is sent: never the rule.
  expect(save.mock.calls).toEqual([["full"], ["full"], ["ask"]]);
  // The rule removed: its sentence goes.
  await act(() => tree!.unmount());
  await act(() => {
    tree = create(show("full", false));
  });
  expect(shown()[1]).not.toContain("A rule can still");
});
