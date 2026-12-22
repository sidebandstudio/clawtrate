// Undo on a bot's change to its own settings, pressed on the real line over a stand-in bridge: it
// stays after a failure that may pass, and goes after a refusal that won't.
import type { ClawtrateBridge, EngineLine } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingLine } from "../src/bots/SettingLine.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const state = {
  connection: { status: "connected", canManage: true, gatewayId: "engine-a", target: 1 },
};
/** Each Undo sent, held until the test answers it. */
const sent: { command: unknown; answer(): void; refuse(words: string, kind?: string): void }[] = [];
const bridge = {
  invoke: (command: unknown) =>
    new Promise((answer, reject) =>
      sent.push({
        command,
        answer: () => answer(undefined),
        refuse: (words, kind) => reject(Object.assign(new Error(words), kind && { kind })),
      }),
    ),
} as unknown as ClawtrateBridge;
vi.mock("../src/bridge.tsx", () => ({
  useBridge: () => bridge,
  useClawtrateState: () => state,
}));

const line: Extract<EngineLine, { kind: "bot-setting-changed" }> = {
  kind: "bot-setting-changed",
  botId: "ada",
  changeId: "c1",
  setting: "instructions",
  undone: false,
};

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  sent.length = 0;
});
const show = () =>
  act(() => {
    tree = create(createElement(SettingLine, { line, bot: "Ada" }));
  });
/** The record says the change is undone. */
const undone = () =>
  act(() =>
    tree!.update(createElement(SettingLine, { line: { ...line, undone: true }, bot: "Ada" })),
  );
const button = () => tree!.root.findAll((node) => node.type === "button")[0];
const press = () => act(() => (button()!.props.onClick as () => void)());
const said = () =>
  [tree!.root.findAll((node) => node.props.role === "status")[0]!.props.children]
    .flat()
    .filter((child) => typeof child === "string")
    .join("");

describe("#4239: Undo on a bot's change to its own settings", () => {
  it("#4239: after a failure that may pass, Undo stays on the line and can be pressed again", async () => {
    await show();
    await press();
    expect(said()).toContain("Putting back Ada's earlier instructions…");
    expect(button()).toBeUndefined();
    await act(async () =>
      sent[0]!.refuse("the change couldn't be saved. Try again.", "undo-unfinished"),
    );
    expect(said()).toBe(
      "Ada changed its instructions. Undo didn't go through: " +
        "the change couldn't be saved. Try again.",
    );
    expect(button()).toBeDefined();

    await press();
    expect(sent.map(({ command }) => command)).toMatchObject([
      { type: "undoBotSetting", botId: "ada", changeId: "c1" },
      { type: "undoBotSetting", botId: "ada", changeId: "c1" },
    ]);
    expect(said()).not.toContain("didn't go through");
    await act(async () => sent[1]!.answer());
    await undone();
    expect(said()).toBe("Ada's earlier instructions are back.");
    expect(button()).toBeUndefined();
  });

  it("#4239: after a refusal that won't pass, Undo goes and the line says why", async () => {
    await show();
    await press();
    await act(async () => sent[0]!.refuse("There is nothing to undo."));
    expect(said()).toBe(
      "Ada changed its instructions. Undo didn't go through: There is nothing to undo.",
    );
    expect(button()).toBeUndefined();
  });
});
