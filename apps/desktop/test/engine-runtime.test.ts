// A host runtime on the engine: the engine in this process, its client the owner, a session each.
import { ScriptedAgent } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { startHostRuntime, type EngineHostRuntime } from "../src/host/runtime.ts";

const agents = () =>
  new Map([["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi", "!"] }]] })]]);

function until<T>(runtime: EngineHostRuntime, pick: (state: ClawtrateState) => T | undefined) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(runtime.client.state);
      if (found === undefined) return;
      stop();
      resolve(found);
    };
    const stop = runtime.client.store.subscribe(check);
    check();
  });
}

/** Whether anything still answers on `port`. */
const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.once("open", () => {
      socket.terminate();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

describe("startHostRuntime on the engine", () => {
  it("starts the engine, answers a session's connect and createTask, and stops it all", async () => {
    const home = join(tempDir("engine-runtime-"), "home");
    const runtime = await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      engine: { home, agents: agents(), env: {} },
    });
    const url = runtime.client.state.connection.gatewayUrl!;
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
    expect(runtime.info).toEqual({
      kind: "web",
      version: expect.any(String),
      deviceName: "Clawtrate Web",
      devGateway: null,
    });
    const session = runtime.session({});
    await session.apply({ type: "connect", url });
    await until(runtime, (state) => (state.connection.status === "connected" ? true : undefined));
    const { gatewayId, target } = runtime.client.state.connection;
    const { botId } = await session.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Helps with the garden.",
      stamp: { gatewayId, target },
    });
    const { key } = await session.apply({ type: "createTask", botId, text: "Hello", label: null });
    expect(session.openTasks()).toEqual(new Set([key]));
    const reply = await until(runtime, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
    expect(reply.blocks[0]).toMatchObject({ kind: "text", text: "Hi!" });
    expect(existsSync(home)).toBe(true);

    session.dispose();
    await runtime.stop();
    expect(await answers(Number(new URL(url).port))).toBe(false);
    // Its home is free again: another engine starts in it and finds the task.
    const again = await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      engine: { home, agents: agents(), env: {} },
    });
    await until(again, (state) => state.tasksByBot[botId]?.find((task) => task.key === key));
    await again.stop();
  });

  it("is refused without a home, before anything opens", async () => {
    for (const home of [undefined, ""]) {
      await expect(
        startHostRuntime({
          kind: "web",
          displayName: "Clawtrate Web",
          engine: { home: home as unknown as string, agents: agents(), env: {} },
        }),
      ).rejects.toThrow("The engine needs a home.");
    }
  });
});
