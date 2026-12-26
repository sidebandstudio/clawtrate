// Import a bot's review, while what the file's model is checked against changes under it.
import {
  initialAccountsState,
  initialState,
  writeBotFile,
  type AccountsState,
  type ClawtrateBridge,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ImportBot } from "../src/bots/ImportBot.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => void vi.stubGlobal("innerHeight", 900));

const account = (id: string, startsHere: boolean): GatewayAccount => ({
  ...{ id, provider: "codex", label: id, type: null, status: "ok", expiresAt: null },
  ...{ kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...(startsHere && { startsHere }),
});

it("#4240: the review checks the file's model again when new bots start on another subscription", async () => {
  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  const connection = {
    ...{ ...initialState.connection, ...read, status: "connected" as const },
    ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
  };
  const first: AccountsState = {
    ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
    accounts: [account("codex:codex", true), account("codex:w", false)],
  };
  const asked: unknown[] = [];
  const answers = ["unlisted", "listed", "unlisted"];
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async (command: { type: string }) => {
      asked.push(command);
      return { model: answers[asked.length - 1], effort: "none", defaultModel: "Codex picks" };
    },
  } as unknown as ClawtrateBridge;
  const drawn = (accounts: AccountsState) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ImportBot, { connection, accounts, onClose: () => {} }),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(drawn(first), { createNodeMock: () => null });
  });
  const lines = () =>
    tree.root.findAll((node) => node.type === "li").map((node) => node.props.children);
  const file = writeBotFile({
    ...{ writtenBy: null, name: "Wren", label: null, picture: null, model: "codex/gpt-c" },
    ...{ effort: null, job: "Keeps my list.", instructions: {} },
  });
  const input = tree.root.findAll(
    (node) => node.type === "input" && node.props.type === "file",
  )[0]!;
  await act(async () => {
    const picked = new File([new Uint8Array(file)], "wren.json");
    (input.props.onChange as (event: unknown) => void)({ target: { files: [picked], value: "" } });
  });
  // The file is read first; the review is drawn, and asks, only as an act ends.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(asked).toHaveLength(1);
  });
  expect(JSON.stringify(lines())).toContain("Not available here, left out");
  // Drawn again with nothing of it changed: not asked again.
  await act(async () => tree.update(drawn({ ...first })));
  expect(asked).toHaveLength(1);
  const moved = [account("codex:codex", false), account("codex:w", true)];
  await act(async () => tree.update(drawn({ ...first, accounts: moved })));
  expect(asked).toHaveLength(2);
  expect(JSON.stringify(lines())).toContain("Will be written");
});
