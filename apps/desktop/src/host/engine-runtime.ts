// A host runtime on the engine: the engine started in this process, or one the host started in a
// process of its own, and its client connected as the owner (`startHostRuntime`).

import {
  AttachmentStore,
  type BridgeCommand,
  type BridgePolicy,
  type BridgeSession,
} from "@clawtrate/core";
import type { Engine } from "@clawtrate/engine";
import {
  createEngineClient,
  createEngineSession,
  createStartRecovery,
  ENGINE_ATTACHMENTS,
  ENGINE_SEND_LIMITS,
  handedForSave,
  NotAvailable,
  type EngineClient,
  type StartRecovery,
  workFileForSave,
} from "@clawtrate/engine-client";
import { randomBytes, randomUUID } from "node:crypto";
import { googleHost } from "./google.ts";
import { WebSocket } from "ws";
import type { EngineHostRuntime, EngineRuntimeOptions } from "./runtime.ts";
import { windowFiles } from "./waiting-files.ts";

/**
 * What a window may not send: the one client holds the owner's secret and is every window's, so
 * only the host chooses where it connects and when it lets go. `retry` stays for an engine in this
 * process: it reconnects to the engine's own address.
 */
const HOST_ONLY: ReadonlySet<BridgeCommand["type"]> = new Set(["connect", "disconnect", "suspend"]);

/**
 * A window's session of `client`, which refuses what only the host chooses. `ownRetry`: the client
 * reconnects by itself, so a window's retry dials; otherwise the host brings it back, and a
 * window's retry asks the host to (`hostRetry`).
 */
export function windowSession(
  client: EngineClient,
  policy: BridgePolicy,
  ownRetry: boolean,
  /** Where the host brings the client back: a window's retry asks it. */
  hostRetry?: () => void | Promise<void>,
  /** The window's starts whose answer never came, kept across the sessions it is given. */
  recovery?: StartRecovery,
): BridgeSession {
  const session = createEngineSession(client, policy, undefined, recovery);
  return {
    ...session,
    apply: (command) => {
      if (HOST_ONLY.has(command.type)) return Promise.reject(new NotAvailable());
      if (command.type !== "retry") return session.apply(command);
      if (ownRetry) {
        client.retry();
        return Promise.resolve(undefined as never);
      }
      return Promise.resolve(hostRetry?.()) as Promise<never>;
    },
  };
}

const OTHER_ENGINE = { code: "ENGINE_MISMATCH", message: "Another engine answered.", hint: null };

/**
 * Resolves once the client is welcomed by the engine `engineId`; rejects when that engine refuses
 * it, its socket closes first, or another engine answers.
 */
function welcomedBy(client: EngineClient, engineId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const { status, error, gatewayId } = client.state.connection;
      if (status === "connecting") return;
      stop();
      if (status === "connected" && gatewayId === engineId) return resolve();
      reject(
        new Error(
          status === "connected"
            ? OTHER_ENGINE.message
            : (error?.message ?? "The engine didn't let this host in."),
        ),
      );
    };
    const stop = client.store.subscribe(check);
    check();
  });
}

const engineUrl = (port: number) => `ws://127.0.0.1:${port}/ws`;

export { engineUrl as loopbackEngineUrl };

export async function startEngineRuntime(
  options: EngineRuntimeOptions,
): Promise<EngineHostRuntime> {
  const given = options.engine;
  // An engine the host started in a process of its own: the client follows it only as the host says.
  const attached = "port" in given ? given : null;
  let engine: Engine | null = null;
  let listening: { port: number; ownerSecret: string; engineId: string; copiedFrom?: string };
  if (attached !== null) listening = attached;
  else {
    // The owner's secret lives only in this process: the engine and its client are both here.
    const ownerSecret = randomBytes(32).toString("base64url");
    const { home, agents, env, importFrom } = given as Exclude<typeof given, { port: number }>;
    const { startEngine } = await import("@clawtrate/engine");
    engine = await startEngine({
      home,
      ownerSecret,
      agents,
      env,
      ...(importFrom === undefined ? {} : { importFrom }),
    });
    listening = { port: engine.port, ownerSecret, engineId: engine.engineId };
  }
  const client = createEngineClient({
    credential: listening.ownerSecret,
    open: (url) => new WebSocket(url),
    beside: (url) => new WebSocket(url),
    // The host brings it back to an engine of its own process: it never dials the old address.
    reconnect: attached === null,
    // The composer checks a message against the limits its store below holds files to.
    fileLimits: ENGINE_SEND_LIMITS,
    showsFiles: true,
    showsMailFiles: true,
    showsT3Code: true,
    showsDrafts: true,
    showsNeedsPlan: true,
    showsWidgets: true,
    readsProgress: true,
    showsLimit: true,
    showsServiceWaits: true,
    showsWorkspaces: true,
    readsBack: true,
    readsRoutineFiles: true,
    // The local owner's client notices an engine that stops answering on an open connection (#2576).
    liveness: true,
  });
  // The latest phone or app that joined with a code, for Connect a phone's sheet: the engine says
  // it by the code's id, never the code. Followed while the client is.
  const unfollowJoined = client.onDevicePaired(({ codeId, deviceId, name }) =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, joined: { codeId, deviceId, name } },
    })),
  );
  /** A start that may find room again: the screens no longer say that the disk is full. */
  const notFull = () => {
    const { diskFull, ...connection } = client.state.connection;
    if (diskFull) client.store.update((state) => ({ ...state, connection }));
  };
  /** Whether an engine has let this host in once: later attaches bring the client back to it. */
  let attachedOnce = false;
  /** Connects to `next` with its secret, and keeps the client there only if that engine answers. */
  const attach = async (next: typeof listening) => {
    notFull();
    await client.connect({
      url: engineUrl(next.port),
      token: next.ownerSecret,
      // The engine on its new port is the same one: what the windows hold stays while it comes back.
      engineId: next.engineId,
    });
    // A fresh dial resets the connection. Mark this client before its welcome reaches the window.
    if (engine || attached?.bundledEngine)
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, bundledEngine: true },
      }));
    try {
      await welcomedBy(client, next.engineId);
      attachedOnce = true;
    } catch (error) {
      // Bringing it back, a socket that went before any welcome (it closed, or the engine stayed
      // silent) leaves the client waiting as a drop does: the host dials again (`dropped`).
      // At start, and on a refusal or another engine, the client is let go as before.
      const { status, error: refusal } = client.state.connection;
      if (!attachedOnce || status !== "reconnecting") {
        // Disconnect clears the last engine's data. Keep only the reason this attempt failed.
        const reason = status === "connected" ? OTHER_ENGINE : refusal;
        client.disconnect();
        if (reason) {
          client.store.update((state) => ({
            ...state,
            connection: {
              ...state.connection,
              status: refusal ? "error" : "disconnected",
              error: reason,
            },
          }));
        }
      }
      throw error;
    }
  };
  /** Nothing dials until the host says where the engine listens; the screens say it reconnects. */
  const detach = (diskFull = false) => {
    // Looked at again, and still no room: nothing on the screens moves.
    if (diskFull && client.state.connection.diskFull) return;
    client.suspend();
    notFull();
    client.store.update((state) => ({
      ...state,
      connection: {
        ...{ ...state.connection, status: "reconnecting", retryAt: null },
        ...(diskFull && { diskFull }),
      },
    }));
  };
  /** A window's Try again: the screens say it connects, until that start finds no room either. */
  const retry = () => {
    notFull();
    return attached?.retry?.();
  };
  try {
    await attach(listening);
  } catch (error) {
    unfollowJoined();
    client.stop();
    await engine?.close();
    throw error;
  }
  if (attached !== null) {
    // A drop of the client's socket, which leaves it waiting: the host says where to go back to.
    let was = client.state.connection.status;
    client.store.subscribe(({ connection: { status } }) => {
      const drop = status === "reconnecting" && (was === "connected" || was === "connecting");
      was = status;
      if (drop) attached.dropped();
    });
  }
  return {
    client,
    ...(listening.copiedFrom !== undefined && { copiedFrom: listening.copiedFrom }),
    ...(options.kind === "desktop" && { google: googleHost(client) }),
    info: {
      kind: options.kind,
      version: options.version,
      deviceName: options.displayName,
      engine: true,
    },
    // The engine's file limits and words: the desktop window and the web host on the engine both
    // hold their files here. A browser's page can go without a word: its files have a time limit.
    policy: {
      attachments:
        options.kind === "desktop"
          ? windowFiles()
          : new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS }),
    },
    // The client reconnects to an engine of this process by itself; to one the host started, a
    // window's retry asks the host.
    session: (policy, recovery = createStartRecovery()) =>
      windowSession(client, policy, attached === null, retry, recovery),
    handedFile: (stamp, taskId, fileId) => handedForSave(client, stamp, taskId, fileId),
    workFile: (stamp, file) => workFileForSave(client, stamp, file),
    reattach: attach,
    detach,
    async stop() {
      unfollowJoined();
      client.stop();
      await engine?.close();
    },
  };
}
