// About you is about the engine's original owner. A Manager can change a bot that uses it, and isn't
// offered to save there; what they typed for it before stays theirs to place.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { KnowledgePage } from "../src/bots/BotKnowledge.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import { act, create, drawnText, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();

let engines = 0;
/** Ada's Knowledge or Memory page, first as the owner sees it or as a Manager does. */
async function page(which: "knowledge" | "memory", startsAsOwner: boolean) {
  const gatewayId = `about-you-${++engines}`;
  let owner = startsAsOwner;
  let usesProfile = true;
  const sent: BridgeCommand[] = [];
  const nothing = () => {};
  const connection = (): ConnectionState => ({
    ...{ ...initialState.connection, engine: true, status: "connected", gatewayId },
    ...{ canOperate: true, canManage: true, scopes: ["read", "operate", "manage"] },
    ...(!owner && { ownersAlone: true }),
  });
  const read = () => ({
    ...{ ...initialState, connection: connection() },
    bots: [{ id: "ada", name: "Ada", usesProfile } as Bot],
  });
  let state = read();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => nothing,
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listMemoryItems") return { items: [], unread: [] };
      if (command.type === "listBotReferences") return { files: [], memory: [], steps: [] };
      if (command.type === "listMemory") return { files: [], notesError: null };
      sent.push(command);
    },
  } as unknown as ClawtrateBridge;
  const drawn = () => {
    const props = {
      ...{ botId: "ada", name: "Ada", connection: state.connection, visible: true },
      ...{ onBack: nothing, announce: nothing },
    };
    return createElement(BridgeProvider, {
      bridge,
      children:
        which === "memory"
          ? createElement(EngineMemory, { ...props, missingFolder: undefined })
          : createElement(KnowledgePage, {
              ...{ ...props, admin: true, usesProfile, activity: "", show: null, onShow: nothing },
              changes: { by: () => null, gone: () => [] },
            }),
    });
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(drawn())));
  onTestFinished(() => act(() => tree.unmount()));
  const button = (text: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" &&
        (node.props["aria-label"] === text || textOf(node).startsWith(text)),
    )[0];
  const field = () => tree.root.findAll(({ type }) => type === "textarea")[0];
  return {
    ...{ button, field },
    added: () => sent.filter(({ type }) => type === "addMemoryItem"),
    press: (text: string) => act(async () => (button(text)!.props.onClick as () => void)()),
    text: () => drawnText(tree.root),
    type: (value: string) =>
      act(async () => (field()!.props.onChange as (event: object) => void)({ target: { value } })),
    now: (next: { owner?: boolean; usesProfile?: boolean }) =>
      act(async () => {
        owner = next.owner ?? owner;
        usesProfile = next.usesProfile ?? usesProfile;
        state = read();
        tree.update(drawn());
      }),
  };
}

it("#7153: Memory offers About you to the owner alone", async () => {
  const e = await page("memory", false);
  expect(e.button("Add something Ada remembers")).toBeDefined();
  expect(e.button("Add something about you")).toBeUndefined();
  expect(e.text()).not.toContain("About you");
  await e.now({ usesProfile: false });
  expect(e.text()).not.toContain("your profile");
  await e.now({ usesProfile: true, owner: true });
  expect(e.button("Add something about you")).toBeDefined();
});

it("#7153: in Memory, a text a Manager typed for About you stays to copy or cancel, and can't be saved", async () => {
  const e = await page("memory", true);
  await e.press("Add something about you");
  await e.type("I like tea.");
  expect(e.button("Save memory")!.props.disabled).toBe(false);
  await e.now({ owner: false });
  expect(e.field()!.props.value).toBe("I like tea.");
  expect(e.text()).toContain("Only the owner can save here.");
  expect(e.button("Save memory")!.props.disabled).toBe(true);
  await e.press("Cancel");
  expect(e.text()).not.toContain("About you");
});

it("#7153: Knowledge offers a Manager the bot's own memory alone", async () => {
  const e = await page("knowledge", false);
  await e.press("Remember this");
  expect(e.button("About you")).toBeUndefined();
  await e.type("Water the beds.");
  await e.press("Remember for Ada");
  expect(e.added()).toMatchObject([{ scope: "bot", text: "Water the beds." }]);
});

it.each([
  ["for a Manager", { owner: false }, "Only the owner can save to About you."],
  ["once the bot stops using it", { usesProfile: false }, "Ada doesn't use your profile now."],
])(
  "#7153: a text typed for About you isn't put into the bot's memory %s, until that is chosen",
  async (_, change, why) => {
    const e = await page("knowledge", true);
    await e.press("Remember this");
    await e.press("About you");
    await e.type("I live by the sea.");
    await e.now(change);
    expect(e.text()).toContain(why);
    expect(e.button("About you")).toBeUndefined();
    expect(e.button("Ada remembers")!.props["aria-checked"]).toBe(false);
    expect(e.button("Remember for Ada")!.props.disabled).toBe(true);
    await e.press("Remember for Ada");
    expect(e.added()).toEqual([]);
    expect(e.field()!.props.value).toBe("I live by the sea.");
    await e.press("Ada remembers");
    expect(e.text()).not.toContain(why);
    await e.press("Remember for Ada");
    expect(e.added()).toMatchObject([{ scope: "bot", text: "I live by the sea." }]);
  },
);
