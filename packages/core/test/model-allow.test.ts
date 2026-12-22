import { describe, expect, it } from "vitest";
import { withoutProfile } from "../src/model-allow.ts";

describe("F-042: a bot whose own model its list refuses (#799)", () => {
  it("its profile split off as the gateway splits it", () => {
    expect(withoutProfile("openai/gpt-5.5@work")).toBe("openai/gpt-5.5");
    expect(withoutProfile("ollama/example@q4_k_m@home")).toBe("ollama/example@q4_k_m");
    expect(withoutProfile("acme/dev-1@20250101")).toBe("acme/dev-1@20250101");
    expect(withoutProfile("  ")).toBe("");
  });
});
