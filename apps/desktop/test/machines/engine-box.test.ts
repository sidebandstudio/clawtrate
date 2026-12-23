// The stand-in machine's engine restarting on its port (`engine-box.ts`), with another program of the
// test's trying for that port in between.
import { Server as HttpServer } from "node:http";
import { connect, createServer, Server } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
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
