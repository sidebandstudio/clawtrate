// The accounts as each bot sees them (accounts.ts; bots.md sections 3 to 11): a model id's rule,
// the evidence for a lock, the lock commands, labels and the bounds.

import { describe, expect, it } from "vitest";
import {
  ACCOUNTS,
  accountWord,
  enforceState,
  evaluateOrder,
  initialState,
  labelProblem,
  lockCommand,
  MAX_ACCOUNTS,
  parseModelRef,
  orderNeedsStoppedGateway,
  readBotView,
  stoppedGatewaySteps,
  unlockCommand,
  unreadEvidence,
  worstCase,
  type ClawtrateState,
} from "../src/index.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { mergeAccounts, modelIdProblem } from "../src/accounts.ts";

describe("a model id", () => {
  it("F-533: the field's rule and the bridge's are one: an id one refuses, the other refuses", () => {
    const ids = [
      "gpt-6.2-sol",
      "",
      "gpt\u007f9",
      "gpt\u00019",
      "gpt 9",
      "gpt-9@acme:work",
      "x".repeat(513),
    ];
    for (const model of ids) {
      const refused = (() => {
        try {
          parseBridgeCommand({
            type: "setBotModel",
            botId: "otto",
            model,
            effort: null,
            stamp: { gatewayId: "gateway-a", target: 4 },
          });
          return false;
        } catch {
          return true;
        }
      })();
      expect(refused, JSON.stringify(model)).toBe(modelIdProblem(model) !== null);
    }
    expect(modelIdProblem("gpt\u007f9")).toBe("control");
    expect(modelIdProblem("gpt-6.2-sol")).toBeNull();
  });
});

describe("the accounts as each bot sees them", () => {
  it("an unrefreshed view that lists shared accounts as saved is never read", () => {
    // What the gateway's prepared view can say (row 33). The engine never asks for it.
    const view = readBotView({
      providers: [
        {
          provider: "acme",
          profiles: [{ profileId: "acme:work", source: "saved", type: "api_key" }],
        },
      ],
    });
    expect(view.profiles[0]!.source).toBe("saved");
  });

  it("keeps every owner and its status when several bots save the same profile id", () => {
    const merged = mergeAccounts(
      new Map([
        [
          "beta",
          readBotView({
            providers: [
              {
                provider: "acme",
                profiles: [
                  { profileId: "acme:default", source: "saved", type: "oauth", status: "expired" },
                  { profileId: "acme:work", source: "saved", type: "oauth", status: "expired" },
                  { profileId: "acme:solo", source: "saved", type: "api_key", status: "static" },
                ],
              },
            ],
          }),
        ],
        [
          "alpha",
          readBotView({
            providers: [
              {
                provider: "acme",
                profiles: [
                  { profileId: "acme:default", source: "saved", type: "oauth", status: "ok" },
                  { profileId: "acme:work", source: "inherited", type: "oauth", status: "ok" },
                ],
              },
            ],
          }),
        ],
      ]),
      new Map(),
    );
    const byId = Object.fromEntries(merged.map((each) => [each.id, each]));
    expect(byId["acme:default"]).toMatchObject({
      keptBy: "alpha",
      keptStatuses: { alpha: "ok", beta: "expired" },
    });
    expect(byId["acme:work"]).toMatchObject({
      keptBy: null,
      status: "ok",
      keptStatuses: { beta: "expired" },
    });
    expect(byId["acme:solo"]?.keptBy).toBe("beta");
    expect(byId["acme:solo"]?.keptStatuses).toBeUndefined();
  });
});

describe("a bot's account: bound, locked, and the gateway choosing", () => {
  it("a one-account order naming another account of the provider is a lock out of date", () => {
    const evidence = evaluateOrder(
      unreadEvidence,
      { account: "acme:home", provider: "acme", mode: "account" },
      { ids: ["acme:work"], stored: true, configured: null },
      true,
      100,
    );
    expect(evidence.status).toBe("other");
    expect(
      accountWord({
        botId: "otto",
        primary: "acme/dev-1@acme:home",
        provider: "acme",
        model: "dev-1",
        account: "acme:home",
        mode: "account",
        fallbacks: [],
        suffixLost: false,
        accountMissing: false,
        effort: null,
        order: { ids: ["acme:work"], stored: true, configured: null },
        evidence,
        fallbacksUnwritten: false,
      }),
    ).toBe("stale");
  });

  it("an account no longer on the gateway is not a lock, whatever the order says", () => {
    const evidence = evaluateOrder(
      unreadEvidence,
      { account: "acme:gone", provider: "acme", mode: "account" },
      { ids: ["acme:gone"], stored: true, configured: null },
      false,
      100,
    );
    expect(evidence.status).not.toBe("matched");
  });

  it("builds the lock and unlock commands in the gateway's own form, with the host's prefix", () => {
    expect(lockCommand("openclaw", { botId: "marlow", provider: "openai" }, "openai:work")).toBe(
      "openclaw models auth order set --provider openai --agent marlow openai:work",
    );
    expect(unlockCommand("openclaw --profile clawtrate-dev-x", "marlow", "openai")).toBe(
      "openclaw --profile clawtrate-dev-x models auth order clear --provider openai --agent marlow",
    );
    expect(parseModelRef("acme/dev-1@acme:home")).toEqual({
      provider: "acme",
      model: "dev-1",
      account: "acme:home",
    });
    expect(parseModelRef("openrouter/openai/gpt-5@openrouter:default")).toEqual({
      provider: "openrouter",
      model: "openai/gpt-5",
      account: "openrouter:default",
    });
    expect(parseModelRef("acme/dev-1")).toEqual({
      provider: "acme",
      model: "dev-1",
      account: null,
    });
  });
});

describe("a bot's lock on a gateway whose command line changes orders only while it is stopped", () => {
  it("is a gateway that reports OpenClaw 2026.10.10 or later", () => {
    for (const version of ["2026.10.10", "2026.10.10-beta.1", "2026.11.10", "2027.1.1"])
      expect(orderNeedsStoppedGateway(version), version).toBe(true);
    for (const version of ["2026.10.9", "2026.10.6", "test", null])
      expect(orderNeedsStoppedGateway(version), String(version)).toBe(false);
  });

  it("gives the order command between stopping the gateway and starting it again, in its own form", () => {
    const lock = lockCommand("openclaw", { botId: "marlow", provider: "openai" }, "openai:work");
    expect(stoppedGatewaySteps("openclaw", lock)).toEqual([
      "openclaw gateway stop",
      "openclaw models auth order set --provider openai --agent marlow openai:work",
      "openclaw gateway start",
    ]);
    expect(
      stoppedGatewaySteps(
        "openclaw --profile clawtrate-dev-x",
        unlockCommand("openclaw --profile clawtrate-dev-x", "marlow", "openai"),
      ),
    ).toEqual([
      "openclaw --profile clawtrate-dev-x gateway stop",
      "openclaw --profile clawtrate-dev-x models auth order clear --provider openai --agent marlow",
      "openclaw --profile clawtrate-dev-x gateway start",
    ]);
  });
});

describe("labels", () => {
  it("a label that reads like another's, differing only in spaces or case, is refused", () => {
    const others = [
      {
        id: "acme:home",
        provider: "acme",
        label: "My  plan",
        type: "oauth",
        status: "ok",
        expiresAt: null,
        kind: "subscription" as const,
        made: "sign-in" as const,
        keptBy: null,
        logoutSupported: true,
      },
    ];
    expect(labelProblem(others, "acme:work", "my plan")).toMatch(/Another Acme account/);
    expect(labelProblem(others, "acme:work", " MY   PLAN ")).toMatch(/Another Acme account/);
    expect(labelProblem(others, "acme:work", "My plans")).toBeNull();
  });
});

describe("the bounds", () => {
  it("a state past every account bound is brought within them", () => {
    const huge = "x".repeat(5000);
    const state: ClawtrateState = {
      ...initialState,
      accounts: {
        ...initialState.accounts,
        error: huge,
        accounts: Array.from({ length: 200 }, (_, i) => ({
          id: `acme:${i}`,
          provider: "acme",
          label: huge,
          type: "oauth",
          status: "ok",
          expiresAt: 1,
          kind: "subscription",
          made: "sign-in",
          keptBy: null,
          logoutSupported: true,
        })),
      },
    };
    const enforced = enforceState(state);
    expect(enforced.accounts.accounts.length).toBe(MAX_ACCOUNTS);
    expect(JSON.stringify(enforced.accounts).length).toBeLessThanOrEqual(worstCase(ACCOUNTS));
  });
});
