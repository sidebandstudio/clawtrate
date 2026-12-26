// New bot's model and effort as the person goes from one subscription to another and back.
import {
  initialAccountsState,
  initialState,
  type CatalogModel,
  type ClawtrateBridge,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { remember } from "../src/bots/memory.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(() => void vi.unstubAllGlobals());

const model = (id: string, levels: string[]): CatalogModel => ({
  ...{ provider: "codex", id, name: id, available: true, levels, defaultLevel: levels[0] ?? null },
});
const account = (id: string, models?: CatalogModel[]): GatewayAccount => ({
  ...{ id, provider: "codex", label: id, type: null, status: "ok", expiresAt: null },
  ...{ kind: "subscription", made: null, keptBy: null, logoutSupported: false },
  ...(models && { models }),
});

it("#4240: the model and effort chosen come back with a subscription that lists them", async () => {
  const own = [model("default", ["low", "max"]), model("gpt-c", ["low"])];
  const read = { gatewayId: "gw", target: 1, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: {
      ...{ ...initialState.connection, ...read, status: "connected" as const },
      ...{ engine: true as const, computer: "this Mac", canOperate: true, canManage: true },
    },
    accounts: {
      ...{ ...initialAccountsState, status: "ready" as const, modelsStatus: "ready" as const },
      ...{
        readOn: read,
        labels: true,
        accounts: [account("codex:codex"), account("codex:w", own)],
      },
      models: [model("default", ["low", "high"]), model("gpt-b", ["low", "high"])],
    },
  };
  const draft = { name: "Ada", job: "Keeps my list.", picture: null, account: "codex:codex" };
  remember("new-bot", { draft: { ...draft, model: "default", effort: "low" }, step: "account" });
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(NewBot, {
          ...{ state, info: { readOnly: false } as never, first: false },
          ...{ onClose: () => {}, onCreated: () => {} },
        }),
      }),
    );
  });
  const pair = () => tree.root.findAll((node) => node.type === ModelPair)[0]!.props;
  const call = (props: Record<string, unknown>, name: string, ...given: unknown[]) =>
    act(async () => (props[name] as (...given: unknown[]) => void)(...given));
  const choose = (id: string) =>
    call(
      tree.root.findAll((node) => node.props.label === "Subscriptions" && !!node.props.onChoose)[0]!
        .props,
      "onChoose",
      id,
    );
  await call(pair(), "onModel", "gpt-b", state.accounts.models[1]);
  await call(pair(), "onEffort", "high");
  expect(pair()).toMatchObject({ model: "gpt-b", effort: "high" });
  await choose("codex:w");
  expect(pair()).toMatchObject({ model: "default", effort: "low" });
  // A level chosen under the model shown there doesn't take the place of the one they picked.
  await call(pair(), "onEffort", "max");
  expect(pair()).toMatchObject({ model: "default", effort: "max" });
  await choose("codex:codex");
  expect(pair()).toMatchObject({ model: "gpt-b", effort: "high" });
  // One chosen since is the one that counts.
  await choose("codex:w");
  await call(pair(), "onModel", "gpt-c", own[1]);
  await choose("codex:codex");
  expect(pair()).toMatchObject({ model: "default" });
  await choose("codex:w");
  expect(pair()).toMatchObject({ model: "gpt-c", effort: "low" });
});
