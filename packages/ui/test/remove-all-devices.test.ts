// Remove all phones and apps on this Mac's background bots (#4124): what it asks first, what it
// sends, and what it says when they couldn't be removed. Mounted, on a made-up bridge.
import {
  initialState,
  type BackgroundEngineAnswer,
  type BridgeCommand,
  type ClawtrateBridge,
  type HostInfo,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { onClick?: () => void };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ children }: { children: React.ReactNode }) =>
      react.createElement("dialog", {}, children),
  };
});
vi.stubGlobal("document", { activeElement: null });

const { BridgeProvider } = await import("../src/bridge.tsx");
const { RemoveAllDevices } = await import("../src/setup/RemoveAllDevices.tsx");

let shown: Renderer;
let asked: BridgeCommand[];
/** Mounts it for devices named so; each press is answered by the next of `answers`. */
async function mount(names: string[], answers: (BackgroundEngineAnswer | Promise<never>)[] = []) {
  asked = [];
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => initialState,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      asked.push(command);
      return answers.shift();
    },
  } as unknown as ClawtrateBridge;
  const engine = { state: "open", version: "1.5.0", sharing: true, app: "on" } as const;
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RemoveAllDevices, { engine, names }),
      }),
    );
  });
}
afterEach(() => act(() => shown.unmount()));

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const dialog = () => shown.root.findAll((node) => node.type === "dialog")[0];
const press = (label: string) =>
  act(async () => {
    const found = shown.root.findAll((node) => node.type === "button" && textOf(node) === label);
    expect(found).toHaveLength(1);
    found[0]!.props.onClick!();
  });
const REMOVE = "Remove all phones and apps";
const command = {
  type: "backgroundEngineSharingOff",
  drawn: { state: "open", app: "on" },
};

it("#4124: Remove all phones and apps asks first, with who goes, this app too, and how each comes back", async () => {
  const back =
    "Each phone or app needs a new setup code to connect again. To bring this app back, press “Turn on sharing and connect” in it on this Mac.";
  for (const [names, who] of [
    [[], "every phone and app"],
    [["iPhone"], "iPhone"],
    [["iPhone", "Tablet"], "iPhone and Tablet"],
    [["iPhone", "Tablet", "Laptop", "Studio", "Desk"], "iPhone, Tablet, Laptop and 2 more"],
  ] as const) {
    await mount([...names]);
    expect(dialog()).toBeUndefined();
    await press(REMOVE);
    expect(textOf(dialog()!)).toBe(
      `Remove all phones and apps?This disconnects ${who} from your bots on this Mac, and this app too.${back}CancelRemove all`,
    );
    await press("Cancel");
    expect(dialog()).toBeUndefined();
    expect(asked).toEqual([]);
    if (names.length < 5) await act(() => shown.unmount());
  }
});

it("#4124: its answer closes the question, or says that they may still be connected, with Try again", async () => {
  await mount(
    ["iPhone"],
    [{ kind: "failed" }, { kind: "busy", message: "Wait." }, { kind: "done" }],
  );
  await press(REMOVE);
  await press("Remove all");
  expect(textOf(dialog()!)).toContain(
    "Couldn't remove them. They may still be connected. Press Try again.",
  );
  await press("Try again");
  expect(textOf(dialog()!)).toContain("Wait.");
  await press("Try again");
  expect(dialog()).toBeUndefined();
  expect(asked).toEqual([command, command, command]);
});

it("#4124: while they are removed its button says so, and a second press does nothing", async () => {
  await mount(["iPhone"], [new Promise<never>(() => {})]);
  await press(REMOVE);
  await press("Remove all");
  await press("Removing…");
  expect(asked).toEqual([command]);
});
