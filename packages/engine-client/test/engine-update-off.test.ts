// The engine's own update through the session against an engine with its in-app update switched
// off (`IN_APP_UPDATE`), as engines before it had it: the calls go unanswered, as on an engine from
// before them, and the update program it was given never starts.
import { describe, expect, it, vi } from "vitest";
import { connected, engine, peer, until } from "./engine.ts";
import type * as UpdateCalls from "../../engine/src/update-calls.ts";

vi.mock("../../engine/src/update-calls.ts", async (actual) => ({
  ...(await actual<typeof UpdateCalls>()),
  IN_APP_UPDATE: false,
}));

describe("against an engine with the in-app update switched off", () => {
  it("reads a check and an update as an engine too old for them, starting nothing", async () => {
    const started: string[] = [];
    const off = await engine([], {
      update: async (args) => {
        started.push(args.join(" "));
        return '{"available":"2.0.0","current":"1.0.0"}';
      },
    });
    const me = await peer(off.address);
    await connected(me.client);
    await me.apply({ type: "checkEngineUpdate" });
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "failed" && state.engineUpdate,
      ),
    ).toEqual({ phase: "failed", reason: "not-available" });
    await me.apply({ type: "dismissEngineUpdate" });
    await me.apply({ type: "updateEngine", now: true });
    expect(
      await until(
        me.client,
        (state) => state.engineUpdate?.phase === "failed" && state.engineUpdate,
      ),
    ).toEqual({ phase: "failed", reason: "not-available", asked: true });
    expect(started).toEqual([]);
  });
});
