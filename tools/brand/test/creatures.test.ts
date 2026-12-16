import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { creaturesScript, SITE_CREATURES_PATH, SPEC_PATH } from "../src/make-creatures.ts";

describe("the website's creature spec", () => {
  const script = readFileSync(SITE_CREATURES_PATH, "utf8");

  it("is the shared spec with its types stripped (run `pnpm brand:creatures` after changing it)", () => {
    expect(script).toBe(creaturesScript(readFileSync(SPEC_PATH, "utf8")));
  });

  it("exposes the spec's functions to the page", () => {
    const window: Record<string, Record<string, unknown>> = {};
    new Function("window", script)(window);
    const spec = window.ClawtrateCreatures!;
    expect(typeof spec.avatarScene).toBe("function");
    expect((spec.defaultAvatar as (id: string) => { family: string })("otto").family).toBe(
      "clawling",
    );
  });
});
