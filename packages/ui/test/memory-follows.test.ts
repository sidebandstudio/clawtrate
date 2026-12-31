// The open Memory page and About you follow what another device or a run changed, on a real
// in-process engine with a second device on it.
import { gatewayStamp, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import { AboutYouPage } from "../src/settings/AboutYouPage.tsx";
import {
  act,
  bridgeFor,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
vi.stubGlobal("cancelAnimationFrame", () => {});

const nothing = () => {};
/** Stands for the open form among a group's items. */
const FORM = "(the form)";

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
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      sent.push(command.type);
      if (command.type === "readMemoryItemSource") await hold;
      return real.invoke(command);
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
          ...{ announce: nothing, onBack: nothing },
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
  const far = bridgeFor(phone);
  const lines = (group: string) =>
    tree.root
      .findAllByProps({ "data-group": group })
      .flatMap((section) => section.findAll((node) => node.type === "li"));
  const wordsOf = (line: Instance) =>
    line.findAll((node) => node.type === "form").length > 0
      ? FORM
      : textOf(line.findAll((node) => node.type === "p")[0]!);
  const shows = (words: string) => waitUntil(() => text().includes(words), words);
  await shows("Likes tea.");
  return {
    ...{ add, settle, shows, text },
    /** The items of a group from the top, the open form among them. */
    rows: (group: string) => lines(group).map(wordsOf),
    /** The phone writes a whole file of the bot's memory. */
    write: async (path: string, content: string) => {
      const { hash } = await far.invoke({ type: "readMemory", botId, path });
      const stamp = gatewayStamp(phone.client.state.connection);
      await act(async () => {
        await far.invoke({ type: "writeMemory", botId, path, stamp, expectedHash: hash, content });
      });
      await settle();
    },
    chat: async (label: string) =>
      (await phone.apply({ type: "newTask", botId, label })).key as string,
    /** Opens the editor of the item that reads `words`. */
    edit: async (group: string, words: string) => {
      const line = lines(group).find((each) => wordsOf(each) === words)!;
      const [button] = line.findAll((node) => node.type === "button" && textOf(node) === "Edit");
      await act(async () => (button!.props.onClick as () => void)());
      await waitUntil(() => lines(group).map(wordsOf).includes(FORM), "the editor");
    },
    type: (value: string) =>
      act(async () => {
        const [field] = tree.root.findAll((node) => node.type === "textarea");
        (field!.props.onChange as (event: unknown) => void)({ target: { value } });
      }),
    lists: () => sent.filter((type) => /^list(Memory|Profile)Items$/.test(type)).length,
    show: (visible: boolean) => act(async () => tree.update(draw(visible))),
    holdSource: (until: Promise<void>) => (hold = until),
    field: () => tree.root.findAll((node) => node.type === "textarea")[0],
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

it("#8713: the form of a memory being edited stays in its place, the same field, whatever happens to its file", async () => {
  const page = await open();
  const lists = async (...rows: string[]) => {
    await waitUntil(() => page.rows("bot").join("|") === rows.join("|"), rows.join(", "));
    // Made anew, it would have lost the cursor and what the keyboard was composing.
    expect(page.field() === field).toBe(true);
    expect(page.field()!.props.value).toBe("Feed my roses.");
  };
  await page.write("MEMORY.md", "- Water at dawn.\n- Feed the roses.\n- Never in rain.\n");
  await page.shows("Never in rain.");
  await page.edit("bot", "Feed the roses.");
  const field = page.field();
  await page.type("Feed my roses.");
  await lists("Water at dawn.", FORM, "Never in rain.");

  // Another memory, in the bot's other file: this one's file is as it was.
  await page.write("USER.md", "- Has a cat.\n");
  await lists("Has a cat.", "Water at dawn.", FORM, "Never in rain.");
  // One above it: the form goes on over its own item.
  await page.write(
    "MEMORY.md",
    "- Mulch in May.\n- Water at dawn.\n- Feed the roses.\n- Never in rain.\n",
  );
  await lists(
    "Has a cat.",
    "Mulch in May.",
    "Water at dawn.",
    FORM,
    "Feed the roses.",
    "Never in rain.",
  );
  // Its item in other words, then gone, and at last every one of the file.
  await page.write("MEMORY.md", "- Water at dawn.\n- Feed the lilies.\n- Never in rain.\n");
  await lists("Has a cat.", "Water at dawn.", FORM, "Feed the lilies.", "Never in rain.");
  await page.write("MEMORY.md", "- Water at dawn.\n- Never in rain.\n");
  await lists("Has a cat.", "Water at dawn.", FORM, "Never in rain.");
  await page.write("MEMORY.md", "");
  await lists("Has a cat.", FORM);
  await page.write("USER.md", "");
  await lists(FORM);
  expect(page.text()).toContain("Ada's memory changed while you were editing.");
});

it("#8713: the form of a memory being edited isn't put behind Show all by memories added above it", async () => {
  const page = await open();
  const beds = Array.from({ length: 11 }, (_, n) => `Bed ${n + 1}.`);
  const file = (notes: string[]) => notes.map((note) => `- ${note}\n`).join("");
  await page.write("MEMORY.md", file(beds));
  await page.shows("Bed 10.");
  await page.edit("bot", "Bed 10.");
  const field = page.field();
  await page.type("Bed ten.");
  await page.write("MEMORY.md", file(["Mulch.", "Compost.", ...beds]));
  await page.shows("Compost.");
  expect(page.rows("bot")).toEqual(["Mulch.", "Compost.", ...beds.slice(0, 8), FORM]);
  expect(page.field() === field).toBe(true);
  expect(page.field()!.props.value).toBe("Bed ten.");
});

it("#8713: a conversation whose only note is removed while it is edited stays among the others", async () => {
  const page = await open();
  const chats = [await page.chat("Beds"), await page.chat("Paths")];
  for (const chat of chats) await page.write(`memory/tasks/${chat}.md`, `- Note of ${chat}.\n`);
  await page.shows(`Note of ${chats[1]}.`);
  await page.shows(`Note of ${chats[0]}.`);
  // The first as they are listed, so that the other is after it.
  const [first, second] = page.rows("task") as [string, string];
  await page.edit("task", first);
  const field = page.field();
  await page.type("My words.");
  const chat = chats.find((each) => first.includes(each))!;
  await page.write(`memory/tasks/${chat}.md`, "");
  await page.shows("changed while you were editing");
  expect(page.rows("task")).toEqual([FORM, second]);
  expect(page.field() === field).toBe(true);
  expect(page.field()!.props.value).toBe("My words.");
});
