// The reason a gateway's words give for a failed run (#1649, F-654), as a scripted provider
// answering 401, 402 and 429 made OpenClaw 2026.10.6 and 2026.11.10 write it, and the bridge's
// Get help command.

import { describe, expect, it } from "vitest";
import { reasonFromWords } from "../src/diagnostics-bot.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { failoverReasonOf } from "../src/runs.ts";

/** What each version wrote, live (the run's end) and in history, for each refusal. */
const SAID = {
  auth: [
    "Couldn't sign in to the AI service. Sign in again under Models in the Control UI or run `openclaw configure`.",
    "⚠️ Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
    "Your request couldn't be completed: All models failed (1): acme/dev-1: Provider acme has auth issue (skipping all models) (auth)",
  ],
  billing: [
    "⚠️ acme (dev-1) returned a billing error — check your account's balance and usage limits before trying again.",
    "⚠️ The AI service reported a billing problem. Check your account's credit balance and usage limits before trying again.",
  ],
  "rate-limit": [
    "⚠️ Rate limit reached (scripted); Retry-After: 1 seconds",
    "⚠️ The AI service needs a short break. Please try again in a few minutes.",
    "Rate-limit recovery stopped after 15 automatic retries without a completed model response. Check completed work before trying again.",
  ],
} as const;

describe("F-654: the reason a gateway's words give", () => {
  it("F-654: the gateway's words give the reason where the typed one isn't held, as both versions write them", () => {
    for (const [reason, sentences] of Object.entries(SAID))
      for (const said of sentences) expect(reasonFromWords(said), said).toBe(reason);
    expect(reasonFromWords("Something else went wrong.")).toBeNull();
    // A summary of every model failing names its reason in brackets at its end, whatever its words.
    for (const [suffix, reason] of [
      ["(auth)", "auth"],
      ["(auth_permanent)", "auth"],
      ["(billing)", "billing"],
      ["(rate_limit)", "rate-limit"],
      ["(overloaded)", "rate-limit"],
      ["(timeout)", "timeout"],
    ] as const) {
      expect(
        reasonFromWords(`All models failed (1): acme/dev-1: it stopped ${suffix}`),
        suffix,
      ).toBe(reason);
      expect(
        reasonFromWords(
          `Your request couldn't be completed: All models failed (2): acme/dev-1: failed (unknown) | beta/dev-2: it stopped ${suffix}`,
        ),
        `prefixed ${suffix}`,
      ).toBe(reason);
      expect(reasonFromWords(`Run stopped locally ${suffix}`), `unanchored ${suffix}`).toBeNull();
    }
    expect(
      reasonFromWords(
        "All models failed (2): acme/dev-1: 401 (auth) | acme/dev-2: 401 (auth). Re-authenticate with: openclaw models auth login --provider 'acme' --force",
      ),
    ).toBe("auth");
    expect(
      reasonFromWords(
        "All models failed (1): acme/dev-1: it stopped\nRun stopped locally (billing)",
      ),
    ).toBeNull();
    // The typed reason, as the gateway sends it on a run's end.
    expect(failoverReasonOf({ failoverReason: "auth" })).toBe("auth");
    expect(failoverReasonOf({ failoverReason: "auth_permanent" })).toBe("auth");
    expect(failoverReasonOf({ failoverReason: "billing" })).toBe("billing");
    expect(failoverReasonOf({ failoverReason: "rate_limit" })).toBe("rate-limit");
    expect(failoverReasonOf({ failoverReason: "overloaded" })).toBe("rate-limit");
    expect(failoverReasonOf({ failoverReason: "timeout" })).toBe("timeout");
    expect(failoverReasonOf({ failoverReason: "format" })).toBeNull();
    expect(failoverReasonOf({ failoverReason: "__proto__" })).toBeNull();
  });
});

describe("F-654: the bridge's Get help command", () => {
  it("F-654: a subject is checked as every id and task key is, and the commands beside it keep their own type", () => {
    expect(
      parseBridgeCommand({
        type: "helpCheck",
        subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" }, extra: 1 },
      }),
    ).toEqual({
      type: "helpCheck",
      subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" } },
    });
    expect(parseBridgeCommand({ type: "helpCheck" })).toEqual({ type: "helpCheck" });
    for (const subject of [null, "otto", { botId: "" }, { botId: "otto", run: "x" }])
      expect(
        () => parseBridgeCommand({ type: "helpCheck", subject }),
        JSON.stringify(subject),
      ).toThrow();
    for (const type of ["suspend", "retry", "helpRepair", "helpClose"])
      expect(parseBridgeCommand({ type }).type).toBe(type);
  });
});
