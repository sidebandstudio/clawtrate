// Settings' Bot teams page with fewer bots than a team takes: it says so and offers New bot.
import {
  initialState,
  type Bot,
  type BotTeam,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { keepSheet, sheetKey } from "../src/kept-sheets.ts";
import { OpenNewBot } from "../src/settings-close.ts";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { act, create, drawnText, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const NEEDS = "A team needs at least two bots.";
const bots = ["Pip", "June"].map((name) => ({ id: name.toLowerCase(), name }) as Bot);
const KEPT = sheetKey("engine", null, "new-team");
const KEPT_EDIT = sheetKey("engine", null, "team", "orchard");
afterEach(() => [KEPT, KEPT_EDIT].forEach((key) => keepSheet(key, null)));

/** A team of Pip and whoever is still on it. */
const orchard = (...others: BotTeam["members"]): BotTeam => ({
  ...{ id: "orchard", name: "Orchard", goal: "Pick the pears", example: null },
  ...{ leadBotId: "pip", revision: 1, route: "lead", chatKey: null },
  members: [{ botId: "pip", role: "" }, ...others],
});

async function page(
  count: number,
  may: Partial<ConnectionState> = {},
  makes = true,
  botTeams: BotTeam[] = [],
) {
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      ...{ connectedAt: 1, gatewayId: "engine", engine: true },
      ...{ botTeams: true, canManage: true, canOperate: true, ...may },
    },
    botTeams,
    bots: bots.slice(0, count),
  };
  const listeners = new Set<() => void>();
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => (
      listeners.add(listener),
      () => listeners.delete(listener)
    ),
  } as unknown as ClawtrateBridge;
  let asked = 0;
  let tree!: Renderer;
  await act(async () => {
    const children = createElement(OpenNewBot.Provider, {
      value: makes ? () => void asked++ : null,
      children: createElement(BotTeamsSection, { announce: () => {}, onOpenTask: null }),
    });
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const button = (words: string) =>
    tree.root.findAll((node) => node.type === "button" && textOf(node) === words)[0];
  return {
    text: () => drawnText(tree.root).replace(/\s+/g, " "),
    has: (words: string) => button(words) !== undefined,
    press: (words: string) => act(async () => (button(words)!.props.onClick as () => void)()),
    asked: () => asked,
    now: (count: number) =>
      act(async () => {
        state = { ...state, bots: bots.slice(0, count) };
        for (const each of listeners) each();
      }),
  };
}

it("#7756: with one bot Bot teams says a team needs two and opens New bot, and New team is there once a second one is", async () => {
  const shown = await page(1);
  expect(shown.text()).toContain(`${NEEDS} Make a new bot first.`);
  expect(shown.has("New team")).toBe(false);
  await shown.press("New bot");
  expect(shown.asked()).toBe(1);
  await shown.now(2);
  expect(shown.text()).not.toContain(NEEDS);
  expect(shown.has("New bot")).toBe(false);
  expect(shown.has("New team")).toBe(true);
});

it("#7756: whoever can't make a bot, or no team, reads what a team needs and is offered neither", async () => {
  for (const shown of [await page(1, {}, false), await page(1, { canManage: false })]) {
    expect(shown.text()).toContain(NEEDS);
    expect(shown.text()).not.toContain("Make a new bot first.");
    expect(shown.has("New bot")).toBe(false);
    expect(shown.has("New team")).toBe(false);
  }
});

it("#7756: a new team's words left from when there were two bots can still be opened", async () => {
  keepSheet(KEPT, {
    ...{ team: null, step: "bots", name: "Orchard", goal: "Pick the pears", example: "" },
    ...{ roles: {}, picked: ["pip"], leadId: null, route: "lead" },
  });
  const shown = await page(1);
  expect(shown.has("New bot")).toBe(true);
  expect(shown.has("New team")).toBe(true);
});

it("#7756: a team left with one bot says what it needs and opens New bot, and can be edited once a second one is there", async () => {
  const shown = await page(1, {}, true, [orchard()]);
  expect(shown.text()).toContain(NEEDS);
  expect(shown.has("New team")).toBe(false);
  expect(shown.has("Edit team")).toBe(false);
  await shown.press("New bot");
  expect(shown.asked()).toBe(1);
  await shown.now(2);
  expect(shown.text()).not.toContain(NEEDS);
  expect(shown.has("New team")).toBe(true);
  expect(shown.has("Edit team")).toBe(true);
});

it("#7756: a team that lost its lead for good asks for a new one only when it can have two bots", async () => {
  const shown = await page(1, {}, true, [{ ...orchard(), leadBotId: null }]);
  expect(shown.has("Choose a new lead")).toBe(false);
  await shown.now(2);
  expect(shown.has("Choose a new lead")).toBe(true);
});

it("#7756: a team can still be edited with one bot while a removed one is on it, or with an edit left", async () => {
  const removed = await page(1, {}, true, [orchard({ botId: "june", role: "", removed: "June" })]);
  expect(removed.has("Edit team")).toBe(true);
  expect(removed.has("New team")).toBe(false);
  keepSheet(KEPT_EDIT, {
    ...{ team: orchard(), step: "bots", name: "Orchard", goal: "Pick the plums", example: "" },
    ...{ roles: {}, picked: ["pip"], leadId: "pip", route: "lead" },
  });
  const left = await page(1, {}, true, [orchard()]);
  expect(left.has("Edit team")).toBe(true);
});

it("#7756: whoever can't change teams sees a team with one bot as it is", async () => {
  const shown = await page(1, { canManage: false }, false, [orchard()]);
  expect(shown.text()).toContain("Pick the pears");
  expect(shown.text()).not.toContain(NEEDS);
});
