// The app's runtime on an engine instead of a gateway: the real engine in this process, its agent
// scripted, reached over a socket as the phone reaches it. Out of tsconfig.node.json: the runtime
// brings React Native's globals, which the engine's Node sources don't type-check under.
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ClawtrateState, KeyValueStore, WebSocketLike } from "@clawtrate/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import { NOT_AVAILABLE } from "../../../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../../../packages/engine/src/index.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { createGatewayStore } from "../src/host/gateways.ts";
import type { IosHost } from "../src/host/index.ts";
import type { Runtime } from "../src/runtime.ts";

const hint = vi.hoisted(() => ({ url: "", credential: "" }));
/** What the app did through its host: each socket it opened, each key it kept, the install mark. */
const host = vi.hoisted(() => ({ opened: [] as string[], kept: [] as string[], installed: 0 }));

vi.mock("react-native", () => ({ Settings: { get: () => undefined, set: () => {} } }));
vi.mock("../src/host/index.ts", () => {
  const storage: KeyValueStore = {
    get: async () => null,
    set: async (key) => {
      host.kept.push(key);
    },
    delete: async () => {},
  };
  const unused = () => {
    throw new Error("not on an engine");
  };
  const iosHost: Partial<IosHost> = {
    host: {
      client: { displayName: "Clawtrate iPhone", version: "0.1.0", platform: "ios" },
      storage,
      createWebSocket: (url) => {
        host.opened.push(url);
        return new WebSocket(url) as unknown as WebSocketLike;
      },
      signer: { loadIdentity: unused, sign: unused },
      randomId: randomUUID,
    },
    gateways: createGatewayStore({ ...storage, set: async () => {} }),
    devGateway: null,
    devEngine: hint,
    secrets: { redact: (text) => text, excerpt: (text) => text } as IosHost["secrets"],
    installedBefore: false,
    markInstalled: () => {
      host.installed += 1;
    },
  };
  return { createIosHost: () => iosHost };
});

const REPLY = "The beds are watered.";

let engine: Engine;
let runtime: Runtime;
let botId: string;

/** Resolves with what `pick` finds in the runtime's state, as soon as it finds it. */
function until<T>(pick: (state: ClawtrateState) => T | undefined | null | false): Promise<T> {
  return new Promise((resolve) => {
    const check = () => {
      const found = pick(runtime.client.state);
      if (found === undefined || found === null || found === false) return;
      stop();
      resolve(found);
    };
    const stop = runtime.client.store.subscribe(check);
    check();
  });
}

const stamp = () => ({
  gatewayId: runtime.client.state.connection.gatewayId,
  target: runtime.client.state.connection.target,
});

beforeAll(async () => {
  const ownerSecret = randomBytes(32).toString("base64url");
  const agent = new ScriptedAgent({
    turns: [
      [{ type: "say", pieces: ["The beds", " are watered."] }],
      [{ type: "ask", id: "wait", kind: "question", prompt: "Which bed next?" }],
    ],
  });
  engine = await startEngine({
    home: join(tempDir("mobile-engine-"), "home"),
    ownerSecret,
    agents: new Map([["codex", agent]]),
    env: {},
  });
  hint.url = `ws://127.0.0.1:${engine.port}/ws`;
  hint.credential = ownerSecret;
  runtime = (await import("../src/runtime.ts")).startRuntime();
  await until((state) => state.connection.status === "connected");
  ({ botId } = await runtime.send({
    type: "createBot",
    name: "Ada",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Looks after the garden.",
    stamp: stamp(),
  }));
});

afterAll(async () => {
  runtime?.client.stop();
  await engine?.close();
});

describe("the app on an engine", () => {
  it("lists the engine's bots, sends a message, shows the reply, and stops a run", async () => {
    expect(runtime.setupCodes).toBeUndefined();
    const listed = await until((state) => state.bots.find((bot) => bot.id === botId));
    expect(listed.name).toBe("Ada");

    const { key } = await runtime.send({
      type: "createTask",
      botId,
      text: "Water the beds",
      label: null,
    });
    await runtime.send({ type: "openSession", key });
    const done = await until((state) => {
      const transcript = state.transcripts[key];
      return transcript?.runs[0]?.state === "completed" && transcript;
    });
    expect(
      done.items.map((item) => [
        item.role,
        item.blocks[0]?.kind === "text" ? item.blocks[0].text : null,
      ]),
    ).toEqual([
      ["user", "Water the beds"],
      ["assistant", REPLY],
    ]);

    await runtime.send({
      type: "sendMessage",
      key,
      text: "And next?",
      mode: "auto",
      attachmentIds: [],
    });
    const running = await until(
      (state) =>
        state.transcripts[key]?.runs[1]?.state === "waiting" && state.transcripts[key]!.runs[1]!,
    );
    await runtime.send({ type: "stopRun", key, runId: running.id });
    await until((state) => state.transcripts[key]?.runs[1]?.state === "stopped");
  });

  it("refuses what the engine doesn't answer as not available", async () => {
    const at = stamp();
    const refused = [
      runtime.send(
        { type: "readUsage", botId, period: "today", timeZone: "UTC", detail: true, stamp: at },
        () => true,
      ),
      runtime.send({ type: "readComposerMenu", key: null, trigger: "/" }),
      runtime.client.readProfileSettings(botId, at),
      runtime.client.refreshProfileBot(botId, at),
      runtime.client.eraseDevicePairing("ws://127.0.0.1:1/ws", []),
    ];
    for (const each of refused) await expect(each).rejects.toThrow(NOT_AVAILABLE);
    expect(() => runtime.client.linkTasks([])).toThrow(NOT_AVAILABLE);
    expect(() => runtime.client.requireNoPendingGatewayMessages()).toThrow(NOT_AVAILABLE);
    // "@" lists the engine's bots.
    expect(await runtime.send({ type: "readComposerMenu", key: null, trigger: "@" })).toEqual([
      { kind: "bot", name: "Ada", description: null, insert: "@Ada" },
    ]);
    // The engine stays connected: a refusal is the command's alone.
    expect(runtime.client.state.connection.status).toBe("connected");
  });

  it("sends the credential to the engine it was started on and no other address", async () => {
    const elsewhere = "wss://elsewhere.example/ws";
    await expect(runtime.send({ type: "connect", url: elsewhere, token: null })).rejects.toThrow(
      NOT_AVAILABLE,
    );
    await expect(runtime.client.connect({ url: elsewhere })).rejects.toThrow(NOT_AVAILABLE);
    await expect(
      runtime.send({ type: "connect", url: "ws://127.0.0.1:1/ws", token: null }),
    ).rejects.toThrow(NOT_AVAILABLE);
    expect(host.opened.every((url) => url === hint.url)).toBe(true);
    expect(runtime.client.state.connection).toMatchObject({
      status: "connected",
      gatewayUrl: hint.url,
    });
  });

  it("keeps drafts in memory and leaves the install unmarked", async () => {
    const at = runtime.drafts.place(runtime.client.state.connection, "agent:ada:roses").key;
    runtime.drafts.set(at, "Water the roses");
    expect(runtime.drafts.get(at)).toBe("Water the roses");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.kept).toEqual([]);
    expect(host.installed).toBe(0);
  });
});
