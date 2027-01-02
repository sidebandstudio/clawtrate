// The stand-in machine's engine restarting on its port (`engine-box.ts`), with another program of the
// test's trying for that port in between.
import { Server as HttpServer } from "node:http";
import { connect, createServer, Server } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { engineBox, until } from "./engine-box.ts";

/** A server on `port` that ends each connection, or undefined when another program has it. */
function listenOn(port: number) {
  const server = createServer((socket) => socket.destroy());
  return new Promise<Server | undefined>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

/** A connection to `port` on loopback, once it has ended. */
const ended = (port: number) =>
  new Promise<void>((resolve) =>
    connect(port, "127.0.0.1").on("error", resolve).on("close", resolve),
  );

it("#4964: a restarting engine keeps its port from another program that tries for it meanwhile, and ends each dial", async () => {
  const box = await engineBox();
  const { port } = box.engine;
  const away = Promise.withResolvers<void>();
  const restarted = box.restart(away.promise);
  await until(box.owner.store, (state) => state.connection.status !== "connected");
  const taker = await listenOn(port);
  if (taker !== undefined) onTestFinished(() => void taker.close());
  await ended(port);
  away.resolve();
  await restarted;
  expect(taker).toBeUndefined();
  expect(box.engine.port).toBe(port);
  await until(box.owner.store, (state) => state.connection.status === "connected");
});

it("#9415: an engine that restarted has gone for its owner too, who hears of it late", async () => {
  const box = await engineBox();
  const { emit } = WebSocket.prototype;
  // As on a busy computer: the connection is over before its owner is told.
  const late = vi.spyOn(WebSocket.prototype, "emit").mockImplementation(function (
    this: WebSocket,
    ...of
  ) {
    // Only the one that dialled has an address: the engine hears of its own end at once.
    if (of[0] !== "close" || !this.url) return emit.apply(this, of);
    setTimeout(() => emit.apply(this, of), 200);
    return true;
  });
  onTestFinished(() => late.mockRestore());
  await box.restart();
  await until(box.owner.store, (state) => state.connection.status === "connected");
  // A call never waits for the next connection.
  await expect(box.owner.call("key.renew", {})).resolves.toHaveProperty("key");
});

it("#4964: a restart still fails on any other error listening on its port", async () => {
  const box = await engineBox();
  const { port } = box.engine;
  const refused = Object.assign(new Error(`listen EACCES: permission denied 127.0.0.1:${port}`), {
    code: "EACCES",
  });
  const { listen } = Server.prototype as unknown as {
    listen: (this: Server, ...args: unknown[]) => Server;
  };
  // Only the engine's own server meets the error: the hold in between listens as ever.
  const failing = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
    this: Server,
    ...args: unknown[]
  ) {
    if (!(this instanceof HttpServer) || args[0] !== port) return listen.apply(this, args);
    process.nextTick(() => this.emit("error", refused));
    return this;
  } as never);
  onTestFinished(() => failing.mockRestore());
  await expect(box.restart()).rejects.toBe(refused);
});

it.each(["never comes back", "never finishes closing"])(
  "#4964: the hold on a port ends with its test when the engine %s",
  async (how) => {
    const { close, listen } = Server.prototype;
    let port = 0;
    // Registered before the box's teardown and the hold's, so it runs after both.
    onTestFinished(async () => {
      expect(Server.prototype.close).toBe(close);
      expect(Server.prototype.listen).toBe(listen);
      const next = await listenOn(port);
      next?.close();
      expect(next).toBeDefined();
    });
    const box = await engineBox();
    port = box.engine.port;
    const never = new Promise<never>(() => {});
    if (how === "never finishes closing") {
      vi.spyOn(box.engine, "close").mockReturnValueOnce(never);
      void box.restart();
      return;
    }
    void box.restart(never);
    await until(box.owner.store, (state) => state.connection.status !== "connected");
  },
);

it("#4964: a restart while another holds its port is refused, and both engines can still restart", async () => {
  const first = await engineBox();
  const second = await engineBox();
  const away = Promise.withResolvers<void>();
  const restarted = first.restart(away.promise);
  await expect(second.restart()).rejects.toThrow("while another port is");
  away.resolve();
  await restarted;
  await second.restart();
  for (const { owner } of [first, second])
    await until(owner.store, (state) => state.connection.status === "connected");
});
