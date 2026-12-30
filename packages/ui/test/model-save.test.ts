// A model and an effort chosen in a bot's settings while the computer is slow (#7304), and a choice
// that couldn't be saved, said on its own bot's page (#7305). The bridge is a stand-in that answers
// when told.
import {
  EFFORT_CHANGED_ELSEWHERE,
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import type { Select } from "../src/bots/parts.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => void vi.unstubAllGlobals());

const model = (id: string, efforts: string[], defaultEffort: string) => ({
  ...{ id, name: id.toUpperCase(), isDefault: id === "big", fast: false, efforts, defaultEffort },
});
type Row = { model: string; effort: string | null };
type Save = Extract<BridgeCommand, { type: "setBotModel" | "setBotEffort" }>;

/** Pip's page, with June beside; both run on Codex, whose three models take different efforts. */
async function settings() {
  const rows: Record<string, Row> = {
    pip: { model: "big", effort: "high" },
    june: { model: "big", effort: "low" },
  };
  const read = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  const models = [
    model("big", ["low", "high", "max"], "low"),
    { ...model("small", ["low", "medium"], "medium"), fast: true },
    model("wide", ["low", "medium", "high"], "low"),
  ];
  const stateNow = (): ClawtrateState => {
    const bots = Object.entries(rows).map(([id, row]) => ({ id, name: id, ...row }));
    const base = {
      ...initialState,
      bots: bots.map((each) => ({ ...each, permissions: "ask" })) as unknown as Bot[],
      connection: {
        ...initialState.connection,
        ...{ ...read, status: "connected", engine: true, computer: "this Mac" },
        ...{ scopes: ["read", "operate", "manage", "owner"], canOperate: true, canManage: true },
      },
      discovery: { ...initialState.discovery, status: "ready", botsRead: read },
    } as ClawtrateState;
    const shell = {
      ...{
        sequence: 1,
        tasks: [],
        agents: [{ agent: "codex", state: "ready", modelsListed: true, models }],
      },
      subscriptions: [
        { id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null },
      ],
      bots: bots.map((each) => ({
        ...{ ...each, agent: "codex", subscription: "codex", status: "ready" },
      })),
    } as unknown as Parameters<typeof foldAccounts>[1];
    return { ...base, accounts: foldAccounts(base, shell, read, 1).accounts };
  };
  let state = stateNow();
  const watchers = new Set<() => void>();
  const tell = () => {
    state = stateNow();
    for (const watcher of watchers) watcher();
  };
  const saves: { command: Save; answer: (failure?: Error) => Promise<void> }[] = [];
  const bridge = {
    ...{ info: { kind: "desktop", version: "1.0.0" }, getState: () => state },
    subscribe: (watcher: () => void) => (watchers.add(watcher), () => watchers.delete(watcher)),
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) =>
      new Promise<void>((yes, no) => {
        if (command.type !== "setBotModel" && command.type !== "setBotEffort") return;
        const answer = (given?: Error) =>
          act(async () => {
            const row = rows[command.botId]!;
            // The engine's own check of an effort alone (`effortWas`).
            const changed =
              command.type === "setBotEffort" &&
              command.shownEffort !== row.effort &&
              command.effort !== row.effort;
            const failure = given ?? (changed ? new Error(EFFORT_CHANGED_ELSEWHERE) : undefined);
            if (changed) tell();
            if (failure === undefined) {
              if (command.type === "setBotModel") row.model = command.model;
              // As the client sends it: one the menu showed already isn't sent.
              if (command.effort !== command.shownEffort) row.effort = command.effort;
              tell();
              yes();
            } else no(failure);
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
        saves.push({ command, answer });
      }),
  } as unknown as ClawtrateBridge;
  const Page = ({ bot }: { bot: string }) => {
    const now = useClawtrateState();
    return createElement(BotSettingsWithUsage, {
      ...{ bot: now.bots.find(({ id }) => id === bot)!, accounts: now.accounts, bots: now.bots },
      ...{ tasks: [], transcripts: {}, connection: now.connection, visible: true, task: null },
      announce: () => {},
    });
  };
  const at = (bot: string) =>
    createElement(BridgeProvider, { bridge, children: createElement(Page, { bot }) });
  let tree!: Renderer;
  await act(async () => void (tree = create(at("pip"))));
  const select = (testId: string) =>
    tree.root.findAll(({ type, props }) => type === "button" && props["data-testid"] === testId)[0];
  const shown = (testId: string) =>
    textOf(select(testId)!.findAll(({ type }) => type === "span")[0]!);
  return {
    saves,
    rows,
    fast: () => select("bot-fast-mode-switch")?.props.disabled,
    show: (bot: string) => act(async () => tree.update(at(bot))),
    /** What the two menus show, and whether the effort can be chosen. */
    shows: () => [
      shown("model-select"),
      shown("effort-select"),
      select("effort-select")!.props.disabled !== true,
    ],
    /** Whether the model's menu and the effort's can't be opened now. */
    waits: () =>
      ["model-select", "effort-select"].map((each) => select(each)!.props.disabled === true),
    line: () => {
      const [line] = tree.root.findAllByProps({ id: "b-model-line" });
      return line ? textOf(line) : null;
    },
    async choose(menu: "model" | "effort", label: string) {
      const testId = `${menu}-select`;
      const { choices, onChoose } = tree.root.findAllByProps({ testId })[0]!
        .props as ComponentProps<typeof Select>;
      const choice = choices.find((each) => each.label === label)!;
      expect(select(testId)!.props.disabled).not.toBe(true);
      expect(choice.disabled).not.toBe(true);
      await act(async () => {
        onChoose(choice.value);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    end: () => act(async () => tree.unmount()),
  };
}

it("#8082: Fast mode waits for the model to save and stays with the previous model on failure", async () => {
  const page = await settings();
  expect(page.fast()).toBeUndefined();
  await page.choose("model", "SMALL");
  expect(page.fast()).toBeUndefined();
  await page.saves[0]!.answer();
  expect(page.fast()).toBe(false);
  await page.choose("model", "BIG");
  expect(page.fast()).toBe(true);
  await page.saves[1]!.answer(new Error("Not connected to the engine."));
  expect(page.fast()).toBe(false);
  await page.end();
});

it("#7304: a chosen model shows at once with the effort it keeps, and the effort waits until it is saved", async () => {
  const page = await settings();
  expect(page.shows()).toEqual(["BIG", "High", true]);
  await page.choose("model", "SMALL");
  expect(page.shows()).toEqual(["SMALL", "Medium", false]);
  expect(page.saves.map(({ command }) => command)).toMatchObject([
    { type: "setBotModel", model: "small", effort: "medium", shownEffort: "high" },
  ]);
  await page.saves[0]!.answer();
  expect(page.shows()).toEqual(["SMALL", "Medium", true]);
  expect(page.line()).toContain("is now Medium");
  // Chosen now, it is held to the effort the model came with.
  await page.choose("effort", "Low");
  expect(page.saves[1]!.command).toMatchObject({
    ...{ type: "setBotEffort", model: "small", effort: "low", shownEffort: "medium" },
  });
  await page.saves[1]!.answer();
  expect(page.rows.pip).toEqual({ model: "small", effort: "low" });
  expect(page.line()).toBeNull();
  await page.end();
});

it("#7304: while a choice is saved both menus wait, and the next one is made from what the bot has then", async () => {
  const page = await settings();
  await page.choose("model", "SMALL");
  expect(page.waits()).toEqual([true, true]);
  // Not saved: the next choice sends the effort the bot still has, and what is saved is what shows.
  await page.saves[0]!.answer(new Error("Not connected to the engine."));
  expect(page.waits()).toEqual([false, false]);
  await page.choose("model", "SMALL");
  await page.saves[1]!.answer();
  await page.choose("model", "WIDE");
  expect(page.saves[2]!.command).toMatchObject({ effort: "medium", shownEffort: "medium" });
  await page.saves[2]!.answer();
  expect(page.shows()).toEqual(["WIDE", "Medium", true]);
  expect(page.line()).toBeNull();
  expect(page.rows.pip).toEqual({ model: "wide", effort: "medium" });
  // The same for an effort.
  await page.choose("effort", "High");
  expect(page.waits()).toEqual([true, true]);
  await page.saves[3]!.answer();
  await page.choose("effort", "Low");
  await page.saves[4]!.answer();
  expect(page.rows.pip).toEqual({ model: "wide", effort: "low" });
  expect(page.line()).toBeNull();
  await page.end();
});

it("#7304: another bot's choice never lets the first bot's menus go while its own is saved", async () => {
  const page = await settings();
  await page.choose("model", "SMALL");
  await page.show("june");
  expect(page.waits()).toEqual([false, false]);
  await page.choose("effort", "High");
  await page.saves[1]!.answer();
  expect(page.rows.june).toEqual({ model: "big", effort: "high" });
  await page.show("pip");
  expect(page.shows()).toEqual(["SMALL", "Medium", false]);
  expect(page.waits()).toEqual([true, true]);
  await page.saves[0]!.answer();
  expect(page.shows()).toEqual(["SMALL", "Medium", true]);
  expect(page.waits()).toEqual([false, false]);
  await page.end();
});

it("#7304: an effort another device changed meanwhile stays, and the page says why the choice wasn't saved", async () => {
  const page = await settings();
  await page.choose("effort", "Max");
  page.rows.pip!.effort = "low";
  // Refused by the engine's own check, once this page has the other device's effort.
  await page.saves[0]!.answer();
  expect(page.rows.pip).toEqual({ model: "big", effort: "low" });
  expect(page.shows()).toEqual(["BIG", "Low", true]);
  expect(page.line()).toBe(`Couldn't save the effort: ${EFFORT_CHANGED_ELSEWHERE}`);
  await page.end();
});

it("#7304: a model that couldn't be saved gives way to the one the bot has, with why", async () => {
  const page = await settings();
  await page.choose("model", "SMALL");
  await page.saves[0]!.answer(new Error("Not connected to the engine."));
  expect(page.shows()).toEqual(["BIG", "High", true]);
  expect(page.line()).toBe("Couldn't save the model: Not connected to the engine.");
  await page.choose("model", "SMALL");
  expect(page.line()).not.toContain("Couldn't save");
  await page.end();
});

it("#7305: a choice that fails after another bot's page is open is said on its own bot's page alone", async () => {
  const page = await settings();
  await page.choose("model", "SMALL");
  await page.show("june");
  // Nothing of Pip's choice shows here, its note on the effort included.
  expect(page.shows()).toEqual(["BIG", "Low", true]);
  expect(page.line()).toBeNull();
  await page.saves[0]!.answer(new Error("Not connected to the engine."));
  expect(page.line()).toBeNull();
  await page.show("pip");
  expect(page.shows()).toEqual(["BIG", "High", true]);
  expect(page.line()).toBe("Couldn't save the model: Not connected to the engine.");
  // The same for an effort of June's, and Pip's stays.
  await page.show("june");
  await page.choose("effort", "High");
  await page.show("pip");
  await page.saves[1]!.answer(new Error("Not connected to the engine."));
  expect(page.line()).toBe("Couldn't save the model: Not connected to the engine.");
  await page.show("june");
  expect(page.line()).toBe("Couldn't save the effort: Not connected to the engine.");
  await page.end();
});
