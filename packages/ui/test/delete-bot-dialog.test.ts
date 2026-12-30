// What the Delete bot… dialog on the engine says, before anything is removed, from what it read.
// Made-up bots; nothing here deletes one.
import {
  initialState,
  type BotDeleteRead,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { DeleteBot } from "../src/bots/DeleteBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

// A native <dialog> is a browser's own: here only what it holds, and what is read out with it.
vi.mock("../src/bots/Dialog.tsx", () => ({
  Dialog: ({ children, describedBy }: { children: unknown; describedBy?: string }) =>
    createElement("dialog", { "aria-describedby": describedBy }, children as never),
}));
setUpRailWorld();

const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", engine: true, computer: "this Mac", canManage: true },
    ...{ gatewayId: "engine-a", target: 1 },
  },
};

const facts = (over: Partial<BotDeleteRead> = {}): BotDeleteRead => ({
  stamp: { gatewayId: "engine-a", target: 1 },
  ...{ botId: "moss", listed: true, main: false, name: "Moss", nameDigest: "0".repeat(64) },
  confirm: { text: "Moss", by: "name" },
  ...{ createdAt: 2, workspace: null, folder: "own", sharedWith: [], sharedOmitted: 0 },
  ...{ restorable: true, ends: { accounts: false, links: false } },
  ...over,
});

async function opened(read: BotDeleteRead, more: Partial<ClawtrateState> = {}) {
  const sent: BridgeCommand[] = [];
  const now = { ...state, ...more };
  const bridge = {
    getState: () => now,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      return read;
    },
  } as unknown as ClawtrateBridge;
  const bot = { id: "moss", name: "Moss", isDefault: false };
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(
        BridgeProvider,
        { bridge } as never,
        createElement(DeleteBot, { bot, connection: state.connection, onClose: () => {} }),
      ),
      { createNodeMock: () => ({ focus() {}, querySelector: () => null }) },
    );
  });
  const part = (testId: string) => tree.root.findAllByProps({ "data-testid": testId })[0];
  const lines = (testId: string) =>
    (part(testId)?.findAll(({ type }) => type === "p" || type === "li") ?? []).map(textOf);
  const describedBy = () =>
    String(tree.root.findAll(({ type }) => type === "dialog")[0]!.props["aria-describedby"]);
  return { sent, part, lines, describedBy };
}

it("#6680: the dialog names who waits for the bot, before its teams, and reads it out", async () => {
  const dialog = await opened(
    facts({
      waiting: [{ bot: "Lark", by: "bot", team: "Shop" }],
      leads: [{ team: "Flats", chats: 0 }],
    }),
  );
  expect(dialog.lines("delete-teams")).toEqual([
    "Lark is waiting for Moss's answer in the team Shop, and won't get it.",
    "Moss leads the team Flats. The team stays and needs a new lead.",
  ]);
  expect(dialog.describedBy().split(" ")).toContain("b-delete-teams");
  expect(dialog.sent.map(({ type }) => type)).toEqual(["readBotDelete"]);
});

it("#6680: with nobody waiting, or an engine that doesn't say, the dialog names nobody", async () => {
  for (const read of [facts({ waiting: [] }), facts()]) {
    const dialog = await opened(read);
    expect(dialog.part("delete-teams")).toBeUndefined();
    expect(dialog.part("delete-stops")).toBeDefined();
  }
});

it("#7086: for a bot that works on another computer, the dialog names it by the working files that stay there", async () => {
  const on = (worksOn?: string) => ({
    bots: [{ id: "moss", name: "Moss", ...(worksOn && { worksOn }) }] as ClawtrateState["bots"],
    workMachines: [{ id: "m-1", name: "Studio" }] as NonNullable<ClawtrateState["workMachines"]>,
  });
  expect((await opened(facts(), on("m-1"))).lines("delete-stays")).toContain(
    "Its working files on Studio",
  );
  // One the list no longer has is named by no name.
  expect((await opened(facts(), on("m-2"))).lines("delete-stays")).toContain(
    "Its working files on the other computer",
  );
  expect((await opened(facts(), on())).lines("delete-stays").join(" ")).not.toContain(
    "working files",
  );
});
