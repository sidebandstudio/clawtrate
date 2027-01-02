import { once } from "node:events";
import { connect as connectTcp } from "node:net";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  CLOSE_GRACE_MS,
  ENGINE_PROTOCOL,
  HELLO_DEADLINE_MS,
  MAX_BUFFERED_BYTES,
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

const upgradeHeaders = (host: string, extra: string[] = []) =>
  [
    `Host: ${host}`,
    ...extra,
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version: 13",
  ].join("\r\n");

/** The status line of the answer to an upgrade, then the socket is dropped. */
const upgrade = (port: number, host: string, options: { path?: string; extra?: string[] } = {}) =>
  new Promise<string>((resolve, reject) => {
    const { path = "/ws", extra } = options;
    const request = `GET ${path} HTTP/1.1\r\n${upgradeHeaders(host, extra)}\r\n\r\n`;
    const socket = connectTcp(port, "127.0.0.1", () => socket.write(request));
    onTestFinished(() => void socket.destroy());
    socket.once("data", (data) => resolve(String(data).split("\r\n")[0] ?? ""));
    socket.on("error", reject);
  });
const OK = /^HTTP\/1\.1 101 /;
const FORBIDDEN = /^HTTP\/1\.1 403 /;

const wrongHello = (peer: Peer) =>
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: "not-the-secret" });

describe("the engine's server, against what a peer may send", () => {
  it("answers 400 to an upgrade whose address cannot be read, and still closes", async () => {
    const server = await serve(testRecord());
    const headers = upgradeHeaders(`127.0.0.1:${server.port}`);
    const answer = await rawRequest(server.port, `GET //[ HTTP/1.1\r\n${headers}\r\n\r\n`);
    expect(answer).toMatch(/^HTTP\/1\.1 400 /);
    await server.close();
  });

  it("answers only to the host names it was told, before anything else", async () => {
    const { port } = await serve(testRecord());
    // A page on a name that resolves to this computer sends its own name, origin and host alike.
    for (const host of ["rebound.example:" + port, "127.0.0.1", `127.0.0.1:${port + 1}`, ""]) {
      expect(await upgrade(port, host, { path: "/elsewhere" })).toMatch(FORBIDDEN);
    }
    for (const host of [`127.0.0.1:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
      expect(await upgrade(port, host)).toMatch(/^HTTP\/1\.1 101 /);
    }
    const told = await serve(testRecord(), { allowedHosts: ["engine.example:443"] });
    expect(await upgrade(told.port, "engine.example:443")).toMatch(/^HTTP\/1\.1 101 /);
    expect(await upgrade(told.port, `127.0.0.1:${told.port}`)).toMatch(/^HTTP\/1\.1 403 /);
  });

  it("refuses an upgrade with a second Host or Origin behind the first", async () => {
    const { port } = await serve(testRecord());
    const host = `127.0.0.1:${port}`;
    const origin = `Origin: http://${host}`;
    expect(await upgrade(port, host, { extra: [origin] })).toMatch(OK);
    expect(await upgrade(port, host, { extra: ["Host: rebound.example"] })).toMatch(FORBIDDEN);
    const twice = [origin, "Origin: http://elsewhere.example"];
    expect(await upgrade(port, host, { extra: twice })).toMatch(FORBIDDEN);
  });

  it("compares origins by scheme, name and port, the default port written, http and https only", async () => {
    const { port } = await serve(testRecord(), { allowedOrigins: ["https://App.example"] });
    const host = `127.0.0.1:${port}`;
    const withOrigin = (origin: string) => upgrade(port, host, { extra: [`Origin: ${origin}`] });
    expect(await withOrigin(`HTTP://127.0.0.1:${port}`)).toMatch(OK);
    expect(await withOrigin("https://app.example:443")).toMatch(OK);
    expect(await withOrigin(`foo://127.0.0.1:${port}`)).toMatch(FORBIDDEN);
    expect(await withOrigin(`ws://127.0.0.1:${port}`)).toMatch(FORBIDDEN);

    const told = await serve(testRecord(), { allowedHosts: ["engine.example:443"] });
    const named = (origin: string) =>
      upgrade(told.port, "engine.example:443", { extra: [`Origin: ${origin}`] });
    expect(await named("https://engine.example")).toMatch(OK);
    expect(await named("http://engine.example")).toMatch(FORBIDDEN);
  });

  it("refuses a secret with too few different characters, without saying it", async () => {
    const record = testRecord();
    for (const secret of ["a".repeat(40), "abcdefghijklmno".repeat(3)]) {
      const started = startEngineServer({ record, ownerSecret: secret });
      await expect(started).rejects.toThrow("at least 16 different characters");
      await expect(started).rejects.not.toThrow(secret);
    }
  });

  it("frees a refused socket's place at once, though it never answers the close", async () => {
    const { port } = await serve(testRecord());
    // A client that says a wrong hello, reads the refusal and never answers anything.
    const silent = () =>
      new Promise<void>((resolve, reject) => {
        const hello = Buffer.from(
          JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: "not-the-secret" }),
        );
        const mask = Buffer.from([1, 2, 3, 4]);
        const masked = hello.map((byte, index) => byte ^ (mask[index % 4] as number));
        const frame = Buffer.concat([Buffer.from([0x81, 0x80 | hello.length]), mask, masked]);
        const socket = connectTcp(port, "127.0.0.1", () =>
          socket.write(`GET /ws HTTP/1.1\r\n${upgradeHeaders(`127.0.0.1:${port}`)}\r\n\r\n`),
        );
        onTestFinished(() => void socket.destroy());
        let seen = "";
        socket.on("data", (data) => {
          if (seen === "" && String(data).startsWith("HTTP/1.1 101")) socket.write(frame);
          seen += String(data);
          if (seen.includes('"refused"')) resolve();
        });
        socket.on("error", reject);
      });
    for (let n = 0; n < MAX_PENDING_SOCKETS; n++) await silent();
    await owner(port);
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

  it("lets the right secret in at once after any number of wrong ones from the same address", async () => {
    const { port } = await serve(testRecord());
    for (let n = 0; n < 20; n++) {
      const peer = await connect(port);
      wrongHello(peer);
      expect(await peer.next()).toEqual({ t: "refused", reason: "credential" });
    }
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

  it("tells a client in plain words that a command failed, and keeps the error", async () => {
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
    const reason = "Clawtrate couldn't do this. Try again.";
    expect(await peer.next()).toEqual({ t: "result", id: "c-1", ok: false, reason });
    expect(String(server.lastError)).toContain("/private/folder");
  });

  it("#4671: a wait on a connection the engine closed fails with its last request, and the engine keeps why", async () => {
    const record = testRecord();
    const server = await serve(record);
    const peer = await owner(server.port);
    peer.send({ t: "follow", stream: "shell" });
    expect(await peer.next()).toMatchObject({ t: "shell" });
    record.close();
    const waits = [peer.next(), peer.call("device.owner.get")];
    peer.send({ t: "follow", stream: "task", taskId: "task-1" });
    const why = "The connection closed (1011) with no answer. Its last request: follow task.";
    for (const wait of waits) await expect(wait).rejects.toThrow(why);
    await expect(peer.next()).rejects.toThrow(why);
    expect(String(server.lastError)).toContain("not open");
  });

  it("refuses a command id in the worker's own report form", async () => {
    const record = testRecord();
    const peer = await owner((await serve(record)).port);
    const id = reportCommandId("e-1");
    peer.send({ t: "command", id, kind: "task.create", payload: { botId: "bot-1" } });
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

  it("#9499: a test that moves its clock by hand ends with a silent socket too", async () => {
    let quiet: WebSocket | undefined;
    // Ends after the server here, so the server's own end finds it silent.
    onTestFinished(() => quiet?.terminate());
    const server = await serve(testRecord(), { clock: manualClock() });
    quiet = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await once(quiet, "open");
    quiet.pause();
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
