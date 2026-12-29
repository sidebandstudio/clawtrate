// The system's context menu as the component renderer draws it (`HeldMenu`): a plain view around
// the held item, carrying the offer the native view would show and the choice it would send.

import { act, type ReactTestInstance } from "react-test-renderer";
import { expect } from "vitest";
import type { ChatMenu, ChatMenuRow } from "../../src/presentation/chat-menu.ts";

/** A menu as it opened: its offer then, and a choice by a row's words sent as iOS sends it. */
export type HeldMenuShown = {
  menu: ChatMenu;
  /** The rows' words. */
  titles: string[];
  /** Each row's words, a submenu's after its own. */
  all: string[];
  /** Choose a row by its words, outside React's act; a submenu's row only opens it. */
  chooseNow: (title: string | RegExp) => void;
  choose: (title: string | RegExp) => Promise<void>;
};

const flat = (rows: readonly ChatMenuRow[]): ChatMenuRow[] =>
  rows.flatMap((row) => [row, ...flat(row.rows ?? [])]);

/** The menu touching and holding `node` (or its bot message actions button) opens, or undefined. */
export function heldMenu(node: ReactTestInstance): HeldMenuShown | undefined {
  let around: ReactTestInstance | null = node;
  while (around && !(typeof around.type === "string" && around.props.testID === "held-menu"))
    around = around.parent;
  if (!around) {
    const buttons = node.findAll(
      (each) => typeof each.type === "string" && each.props.testID === "message-actions",
    );
    around = buttons[0] ?? null;
  }
  const menu = around?.props.menu as ChatMenu | undefined;
  if (!around || !menu || menu.rows.length === 0) return undefined;
  const view = around;
  const chooseNow = (title: string | RegExp) => {
    const row = flat(menu.rows).find((each) =>
      typeof title === "string" ? each.title === title : title.test(each.title),
    );
    expect(row, String(title)).toBeDefined();
    if (row!.rows) return;
    let props: ReactTestInstance["props"];
    try {
      props = view.props;
    } catch {
      // Unmounted: the native view, out of its window, sends nothing.
      return;
    }
    props.onChoose({ nativeEvent: { id: row!.id, offer: menu.offer } });
  };
  return {
    menu,
    titles: menu.rows.map((row) => row.title),
    all: flat(menu.rows).map((row) => row.title),
    chooseNow,
    choose: (title) => act(async () => chooseNow(title)),
  };
}
