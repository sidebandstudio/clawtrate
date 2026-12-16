// The control channel `serve` opens on Windows, run on every system: its seals with no network,
// then an engine started with it on 127.0.0.1, and programs of the test's own on loopback ports
// that play a client or a program holding an old port. On Windows alone, Windows' own move puts
// the file in place, and a file held open with no sharing plays another program's.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  type PathLike,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  CONTROL_DEADLINE_MS,
  CONTROL_WAIT_MS,
  MAX_CONTROL_CONNECTIONS,
  NoEngineError,
  type ControlAnswer,
} from "../src/control.ts";
import {
  askWindowsControl,
  challengeOf,
  CONTROL_FILE,
  CONTROL_FILE_NEW,
  controlFileText,
  controlKeys,
  helloLine,
  MAX_CONTROL_HANDSHAKES,
  MAX_SEALED_ANSWER_BYTES,
  MAX_SEALED_REQUEST_BYTES,
  moveWithoutReplacing,
  openAnswer,
  openRequest,
  parseControlFile,
  publishControlFile,
  runWindowsPowerShell,
  sealAnswer,
  sealRequest,
  startWindowsControl,
  type Publish,
} from "../src/control-windows.ts";
import type { ServerOwner } from "../src/server.ts";
import { startEngine } from "../src/start.ts";
import { manualClock, SECRET } from "./socket.ts";

const HOST = "box.tailnet.example";
const STATUS = '{"request":"status"}';

const keysOf = () => controlKeys(randomBytes(32));

describe("the Windows control channel's seals", () => {
  it("open a request only with its key, for its own connection's challenge", () => {
    const keys = keysOf();
    const challenge = randomBytes(32);
    const line = sealRequest(keys, challenge, STATUS);
    expect(openRequest(keys, challenge, line)?.toString()).toBe(STATUS);
    // Nothing of the request, or of the key, is in the line.
    expect(line).not.toContain("status");
    expect(line).not.toContain(keys.request.toString("base64url"));
    // Another key, another connection's challenge, or the answer's direction: nothing opens.
    expect(openRequest(keysOf(), challenge, line)).toBeUndefined();
    expect(openRequest(keys, randomBytes(32), line)).toBeUndefined();
    expect(openAnswer(keys, challenge, line, line)).toBeUndefined();
    // Each sealing is new: the same request sealed twice is two lines.
    expect(sealRequest(keys, challenge, STATUS)).not.toBe(line);

    const sealed = JSON.parse(line) as { v: number; iv: string; box: string };
    const flip = (text: string, at: number) => {
      const bytes = Buffer.from(text, "base64url");
      bytes.writeUInt8(bytes.readUInt8(at) ^ 1, at);
      return bytes.toString("base64url");
    };
    const box = Buffer.from(sealed.box, "base64url");
    for (const changed of [
      { ...sealed, box: flip(sealed.box, 0) },
      { ...sealed, box: flip(sealed.box, box.length - 1) },
      { ...sealed, iv: flip(sealed.iv, 0) },
      // The tag cut short, or gone.
      { ...sealed, box: box.subarray(0, box.length - 1).toString("base64url") },
      { ...sealed, box: box.subarray(0, 15).toString("base64url") },
      { ...sealed, v: 2 },
      { ...sealed, more: true },
      { v: 1, iv: sealed.iv },
      // The same bytes spelled another way.
      { ...sealed, box: `${sealed.box}=` },
    ]) {
      expect(openRequest(keys, challenge, JSON.stringify(changed))).toBeUndefined();
    }
    for (const garbled of ["", "not json", "[]", "null", STATUS]) {
      expect(openRequest(keys, challenge, garbled)).toBeUndefined();
    }
  });

  it("open an answer only for the request it answers, and never as a request", () => {
    const keys = keysOf();
    const challenge = randomBytes(32);
    const request = sealRequest(keys, challenge, STATUS);
    const answer = sealAnswer(keys, challenge, request, '{"ok":true}');
    expect(openAnswer(keys, challenge, request, answer)?.toString()).toBe('{"ok":true}');
    // The same request sealed again (another client's, with the same challenge) gets no answer
    // made for the first; nor does another challenge, another key, or the request's direction.
    const again = sealRequest(keys, challenge, STATUS);
    expect(openAnswer(keys, challenge, again, answer)).toBeUndefined();
    expect(openAnswer(keys, randomBytes(32), request, answer)).toBeUndefined();
    expect(openAnswer(keysOf(), challenge, request, answer)).toBeUndefined();
    expect(openRequest(keys, challenge, answer)).toBeUndefined();
    // The two directions' keys differ, and neither is the key they come from.
    const key = randomBytes(32);
    const derived = controlKeys(key);
    expect(derived.request.equals(derived.answer)).toBe(false);
    expect(derived.request.equals(key) || derived.answer.equals(key)).toBe(false);
  });

  it("read a challenge and a control file only in the engine's own form", () => {
    const challenge = randomBytes(32);
    expect(challengeOf(helloLine(challenge))?.equals(challenge)).toBe(true);
    for (const hello of [
      JSON.stringify({ v: 1, challenge: randomBytes(31).toString("base64url") }),
      JSON.stringify({ v: 2, challenge: challenge.toString("base64url") }),
      JSON.stringify({ v: 1, challenge: challenge.toString("base64url"), more: 1 }),
      JSON.stringify({ v: 1, challenge: challenge.toString("hex") }),
      "{}",
      "hello",
    ]) {
      expect(challengeOf(hello)).toBeUndefined();
    }

    const key = randomBytes(32);
    const text = controlFileText({ port: 4790, key });
    expect(parseControlFile(text)).toEqual({ port: 4790, key });
    const fields = { v: 1, port: 4790, key: key.toString("base64url") };
    for (const other of [
      JSON.stringify(fields),
      `${JSON.stringify({ ...fields, v: 2 })}\n`,
      `${JSON.stringify({ ...fields, port: 0 })}\n`,
      `${JSON.stringify({ ...fields, port: 65_536 })}\n`,
      `${JSON.stringify({ ...fields, port: "4790" })}\n`,
      `${JSON.stringify({ ...fields, key: randomBytes(16).toString("base64url") })}\n`,
      `${JSON.stringify({ ...fields, pid: 1 })}\n`,
      "[]\n",
    ]) {
      expect(parseControlFile(other)).toBeUndefined();
    }
  });
});

/** The scripted agent as `codex`; no agent's program runs. */
const agents = () => new Map([["codex", new ScriptedAgent({ turns: [] })]]);

/** An engine in a new home of this test's, with the Windows channel, closed when the test ends. */
async function engineIn(home = join(tempDir("control-windows-"), "home"), clock = manualClock()) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    clock,
    control: { platform: "win32" },
  });
  onTestFinished(() => engine.close());
  const entry = parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;
  return { engine, home, clock, entry, keys: controlKeys(entry.key) };
}

/** A connection to `port` of this test's own: its first line once it has come, and all it sends. */
async function raw(port: number) {
  const socket = connect({ host: "127.0.0.1", port });
  onTestFinished(() => void socket.destroy());
  let got = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => (got = Buffer.concat([got, chunk])));
  socket.on("error", () => {});
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  await expect.poll(() => got.includes(0x0a)).toBe(true);
  const first = got.subarray(0, got.indexOf(0x0a)).toString("utf8");
  /** What it sent after its first line. */
  const after = () => got.subarray(got.indexOf(0x0a) + 1).toString("utf8");
  return { socket, challenge: challengeOf(first)!, first, after, closed };
}

/** Sends a request sealed with `keys` as a client of the test's own, and its answer's line. */
async function asOwner(port: number, keys: ReturnType<typeof controlKeys>, request = STATUS) {
  const { socket, challenge, after } = await raw(port);
  const line = sealRequest(keys, challenge, request);
  socket.write(`${line}\n`);
  await expect.poll(() => after().includes("\n")).toBe(true);
  const answer = after().slice(0, after().indexOf("\n"));
  return { challenge, line, answer };
}

/** A program of the test's own on a loopback port: `answer` is called on each connection. */
async function squatter(answer: (socket: Socket, received: () => string) => void) {
  const server = createServer((socket) => {
    let received = "";
    socket.on("data", (chunk: Buffer) => (received += chunk.toString("utf8")));
    socket.on("error", () => {});
    answer(socket, () => received);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return (server.address() as { port: number }).port;
}

/** A port nothing listens on just now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const statusOf = async (home: string) =>
  (await askWindowsControl(home, { request: "status" })) as ControlAnswer & Record<string, unknown>;

describe("the Windows control channel", () => {
  it("answers the owner's status, code and sharing off, and its file goes when the engine closes", async () => {
    const { engine, home, entry } = await engineIn();
    // A port of the system's choosing, not the engine's own.
    expect(entry.port).not.toBe(engine.port);
    expect(readdirSync(home)).not.toContain(CONTROL_FILE_NEW);
    expect(await statusOf(home)).toMatchObject({
      ok: true,
      port: engine.port,
      engineId: engine.engineId,
      sharing: false,
    });
    const made = await askWindowsControl(home, { request: "code", host: HOST });
    expect(made).toMatchObject({
      ok: true,
      host: HOST,
      code: expect.stringMatching(/^[A-Z2-7]{20}$/),
    });
    expect(await statusOf(home)).toMatchObject({ sharing: true });
    expect(await askWindowsControl(home, { request: "sharing-off" })).toEqual({ ok: true });
    expect(await statusOf(home)).toMatchObject({ sharing: false });

    await engine.close();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    await expect(statusOf(home)).rejects.toBeInstanceOf(NoEngineError);
    // Nothing listens on its port any more.
    await expect(
      new Promise((resolve, reject) =>
        connect({ host: "127.0.0.1", port: entry.port })
          .once("connect", resolve)
          .once("error", reject),
      ),
    ).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("acts on no request it cannot open, says nothing to it, and still answers the owner", async () => {
    const { home, entry, keys } = await engineIn();
    await askWindowsControl(home, { request: "code", host: HOST });
    const sharingOff = '{"request":"sharing-off"}';
    // The owner's own request, as sealed for one connection, sent again on another.
    const { line: replayed } = await asOwner(entry.port, keys, sharingOff);
    expect(await statusOf(home)).toMatchObject({ sharing: false });
    await askWindowsControl(home, { request: "code", host: HOST });

    const tries: ((challenge: Buffer) => string)[] = [
      () => replayed,
      (challenge) => sealRequest(keysOf(), challenge, sharingOff),
      (challenge) => sealAnswer(keys, challenge, "", sharingOff),
      () => sharingOff,
      () => "not json",
      () => "x".repeat(MAX_SEALED_REQUEST_BYTES + 1),
    ];
    for (const sealed of tries) {
      const { socket, challenge, after, closed } = await raw(entry.port);
      socket.write(`${sealed(challenge)}\n`);
      await closed;
      expect(after()).toBe("");
    }
    // A line the client never ends, then its writing side ended.
    const { socket, after, closed } = await raw(entry.port);
    socket.end("{");
    await closed;
    expect(after()).toBe("");
    expect(await statusOf(home)).toMatchObject({ ok: true, sharing: true });
  });

  it("is not fooled by a program on the port of an engine that ended, and the next start goes on past it", async () => {
    const { engine, home, entry, keys } = await engineIn();
    // An answer the engine sealed for a request of its owner's.
    const genuine = await asOwner(entry.port, keys);
    expect(openAnswer(keys, genuine.challenge, genuine.line, genuine.answer)).toBeDefined();
    await engine.close();

    // Its file, as an engine ended from outside leaves it, naming a port another program holds.
    const tries = [
      // A challenge and an answer of its own.
      (socket: Socket) => {
        socket.write(`${helloLine(randomBytes(32))}\n`);
        socket.on("data", () =>
          socket.end(`${sealAnswer(keysOf(), randomBytes(32), "", '{"ok":true,"port":1}')}\n`),
        );
      },
      // The engine's own challenge and answer, played back.
      (socket: Socket) => {
        socket.write(`${helloLine(genuine.challenge)}\n`);
        socket.on("data", () => socket.end(`${genuine.answer}\n`));
      },
      // A line past what a challenge can be.
      (socket: Socket) => socket.write("x".repeat(200)),
      // More than its challenge before any request.
      (socket: Socket) => socket.write(`${helloLine(randomBytes(32))}\n{"ok":true}\n`),
      // A challenge, then an answer past what the engine sends.
      (socket: Socket) => {
        socket.write(`${helloLine(randomBytes(32))}\n`);
        socket.on("data", () => socket.write("x".repeat(MAX_SEALED_ANSWER_BYTES + 1)));
      },
    ];
    const heard: string[] = [];
    for (const play of tries) {
      const port = await squatter((socket, received) => {
        socket.once("close", () => heard.push(received()));
        play(socket);
      });
      writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: entry.key }));
      await expect(statusOf(home)).rejects.toThrow(
        new NoEngineError(`What answers on port ${port} is not the engine.`),
      );
    }
    // What the client sent them reveals neither the request nor the key.
    await expect.poll(() => heard.length).toBe(tries.length);
    for (const received of heard) {
      expect(received).not.toContain("status");
      expect(received).not.toContain(entry.key.toString("base64url"));
    }

    // The next start, with the old file still there, listens anew and replaces it.
    const held = await squatter((socket) => socket.end(`${helloLine(randomBytes(32))}\n`));
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port: held, key: entry.key }));
    const next = await engineIn(home);
    expect(next.entry.port).not.toBe(held);
    expect(next.entry.key.equals(entry.key)).toBe(false);
    expect(await statusOf(home)).toMatchObject({ ok: true, engineId: next.engine.engineId });
  });

  it("finds no engine behind a program that sends a challenge and then nothing, and the next start goes on past it", async () => {
    const { engine, home, entry } = await engineIn();
    await engine.close();
    // A program on the port of the file an engine ended from outside left: it sends a challenge,
    // reads the request, and never answers.
    const heard: string[] = [];
    const port = await squatter((socket, received) => {
      socket.write(`${helloLine(randomBytes(32))}\n`);
      socket.on("data", () => {
        if (received().includes("\n")) heard.push(received());
      });
    });
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: entry.key }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const asked = statusOf(home);
    asked.catch(() => {});
    await expect.poll(() => heard.length).toBe(1);
    vi.advanceTimersByTime(CONTROL_WAIT_MS.status);
    await expect(asked).rejects.toThrow(
      new NoEngineError(`What answers on port ${port} is not the engine.`),
    );
    await expect(asked).rejects.toBeInstanceOf(NoEngineError);
    expect(heard[0]).not.toContain("status");
    expect(heard[0]).not.toContain(entry.key.toString("base64url"));
    vi.useRealTimers();

    const next = await engineIn(home);
    expect(next.entry.port).not.toBe(port);
    expect(await statusOf(home)).toMatchObject({ ok: true, engineId: next.engine.engineId });
  });

  it("keeps the owner's places from connections that prove nothing, and cuts those at their deadline", async () => {
    const { home, entry, clock } = await engineIn();
    // More than the owner has places, none of them sending a request.
    const silent = await Promise.all(
      Array.from({ length: MAX_CONTROL_CONNECTIONS + 1 }, () => raw(entry.port)),
    );
    expect(await askWindowsControl(home, { request: "code", host: HOST })).toMatchObject({
      ok: true,
    });
    expect(await askWindowsControl(home, { request: "sharing-off" })).toEqual({ ok: true });
    clock.advance(CONTROL_DEADLINE_MS - 1);
    expect(silent.some(({ socket }) => socket.destroyed)).toBe(false);
    clock.advance(1);
    await Promise.all(silent.map(({ closed }) => closed));
    expect(silent.map(({ after }) => after())).toEqual(silent.map(() => ""));
    expect(await statusOf(home)).toMatchObject({ ok: true });
  });

  it("answers the owner busy, sealed, only past its places, and lets a new connection in past the oldest that proves nothing", async () => {
    const home = tempDir("control-windows-");
    // An owner whose sharing off ends when the test says.
    const ends: (() => void)[] = [];
    const owner = {
      call: () => new Promise((resolve) => ends.push(() => resolve({ value: {} }))),
      sharing: () => ({ on: false, devices: 0 }),
      tunnel: () => undefined,
      tunnelHost: async () => undefined,
      lan: () => undefined,
    } as unknown as ServerOwner;
    const engine = { port: 1, engineId: "engine", owner };
    const channel = await startWindowsControl(home, engine, { clock: manualClock() });
    onTestFinished(() => channel.close());
    const { port, key } = parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;
    const keys = controlKeys(key);
    const sharingOff = '{"request":"sharing-off"}';

    // Each of the owner's places held by a request whose work goes on.
    const placed: { challenge: Buffer; line: string; after: () => string }[] = [];
    for (let at = 1; at <= MAX_CONTROL_CONNECTIONS; at += 1) {
      const held = await raw(port);
      const line = sealRequest(keys, held.challenge, sharingOff);
      held.socket.write(`${line}\n`);
      await expect.poll(() => ends.length).toBe(at);
      placed.push({ ...held, line });
    }
    const busy = await asOwner(port, keys, sharingOff);
    expect(openAnswer(keys, busy.challenge, busy.line, busy.answer)?.toString()).toBe(
      '{"ok":false,"reason":"busy"}',
    );
    expect(ends).toHaveLength(MAX_CONTROL_CONNECTIONS);
    for (const end of ends.splice(0)) end();
    await expect.poll(() => placed.every(({ after }) => after().includes("\n"))).toBe(true);
    for (const { challenge, line, after } of placed) {
      const answer = after().slice(0, after().indexOf("\n"));
      expect(openAnswer(keys, challenge, line, answer)?.toString()).toBe('{"ok":true}');
    }

    // As many connections that prove nothing as may wait at once: the next one cuts the oldest,
    // which is told nothing more, and the owner is still answered past them all.
    const waiting: Awaited<ReturnType<typeof raw>>[] = [];
    for (let at = 0; at < MAX_CONTROL_HANDSHAKES; at += 1) waiting.push(await raw(port));
    const next = await raw(port);
    await waiting[0]!.closed;
    expect(waiting[0]!.after()).toBe("");
    expect(waiting.slice(1).some(({ socket }) => socket.destroyed)).toBe(false);
    const answered = askWindowsControl(home, { request: "sharing-off" });
    await expect.poll(() => ends.length).toBe(1);
    ends[0]!();
    expect(await answered).toEqual({ ok: true });
    await waiting[1]!.closed;
    expect(next.socket.destroyed).toBe(false);
  });

  it("replaces a control file an ended engine left, and a new one it cut short, and refuses anything else there", async () => {
    const home = join(tempDir("control-windows-"), "home");
    mkdirSync(home, { recursive: true });
    const path = join(home, CONTROL_FILE);
    const fresh = join(home, CONTROL_FILE_NEW);
    const stale = controlFileText({ port: 4790, key: randomBytes(32) });
    writeFileSync(path, stale);
    writeFileSync(fresh, stale.slice(0, 20));
    const { engine, entry } = await engineIn(home);
    expect(parseControlFile(readFileSync(path, "utf8"))).toEqual(entry);
    expect(existsSync(fresh)).toBe(false);
    await engine.close();

    const start = () =>
      startEngine({
        home,
        ownerSecret: SECRET,
        agents: agents(),
        env: {},
        control: { platform: "win32" },
      });
    const refused = `${path} is not the engine's control file; it is left as it is.`;
    // Another program's file of that name, one past the engine's length, one in the engine's form
    // with another name besides, and a folder. A new file cut short beside each stays too.
    const others: [() => void, () => void][] = [
      [() => writeFileSync(path, '{"theme":"dark"}\n'), () => rmSync(path)],
      [() => writeFileSync(path, `${stale}${" ".repeat(300)}`), () => rmSync(path)],
      [
        () => {
          writeFileSync(path, stale);
          linkSync(path, join(home, "second-name"));
        },
        () => {
          rmSync(path);
          rmSync(join(home, "second-name"));
        },
      ],
      [() => mkdirSync(path), () => rmSync(path, { recursive: true })],
    ];
    const read = () => (lstatSync(path).isFile() ? readFileSync(path, "utf8") : readdirSync(path));
    for (const [put, remove] of others) {
      put();
      writeFileSync(fresh, "{");
      const was = read();
      await expect(start()).rejects.toThrow(refused);
      expect(read()).toEqual(was);
      expect(readFileSync(fresh, "utf8")).toBe("{");
      remove();
    }
    expect(existsSync(join(home, "second-name"))).toBe(false);
    // The home is free again: nothing of a refused start holds it.
    await engineIn(home);
  });

  it("puts its file in place only while nothing is there, and leaves what came since it looked", async () => {
    const home = tempDir("control-windows-");
    const path = join(home, CONTROL_FILE);
    const other = controlFileText({ port: 4790, key: randomBytes(32) });
    let port = 0;
    // Another program's file comes once the look is done, just before the file is put in place.
    const late: Publish = async (from, to) => {
      port = parseControlFile(readFileSync(from, "utf8"))!.port;
      writeFileSync(to, other);
      await publishControlFile(from, to);
    };
    const engine = { port: 1, engineId: "engine", owner: {} as ServerOwner };
    await expect(
      startWindowsControl(home, engine, { clock: manualClock(), publish: late }),
    ).rejects.toThrow(`${path} is not the engine's control file; it is left as it is.`);
    expect(readFileSync(path, "utf8")).toBe(other);
    expect(readdirSync(home)).toEqual([CONTROL_FILE]);
    // Nothing is left listening.
    await expect(
      new Promise((resolve, reject) =>
        connect({ host: "127.0.0.1", port }).once("connect", resolve).once("error", reject),
      ),
    ).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("leaves a file that took its place first when it closes, even one of the same bytes", async () => {
    const home = tempDir("control-windows-");
    const path = join(home, CONTROL_FILE);
    const removals = removalsTried();
    let copied = "";
    // Another program copies the new file to its place just before the start puts it there.
    const late: Publish = async (from, to) => {
      copied = readFileSync(from, "utf8");
      writeFileSync(to, copied);
      await publishControlFile(from, to);
    };
    const engine = { port: 1, engineId: "engine", owner: {} as ServerOwner };
    await expect(
      startWindowsControl(home, engine, { clock: manualClock(), publish: late }),
    ).rejects.toThrow(`${path} is not the engine's control file; it is left as it is.`);
    expect(parseControlFile(copied)).toBeDefined();
    expect(readFileSync(path, "utf8")).toBe(copied);
    expect(readdirSync(home)).toEqual([CONTROL_FILE]);
    // Only its own new file was removed, once; the other program's was never tried.
    expect(removals).toEqual([join(home, CONTROL_FILE_NEW)]);
  });

  it("leaves a control file it did not write when it closes", async () => {
    const { engine, home, entry } = await engineIn();
    const other = controlFileText({ port: entry.port, key: randomBytes(32) });
    writeFileSync(join(home, CONTROL_FILE), other);
    await engine.close();
    expect(readFileSync(join(home, CONTROL_FILE), "utf8")).toBe(other);
  });

  it("leaves a file put in its place after it started when it closes, even one of the same bytes", async () => {
    const { engine, home } = await engineIn();
    const path = join(home, CONTROL_FILE);
    const own = readFileSync(path, "utf8");
    // Another program copies the engine's file aside, then puts the copy in its place.
    const copy = join(home, "copy");
    writeFileSync(copy, own);
    unlinkSync(path);
    renameSync(copy, path);
    const removals = removalsTried();
    await engine.close();
    expect(readFileSync(path, "utf8")).toBe(own);
    expect(removals).toEqual([]);
    // Its own file, left in place, goes when it closes.
    const next = await engineIn(home);
    await next.engine.close();
    expect(existsSync(path)).toBe(false);
  });

  it("keeps the port it kept when a start fails at its control file", async () => {
    const home = join(tempDir("control-windows-"), "home");
    const fixedPort = { fallback: await freePort(), free: async () => true };
    const serve = (port?: number) =>
      startEngine({
        home,
        ownerSecret: SECRET,
        agents: agents(),
        env: {},
        clock: manualClock(),
        control: { platform: "win32" },
        fixedPort,
        ...(port === undefined ? {} : { port }),
      });
    const first = await serve();
    await first.close();
    // Another program's file at the control file's place fails a start on another port.
    const other = join(home, CONTROL_FILE);
    writeFileSync(other, "another program's\n");
    await expect(serve(await freePort())).rejects.toThrow(
      `${other} is not the engine's control file; it is left as it is.`,
    );
    unlinkSync(other);
    const again = await serve();
    onTestFinished(() => again.close());
    expect(again.port).toBe(first.port);
  });

  it("reads only a control file the engine could have written, and finds no engine without one", async () => {
    const home = tempDir("control-windows-");
    const path = join(home, CONTROL_FILE);
    await expect(statusOf(home)).rejects.toBeInstanceOf(NoEngineError);
    // Nothing listens on the port it names.
    writeFileSync(path, controlFileText({ port: await freePort(), key: randomBytes(32) }));
    await expect(statusOf(home)).rejects.toBeInstanceOf(NoEngineError);

    const refused = `${path} is not the engine's control file; it is left as it is.`;
    const fields = { v: 1, port: 4790, key: randomBytes(32).toString("base64url") };
    writeFileSync(path, `${JSON.stringify({ ...fields, more: 1 })}\n`);
    await expect(statusOf(home)).rejects.toThrow(refused);
    writeFileSync(path, `${JSON.stringify(fields)}\n${" ".repeat(300)}`);
    await expect(statusOf(home)).rejects.toThrow(refused);
    // A file with another name besides.
    writeFileSync(path, controlFileText({ port: 4790, key: randomBytes(32) }));
    linkSync(path, join(home, "other"));
    await expect(statusOf(home)).rejects.toThrow(refused);
    unlinkSync(join(home, "other"));
    unlinkSync(path);
    mkdirSync(path);
    await expect(statusOf(home)).rejects.toThrow(refused);
  });
});

/** `node:fs` as a module object: a function set on it reaches the engine's own imports. */
const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

/** Each removal the engine tries from now until the test ends, by path, in order. */
function removalsTried(): string[] {
  const tried: string[] = [];
  const { unlinkSync: unlink } = fs;
  fs.unlinkSync = ((path: PathLike) => {
    tried.push(String(path));
    unlink(path);
  }) as typeof unlink;
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs.unlinkSync = unlink;
    syncBuiltinESMExports();
  });
  return tried;
}

/** libuv's `UV_FS_O_EXLOCK` on Windows: the file is opened with no sharing at all. */
const NO_SHARING = 0x10000000;

/** Holds `path` open as another program might, sharing it with no one, until the test ends. */
function holdOpen(path: string): () => void {
  const fd = openSync(path, constants.O_RDONLY | NO_SHARING);
  let open = true;
  const letGo = () => {
    if (open) closeSync(fd);
    open = false;
  };
  onTestFinished(letGo);
  return letGo;
}

describe.runIf(process.platform === "win32")("the Windows control channel on this computer", () => {
  it("runs Windows PowerShell with loading modules turned off: a cmdlet from one fails, .NET works", async () => {
    const ran = (script: string) =>
      runWindowsPowerShell(`$ErrorActionPreference = 'Stop'\n${script}`, {}).then(
        (stdout) => stdout.trim(),
        (error: { code?: unknown }) => `failed with ${String(error.code)}`,
      );
    expect(await ran("(New-Object Text.StringBuilder 'made').ToString()")).toBe("failed with 1");
    expect(await ran("[Text.StringBuilder]::new('made').ToString()")).toBe("made");
  });

  it("moves a file in with Windows' own move only where nothing is, never over a file or a link", async () => {
    const root = tempDir("control-windows-");
    const from = join(root, "from");
    writeFileSync(from, "new\n");
    const taken = join(root, "taken");
    writeFileSync(taken, "kept\n");
    await expect(moveWithoutReplacing(from, taken)).rejects.toThrow();
    const target = join(root, "target");
    mkdirSync(target);
    const link = join(root, "link");
    symlinkSync(target, link, "junction");
    await expect(moveWithoutReplacing(from, link)).rejects.toThrow();
    expect(readFileSync(taken, "utf8")).toBe("kept\n");
    expect(readdirSync(target)).toEqual([]);
    expect(readFileSync(from, "utf8")).toBe("new\n");
    const free = join(root, "free");
    await moveWithoutReplacing(from, free);
    expect(readFileSync(free, "utf8")).toBe("new\n");
    expect(lstatSync(free).nlink).toBe(1);
    expect(existsSync(from)).toBe(false);
  });

  it("refuses to start while another program holds open a file it would remove, and tries no more", async () => {
    const home = join(tempDir("control-windows-"), "home");
    mkdirSync(home, { recursive: true });
    const path = join(home, CONTROL_FILE);
    const fresh = join(home, CONTROL_FILE_NEW);
    // The control file is read before it goes, so one held is never tried; a new one cut short is
    // removed unread, so one held is tried once, after the control file has gone.
    const tried = { [path]: [] as string[], [fresh]: [path, fresh] };
    for (const held of [path, fresh]) {
      writeFileSync(path, controlFileText({ port: 4790, key: randomBytes(32) }));
      writeFileSync(fresh, "{");
      const letGo = holdOpen(held);
      const removals = removalsTried();
      await expect(
        startEngine({
          home,
          ownerSecret: SECRET,
          agents: agents(),
          env: {},
          control: { platform: "win32" },
        }),
      ).rejects.toThrow(
        `Another program has ${held} open; the engine leaves it as it is and does not start.`,
      );
      const ours = () => removals.filter((each) => each === path || each === fresh);
      expect(ours()).toEqual(tried[held]);
      letGo();
      expect(existsSync(held)).toBe(true);
      // Another file put there once that program lets go stays: the refused start tries no more.
      const replacement = controlFileText({ port: 4791, key: randomBytes(32) });
      writeFileSync(held, replacement);
      expect(readFileSync(held, "utf8")).toBe(replacement);
      expect(ours()).toEqual(tried[held]);
      rmSync(path, { force: true });
      rmSync(fresh, { force: true });
    }
    // The home is free again: nothing of a refused start holds it.
    await engineIn(home);
  });

  it("leaves its file when it closes while another program holds it open, and the next start replaces it", async () => {
    const { engine, home, entry } = await engineIn();
    const path = join(home, CONTROL_FILE);
    const letGo = holdOpen(path);
    const removals = removalsTried();
    const tries = () => removals.filter((each) => each === path).length;
    await engine.close();
    // It is read before it goes, and the read is refused: no removal is tried, then or later.
    expect(tries()).toBe(0);
    letGo();
    expect(parseControlFile(readFileSync(path, "utf8"))).toEqual(entry);
    expect(tries()).toBe(0);
    // A command finds no engine behind it, as after an end from outside.
    await expect(statusOf(home)).rejects.toBeInstanceOf(NoEngineError);
    const next = await engineIn(home);
    // The next start removes it in one try.
    expect(tries()).toBe(1);
    expect(next.entry.key.equals(entry.key)).toBe(false);
    expect(await statusOf(home)).toMatchObject({ ok: true, engineId: next.engine.engineId });
  });
});
