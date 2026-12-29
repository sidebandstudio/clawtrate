import {
  initialState,
  type BotReferences,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { KnowledgePage } from "../src/bots/BotKnowledge.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, drawnText, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

/** A file the bot has when the page opens. After a failed read it may still be listed. */
async function knowledge(admin: boolean, gone: boolean) {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    engine: true,
    canManage: admin,
    scopes: admin ? ["read", "operate", "manage"] : ["read", "operate"],
  };
  const state = { ...initialState, connection };
  const from = { kind: "passage" } as const;
  const listed: BotReferences = {
    files: [{ name: "trip.txt", size: 4, addedAt: 1 }],
    memory: [{ id: "tea", scope: "bot", text: "Likes tea.", from, updatedAt: 1 }],
    steps: [{ name: "pack", description: "Before a trip", from, addedAt: 1 }],
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listBotReferences") return { ...listed };
      if (command.type === "readBotReference") {
        if (gone) listed.files = [];
        throw new Error("Cannot read trip.txt");
      }
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  const nothing = () => {};
  const page = createElement(KnowledgePage, {
    ...{ botId: "ada", name: "Ada", usesProfile: true, visible: true, admin, connection },
    ...{ activity: "", show: null, changes: { by: () => null, gone: () => [] } },
    ...{ announce: nothing, onBack: nothing, onShow: nothing },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: page }));
  });
  onTestFinished(() => act(() => tree.unmount()));
  const press = async (name: string) => {
    const [button] = tree.root.findAll(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || textOf(node) === name),
    );
    await act(async () => (button!.props.onClick as () => void)());
  };
  await press("Options for trip.txt");
  await press("View file");
  return drawnText(tree.root);
}

it("#7333: a Member sees where memories and steps came from without being named as the writer", async () => {
  const page = await knowledge(false, true);
  expect(page).toContain("Remembered · For Ada · From pasted text");
  expect(page).toContain("Steps · For Ada · From pasted text");
  expect(page).not.toContain("you pasted");
});

it("#7333: a missing file suggests adding it again only where Add a file is available", async () => {
  const reader = await knowledge(false, true);
  expect(reader).toContain("trip.txt isn't in Ada's files now.");
  expect(reader).toContain("Close file");
  expect(reader).not.toContain("Add it again");
  expect(reader).not.toContain("Add a file");
  const manager = await knowledge(true, true);
  expect(manager).toContain("Add a file");
  expect(manager).toContain("Add it again above to use it.");
});

it("#7333: a Member can retry a failed read without being told to remove the file", async () => {
  const reader = await knowledge(false, false);
  expect(reader).toContain("Couldn't open trip.txt.");
  expect(reader).toContain("Try again");
  expect(reader).not.toContain("remove it");
  const manager = await knowledge(true, false);
  expect(manager).toContain("If it keeps failing, remove it and add it again.");
});
