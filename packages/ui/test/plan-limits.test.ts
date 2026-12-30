// A plan's limits on the screen, from what the engine recorded: both programs give the share used,
// and what is left is 100 less it. What isn't known is said, never drawn as a number.
import type { GatewayAccount } from "@clawtrate/core";
import type { ShellSubscription } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { limitsOf } from "../../engine-client/src/fold/usage.ts";
import { limitLine } from "../src/bots/runs-on-words.ts";
import { noReadingYet, plansOf, planState } from "../src/usage/words.ts";

const now = Date.UTC(2026, 11, 22, 18, 0);
const account = (provider: "claude" | "codex") =>
  ({ id: `${provider}:${provider}`, provider, status: "ok", title: provider }) as GatewayAccount;
const shell = (
  agent: "claude" | "codex",
  limits: ShellSubscription["limits"],
): ShellSubscription => ({
  id: agent,
  agent,
  name: "Default",
  isDefault: true,
  homeChanged: false,
  limits,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});
const window = (id: string, usedPercent: number, more = {}) => ({
  id,
  usedPercent,
  recordedAt: now,
  ...more,
});
const stateOf = (agent: "claude" | "codex", limits: ShellSubscription["limits"]) => {
  const [plan] = plansOf([account(agent)], limitsOf([shell(agent, limits)]));
  return planState({
    name: plan!.name,
    provider: agent,
    status: "ok",
    windows: plan!.windows,
    none: plan!.none,
    noReading: noReadingYet(agent),
    endedAt: plan!.endedAt,
    online: true,
    machine: "this Mac",
    now,
  });
};

describe("a plan's limits on the screen", () => {
  it("#7186: an old reading beside a tighter one hides the plan's figure until it resets", () => {
    const limits = {
      windows: [
        window("five_hour", 90),
        window("seven_day", 30, {
          recordedAt: now - 7 * 3_600_000,
          resetsAt: new Date(now + 10_000).toISOString(),
        }),
      ],
      seenAt: now,
    };
    const { providers } = limitsOf([shell("claude", limits)]);
    expect(stateOf("claude", limits).kind).toBe("stale");
    expect(limitLine(account("claude"), providers, now)).toBeNull();
    expect(limitLine(account("claude"), providers, now + 10_000)?.text).toBe("10% left");
  });

  it("#4655: what is left is 100 less what either program says is used", () => {
    const { providers } = limitsOf([
      shell("claude", { windows: [window("five_hour", 38), window("seven_day", 9)], seenAt: now }),
      shell("codex", {
        windows: [window("primary", 71, { windowMinutes: 300 })],
        seenAt: now,
      }),
    ]);
    expect(limitLine(account("claude"), providers, now)?.text).toBe("62% left");
    expect(limitLine(account("codex"), providers, now)?.text).toBe("29% left");
  });

  it("#4655: Claude Code's windows have their names, a model's the one it gave", () => {
    const windows = [
      window("five_hour", 1),
      window("seven_day", 2),
      window("seven_day_big", 3, { name: "Big" }),
      window("seven_day_opus", 4),
      window("seven_day_sonnet", 5),
    ];
    const [claude] = limitsOf([shell("claude", { windows, seenAt: now })]).providers;
    expect(claude!.windows.map(({ label }) => label)).toEqual([
      "5-hour",
      "Weekly",
      "Big",
      "Opus",
      "Sonnet",
    ]);
  });

  it("#4655: a plan read before, whose windows have all reset, says when, not that it never was", () => {
    const state = stateOf("claude", { windows: [], ended: true, seenAt: now - 7 * 3_600_000 });
    expect(state.kind).toBe("stale");
    expect(state).toHaveProperty(
      "line",
      expect.stringMatching(/^Last read .+, too long ago to go by\. It's read again when a bot/),
    );
  });

  it("#4655: nothing read yet and a sign-in given no plan limits are said, with no number", () => {
    expect(stateOf("claude", null)).toEqual({
      kind: "missing",
      line: "Claude Code hasn't given its limits yet.",
    });
    expect(stateOf("claude", { windows: [], none: true, seenAt: now })).toEqual({
      kind: "none",
      line: "Claude Code gives no plan limits for this sign-in.",
    });
    // #4656: the same words for a Codex sign-in that has none, such as an API key.
    expect(stateOf("codex", { windows: [], none: true, seenAt: now })).toEqual({
      kind: "none",
      line: "Codex gives no plan limits for this sign-in.",
    });
    expect(stateOf("claude", { windows: [window("five_hour", 0)], seenAt: now }).kind).toBe(
      "shown",
    );
  });
});
