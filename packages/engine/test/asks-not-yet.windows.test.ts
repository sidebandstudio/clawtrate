// OpenCode on a real Windows computer: a bot on it that asks before changes isn't made and starts
// nothing. Which system it is comes from the computer itself; no OpenCode is there or needed.
// Elsewhere this case is skipped, and asks-not-yet.test.ts checks the same with a made-up computer.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { AcpAdapter, type AgentAdapter, AsksNotYetError, OPENCODE } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { type ShellAgent, startEngine } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

describe.runIf(process.platform === "win32")("OpenCode on Windows", () => {
  it("a bot that asks before changes isn't made on OpenCode, one with full access is, and nothing is started for asking", async () => {
    const started: unknown[] = [];
    const real = new AcpAdapter({
      ...{ agent: OPENCODE, version: "0.0.0-test" },
      start: (launch) => {
        started.push(launch);
        throw new Error("nothing starts here");
      },
    });
    // Its look is stood in for: with no model of a provider, a new bot would wait for that first.
    const models = [
      { id: "bravo/one", name: "bravo/one", isDefault: true, efforts: [], fast: false },
    ];
    const adapter: AgentAdapter = {
      kind: "opencode",
      capabilities: () => real.capabilities(),
      look: async () => ({ found: true, signedIn: true, models }),
      openSession: (input) => real.openSession(input),
    };
    await expect(
      adapter.openSession({
        ...{ cwd: tempDir("bot-"), env: {}, instructions: "", model: "bravo/one" },
        permissionMode: "ask",
      }),
    ).rejects.toThrow(AsksNotYetError);
    expect(started).toEqual([]);

    const engine = await startEngine({
      ...{ home: join(tempDir("engine-"), "home"), ownerSecret: SECRET, clock: manualClock() },
      agents: new Map([["opencode", adapter]]),
      env: { Path: tempDir("path-"), SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const { t, agents } = await peer.next();
      const row = (agents as ShellAgent[] | undefined)?.find(({ agent }) => agent === "opencode");
      if (t === "shell" && row?.state === "ready") break;
    }
    const make = async (permissions: "ask" | "full"): Promise<Frame> => {
      const id = randomUUID();
      const payload = { name: "Ada", job: "Helps.", agent: "opencode", model: "bravo/one" };
      peer.send({ t: "command", id, kind: "bot.create", payload: { ...payload, permissions } });
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "result" && frame.id === id) return frame;
      }
    };
    expect(await make("ask")).toMatchObject({
      ok: false,
      reason:
        "Asking before changes doesn't work with OpenCode on Windows yet. Choose another agent, or give Ada full access.",
    });
    expect(await make("full")).toMatchObject({ ok: true });
  });
});
