// The plan's limits a look asks Codex for, over a stand-in for `codex app-server`.
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { CodexAdapter, type AgentTransport, type Clock } from "../../src/index.ts";
import { LIMITS_READ_MS } from "../../src/models.ts";

const resetsAt = Date.parse("2026-12-23T01:00:00.000Z") / 1000;
const LIMITS = {
  limitId: "codex",
  primary: { usedPercent: 42, windowDurationMins: 300, resetsAt },
  secondary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: null },
};

/** `limits` answers the ask: a snapshot, "refused", "empty" for no answer in it, or "slow" for never. */
function standIn(limits: unknown) {
  const methods: string[] = [];
  const waits: { ms: number; wake: () => void }[] = [];
  const clock: Clock = { sleep: (ms) => new Promise((wake) => waits.push({ ms, wake })) };
  const start = () => {
    const frames = new EventEmitter();
    const answer = (method: string): Record<string, unknown> | undefined => {
      if (method === "initialize") return { result: {} };
      if (method === "account/read") {
        const account = { type: "chatgpt", email: null, planType: "plus", workspaceName: null };
        return { result: { account, requiresOpenaiAuth: true } };
      }
      if (method === "account/rateLimits/read" && limits === "slow") return undefined;
      if (method === "account/rateLimits/read" && limits === "empty") return { result: null };
      if (method === "account/rateLimits/read" && limits !== "refused")
        return { result: { rateLimits: limits } };
      return { error: { code: -32601, message: "unknown" } };
    };
    const transport: AgentTransport = {
      send(frame) {
        const { id, method = "" } = frame as { id?: number; method?: string };
        methods.push(method);
        const reply = id === undefined ? undefined : answer(method);
        if (reply) queueMicrotask(() => frames.emit("frame", { id, ...reply }));
      },
      onFrame(listener) {
        frames.on("frame", listener);
        return () => frames.off("frame", listener);
      },
      onExit: () => () => {},
    };
    return { transport, stop() {} };
  };
  const adapter = new CodexAdapter({ version: "0.0.0", start, codexPath: process.execPath, clock });
  const look = (readLimits?: () => boolean) =>
    adapter.look({
      env: {},
      cwd: "/",
      signal: new AbortController().signal,
      ...(readLimits && { readLimits }),
    });
  return { look, waits, asks: () => methods.filter((each) => each === "account/rateLimits/read") };
}

describe("the limits a look asks Codex for", () => {
  it("#4655: gives the share used, 0 to 100, its reset and its length, only when told to ask", async () => {
    const { look, asks } = standIn(LIMITS);
    expect(await look(() => true)).toMatchObject({
      limits: {
        windows: [
          {
            id: "primary",
            usedPercent: 42,
            resetsAt: "2026-12-23T01:00:00.000Z",
            windowMinutes: 300,
          },
          { id: "secondary", usedPercent: 1, windowMinutes: 10080 },
        ],
      },
    });
    expect(await look(() => false)).not.toHaveProperty("limits");
    expect(await look()).not.toHaveProperty("limits");
    expect(asks()).toHaveLength(1);
  });

  it("#4655: a refusal, another shape or a slow answer is no reading, and the look still says signed in", async () => {
    for (const limits of ["refused", "empty", null, undefined, {}, "soon"]) {
      expect(await standIn(limits).look(() => true)).toEqual({
        found: true,
        signedIn: true,
        plan: "plus",
      });
    }
    const slow = standIn("slow");
    const looking = slow.look(() => true);
    await expect.poll(() => slow.waits.some(({ ms }) => ms === LIMITS_READ_MS)).toBe(true);
    for (const { ms, wake } of slow.waits) if (ms === LIMITS_READ_MS) wake();
    expect(await looking).toEqual({ found: true, signedIn: true, plan: "plus" });
  });
});
