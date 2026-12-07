// A host runtime on the engine: the engine started in this process, and its client connected as
// the owner. Loaded only when a host asks for the engine (`startHostRuntime`'s `engine` option).

import { AttachmentStore } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { createEngineClient, createEngineSession } from "@clawtrate/engine-client";
import { randomBytes, randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { APP_VERSION, type EngineHostRuntime, type EngineRuntimeOptions } from "./runtime.ts";

export async function startEngineRuntime(
  options: EngineRuntimeOptions,
): Promise<EngineHostRuntime> {
  const { home, agents, env } = options.engine;
  // The owner's secret lives only in this process: the engine and its client are both here.
  const ownerSecret = randomBytes(32).toString("base64url");
  const engine = await startEngine({ home, ownerSecret, agents, env });
  const client = createEngineClient({ credential: ownerSecret, open: (url) => new WebSocket(url) });
  await client.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  return {
    client,
    info: {
      kind: options.kind,
      version: APP_VERSION,
      deviceName: options.displayName,
      devGateway: null,
    },
    policy: { devGateway: null, attachments: new AttachmentStore({ newId: randomUUID }) },
    session: (policy) => createEngineSession(client, policy),
    async stop() {
      client.stop();
      await engine.close();
    },
  };
}
