import { initialState, type MemoryEntry, type MemoryFile } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { memoryEdits } from "../../../packages/ui/src/memory/memory-edits.ts";
import { MemoryList } from "../src/components/MemoryList.tsx";
import { folderWords } from "../../../packages/ui/src/live.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
  },
}));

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

const list = (
  missingFolder: typeof missing,
  more: { items?: MemoryEntry[]; files?: MemoryFile[]; open?: (path: string) => void } = {},
) =>
  createElement(MemoryList, {
    items: more.items ?? items,
    bot: {
      name: "Otto",
      usesProfile: true,
      missingFolder,
      files: more.files ?? [],
      open: more.open ?? (() => {}),
    },
    canEdit: true,
    inRail: false,
    state: initialState,
    runtime: { redact: (text) => text, redactExcerpt: (text) => text },
    edits: memoryEdits(vi.fn(), "otto", initialState.connection),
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

const NOW = new Date(2026, 11, 24, 12).getTime();
const file = (path: string, modifiedAt: number | null): MemoryFile => ({
  path,
  hash: "a1",
  modifiedAt,
});
// Each note's row, in order: its name and, when it has one, its day.
const noteRows = (root: ReactTestInstance) =>
  buttons(root)
    .filter((node) => String(node.props.testID).startsWith("memory-note-"))
    .map((node) =>
      node
        .findAll((each) => each.type === ("Text" as never))
        .map((each) => each.props.children as string),
    );

async function render(more: Parameters<typeof list>[1]) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  onTestFinished(() => void vi.useRealTimers());
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(list(undefined, more));
  });
  return renderer.root;
}

describe("#1649: a bot's notes on iPhone", () => {
  const files = [
    file("memory/plans/week.md", new Date(2026, 10, 9).getTime()),
    file("memory/garden.md", NOW - 86_400_000),
    file("memory/tasks/t1/notes.md", NOW),
  ];

  it("#1649: the Notes group is the last of the bot's Memory, after This conversation", async () => {
    const root = await render({
      items: [...items, { ...item("t1", "task"), taskId: "t1" }],
      files,
    });
    const sections = root.findAll((node) => node.type === ("Section" as never));
    const last = sections.at(-1)!;
    expect(words(last).slice(0, 2)).toEqual(["Notes", "Files Otto wrote for itself."]);
    expect(words(sections.at(-2)!)).toContain("This conversation");
  });

  it("#1649: notes are listed newest first, each with its day, and a conversation's are left out", async () => {
    const root = await render({ files });
    expect(noteRows(root)).toEqual([
      ["garden", "Yesterday"],
      ["plans/week", "Nov 9"],
    ]);
  });

  it("#1649: an older engine's notes, with no day, come last and show none", async () => {
    const root = await render({
      files: [file("memory/old.md", null), ...files, file("memory/older.md", null)],
    });
    expect(noteRows(root)).toEqual([
      ["garden", "Yesterday"],
      ["plans/week", "Nov 9"],
      ["old"],
      ["older"],
    ]);
  });

  it("#1649: a bot without notes of its own has no Notes heading", async () => {
    for (const shown of [[], [file("memory/tasks/t1/notes.md", NOW)]]) {
      const root = await render({ files: shown });
      expect(words(root)).not.toContain("Notes");
      expect(noteRows(root)).toEqual([]);
    }
  });

  it("#1649: a tap on a note opens it, and a note has no Edit or Forget", async () => {
    const open = vi.fn();
    const root = await render({ files, open });
    const row = root.findByProps({ testID: "memory-note-memory/garden.md" });
    expect(row.findAll((node) => node.type === ("SwipeActions" as never))).toHaveLength(0);
    expect(row.parent!.type).not.toBe("SwipeActions");
    await act(async () => row.props.onPress({ nativeEvent: {} }));
    expect(open).toHaveBeenCalledWith("memory/garden.md");
  });
});
