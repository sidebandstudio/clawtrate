import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { EngineProxy } from "../simulator/engine-proxy.ts";

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

it("reads each text message the app sends through it, short, long or in pieces", async () => {
  const engine = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  closing.push(() => new Promise((resolve) => engine.close(resolve)));
  await once(engine, "listening");
  const port = (engine.address() as AddressInfo).port;
  const heard: string[] = [];
  engine.on("connection", (socket) =>
    socket.on("message", (data, binary) => binary || heard.push(String(data))),
  );
  const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "record");
  closing.push(() => proxy.cut());
  const app = new WebSocket(await proxy.start());
  closing.push(() => app.terminate());
  await once(app, "open");
  const long = JSON.stringify({ t: "read", kind: "messages.search", text: "x".repeat(70_000) });
  const sent = [JSON.stringify({ t: "read", kind: "messages.search" }), "y".repeat(300), long];
  for (const message of sent) app.send(message);
  // A binary message is not text, and a fragmented one is read whole.
  app.send(Buffer.from([1, 2, 3]));
  app.send("in ", { fin: false });
  app.send("pieces", { fin: true });
  const whole = [...sent, "in pieces"];
  await expect.poll(() => heard).toEqual(whole);
  expect(proxy.sent).toEqual(whole);
});

it("#3707: pairing keeps the address on the code across a reconnect and saves no messages", async () => {
  const engine = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  closing.push(() => new Promise((resolve) => engine.close(resolve)));
  await once(engine, "listening");
  const port = (engine.address() as AddressInfo).port;
  const hosts: string[] = [];
  engine.on("connection", (socket, request) => {
    hosts.push(request.headers.host ?? "");
    socket.on("message", () => socket.send("received"));
  });
  const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "pair");
  closing.push(() => proxy.cut());
  const url = await proxy.start();
  for (let index = 0; index < 2; index++) {
    if (index) await proxy.restore();
    const before = Date.now();
    const app = new WebSocket(url);
    closing.push(() => app.terminate());
    await once(app, "open");
    const response = once(app, "message");
    app.send("join");
    await response;
    expect(hosts[index]).toBe(new URL(url).host);
    expect(proxy.upgrades).toHaveLength(index + 1);
    expect(proxy.upgrades[index]).toBeGreaterThanOrEqual(before);
    expect(proxy.upgrades[index]).toBeLessThanOrEqual(Date.now());
    const closed = once(app, "close");
    await proxy.cut();
    await closed;
  }
  expect(proxy.heads).toEqual([]);
  expect(proxy.sent).toEqual([]);
});
