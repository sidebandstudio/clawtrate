// Settings › Models (docs/design/gateway-settings.md sections 4.1, 6 and 7): the default model,
// its backups and the thinking level, written through the accounts engine. The gateway's answers
// are the frames OpenClaw 2026.10.6 and 2026.11.10 sent on development gateways: the stale-hash
// and invalid-value refusals word for word, `config.schema.lookup`'s `reloadKind`, and a restart
// that closes the connection after the write's answer.

import { describe, expect, it } from "vitest";
import { initialState } from "../src/types.ts";
import { parseBridgeCommand, type BridgeCommand } from "../src/bridge.ts";
import { enforceState } from "../src/state-bounds.ts";

describe("F-569: Settings › Models: the defaults every bot uses", () => {
  it("the bridge takes the default model and thinking, never a backup list", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    expect(
      parseBridgeCommand({
        type: "setModelDefaults",
        values: { primary: "acme/dev-2@acme:work", thinking: "low" },
        restart: true,
        stamp,
      }),
    ).toEqual({
      type: "setModelDefaults",
      values: { primary: "acme/dev-2@acme:work", thinking: "low" },
      restart: true,
      stamp,
    });
    for (const values of [
      {},
      { workspace: "/x" },
      { primary: "no-slash" },
      { fallbacks: "acme/dev-2" },
      { fallbacks: [] },
      { fallbacks: null },
      { primary: "acme/dev-2", fallbacks: ["acme/dev-3"] },
    ])
      expect(() =>
        parseBridgeCommand({ type: "setModelDefaults", values, restart: false, stamp }),
      ).toThrow();
  });

  it("a read-back that finds more than 16 backups says its list was cut", () => {
    const found = Array.from({ length: 20 }, (_, i) => `acme/dev-${i + 1}`);
    const kept = enforceState({
      ...initialState,
      accounts: {
        ...initialState.accounts,
        defaultsChange: {
          id: "change-1",
          status: "changedSince",
          before: { fallbacks: [] },
          after: { fallbacks: ["acme/dev-2"] },
          current: { fallbacks: found },
          restart: false,
          putBack: false,
          error: null,
          at: 1,
          gatewayId: "gateway-a",
        },
      },
    });
    expect(kept.accounts.defaultsChange?.current?.fallbacks).toEqual(found.slice(-16));
    expect(kept.accounts.defaultsChange?.cut).toEqual(["current.fallbacks[4<]"]);
    expect(kept.accounts.defaultsChange?.after).toEqual({ fallbacks: ["acme/dev-2"] });
  });

  it("a Put back command names the change it puts back", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    // @ts-expect-error: `changeId` is required, so a caller names the saved change.
    const unnamed: BridgeCommand = { type: "putBackModelDefaults", stamp };
    expect(() => parseBridgeCommand(unnamed)).toThrow("invalid change id");
    const named: BridgeCommand = { type: "putBackModelDefaults", stamp, changeId: "change-1" };
    expect(parseBridgeCommand(named)).toEqual({ ...named, restart: false });
  });
});
