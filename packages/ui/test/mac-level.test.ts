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
import { FAULT_UNKNOWN } from "@clawtrate/engine/wire";
import { createRequire } from "node:module";
import { createElement, type ContextType, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SUCH_DECISION, TASK_COMMANDS } from "../../engine-client/src/commands/tasks.ts";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { Viewer } from "../../engine-client/src/session.ts";
import { macControlRequest, MAC_LEVEL_WORDS as ENGINE } from "../../engine/src/bots/mac-level.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { AllowedSection } from "../src/bots/AllowedSection.tsx";
import { MAC_CHANGE_WORDS } from "../src/bots/mac-change.ts";
import { MAC_LEVEL_WORDS as W } from "../src/bots/MacLevel.tsx";
import { SettingLine } from "../src/bots/SettingLine.tsx";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { macControlWords } from "../src/cards/mac-control-words.ts";
import { OpenSettings } from "../src/settings-close.ts";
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
  page: (state: ClawtrateState, said: string[]) => ReactNode,
  {
    scopes = OWNER,
    refuses = false,
    loses = false,
    unsure = false,
    holds = false,
    stops = true,
    tasks = [] as Task[],
    tells = true,
  } = {},
) {
  let state = {
    ...initialState,
    bots,
    tasksByBot: Object.fromEntries(
      bots.map(({ id }) => [id, tasks.filter((each) => each.botId === id)]),
    ),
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
      macTaskAccess: tells && scopes.includes("manage"),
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
      if (!/^(setBotMacLevel|setBotComputer|undoMacLevel|stopMac|endTaskMac)$/u.test(command.type))
        return new Promise(() => {});
      sent.push(command);
      if (holds) return new Promise(() => {});
      if (unsure) return Promise.reject(new Error(FAULT_UNKNOWN));
      // As the desktop app passes on an answer lost with its connection.
      if (loses)
        return Promise.reject(
          new Error(
            "Error invoking remote method 'clawtrate:command': OutcomeUnknownError: The engine didn't confirm it.",
          ),
        );
      return refuses ? Promise.reject(new Error("refused")) : Promise.resolve(stops);
    },
  } as unknown as ClawtrateBridge;
  // As in the work panel, the bot passed to Settings comes from the same read as the connection.
  function Page() {
    return page(useClawtrateState(), said);
  }
  await act(
    () =>
      void (tree = create(
        createElement(BridgeProvider, { bridge, children: createElement(Page) }),
      )),
  );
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

/** The engine is back on a new connection, its bots read there; `engine` is another one. */
const back = (engine = "engine-1"): Partial<ClawtrateState> => {
  const read = { gatewayId: engine, target: 1, connectedAt: 2 };
  return {
    connection: {
      ...initialState.connection,
      ...{ ...read, status: "connected", engine: true, computer: "this Mac", scopes: OWNER },
      ...{ canOperate: true, canManage: true, macTaskAccess: true },
    },
    discovery: { ...initialState.discovery, status: "ready", botsRead: read, tasksRead: read },
  };
};
const away = (): Partial<ClawtrateState> => {
  const { connection } = back();
  return { connection: { ...connection!, status: "reconnecting", connectedAt: 1 } };
};
const UNSURE = MAC_CHANGE_WORDS.unsure("this Mac");

describe("#7303: a change of Mac access whose answer was lost", () => {
  const OFF = { ...PIP, canUseMac: false };
  const LOOKS = { ...PIP, macLevel: "view" } as const;

  it("#8080: a Mac that replies without confirming access gives the same advice as a lost reply", async () => {
    const shown = await show([OFF], page, { unsure: true });
    await shown.press(row(shown, "pip"));
    expect(UNSURE).toBe(
      "Clawtrate couldn’t confirm the change on this Mac. Check Mac access before trying again.",
    );
    expect(shown.text()).toContain(UNSURE);
    expect(shown.said).toEqual([UNSURE]);
    expect(row(shown, "pip").props["aria-checked"]).toBe(false);
    await shown.now([PIP]);
    expect(shown.text()).not.toContain(UNSURE);
    expect(shown.said).toEqual([UNSURE, "Mac access on"]);
  });

  it("#7303: it is said to be uncertain, and where to look, until the engine is read again", async () => {
    const shown = await show([OFF], page, { loses: true });
    await shown.press(row(shown, "pip"));
    await shown.now([OFF], away());
    expect(count(shown.text(), UNSURE)).toBe(1);
    expect(shown.text()).not.toContain(W.failed);
    expect(shown.said).toEqual([UNSURE]);
    // The switch shows what the engine last said, and guesses nothing.
    expect(row(shown, "pip").props["aria-checked"]).toBe(false);
    // Connected, with the bots not read there yet, it is no more certain.
    await shown.now([OFF], { ...back(), discovery: initialState.discovery });
    expect(count(shown.text(), UNSURE)).toBe(1);
  });

  it("#7303: read again, one that was made shows with no sentence, and is said as made", async () => {
    const turned = await show([OFF], page, { loses: true });
    await turned.press(row(turned, "pip"));
    await turned.now([PIP], back());
    expect(row(turned, "pip").props["aria-checked"]).toBe(true);
    expect(turned.text()).not.toContain(UNSURE);
    expect(turned.text()).not.toContain(W.failed);
    expect(turned.said).toEqual([UNSURE, "Mac access on"]);
    await act(() => tree!.unmount());
    const chosen = await show([PIP], page, { loses: true });
    await chosen.press(chosen.choice("Pip")[1]);
    await chosen.now([LOOKS], back());
    expect(chosen.chosen("Pip")).toEqual(["View only"]);
    expect(chosen.text()).not.toContain(UNSURE);
    expect(chosen.said).toEqual([UNSURE, "View only"]);
  });

  it("#7303: one the engine told of before its answer was lost is so at once", async () => {
    const shown = await show([OFF], page, { loses: true });
    await shown.press(row(shown, "pip"));
    await shown.now([PIP], away());
    expect(shown.text()).not.toContain(UNSURE);
    expect(shown.said).toEqual([UNSURE, "Mac access on"]);
  });

  it("#7303: read again, one that wasn't made says so, until the access is another", async () => {
    const shown = await show([PIP], page, { loses: true });
    await shown.press(shown.choice("Pip")[1]);
    await shown.now([PIP], back());
    expect(count(shown.text(), W.failed)).toBe(1);
    expect(shown.text()).not.toContain(UNSURE);
    expect(shown.said).toEqual([UNSURE, W.failed]);
    await shown.now([LOOKS]);
    expect(shown.text()).not.toContain(W.failed);
  });

  it("#7303: another engine's bot of the same id says nothing of it", async () => {
    const shown = await show([OFF], page, { loses: true });
    await shown.press(row(shown, "pip"));
    await shown.now([PIP], back("engine-2"));
    expect(shown.text()).not.toContain(UNSURE);
    expect(shown.text()).not.toContain(W.failed);
    expect(shown.said).toEqual([UNSURE]);
  });

  it("#7303: a refusal stays with its own engine, also one that was uncertain first", async () => {
    const refused = await show([OFF], page, { refuses: true });
    await refused.press(row(refused, "pip"));
    expect(count(refused.text(), W.failed)).toBe(1);
    // A bot of the same id and the same access, on another Mac.
    await refused.now([OFF], back("engine-2"));
    expect(refused.text()).not.toContain(W.failed);
    await refused.now([OFF], back());
    expect(refused.text()).not.toContain(W.failed);
    await act(() => tree!.unmount());

    const lost = await show([OFF], page, { loses: true });
    await lost.press(row(lost, "pip"));
    await lost.now([OFF], back());
    expect(count(lost.text(), W.failed)).toBe(1);
    await lost.now([OFF], back("engine-2"));
    expect(lost.text()).not.toContain(W.failed);
    expect(lost.said).toEqual([UNSURE, W.failed]);
  });

  /** June, who asks everywhere but in one task, with Remove for that one pressed. */
  async function removed(how: { loses?: boolean; refuses?: boolean }) {
    const task = (more: Partial<Task> = {}) =>
      ({ key: "beds", botId: "june", title: "Beds", createdAt: 1, ...more }) as Task;
    const tasks = (more?: Partial<Task>) => ({ tasksByBot: { june: [task(more)] } });
    const HAS = { mayUseMac: true } as const;
    const shown = await show([JUNE], page, how);
    const before = back();
    const at = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
    await shown.now([JUNE], {
      ...tasks(HAS),
      connection: { ...before.connection!, ...at },
      discovery: { ...before.discovery!, botsRead: at, tasksRead: at },
    });
    const listed = () =>
      shown.find((node) => node.props["data-testid"] === "computer-use-task-beds").length > 0;
    const [remove] = shown.find(
      (node) =>
        node.type === "button" && String(node.props["aria-label"]).startsWith("Remove access from"),
    );
    await shown.press(remove);
    return { ...shown, listed, tasks, HAS };
  }

  it("#7303: a task's yes whose removal got no answer is said to be gone once the tasks are read again", async () => {
    const at = await removed({ loses: true });
    expect(at.said).toEqual([UNSURE]);
    expect(count(at.text(), UNSURE)).toBe(1);
    await at.now([JUNE], { ...at.tasks(), ...back() });
    expect(at.listed()).toBe(false);
    expect(at.said).toEqual([UNSURE, computerUseWords.removed]);
  });

  it("#7303: it is said to have failed while the task still has its yes, also once the bot may use the Mac in all its tasks", async () => {
    const still = await removed({ loses: true });
    await still.now([JUNE], { ...still.tasks(still.HAS), ...back() });
    expect(count(still.text(), W.failed)).toBe(1);
    expect(still.said).toEqual([UNSURE, W.failed]);
    await act(() => tree!.unmount());

    // Its row goes with the bot's own yes, which removed nothing.
    const all = await removed({ loses: true });
    await all.now([{ ...JUNE, canUseMac: true }], { ...all.tasks(all.HAS), ...back() });
    expect(all.listed()).toBe(false);
    expect(all.said).toEqual([UNSURE, W.failed]);
  });

  it("#7303: another engine's task of the same key says nothing of a removal, refused or uncertain", async () => {
    for (const how of [{ loses: true }, { refuses: true }]) {
      const at = await removed(how);
      const said = [...at.said];
      await at.now([JUNE], { ...at.tasks(at.HAS), ...back("engine-2") });
      expect(at.listed()).toBe(true);
      expect(at.text()).not.toContain(UNSURE);
      expect(at.text()).not.toContain(W.failed);
      await at.now([JUNE], { ...at.tasks(), ...back("engine-2") });
      expect(at.said).toEqual(said);
      await act(() => tree!.unmount());
    }
  });

  it("#7303: a refusal is still one at once, and goes with a change made elsewhere", async () => {
    const shown = await show([OFF], page, { refuses: true });
    await shown.press(row(shown, "pip"));
    expect(shown.said).toEqual([W.failed]);
    await shown.now([PIP]);
    expect(shown.text()).not.toContain(W.failed);
  });

  it("#7303: Allowed without asking says it the same way, and the bot goes once it is so", async () => {
    const allowed = (state: ClawtrateState, said: string[]) =>
      createElement(AllowedSection, {
        ...{ bots: state.bots, onClose: () => {}, announce: (text: string) => said.push(text) },
      });
    const Page = ({ said }: { said: string[] }) => allowed(useClawtrateState(), said);
    const shown = await show([PIP], (_, said) => createElement(Page, { said }), { loses: true });
    const [remove] = shown.find(
      (node) =>
        node.type === "button" && String(node.props["aria-label"]).startsWith("Remove from Pip"),
    );
    await shown.press(remove);
    expect(count(shown.text(), UNSURE)).toBe(1);
    // It is announced, so the line itself isn't read out as well.
    expect(tree!.root.findAll((node) => node.props.role === "alert")).toEqual([]);
    await shown.now([OFF], back());
    expect(shown.text()).not.toContain("Pip");
    expect(shown.said).toEqual([UNSURE, "Mac access off"]);
  });
});

describe("#4657: the choice in a bot's own settings", () => {
  /** What opens Settings from the chat, where a test has one. */
  let settingsOpener: ContextType<typeof OpenSettings> = null;
  afterEach(() => void (settingsOpener = null));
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
        return createElement(OpenSettings.Provider, {
          value: settingsOpener,
          children: settings(
            { ...state, accounts: foldAccounts(state, SHELL, reading, 1).accounts },
            said,
          ),
        });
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

  describe("#7046: a task with a yes of its own to this Mac, while the switch is off", () => {
    const opened: unknown[][] = [];
    beforeEach(() => void (opened.length = 0));
    const task = (key: string, more: Partial<Task> = { mayUseMac: true }) =>
      ({ key, botId: "pip", title: key, ...more }) as Task;
    const settledMac = [{ key: "Old", title: "Old", createdAt: 1_000 }];
    const off = (more: Partial<Bot>, options = {}) => drawn({ canUseMac: false, ...more }, options);
    const line = (shown: Awaited<ReturnType<typeof off>>) =>
      shown
        .find((node) => node.props["data-testid"] === "bot-computer-line")
        .filter((node) => typeof node.type === "string")
        .map(textOf);
    const way = (shown: Awaited<ReturnType<typeof off>>) =>
      shown.find((node) => node.type === "button" && node.props["data-bs"] === "mac-tasks");

    it("#7046: the bot's settings say so in Computer use's words, also of a settled one, with the way to the list", async () => {
      settingsOpener = (...given) => void opened.push(given);
      const one = await off({}, { tasks: [task("Trip"), task("Plan", {})] });
      expect(line(one)).toEqual(["Asks, except in 1 task"]);
      expect(way(one).map(textOf)).toEqual(["Tasks allowed without asking"]);
      await one.press(way(one)[0]);
      expect(opened).toEqual([["computer-use", false, "computer-use-tasks"]]);
      expect(one.sent).toEqual([]);
      await act(() => tree!.unmount());
      expect(line(await off({ settledMac }, { tasks: [task("Trip")] }))).toEqual([
        "Asks, except in 2 tasks",
      ]);
    });

    it("#7046: with none, or with the switch on, there is no exception and no way to one", async () => {
      settingsOpener = (...given) => void opened.push(given);
      const none = await off({}, { tasks: [task("Plan", {})] });
      expect(line(none)).toEqual(["Ask every time"]);
      expect(way(none)).toEqual([]);
      await act(() => tree!.unmount());
      const on = await drawn({ settledMac }, { tasks: [task("Trip")] });
      expect(way(on)).toEqual([]);
    });

    it("#7453: with the switch on, it says that the bot doesn't ask", async () => {
      const on = await drawn({}, { tasks: [task("Trip")] });
      expect(line(on)).toEqual(["Allowed without asking"]);
    });

    it("#7046: an engine that says nothing of tasks leaves the switch without a line, as before", async () => {
      settingsOpener = (...given) => void opened.push(given);
      const untold = await off({}, { tells: false });
      expect(line(untold)).toEqual([]);
      expect(way(untold)).toEqual([]);
    });
  });

  it("#7303: an answer lost there says it isn't certain, on the switch and on the choice", async () => {
    const shown = await drawn({}, { loses: true });
    await shown.press(shown.choice("Pip")[1]);
    expect(count(shown.text(), UNSURE)).toBe(1);
    const [turn] = shown.find((node) => node.props["data-testid"] === "bot-computer-switch");
    await shown.press(turn);
    expect(count(shown.text(), UNSURE)).toBe(1);
    expect(shown.text()).not.toContain(W.failed);
    await shown.now([{ ...PIP, canUseMac: false }], back());
    expect(
      shown.find((node) => node.props["data-testid"] === "bot-computer-switch")[0]!.props[
        "aria-checked"
      ],
    ).toBe(false);
    expect(shown.text()).not.toContain(UNSURE);
    expect(shown.said).toEqual([UNSURE, UNSURE, "Mac access off"]);
  });

  it("#4657: an engine that names no level gets no choice there", async () => {
    const shown = await drawn({ macLevel: undefined as never });
    expect(shown.choice("Pip")).toEqual([]);
    expect(shown.find((node) => node.props["data-testid"] === "bot-computer").length).not.toBe(0);
  });
});

/** The card of `asked` on a connection with `scopes`; `more` is what its chat says of itself. */
async function card(
  asked: AgentRequest,
  scopes = OWNER,
  sharesMac = false,
  more: Partial<CardEnv> = {},
  opened?: Promise<void>,
) {
  const decisions: Extract<BridgeCommand, { type: "resolveApproval" }>[] = [];
  const levels: BridgeCommand[] = [];
  const env = {
    taskKey: "task-1",
    bot: { id: "ada", name: "Ada" },
    bots: [{ id: "ada", name: "Ada" }],
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      gatewayId: "engine-1",
      computer: scopes.includes("owner") ? "this Mac" : "studio",
      scopes,
      canApprove: scopes.includes("operate"),
      canManage: scopes.includes("manage"),
      ...(sharesMac && { macComputer: true }),
    },
    connected: true,
    runOf: () => undefined,
    invoke: async (command: BridgeCommand) => {
      (command.type === "resolveApproval" ? decisions : levels).push(command as never);
      return opened;
    },
    ...more,
  } as unknown as CardEnv;
  const bridge = {
    getState: () => ({ ...initialState, connection: env.connection }),
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(
          CardEnvContext.Provider,
          { value: env },
          createElement(ApprovalCardView, { card: approvalCard(asked, "ada"), domId: "card" }),
        ) as never,
      }),
    );
  });
  // The Mac's card marks no decision on its buttons; the details' are not answers.
  const buttons = tree!.root.findAll(
    (node) =>
      node.type === "button" &&
      ("data-decision" in node.props || /llow|^View only$/u.test(textOf(node))),
  );
  const notes = tree!.root.findAll((node) => node.type === "p" && node.props.role === "note");
  const summary = (node: Instance) =>
    node.type === "p" && String(node.props.className).startsWith("request-summary");
  return {
    text: textOf(tree!.root),
    /** What stands on the card, and what its "i" opens. */
    lines: tree!.root.findAll(summary).map(textOf),
    note: notes.map(textOf).join(" "),
    levels,
    alerts: () => tree!.root.findAll((node) => node.props.role === "alert").map(textOf),
    buttons: buttons.map(textOf),
    filled: buttons.filter((node) => node.props["data-variant"] === "primary").map(textOf),
    decisions,
    press: (words: string) =>
      act(async () =>
        (buttons.find((node) => textOf(node) === words)!.props.onClick as () => void)(),
      ),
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

const oneRun = [
  { id: "allow_once", label: "Allow" },
  { id: "decline", label: "Don't allow" },
];

it.each([
  ["Allow for this run", "allow-once", false],
  ["Don't allow", "deny", false],
  ["Allow for this run", "allow-once", true],
  ["Don't allow", "deny", true],
] as const)(
  "#6456: a one-run Mac card sends %s as %s (installation requested: %s)",
  async (button, decision, install) => {
    const asked = request({
      options: oneRun,
      action: {
        kind: "access",
        computer: "consent",
        macLevel: "view",
        ...(install && ({ installClawtrate: true, macAccess: "checking" } as const)),
      },
    });
    const shown = await card(asked);
    expect(shown.buttons).toEqual(["Allow for this run", "Don't allow"]);
    await shown.press(button);
    expect(shown.decisions).toMatchObject([{ decision }]);

    const command = vi.fn();
    const viewer = {
      client: { command, record: () => ({ requests: [asked] }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    const press = shown.decisions[0]!;
    await expect(
      TASK_COMMANDS.resolveApproval({ ...press, decision: "allow-always" }, viewer),
    ).rejects.toThrow(NO_SUCH_DECISION);
    await TASK_COMMANDS.resolveApproval(press, viewer);
    expect(command).toHaveBeenCalledExactlyOnceWith(
      decision === "deny" ? "request.skip" : "request.answer",
      {
        turnId: asked.turnId,
        requestId: asked.id,
        ...(decision === "allow-once" && { answer: { optionId: "allow_once" } }),
        ...(install && decision === "allow-once" && { installClawtrate: true }),
      },
    );
  },
);

it("#6456: the settled View only request records access for this run alone", async () => {
  const shown = await card(
    request({ options: oneRun, status: "answered", answer: { optionId: "allow_once" } }),
  );
  expect(shown.text).toBe("Ada was allowed in Clawtrate to see this Mac for this run.");
  expect(shown.buttons).toEqual([]);
});

it("#6456: a read-only device has no answer to a one-run Mac request", async () => {
  const shown = await card(request({ options: oneRun }), ["read"]);
  expect(shown.buttons).toEqual([]);
});

it("#6456: after the Mac check, the one-run card reports only the access granted", async () => {
  const shown = await card(
    request({
      options: oneRun,
      prompt: "Ada wants to use this Mac",
      action: { kind: "access", computer: "consent", macAccess: "granted" },
      status: "answered",
      answer: { optionId: "allow_once" },
    }),
  );
  expect(shown.text).toBe("Ada was allowed in Clawtrate to use this Mac for this run.");
});

describe("#4657: the card of a View only bot", () => {
  it("#4657: it asks to see the Mac, with the same buttons as any such card, and says nothing of using or controlling it", async () => {
    const shown = await card(request({}));
    expect(shown.text).toContain("Ada wants to see this Mac");
    expect(shown.buttons).toEqual(["Allow for this task", "Always allow", "Don't allow"]);
    expect(shown.text.replace(shown.note, "")).not.toMatch(/\b(?:use|control|click|type)\b/u);
  });

  it.each([
    ["allow_once", "Ada was allowed in Clawtrate to see this Mac for this task."],
    ["always_allow", "Ada was allowed in Clawtrate to see this Mac in every task."],
  ])("#4657: settled with %s it says what was allowed: looking", async (optionId, words) => {
    const action = { ...request({}).action!, macAccess: "granted" } as const;
    const shown = await card(request({ status: "answered", answer: { optionId }, action }));
    expect(shown.text).toContain(words);
    expect(shown.text).not.toMatch(/\b(?:use|control)\b/u);
  });
});

describe("#6668: the card for a macOS permission a View only bot's look waits for", () => {
  const needs = (computer: "accessibility" | "recording") =>
    request({
      prompt: `Allow ${computer === "recording" ? "Screen Recording" : "Accessibility"} for Clawtrate`,
      options: [{ id: "allow_once", label: "Open System Settings" }],
      action: { kind: "access", computer },
    });
  // An engine that names no level sends a bot without the field.
  const ada = (macLevel?: "view" | "control") => {
    const { macLevel: _level, ...unnamed } = bot("ada", "Ada");
    return { bot: macLevel ? { ...unnamed, macLevel } : unnamed };
  };
  const WHY = (mac: string) =>
    `Clawtrate needs this from macOS before Ada can see ${mac}’s screen. Ada stays on View only and can’t click or type.`;

  it.each([
    ["this Mac", OWNER, false],
    ["studio", OWNER.slice(0, 3), true],
  ])(
    "#6668: for Accessibility on %s it says why, and that the bot still can't click or type",
    async (mac, scopes, shares) => {
      const shown = await card(needs("accessibility"), scopes, shares, ada("view"));
      expect(shown.lines).toContain(WHY(mac));
      expect(shown.levels).toEqual([]);
      expect(shown.decisions).toEqual([]);
    },
  );

  it("#7040: a Screen Recording card shows the press while the Mac opens Settings, then how to add Clawtrate", async () => {
    const waiting = Promise.withResolvers<void>();
    const shown = await card(needs("recording"), OWNER, false, {}, waiting.promise);
    const button = tree!.root.findAll(
      (node) => node.type === "button" && textOf(node) === "Open System Settings",
    )[0]!;
    const press = () => (button.props.onClick as () => void)();
    await act(press);
    expect(textOf(tree!.root)).toContain("Opening System Settings…");
    await act(press);
    expect(shown.decisions).toHaveLength(1);
    await act(async () => waiting.resolve());
    expect(textOf(tree!.root)).toContain("If Clawtrate isn’t listed");
  });

  it("#6668: it says nothing of it to a bot that may click, for Screen Recording, or where the engine names no level", async () => {
    for (const [permission, level] of [
      ["accessibility", "control"],
      ["accessibility", undefined],
      ["recording", "view"],
    ] as const)
      expect((await card(needs(permission), OWNER, false, ada(level))).lines).toEqual([]);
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
    expect(shown.decisions).toMatchObject([{ decision: "allow-once" }]);
  });

  it("#4657: a device that may not change Mac access can only decline, and reads who may", async () => {
    const shown = await card(asked(), ["read", "operate", "manage"]);
    expect(shown.buttons).toEqual(["Don't allow"]);
    expect(shown.text).toContain(macControlWords("Ada").notHere);
  });

  it.each([
    [
      "Allowed",
      "Ada was allowed to control this Mac. It still had to ask before its next use.",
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

  it("#6487: allowed, it says what was agreed then, also once the bot is back on View only", async () => {
    const given = asked({
      status: "answered",
      answer: { optionId: "give_control" },
      action: { kind: "access", macControl: "given" },
    });
    for (const level of ["control", "view"] as const) {
      const ada = { id: "ada", name: "Ada", macLevel: level } as Bot;
      const shown = await card(given, OWNER, false, { bot: ada });
      expect(shown.text).toContain(
        "Ada was allowed to control this Mac. It still had to ask before its next use.",
      );
      expect(shown.text).not.toMatch(/Ada (may|can) /);
    }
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
    ({ key: "t1", title: "Garden plan", usesMac: true, sawMac: true, ...more }) as Task;
  const NONE = { tasksByBot: {} };
  /** The bots and chats were read on the connection `show` stands on. */
  const READ = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  const read = (tasksRead: ClawtrateState["discovery"]["tasksRead"]) => ({
    discovery: { ...initialState.discovery, tasksRead },
  });
  const by = (id: string, more: Partial<Task> = {}) => ({ tasksByBot: { [id]: [task(more)] } });
  /** Pip has this Mac, and no picture of it has come yet. */
  const unseen = (more: Partial<Task> = {}) => {
    const { sawMac: _, ...rest } = task(more);
    return { tasksByBot: { pip: [rest] } };
  };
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
    await shown.now(bots, { ...read(READ), ...more });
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

  it.each([
    ["view", "see", "viewing"],
    ["control", "use", "using"],
  ] as const)(
    "#6666: on %s, says what macOS still has to allow, and that the bot is at the Mac only once it had a picture",
    async (macLevel, may, doing) => {
      const bots = [{ ...PIP, macLevel }, JUNE];
      const shown = await session(unseen({ macNeeds: "recording" }), {}, bots);
      expect(shown.words()).toBe(
        "Pip is waiting for Screen Recording on this MacGarden planWatchStop",
      );
      await shown.now(bots, unseen({ macNeeds: "accessibility" }));
      expect(shown.words()).toBe(
        "Pip is waiting for Accessibility on this MacGarden planWatchStop",
      );
      // Given, but no picture yet. An engine from before this says no more than that either.
      await shown.now(bots, unseen());
      expect(shown.words()).toBe(`Pip may ${may} this MacGarden planWatchStop`);
      await shown.now(bots, by("pip"));
      expect(shown.words()).toBe(`Pip is ${doing} this MacGarden planWatchStop`);
      // Taken away again after a picture: the wait is what is true now.
      await shown.now(bots, by("pip", { macNeeds: "recording" }));
      expect(shown.words()).toBe(
        "Pip is waiting for Screen Recording on this MacGarden planWatchStop",
      );
    },
  );

  it("#6666: a paired manager is told the Mac by its name in every state, and nothing of its own", async () => {
    const bots = [{ ...PIP, macLevel: "view" as const }, JUNE];
    const shown = await session(unseen(), { scopes: ["read", "operate", "manage"] }, bots);
    const says = async (more: Partial<ClawtrateState>, words: string, each = bots) => {
      await shown.now(each, more);
      expect(shown.words()).toBe(`${words}Watch`);
    };
    await says(unseen(), "Pip may see studioGarden plan");
    await says(unseen(), "Pip may use studioGarden plan", [PIP, JUNE]);
    for (const [macNeeds, name] of [
      ["recording", "Screen Recording"],
      ["accessibility", "Accessibility"],
    ] as const)
      await says(unseen({ macNeeds }), `Pip is waiting for ${name} on studioGarden plan`);
    await says(by("pip"), "Pip is viewing studioGarden plan");
    await says(by("pip"), "Pip is using studioGarden plan", [PIP, JUNE]);
    await says(
      by("pip", { personAtMac: true }),
      "Pip is viewing studioWaiting while someone uses studio",
    );
  });

  it("#6666: after a reconnect the row waits for the chats to be read again, whatever it last said", async () => {
    const waits = unseen({ macNeeds: "recording" });
    const shown = await session(waits);
    const on = (connectedAt: number, status = "connected") => ({
      connection: {
        ...initialState.connection,
        ...{ status, engine: true, ...READ, connectedAt, computer: "this Mac", scopes: OWNER },
      } as ClawtrateState["connection"],
    });
    const bots = [PIP, JUNE];
    await shown.now(bots, on(1, "reconnecting"));
    expect(shown.running()).toBeUndefined();
    // Welcomed again: the chats are still those of the connection before.
    for (const stale of [
      null,
      READ,
      { ...READ, connectedAt: 2, gatewayId: "engine-2" },
      { ...READ, connectedAt: 2, target: 2 },
    ]) {
      await shown.now(bots, { ...on(2), ...read(stale) });
      expect(shown.running()).toBeUndefined();
      expect(shown.text()).not.toContain("is waiting for");
    }
    const fresh = read({ ...READ, connectedAt: 2 });
    await shown.now(bots, fresh);
    expect(shown.words()).toBe(
      "Pip is waiting for Screen Recording on this MacGarden planWatchStop",
    );
    await shown.now(bots, NONE);
    expect(shown.running()).toBeUndefined();
  });

  it("#6666: Stop is there while the bot waits for a permission, and the row goes with the session", async () => {
    const shown = await session(unseen({ macNeeds: "recording" }));
    await shown.press(shown.button("Stop"));
    expect(shown.sent).toMatchObject([{ type: "stopMac", key: "t1" }]);
    expect(shown.said).toEqual(["Computer use stopped."]);
    await shown.now([PIP, JUNE], NONE);
    expect(shown.running()).toBeUndefined();
    expect(shown.text()).not.toContain("is waiting for");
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

/** What a card offers one person: the run, the task, or always. */
const CHOICES = [
  { id: "allow_run", label: "Allow for this run" },
  { id: "allow_once", label: "Allow for this task" },
  { id: "always_allow", label: "Always allow" },
];
const wants = (more: Partial<AgentRequest> = {}) =>
  request({
    prompt: "Ada wants to use this Mac",
    options: CHOICES,
    action: { kind: "access", computer: "consent" },
    ...more,
  });

describe("#6463: how long a yes to the Mac lasts", () => {
  /** What the engine is sent for a press on `words`. */
  async function pressed(asked: AgentRequest, words: string, scopes = OWNER) {
    const shown = await card(asked, scopes, scopes !== OWNER);
    await shown.press(words);
    const command = vi.fn();
    const viewer = {
      client: { command, record: () => ({ requests: [asked] }) },
      mine: (key: string) => key,
    } as unknown as Viewer;
    await TASK_COMMANDS.resolveApproval(shown.decisions[0]!, viewer);
    return command.mock.calls.map(([kind, payload]) => [kind, payload.answer]);
  }

  it.each([
    ["this Mac", OWNER, wants()],
    ["a paired Mac", ["read", "operate", "manage"], wants()],
    [
      "this Mac, whose app is checked",
      OWNER,
      wants({ action: { kind: "access", computer: "consent", macAccess: "checking" } }),
    ],
  ])(
    "#6463: on %s the card's first choice is one run, and each button sends its own",
    async (_, scopes, asked) => {
      const shown = await card(asked, scopes, scopes !== OWNER);
      expect(shown.buttons).toEqual([
        ...["Allow for this run", "Allow for this task", "Always allow", "Don't allow"],
      ]);
      expect(shown.filled).toEqual(["Allow for this run"]);
      for (const [words, optionId] of [
        ["Allow for this run", "allow_run"],
        ["Allow for this task", "allow_once"],
        ["Always allow", "always_allow"],
      ] as const)
        expect(await pressed(asked, words, scopes)).toEqual([["request.answer", { optionId }]]);
    },
  );

  it.each([
    ["allow_run", "for this run"],
    ["allow_once", "for this task"],
    ["always_allow", "in every task"],
  ])("#6463: settled with %s the card names what was allowed", async (optionId, words) => {
    expect((await card(wants({ status: "answered", answer: { optionId } }))).text).toContain(words);
  });

  it("#6463: an engine from before it offers no run, and its yes still names the task", async () => {
    const asked = wants({ options: CHOICES.slice(1) });
    expect((await card(asked)).buttons).toEqual([
      ...["Allow for this task", "Always allow", "Don't allow"],
    ]);
    expect(await pressed(asked, "Allow for this task")).toEqual([
      ["request.answer", { optionId: "allow_once" }],
    ]);
  });

  const ONE_RUN = [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Don't allow" },
  ];
  it.each([
    [
      "a current engine",
      CHOICES,
      ["Allow for this run", "Allow for this task", "Always allow", "Don't allow"],
    ],
    ["an older engine", CHOICES.slice(1), ["Allow for this task", "Always allow", "Don't allow"]],
    ["a card for one run", ONE_RUN, ["Allow for this run", "Don't allow"]],
  ])(
    "#6463: with %s, How it works sends the person to the card's own options and names none",
    async (_, options, buttons) => {
      expect((await card(wants({ options }))).buttons).toEqual(buttons);
      const [title, line] = computerUseWords.steps[2]!;
      expect(title).toBe("3. Approve access");
      expect(line).toBe(
        "Choose how long to allow access from the options shown. " +
          "You can watch, take control or stop.",
      );
      expect(`${title} ${line}`).not.toMatch(/\btask\b|\balways\b|\brun\b/iu);
    },
  );

  it("#6463: only the Mac's own card has a yes for one run", () => {
    const other = wants({ action: { kind: "command", command: "ls" } });
    expect(approvalCard(other, "ada").allowedDecisions).not.toContain("allow-run");
  });
});

describe("#6456: what a settled Mac card says", () => {
  const DEVICES = [
    ["this Mac", OWNER, "this Mac"],
    ["a paired Mac", ["read", "operate", "manage"], "studio"],
  ] as const;
  const told = async (scopes: readonly string[], more: object, env: Partial<CardEnv> = {}) =>
    (await card(wants(more as Partial<AgentRequest>), [...scopes], scopes !== OWNER, env)).text;

  it.each(DEVICES)(
    "#6456: on %s it names the bot, the Mac and how long, and that Clawtrate allowed it, not macOS",
    async (_, scopes, mac) => {
      for (const [optionId, long] of [
        ["allow_run", "for this run"],
        ["allow_once", "for this task"],
        ["always_allow", "in every task"],
      ])
        expect(await told(scopes, { status: "answered", answer: { optionId } })).toBe(
          `Ada was allowed in Clawtrate to use ${mac} ${long}.`,
        );
      // A team's card is for its run alone, whatever its button's id.
      const once = [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ];
      expect(
        await told(scopes, {
          ...{ options: once, status: "answered", answer: { optionId: "allow_once" } },
        }),
      ).toBe(`Ada was allowed in Clawtrate to use ${mac} for this run.`);
    },
  );

  it.each(DEVICES)(
    "#6456: on %s one that closed without a known answer says only that",
    async (_, scopes, mac) => {
      expect(await told(scopes, { status: "closed" })).toBe(
        `Ada's request to use ${mac} is closed.`,
      );
    },
  );

  it.each(DEVICES)(
    "#6456: on %s a no in another person's chat never sends the reader to write there",
    async (_, scopes, mac) => {
      const no = { status: "skipped" };
      const start = `Access to ${mac} wasn't allowed. To change that, `;
      expect(await told(scopes, no)).toBe(`${start}ask Ada again here.`);
      const others = { othersChat: true };
      expect(await told(scopes, no, { ...others, whose: { name: "Rae" } })).toBe(
        `${start}Rae can ask Ada again here, or you can start a new chat.`,
      );
      expect(await told(scopes, no, { ...others, whose: { owner: true } })).toBe(
        `${start}the owner can ask Ada again here, or you can start a new chat.`,
      );
      // A device that is nobody's starts no chat either.
      expect(await told(scopes, no, others)).toBe(
        `${start}someone who can write here can ask Ada again.`,
      );
    },
  );

  it("#6456: a device that only reads isn't told to ask there", async () => {
    expect(await told(["read"], { status: "skipped" })).toBe(
      "Access to studio wasn't allowed. To change that, someone who can write here can ask Ada again.",
    );
  });
});

describe("#6665: the card says what the bot could do on the Mac, and offers less", () => {
  const ada = (more: Partial<Bot> = {}) => ({ bot: bot("ada", "Ada", more) });
  const PAIRED = ["read", "operate", "manage"];
  const choices = [
    { id: "allow_run", label: "Allow for this run" },
    { id: "allow_once", label: "Allow for this task" },
    { id: "always_allow", label: "Always allow" },
  ];
  const wants = (more: Partial<AgentRequest> = {}) =>
    request({
      prompt: "Ada wants to use this Mac",
      action: { kind: "access", computer: "consent" },
      options: choices,
      ...more,
    });
  const sees = (more: Partial<AgentRequest> = {}) => request({ options: choices, ...more });

  it.each([
    ["View and control", wants(), OWNER, "See this Mac’s screen, click and type"],
    ["View only", sees(), OWNER, "See this Mac’s screen"],
    ["View and control", wants(), PAIRED, "See studio’s screen, click and type"],
    ["View only", sees(), PAIRED, "See studio’s screen"],
    ["View and control", wants(), ["read"], "See studio’s screen, click and type"],
    [
      "View and control",
      wants({ options: oneRun }),
      OWNER,
      "See this Mac’s screen, click and type",
    ],
  ])("#6665: on %s it says so before any answer", async (_, asked, scopes, line) => {
    const shown = await card(asked, scopes, scopes === PAIRED);
    expect(shown.lines).toEqual([line]);
    expect(shown.decisions).toEqual([]);
    expect(shown.levels).toEqual([]);
  });

  it("#6665: installing Clawtrate again says what the bot can do already, in the one sentence", async () => {
    const again = { installClawtrate: true, reinstallFor: "Ada", macAccess: "checking" } as const;
    const options = [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Stop" },
    ];
    const use = await card(
      wants({ options, action: { kind: "access", computer: "consent", ...again } }),
      OWNER,
      false,
      ada(),
    );
    expect(use.lines).toEqual([
      "Ada can already see this Mac’s screen, click and type. Allow installs Clawtrate on it again.",
    ]);
    // It gives nothing new, so there is nothing to give less of.
    expect(use.text).not.toContain("View only");
    const look = { kind: "access", computer: "consent", macLevel: "view", ...again } as const;
    expect((await card(sees({ options, action: look }))).lines).toEqual([
      "Ada can already see this Mac’s screen. Allow installs Clawtrate on it again.",
    ]);
  });

  // What a press does stands on the card: nobody has to open its "i" first.
  const NARROWS =
    "View only holds for Ada in every task until you change it. " +
    "It allows nothing by itself: Ada asks again to see the screen.";
  const installs = { installClawtrate: true, macAccess: "checking" } as const;

  it.each([
    ["this Mac", OWNER],
    ["studio", PAIRED],
  ])(
    "#6665: with its i closed, the card for %s says what View only does, and that Allow installs Clawtrate there where it does",
    async (mac, scopes) => {
      const lines = async (asked: AgentRequest, more: ReturnType<typeof ada>) =>
        (await card(asked, scopes, scopes === PAIRED, more)).lines;
      const consent = { kind: "access", computer: "consent" } as const;
      const uses = `See ${mac}’s screen, click and type`;
      const line = `Allow installs Clawtrate on ${mac}.`;
      expect(await lines(wants(), ada())).toEqual([uses, NARROWS]);
      expect(await lines(wants({ action: { ...consent, ...installs } }), ada())).toEqual([
        uses,
        line,
        NARROWS,
      ]);
      // The card that takes its place on View only still installs, and says so.
      const look = { ...consent, macLevel: "view", ...installs } as const;
      const viewing = ada({ macLevel: "view" });
      expect(await lines(sees(), viewing)).toEqual([`See ${mac}’s screen`]);
      expect(await lines(sees({ action: look }), viewing)).toEqual([`See ${mac}’s screen`, line]);
    },
  );

  it("#6665: its i says when each choice ends, and only of the choices it has", async () => {
    const all = (await card(wants(), OWNER, false, ada())).note;
    expect(all).toContain("Allow for this run ends when Ada is done.");
    expect(all).toContain("Allow for this task and Always allow last until you turn them off.");
    const one = (await card(wants({ options: oneRun }), OWNER)).note;
    expect(one).toBe("Allow for this run ends when Ada is done.");
    // An engine from before the yes for one run.
    const before = (await card(wants({ options: choices.slice(1) }), OWNER)).note;
    expect(before).not.toContain("this run");
    const look = (await card(sees(), OWNER, false, ada({ macLevel: "view" }))).note;
    expect(look).toContain("Ada is on View only, so it can’t click or type.");
    expect(look).toContain(W.note("this Mac"));
  });

  it.each([
    ["this Mac", OWNER],
    ["a paired Mac", PAIRED],
  ])("#6665: View only on %s is one write of the level, and answers nothing", async (_, scopes) => {
    const shown = await card(wants(), scopes, scopes === PAIRED, ada());
    expect(shown.buttons).toEqual([
      "Allow for this run",
      "Allow for this task",
      "Always allow",
      "Don't allow",
      "View only",
    ]);
    expect(shown.filled).toEqual(["Allow for this run"]);
    await shown.press("View only");
    expect(shown.levels).toMatchObject([{ type: "setBotMacLevel", botId: "ada", level: "view" }]);
    expect(shown.decisions).toEqual([]);
  });

  it.each([
    ["the bot is on View only", sees(), OWNER, ada({ macLevel: "view" })],
    ["the engine names no level", wants(), OWNER, ada({ macLevel: undefined as never })],
    ["the device may not change Mac access", wants(), ["read", "operate"], ada()],
    ["the yes is someone else's", wants({ you: { answer: false, decline: true } }), OWNER, ada()],
  ])("#6665: it offers no View only where %s", async (_, asked, scopes, more) => {
    const shown = await card(asked, scopes, false, more);
    expect(shown.buttons).not.toContain("View only");
    expect(shown.lines.join(" ")).not.toContain("View only");
  });

  it("#6665: with no choice to make there, a device that only reads has the scope and no i", async () => {
    const shown = await card(wants(), ["read"]);
    expect(shown.lines).toEqual(["See studio’s screen, click and type"]);
    expect(shown.note).toBe("");
    expect(tree!.root.findAll((node) => node.type === "button")).toEqual([]);
  });

  it("#6665: View only that couldn't be set says so, and leaves the request with every choice", async () => {
    const refuses = async () => Promise.reject(new Error("refused"));
    const shown = await card(wants(), OWNER, false, { ...ada(), invoke: refuses as never });
    await shown.press("View only");
    expect(shown.alerts()).toEqual(["This request couldn't go through."]);
    expect(shown.decisions).toEqual([]);
    expect(shown.lines[0]).toBe("See this Mac’s screen, click and type");
  });

  it("#6665: a second press while the first is on its way sends nothing", async () => {
    const sent: BridgeCommand[] = [];
    const holds = (command: BridgeCommand) => (sent.push(command), new Promise(() => {}));
    const shown = await card(wants(), OWNER, false, { ...ada(), invoke: holds as never });
    await shown.press("View only");
    await shown.press("View only");
    await shown.press("Always allow");
    expect(sent).toMatchObject([{ type: "setBotMacLevel", level: "view" }]);
  });
});
