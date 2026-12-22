// The fixture's Get help (apps/desktop/src/fixture/bridge-fixture.ts): Read again reads the
// accounts again before the checks, as core's does.
import type { ClawtrateBridge } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";

type FixtureBridge = Pick<ClawtrateBridge, "getState" | "invoke">;
type Params = Record<string, unknown>;

/**
 * Loaded by their paths: the fixture draws on a canvas, so its source isn't in the tests' Node
 * type program, and its accounts import the bridge.
 */
async function fixtureBridge(params: Params, gateway = false): Promise<FixtureBridge> {
  const load = (file: string) => import(new URL(`../src/fixture/${file}`, import.meta.url).href);
  const { NO_ACCOUNT_PARAMS } = (await load("accounts.ts")) as { NO_ACCOUNT_PARAMS: Params };
  const { createFixtureBridge } = (await load("bridge-fixture.ts")) as {
    createFixtureBridge: (
      scene: "main",
      options: { accounts: Params; gateway: boolean },
    ) => FixtureBridge;
  };
  // The scene draws a bot's picture on a canvas; with no context it draws none.
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
  return createFixtureBridge("main", {
    gateway,
    accounts: { ...NO_ACCOUNT_PARAMS, ...params },
  });
}

describe("the fixture connection", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("F-456: the fixture opens as this Mac's owner unless a paired tier is requested", async () => {
    const owner = await fixtureBridge({});
    expect(owner.getState().connection).toMatchObject({
      engine: true,
      computer: "this Mac",
      scopes: ["read", "operate", "manage", "owner"],
      canManage: true,
      canApprove: true,
    });
    const reader = await fixtureBridge({ access: "read" });
    expect(reader.getState().connection).toMatchObject({
      engine: true,
      scopes: ["read"],
      canOperate: false,
      canApprove: false,
      canManage: false,
    });
  });

  it("F-654: Read again reads the accounts, so a key whose read failed is found", async () => {
    const bridge = await fixtureBridge({ keyread: true }, true);
    const { gatewayId, target } = bridge.getState().connection;
    await bridge.invoke({
      type: "saveApiKey",
      provider: "openrouter",
      key: "fixture-key",
      botId: null,
      stamp: { gatewayId, target },
    });
    const saved = () =>
      bridge.getState().accounts.accounts.some((a) => a.id === "openrouter:manual");
    expect(saved()).toBe(false);
    await bridge.invoke({ type: "helpCheck" });
    await bridge.invoke({ type: "helpReadAgain" });
    expect(saved()).toBe(true);
  });
});
