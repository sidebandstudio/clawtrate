// Memory stays open while the bot finishes a run. Only the stand-in bridge changes its files.
import { initialState, type BridgeCommand, type ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { EngineMemory } from "../src/memory/EngineMemory.tsx";
import {
  act,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

// A typed draft survives unmounting. Give each test its own engine.
let nextEngine = 0;
async function memory(fromChat?: Promise<void>) {
  const botId = "wren";
  const connection = {
    ...initialState.connection,
    engine: true as const,
    status: "connected" as const,
    canManage: true,
    gatewayId: `garden-${++nextEngine}`,
    connectedAt: 1,
    target: 1,
  };
  const path = "memory/garden/beds.md";
  let fact = "Water on Monday.";
  let note = "North bed";
  let reads = 0;
  let sources = 0;
  let state = {
    ...initialState,
    connection,
    tasksByBot: { wren: [{ key: "plan", status: "running", filesRev: 0 }] },
  };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type === "listMemoryItems")
        return {
          items: [
            {
              scope: "bot",
              text: fact,
              id: fact,
              entryId: "watering",
              revision: fact,
              file: "MEMORY.md",
              updatedAt: 1,
              source: { by: "person" },
            },
          ],
          unread: [],
        };
      if (command.type === "readMemoryItemSource") {
        sources += 1;
        const source = { text: fact, revision: fact };
        await fromChat;
        return source;
      }
      if (command.type === "listMemory") return { files: [{ path, hash: note, modifiedAt: 1 }] };
      if (command.type === "readWorkspaceFile") {
        reads += 1;
        return {
          status: "content",
          kind: "text",
          mimeType: "text/plain",
          reader: "sessions.files.get",
          facts: { name: "beds.md", path, size: note.length, updatedAt: 1, mimeType: "text/plain" },
          bytes: note.length,
          hash: note,
          transfer: { id: null, chunks: 1, data: Buffer.from(note).toString("base64") },
        };
      }
      throw new Error(command.type);
    },
  } as unknown as ClawtrateBridge;
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(EngineMemory, {
        botId,
        connection,
        name: "Wren",
        asked: fromChat ? "watering" : null,
        missingFolder: undefined,
        visible: true,
        announce: () => {},
        onBack: () => {},
      }),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(draw());
  });
  onTestFinished(() => act(() => tree.unmount()));
  return {
    edit: async (text: string) => {
      const area = tree.root.findAll((node) => node.type === "textarea")[0]!;
      await act(async () =>
        (area.props.onChange as (event: unknown) => void)({ target: { value: text } }),
      );
    },
    draft: () => tree.root.findAll((node) => node.type === "textarea")[0]?.props.value,
    press: async (name: string) => {
      const button = tree.root.findAll(
        (node) => node.type === "button" && textOf(node).includes(name),
      )[0]!;
      await act(async () =>
        (button.props.onClick as (event: unknown) => void)({ currentTarget: null }),
      );
    },
    reads: () => reads,
    sources: () => sources,
    text: () => drawnText(tree.root),
    update: async (status: string, filesRev: number, nextFact = "Water on Friday.") => {
      note = "South bed";
      fact = nextFact;
      state = { ...state, tasksByBot: { wren: [{ key: "plan", status, filesRev }] } };
      await act(async () => tree.update(draw()));
    },
  };
}

it("#7553: an open note follows a change in the bot's folder without reopening Memory", async () => {
  const page = await memory();
  await page.press("garden/beds");
  await waitUntil(() => page.text().includes("North bed"), "first note read");
  expect(page.reads()).toBe(1);
  await page.update("running", 0);
  expect(page.reads()).toBe(1);
  await page.update("running", 1);
  expect(page.reads()).toBe(2);
  await waitUntil(() => page.text().includes("South bed"), "latest note read");
  expect(page.text()).not.toContain("North bed");
});

it("#7553: Memory shows a fact the bot changed when its run ends and keeps the open draft", async () => {
  const page = await memory();
  await page.press("Edit");
  await page.edit("Check the rain.");
  await page.update("done", 0);
  expect(page.text()).toContain("Water on Friday.");
  expect(page.draft()).toBe("Check the rain.");
});

it("#7553: Edit from chat still opens once if a run ends while the source is on its way", async () => {
  const source = Promise.withResolvers<void>();
  const page = await memory(source.promise);
  expect(page.sources()).toBe(1);
  await page.update("done", 0, "Water on Monday.");
  expect(page.draft()).toBeUndefined();
  await act(async () => source.resolve());
  expect(page.draft()).toBe("Water on Monday.");
  expect(page.sources()).toBe(1);
});
