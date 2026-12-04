// Which development gateway may trust a check's own HTTPS name (`--ios-t3-proof-ca`): the iPhone
// check's, and the hosted T3 Code check's only on a GitHub-hosted Linux runner.
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOSTED_T3_INSTANCE, mayTrustCheckName } from "../src/env.ts";

const platform = process.platform;
const on = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { value });

afterEach(() => {
  vi.unstubAllEnvs();
  on(platform);
});

describe("a check's own HTTPS name", () => {
  it("is trusted by the hosted check's instance only on a GitHub-hosted Linux runner", () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    vi.stubEnv("RUNNER_ENVIRONMENT", "github-hosted");
    on("linux");
    expect(mayTrustCheckName(HOSTED_T3_INSTANCE)).toBe(true);
    on("darwin");
    expect(mayTrustCheckName(HOSTED_T3_INSTANCE)).toBe(false);
    on("linux");
    vi.stubEnv("RUNNER_ENVIRONMENT", "self-hosted");
    expect(mayTrustCheckName(HOSTED_T3_INSTANCE)).toBe(false);
    vi.stubEnv("RUNNER_ENVIRONMENT", "github-hosted");
    vi.stubEnv("GITHUB_ACTIONS", "");
    expect(mayTrustCheckName(HOSTED_T3_INSTANCE)).toBe(false);
  });

  it("is never trusted by another instance, nor the default one, wherever it runs", () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    vi.stubEnv("RUNNER_ENVIRONMENT", "github-hosted");
    on("linux");
    for (const name of [null, "dev", `${HOSTED_T3_INSTANCE}-2`, "e2e-1-t3"])
      expect(mayTrustCheckName(name)).toBe(false);
    expect(mayTrustCheckName("ios-1")).toBe(true);
  });
});
