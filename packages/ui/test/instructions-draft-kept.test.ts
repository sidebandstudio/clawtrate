// Unsaved instructions outlive a closed window and a reload (#2950, F-739): the page is mounted,
// typed in, and mounted again from a fresh copy of its module on the same storage, the way a reload
// starts over. Mounted through the real component on a stand-in bridge. Every name is made up.
import type { ClawtrateBridge, InstructionRead } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = (name: InstructionRead["name"], text: string): InstructionRead => ({
  name,
  missing: false,
  hash: "0".repeat(64),
  guide: "",
  text,
  tooLong: false,
  lines: text.split("\n").length,
  updatedAt: null,
});
const connection = {
  status: "connected",
  gatewayId: "engine-a",
  target: 1,
  connectedAt: 1,
  canAdmin: true,
  engine: true,
  gatewayUrl: null,
  deviceId: null,
} as const;
const state = {
  connection,
  bots: [{ id: "pip", name: "Pip" }],
  discovery: { botsRead: { gatewayId: "engine-a", target: 1, connectedAt: 1 } },
  accounts: { bindings: [] },
};
const writes: string[] = [];
const bridge = {
  invoke: async (command: { type: string; name?: InstructionRead["name"]; content?: string }) => {
    if (command.type === "readBotInstructions")
      return [read("AGENTS.md", "Waters the beds."), read("SOUL.md", "Calm.")];
    if (command.type === "writeBotInstruction") {
      writes.push(command.content!);
      return { outcome: "written", file: read(command.name!, command.content!), at: 1 };
    }
    throw new Error(command.type);
  },
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
});
afterAll(() => vi.unstubAllGlobals());

let tree: Renderer | null = null;
beforeEach(() => {
  storage.clear();
  writes.length = 0;
});
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

/** The page as a reload draws it: a fresh module, so nothing is left in its memory. */
async function open() {
  if (tree) await act(async () => tree!.unmount());
  vi.resetModules();
  const page = await import("../src/bots/Instructions.tsx");
  await act(async () => {
    tree = create(
      createElement(page.BotInstructions, {
        botId: "pip",
        name: "Pip",
        connection: connection as never,
        info: { readOnly: false } as never,
        visible: true,
        announce: () => {},
        onBack: () => {},
      }),
      { createNodeMock: () => ({ focus() {} }) },
    );
  });
  return page;
}
const field = () => tree!.root.findAll((node) => node.props.id === "instructions-AGENTS-md")[0]!;
const button = (words: string) =>
  tree!.root.findAll(
    (node) => node.props.type === "button" && [node.props.children].flat().includes(words),
  )[0];
const type = (text: string) =>
  act(async () =>
    (field().props.onChange as (event: unknown) => void)({ target: { value: text } }),
  );
const press = (words: string) => act(async () => (button(words)!.props.onClick as () => void)());

describe("F-739: unsaved instructions are kept across a closed window and a reload", () => {
  it("F-739: a reload opens on the draft with Save on, and Discard changes drops it", async () => {
    await open();
    await type("Plans my week.");
    const page = await open();
    expect(field().props.value).toBe("Plans my week.");
    expect(button("Save")!.props.disabled).toBe(false);
    expect(button("Discard changes")).toBeDefined();
    expect(page.hasUnsaved("engine-a", "pip")).toBe(true);

    await press("Discard changes");
    expect(field().props.value).toBe("Waters the beds.");
    await open();
    expect(field().props.value).toBe("Waters the beds.");
    expect(button("Save")!.props.disabled).toBe(true);
    expect(button("Discard changes")).toBeUndefined();
  });

  it("F-739: Save drops the kept draft once the save is read back", async () => {
    await open();
    await type("Plans my week.");
    await open();
    await press("Save");
    expect(writes).toEqual(["Plans my week."]);
    const page = await open();
    expect(page.hasUnsaved("engine-a", "pip")).toBe(false);
    expect(button("Save")!.props.disabled).toBe(true);
  });

  it("F-739: a deleted bot's draft is dropped, and another machine's is its own", async () => {
    await open();
    await type("Plans my week.");
    const page = await open();
    expect(page.hasUnsaved("engine-b", "pip")).toBe(false);
    page.forgetInstructions("engine-a", "pip");
    expect((await open()).hasUnsaved("engine-a", "pip")).toBe(false);
    expect(field().props.value).toBe("Waters the beds.");
  });

  it("F-040: instructions over the save limit warn before saving, disable Save, and keep what was typed", async () => {
    await open();
    const oversized = "a".repeat(80_000);
    await type(oversized);
    const alerts = tree!.root.findAll((node) => node.props.role === "alert");
    expect(alerts.map((node) => node.props.children)).toContain(
      "These instructions are too long to save. Shorten them by about a fifth.",
    );
    expect(button("Save")!.props.disabled).toBe(true);
    expect(field().props.value).toBe(oversized);
    expect(writes).toEqual([]);
    await type("Short enough.");
    expect(tree!.root.findAll((node) => node.props.role === "alert")).toEqual([]);
    expect(button("Save")!.props.disabled).toBe(false);
  });
});
