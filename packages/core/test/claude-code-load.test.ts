// The Claude plan route (#1657) adds no import cycle: `gateway-settings.ts` reaches
// `accounts-engine.ts` and so `claude-code.ts`, which must not reach the run engine and through it
// `state-bounds.ts`, whose bounds are built from `gateway-settings.ts`'s own sizes. Loaded first
// and alone, in a module graph of its own, each has every size it is built from.
import { expect, it } from "vitest";

it("F-644: gateway-settings.ts, then state-bounds.ts, load first and alone with every size defined", async () => {
  const settings = await import("../src/gateway-settings.ts");
  expect(settings.MAX_SETTING_PATH_CHARS).toBeGreaterThan(0);
  const { GATEWAY_SETTINGS } = await import("../src/state-bounds.ts");
  // A size read while its module was still loading is undefined, and a bound built from it NaN.
  expect(JSON.stringify(GATEWAY_SETTINGS)).not.toMatch(/null|NaN/);
});
