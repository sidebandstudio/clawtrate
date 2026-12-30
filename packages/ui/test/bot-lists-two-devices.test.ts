// A bot's rules, its files and the bots that can't message it, changed on the Mac's own pages while
// another device's change has reached the app and the page isn't drawn again yet: the page as drawn,
// its press through the bridge's parser and the engine's client, to a real engine in this process.
import {
  initialState,
  parseBridgeCommand,
  type BridgeCommand,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotRules } from "../src/bots/BotRules.tsx";
import { BotSettings } from "../src/bots/BotSettings.tsx";
import { act, bridgeFor, create, type Instance, type Renderer } from "./rail-harness.ts";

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

const press = (node: Instance | undefined) =>
  act(async () => (node!.props.onClick as () => void)());
const button = (label: string) =>
  tree!.root.findAll((node) => node.type === "button" && node.props["aria-label"] === label)[0];
const saying = (words: string) =>
  tree!.root.findAll((node) => node.type === "button" && node.props.children === words)[0];

/** Ada's Settings as the Mac drew them, denied `mail` with Otto left out, never drawn again. */
async function drawn() {
  const { address } = await engine([]);
  const [mac, other] = [await peer(address), await peer(address)];
  const ada = await bot(mac);
  const [otto, pip] = [await bot(mac, "Otto"), await bot(mac, "Pip")];
  const send = (me: Peer, command: object) =>
    me.apply({ ...command, botId: ada, stamp: stamp(me.client) } as unknown as BridgeCommand);
  await send(mac, { type: "setBotRules", rules: { deny: ["mcp__mail"] } });
  await send(mac, { type: "setBotClosedTo", closedTo: [otto] });
  for (const me of [mac, other])
    await until(me.client, () => me.client.bot(ada)?.closedTo && me.client.bot(ada)?.rules);
  const state = mac.client.state;
  const bridge: ClawtrateBridge = {
    ...bridgeFor(mac),
    getState: () => state,
    subscribe: () => () => {},
    invoke: ((command: unknown) =>
      mac.apply(parseBridgeCommand(command))) as ClawtrateBridge["invoke"],
  };
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(BotSettings, {
          bot: state.bots.find((each) => each.id === ada)!,
          accounts: state.accounts,
          bots: state.bots,
          tasks: [],
          transcripts: {},
          connection: state.connection,
          visible: true,
          announce: () => {},
        }),
      }),
    );
  });
  const theirs = async (command: object, arrived: () => unknown) => {
    await send(other, command);
    await until(mac.client, () => arrived());
  };
  return { other, ada, otto, pip, theirs, now: () => mac.client.bot(ada) };
}

const openRules = () => press(tree!.root.findAllByProps({ "data-bs": "rules" })[0]);

it("#7161: saving another rule keeps unsaved file choices until the saved files change", async () => {
  const entries = ["one.md", "two.md"].map((path) => ({ name: path, path, kind: "file" }));
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: async () => ({ entries }),
  } as unknown as ClawtrateBridge;
  const save = vi.fn(async () => {});
  const page = (deny: string[], writeOnly: string[]) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(BotRules, {
        bot: {
          id: "ada",
          name: "Ada",
          emoji: null,
          avatarUrl: null,
          theme: null,
          model: null,
          isDefault: false,
          permissions: "ask",
          rules: {
            deny,
            writeOnly,
            status: { deny: { shell: "enforced" }, writeOnly: "enforced" },
          },
        },
        name: "Ada",
        agent: "claude",
        decides: undefined,
        admin: true,
        changed: { rules: null, allowed: null },
        save,
        remove: async () => {},
        onBack: () => {},
      }),
    });
  await act(async () => {
    tree = create(page(["shell"], []));
  });
  const boxes = () => tree!.root.findAllByProps({ type: "checkbox" });
  const ticked = () => boxes().map((box) => box.props.checked);
  const tick = async (at: number, checked: boolean) =>
    act(async () => {
      const change = boxes()[at]!.props.onChange as (event: {
        target: { checked: boolean };
      }) => void;
      change({ target: { checked } });
    });
  await tick(0, true);
  await tick(1, true);
  expect(ticked()).toEqual([true, true]);
  await press(button("Remove Can't run programs on this computer"));
  expect(save).toHaveBeenCalledWith({ deny: [], writeOnly: [] }, "Rule removed", undefined);
  await act(async () => tree!.update(page([], [])));
  expect(ticked()).toEqual([true, true]);
  const [pick] = tree!.root.findAllByProps({ testId: "bot-rule-pick" });
  await act(async () => (pick!.props.onChoose as (value: string) => void)("web"));
  await press(saying("Add"));
  expect(save).toHaveBeenLastCalledWith({ deny: ["web"], writeOnly: [] }, "Rule added", undefined);
  expect(ticked()).toEqual([true, true]);
  save.mockRejectedValueOnce(new Error("Couldn’t save"));
  await press(saying("Save files"));
  expect(ticked()).toEqual([true, true]);
  await act(async () => tree!.update(page([], ["one.md"])));
  expect(ticked()).toEqual([true, false]);
  await tick(1, true);
  await tick(1, false);
  await press(saying("Save files"));
  expect(saying("Save files")!.props.disabled).toBe(true);
});

it("#4608: a rule added on the Mac's page keeps the rule and files another device set since it was drawn", async () => {
  const { other, ada, theirs, now } = await drawn();
  await openRules();
  const [pick] = tree!.root.findAllByProps({ testId: "bot-rule-pick" });
  await act(async () => (pick!.props.onChoose as (value: string) => void)("web"));
  const rules = { deny: ["mcp__mail", "shell"], writeOnly: ["habits.md"] };
  await theirs({ type: "setBotRules", rules }, () => now()?.rules?.writeOnly);
  await press(saying("Add"));
  await until(other.client, () => other.client.bot(ada)?.rules?.deny.includes("web"));
  expect(other.client.bot(ada)?.rules).toMatchObject({
    deny: ["mcp__mail", "shell", "web"],
    writeOnly: ["habits.md"],
  });
});

it("#4608: files limited on the Mac's page keep the rule another device added since it was drawn", async () => {
  const { other, ada, theirs, now } = await drawn();
  await openRules();
  const rules = { deny: ["mcp__mail", "shell"] };
  await theirs({ type: "setBotRules", rules }, () => now()?.rules?.deny.includes("shell"));
  await press(saying("Use Only these files"));
  await until(other.client, () => other.client.bot(ada)?.rules?.writeOnly);
  expect(other.client.bot(ada)?.rules).toMatchObject({ deny: rules.deny, writeOnly: [] });
});

it("#4608: a rule removed on the Mac's page keeps the one another device added since it was drawn", async () => {
  const { other, ada, theirs, now } = await drawn();
  await openRules();
  const rules = { deny: ["mcp__mail", "shell"] };
  await theirs({ type: "setBotRules", rules }, () => now()?.rules?.deny.includes("shell"));
  await press(button("Remove Can't use mail"));
  await until(other.client, () => !other.client.bot(ada)?.rules?.deny.includes("mcp__mail"));
  expect(other.client.bot(ada)?.rules?.deny).toEqual(["shell"]);
});

it("#4608: a bot switched off on the Mac's page keeps the choice another device made since it was drawn", async () => {
  const { other, ada, otto, pip, theirs, now } = await drawn();
  const cat = await bot(other, "Cat");
  await theirs({ type: "setBotClosedTo", closedTo: [otto, cat] }, () =>
    now()?.closedTo?.includes(cat),
  );
  await act(async () => {
    const row = tree!.root.findAll(
      (node) => node.props.id === `bot-messages-${pip}` && node.props.onSwitch !== undefined,
    )[0]!;
    (row.props.onSwitch as (on: boolean) => void)(false);
  });
  await until(other.client, () => other.client.bot(ada)?.closedTo?.includes(pip));
  expect(other.client.bot(ada)?.closedTo).toEqual([otto, cat, pip]);
});
