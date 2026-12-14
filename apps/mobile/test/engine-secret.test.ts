// The test engine's owner secret stays with the Simulator checks: an iPhone that isn't the Simulator
// never takes an engine, and no failed launch puts the secret in what the checks print.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEV_ENGINE_CREDENTIAL, DEV_ENGINE_URL, devEngineHint } from "../src/host/dev-engine.ts";
import { activate, simctlOnce, type SimctlResult } from "../simulator/harness.ts";

const SECRET = "owner-secret-3f9c-41d2-a7e0-5b8e";
const URL = "ws://127.0.0.1:47123/ws";

const environment = (values: Record<string, string>) =>
  vi.fn((name: string) => values[name] ?? null);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("which engine the app runs on", () => {
  const named = { [DEV_ENGINE_URL]: URL, [DEV_ENGINE_CREDENTIAL]: SECRET };

  it("takes none on a device that isn't the Simulator, whatever its environment says", () => {
    const read = environment(named);
    expect(devEngineHint({ isSimulator: () => false, simulatorEnvironment: read })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("takes the Simulator's, only at a loopback address and with a credential", () => {
    const simulator = (values: Record<string, string>) => ({
      isSimulator: () => true,
      simulatorEnvironment: environment(values),
    });
    expect(devEngineHint(simulator(named))).toEqual({ url: URL, credential: SECRET });
    expect(devEngineHint(simulator({ ...named, [DEV_ENGINE_URL]: "wss://elsewhere/ws" }))).toBe(
      null,
    );
    expect(devEngineHint(simulator({ [DEV_ENGINE_URL]: URL }))).toBeNull();
  });
});

describe("a failed launch on the engine", () => {
  it("says what failed without the secret", () => {
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "6E2B0D41-0945-4000-8000-0000000000B2");
    vi.stubEnv("CLAWTRATE_IOS_BUNDLE", "dev.clawtrate.mobile");
    vi.stubEnv("CLAWTRATE_IOS_ENGINE_CREDENTIAL", SECRET);
    const asked: string[][] = [];
    const failed = (args: string[]): SimctlResult => {
      asked.push(args);
      return { status: 1, stdout: "", stderr: `launch refused, environment held ${SECRET}` };
    };
    expect(() => activate({ run: failed })).toThrow(/launch refused/);
    expect(() => activate({ run: failed })).not.toThrow(SECRET);
    expect(() =>
      simctlOnce(["launch", "device", "dev.clawtrate.mobile", SECRET], failed),
    ).not.toThrow(SECRET);
    // The launch itself never carries it as an argument.
    expect(asked.slice(0, 2).flat()).not.toContain(SECRET);
  });
});
