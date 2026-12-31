// What a bot runs on in Bring your bots over where OpenCode is signed in and has free and paid
// models: an import starts on OpenCode's own default, so a free one is named and told of, asked for
// each bot, turned on for the computer only by its owner, and never swapped in or out by a refresh.
// A paid default is named with who gets the messages, and another one asks again too.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement, type FunctionComponent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Bot,
  BridgeCommand,
  ClawtrateBridge,
  EngineAgent,
  ImportBotPreview,
  ReviewedStart,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import { setBringOverHandler } from "../src/import/door.ts";
import {
  ENGINE_CANT_REVIEW,
  connectedEngine,
  useFound,
  noticeOf,
  useBringOver,
  type BringOver,
  type BringRun,
} from "../src/import/run.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(match: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock: () => unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
beforeEach(() => {
  vi.stubGlobal("document", { getElementById: () => ({}) });
  // A fresh device for each test. Reopening a sheet in the same test keeps its choices.
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});

// Plain stand-ins for the modal and for the picker, whose menu needs a page.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
    Confirm: ({
      text,
      details,
      action,
      onAction,
    }: {
      text: React.ReactNode;
      details?: string;
      action: string;
      onAction: (event: object) => void;
    }) =>
      react.createElement(
        "aside",
        null,
        text,
        details,
        react.createElement("button", { onClick: () => onAction({ detail: 1 }) }, action),
      ),
  };
});
vi.mock("../src/bots/parts.tsx", async () => {
  const react = await import("react");
  return { Select: (props: object) => react.createElement("pick", props) };
});

const row = (agent: EngineAgent["agent"], state: EngineAgent["state"]): EngineAgent => ({
  agent,
  state,
  canInstall: true,
  canSignIn: false,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});

const PAID = { id: "studio/standard", name: "Studio Standard" };
/** The rest of what a bot brought over to OpenCode runs on, as it is sent. */
const ON_OPENCODE: Omit<ReviewedStart, "model"> = {
  ...{ engine: "engine-1", agent: "opencode", subscription: "opencode" },
  ...{ effort: null, permissions: "full" },
};
/** What OpenCode's own models say when it gave no price for them. */
const UNSAID = "OpenCode didn't say what it costs. Its maker may use your chats.";

/** The catalog of an OpenCode with a paid and a free model, as the client folds it. */
const models = (
  starts: "paid" | "free",
  { free = "Demo Free", named = true, note = "Free. Read this.", paid = PAID } = {},
) => {
  const listed = (id: string, name: string, note?: string) => ({
    provider: "opencode",
    id,
    name,
    available: true,
    levels: [],
    defaultLevel: null,
    ...(note === undefined ? {} : { note }),
  });
  const today = starts === "free" ? free : paid.name;
  return [
    {
      ...listed("default", "OpenCode picks", starts === "free" ? note : undefined),
      startingModelId: starts === "free" ? "opencode/demo-free" : paid.id,
      ...(named ? { today } : {}),
    },
    ...(named || starts === "paid" ? [listed(paid.id, paid.name)] : []),
    listed("opencode/demo-free", free, note),
  ];
};

const OWNER = {
  engine: true,
  status: "connected",
  gatewayId: "engine-1",
  target: "target-1",
  clientId: "client-1",
  hello: 1,
  canManage: true,
  computer: "studio",
  scopes: ["owner"],
};
type Now = {
  connection: Record<string, unknown>;
  engineAgents: EngineAgent[];
  accounts: {
    models: Partial<ReturnType<typeof models>[number]>[];
    bindings?: { botId: string; provider: string }[];
  };
  freeModelChoice?: "chosen" | "legacy";
};
const OPENCODE = [row("claude", "not-found"), row("opencode", "ready")];
const BESIDE_CLAUDE = [row("claude", "ready"), row("opencode", "ready")];
const free = (more: Partial<Now> = {}): Now => ({
  connection: OWNER,
  engineAgents: OPENCODE,
  accounts: { models: models("free") },
  ...more,
});
const paid = (more: Partial<Now> = {}) => free({ accounts: { models: models("paid") }, ...more });
const ON = { freeModelChoice: "chosen" as const };

let tree: Renderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  vi.unstubAllGlobals();
});

const text = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

/** A host whose state is the test's, and what the sheet sent it. */
function host(first: Now) {
  let now = first;
  const listeners = new Set<(state: unknown) => void>();
  const invoke = vi.fn<(command: BridgeCommand) => Promise<unknown>>(async () => undefined);
  const bridge = {
    getState: () => ({
      bots: [],
      tasksByBot: {},
      ...now,
      accounts: { accounts: [], bindings: [], ...now.accounts },
    }),
    subscribe: (listener: (state: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke,
  } as unknown as ClawtrateBridge;
  return { bridge, invoke, now: () => now, set: (next: Now) => (now = next) };
}

/**
 * The sheet at Pebble and Scout, `here` already here, with what a person can see and press there;
 * after a run that ended as `ran`, at what came over.
 */
async function sheet(first: Now, here: string[] = [], ran?: Pick<BringRun, "result">) {
  const at = host(first);
  const start = vi.fn<BringOver["start"]>();
  const home = "openclaw-0123456789abcdef";
  const bots = ["Pebble", "Scout"].map((name) => ({
    source: `source:home:${name.toLowerCase()}`,
    name,
    skills: 0,
    schedules: 0,
    chats: 1,
    left: {},
    before: here.includes(name),
    ...(here.includes(name) && {
      botId: name.toLowerCase(),
      new: { files: 0, skills: 0, chats: 1, schedules: 0 },
    }),
  }));
  let run: BringRun | null =
    ran === undefined
      ? null
      : {
          ...{ home, product: "openclaw", current: null, stopped: false, undoing: false, ...ran },
          bots: bots.map((bot) => ({ ...bot, agent: "opencode" as const })),
        };
  const drawn = () =>
    createElement(BridgeProvider, {
      bridge: at.bridge,
      children: createElement(BringBotsOver, {
        found: {
          status: "ready",
          homes: [{ id: home, product: "openclaw", name: ".openclaw", bots }],
        },
        over: { run, starts: [], start, clear: () => void (run = null) } as unknown as BringOver,
        agents: at.now().engineAgents,
        running: undefined,
        bots: [],
        where: "studio",
        initial: ran === undefined ? { at: "choose", home } : { at: "sources" },
        onAgain: () => {},
        onSetUp: () => {},
        onOpen: () => {},
        onClose: () => {},
      }),
    });
  await act(() => {
    tree = create(drawn());
  });
  const all = (match: (node: Instance) => boolean) => tree!.root.findAll(match);
  const button = (words: RegExp) =>
    all((node) => node.type === "button" && words.test(text(node)))[0];
  const picks = () => all((node) => node.type === "pick");
  return {
    ...at,
    start,
    /** The one press: its words and whether it can be pressed. */
    press: () => {
      const main = button(/^Bring (\d+ bots? over|over what's new( and add \d+ bots?)?)$/)!;
      return [text(main), main.props.disabled !== true];
    },
    /** What each row's end shows: the picker's value, or words. */
    ends: () =>
      all((node) => node.type === "li" && node.props["data-testid"] === "bring-bot").map((li) => {
        const picker = li.findAll((node) => node.type === "pick")[0];
        const word = li.findAll((node) => node.props.className === "bring-word")[0];
        return picker ? `pick:${String(picker.props.value)}` : word ? text(word) : "";
      }),
    notes: () =>
      (picks()[0]?.props.choices as { value: string; note?: string }[] | undefined)?.map(
        ({ value, note }) => [value, note],
      ),
    choose: async (agent: string) => {
      for (const bot of bots) {
        const pick = picks().find((node) => node.props.label === `Runs on, ${bot.name}`)!;
        await act(() => (pick.props.onChoose as (value: string) => void)(agent));
      }
    },
    enable: () => button(/^Enable free models$/),
    toggle: (name: string) =>
      act(() =>
        (
          all((node) => node.type === "input" && node.props["aria-label"] === name)[0]!.props
            .onChange as () => void
        )(),
      ),
    click: (words: RegExp) =>
      act(async () => {
        await (button(words)!.props.onClick as () => Promise<void> | void)();
      }),
    /** The host's next state, drawn. */
    become: (next: Now) =>
      act(() => {
        at.set(next);
        tree!.update(drawn());
      }),
    line: (testId: string) => {
      const found = all(
        (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
      )[0];
      return found === undefined ? null : text(found);
    },
  };
}
const READY = ["Bring 2 bots over", true];

it("#6462: a bot refused midway says why on its own row, and Try again chooses for it alone", async () => {
  const said = "OpenCode no longer lists opencode/demo-free. Look again before you choose.";
  const now = paid({ accounts: { models: models("paid"), bindings: [] } });
  const at = await sheet(now, ["Pebble"], {
    result: {
      ...{ id: "run", status: "done" },
      bots: [
        { source: "source:home:pebble", botId: "pebble", came: { chats: 1 }, left: {} },
        {
          ...{ source: "source:home:scout", botId: null, came: {}, left: { botsRefused: 1 } },
          refused: said,
        },
      ],
    },
  });
  expect(at.line("bring-refused")).toBe(`Scout${said}Try again`);
  expect(at.line("bring-here")).toContain("Pebble");
  // It isn't one of the things that couldn't be read, and nothing says all of it is done.
  expect(at.line("bring-left-behind")).toBeNull();
  await at.click(/^Try again$/);
  await at.become(now);
  expect(at.press()).toEqual(["Bring 1 bot over", true]);
  await at.click(/^Bring 1 bot over$/);
  const [, , chosen] = at.start.mock.calls[0]!;
  expect(chosen.map((each) => [each.name, each.starts?.model])).toEqual([
    ["Scout", "studio/standard"],
  ]);
});
const WAITS = ["Bring 2 bots over", false];

it("#6481: a held provider becomes a plain name while it is the only choice", async () => {
  const at = await sheet(paid({ engineAgents: BESIDE_CLAUDE }));
  await at.choose("opencode");
  await at.become(paid());
  expect(at.ends()).toEqual(["OpenCode", "OpenCode"]);
  expect(at.press()).toEqual(READY);
  await at.become(paid({ engineAgents: BESIDE_CLAUDE }));
  expect(at.ends()).toEqual(["pick:opencode", "pick:opencode"]);
});

it("#6481: a sole free model keeps its picker and notice after a choice", async () => {
  const at = await sheet(free(ON));
  expect(at.press()).toEqual(WAITS);
  await at.choose("opencode");
  expect(at.ends()).toEqual(["pick:opencode", "pick:opencode"]);
  expect(at.line("bring-free-models")).toContain("Demo Free");
  expect(at.press()).toEqual(READY);
});

describe("a signed-in OpenCode whose own default is a free model", () => {
  it("#6462: the free default is named and told of, and waits for a choice on each bot though free models are on", async () => {
    const at = await sheet(free(ON));
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.notes()).toEqual([["opencode", "Demo Free · Free. Read this."]]);
    expect(at.line("bring-free-models")).toContain("Demo Free");
    expect(at.line("bring-free-models")).toContain("anything private");
    expect(at.enable()).toBeUndefined();
    await at.choose("opencode");
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-free-models")).toContain("Demo Free");
    expect(at.invoke).not.toHaveBeenCalled();
    await at.click(/^Bring 2/);
    expect(at.start.mock.calls[0]![2].map((bot) => bot.agent)).toEqual(["opencode", "opencode"]);
  });

  it("#6462: a list that marks no default names the first model, the one a new bot starts on", async () => {
    const at = await sheet(free({ ...ON, accounts: { models: models("free", { named: false }) } }));
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-models")).toContain("Demo Free");
  });

  it("#8075: a missing price replaces Free while the model's privacy warning stays", async () => {
    const note = "Free. Its maker may use your chats. Don't send anything private.";
    const shown =
      "Demo · OpenCode didn't say what it costs. Its maker may use your chats. Don't send anything private.";
    const prices = (price: "free" | "unknown") => ({
      models: models("free", { free: "Demo", note }).map((model) =>
        model.id === "opencode/demo-free" ? { ...model, price } : model,
      ),
    });
    const accounts = prices("unknown");
    const at = await sheet(free({ accounts }));
    expect(at.line("bring-free-off")).toContain(shown);
    await at.become(free({ ...ON, accounts: prices("free") }));
    expect(at.notes()).toEqual([["opencode", `Demo · ${note}`]]);
    await at.choose("opencode");
    await at.become(free({ ...ON, accounts }));
    expect(at.notes()).toEqual([["opencode", shown]]);
    expect(at.line("bring-free-models")).toContain(shown);
    expect(at.line("bring-free-models")).toContain("anything private");
    expect(at.press()).toEqual(READY);
    await at.click(/^Bring 2/);
    expect(at.start.mock.calls[0]![2][0]?.starts?.note).toBe(note);
  });

  it("#6462: a default whose price OpenCode didn't say waits the same, and is never called free", async () => {
    const accounts = { models: models("free", { free: "New One", note: UNSAID }) };
    const at = await sheet(free({ accounts }));
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-off")).toContain(`New One · ${UNSAID}`);
    await at.become(free({ ...ON, accounts }));
    expect(at.press()).toEqual(WAITS);
    expect(at.notes()).toEqual([["opencode", `New One · ${UNSAID}`]]);
    expect(at.line("bring-free-models")).toContain(`New One · ${UNSAID}`);
    expect(at.line("bring-free-models")).not.toMatch(/free/iu);
  });

  it("#6462: a paid default runs the bots, named with who gets the messages, and no free model said", async () => {
    const at = await sheet(paid());
    expect(at.ends()).toEqual(["OpenCode", "OpenCode"]);
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-starts-on")).toBe(
      "OpenCode's model for new bots: Studio Standard. Messages go to studio. Its plan or usage rates apply.",
    );
    expect(at.line("bring-free-models")).toBeNull();
    expect(at.enable()).toBeUndefined();
  });

  it("#6462: a paid model that is only the first one listed is named and waits for a choice", async () => {
    const accounts = { models: models("paid", { named: false }) };
    const at = await sheet(paid({ accounts }));
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.notes()).toEqual([["opencode", "Studio Standard"]]);
    await at.choose("opencode");
    expect(at.press()).toEqual(READY);
  });

  it("#6462: opened before OpenCode's models are listed, a bot is sent on the one named since", async () => {
    const at = await sheet(paid({ accounts: { models: [] } }));
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-starts-on")).toBeNull();
    await at.become(paid());
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-starts-on")).toContain("Studio Standard");
    await at.click(/^Bring 2/);
    expect(at.start.mock.calls[0]![2][0]!.starts).toEqual({ ...ON_OPENCODE, model: PAID.id });
  });

  it("#6462: beside Claude Code, the free default is told of before it is chosen and moves no bot", async () => {
    const at = await sheet(free({ ...ON, engineAgents: BESIDE_CLAUDE }));
    expect(at.ends()).toEqual(["pick:claude", "pick:claude"]);
    expect(at.press()).toEqual(READY);
    expect(at.notes()).toEqual([
      ["claude", undefined],
      ["opencode", "Demo Free · Free. Read this."],
    ]);
    expect(at.line("bring-free-models")).toContain("anything private");
  });
});

describe("when OpenCode's default changes while the bots are looked over", () => {
  it("#6462: from paid to free, every bot on it asks again", async () => {
    const at = await sheet(paid(ON));
    expect(at.press()).toEqual(READY);
    await at.become(free(ON));
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-models")).toContain("Demo Free");
  });

  it("#6462: from free to paid, a bot put on the free one asks again", async () => {
    const at = await sheet(free(ON));
    await at.choose("opencode");
    await at.become(paid(ON));
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-models")).toBeNull();
    await at.choose("opencode");
    expect(at.press()).toEqual(READY);
  });

  it("#6462: from one paid provider to another, no bot goes to the new one unasked", async () => {
    const at = await sheet(paid());
    expect(at.press()).toEqual(READY);
    const accounts = { models: models("paid", { paid: { ...PAID, id: "bravo/standard" } }) };
    await at.become(paid({ accounts }));
    expect(at.press()).toEqual(WAITS);
    await at.choose("opencode");
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-starts-on")).toContain("Messages go to bravo.");
  });

  it("#6462: from one free model to another, the one said is the one chosen", async () => {
    const at = await sheet(free(ON));
    await at.choose("opencode");
    await at.become(free({ ...ON, accounts: { models: models("free", { free: "Other Free" }) } }));
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-models")).toContain("Other Free");
  });

  it("#6462: to other terms for the same free model, a bot put on it asks again", async () => {
    const at = await sheet(free(ON));
    await at.choose("opencode");
    expect(at.press()).toEqual(READY);
    await at.become(free({ ...ON, accounts: { models: models("free", { note: "Free." }) } }));
    expect(at.press()).toEqual(WAITS);
    await at.choose("opencode");
    await at.click(/^Bring 2/);
    expect(at.start.mock.calls[0]![2][0]!.starts).toEqual({
      ...ON_OPENCODE,
      model: "opencode/demo-free",
      note: "Free.",
    });
  });
});

describe("while free models are off for the computer", () => {
  it("#6462: its owner turns them on there, which chooses and brings nothing", async () => {
    const at = await sheet(free());
    expect(at.press()).toEqual(WAITS);
    expect(at.ends()).toEqual(["Free models off", "Free models off"]);
    expect(at.line("bring-free-off")).toContain("Demo Free");
    expect(at.line("bring-free-off")).toContain("any bot on studio");
    expect(at.line("bring-free-off")).toContain("anything private");
    expect(at.line("bring-free-off")).toContain("Free. Read this. Free models are off on studio.");
    await at.click(/^Enable free models$/);
    expect(at.invoke.mock.calls).toEqual([
      [{ type: "useFreeModels", stamp: { gatewayId: "engine-1", target: "target-1" } }],
    ]);
    await at.become(free(ON));
    expect(at.enable()).toBeUndefined();
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.start).not.toHaveBeenCalled();
    // Another device asks again for new bots: this one does too.
    await at.choose("opencode");
    await at.become(free());
    expect(at.press()).toEqual(WAITS);
    expect(at.enable()).toBeDefined();
  });

  it("#6462: a refusal says so, and nothing is on", async () => {
    const at = await sheet(free());
    at.invoke.mockRejectedValueOnce(new Error("refused"));
    await at.click(/^Enable free models$/);
    expect(at.line("bring-free-off")).toContain("Couldn’t enable free models");
    expect(at.enable()!.props.disabled).toBe(false);
    expect(at.press()).toEqual(WAITS);
  });

  it.each([
    ["a manager", { cantRunComputer: true, ownersAlone: true }],
    ["a member", { canManage: false, cantRunComputer: true, ownersAlone: true }],
    ["a device that only reads", { canManage: false, onlyReads: true }],
  ])("#6462: %s is told the owner decides, with nothing to press", async (_who, less) => {
    const at = await sheet(free({ connection: { ...OWNER, scopes: ["manage"], ...less } }));
    expect(at.line("bring-free-off")).toContain("Only the owner can enable free models.");
    expect(at.enable()).toBeUndefined();
    expect(at.press()).toEqual(WAITS);
  });

  it("#6462: a bot already here keeps its own agent and asks for nothing, free models off again", async () => {
    const accounts = {
      models: models("free"),
      bindings: ["pebble", "scout"].map((botId) => ({ botId, provider: "opencode" })),
    };
    const at = await sheet(free({ accounts }), ["Pebble", "Scout"]);
    expect(at.ends()).toEqual(["OpenCode", "OpenCode"]);
    expect(at.press()).toEqual(["Bring over what's new", true]);
    for (const line of ["bring-free-off", "bring-free-models", "bring-next-step"])
      expect(at.line(line)).toBeNull();
    await at.click(/what's new/);
    expect(at.start.mock.calls[0]![2].map((bot) => bot.agent)).toEqual(["opencode", "opencode"]);
  });

  it("#6462: beside a bot already here, a new one still waits for free models", async () => {
    const accounts = {
      models: models("free"),
      bindings: [{ botId: "pebble", provider: "opencode" }],
    };
    const at = await sheet(free({ accounts }), ["Pebble"]);
    expect(at.ends()).toEqual(["OpenCode", "Free models off"]);
    expect(at.press()).toEqual(["Bring over what's new and add 1 bot", false]);
    expect(at.line("bring-free-off")).toContain("Demo Free · Free. Read this.");
    await at.become(free({ accounts, ...ON }));
    expect(at.ends()).toEqual(["OpenCode", "pick:"]);
    expect(at.line("bring-next-step")).toBe("Choose what Scout runs on.");
  });

  it("#6689: a new bot left out asks for no free model and stays out, and added again it waits for one", async () => {
    const accounts = {
      models: models("free"),
      bindings: [{ botId: "pebble", provider: "opencode" }],
    };
    // A computer of its own: what is left out is kept for each.
    const now = free({ accounts, connection: { ...OWNER, gatewayId: "engine-6689" } });
    const first = await sheet(now, ["Pebble"]);
    await first.toggle("Scout");
    expect(first.press()).toEqual(["Bring over what's new", true]);
    expect(first.line("bring-free-off")).toBeNull();
    await first.click(/what's new/);
    expect(first.start.mock.calls[0]![2].map((bot) => bot.name)).toEqual(["Pebble"]);
    await act(() => tree?.unmount());
    const again = await sheet(now, ["Pebble"]);
    expect(again.press()).toEqual(["Bring over what's new", true]);
    await again.toggle("Scout");
    expect(again.press()).toEqual(["Bring over what's new and add 1 bot", false]);
    expect(again.line("bring-free-off")).toContain("Demo Free · Free. Read this.");
  });

  it("#6462: bots on Claude Code wait for nothing, and only one that lost its agent is told", async () => {
    const at = await sheet(free({ engineAgents: BESIDE_CLAUDE }));
    expect(at.ends()).toEqual(["Claude Code", "Claude Code"]);
    expect(at.press()).toEqual(READY);
    expect(at.line("bring-free-off")).toBeNull();
    await at.become(paid({ engineAgents: BESIDE_CLAUDE }));
    await at.choose("opencode");
    await at.become(free({ engineAgents: BESIDE_CLAUDE }));
    expect(at.ends()).toEqual(["pick:", "pick:"]);
    expect(at.press()).toEqual(WAITS);
    expect(at.line("bring-free-off")).toContain("Demo Free");
  });
});

describe("Try again after a bringing over stopped partway", () => {
  /** The shell's hold on one bot's run on OpenCode that failed, with `was` chosen for it. */
  async function failed(
    first: Now,
    was: Partial<BringRun["bots"][number]>,
    reason = "refused",
    result?: BringRun["result"],
  ) {
    const at = host(first);
    at.invoke.mockImplementation(async (command) => {
      if (command.type === "importStart" && result) return { importId: result.id };
      if (command.type === "importResult") return result;
      if (command.type === "importStart") throw new Error(reason);
      return undefined;
    });
    let over: BringOver | undefined;
    const Hold: FunctionComponent = () => {
      over = useBringOver(at.bridge, undefined);
      return null;
    };
    await act(() => {
      tree = create(createElement(Hold));
    });
    const bot = {
      source: "source:home:pebble",
      name: "Pebble",
      skills: 0,
      schedules: 0,
      chats: 1,
      left: {},
      before: false,
      agent: "opencode" as const,
      ...was,
    };
    await act(async () => over!.start("openclaw-0123456789abcdef", "openclaw", [bot]));
    const starts = () =>
      at.invoke.mock.calls.filter(([command]) => command.type === "importStart").length;
    expect(starts()).toBe(1);
    const opened = vi.fn<() => void>();
    const forget = setBringOverHandler(opened);
    const again = async () => {
      await act(async () => over!.retry());
      forget();
    };
    return { ...at, again, starts, opened, over: () => over! };
  }

  it("#6462: opens the bots to choose again when OpenCode's default turned free since", async () => {
    const at = await failed(paid(ON), { free: false });
    at.set(free(ON));
    await at.again();
    expect(at.starts()).toBe(1);
    expect(at.opened).toHaveBeenCalledTimes(1);
    expect(at.over().run).toBeNull();
  });

  it("#6462: starts again at once while the model it was chosen on is still the default", async () => {
    const starts = { ...ON_OPENCODE, model: "opencode/demo-free" };
    // `model` is what the bot ran on where it was, which has no say here.
    const was = { model: "gpt-5.4", free: true, named: "Demo Free" };
    const at = await failed(free(ON), { ...was, starts: { ...starts, note: "Free. Read this." } });
    await at.again();
    expect(at.starts()).toBe(2);
    expect(at.opened).not.toHaveBeenCalled();
  });

  it("#6462: an engine that can't hold to the model seen says so, and Try again offers another agent", async () => {
    const starts = { ...ON_OPENCODE, model: "studio/standard" };
    // As it arrives over the desktop's IPC.
    const at = await failed(paid(), { free: false, starts }, `Error: ${ENGINE_CANT_REVIEW}`);
    expect(at.invoke.mock.calls[0]![0]).toMatchObject({ agent: { "source:home:pebble": starts } });
    expect(noticeOf(at.over().run)).toEqual({
      text: expect.stringContaining("Update Clawtrate on your bots' machine"),
      partway: true,
    });
    await at.again();
    expect([at.starts(), at.opened.mock.calls.length]).toEqual([1, 1]);
  });

  /** The run stopped after Pebble appeared. */
  const begun: NonNullable<BringRun["result"]> = {
    id: "1",
    status: "stopped",
    bots: [
      {
        source: "source:home:pebble",
        botId: "pebble",
        made: true,
        came: {},
        left: {},
        unfinished: true,
      },
    ],
  };

  it("#8073: on an older engine a bot that came starts nothing, and opens the sheet on that run", async () => {
    const at = await failed(paid(), { agent: "claude" }, "", begun);
    await at.again();
    expect([at.starts(), at.opened.mock.calls.length]).toEqual([1, 1]);
    // Kept, with its Undo and its Check again.
    expect(at.over().run?.result).toEqual(begun);
  });

  it("#8073: an engine that leaves a deleted bot alone is asked again at once, for what is new only", async () => {
    const at = await failed(paid(), { agent: "claude" }, "", { ...begun, leavesRemoved: true });
    await at.again();
    expect([at.starts(), at.opened.mock.calls.length]).toEqual([2, 0]);
    expect(at.invoke.mock.calls.map(([command]) => command)).toContainEqual(
      expect.objectContaining({ type: "importStart", existing: ["source:home:pebble"] }),
    );
  });
});

// Drive the real run through the sheet. Each press stops before the last bot and the
// next preview can change independently of the choices sent to the engine.
// `tells`: the result has every chosen bot, so Finish is offered. An older engine leaves out the
// ones it never reached, and Check again is.
async function interrupted(first: Now, product: "openclaw" | "hermes" = "openclaw", tells = false) {
  const at = host(first);
  const home = `${product}-0123456789abcdef`;
  const bot = (name: string) => ({
    source: `${product}:0123456789abcdef:${name}`,
    name,
    model: "openai/gpt",
    skills: 0,
    schedules: 0,
    chats: 1,
    left: {},
    before: false,
  });
  const pebble = bot("Pebble");
  const scout = bot("Scout");
  const fern = bot("Fern");
  let bots: ImportBotPreview[] | null = [pebble, scout, fern];
  const starts: Extract<BridgeCommand, { type: "importStart" }>[] = [];
  const undos: unknown[] = [];
  at.invoke.mockImplementation(async (command) => {
    if (command.type === "importHomes")
      return [home, "other"].map((id) => ({ id, product, name: id, readable: true }));
    if (command.type === "importPreview") {
      if (!bots) throw new Error("Could not read this source.");
      return { bots };
    }
    if (command.type === "importStart") {
      starts.push(command);
      return { importId: String(starts.length) };
    }
    if (command.type === "importResult")
      return {
        id: command.importId,
        status: "stopped",
        ...(tells && { leavesRemoved: true }),
        bots: starts
          .at(-1)!
          .bots.filter((source) => tells || source === pebble.source)
          .map((source) => {
            const second = starts.length === 2;
            const here =
              source === pebble.source
                ? "pebble"
                : tells && second && source === scout.source
                  ? "scout"
                  : null;
            return {
              source,
              botId: here,
              ...(second && here !== null ? {} : { unfinished: true }),
              // The second run only fills Pebble, which the first one made.
              ...(here !== null && !(second && here === "pebble") && { made: true }),
              came: {},
              left: source === pebble.source ? { filesUnreadable: 1 } : {},
            };
          }),
      };
    if (command.type === "importUndo") {
      undos.push([command.importId, command.sources]);
      return { removed: 1, notRemoved: 0 };
    }
    throw new Error(command.type);
  });
  let opening = 0;
  let listed: Bot[] = [];
  const Hold = () => {
    const { found, again } = useFound(
      at.bridge,
      true,
      connectedEngine(at.bridge.getState().connection),
    );
    return createElement(BringBotsOver, {
      key: opening,
      found,
      over: useBringOver(at.bridge, undefined),
      agents: at.now().engineAgents,
      running: undefined,
      bots: listed,
      where: "studio",
      initial: { at: "choose", home },
      onAgain: again,
      onOpen: () => {},
      onClose: () => {},
    });
  };
  const draw = () =>
    createElement(BridgeProvider, { bridge: at.bridge, children: createElement(Hold) });
  await act(async () => {
    // The sources, which Undo goes back to, measure their rows.
    tree = create(draw(), {
      createNodeMock: () => ({
        removeAttribute() {},
        setAttribute() {},
        querySelector: () => null,
      }),
    });
  });
  const all = (type: string) => tree!.root.findAll((node) => node.type === type);
  const button = (name: RegExp) => all("button").find((node) => name.test(text(node)))!;
  const click = (name: RegExp) =>
    act(async () => {
      const target = button(name);
      expect(target.props.disabled).not.toBe(true);
      (target.props.onClick as () => void)();
    });
  return {
    pebble,
    scout,
    fern,
    starts,
    undos,
    review: () => {
      bots = [
        fern,
        { ...scout, name: "Willow" },
        bot("New"),
        {
          ...pebble,
          before: true,
          botId: "pebble",
          ...(starts.length === 1 ? { unfinished: true } : {}),
          new: { chats: 1, skills: 0, schedules: 0, files: 0 },
        },
      ];
      return click(/^Check again$/);
    },
    finish: () => click(/^Finish$/),
    /** Undoes it, and gives what the question before it said. */
    undo: async () => {
      await click(/^Undo$/);
      const question = text(all("aside")[0]!);
      await click(/^Remove$/);
      return question;
    },
    /** The bots the bot list has by now. */
    list: (...names: string[]) =>
      act(() => {
        listed = names.map((name) => ({ id: name.toLowerCase(), name }) as Bot);
        tree!.update(draw());
      }),
    offers: (name: string) => all("button").some((node) => text(node) === name),
    reopen: () =>
      act(() => {
        opening++;
        tree!.update(draw());
      }),
    set: at.set,
    become: (next: Now) =>
      act(async () => {
        at.set(next);
        tree!.update(draw());
      }),
    back: () =>
      act(() => {
        const back = all("button").find((node) => node.props["aria-label"] === "Back")!;
        (back.props.onClick as () => void)();
      }),
    open: (index = 0) =>
      act(async () => {
        const source = all("button").filter((node) => text(node) === "Bring over")[index]!;
        (source.props.onClick as () => void)();
      }),
    // Change the engine's next answer without drawing a new preview in the sheet.
    preview: (next: ImportBotPreview[] | null) => {
      bots = next;
    },
    retry: () => click(/^Try again$/),
    lines: () =>
      all("span")
        .filter((node) => node.props.className === "fr-line")
        .map(text),
    ticks: () => all("input").map((node) => node.props.checked),
    picks: () => all("pick").map((node) => node.props.value),
    words: () =>
      all("span")
        .filter((node) => node.props.className === "bring-word")
        .map(text),
    waiting: () => button(/^Bring /).props.disabled,
    submit: () => click(/^Bring /),
    toggle: (name: string) =>
      act(() => {
        const tick = all("input").find((node) => node.props["aria-label"] === name)!;
        (tick.props.onChange as () => void)();
      }),
    choose: (name: string, agent: string) =>
      act(() => {
        const pick = all("pick").find((node) => node.props.label === `Runs on, ${name}`)!;
        (pick.props.onChoose as (value: string) => void)(agent);
      }),
  };
}

describe("Back from a source", () => {
  const both = paid({ engineAgents: [row("codex", "ready"), row("claude", "ready")] });

  it("#7102: Bring sends the ticks and agents kept by source after Back, even after a rename and reorder", async () => {
    const at = await interrupted(both);
    await at.toggle("Fern");
    await at.choose("Scout", "claude");
    await at.back();
    at.preview([
      at.fern,
      { ...at.scout, name: "Willow" },
      at.pebble,
      { ...at.fern, name: "Rose", source: "new" },
    ]);
    await at.open();
    expect(at.ticks()).toEqual([false, true, true, false]);
    expect(at.lines().at(-1)).toContain("New ·");
    expect(at.picks()).toEqual(["claude", "codex"]);
    await at.submit();
    expect(at.starts).toHaveLength(1);
    expect(at.starts[0]).toMatchObject({
      bots: [at.scout.source, at.pebble.source],
      agent: { [at.scout.source]: "claude", [at.pebble.source]: "codex" },
    });
  });

  it("#7102: a bot brought over since Back is unticked and a lost agent needs a new choice", async () => {
    const at = await interrupted(both);
    await at.choose("Scout", "claude");
    await at.back();
    at.preview([
      { ...at.pebble, before: true, new: { chats: 1, files: 0, schedules: 0, skills: 0 } },
      at.scout,
    ]);
    await at.become(paid({ engineAgents: [row("codex", "ready")] }));
    await at.open();
    expect(at.ticks()).toEqual([false, true]);
    expect(at.waiting()).toBe(true);
    await at.become(both);
    expect(at.waiting()).toBe(true);
    await at.choose("Scout", "codex");
    await at.submit();
    expect(at.starts[0]).toMatchObject({ bots: [at.scout.source], agent: "codex" });
  });

  it("#7102: reopening waits for a fresh preview, including after a failed read", async () => {
    const at = await interrupted(both);
    await at.back();
    at.preview(null);
    await at.open();
    expect(at.ticks()).toEqual([]);
    at.preview([{ ...at.pebble, before: true }, at.scout]);
    await at.open();
    expect(at.ticks()).toEqual([false, true]);
    await at.submit();
    expect(at.starts[0]?.bots).toEqual([at.scout.source]);
  });

  it("#7102: after Undo the source keeps the last choices made before Bring", async () => {
    const at = await interrupted(both);
    await at.toggle("Fern");
    await at.back();
    await at.open();
    await at.toggle("Scout");
    await at.choose("Pebble", "claude");
    await at.submit();
    await at.undo();
    await at.open();
    expect(at.ticks()).toEqual([true, false, false]);
    expect(at.picks()).toEqual(["claude"]);
    await at.submit();
    expect(at.starts[1]).toMatchObject({ bots: [at.pebble.source], agent: "claude" });
  });

  it("#7102: Back from a single retry after a stop keeps the other unfinished bot ticked", async () => {
    const at = await interrupted(both);
    await at.toggle("Fern");
    await at.back();
    await at.open();
    await at.submit();
    at.preview([{ ...at.pebble, before: true, unfinished: true }, at.scout, at.fern]);
    await at.retry();
    expect(at.ticks()).toEqual([true, false, false]);
    await at.back();
    await at.open();
    expect(at.ticks()).toEqual([false, true, false]);
    await at.submit();
    expect(at.starts[1]?.bots).toEqual([at.scout.source]);
  });

  it("#7102: when a bot already here becomes new it needs both a tick and a fresh agent", async () => {
    const at = await interrupted(
      paid({
        ...both,
        accounts: { models: [], bindings: [{ botId: "pebble", provider: "claude" }] },
      }),
    );
    await at.back();
    at.preview([{ ...at.pebble, before: true, botId: "pebble" }]);
    await at.open();
    await at.toggle("Pebble");
    expect(at.words()).toEqual(["Claude Code"]);
    await at.back();
    at.preview([at.pebble]);
    await at.open();
    expect(at.ticks()).toEqual([false]);
    await at.toggle("Pebble");
    expect(at.waiting()).toBe(true);
    await at.choose("Pebble", "claude");
    await at.submit();
    expect(at.starts[0]).toMatchObject({ bots: [at.pebble.source], agent: "claude" });
  });

  it("#7102: another home, another engine and a fresh sheet each start with their own choices", async () => {
    const at = await interrupted(both);
    await at.toggle("Fern");
    await at.choose("Scout", "claude");
    await at.back();
    await at.open(1);
    expect(at.picks()).toEqual(["codex", "codex", "codex"]);
    await at.toggle("Scout");
    await at.back();
    await at.become(paid({ ...both, connection: { ...OWNER, gatewayId: "engine-2" } }));
    await at.open();
    expect(at.picks()).toEqual(["codex", "codex", "codex"]);
    await at.back();
    await at.become(both);
    await at.open();
    expect(at.picks()).toEqual(["codex", "claude"]);
    await at.back();
    await at.open(1);
    expect(at.ticks()).toEqual([true, false, true]);
    await at.reopen();
    expect(at.picks()).toEqual(["codex", "codex", "codex"]);
  });
});

describe.each(["openclaw", "hermes"] as const)("Check again from %s", (product) => {
  const both = paid({ engineAgents: [row("codex", "ready"), row("claude", "ready")] });

  it("#6481: Check again names the sole matching provider until another is available", async () => {
    const at = await interrupted(paid({ engineAgents: [row("claude", "ready")] }), product);
    await at.submit();
    await at.review();
    const check = () => {
      expect(at.ticks()).toEqual([true, true, false, true]);
      expect(at.picks()).toEqual([]);
      expect(at.words()).toEqual(["Claude Code", "Claude Code", "Claude Code"]);
      expect(at.waiting()).toBe(false);
      expect(at.starts).toHaveLength(1);
    };
    check();
    await at.become(both);
    expect(at.picks()).toEqual(["claude", "claude", "claude"]);
    await at.submit();
    expect(at.starts[1]?.agent).toBe("claude");
    expect(at.starts[1]?.bots).toEqual([at.fern.source, at.scout.source, at.pebble.source]);
  });

  it("#6481: two stops keep only unfinished selections by source until a fresh opening", async () => {
    const at = await interrupted(both, product);
    await at.toggle("Fern");
    await at.choose("Scout", "claude");
    await at.submit();
    expect(at.starts).toHaveLength(1);
    await at.review();
    expect(at.ticks()).toEqual([false, true, false, true]);
    expect(at.picks()).toEqual(["claude", "codex"]);
    expect(at.starts).toHaveLength(1);
    await at.submit();
    expect(at.starts[1]).toMatchObject({
      bots: [at.scout.source, at.pebble.source],
      agent: { [at.scout.source]: "claude", [at.pebble.source]: "codex" },
    });
    await at.review();
    expect(at.ticks()).toEqual([false, true, false, false]);
    expect(at.picks()).toEqual(["claude"]);
    expect(at.starts).toHaveLength(2);
    await at.reopen();
    const [fern, ...others] = at.ticks();
    expect(others).toEqual([true, true, true]);
    // Every bot that is ticked starts on the default again.
    expect(at.picks()).toEqual(at.ticks().flatMap((ticked) => (ticked ? ["codex"] : [])));
    // Fern was left out by hand. New was only absent from the stopped run.
    expect(fern).toBe(false);
  });

  it("#6481: the next press sends the chosen agent even when the source suggests another", async () => {
    const at = await interrupted(both, product);
    await at.choose("Scout", "claude");
    await at.submit();
    await at.review();
    await at.submit();
    expect(at.starts[1]?.agent).toMatchObject({ [at.scout.source]: "claude" });
  });

  it("#6481: a missing agent waits for a new choice even with one alternative", async () => {
    const at = await interrupted(both, product);
    await at.choose("Scout", "claude");
    await at.submit();
    await at.become(paid({ engineAgents: [row("codex", "ready")] }));
    await at.review();
    expect(at.waiting()).toBe(true);
    await at.become(both);
    expect(at.waiting()).toBe(true);
    await at.choose("Willow", "codex");
    expect(at.waiting()).toBe(false);
    await at.submit();
    expect(at.starts[1]?.agent).toBe("codex");
  });
});

it("#6481: a reviewed free model survives a stop but new terms require a fresh choice", async () => {
  const at = await interrupted(free({ ...ON, engineAgents: BESIDE_CLAUDE }));
  await at.choose("Scout", "opencode");
  await at.submit();
  await at.review();
  expect(at.picks()).toEqual(["claude", "opencode", "claude"]);
  expect(at.waiting()).toBe(false);
  await at.become(
    free({
      ...ON,
      engineAgents: BESIDE_CLAUDE,
      accounts: { models: models("free", { note: "New terms" }) },
    }),
  );
  expect(at.waiting()).toBe(true);
  await at.choose("Willow", "opencode");
  await at.submit();
  expect(at.starts[1]?.agent).toMatchObject({
    [at.scout.source]: { agent: "opencode", model: "opencode/demo-free", note: "New terms" },
  });
  await at.become(paid({ engineAgents: BESIDE_CLAUDE }));
  await at.review();
  expect(at.waiting()).toBe(true);
});

it("#6481: a new paid starting model after a stop needs another choice", async () => {
  const at = await interrupted(paid());
  await at.submit();
  const next = paid();
  next.accounts.models[0] = { ...next.accounts.models[0]!, startingModelId: "studio/other" };
  await at.become(next);
  await at.review();
  expect(at.waiting()).toBe(true);
  expect(at.picks()).toEqual(["", "", ""]);
});

it("#6481: a recovery press cannot carry choices to another engine before the next draw", async () => {
  const at = await interrupted(paid());
  await at.submit();
  await at.review();
  at.set(paid({ connection: { ...OWNER, gatewayId: "engine-2" } }));
  await at.submit();
  expect(at.starts).toHaveLength(1);
});

describe.each(["openclaw", "hermes"] as const)("Finish from %s", (product) => {
  const both = paid({ engineAgents: [row("codex", "ready"), row("claude", "ready")] });

  it("#6444: Finish brings the bots that aren't complete, on what was chosen, as a new run", async () => {
    const at = await interrupted(both, product, true);
    await at.choose("Scout", "claude");
    await at.submit();
    expect([at.offers("Finish"), at.offers("Check again")]).toEqual([true, false]);
    await at.finish();
    expect(at.starts[1]).toMatchObject({
      bots: [at.pebble.source, at.scout.source, at.fern.source],
      agent: {
        [at.pebble.source]: "codex",
        [at.scout.source]: "claude",
        [at.fern.source]: "codex",
      },
    });
    // Pebble and Scout are whole now, so the next one leaves them alone.
    await at.finish();
    expect(at.starts).toHaveLength(3);
    expect(at.starts[2]?.bots).toEqual([at.fern.source]);
  });

  it("#6444: Undo after Finish removes only the bot that run made, never one here before it", async () => {
    const at = await interrupted(both, product, true);
    await at.submit();
    await at.finish();
    await at.undo();
    expect(at.undos).toEqual([["2", [at.scout.source]]]);
  });

  it("#6444: the question before Undo says that the bots from before Finish stay", async () => {
    const at = await interrupted(both, product, true);
    await at.submit();
    await at.finish();
    await at.list("Pebble", "Scout");
    expect(await at.undo()).toMatch(
      / over again\. This removes only the bot you just brought over\. The one from before stays\./,
    );
  });

  it("#6444: the question before Undo names no earlier bots without Finish, or once they are gone", async () => {
    const first = await interrupted(both, product, true);
    await first.submit();
    await first.list("Pebble", "Scout");
    expect(await first.undo()).not.toMatch(/just brought over|from before/);
    await act(() => tree?.unmount());

    const later = await interrupted(both, product, true);
    await later.submit();
    await later.finish();
    await later.list("Scout");
    expect(await later.undo()).not.toMatch(/just brought over|from before/);
  });

  it("#6444: Finish starts nothing when an agent chosen for a bot is gone, and lets the person choose", async () => {
    const at = await interrupted(both, product, true);
    await at.choose("Scout", "claude");
    await at.submit();
    at.set(paid({ engineAgents: [row("codex", "ready")] }));
    await at.finish();
    expect(at.starts).toHaveLength(1);
    expect(at.offers("Finish")).toBe(false);
  });

  it("#6444: an engine that can't tell every bot is offered Check again, never Finish", async () => {
    const at = await interrupted(both, product);
    await at.submit();
    expect([at.offers("Finish"), at.offers("Check again")]).toEqual([false, true]);
  });
});

it("#6444: Finish never starts a free model on terms that changed since the press", async () => {
  const at = await interrupted(free({ ...ON, engineAgents: BESIDE_CLAUDE }), "openclaw", true);
  await at.choose("Scout", "opencode");
  await at.submit();
  at.set(
    free({
      ...ON,
      engineAgents: BESIDE_CLAUDE,
      accounts: { models: models("free", { note: "New terms" }) },
    }),
  );
  await at.finish();
  expect(at.starts).toHaveLength(1);
});
