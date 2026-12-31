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
async function openFile(
  admin: boolean,
  gone: boolean,
  read?: (list: BotReferences) => Promise<string>,
) {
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
        if (read) return { name: command.name, text: await read(listed) };
        if (gone) listed.files = [];
        throw new Error("Cannot read trip.txt");
      }
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  const nothing = () => {};
  const page = (activity: string) =>
    createElement(KnowledgePage, {
      ...{ botId: "ada", name: "Ada", usesProfile: true, visible: true, admin, connection },
      ...{ activity, show: null, changes: { by: () => null, gone: () => [] } },
      ...{ announce: nothing, onBack: nothing, onShow: nothing },
    });
  let activity = 0;
  const draw = () => createElement(BridgeProvider, { bridge, children: page(String(activity++)) });
  let tree!: Renderer;
  await act(async () => {
    tree = create(draw());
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
  return {
    press,
    text: () => drawnText(tree.root),
    refresh: async (files: BotReferences["files"]) => {
      listed.files = files;
      await act(async () => tree.update(draw()));
    },
  };
}

async function knowledge(admin: boolean, gone: boolean) {
  return (await openFile(admin, gone)).text();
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

it("#7953: a replacement closes the old preview and removal question before another Remove", async () => {
  let words = "Friday";
  const page = await openFile(true, false, async () => words);
  await page.press("Options for trip.txt");
  await page.press("Remove");
  const file = { name: "trip.txt", size: 6, addedAt: 1 };
  await page.refresh([file]);
  expect(page.text()).toContain("Friday");
  expect(page.text()).toContain("Remove file");

  words = "Monday";
  await page.refresh([{ ...file, addedAt: 2 }]);
  expect(page.text()).not.toContain("Friday");
  expect(page.text()).not.toContain("Remove file");
  await page.press("View file");
  expect(page.text()).toContain("Monday");
  await page.refresh([{ ...file, addedAt: 2, missing: true }]);
  expect(page.text()).not.toContain("Monday");
});

it("#7953: a late read cannot reopen a file after its row was replaced or went away", async () => {
  const file = { name: "trip.txt", size: 4, addedAt: 1 };
  for (const files of [[{ ...file, addedAt: 2 }], []]) {
    let answer!: (text: string) => void;
    const page = await openFile(
      true,
      false,
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    await page.refresh(files);
    await act(async () => answer("Friday"));
    expect(page.text()).not.toContain("Friday");
    await page.refresh([file]);
    expect(page.text()).not.toContain("Friday");
  }
});

it("#7953: View checks the row again before showing a replacement read by name", async () => {
  const page = await openFile(true, false, async (list) => {
    list.files = [{ name: "trip.txt", size: 6, addedAt: 2 }];
    return "Monday";
  });
  expect(page.text()).not.toContain("Monday");
  await page.press("Options for trip.txt");
  await page.press("Remove");
  expect(page.text()).toContain("Remove file");
  expect(page.text()).not.toContain("Monday");
  await page.press("Cancel");
  await page.press("View file");
  expect(page.text()).toContain("Monday");
});

it("#8256: removing an About you memory warns that every bot using the profile loses it", async () => {
  const page = await openFile(true, false, async (list) => {
    list.memory[0]!.scope = "personal";
    return "Pack";
  });
  await page.press("Options for Likes tea.");
  await page.press("Remove");
  expect(page.text()).toContain("Remove this from About you for every bot that uses your profile?");
});
