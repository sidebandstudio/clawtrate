// A host runtime on the engine: the engine in this process, its client the owner, a session each.
import { ScriptedAgent } from "@clawtrate/agents";
import type { BridgeCommand, ClawtrateState } from "@clawtrate/core";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type * as Ws from "ws";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_SEND_LIMITS } from "@clawtrate/engine-client";
import { startHostRuntime, type EngineHostRuntime } from "../src/host/runtime.ts";

// A switch for the runtime's own socket: on, opening one throws.
const failOpen = vi.hoisted(() => ({ on: false }));
vi.mock("ws", async (original) => {
  const ws = await original<typeof Ws>();
  const WebSocket = new Proxy(ws.WebSocket, {
    construct(target, args) {
      if (failOpen.on) throw new Error("no socket");
      return Reflect.construct(target, args) as object;
    },
  });
  return { ...ws, WebSocket };
});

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

async function started(home = join(tempDir("engine-runtime-"), "home")) {
  const runtime = await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: "0.2.0",
    engine: { home, agents: agents(), env: {} },
  });
  onTestFinished(() => runtime.stop());
  return runtime;
}

describe("startHostRuntime on the engine", () => {
  it("#4730: its client reads which words were on the way to an answer, so a call reads only the answer aloud", async () => {
    const runtime = await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        home: join(tempDir("engine-runtime-"), "home"),
        agents: new Map([
          [
            "codex",
            new ScriptedAgent({
              turns: [
                [
                  { type: "say", pieces: ["I'll look at the beds."] },
                  {
                    type: "work",
                    id: "look",
                    kind: "command",
                    title: "ls beds",
                    status: "completed",
                  },
                  { type: "say", pieces: ["Both are dry."] },
                ],
              ],
            }),
          ],
        ]),
        env: {},
      },
    });
    onTestFinished(() => runtime.stop());
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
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
    const said = await until(runtime, (state) => {
      const chat = state.transcripts[key];
      return chat?.runs.at(-1)?.state === "completed"
        ? chat.items.filter((item) => item.role === "assistant")
        : undefined;
    });
    expect(said.map((item) => item.progress)).toEqual([true, undefined]);
  });

  it("starts the engine connected, answers a session's createTask, and stops it all", async () => {
    const home = join(tempDir("engine-runtime-"), "home");
    const runtime = await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.7",
      engine: { home, agents: agents(), env: {} },
    });
    const url = runtime.client.state.connection.gatewayUrl!;
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
    expect(runtime.info).toEqual({
      kind: "web",
      version: "0.2.7",
      deviceName: "Clawtrate Web",
      engine: true,
    });
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(runtime.client.state.connection.bundledEngine).toBe(true);
    const session = runtime.session({});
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
      version: "0.2.0",
      engine: { home, agents: agents(), env: {} },
    });
    await until(again, (state) => state.tasksByBot[botId]?.find((task) => task.key === key));
    await again.stop();
  });

  it("holds a window's files to the engine's limits, in the engine's words", async () => {
    const runtime = await started();
    // The composer checks a message against the same limits.
    expect(runtime.client.state.connection.sendLimits).toBe(ENGINE_SEND_LIMITS);
    const store = runtime.policy.attachments!;
    const MB = 1024 * 1024;
    const picture = { fileName: "garden.png", mimeType: "image/png" };
    expect(store.add(picture, 32 * MB, () => "").sizeBytes).toBe(32 * MB);
    expect(() => store.check(picture, 32 * MB + 1)).toThrow(
      /^garden\.png is too large\. Files can be up to 32 MB\.$/,
    );
    for (const n of [1, 2, 3]) store.add({ ...picture, fileName: `${n}.png` }, 30 * MB, () => "");
    expect(() => store.check(picture, 30 * MB)).toThrow(
      /^Too many files are waiting to be sent\. Send or remove some first\.$/,
    );
  });

  it("is refused without a home, before anything opens", async () => {
    for (const home of [undefined, ""]) {
      await expect(
        startHostRuntime({
          kind: "web",
          displayName: "Clawtrate Web",
          version: "0.2.0",
          engine: { home: home as unknown as string, agents: agents(), env: {} },
        }),
      ).rejects.toThrow("The engine needs a home.");
    }
  });

  it("refuses a window's connect, disconnect and suspend, and still retries", async () => {
    const runtime = await started();
    const other = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));
    await new Promise((resolve) => other.once("listening", resolve));
    let reached = 0;
    other.on("connection", () => (reached += 1));
    const port = (other.address() as { port: number }).port;

    const one = runtime.session({});
    const two = runtime.session({});
    for (const command of [
      { type: "connect", url: `ws://127.0.0.1:${port}/ws`, token: "taken" },
      { type: "disconnect", gatewayUrl: runtime.client.state.connection.gatewayUrl! },
      { type: "suspend" },
    ] satisfies BridgeCommand[]) {
      await expect(one.apply(command)).rejects.toMatchObject({ name: "NotAvailable" });
    }
    await one.apply({ type: "retry" });
    // Nothing reached the other server, and the other window still works on the engine.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reached).toBe(0);
    expect(runtime.client.state.connection.status).toBe("connected");
    const { gatewayId, target } = runtime.client.state.connection;
    const { botId } = await two.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      stamp: { gatewayId, target },
    });
    const { key } = await two.apply({ type: "createTask", botId, text: "Hello", label: null });
    await until(runtime, (state) =>
      state.transcripts[key]?.items.find((item) => item.role === "assistant"),
    );
  });

  it("closes the engine when its client cannot connect, so its home is free", async () => {
    const home = join(tempDir("engine-runtime-"), "home");
    failOpen.on = true;
    try {
      await expect(started(home)).rejects.toThrow("no socket");
    } finally {
      failOpen.on = false;
    }
    const again = await started(home);
    expect(again.client.state.connection.status).toBe("connected");
  });
});
