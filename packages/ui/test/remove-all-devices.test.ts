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
  props: Record<string, unknown> & { onClick?: () => void; onClose?: () => void };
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
    Dialog: ({ children, onClose }: { children: React.ReactNode; onClose: () => void }) =>
      react.createElement("dialog", { onClose }, children),
  };
});
vi.stubGlobal("document", { activeElement: null });

const { BridgeProvider } = await import("../src/bridge.tsx");
const { RemoveAllDevices } = await import("../src/setup/RemoveAllDevices.tsx");

let shown: Renderer;
let asked: BridgeCommand[];
/** What it told the page of its question, each time. */
let opened: boolean[];
/** Mounts it for devices named so; each press is answered by the next of `answers`. */
async function mount(
  names: string[],
  answers: (BackgroundEngineAnswer | Promise<BackgroundEngineAnswer>)[] = [],
  computers: string[] = [],
) {
  asked = [];
  opened = [];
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
        children: createElement(RemoveAllDevices, {
          engine,
          names,
          computers,
          onOpen: (open) => void opened.push(open),
        }),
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

it("#4124: it names the computers its bots work on, which go too and have to be added again", async () => {
  for (const [computers, line] of [
    [["Studio"], "Studio will stop running bots for this Mac."],
    [["Studio", "Desk"], "Studio and Desk will stop running bots for this Mac."],
  ] as const) {
    await mount(["iPhone"], [], [...computers]);
    await press(REMOVE);
    expect(textOf(dialog()!)).toBe(
      `Remove all phones and apps?This disconnects iPhone from your bots on this Mac, and this app too.${line}Each phone, app or computer needs a new setup code to connect again. To bring this app back, press “Turn on sharing and connect” in it on this Mac.CancelRemove all`,
    );
    if (computers.length === 1) await act(() => shown.unmount());
  }
});

it("#4124: when nothing was sent, as the engine wasn't as shown, it says so and the page keeps the question", async () => {
  await mount(["iPhone"], [{ kind: "changed" }, { kind: "done" }]);
  await press(REMOVE);
  await press("Remove all");
  expect(textOf(dialog()!)).toContain(
    "Couldn't remove them. They may still be connected. Press Try again.",
  );
  expect(opened.at(-1)).toBe(true);
  await press("Try again");
  expect(dialog()).toBeUndefined();
  expect(opened.at(-1)).toBe(false);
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

it("#7048: removing all devices keeps the sheet open until a reply and allows dismissal after failure", async () => {
  const reply = Promise.withResolvers<BackgroundEngineAnswer>();
  await mount(["Tablet"], [reply.promise]);
  await press(REMOVE);
  await press("Remove all");
  const cancel = () =>
    dialog()!.findAll((node) => node.type === "button" && textOf(node) === "Cancel")[0]!;
  expect(cancel().props.disabled).toBe(true);
  await act(() => dialog()!.props.onClose!());
  expect(opened.at(-1)).toBe(true);
  await press("Removing…");
  expect(asked).toEqual([command]);
  await act(async () => reply.resolve({ kind: "failed" }));
  expect(cancel().props.disabled).toBe(false);
  await act(() => dialog()!.props.onClose!());
  expect(dialog()).toBeUndefined();
});
