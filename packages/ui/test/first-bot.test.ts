import {
  initialAccountsState,
  initialState,
  noDesktopUpdates,
  type AccountsState,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { firstBotModel, recoveredSignInAccount } from "../src/bots/words.ts";
import { settlement } from "../src/bots/settings-request.ts";

function account(id: string, changes: Partial<GatewayAccount> = {}): GatewayAccount {
  return {
    id,
    provider: id.split(":")[0]!,
    label: null,
    type: "oauth",
    status: "ok",
    expiresAt: null,
    kind: "subscription",
    made: "sign-in",
    keptBy: null,
    logoutSupported: true,
    ...changes,
  };
}

const catalog = (provider: string, id: string, available = true) => ({
  provider,
  id,
  name: null,
  available,
  levels: [],
  defaultLevel: null,
});
const state: AccountsState = {
  ...initialAccountsState,
  defaultModel: "acme/default",
  models: [catalog("acme", "default"), catalog("globex", "first"), catalog("globex", "second")],
};

describe("F-504: the first bot's account and model", () => {
  it("cannot use a gateway default without an account for it", () => {
    expect(firstBotModel(state, null)).toBeNull();
    expect(firstBotModel({ ...state, accounts: [account("globex:new")] }, null)?.model).toBe(
      "first",
    );
  });

  it("uses the account just connected, even when the gateway default has another account", () => {
    const added = account("globex:new");
    expect(
      firstBotModel({ ...state, accounts: [account("acme:existing"), added] }, added.id),
    ).toEqual({ account: added, model: "first" });
  });

  it("prefers an available default of the account's own provider", () => {
    const added = account("globex:new");
    expect(
      firstBotModel({ ...state, accounts: [added], defaultModel: "globex/second" }, added.id)
        ?.model,
    ).toBe("second");
  });

  it("skips an unavailable default, and never falls back to a different account after sign-in", () => {
    const added = account("acme:new");
    const another = account("globex:existing");
    const unavailable = {
      ...state,
      models: [catalog("acme", "default", false), ...state.models.slice(1)],
    };
    expect(firstBotModel({ ...unavailable, accounts: [added, another] }, added.id)).toBeNull();
    expect(
      firstBotModel(
        {
          ...unavailable,
          accounts: [added, another],
          models: [...unavailable.models, catalog("acme", "other")],
        },
        added.id,
      )?.model,
    ).toBe("other");
  });

  it.each([{ keptBy: "other-bot" }, { status: "missing" }, { status: "expired", type: "token" }])(
    "does not offer an account that cannot be used (%j)",
    (changes) => {
      expect(
        firstBotModel({ ...state, accounts: [account("acme:new", changes)] }, null),
      ).toBeNull();
    },
  );

  it("OAuth may be renewed by the gateway", () => {
    const added = account("acme:refreshable", { status: "expired" });
    expect(firstBotModel({ ...state, accounts: [added] }, null)?.account).toEqual(added);
  });
});

it("F-480: Connect an account waits for the right bot's provider screen and focuses it", () => {
  const request = { part: "connect", botId: "juniper", seq: 1 } as const;
  const drawn = (selector: string) => (selector === "[data-bs-connect]" ? "usable" : null);
  expect(settlement(request, "other", drawn)).toBeNull();
  expect(settlement(request, "juniper", () => null)).toBeNull();
  expect(settlement(request, "juniper", drawn)).toEqual({
    focus: "[data-bs-connect]",
    press: false,
  });
});

it("F-504: setup resumes only after its interrupted sign-in reads back one shared account", () => {
  const signIn = {
    stage: "ended",
    method: "acme/sign-in",
    result: {
      added: ["acme:new"],
      landed: "shared",
      keptBy: null,
      readFailed: false,
      locks: [],
      modelChange: null,
      model: null,
    },
  } as const;
  const confirmed = { ...signIn, result: { ...signIn.result, added: ["acme:new"], locks: [] } };
  expect(recoveredSignInAccount(confirmed, "acme/sign-in")).toBe("acme:new");
  expect(recoveredSignInAccount(confirmed, "globex/sign-in")).toBeNull();
  expect(recoveredSignInAccount({ ...confirmed, result: null }, "acme/sign-in")).toBeNull();
  expect(
    recoveredSignInAccount(
      { ...confirmed, result: { ...confirmed.result, readFailed: true } },
      "acme/sign-in",
    ),
  ).toBeNull();
  expect(
    recoveredSignInAccount(
      { ...confirmed, result: { ...confirmed.result, added: ["acme:new", "acme:other"] } },
      "acme/sign-in",
    ),
  ).toBeNull();
});

it("first setup on the engine, with every account unavailable, doesn't open or offer Connect an account", () => {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    canWrite: true,
    canAdmin: true,
    gatewayId: "engine-1",
    connectedAt: 1,
  };
  const read = { gatewayId: "engine-1", target: connection.target, connectedAt: 1 };
  const accounts: AccountsState = {
    ...initialAccountsState,
    status: "ready",
    modelsStatus: "ready",
    readOn: read,
    labels: true,
    accounts: [account("claude:plan", { status: "missing" })],
    models: [catalog("claude", "default")],
  };
  const info = { kind: "desktop", version: "test", devGateway: null } as const;
  const bridge: ClawtrateBridge = {
    desktopUpdates: noDesktopUpdates,
    info,
    getState: () => ({ ...initialState, connection, accounts }),
    subscribe: () => () => {},
    send: () => Promise.resolve(),
    invoke: () => Promise.reject(new Error("not in this test")),
    attach: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  vi.stubGlobal("document", { activeElement: null });
  const sheet = (on: ConnectionState) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(NewBot, {
          accounts,
          bots: [],
          connection: on,
          info,
          first: true,
          onClose: () => {},
          onCreated: () => {},
        }),
      }),
    );
  // On a gateway the same state opens it by itself.
  expect(sheet(connection)).toContain("Connect an account");
  expect(sheet({ ...connection, engine: true })).not.toContain("Connect an account");
  vi.unstubAllGlobals();
});
