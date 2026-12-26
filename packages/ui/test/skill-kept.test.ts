// A bot's own skill, through the mounted editor and its draft store. The reread after Save can
// arrive after the person has already written more.
import { initialState, type BotSkillRead, type BridgeCommand } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SkillPage } from "../src/bots/BotSkills.tsx";

type Row = {
  props: Record<string, unknown>;
  findByType(type: string): Row;
  findByProps(props: Record<string, unknown>): Row;
};
type Tree = { root: Row; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Tree;
  act(work: () => void | Promise<void>): Promise<void>;
};
vi.mock("../src/bridge.tsx", () => ({ useBridge: () => bridge }));
const bridge = { invoke: vi.fn<(command: BridgeCommand) => Promise<unknown>>() };
let tree: Tree | undefined;
const original: BotSkillRead = {
  name: "tides",
  editable: true,
  made: "100",
  hash: "first",
  description: "Read the tides",
  text: "Give the next tide.",
};
const open = async (read: BotSkillRead) => {
  await act(() => tree?.unmount());
  bridge.invoke.mockResolvedValueOnce(read);
  await act(async () => {
    tree = create(
      createElement(SkillPage, {
        botId: "pip",
        name: "Pip",
        skill: read.name,
        agent: "Scripted",
        admin: true,
        unused: false,
        connection: { ...initialState.connection, engine: true, gatewayId: "one" },
        announce: vi.fn(),
        onBack: vi.fn(),
        onRemoved: vi.fn(),
      }),
    );
  });
};
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  bridge.invoke.mockReset();
});

const field = (kind: string) => tree!.root.findByType(kind).props;
const words = () => ({ description: field("input").value, text: field("textarea").value });
const type = async (description: string, text: string) => {
  for (const [kind, value] of [
    ["input", description],
    ["textarea", text],
  ] as const) {
    await act(() => (field(kind).onChange as (event: unknown) => void)({ target: { value } }));
  }
};
const save = () => tree!.root.findByProps({ children: "Save" }).props;

it("#5912: Back keeps both skill edits but a new skill with the same name and text inherits neither", async () => {
  await open(original);
  await type("Next tide", "Include the time.");
  await open(original);
  expect(words()).toEqual({ description: "Next tide", text: "Include the time." });
  expect(save().disabled).toBe(false);
  await open({ ...original, made: "200" });
  expect(words()).toEqual({ description: original.description, text: original.text });
  expect(save().disabled).toBe(true);
});

it("#5912: a delayed reread after Save keeps later edits and the next save uses the new revision", async () => {
  await open(original);
  const sent = { description: "Next tide", text: "When?" };
  await type(sent.description, sent.text);
  let reply!: (answer: BotSkillRead) => void;
  bridge.invoke.mockResolvedValueOnce(undefined).mockImplementationOnce(
    () =>
      new Promise<BotSkillRead>((resolve) => {
        reply = resolve;
      }),
  );
  await act(async () => (save().onClick as () => void)());
  expect(field("input").disabled).toBe(false);
  await type("Next two tides", "When and how high?");
  const saved = { ...original, ...sent, hash: "second" };
  await act(async () => reply(saved));
  const later = { description: "Next two tides", text: "When and how high?" };
  expect(words()).toEqual(later);
  expect(save().disabled).toBe(false);
  await open(saved);
  expect(words()).toEqual(later);
  bridge.invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ ...saved, ...later });
  await act(async () => (save().onClick as () => void)());
  expect(bridge.invoke).toHaveBeenCalledWith(
    expect.objectContaining({ type: "saveBotSkill", hash: "second", ...later }),
  );
  expect(save().disabled).toBe(true);
});
