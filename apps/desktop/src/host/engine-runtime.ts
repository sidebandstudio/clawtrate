// A host runtime on the engine: the engine started in this process, or one the host started in a
// process of its own, and its client connected as the owner. Loaded only when a host asks
// for the engine (`startHostRuntime`'s `engine` option).

import { AttachmentStore, type BridgeCommand, type BridgeSession } from "@clawtrate/core";
import { startEngine, type Engine } from "@clawtrate/engine";
import {
  createEngineClient,
  createEngineSession,
  NotAvailable,
  type EngineClient,
} from "@clawtrate/engine-client";
import { randomBytes, randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { APP_VERSION, type EngineHostRuntime, type EngineRuntimeOptions } from "./runtime.ts";

/**
 * What a window may not send: the one client holds the owner's secret and is every window's, so
 * only the host chooses where it connects and when it lets go. `retry` stays: it reconnects to
 * the engine's own address.
 */
const HOST_ONLY: ReadonlySet<BridgeCommand["type"]> = new Set(["connect", "disconnect", "suspend"]);

/** Resolves once the client is welcomed; rejects when the engine refuses it. */
function welcomed(client: EngineClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const { status, error } = client.state.connection;
      if (status !== "connected" && status !== "error") return;
      stop();
      if (status === "connected") resolve();
      else reject(new Error(error?.message ?? "The engine refused this host."));
    };
    const stop = client.store.subscribe(check);
    check();
  });
}

const engineUrl = (port: number) => `ws://127.0.0.1:${port}/ws`;

export async function startEngineRuntime(
  options: EngineRuntimeOptions,
): Promise<EngineHostRuntime> {
  const given = options.engine;
  let engine: Engine | null = null;
  let port: number;
  let ownerSecret: string;
  if ("port" in given) ({ port, ownerSecret } = given);
  else {
    // The owner's secret lives only in this process: the engine and its client are both here.
    ownerSecret = randomBytes(32).toString("base64url");
    const { home, agents, env } = given;
    engine = await startEngine({ home, ownerSecret, agents, env });
    port = engine.port;
  }
  const client = createEngineClient({ credential: ownerSecret, open: (url) => new WebSocket(url) });
  let url = engineUrl(port);
  try {
    await client.connect({ url });
    await welcomed(client);
  } catch (error) {
    client.stop();
    await engine?.close();
    throw error;
  }
  return {
    client,
    info: {
      kind: options.kind,
      version: APP_VERSION,
      deviceName: options.displayName,
      devGateway: null,
    },
    policy: { devGateway: null, attachments: new AttachmentStore({ newId: randomUUID }) },
    session(policy): BridgeSession {
      const session = createEngineSession(client, policy);
      return {
        ...session,
        apply: (command) =>
          HOST_ONLY.has(command.type) ? Promise.reject(new NotAvailable()) : session.apply(command),
      };
    },
    reattach(next) {
      // Where it was: at once, not after the client's own wait. Elsewhere: a new address.
      if (engineUrl(next) === url) return client.retry();
      url = engineUrl(next);
      void client.connect({ url });
    },
    async stop() {
      client.stop();
      await engine?.close();
    },
  };
}
