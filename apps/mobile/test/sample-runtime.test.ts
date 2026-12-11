// "Try sample bots" as the screens get it: a runtime on the engine's shape. Out of
// tsconfig.node.json: the runtime brings React Native's globals (#1144).
import { ClawtrateClient } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { sampleRuntime, type Runtime } from "../src/runtime.ts";
import { SAMPLE_READ_ONLY } from "../src/sample-bots.ts";

vi.mock("react-native", () => ({ Settings: { get: () => undefined, set: () => {} } }));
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
});
