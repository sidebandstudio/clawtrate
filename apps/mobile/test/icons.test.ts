// The app's icons drawn as the system's symbols (#3397): each keeps the colour and size it is
// given, and grows with the text up to twice its size.
import type { ActionIcon } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import * as icons from "../src/components/icons.tsx";

const WINDOW = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock("react-native", () => ({ useWindowDimensions: () => WINDOW }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function symbol(element: Parameters<typeof create>[0]) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element);
  });
  const found = renderer.root.find((node) => (node.type as unknown) === "SymbolView");
  return found.props as { name: string; tintColor: string; size: number };
}

it("#3397: every icon is a system symbol in the colour and size it is given", async () => {
  const { KindIcon: _kind, ...named } = icons;
  const names = new Set<string>();
  for (const [exported, Icon] of Object.entries(named)) {
    const drawn = await symbol(createElement(Icon, { color: "#123456", size: 20 }));
    expect(drawn, exported).toMatchObject({ tintColor: "#123456", size: 20 });
    names.add(drawn.name);
  }
  expect(names.size, "one symbol per icon").toBe(Object.keys(named).length);
  expect((await symbol(createElement(icons.BackIcon, { color: "#000" }))).name).toBe(
    "chevron.left",
  );
  expect((await symbol(createElement(icons.MoreIcon, { color: "#000" }))).name).toBe("ellipsis");
});

it("#3397: an action's kind draws the system's symbol of the same meaning", async () => {
  const kinds: ActionIcon[] = ["read", "command", "web", "clock", "helpers", "tool"];
  const drawn = [];
  for (const icon of kinds)
    drawn.push(await symbol(createElement(icons.KindIcon, { icon, color: "#000" })));
  expect(drawn.map((each) => each.name)).toEqual([
    "doc.text",
    "apple.terminal",
    "globe",
    "clock",
    "person.2",
    "wrench.and.screwdriver",
  ]);
});

it("#3397: an icon grows with the text size, and stops at twice its size", async () => {
  const sized = async (fontScale: number) => {
    WINDOW.fontScale = fontScale;
    return (await symbol(createElement(icons.ChevronIcon, { color: "#000", size: 12 }))).size;
  };
  expect(await sized(1)).toBe(12);
  expect(await sized(1.5)).toBe(18);
  expect(await sized(3.12)).toBe(24);
  WINDOW.fontScale = 1;
});
