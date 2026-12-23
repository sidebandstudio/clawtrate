// What a bot may do on its engine's Mac, View and control or View only (#4657): the choice on
// Settings › Computer use and in the bot's own settings, the card of a View only bot, the card with
// which it asks for control, and Undo of its own change. How they look is in visual/.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineLine,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { macControlRequest, MAC_LEVEL_WORDS as ENGINE } from "../../engine/src/bots/mac-level.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { MAC_LEVEL_WORDS as W } from "../src/bots/MacLevel.tsx";
import { SettingLine } from "../src/bots/SettingLine.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { macControlWords } from "../src/cards/mac-control-words.ts";
import { ComputerUsePage, computerUseWords } from "../src/settings/ComputerUsePage.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";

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

const OWNER = ["read", "operate", "manage", "owner"];
const bot = (id: string, name: string, more: Partial<Bot> = {}): Bot =>
  ({ id, name, permissions: "ask", canUseMac: false, macLevel: "control", ...more }) as Bot;
const PIP = bot("pip", "Pip", { canUseMac: true });
const JUNE = bot("june", "June");

beforeEach(() => {
  vi.stubGlobal("document", { activeElement: null, getElementById: () => ({}) });
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  vi.unstubAllGlobals();
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** `page` over an engine that keeps what it is sent, and refuses it or never answers where told. */
async function show(
  bots: Bot[],
  page: (state: ClawtrateState, said: string[]) => unknown,
  { scopes = OWNER, refuses = false, holds = false, stops = true } = {},
) {
  let state = {
    ...initialState,
    bots,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "engine-1",
      target: 1,
      connectedAt: 1,
      computer: scopes.includes("owner") ? "this Mac" : "studio",
      scopes,
      canOperate: scopes.includes("operate"),
      canManage: scopes.includes("manage"),
    },
  } as ClawtrateState;
  const said: string[] = [];
  const sent: BridgeCommand[] = [];
  const watchers = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watcher: () => void) => (watchers.add(watcher), () => watchers.delete(watcher)),
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      if (!/^(setBotMacLevel|setBotComputer|undoMacLevel|stopMac)$/u.test(command.type))
        return new Promise(() => {});
      sent.push(command);
      if (holds) return new Promise(() => {});
      return refuses ? Promise.reject(new Error("refused")) : Promise.resolve(stops);
    },
  } as unknown as ClawtrateBridge;
  const drawn = () =>
    createElement(BridgeProvider, { bridge, children: page(state, said) as never });
  await act(() => void (tree = create(drawn())));
  const find = (test: (node: Instance) => boolean) => tree!.root.findAll(test);
  /** The buttons of `name`'s choice; none where it isn't offered. */
  const choice = (name: string) =>
    find((node) => String(node.props["aria-label"]).startsWith(`What ${name} may do on`))
      .filter((node) => typeof node.type === "string")
      .flatMap((node) => node.findAll((each) => each.type === "button"));
  return {
    sent,
    said,
    find,
    choice,
    chosen: (name: string) =>
      choice(name)
        .filter(
          (node) => node.props["aria-checked"] === true || node.props["aria-pressed"] === true,
        )
        .map(textOf),
    text: () => textOf(tree!.root),
    press: (button: Instance | undefined) =>
      act(async () => {
        (button!.props.onClick as () => void)();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }),
    /** What the engine says of its bots next. */
    now: (next: Bot[], more: Partial<ClawtrateState> = {}) =>
      act(() => {
        state = { ...state, bots: next, ...more };
        for (const watcher of watchers) watcher();
      }),
  };
}

const page = (_: ClawtrateState, said: string[]) =>
  createElement(ComputerUsePage, { announce: (text: string) => said.push(text) });
const count = (text: string, words: string) => text.split(words).length - 1;
const row = (shown: Awaited<ReturnType<typeof show>>, id: string) =>
  shown.find((node) => node.props["data-testid"] === `computer-use-${id}-switch`)[0]!;

describe("#4657: Settings › Computer use's choice", () => {
  it("#4657: each bot has the two words beside its switch, with the one it has chosen", async () => {
    const shown = await show([PIP, bot("june", "June", { macLevel: "view" })], page);
    for (const name of ["Pip", "June"])
      expect(shown.choice(name).map(textOf)).toEqual(["View and control", "View only"]);
    expect(shown.chosen("Pip")).toEqual(["View and control"]);
    expect(shown.chosen("June")).toEqual(["View only"]);
    // The row's own words stay what the switch means.
    expect(shown.text()).toContain(computerUseWords.asks);
    expect(shown.text()).toContain(computerUseWords.allowed);
  });

  it("#4657: the sentence on commands is there once, and only while a bot is on View only", async () => {
    const none = await show([PIP, JUNE], page);
    expect(none.text()).not.toContain(W.note("this Mac"));
    await none.now([
      { ...PIP, macLevel: "view" },
      { ...JUNE, macLevel: "view" },
    ]);
    expect(count(none.text(), W.note("this Mac"))).toBe(1);
  });

  it("#4657: an engine that names no level gets no choice, and its switches stay", async () => {
    const { macLevel: _, ...older } = PIP;
    const shown = await show([older as Bot], page);
    expect(shown.choice("Pip")).toEqual([]);
    expect(row(shown, "pip").props["aria-checked"]).toBe(true);
    expect(shown.text()).not.toContain("View only");
  });

  it("#4657: a press is one write of what was pressed, and the one chosen already writes nothing", async () => {
    const shown = await show([PIP, JUNE], page);
    await shown.press(shown.choice("Pip")[0]);
    expect(shown.sent).toEqual([]);
    await shown.press(shown.choice("Pip")[1]);
    expect(shown.sent).toEqual([
      {
        type: "setBotMacLevel",
        botId: "pip",
        level: "view",
        stamp: { gatewayId: "engine-1", target: 1 },
      },
    ]);
    expect(shown.said).toEqual(["View only"]);
  });

  it("#4657: a refused press says so in the row and aloud, and the choice can still be pressed", async () => {
    const shown = await show([PIP], page, { refuses: true });
    await shown.press(shown.choice("Pip")[1]);
    expect(shown.said).toEqual([W.failed]);
    expect(count(shown.text(), W.failed)).toBe(1);
    expect(shown.chosen("Pip")).toEqual(["View and control"]);
    for (const button of shown.choice("Pip")) expect(button.props.disabled).not.toBe(true);
    await shown.press(shown.choice("Pip")[1]);
    expect(shown.sent).toHaveLength(2);
  });

  it("#4657: up for a bot that had a yes, its row says once that it asks again, until it has a new one", async () => {
    const seeing = { ...PIP, macLevel: "view" } as const;
    const shown = await show([seeing, { ...JUNE, macLevel: "view" }], page);
    await shown.press(shown.choice("Pip")[0]);
    await shown.now([
      { ...PIP, canUseMac: false },
      { ...JUNE, macLevel: "view" },
    ]);
    expect(row(shown, "pip").props["aria-checked"]).toBe(false);
    expect(count(shown.text(), W.asksAgain("this Mac"))).toBe(1);
    expect(shown.said).toEqual([`View and control. ${W.asksAgain("this Mac")}`]);
    // A bot that had no yes loses none.
    await shown.press(shown.choice("June")[0]);
    await shown.now([{ ...PIP, canUseMac: false }, JUNE]);
    expect(count(shown.text(), W.asksAgain("this Mac"))).toBe(1);
    await shown.now([PIP, JUNE]);
    expect(shown.text()).not.toContain(W.asksAgain("this Mac"));
  });

  it("#4657: a device that may not change it reads the level and has no choice", async () => {
    const seeing = { ...PIP, macLevel: "view" } as const;
    const shown = await show([seeing, JUNE], page, { scopes: ["read", "operate"] });
    expect(shown.choice("Pip")).toEqual([]);
    expect(shown.find((node) => node.props.role === "switch")).toEqual([]);
    const [pip] = shown.find((node) => node.props["data-testid"] === "computer-use-pip");
    expect(textOf(pip!)).toContain("View only");
  });
});

describe("#4657: the choice in a bot's own settings", () => {
  const settings = (state: ClawtrateState, said: string[]) =>
    createElement(BotSettingsWithUsage, {
      bot: state.bots[0]!,
      accounts: state.accounts,
      bots: state.bots,
      tasks: [],
      transcripts: {},
      connection: state.connection,
      visible: true,
      announce: (text: string) => void said.push(text),
      task: null,
    });
  /** The bot on the engine's Codex subscription, as its client folds it: its permissions show then. */
  const SHELL = {
    sequence: 1,
    tasks: [],
    bots: [{ id: "pip", name: "Pip", agent: "codex", subscription: "codex", status: "ready" }],
    subscriptions: [{ id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null }],
    agents: [{ agent: "codex", state: "ready" }],
  } as unknown as Parameters<typeof foldAccounts>[1];
  const drawn = (more: Partial<Bot>, options = {}) =>
    show(
      [{ ...PIP, ...more } as Bot],
      (state, said) => {
        const reading = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
        return settings(
          { ...state, accounts: foldAccounts(state, SHELL, reading, 1).accounts },
          said,
        );
      },
      options,
    );

  it("#4657: it is under the Mac switch with the same words, and the sentence only on View only", async () => {
    const control = await drawn({});
    expect(control.choice("Pip").map(textOf)).toEqual(["View and control", "View only"]);
    expect(control.text()).not.toContain(W.note("this Mac"));
    await act(() => tree!.unmount());
    const seeing = await drawn({ macLevel: "view" });
    expect(seeing.chosen("Pip")).toEqual(["View only"]);
    expect(count(seeing.text(), W.note("this Mac"))).toBe(1);
  });

  it("#4657: a press makes the same write, and a refusal is said there", async () => {
    const shown = await drawn({}, { refuses: true });
    await shown.press(shown.choice("Pip")[1]);
    expect(shown.sent).toMatchObject([{ type: "setBotMacLevel", botId: "pip", level: "view" }]);
    expect(shown.text()).toContain(W.failed);
    expect(shown.said).toEqual([W.failed]);
  });

  it("#4657: an engine that names no level gets no choice there", async () => {
    const shown = await drawn({ macLevel: undefined as never });
    expect(shown.choice("Pip")).toEqual([]);
    expect(shown.find((node) => node.props["data-testid"] === "bot-computer").length).not.toBe(0);
  });
});

/** The card of `asked` on a connection with `scopes`. */
async function card(asked: AgentRequest, scopes = OWNER) {
  const decided: unknown[] = [];
  const env = {
    taskKey: "task-1",
    bot: { id: "ada", name: "Ada" },
    bots: [{ id: "ada", name: "Ada" }],
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      computer: scopes.includes("owner") ? "this Mac" : "studio",
      scopes,
      canApprove: scopes.includes("operate"),
      canManage: scopes.includes("manage"),
    },
    connected: true,
    runOf: () => undefined,
    invoke: async (command: { decision?: unknown }) => void decided.push(command.decision),
  } as unknown as CardEnv;
  await act(() => {
    tree = create(
      createElement(
        CardEnvContext.Provider,
        { value: env },
        createElement(ApprovalCardView, { card: approvalCard(asked, "ada"), domId: "card" }),
      ),
    );
  });
  // The Mac's card marks no decision on its buttons; the details' are not answers.
  const buttons = tree!.root.findAll(
    (node) =>
      node.type === "button" && ("data-decision" in node.props || /llow/u.test(textOf(node))),
  );
  return {
    text: textOf(tree!.root),
    buttons: buttons.map(textOf),
    decided,
    press: (words: string) =>
      act(() => (buttons.find((node) => textOf(node) === words)!.props.onClick as () => void)()),
  };
}
const request = (more: Partial<AgentRequest>): AgentRequest => ({
  id: "r1",
  turnId: "t1",
  taskId: "task-1",
  kind: "approval",
  prompt: "Ada wants to see this Mac",
  options: [
    { id: "allow_once", label: "Allow for this task" },
    { id: "always_allow", label: "Always allow" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  action: { kind: "access", computer: "consent", macLevel: "view" },
  ...more,
});

describe("#4657: the card of a View only bot", () => {
  it("#4657: it asks to see the Mac, with the buttons it had, and says nothing of using or controlling it", async () => {
    const shown = await card(request({}));
    expect(shown.text).toContain("Ada wants to see this Mac");
    expect(shown.buttons).toEqual(["Allow for this task", "Always allow"]);
    expect(shown.text).not.toMatch(/\b(?:use|control|click|type)\b/u);
  });

  it.each([
    ["allow_once", "View only Mac access allowed for this task"],
    ["always_allow", "View only Mac access allowed"],
  ])("#4657: settled with %s it says what was allowed: looking", async (optionId, words) => {
    const action = { ...request({}).action!, macAccess: "granted" } as const;
    const shown = await card(request({ status: "answered", answer: { optionId }, action }));
    expect(shown.text).toContain(words);
    expect(shown.text).not.toMatch(/\b(?:use|control)\b/u);
  });
});

describe("#4657: the card with which a View only bot asks for control", () => {
  const { requestId: id, ...made } = macControlRequest("t1", "r1", "Ada");
  const asked = (more: Partial<AgentRequest> = {}) =>
    request({ ...(made as unknown as Partial<AgentRequest>), id, ...more });

  it("#4657: it says what control is and that the bot asks again, with Allow and Don't allow", async () => {
    const shown = await card(asked());
    const { title, line } = macControlWords("Ada");
    expect(shown.text).toContain(title);
    expect(shown.text).toContain(line);
    // An older app shows the engine's words: the same ones.
    expect(`${title} ${line}`).toBe(ENGINE.prompt("Ada"));
    expect(shown.buttons).toEqual(["Allow", "Don't allow"]);
    await shown.press("Allow");
    expect(shown.decided).toEqual(["allow-once"]);
  });

  it("#4657: a device that may not change Mac access can only decline, and reads who may", async () => {
    const shown = await card(asked(), ["read", "operate", "manage"]);
    expect(shown.buttons).toEqual(["Don't allow"]);
    expect(shown.text).toContain(macControlWords("Ada").notHere);
  });

  it.each([
    [
      "Allowed",
      "Ada may control this Mac, once you allow its next use.",
      { status: "answered", answer: { optionId: "give_control" } },
      "given",
    ],
    [
      "Denied",
      "Ada stayed on View only.",
      { status: "answered", answer: { optionId: "decline" } },
      "asked",
    ],
    ["Closed", "This card changed nothing.", { status: "closed" }, "asked"],
    // Answered yes, and the engine gave nothing for it.
    [
      "Closed",
      "This card changed nothing.",
      { status: "answered", answer: { optionId: "give_control" } },
      "asked",
    ],
  ] as const)("#4657: settled as %s it says: %s", async (tag, says, more, macControl) => {
    const shown = await card(asked({ ...more, action: { kind: "access", macControl } }));
    expect(shown.text.startsWith(tag)).toBe(true);
    expect(shown.text).toContain(says);
    expect(shown.buttons).toEqual([]);
  });
});

describe("#4657: the line of a bot's own change to View only", () => {
  const line: EngineLine = { kind: "mac-view-only", botId: "pip", changeId: "c1", undone: false };
  const drawn = (scopes: string[]) =>
    show([PIP], () => createElement(SettingLine, { line, bot: "Pip" }), {
      scopes,
      holds: true,
    });
  const undo = (shown: Awaited<ReturnType<typeof show>>) =>
    shown.find((node) => node.type === "button")[0];

  it("#4657: Undo sends its own call, and only once", async () => {
    const shown = await drawn(OWNER);
    expect(shown.text()).toContain("Pip changed itself to View only in Computer use.");
    await shown.press(undo(shown));
    expect(shown.sent).toMatchObject([{ type: "undoMacLevel", botId: "pip", changeId: "c1" }]);
    expect(shown.text()).toContain("Putting back View and control for Pip…");
    expect(undo(shown)).toBeUndefined();
  });

  it("#4657: a device that may not change Mac access has no Undo on it", async () => {
    expect(undo(await drawn(["read", "operate", "manage"]))).toBeUndefined();
  });
});

describe("#4657: the session that runs, on Settings › Computer use", () => {
  const task = (more: Partial<Task> = {}): Task =>
    ({ key: "t1", title: "Garden plan", usesMac: true, ...more }) as Task;
  const NONE = { tasksByBot: {} };
  const by = (id: string, more: Partial<Task> = {}) => ({ tasksByBot: { [id]: [task(more)] } });
  /** The page as `more` says of the session, and what Watch was pressed for. */
  async function session(
    more: Partial<ClawtrateState>,
    options: Parameters<typeof show>[2] = {},
    bots = [PIP, JUNE],
  ) {
    const watched: string[][] = [];
    const shown = await show(
      bots,
      (_, said) =>
        createElement(ComputerUsePage, {
          announce: (text: string) => said.push(text),
          onWatch: (...pressed: string[]) => watched.push(pressed),
        }),
      options,
    );
    await shown.now(bots, more);
    const running = () =>
      shown.find((node) => node.props["data-testid"] === "computer-use-running")[0];
    return {
      ...shown,
      watched,
      running,
      words: () => (running() ? textOf(running()!) : null),
      button: (name: string) =>
        running()?.findAll((node) => node.type === "button" && textOf(node) === name)[0],
    };
  }

  it("#4657: says which bot uses this Mac with its chat's title, or that it views it on View only", async () => {
    const shown = await session(by("pip"));
    expect(shown.words()).toBe("Pip is using this MacGarden planWatchStop");
    await shown.now([{ ...PIP, macLevel: "view" }, JUNE]);
    expect(shown.words()).toBe("Pip is viewing this MacGarden planWatchStop");
    // It stands first in its group, above how a session is watched.
    const rows = shown
      .find((node) => /^computer-use-(running|session)$/u.test(String(node.props["data-testid"])))
      .map((node) => node.props["data-testid"]);
    expect(rows).toEqual(["computer-use-running", "computer-use-session"]);
  });

  it("#4657: while the bot waits for the person at the Mac, the line says so instead", async () => {
    const shown = await session(by("pip", { personAtMac: true }));
    expect(shown.words()).toContain("Waiting while you use the Mac");
    expect(shown.words()).not.toContain("Garden plan");
    await shown.now([PIP, JUNE], by("pip"));
    expect(shown.words()).toContain("Garden plan");
  });

  it("#4657: with no session there is no row and no words about one", async () => {
    const shown = await session(NONE);
    expect(shown.running()).toBeUndefined();
    const before = shown.text();
    await shown.now([PIP, JUNE], by("pip"));
    expect(shown.running()).toBeDefined();
    await shown.now([PIP, JUNE], NONE);
    expect(shown.text()).toBe(before);
  });

  it("#4657: an added Mac's page has no row, nor has one whose engine doesn't answer", async () => {
    for (const change of [
      { otherComputer: { current: true } },
      { status: "reconnecting" },
    ] as unknown as Partial<ClawtrateState["connection"]>[]) {
      const shown = await session(by("pip"));
      const connection = {
        ...initialState.connection,
        status: "connected",
        engine: true,
        gatewayId: "engine-1",
        target: 1,
        connectedAt: 1,
        computer: "this Mac",
        scopes: OWNER,
        ...change,
      } as ClawtrateState["connection"];
      await shown.now([PIP, JUNE], { connection });
      expect(shown.running()).toBeUndefined();
      expect(shown.text()).not.toContain("is using");
      await act(() => tree!.unmount());
      tree = null;
    }
  });

  it("#4657: Watch opens the chat of the bot that has the Mac, and changes nothing", async () => {
    const shown = await session(by("june"));
    await shown.press(shown.button("Watch"));
    expect(shown.watched).toEqual([["june", "t1"]]);
    expect(shown.sent).toEqual([]);
  });

  it("#4657: Stop is one write for the chat in the row, asks nothing, and says once it stopped", async () => {
    const shown = await session(by("pip"));
    await shown.press(shown.button("Stop"));
    expect(shown.sent).toEqual([
      { type: "stopMac", key: "t1", stamp: { gatewayId: "engine-1", target: 1 } },
    ]);
    expect(shown.said).toEqual(["Computer use stopped."]);
  });

  it("#4657: Stop pressed as another bot takes the Mac says nothing was stopped by saying nothing", async () => {
    const shown = await session(by("pip"), { stops: false });
    await shown.press(shown.button("Stop"));
    expect(shown.sent).toHaveLength(1);
    expect(shown.said).toEqual([]);
    expect(shown.words()).toContain("Garden plan");
  });

  it("#4657: a second press while it stops writes nothing more", async () => {
    const shown = await session(by("pip"), { holds: true });
    await shown.press(shown.button("Stop"));
    await shown.press(shown.button("Stop"));
    expect(shown.sent).toHaveLength(1);
    expect(shown.button("Stop")!.props.disabled).not.toBe(true);
  });

  it("#4657: a Stop that didn't go through says so in the row and aloud, and can be pressed again", async () => {
    const shown = await session(by("pip"), { refuses: true });
    await shown.press(shown.button("Stop"));
    expect(shown.said).toEqual(["Couldn’t stop computer use."]);
    expect(shown.words()).toContain("Couldn’t stop computer use.");
    await shown.press(shown.button("Stop"));
    expect(shown.sent).toHaveLength(2);
    // The next session has nothing of it.
    await shown.now([PIP, JUNE], by("june", { key: "t2" }));
    expect(shown.words()).toBe("June is using this MacGarden planWatchStop");
  });

  it("#4657: a device that may only watch has Watch and no Stop", async () => {
    const shown = await session(by("pip"), { scopes: ["read", "operate", "manage"] });
    expect(shown.button("Watch")).toBeDefined();
    expect(shown.button("Stop")).toBeUndefined();
  });
});
