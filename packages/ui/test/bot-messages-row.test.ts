// "Messages from other bots" in a bot's settings: the same menu as the choices beside it, with its
// line, its save and a save that is refused.
import type { Bot, BotClosedTo } from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BotMessagesRow } from "../src/bots/BotMessages.tsx";
import { act, create, type Renderer } from "./rail-harness.ts";

const OTTO = { id: "otto", name: "Otto" } as Bot;
const JUNIPER = { id: "juniper", name: "Juniper" } as Bot;

beforeAll(() => {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("document", {
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});

let tree: Renderer;
afterEach(() => act(() => tree.unmount()));

const row = (bot: Bot, save: (closedTo: BotClosedTo | null) => Promise<void>, admin = true) =>
  createElement(BotMessagesRow, { bot, others: [JUNIPER], admin, save });
const draw = (...options: Parameters<typeof row>) =>
  act(() => {
    tree = create(row(...options));
  });

const choice = () =>
  tree.root.findAll((node) => node.type === "button" && node.props["aria-haspopup"] === "menu")[0]!
    .props;
const choices = () =>
  tree.root.findAll((node) => node.type === "button" && node.props.role === "menuitemradio");
const line = () => tree.root.findAllByProps({ id: "bot-messages-line" })[0]!.props.children;
const switches = () => tree.root.findAll((node) => node.props.role === "switch").length;

const choose = async (at: number) => {
  const element = {
    getBoundingClientRect: () => ({ top: 100, bottom: 152, left: 40, width: 200 }),
    closest: () => null,
    focus: () => {},
  };
  await act(() => (choice().onClick as (event: object) => void)({ currentTarget: element }));
  await act(async () => (choices()[at]!.props.onClick as () => void)());
};

it("#5127: who may message a bot is the settings' own menu, named with its choice and read with its line", async () => {
  await draw(OTTO, async () => {});
  expect(tree.root.findAll((node) => node.type === "select")).toEqual([]);
  expect(choice()).toMatchObject({
    className: "b-select",
    "aria-label": "Messages from other bots: Every bot",
    "aria-describedby": "bot-messages-line",
    disabled: false,
  });
  await choose(1);
  expect(choice()["aria-label"]).toBe("Messages from other bots: Every bot except…");
  expect(switches()).toBe(1);
});

it("#5127: the menu of who may message a bot can't be used by a person who can't change the bot", async () => {
  await draw(OTTO, async () => {}, false);
  expect(choice().disabled).toBe(true);
});

it("#5127: a choice of who may message a bot that is refused says why in its line, and can be made again", async () => {
  const asked: (BotClosedTo | null)[] = [];
  let refuse = (_: Error) => {};
  await draw(OTTO, (closedTo) => {
    asked.push(closedTo);
    return new Promise((_, reject) => (refuse = reject));
  });
  await choose(2);
  expect(asked).toEqual(["all"]);
  expect(choice().disabled).toBe(true);
  await act(async () => refuse(new Error("This bot was changed on another device.")));
  expect(line()).toBe("This bot was changed on another device.");
  expect(choice()).toMatchObject({
    "aria-label": "Messages from other bots: Every bot",
    disabled: false,
  });
  await choose(2);
  expect(asked).toEqual(["all", "all"]);
  expect(line()).toBe("Any of your other bots can message Otto.");
});
