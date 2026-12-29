// A press that was going to take a bot away and didn't (#7507): a delete nobody confirmed that left it
// listed, and a move the engine refused. A chat of it that another device settles or deletes after
// that is told as that, and stays. The real dialog and sheet; every name is invented.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import {
  initialState,
  type Bot,
  type BotDeleteRead,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { DeleteBot } from "../src/bots/DeleteBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { isHeld, type OpenChat } from "../src/gone-chat.ts";
import { MoveSheet } from "../src/setup/MoveBots.tsx";
import { act, create, drawnText, setUpRailWorld, type Renderer } from "./rail-harness.ts";

// A native <dialog> is a browser's own: here only what it holds.
vi.mock("../src/bots/Dialog.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Dialog: ({ children }: { children: unknown }) => createElement("dialog", null, children as never),
}));
setUpRailWorld();

const moss = { id: "moss", name: "Moss", isDefault: false } as Bot;
const chat = { key: "beds", title: "Beds" } as Task;
const open: OpenChat = {
  gatewayId: "shed",
  bot: moss,
  task: chat,
  listed: true,
  on: 1,
  read: true,
};
const connection = {
  ...initialState.connection,
  ...{ status: "connected", engine: true, computer: "this Mac", canManage: true, canOperate: true },
  ...{ gatewayId: "shed", target: 1, connectedAt: 1 },
} as ClawtrateState["connection"];
const state = (more: Partial<ClawtrateState> = {}): ClawtrateState => ({
  ...{ ...initialState, connection, bots: [moss], tasksByBot: { moss: [chat] } },
  ...more,
});
async function drawn(
  element: React.ReactElement,
  invoke: (command: BridgeCommand) => unknown,
  now = state(),
) {
  const bridge = {
    getState: () => now,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => invoke(command),
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge } as never, element), {
      createNodeMock: () => ({ focus() {}, querySelector: () => null, showModal() {}, close() {} }),
    });
  });
  return {
    tree,
    press: (name: string) =>
      act(async () => {
        const [button] = tree.root.findAll((e) => e.type === "button" && drawnText(e) === name);
        (button!.props.onClick as () => void)();
      }),
  };
}

it("#7507: once Check again finds a bot whose delete nobody confirmed, a chat settled elsewhere stays open", async () => {
  const read: BotDeleteRead = {
    stamp: { gatewayId: "shed", target: 1 },
    ...{ botId: "moss", listed: true, main: false, name: "Moss", nameDigest: "0".repeat(64) },
    confirm: { text: "Moss", by: "name" },
    ...{ createdAt: 2, workspace: null, folder: "own", sharedWith: [], sharedOmitted: 0 },
    ...{ restorable: true, ends: { accounts: false, links: false } },
  };
  const { tree, press } = await drawn(
    createElement(DeleteBot, { bot: moss, connection, onClose: () => {} }),
    ({ type }) =>
      type === "deleteBot"
        ? { kind: "unconfirmed", message: "lost", deleteFiles: false, listed: null }
        : read,
  );
  const [field] = tree.root.findAllByProps({ "data-testid": "delete-type" });
  await act(() => (field!.props.onChange as (e: object) => void)({ target: { value: "Moss" } }));
  await press("Delete Moss");
  // Nobody knows yet: it may go by this press.
  expect(isHeld(open, state({ tasksByBot: { moss: [] } }))).toBe(false);
  await press("Check again");
  expect(isHeld(open, state({ tasksByBot: { moss: [] } }))).toBe(true);
});

it("#7507: after a move the engine refused, a bot that another device moves is told as that", async () => {
  const work = { joined: true, computer: "office.local" } as const;
  const answers: unknown[] = [
    { kind: "refused", reason: "Not now." },
    { kind: "started", moveId: "m" },
  ];
  const { press } = await drawn(
    createElement(MoveSheet, { here: "this Mac", onClose() {} }),
    () => answers.shift(),
    state({ engineWork: work }),
  );
  const went = state({
    ...{ bots: [], tasksByBot: {} },
    engineWork: { ...work, move: { id: "m", bots: [moss], moved: 1, state: "moved" } },
  });
  await press("Move 1 bot");
  expect(isHeld(open, went)).toBe(true);
  // One that did start is this window's own.
  await press("Move 1 bot");
  expect(isHeld(open, went)).toBe(false);
});
