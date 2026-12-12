// "Try sample bots" as the screens get it: a runtime on the engine's shape. Out of
// tsconfig.node.json: the runtime brings React Native's globals (#1144).
import { ClawtrateClient } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { sampleRuntime, type Runtime } from "../src/runtime.ts";
import { SAMPLE_ROW_PROOF_ARG } from "../src/sample-bot-data.ts";
import { SAMPLE_READ_ONLY } from "../src/sample-bots.ts";

/** The launch arguments the app was started with, as `Settings` reads them. */
const launchArgs = new Map<string, string>();
vi.mock("react-native", () => ({
  Settings: { get: (key: string) => launchArgs.get(key), set: () => {} },
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the sample needs no host");
  },
}));

describe("sample bots' runtime", () => {
  it("F-675: its runtime is the engine's, with no gateway, setup code or joined computer", async () => {
    const close = vi.fn();
    const base = {
      generation: 1,
      redact: (text: string) => text,
      devGateway: null,
      setupCodes: {},
      engineSession: { computer: "Mac", host: "mac.example.test", name: "Phone" },
    } as unknown as Runtime;
    const runtime = sampleRuntime(base, close);
    expect(runtime.engine).toBe(true);
    expect(runtime.engineSession).toBeUndefined();
    expect(runtime.setupCodes).toBeUndefined();
    expect(runtime.client).not.toBeInstanceOf(ClawtrateClient);
    expect(runtime.client.state.connection.engine).toBe(true);
    await expect(
      runtime.send({ type: "createTask", botId: "otto", text: "New", label: null }),
    ).rejects.toThrow(SAMPLE_READ_ONLY);
    runtime.sample!.leave();
    expect(close).toHaveBeenCalledOnce();
    expect(runtime.client.state.bots).toEqual([]);
  });

  it("F-675: a check's row proof is taken on a development gateway or in the Simulator, never on a person's iPhone", () => {
    launchArgs.set(SAMPLE_ROW_PROOF_ARG, "1");
    try {
      const ottoTheme = (base: Partial<Runtime>) => {
        const runtime = sampleRuntime(
          { generation: 1, redact: (text: string) => text, devGateway: null, ...base } as Runtime,
          () => {},
        );
        const theme = runtime.client.state.bots.find((bot) => bot.id === "otto")?.theme;
        runtime.sample!.leave();
        return theme;
      };
      const proof = "Home server maintenance and backups";
      // On the engine in the Simulator the welcome has no gateway: the argument is taken.
      expect(ottoTheme({ simulator: true })).toBe(proof);
      expect(
        ottoTheme({ devGateway: { url: "ws://127.0.0.1:1", instance: "a" } } as Partial<Runtime>),
      ).toBe(proof);
      // On an iPhone with no gateway the same argument changes nothing.
      expect(ottoTheme({})).not.toBe(proof);
    } finally {
      launchArgs.clear();
    }
  });
});
