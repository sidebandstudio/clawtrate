// The accounts as each bot sees them (accounts.ts; bots.md sections 3 to 11): a model id's rule,
// the evidence for a lock, the lock commands, labels and the bounds.

import { describe, expect, it } from "vitest";
import {
  ACCOUNTS,
  accountWord,
  enforceState,
  initialState,
  labelProblem,
  MAX_ACCOUNTS,
  parseModelRef,
  orderNeedsStoppedGateway,
  unreadEvidence,
  worstCase,
  type ClawtrateState,
} from "../src/index.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { modelIdProblem } from "../src/accounts.ts";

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

describe("a bot's account: bound, locked, and the gateway choosing", () => {
  it("a one-account order naming another account of the provider is a lock out of date", () => {
    const binding = {
      botId: "otto",
      primary: "acme/dev-1@acme:home",
      provider: "acme",
      model: "dev-1",
      account: "acme:home",
      mode: "account" as const,
      fallbacks: [],
      suffixLost: false,
      accountMissing: false,
      effort: null,
      order: { ids: ["acme:work"], stored: true, configured: null },
      evidence: { ...unreadEvidence, status: "other" as const },
      fallbacksUnwritten: false,
    };
    expect(accountWord(binding)).toBe("stale");
    expect(accountWord({ ...binding, evidence: { ...unreadEvidence, status: "matched" } })).toBe(
      "locked",
    );
    expect(accountWord({ ...binding, accountMissing: true })).toBe("no-account");
    expect(accountWord({ ...binding, evidence: unreadEvidence })).toBe("bound");
  });

  it("reads a model reference's provider, model and account as the gateway splits them", () => {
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

describe("an agent's install", () => {
  const stamp = { gatewayId: "engine-a", target: 2, hello: 3 };
  it("#7948: the window must name the computer and connection for every setup change", () => {
    for (const request of [
      { type: "installAgent", agent: "codex" },
      { type: "updateAgent", agent: "codex" },
      { type: "setNewBotsStart", profileId: "codex:codex" },
      { type: "confirmAccountHome", profileId: "codex:work" },
    ]) {
      expect(() => parseBridgeCommand(request)).toThrow();
      expect(() => parseBridgeCommand({ ...request, stamp: { ...stamp, hello: null } })).toThrow();
      expect(parseBridgeCommand({ ...request, stamp })).toEqual({ ...request, stamp });
    }
  });

  it("#5467: is asked for each agent the engine installs, and for no other", () => {
    for (const agent of ["claude", "codex", "opencode", "kiro", "copilot"])
      expect(parseBridgeCommand({ type: "installAgent", agent, stamp })).toEqual({
        type: "installAgent",
        agent,
        stamp,
      });
    // pi is installed by the person: the engine has no install of it.
    for (const agent of ["openclaw", "pi", "", 4])
      expect(() => parseBridgeCommand({ type: "installAgent", agent })).toThrow("invalid agent");
  });
});

describe("a named subscription's sign-in", () => {
  it("#4119: a sign-in, its Stop and its code name a subscription of that agent only", () => {
    expect(
      parseBridgeCommand({ type: "signInAgent", agent: "codex", profileId: "codex:w" }),
    ).toEqual({ type: "signInAgent", agent: "codex", profileId: "codex:w" });
    expect(
      parseBridgeCommand({
        type: "stopAgentSignIn",
        agent: "codex",
        away: true,
        profileId: "codex:w",
      }),
    ).toEqual({ type: "stopAgentSignIn", agent: "codex", away: true, profileId: "codex:w" });
    expect(
      parseBridgeCommand({
        type: "sendAgentSignInCode",
        agent: "claude",
        code: "pasted",
        profileId: "claude:w",
      }),
    ).toEqual({
      type: "sendAgentSignInCode",
      agent: "claude",
      code: "pasted",
      profileId: "claude:w",
    });
    // A code for one here carries its mark (#8994).
    const marked = { type: "sendAgentSignInCode", agent: "claude", code: "x" } as const;
    expect(parseBridgeCommand({ ...marked, attempt: "one" })).toEqual({
      ...{ ...marked, attempt: "one" },
    });
    expect(() => parseBridgeCommand({ ...marked, attempt: "" })).toThrow();
    // The mark of one here (#6713); a sign-in by code has its screen's reference in place of it.
    for (const type of ["signInAgent", "stopAgentSignIn"] as const) {
      const here = { type, agent: "claude", attempt: "one" } as const;
      expect(parseBridgeCommand(here)).toEqual(here);
      expect(parseBridgeCommand({ ...here, away: true })).toEqual({
        ...{ type, agent: "claude", away: true },
      });
      expect(() => parseBridgeCommand({ ...here, attempt: "" })).toThrow("sign-in attempt");
    }
    // Without one, the agent's own, as before.
    expect(parseBridgeCommand({ type: "signInAgent", agent: "claude" })).toEqual({
      type: "signInAgent",
      agent: "claude",
    });
    expect(() => parseBridgeCommand({ type: "signInAgent", agent: "opencode" })).toThrow(
      "invalid agent",
    );
    // The kind of account a sign-in by a code is for: one of the three, and no other.
    const kiro = { type: "signInAgent", agent: "kiro", away: true } as const;
    expect(parseBridgeCommand({ ...kiro, account: "google" })).toEqual({
      ...kiro,
      account: "google",
    });
    expect(() => parseBridgeCommand({ ...kiro, account: "someone" })).toThrow(
      "invalid sign-in account",
    );
    // Another agent's, or not an account at all, is refused.
    for (const profileId of ["claude:w", "codex", "", 4, "codex:has space"])
      expect(() => parseBridgeCommand({ type: "signInAgent", agent: "codex", profileId })).toThrow(
        "invalid account",
      );
  });
});
