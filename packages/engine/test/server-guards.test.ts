import { describe, expect, it, vi } from "vitest";
import {
  CLOSE_GRACE_MS,
  ENGINE_PROTOCOL,
  HELLO_DEADLINE_MS,
  LOCKOUT_MS,
  MAX_BUFFERED_BYTES,
  MAX_FAILED_HELLOS,
  MAX_PENDING_SOCKETS,
  reportCommandId,
  startEngineServer,
} from "../src/index.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import {
  connect,
  manualClock,
  owner,
  rawRequest,
  SECRET,
  sequences,
  serve,
  type Peer,
} from "./socket.ts";

const UPGRADE_HEADERS = [
  "Host: 127.0.0.1",
  "Upgrade: websocket",
  "Connection: Upgrade",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  "Sec-WebSocket-Version: 13",
].join("\r\n");

const wrongHello = (peer: Peer) =>
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: "not-the-secret" });

describe("the engine's server, against what a peer may send", () => {
  it("answers 400 to an upgrade whose address cannot be read, and still closes", async () => {
    const server = await serve(testRecord());
    const answer = await rawRequest(server.port, `GET //[ HTTP/1.1\r\n${UPGRADE_HEADERS}\r\n\r\n`);
    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    await server.close();
  });

  it("refuses to start on a host that is not named or with a short secret", async () => {
    const record = testRecord();
    for (const host of ["", null]) {
      await expect(
        startEngineServer({ record, ownerSecret: SECRET, host: host as never }),
      ).rejects.toThrow("The host must be named.");
    }
    const short = SECRET.slice(0, 31);
    const started = startEngineServer({ record, ownerSecret: short });
    await expect(started).rejects.toThrow("at least 32 characters");
    await expect(started).rejects.not.toThrow(short);
  });

  it("lets in a browser page only from its own origin or one it was told", async () => {
    const { port } = await serve(testRecord(), { allowedOrigins: ["app://clawtrate"] });
    await expect(connect(port, { origin: "http://elsewhere.example" })).rejects.toThrow("403");
    await expect(connect(port, { origin: "null" })).rejects.toThrow("403");
    await connect(port, { origin: `http://127.0.0.1:${port}` });
    await connect(port, { origin: "app://clawtrate" });
  });

  it("locks out an address after repeated wrong secrets, for a while", async () => {
    const clock = manualClock();
    const { port } = await serve(testRecord(), { clock });
    for (let n = 0; n < MAX_FAILED_HELLOS; n++) {
      const peer = await connect(port);
      wrongHello(peer);
      expect(await peer.next()).toEqual({ t: "refused", reason: "credential" });
    }
    await expect(connect(port)).rejects.toThrow("429");
    clock.advance(LOCKOUT_MS);
    await owner(port);
  });

  it("closes a socket that does not say hello in time, and caps how many may wait", async () => {
    const clock = manualClock();
    const { port } = await serve(testRecord(), { clock });
    const waiting: Peer[] = [];
    for (let n = 0; n < MAX_PENDING_SOCKETS; n++) waiting.push(await connect(port));
    await expect(connect(port)).rejects.toThrow("503");

    clock.advance(HELLO_DEADLINE_MS);
    for (const peer of waiting) await peer.closed;
    await owner(port);
  });

  it("tells a client only that a command failed, and keeps the error", async () => {
    const record = testRecord(undefined, {
      deciders: {
        "task.create"() {
          throw new Error("/private/folder/record.sqlite is locked");
        },
      },
    });
    const server = await serve(record);
    const peer = await owner(server.port);
    peer.send({ t: "command", id: "c-1", kind: "task.create", payload: {} });
    expect(await peer.next()).toEqual({ t: "result", id: "c-1", ok: false, reason: "failed" });
    expect(String(server.lastError)).toContain("/private/folder");
  });

  it("refuses a command id in the worker's own report form", async () => {
    const record = testRecord();
    const peer = await owner((await serve(record)).port);
    const id = reportCommandId("e-1");
    peer.send({ t: "command", id, kind: "task.create", payload: { botId: "b" } });
    expect(await peer.next()).toEqual({ t: "result", id, ok: false, reason: "reserved id" });
    expect(createTask(record, id).committed).toBe(true);
  });

  it("sends a snapshot larger than the buffer limit to a slow reader, then the live event", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record)); // 1
    const big = 4 * 1024 * 1024;
    const count = Math.ceil((3 * MAX_BUFFERED_BYTES) / big);
    for (let n = 0; n < count; n++) {
      record.commit({
        id: `big-${n}`,
        kind: "message.send",
        payload: { taskId, text: "x".repeat(big) },
        at: 2000,
      });
    }
    const peer = await owner((await serve(record)).port);
    // Sent together, so the server reads both at once: the live event finds the snapshot still
    // going out.
    peer.send({ t: "follow", stream: "task", taskId });
    peer.send({
      t: "command",
      id: "send-1",
      kind: "message.send",
      payload: { taskId, text: "Hi" },
    });
    const head = 1 + count;
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", sequence: head });
    expect(sequences(await peer.next())).toEqual([head + 1]);
    expect(await peer.next()).toMatchObject({ t: "result", id: "send-1", ok: true });
  });

  it("cuts a socket that does not answer its close once the grace has passed", async () => {
    const clock = manualClock();
    const record = testRecord();
    const server = await serve(record, { clock });
    const quiet = await owner(server.port);
    const answering = await owner(server.port);
    quiet.socket.pause();
    const closing = server.close();
    expect(await answering.closed).toBe(1001);
    clock.advance(CLOSE_GRACE_MS);
    await closing;
    quiet.socket.resume();
    await quiet.closed;
  });

  it("leaves nothing on the record when it cannot listen", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    const subscribe = vi.spyOn(record, "subscribe");
    await expect(startEngineServer({ record, ownerSecret: SECRET, port })).rejects.toThrow(
      "EADDRINUSE",
    );
    expect(subscribe).not.toHaveBeenCalled();
  });
});
