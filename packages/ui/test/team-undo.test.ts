// Undo on Settings' Bot teams page, with a bridge whose answer to it comes late.
import {
  initialState,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const bots = ["one", "two"].map((id) => ({ id, name: id }) as Bot);
const team = (id: string, name: string): BotTeam => ({
  ...{ id, name, goal: null, example: null, chatKey: null, revision: 1 },
  route: "lead",
  leadBotId: "one",
  members: bots.map((bot) => ({ botId: bot.id, role: "" })),
});
const invoices = team("a", "Invoices");
const homes = team("b", "Homes");
const release = team("c", "Release");

/**
 * Remove Invoices and hold the reply to Undo after the team reappears in the list, as `back`. While
 * `refusals` holds a reason, Undo is refused with it and nothing comes back.
 */
async function undoing(pickBefore = true, back = invoices, refusals: string[] = []) {
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      ...{ connectedAt: 1, gatewayId: "engine", engine: true },
      ...{ botTeams: true, canManage: true, canOperate: true },
    },
    botTeams: [invoices, homes, release],
    bots,
  };
  const listeners = new Set<() => void>();
  const list = (botTeams: BotTeam[]) => {
    state = { ...state, botTeams };
    for (const each of listeners) each();
  };
  const calls: string[] = [];
  const answer = Promise.withResolvers<void>();
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: (command: BridgeCommand) => {
      calls.push(command.type);
      if (command.type === "removeBotTeam") {
        list([homes, release]);
        return Promise.resolve();
      }
      const refused = refusals.shift();
      if (refused !== undefined) return Promise.reject(new Error(refused));
      // The list has the team again before the answer comes.
      list([back, homes, release]);
      return answer.promise;
    },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    const children = createElement(BotTeamsSection, { announce: () => {}, onOpenTask: null });
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const press = (words: string) =>
    act(async () => {
      const button = tree.root.findAll((n) => n.type === "button" && textOf(n) === words)[0]!;
      expect(button.props.disabled).not.toBe(true);
      (button.props.onClick as () => void)();
    });
  const picker = () => tree.root.findAllByProps({ testId: "choose-team" })[0]!.props;
  const choose = (id: string) =>
    act(async () => (picker().onChoose as (value: string) => void)(id));
  await press("Remove team");
  if (pickBefore) await choose(release.id);
  await press("Undo");
  expect(calls).toEqual(["removeBotTeam", "restoreBotTeam"]);
  return {
    choose,
    press,
    calls,
    notices: () =>
      tree.root
        .findAll((node) => node.props["data-testid"] === "rail-notice")
        .map((node) => textOf(node.findAll((each) => each.type === "span")[0]!)),
    keep: () => act(async () => (picker().onKeep as (() => void) | undefined)?.()),
    answered: () => act(async () => answer.resolve()),
    shown: () => tree.root.findAllByProps({ id: "sp-team-name" }).map(textOf),
    listed: () => (picker().choices as { label: string }[]).map(({ label }) => label),
  };
}

it("#6594: a late Undo keeps the team chosen since, also one left and chosen again, and lists the restored team", async () => {
  for (const [picks, name] of [
    [[homes.id], homes.name],
    [[homes.id, release.id], release.name],
  ] as const) {
    const page = await undoing();
    for (const id of picks) await page.choose(id);
    await page.answered();
    expect(page.shown()).toEqual([name]);
    expect(page.listed()).toEqual([invoices.name, homes.name, release.name]);
  }
});

it("#6594: Undo shows the restored team when no team was chosen after the press", async () => {
  const page = await undoing();
  expect(page.shown()).toEqual([release.name]);
  await page.answered();
  expect(page.shown()).toEqual([invoices.name]);
});

it("#6594: choosing the third team after Undo keeps it when the answer arrives", async () => {
  const page = await undoing(false);
  await page.choose(release.id);
  expect(page.shown()).toEqual([release.name]);
  await page.answered();
  expect(page.shown()).toEqual([release.name]);
  expect(page.listed()).toEqual([invoices.name, homes.name, release.name]);
});

it("#6594: choosing the displayed team again while Undo waits keeps it selected", async () => {
  const page = await undoing();
  expect(page.shown()).toEqual([release.name]);
  await page.keep();
  await page.answered();
  expect(page.shown()).toEqual([release.name]);
  expect(page.listed()).toEqual([invoices.name, homes.name, release.name]);
});

it("#7390: a team that comes back under another name is shown, and the notice says it", async () => {
  const page = await undoing(true, { ...invoices, name: "Invoices 2", revision: 2 });
  await page.answered();
  expect(page.shown()).toEqual(["Invoices 2"]);
  expect(page.notices()).toEqual(["Invoices is back as Invoices 2."]);
});

it("#7390: a refused Undo of a team says why and stays to press again", async () => {
  const full = "Clawtrate shows 100 bot teams at most. Remove one first.";
  const page = await undoing(true, invoices, [full, full]);
  for (let refused = 1; refused <= 2; refused += 1) {
    expect(page.notices()).toEqual([`Couldn't put this team back. ${full}`]);
    expect(page.listed()).toEqual([homes.name, release.name]);
    await page.press("Undo");
  }
  expect(page.calls).toEqual([
    "removeBotTeam",
    ...Array.from({ length: 3 }, () => "restoreBotTeam"),
  ]);
  await page.answered();
  expect(page.shown()).toEqual([invoices.name]);
  expect(page.notices()).toEqual([]);
});
