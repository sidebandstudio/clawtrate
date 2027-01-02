// The open Memory page and About you follow what another device or a run changed, on a real
// in-process engine with a second device on it.
import {
  gatewayStamp,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type MemoryItems,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import { noteMemoryChanged } from "../src/memory/memory-changes.ts";
import { AboutYouPage } from "../src/settings/AboutYouPage.tsx";
import {
  act,
  bridgeFor,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
vi.stubGlobal("cancelAnimationFrame", () => {});

const nothing = () => {};

/** Ada's Memory page, or with `aboutYou` the profile's, on one device, and a phone on the engine. */
async function open(aboutYou = false) {
  const { address, clock } = await engine([]);
  const [me, phone] = [await peer(address), await peer(address)];
  const botId = await bot(me, "Ada");
  await until(phone.client, () => phone.client.bot(botId));
  const add = (text: string, scope: "bot" | "personal" = "bot") =>
    act(() =>
      phone.apply({
        type: "addMemoryItem",
        ...{ botId, scope, text, stamp: gatewayStamp(phone.client.state.connection) },
      }),
    );
  await add("Water at dawn.");
  await add("Likes tea.", "personal");
  // What the engine held back of those is told, and the next change is told at once.
  const settle = async () => {
    for (let n = 0; n < 2; n++)
      await act(async () => {
        clock.advance(1_000);
      });
  };
  await settle();
  const real = bridgeFor(me);
  let hold: Promise<void> | null = null;
  const sent: string[] = [];
  let losing = false;
  const said: string[] = [];
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      sent.push(command.type);
      if (command.type === "readMemoryItemSource") await hold;
      if (command.type !== "editMemoryItemSource" || !losing) return real.invoke(command);
      losing = false;
      await real.invoke(command);
      me.sockets.at(-1)!.socket.terminate();
      throw new Error("The connection dropped.");
    },
  } as ClawtrateBridge;
  function Page({ visible }: { visible: boolean }) {
    const { connection } = useClawtrateState();
    return aboutYou
      ? createElement(AboutYouPage, {
          ...{ connection, announce: nothing, onList: nothing, onBusy: nothing },
        })
      : createElement(EngineMemory, {
          ...{ botId, connection, visible, name: "Ada", missingFolder: undefined },
          ...{ announce: (line: string) => void said.push(line), onBack: nothing },
        });
  }
  const draw = (visible: boolean) =>
    createElement(BridgeProvider, { bridge, children: createElement(Page, { visible }) });
  let tree!: Renderer;
  await act(async () => {
    tree = create(draw(true));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const text = () => drawnText(tree.root);
  const shows = (words: string) => waitUntil(() => text().includes(words), words);
  await shows("Likes tea.");
  return {
    ...{ add, settle, shows, text, said },
    /** The engine saves the next edit, and the connection drops before its answer. */
    loseSave: () => (losing = true),
    online: () => me.client.state.connection.status === "connected",
    reconnect: () =>
      act(async () => {
        me.clock.advance(60_000);
      }),
    /** Changes the bot's own memory on the phone. */
    edit: async (text: string) => {
      const { items } = await phone.apply({ type: "listMemoryItems", botId });
      const { id, revision, entryId } = items.find((item) => item.scope === "bot")!;
      await act(() =>
        phone.apply({
          ...{ type: "editMemoryItemSource", botId, id, revision: revision!, text },
          ...(entryId !== undefined && { entryId }),
          stamp: gatewayStamp(phone.client.state.connection),
        }),
      );
    },
    lists: () => sent.filter((type) => /^list(Memory|Profile)Items$/.test(type)).length,
    show: (visible: boolean) => act(async () => tree.update(draw(visible))),
    holdSource: (until: Promise<void>) => (hold = until),
    field: () => tree.root.findAll((node) => node.type === "textarea")[0],
    submit: () =>
      act(async () => {
        const [form] = tree.root.findAll((node) => node.type === "form");
        (form!.props.onSubmit as (event: unknown) => void)({ preventDefault: nothing });
      }),
    pressLast: (name: string) =>
      act(async () => {
        const button = tree.root
          .findAll((node) => node.type === "button" && textOf(node) === name)
          .at(-1)!;
        (button.props.onClick as (event: unknown) => void)({ currentTarget: null });
      }),
    press: (name: string) =>
      act(async () => {
        const button = tree.root.findAll(
          (node) => node.type === "button" && textOf(node).includes(name),
        )[0]!;
        (button.props.onClick as (event: unknown) => void)({ currentTarget: null });
      }),
  };
}

it("#8482: the open Memory page shows what a phone added, in the profile too, with the words being typed left", async () => {
  const page = await open();
  await page.press("Edit");
  await waitUntil(() => page.field() !== undefined, "the editor");
  const field = page.field()!;
  await act(async () =>
    (field.props.onChange as (event: unknown) => void)({ target: { value: "Mint." } }),
  );
  await page.add("Never in rain.");
  await page.shows("Never in rain.");
  await page.settle();
  await page.add("Likes jazz.", "personal");
  await page.shows("Likes jazz.");
  expect(page.field()!.props.value).toBe("Mint.");
});

it("#9483: a memory saved as the connection dropped shows as saved, never as changed meanwhile", async () => {
  const page = await open();
  const type = async (value: string) => {
    await waitUntil(() => page.field() !== undefined, "the editor");
    await act(async () =>
      (page.field()!.props.onChange as (event: unknown) => void)({ target: { value } }),
    );
  };
  await page.pressLast("Edit");
  await type("Water at **dusk**.");
  page.loseSave();
  await page.submit();
  await page.shows("The connection dropped.");
  await waitUntil(() => !page.online(), "the drop");
  expect(page.field()!.props.value).toBe("Water at **dusk**.");
  await page.reconnect();
  await page.shows("Water at dusk.");
  await waitUntil(() => page.field() === undefined, "the editor to close");
  expect(page.text()).not.toContain("changed while you were editing");
  expect(page.text()).not.toContain("The connection dropped.");
  expect(page.said).toEqual(["Memory saved"]);

  // Another device's words aren't the draft: it stays, and says so.
  await page.pressLast("Edit");
  await type("Water at noon.");
  await page.edit("Water at night.");
  await page.settle();
  await page.shows("Ada's memory changed while you were editing. Your text is kept here.");
  await page.settle();
  expect(page.field()!.props.value).toBe("Water at noon.");
});

it("#8482: Settings' About you shows what a phone added to the profile", async () => {
  const page = await open(true);
  const lists = page.lists();
  await page.add("Never in rain.");
  expect(page.lists()).toBe(lists);
  await page.add("Likes jazz.", "personal");
  await page.shows("Likes jazz.");
});

it("#8482: several changes at once are two reads of the open page, and a page out of sight reads nothing", async () => {
  const page = await open();
  let lists = page.lists();
  for (let n = 0; n < 5; n++) await page.add(`Bed ${n}.`);
  await page.settle();
  await page.shows("Bed 4.");
  expect(page.lists()).toBe(lists + 2);
  await page.settle();
  await page.show(false);
  lists = page.lists();
  await page.add("Seen later.");
  expect(page.lists()).toBe(lists);
  await page.show(true);
  await page.shows("Seen later.");
});

it("#8482: an Edit just pressed still opens when a phone adds another memory meanwhile", async () => {
  const page = await open();
  const source = Promise.withResolvers<void>();
  page.holdSource(source.promise);
  await page.press("Edit");
  await page.add("Water the beans.");
  await page.shows("Water the beans.");
  expect(page.field()).toBeUndefined();
  await act(async () => source.resolve());
  await waitUntil(() => page.field() !== undefined, "the editor");
  expect(page.field()!.props.value).toBe("Likes tea.");
});

it("#8114: Stop sharing a missing note asks the engine this window shows, and its line goes", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me, "Ada");
  const real = bridgeFor(me);
  const team: BotTeam = {
    id: "homes",
    name: "Homes",
    goal: null,
    leadBotId: botId,
    example: null,
    revision: 1,
    route: "lead",
    chatKey: null,
    members: [{ botId, role: "" }],
  };
  const state = { ...real.getState(), botTeams: [team] };
  const share = { teamId: team.id, entryId: "gone" };
  const stops: BridgeCommand[] = [];
  const bridge = {
    ...real,
    getState: () => state,
    subscribe: () => nothing,
    invoke: async (command: BridgeCommand) => {
      if (command.type === "unshareMemoryItem") return void stops.push(command);
      if (command.type !== "listMemoryItems") return real.invoke(command);
      const list = await real.invoke(command);
      return stops.length > 0 ? list : { ...list, missingShares: [share] };
    },
  } as unknown as ClawtrateBridge;
  const { connection } = state;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(EngineMemory, {
          ...{ botId, connection, visible: true, name: "Ada", missingFolder: undefined },
          ...{ announce: nothing, onBack: nothing },
        }),
      }),
    );
  });
  onTestFinished(() => act(() => tree.unmount()));
  const stop = () =>
    tree.root.findAllByProps({ "aria-label": "Stop sharing the missing note with Homes" })[0];
  await waitUntil(() => stop() !== undefined, "the missing note");
  await act(async () => (stop()!.props.onClick as () => void)());
  expect(stops).toEqual([{ type: "unshareMemoryItem", ...share, stamp: gatewayStamp(connection) }]);
  await waitUntil(() => stop() === undefined, "the list without it");
});

it.each([
  { kept: true, then: "the keyboard goes to its Stop sharing" },
  { kept: false, then: "without its sharing it is said once" },
])(
  "#9506: a list asked for before Undo and answered with it isn't the note's return: $then",
  async ({ kept }) => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada");
    const real = bridgeFor(me);
    await real.invoke({
      type: "addMemoryItem",
      ...{
        botId,
        scope: "bot",
        text: "Likes tea.",
        stamp: gatewayStamp(me.client.state.connection),
      },
    });
    const team: BotTeam = {
      id: "homes",
      name: "Homes",
      goal: null,
      leadBotId: botId,
      example: null,
      revision: 1,
      route: "lead",
      chatKey: null,
      members: [{ botId, role: "" }],
    };
    const state = { ...real.getState(), botTeams: [team] };
    let forgotten = false;
    let back = false;
    let hold: Promise<void> | null = null;
    const lists: string[][] = [];
    const bridge = {
      ...real,
      getState: () => state,
      subscribe: () => nothing,
      invoke: async (command: BridgeCommand) => {
        const held = hold;
        const answer = await real.invoke(command);
        if (command.type === "removeMemoryItem") forgotten = true;
        if (command.type === "putMemoryItemBack") back = true;
        if (command.type !== "listMemoryItems") return answer;
        const list = answer as MemoryItems;
        const sharedWith = kept || !forgotten ? [team.id] : [];
        await held;
        lists.push(list.items.map((item) => item.text));
        return { ...list, items: list.items.map((item) => ({ ...item, sharedWith })) };
      },
    } as unknown as ClawtrateBridge;
    const said: string[] = [];
    const announce = (words: string) => void said.push(words);
    const focused: unknown[] = [];
    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(EngineMemory, {
            ...{ botId, connection: state.connection, visible: true, name: "Ada" },
            ...{ missingFolder: undefined, announce, onBack: nothing },
          }),
        }),
        {
          createNodeMock: ({ props }: { props: Record<string, unknown> }) => ({
            contains: () => false,
            focus: () => void focused.push(props["aria-label"]),
          }),
        },
      );
    });
    onTestFinished(() => act(() => tree.unmount()));
    const button = (name: string) =>
      tree.root.findAll((node) => node.type === "button" && textOf(node) === name)[0];
    const press = (name: string) => (button(name)!.props.onClick as (event: unknown) => void)({});
    await waitUntil(() => button("Forget") !== undefined, "the note");
    await act(async () => press("Forget"));
    await waitUntil(
      () => button("Forget") === undefined && !!button("Undo"),
      "the list without it",
    );
    said.length = 0;
    focused.length = 0;
    // News of a change asks for the list again. Its answer comes in with the one to Undo, before
    // the page is drawn again.
    const before = lists.length;
    const late = Promise.withResolvers<void>();
    hold = late.promise;
    await act(async () => noteMemoryChanged());
    hold = null;
    await act(async () => {
      late.resolve();
      await vi.waitFor(() => expect(lists.length).toBe(before + 1));
      press("Undo");
      await vi.waitFor(() => expect(back).toBe(true));
      await new Promise((next) => setTimeout(next));
    });
    await waitUntil(() => button("Forget") !== undefined, "the note again");
    expect(lists.slice(before)).toEqual([[], ["Likes tea."]]);
    expect(focused).toEqual(kept ? ["Shared with Homes. Stop sharing"] : []);
    expect(said).toEqual(kept ? [] : ["Memory saved"]);
  },
);
