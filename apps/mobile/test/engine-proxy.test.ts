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

it("#4790: holds the app's next message of a kind, and what the engine sends, until let go", async () => {
  const engine = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  closing.push(() => new Promise((resolve) => engine.close(resolve)));
  await once(engine, "listening");
  const heard: string[] = [];
  const sockets: WebSocket[] = [];
  /** Resolves once the engine answered a message sent past the proxy: what passed before is there. */
  const past = async () => {
    const direct = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await once(direct, "open");
    const answer = once(direct, "message");
    direct.send("past");
    await answer;
    direct.terminate();
  };
  engine.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("message", (data) => {
      if (String(data) !== "past") heard.push(String(data));
      socket.send(`got ${String(data)}`);
    });
  });
  const { port } = engine.address() as AddressInfo;
  const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "record");
  closing.push(() => proxy.cut());
  const app = new WebSocket(await proxy.start());
  closing.push(() => app.terminate());
  const told: string[] = [];
  app.on("message", (data) => told.push(String(data)));
  await once(app, "open");
  const [ping, short, long] = [
    JSON.stringify({ kind: "ping" }),
    JSON.stringify({ kind: "message.send", text: "short" }),
    // Longer than a socket reads at once: its start may go, and never its end.
    JSON.stringify({ kind: "message.send", text: "x".repeat(300_000) }),
  ];
  const all: string[] = [];
  const said: string[] = [];
  for (const message of [short, long]) {
    // Asked for, the hold waits for its message: the connection is live until then.
    proxy.holdFrom("message.send");
    app.send(ping);
    all.push(ping);
    said.push(`got ${ping}`);
    await expect.poll(() => told).toEqual(said);
    expect(proxy.holding).toBe(false);

    app.send(message);
    app.send(ping);
    await expect.poll(() => proxy.sent).toEqual([...all, message, ping]);
    expect(proxy.holding).toBe(true);
    await new Promise((resolve) => sockets[0]!.send("news", resolve));
    await past();
    expect(heard).toEqual(all);
    expect(told).toEqual(said);

    proxy.release();
    all.push(message, ping);
    said.push("news", `got ${message}`, `got ${ping}`);
    await expect.poll(() => told).toEqual(said);
    expect(heard).toEqual(all);
    expect(proxy.holding).toBe(false);
  }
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

it("#1479: a held send keeps the connection live and an earlier page stays held across reconnects", async () => {
  const engine = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  closing.push(() => new Promise((resolve) => engine.close(resolve)));
  await once(engine, "listening");
  const { port } = engine.address() as AddressInfo;
  const ping = JSON.stringify({ t: "ping" });
  const pong = JSON.stringify({ t: "pong" });
  const heard: string[] = [];
  engine.on("connection", (socket) =>
    socket.on("message", (data) => {
      heard.push(String(data));
      socket.send(String(data) === ping ? pong : "answer");
    }),
  );
  const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "record");
  closing.push(() => proxy.cut());
  const url = await proxy.start();
  const app = new WebSocket(url);
  closing.push(() => app.terminate());
  await once(app, "open");
  const shown: string[] = [];
  app.on("message", (data) => shown.push(String(data)));
  const send = JSON.stringify({ kind: "message.send" });
  proxy.holdFrom("message.send");
  app.send(send);
  app.send(ping);
  await expect.poll(() => shown).toEqual([pong]);
  expect(heard).toEqual([ping]);
  proxy.release();
  await expect.poll(() => shown).toEqual([pong, "answer"]);
  expect(heard).toEqual([ping, send]);

  const page = Promise.withResolvers<void>();
  proxy.holdHistory = page.promise;
  const history = JSON.stringify({ kind: "task.history" });
  app.send(history);
  await expect.poll(() => heard.at(-1)).toBe(history);
  app.terminate();
  const back = new WebSocket(url);
  closing.push(() => back.terminate());
  shown.length = 0;
  back.on("message", (data) => shown.push(String(data)));
  await once(back, "open");
  back.send(history);
  back.send(ping);
  await expect.poll(() => shown).toEqual([pong]);
  page.resolve();
  await expect.poll(() => shown).toEqual([pong, "answer"]);
});
