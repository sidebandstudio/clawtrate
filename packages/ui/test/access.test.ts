// May this connection write, offline too: a gateway by the `operator.write` it asks for, the engine
// by the `operate` its last welcome granted. Offline, that keeps each write control in its disabled
// form (the composer, Call, the first-run page) and grants no write itself.
import { initialState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { canOperate } from "../src/access.ts";

/** The engine's tiers, as its welcome grants them (`packages/engine/src/wire/scopes.ts`). */
const TIERS = {
  owner: ["read", "operate", "manage", "owner"],
  operate: ["read", "operate"],
  read: ["read"],
};

const engine = (tier: keyof typeof TIERS, change: Partial<ConnectionState> = {}) =>
  ({
    ...initialState.connection,
    status: "connected",
    engine: true,
    gatewayId: "engine",
    scopes: TIERS[tier],
    canOperate: tier !== "read",
    canManage: tier === "owner",
    ...change,
  }) as ConnectionState;

const OFFLINE = ["reconnecting", "connecting", "disconnected"] as const;

describe("canOperate", () => {
  it("#4171: an engine owner or operate device gone offline keeps its write tier, so the first-run page stays", () => {
    for (const tier of ["owner", "operate"] as const) {
      expect(canOperate(engine(tier))).toBe(true);
      for (const status of OFFLINE) expect(canOperate(engine(tier, { status }))).toBe(true);
    }
  });

  it("#4171: a read-only engine device, an engine that refused this device, or one never let in, writes nothing offline", () => {
    for (const status of OFFLINE) expect(canOperate(engine("read", { status }))).toBe(false);
    const ended = { code: "DEVICE_SESSION_ENDED", message: "Pair it again.", hint: null };
    expect(canOperate(engine("owner", { status: "reconnecting", error: ended }))).toBe(false);
    expect(canOperate(engine("owner", { status: "error", error: ended }))).toBe(false);
    expect(canOperate(engine("owner", { status: "connecting", scopes: [] }))).toBe(false);
  });

  it("#4171: a gateway offline is as before: its `operator.write` request decides", () => {
    const gateway = (gatewayRequestedScopes: string[]): ConnectionState => ({
      ...initialState.connection,
      status: "reconnecting",
      scopes: ["operator.read", "operator.write"],
      gatewayRequestedScopes,
    });
    expect(canOperate(gateway(["operator.read", "operator.write"]))).toBe(true);
    expect(canOperate(gateway(["operator.read"]))).toBe(false);
  });
});
