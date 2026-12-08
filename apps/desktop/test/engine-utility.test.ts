// The engine's own process (`src/engine/utility.ts`), in this process: fake ports in place of
// Electron's, a real engine in a temporary home and a scripted agent.
import { ScriptedAgent } from "@clawtrate/agents";
import { createEngineClient, type EngineClient } from "@clawtrate/engine-client";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  serveEngine,
  type EngineReady,
  type MainPort,
  type ParentPort,
} from "../src/engine/utility.ts";

const agents = () => new Map([["codex", new ScriptedAgent({ turns: [] })]]);
const secret = () => randomBytes(32).toString("base64url");

/** The main process's end of the channel, as the engine sees it. */
class FakeMainPort extends EventEmitter implements MainPort {
  readonly sent: EngineReady[] = [];
  started = false;
  postMessage(message: EngineReady) {
    this.sent.push(message);
    this.emit("sent", message);
  }
  start() {
    this.started = true;
  }
  ready(): Promise<EngineReady> {
    return this.sent[0] ? Promise.resolve(this.sent[0]) : new Promise((r) => this.once("sent", r));
  }
}

/** Starts `serveEngine` on fake ports and hands it `start`, as the main process does. */
function serve(start: object) {
  const parent = new EventEmitter();
  const main = new FakeMainPort();
  const closed = serveEngine(parent as unknown as ParentPort, agents(), () => ({}));
  parent.emit("message", { data: start, ports: [main] });
  return { main, closed };
}

/** A client on the engine at `port`, once it is let in or refused. */
async function clientOn(port: number, credential: string): Promise<EngineClient> {
  const client = createEngineClient({ credential, open: (url) => new WebSocket(url) });
  onTestFinished(() => client.stop());
  await client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await new Promise<void>((resolve) => {
    const check = () => {
      if (!["connected", "error"].includes(client.state.connection.status)) return;
      stop();
      resolve();
    };
    const stop = client.store.subscribe(check);
    check();
  });
  return client;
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

const home = () => join(tempDir("engine-utility-"), "home");

describe("the engine's process", () => {
  it("starts on the secret it is sent, says where it listens, and lets in only that secret", async () => {
    const owner = secret();
    const { main, closed } = serve({ home: home(), secret: owner });
    const ready = await main.ready();
    expect(main.started).toBe(true);
    expect(ready).toEqual({
      type: "ready",
      port: expect.any(Number),
      engineId: expect.any(String),
    });
    expect(main.sent).toEqual([ready]);

    const owned = await clientOn(ready.port, owner);
    expect(owned.state.connection.status).toBe("connected");
    const other = await clientOn(ready.port, secret());
    expect(other.state.connection).toMatchObject({
      status: "error",
      error: { code: "AUTH_TOKEN_MISMATCH" },
    });
    main.emit("message", { data: { type: "stop" } });
    await closed;
  });

  it("closes the engine on a stop, and on the close of the main process's port", async () => {
    for (const end of [
      (main: FakeMainPort) => main.emit("message", { data: { type: "stop" } }),
      (main: FakeMainPort) => main.emit("close"),
    ]) {
      const where = home();
      const { main, closed } = serve({ home: where, secret: secret() });
      const { port } = await main.ready();
      expect(await answers(port)).toBe(true);
      end(main);
      await closed;
      expect(await answers(port)).toBe(false);
      // Nothing holds its home: another engine starts in it.
      const again = serve({ home: where, secret: secret() });
      await again.main.ready();
      again.main.emit("close");
      await again.closed;
    }
  });

  it("closes what it started when the stop comes while it starts", async () => {
    const where = home();
    const { main, closed } = serve({ home: where, secret: secret() });
    main.emit("message", { data: { type: "stop" } });
    await closed;
    // It never said it listened, and its home is free.
    expect(main.sent).toEqual([]);
    const again = serve({ home: where, secret: secret() });
    await again.main.ready();
    again.main.emit("close");
    await again.closed;
  });

  it("listens again on the port it is given, and elsewhere when that is taken", async () => {
    const first = serve({ home: home(), secret: secret() });
    const { port } = await first.main.ready();
    // Taken by the first engine: the second listens elsewhere.
    const second = serve({ home: home(), secret: secret(), port });
    expect((await second.main.ready()).port).not.toBe(port);
    first.main.emit("close");
    await first.closed;
    second.main.emit("close");
    await second.closed;
    // Free again: the next one is back on it.
    const third = serve({ home: home(), secret: secret(), port });
    expect((await third.main.ready()).port).toBe(port);
    third.main.emit("close");
    await third.closed;
  });

  it("refuses a start without its home, its secret or the main process's port", async () => {
    for (const [data, ports] of [
      [{ secret: secret() }, [new FakeMainPort()]],
      [{ home: home() }, [new FakeMainPort()]],
      [{ home: home(), secret: secret() }, []],
    ] as const) {
      const parent = new EventEmitter();
      const closed = serveEngine(parent as unknown as ParentPort, agents(), () => ({}));
      parent.emit("message", { data, ports });
      await expect(closed).rejects.toThrow("The engine was started without its start.");
    }
  });
});
