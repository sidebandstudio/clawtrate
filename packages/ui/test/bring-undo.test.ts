// Press the two buttons through the real sheet and its run. The bridge stands in for an engine
// where a new chat was started while the result was still open.
import type { BridgeCommand, ClawtrateBridge, ImportProduct } from "@clawtrate/core";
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
  made: !before,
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
  product: ImportProduct = "openclaw",
  originals = true,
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
          bots: bots.map(({ source, made }) => ({
            botId: source,
            source,
            came: { chats: 1 },
            left: {},
            ...(made ? { made: true } : { added: 1 }),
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
  const preview = bots.map(({ made: _, ...row }) => row);
  let over!: BringOver;
  function Sheet() {
    over = useBringOver(bridge, undefined);
    return createElement(BringBotsOver, {
      over,
      found: {
        status: "ready",
        homes: over.run && originals ? [{ id: "home", product, name: "Home", bots: preview }] : [],
      },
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
      over.start("home", product, preview);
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
  expect(warning).toContain("Remove Pip again?");
  expect(warning).not.toContain("Scout");
  expect(warning).toContain(
    "Chats, memory, skills, routines, files and unsaved apps go too, also what's new since you brought it over. The original in OpenClaw stays as it is. You can bring it over again. In bots already here, only chats added this time go, unless they changed since.",
  );
  await press("Keep");
  expect(question()).toBeUndefined();
  expect(sent).toEqual([]);
  await press("Undo");
  await press("Remove", 2);
  expect(sent).toEqual([]);
  await press("Remove");
  expect(sent).toEqual(["pip", "scout"]);
});

it("#7295: Undo names the program the bot came from and keeps quotes in its name", async () => {
  const { question, press } = await sheet([bot('Pip "North"')], [], false, "hermes");
  await press("Undo");
  const warning = words(question()!);
  expect(warning).toContain('Remove Pip "North" again?');
  expect(warning).toContain("The original in Hermes stays as it is. You can bring it over again.");
});

it("#7295: Undo offers no second import when the source is no longer listed", async () => {
  const { question, press } = await sheet([bot("Pip")], [], false, "openclaw", false);
  await press("Undo");
  expect(words(question()!)).not.toContain("You can bring it over again.");
});

it("#7295: retry asks again for a working bot and never repeats an unconfirmed removal", async () => {
  const { sent, question, press } = await sheet([bot("Pip"), bot("Scout")], ["working", "lost"]);
  await press("Undo");
  expect(sent).toEqual([]);
  expect(words(question()!)).toContain(
    "Chats, memory, skills, routines, files and unsaved apps go too, also what's new since you brought them over. The originals in OpenClaw stay as they are. You can bring them over again.",
  );
  expect(words(question()!)).not.toContain("In bots already here");
  await press("Remove");
  await press("Undo");
  expect(sent).toEqual(["pip"]);
  await press("Remove");
  await press("Undo");
  expect(words(question()!)).toContain("Scout");
  expect(words(question()!)).not.toContain("Pip");
  await press("Remove");
  expect(sent).toEqual(["pip", "pip", "scout"]);
});

it("#7295: Undo of chats alone leaves the existing bot without asking to remove it", async () => {
  const { sent, question, press } = await sheet([bot("Scout", true)]);
  await press("Undo");
  expect(question()).toBeUndefined();
  expect(sent).toEqual(["scout"]);
});

it("#7295: Undo takes only the added chat when another window brought the bot over first", async () => {
  const { sent, question, press } = await sheet([{ ...bot("Scout"), made: false }]);
  await press("Undo");
  expect(question()).toBeUndefined();
  expect(sent).toEqual(["scout"]);
  expect(words(tree.root)).toContain("Removed the 1 chat brought over.");
});

it("#7295: a lost answer for a bot brought over elsewhere names only its chats", async () => {
  const { press } = await sheet([{ ...bot("Scout"), made: false }], ["lost"]);
  await press("Undo");
  expect(words(tree.root)).toContain(
    "We couldn't confirm whether the chats brought over to Scout were removed.",
  );
});

it("#7295: a decision for one result cannot undo the next import of the same bot", async () => {
  const { sent, question, press, start } = await sheet([bot("Pip")], [], true);
  await press("Undo");
  expect(sent).toEqual([]);
  const remove = question()!.findAll(
    (node) => node.type === "button" && words(node) === "Remove",
  )[0]!;
  const answer = remove.props.onClick as (event: object) => void;
  await start();
  expect(question()).toBeUndefined();
  await act(() => answer({ detail: 1 }));
  expect(sent).toEqual([]);
});
