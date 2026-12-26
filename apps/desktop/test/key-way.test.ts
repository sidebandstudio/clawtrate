// The app's end of an engine's `/key`: nothing is said to an engine that shows another key. The
// engine here is a stand-in that writes down what it is told inside the session.
import type { EngineSocket } from "@clawtrate/engine-client";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { keyedSocket, showsKey } from "../src/host/key-way.ts";
import { engineWithKey } from "./key-engine.ts";

const opened = (socket: EngineSocket) =>
  new Promise<boolean>((resolve) => {
    socket.onopen = () => resolve(true);
    socket.onclose = () => resolve(false);
  });

it("#4124: a socket opens at the engine that shows the key it is for, and speaks inside that session", async () => {
  const engine = await engineWithKey();
  const socket = keyedSocket(engine.dial(), engine.key);
  expect(await opened(socket)).toBe(true);
  const said = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(String(data))));
  socket.send("a code");
  expect(await said).toBe("welcome");
  expect(engine.heard).toEqual(["upgrade /ws", "a code"]);
  expect(await showsKey(keyedSocket(engine.dial(), engine.key))).toBe(true);
});

it("#4124: an engine that shows another key is told nothing, and its connection ends", async () => {
  const engine = await engineWithKey();
  const other = await engineWithKey();
  const carrier = engine.dial();
  const ended = once(carrier as unknown as WebSocket, "close");
  const socket = keyedSocket(carrier, other.key);
  expect(await opened(socket)).toBe(false);
  await ended;
  expect(engine.heard).toEqual([]);
  expect(await showsKey(keyedSocket(engine.dial(), other.key))).toBe(false);
});

it("#2195: over a way in that takes its time, an engine's time to show its key starts once that opened", async () => {
  const engine = await engineWithKey();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  for (const [slow, opens] of [
    [true, true],
    [false, false],
  ] as const) {
    const carrier = engine.dial();
    const socket = keyedSocket(carrier, engine.key, undefined, slow);
    // It isn't open yet, as one that waits for a sign-in.
    vi.advanceTimersByTime(60_000);
    expect(await opened(socket)).toBe(opens);
  }
  // It has that time and no more from there.
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  onTestFinished(() => void server.close());
  const { port } = server.address() as AddressInfo;
  const silent = new WebSocket(`ws://127.0.0.1:${port}/key`);
  const socket = opened(
    keyedSocket(silent as unknown as EngineSocket, engine.key, undefined, true),
  );
  await once(silent, "open");
  vi.advanceTimersByTime(60_000);
  expect(await socket).toBe(false);
});

it("#4551: it says once what was there in place of the key, and that nothing was as it opens", async () => {
  const engine = await engineWithKey();
  const other = await engineWithKey();
  for (const [key, what] of [
    [engine.key, null],
    [other.key, "other"],
  ] as const) {
    const found = vi.fn();
    const socket = keyedSocket(engine.dial(), key, found);
    expect(await opened(socket)).toBe(what === null);
    expect(found.mock.calls).toEqual([[what]]);
    socket.close();
  }
});

it("#4124: what shows no key at all is told nothing", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  onTestFinished(() => void server.close());
  const heard: string[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      heard.push(String(data));
      socket.close();
    });
  });
  const { port } = server.address() as AddressInfo;
  const { key } = await engineWithKey();
  const carrier = new WebSocket(`ws://127.0.0.1:${port}/key`) as unknown as EngineSocket;
  expect(await opened(keyedSocket(carrier, key))).toBe(false);
  // Only the session's own first message, which names nothing.
  expect(heard).toHaveLength(1);
  expect(heard[0]).not.toContain("HTTP");
});
