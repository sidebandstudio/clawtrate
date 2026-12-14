// Which development gateway may trust a check's own HTTPS name (`--ios-t3-proof-ca`): the iPhone
// check's alone.
import { describe, expect, it } from "vitest";
import { mayTrustCheckName } from "../src/env.ts";

describe("a check's own HTTPS name", () => {
  it("is trusted only by an iPhone check's instance", () => {
    expect(mayTrustCheckName("ios-1")).toBe(true);
    for (const name of [null, "dev", "t3-hosted", "e2e-1-t3", "xios-1"])
      expect(mayTrustCheckName(name)).toBe(false);
  });
});
