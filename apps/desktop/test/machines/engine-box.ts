// A machine reached over SSH, made up in this process: a real engine with the scripted agent stands
// in for the one on the box, and a Unix socket the test makes in front of it stands in for the
// forward. Nothing runs `ssh`, and nothing dials anything but that engine's loopback port.
import { ScriptedAgent } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { createEngineClient, type EngineSocket } from "@clawtrate/engine-client";
import { connect as dial, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";

const SECRET = "owner-secret-4e2d-9b1c-7a3f-55aa";

export const agents = () =>
  new Map([["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi"] }]] })]]);

export function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

/** A Unix socket in front of `port` on loopback, as `ssh -L` holds one; `close` ends it and every connection. */
export async function socketInFront(port: number) {
  const socketPath = join(tempDir("f-"), "e.sock");
  const open = new Set<Socket>();
  const server = createServer((local) => {
    const remote = dial(port, "127.0.0.1");
    const end = () => {
      local.destroy();
      remote.destroy();
    };
    for (const socket of [local, remote]) {
      open.add(socket);
      socket.on("error", end).on("close", () => {
        open.delete(socket);
        end();
      });
    }
    local.pipe(remote).pipe(local);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  let closed: Promise<void> | null = null;
  const close = () =>
    (closed ??= new Promise<void>((resolve) => {
      for (const socket of open) socket.destroy();
      server.close(() => resolve());
    }));
  onTestFinished(close);
  return { socketPath, close };
}

/** The engine on the box, its owner's client there, and the devices it lets in. */
export async function engineBox() {
  const engine = await startEngine({
    home: join(tempDir("box-"), "home"),
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: "box", os: "Ubuntu 24.04", arch: "x64" },
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  const devices = async () =>
    (await owner.read("devices.list", {})) as { id: string; name: string }[];
  return { engine, owner, devices };
}
