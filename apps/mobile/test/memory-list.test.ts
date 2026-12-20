import type { MemoryEntry } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { MemoryList } from "../src/components/MemoryList.tsx";
import { folderWords } from "../../../packages/ui/src/live.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

vi.mock("react-native", () => ({
  Alert: { prompt: () => {} },
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (id: string, scope: MemoryEntry["scope"]): MemoryEntry => ({
  id,
  scope,
  file: scope === "personal" ? "USER.md" : "MEMORY.md",
  text: `Item ${id}`,
  source: { by: "person" },
  updatedAt: 1,
});

const items = [item("p1", "personal"), item("b1", "bot")];
const missing = folderWords({ name: "Otto", missingFolder: "/Volumes/Work/bots/otto" });

const list = (missingFolder: typeof missing) =>
  createElement(MemoryList, {
    items,
    bot: "Otto",
    usesProfile: true,
    canEdit: true,
    missingFolder,
    inRail: false,
    clean: (text) => text,
    botName: () => null,
    taskName: () => null,
    change: async () => {},
    add: async () => {},
  });

const buttons = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === ("Button" as never));
const off = (node: ReactTestInstance) => modifierOf(node.props, "disabled") === true;
const words = (root: ReactTestInstance) =>
  root
    .findAll((node) => node.type === ("Text" as never))
    .map((node) => node.props.children as unknown);

it("F-762: memory on iPhone says the folder is missing and offers no change, Undo included, until it is back", async () => {
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(list(undefined));
  });
  const root = renderer.root;
  const forget = buttons(root).find((node) => node.props.label === "Forget")!;
  await act(async () => forget.props.onPress({ nativeEvent: {} }));
  expect(buttons(root).some(off)).toBe(false);
  expect(root.findAll((node) => node.props.testID === "memory-undo")).toHaveLength(1);

  await act(async () => renderer.update(list(missing)));
  expect(words(root)).toContain(
    "Otto's folder is missing. Put it back at /Volumes/Work/bots/otto, or remove Otto.",
  );
  // Edit and Forget on every row, each group's Add, and the past Forget's Undo.
  const all = buttons(root);
  expect(all.map((node) => node.props.label ?? node.props.testID)).toEqual(
    expect.arrayContaining(["Edit", "Forget", "Add", "Undo"]),
  );
  expect(all.every(off)).toBe(true);

  await act(async () => renderer.update(list(undefined)));
  expect(buttons(root).some(off)).toBe(false);
});
