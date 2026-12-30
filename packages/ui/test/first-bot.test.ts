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
import { firstBotModel, openCodeGoesTo, recoveredSignInAccount } from "../src/bots/words.ts";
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
  it("#7464: starts on an account with a paid plan named, and on one without where there is no other", () => {
    const [claude, codex] = [
      account("claude:claude", { namesNoPaidPlan: true }),
      account("codex:codex"),
    ];
    const models = [catalog("claude", "default"), catalog("codex", "default")];
    const on = (accounts: GatewayAccount[], signedIn: string | null = null) =>
      firstBotModel({ ...initialAccountsState, accounts, models }, signedIn)?.account.id;
    expect(on([claude, codex])).toBe("codex:codex");
    expect(on([claude])).toBe("claude:claude");
    expect(on([claude, codex], "claude:claude")).toBe("claude:claude");
  });

  describe("#6452: on OpenCode, whose own default isn't always the person's", () => {
    const UNSAID = "OpenCode didn't say what it costs. Its maker may use your chats.";
    const own = (id: string) => catalog("opencode", id);
    const noted = (id: string, note = "Free. Its maker may use your chats.") => ({
      ...own(id),
      note,
    });
    /** OpenCode's own pick, as the engine's client folds it: the model it names as its default. */
    const pick = (row?: AccountsState["models"][number], named = true) => ({
      ...own("default"),
      ...(row && { startingModelId: row.id, ...(named && { today: row.id }) }),
      ...(row?.note !== undefined && { note: row.note }),
    });
    const start = (models: AccountsState["models"], changes: Partial<GatewayAccount> = {}) => {
      const accounts = [account("opencode:opencode", changes)];
      return firstBotModel({ ...initialAccountsState, accounts, models }, null);
    };
    const [free, unsaid] = [noted("opencode/demo-free"), noted("opencode/new-model", UNSAID)];
    const [paid, other] = [own("studio/standard"), own("harbor/large")];

    it("starts on the default OpenCode names, by its own id, where nothing says it is free", () => {
      expect(start([pick(paid), free, other, paid])?.model).toBe("studio/standard");
    });

    it("leaves a free default, or one whose price isn't said, to the person, also beside one paid for", () => {
      for (const models of [
        [pick(free), free, unsaid, paid],
        [pick(unsaid), unsaid, paid],
        [pick(free), free, paid],
      ])
        expect(start(models)).toMatchObject({ account: { id: "opencode:opencode" }, model: null });
    });

    it("never goes by the order of the list between two providers paid for", () => {
      for (const listed of [
        [paid, other],
        [other, paid],
      ]) {
        expect(start([pick(free), free, ...listed])?.model).toBeNull();
        // OpenCode names no default: the first of the list isn't one.
        expect(start([pick(listed[0], false), ...listed])?.model).toBeNull();
      }
    });

    it("takes a free one only once the person said yes to those, and only where all are", () => {
      const only = [pick(free), free, unsaid];
      expect(start(only)?.model).toBeNull();
      expect(start(only, { status: "unknown" })?.model).toBeNull();
      expect(start(only, { status: "unknown", freeModels: "chosen" })?.model).toBe(free.id);
      expect(start([...only, paid], { freeModels: "chosen" })?.model).toBeNull();
      expect(start(only, { status: "unknown", freeModels: "offered" })).toBeNull();
    });

    it("says who the messages go to and what that costs, or leaves it to the model's own line", () => {
      expect(openCodeGoesTo(paid)).toBe("Messages go to studio. Its plan or usage rates apply.");
      expect(openCodeGoesTo(own("opencode/paid"))).toBe(
        "Messages go to OpenCode. Its plan or usage rates apply.",
      );
      expect(openCodeGoesTo(free)).toBeNull();
      expect(openCodeGoesTo(unsaid)).toBeNull();
    });
  });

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
    canOperate: true,
    canManage: true,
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
  const info = { kind: "desktop", version: "test" } as const;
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
          state: { ...initialState, accounts, connection: on },
          info,
          first: true,
          onClose: () => {},
          onCreated: () => {},
        }),
      }),
    );
  expect(sheet({ ...connection, engine: true })).not.toContain("Connect an account");
  vi.unstubAllGlobals();
});
