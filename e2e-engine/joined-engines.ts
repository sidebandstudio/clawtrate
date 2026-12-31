import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";

/** The scripted agents, each found on its computer and signed in. */
const agents = new Map(
  [...scriptedAgents()].map(([kind, adapter]) => [
    kind,
    { ...adapter, look: async () => ({ found: true as const, signedIn: true }) },
  ]),
);

export async function startComputer(
  dir: string,
  name: string,
  stops: (() => Promise<unknown>)[],
  workHome?: string,
) {
  const ownerSecret = randomBytes(32).toString("base64url");
  const engine = await startEngine({
    home: join(dir, name),
    ownerSecret,
    agents,
    env: {},
    remoteTurns: true,
    computer: { host: name, os: "test", arch: "arm64" },
    ...(workHome && { workHome }),
  });
  stops.unshift(() => engine.close());
  const owner = createEngineClient({
    credential: ownerSecret,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  stops.unshift(async () => owner.stop());
  await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await expect.poll(() => owner.state.connection.status).toBe("connected");

  async function serve() {
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        port: engine.port,
        ownerSecret,
        engineId: engine.engineId,
        dropped() {},
      },
    })) as EngineHostRuntime;
    stops.unshift(() => runtime.stop());
    const accessToken = createAccessToken();
    const host = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/?token=${accessToken}`;
  }
  return { engine, owner, serve };
}
