// Slack and Discord in Settings › Connections on a device that isn't marked as the owner's: the row
// that stands in their place, mounted, with what this device's own mark is as the test says it.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type OwnMark,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ServicesOnceMarked } from "../src/connections/MarkAsYours.tsx";
import { onceMarkedLine } from "../src/connections/service-words.ts";
import { OpenSettings } from "../src/settings-close.ts";

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
type Renderer = { root: Node & { findAll(of: (node: Node) => boolean): Node[] }; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => Promise<void>): Promise<void> };

const words = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");

async function shown(mark: OwnMark, services: ("slack" | "discord")[] = ["slack", "discord"]) {
  const opens: unknown[][] = [];
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    computer: "Studio",
    otherComputer: { here: "this Mac" } as never,
  };
  const state: ClawtrateState = { ...initialState, connection };
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    info: { kind: "desktop" },
    invoke: async ({ type }: BridgeCommand) => {
      if (type !== "ownMark") throw new Error(type);
      return mark;
    },
  } as unknown as ClawtrateBridge;
  let made: Renderer;
  await act(async () => {
    const row = createElement(ServicesOnceMarked, { services });
    const page = createElement(
      OpenSettings.Provider,
      { value: (...to) => void opens.push(to) },
      row,
    );
    made = create(createElement(BridgeProvider, { bridge, children: page }));
  });
  return {
    text: words(made!.root),
    opens,
    buttons: made!.root.findAll(({ type }) => type === "button"),
  };
}

it("#9534: where this device can be marked, the row says so and Mark as yours opens the way to it", async () => {
  const { text, buttons, opens } = await shown({ kind: "offered", by: "terminal" });
  expect(text).toBe(
    "Slack and DiscordTo add Slack or Discord, mark this Mac as yours first.Mark as yours",
  );
  expect(buttons).toHaveLength(1);
  (buttons[0]!.props.onClick as () => void)();
  expect(opens).toEqual([["gateway", false, "own-mark-from-connections"]]);
});

it("#9534: where it can't be marked, the row says who can add them and where, with nothing to press", async () => {
  for (const kind of ["none", "unconfirmable", "not-administrator"] as const) {
    const { text, buttons } = await shown({ kind } as OwnMark, ["slack"]);
    expect(text).toBe(`Slack${onceMarkedLine(["slack"], null, "Studio")}`);
    expect(buttons).toEqual([]);
  }
  expect(onceMarkedLine(["slack"], null, "Studio")).toBe(
    "Only the owner can add Slack. If that's you, use Clawtrate on Studio.",
  );
});
