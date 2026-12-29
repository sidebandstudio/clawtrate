// Press the two buttons through the real sheet and its run. The bridge stands in for an engine
// where a new chat was started while the result was still open.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BringBotsOver } from "../src/import/BringBotsOver.tsx";
import { useBringOver, type BringOver } from "../src/import/run.ts";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll(test: (node: Node) => boolean): Node[];
};
type Tree = { root: Node; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Tree;
  act(work: () => Promise<void> | void): Promise<void>;
};

let tree: Tree;
afterEach(async () => {
  await act(() => tree.unmount());
  vi.unstubAllGlobals();
});
const words = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");

const bot = (name: string, before = false) => ({
  name,
  before,
  source: name.toLowerCase(),
  agent: "codex" as const,
  skills: 0,
  chats: 1,
  schedules: 0,
  left: {},
});

async function sheet(
  bots: ReturnType<typeof bot>[],
  outcomes: ("working" | "lost")[] = [],
  stopped = false,
) {
  vi.stubGlobal("document", {
    activeElement: null,
    body: null,
    querySelector: () => null,
    getElementById: () => ({}),
  });
  const sent: string[] = [];
  let imports = 0;
  const bridge = {
    getState: () => ({
      connection: {
        engine: true,
        status: "connected",
        gatewayId: "one",
        target: 1,
        connectedAt: 1,
      },
      tasksByBot: { pip: [{ key: "new-chat" }] },
      bots: bots.map(({ source }) => ({ id: source })),
    }),
    async invoke(command: BridgeCommand) {
      if (command.type === "importStart") return { importId: String(++imports) };
      if (command.type === "importResult")
        return {
          id: command.importId,
          status: stopped && imports === 1 ? "stopped" : "done",
          bots: bots.map(({ source, before }) => ({
            botId: source,
            source,
            came: { chats: 1 },
            left: {},
            ...(before ? { added: 1 } : { made: true }),
          })),
        };
      if (command.type === "importUndo") {
        sent.push(...command.sources);
        const outcome = outcomes.shift();
        if (outcome === "working") return { removed: 0, notRemoved: 1, unsure: 0 };
        if (outcome === "lost") return { removed: 0, notRemoved: 0, unsure: 1 };
        return { removed: 1, notRemoved: 0, unsure: 0 };
      }
    },
  } as unknown as ClawtrateBridge;
  let over!: BringOver;
  function Sheet() {
    over = useBringOver(bridge, undefined);
    return createElement(BringBotsOver, {
      over,
      found: { status: "ready", homes: [] },
      agents: [],
      running: undefined,
      bots: [],
      where: "this Mac",
      onAgain() {},
      onOpen() {},
      onClose() {},
    });
  }
  await act(() => {
    tree = create(createElement(Sheet));
  });
  const start = () =>
    act(async () => {
      over.start("home", "openclaw", bots);
      await Promise.resolve();
    });
  await start();
  const question = () =>
    tree.root.findAll((node) => node.props.role === "alertdialog" && node.type === "dialog")[0];
  const press = (name: string, detail = 1) =>
    act(async () => {
      const button = tree.root.findAll(
        (node) => node.type === "button" && words(node) === name,
      )[0]!;
      (button.props.onClick as (event: object) => void)({ detail });
      await Promise.resolve();
    });
  return { sent, question, press, start };
}

it("#7295: Undo asks before taking a new chat and later edits with an imported bot", async () => {
  const { sent, question, press } = await sheet([bot("Pip"), bot("Scout", true)]);
  await press("Undo");
  expect(sent).toEqual([]);
  const warning = words(question()!);
  expect(warning).toContain("Pip");
  expect(warning).not.toContain("Scout");
  expect(warning).toContain("chats, messages, memory, skills, routines, files and settings");
  expect(warning).toContain("added or changed");
  expect(warning).toContain("Chats with new messages or other changes stay.");
  await press("Cancel");
  expect(question()).toBeUndefined();
  expect(sent).toEqual([]);
  await press("Undo");
  await press("Remove bot", 2);
  expect(sent).toEqual([]);
  await press("Remove bot");
  expect(sent).toEqual(["pip", "scout"]);
});

it("#7295: retry asks again for a working bot and never repeats an unconfirmed removal", async () => {
  const { sent, question, press } = await sheet([bot("Pip"), bot("Scout")], ["working", "lost"]);
  await press("Undo");
  expect(sent).toEqual([]);
  await press("Remove bots");
  await press("Undo");
  expect(sent).toEqual(["pip"]);
  await press("Remove bots");
  await press("Undo");
  expect(words(question()!)).toContain("Scout");
  expect(words(question()!)).not.toContain("Pip");
  await press("Remove bot");
  expect(sent).toEqual(["pip", "pip", "scout"]);
});

it("#7295: Undo of chats alone leaves the existing bot without asking to remove it", async () => {
  const { sent, question, press } = await sheet([bot("Scout", true)]);
  await press("Undo");
  expect(question()).toBeUndefined();
  expect(sent).toEqual(["scout"]);
});

it("#7295: a decision for one result cannot undo the next import of the same bot", async () => {
  const { sent, question, press, start } = await sheet([bot("Pip")], [], true);
  await press("Undo");
  expect(sent).toEqual([]);
  const remove = question()!.findAll(
    (node) => node.type === "button" && words(node) === "Remove bot",
  )[0]!;
  const answer = remove.props.onClick as (event: object) => void;
  await start();
  expect(question()).toBeUndefined();
  await act(() => answer({ detail: 1 }));
  expect(sent).toEqual([]);
});
