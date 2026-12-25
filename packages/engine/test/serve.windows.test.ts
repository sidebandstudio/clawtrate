// `serve`, `pair`, `status` and `sharing off` on Windows (#2107). Every case here runs on a Windows
// runner, by this file's name, and none may skip there. The channel's cases pass the platform in and
// stand in for the home check, which needs Windows PowerShell, so they run on every system. The
// cases at the end need a real Windows disk, its access lists and its shells, and run only there.
// The home check's own judgments, from the facts Windows gives, are in `home-windows.test.ts`.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs, {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { connect as connectTcp, createServer as createTcpServer, type Socket } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { join, win32 } from "node:path";
import { Writable } from "node:stream";
import { connect as connectTls, createServer as createTlsServer, type TLSSocket } from "node:tls";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AgentSetUp } from "../src/agents/setup.ts";
import {
  askControl,
  CONTROL_DEADLINE_MS,
  CONTROL_SOCKET,
  CONTROL_WAIT_MS,
  NoAnswerError,
} from "../src/control.ts";
import {
  CONTROL_FILE,
  CONTROL_FILE_NEW,
  CONTROL_TLS,
  askWindowsControl,
  controlFileText,
  controlProof,
  parseControlFile,
  startWindowsControl,
} from "../src/control-windows.ts";
import {
  checkWindowsHome,
  parseHomeFacts,
  readHomeFacts,
  type WindowsHomeCheck,
} from "../src/home-windows.ts";
import { LAN_NOT_ON_WINDOWS } from "../src/lan/key.ts";
import { refusalJson } from "../src/refusal.ts";
import { defaultServeHome, runPair, runServe, runSharingOff, runStatus } from "../src/serve.ts";
import { windowsWord } from "../src/shell-word.ts";
import { startEngine } from "../src/start.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { connect, freePort, type Frame, type Peer } from "./socket.ts";

const HOST = "box.tailnet.example";
const WINDOWS = process.platform === "win32";
/** The identity the engine's client gives: no secret, as only the key proves anything. */
const IDENTITY = "clawtrate-engine control 1";

function agents(scripted = new ScriptedAgent({ turns: [] })): Map<string, AgentAdapter> {
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => scripted.capabilities(),
    openSession: (input) => scripted.openSession(input),
    look: () => Promise.resolve({ found: false }),
  };
  return new Map([["codex", adapter]]);
}

function output() {
  const out = { text: "" };
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      out.text += String(chunk);
      done();
    },
  });
  return Object.assign(out, { stream });
}

const setUp = (personHome: string): AgentSetUp => ({
  home: personHome,
  platform: "linux",
  start: () => {
    throw new Error("nothing is started in a test");
  },
  fetch: () => Promise.reject(new Error("nothing is fetched in a test")),
  canRun: () => false,
});

/**
 * A stand-in for the Windows home check: it records each call, and gives the home as it is, or
 * refuses with `refuse`, or finds it missing. The home is made only when `serve` asks, as the real
 * check makes a missing one.
 */
function homeCheck(options: { refuse?: string } = {}) {
  const calls: { home: string; use: "serve" | "reach"; existed: boolean }[] = [];
  const check: WindowsHomeCheck = (home, use) => {
    calls.push({ home, use, existed: existsSync(home) });
    if (options.refuse !== undefined) return Promise.reject(new Error(options.refuse));
    if (!existsSync(home)) {
      if (use === "reach") return Promise.resolve({ home, found: "missing" });
      mkdirSync(home, { recursive: true });
    }
    return Promise.resolve({ home, found: "ready" });
  };
  return { calls, check };
}

function homes() {
  const root = tempDir("serve-windows-");
  const personHome = join(root, "person");
  mkdirSync(personHome);
  return { personHome, home: join(root, "home") };
}

/** `serve` as on Windows, on a free port, with the home check stood in for. */
async function serveWindows(
  personHome: string,
  home: string,
  check: WindowsHomeCheck,
  scripted?: ScriptedAgent,
) {
  const out = output();
  const stop = new AbortController();
  const serving = await runServe({
    argv: ["--home", home, "--port", String(await freePort())],
    agents: agents(scripted),
    env: { ENGINE_TEST: "yes" },
    personHome,
    platform: "win32",
    checkHome: check,
    setUp: setUp(personHome),
    stdout: out.stream,
    stop: stop.signal,
  });
  const stopped = async () => {
    stop.abort();
    await serving.closed;
  };
  onTestFinished(stopped);
  return { ...serving, out, stop: stopped };
}

/** Runs one of the commands as on Windows, and gives what it printed or the line it failed with. */
async function command(
  run: typeof runPair,
  personHome: string,
  argv: string[],
  check: WindowsHomeCheck,
): Promise<string> {
  const out = output();
  try {
    await run({ argv, personHome, platform: "win32", checkHome: check, stdout: out.stream });
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  }
  return out.text;
}

const status = async (
  personHome: string,
  home: string,
  check: WindowsHomeCheck,
  ...more: string[]
) => {
  const out = output();
  const argv = ["--home", home, ...more];
  try {
    await runStatus({ argv, personHome, platform: "win32", checkHome: check, stdout: out.stream });
  } catch (error) {
    return `refused: ${(error as Error).message}`;
  }
  return out.text;
};

const codeOf = (text: string): string => /^Code: (\S+)$/m.exec(text)?.[1] ?? "";

/** Writes `text` to the port and gives every byte that comes back before it closes. */
function rawExchange(port: number, text: string | Buffer, waitMs = 1500): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const socket = connectTcp({ host: "127.0.0.1", port }, () => socket.write(text));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", () => {});
    const timer = setTimeout(() => socket.destroy(), waitMs);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
  });
}

/** A connection to the engine on `port` with `key`, once its handshake is over. */
async function tlsTo(port: number, key: Buffer): Promise<TLSSocket> {
  const socket = connectTls({
    ...CONTROL_TLS,
    host: "127.0.0.1",
    port,
    pskCallback: () => ({ psk: key, identity: IDENTITY }),
    checkServerIdentity: () => undefined,
  });
  onTestFinished(() => void socket.destroy());
  await once(socket, "secureConnect");
  return socket;
}

/** Sends `request` on `socket` and gives every byte that comes back before it closes. */
function sendOn(socket: TLSSocket, request: object): Promise<string> {
  let text = "";
  socket.on("data", (chunk: Buffer) => (text += String(chunk)));
  socket.on("error", () => {});
  socket.on("end", () => socket.end());
  socket.write(`${JSON.stringify(request)}\n`);
  return new Promise((resolve) => socket.once("close", () => resolve(text)));
}

const proofsIn = (home: string) =>
  readdirSync(home).filter((name) => name.startsWith("control.proof"));

/**
 * Asks the engine on `port` over TLS with `key`, its proof file made in `home` as a command makes
 * it, and gives the answer's text, or the error.
 */
function tlsAsk(home: string, port: number, key: Buffer, request: object): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    const socket = connectTls({
      ...CONTROL_TLS,
      host: "127.0.0.1",
      port,
      pskCallback: () => ({ psk: key, identity: IDENTITY }),
      checkServerIdentity: () => undefined,
    });
    socket.on("secureConnect", () => {
      writeFileSync(controlProof(home, socket, "command"), "", { flag: "wx" });
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk: Buffer) => (text += String(chunk)));
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(`error: ${error.code}`));
    socket.on("end", () => resolve(text));
  });
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let commands = 0;
/** Sends a device's command, and gives the id of what it made. */
async function made(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `c-${++commands}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result, kind).toMatchObject({ ok: true });
  return (result.made as string[] | undefined)?.[0] ?? "";
}

/** Has each proof file's making do `instead`, in the order they are made, until the test ends. */
function proofFiles(...instead: (() => void)[]): void {
  const real = fs.openSync;
  const undo = () => {
    fs.openSync = real;
    syncBuiltinESMExports();
  };
  fs.openSync = ((path: string, ...rest: [string, number]) => {
    if (String(path).includes("control.proof-")) instead.shift()?.();
    return real(path, ...rest);
  }) as typeof fs.openSync;
  syncBuiltinESMExports();
  onTestFinished(undo);
}
/** Has reading or removing a file that `held` names fail as Windows does for one held open. */
function heldOpen(call: "readFileSync" | "unlinkSync", held: (path: string) => boolean): void {
  const real = fs[call] as (...given: unknown[]) => unknown;
  const put = (used: unknown) => {
    Object.assign(fs, { [call]: used });
    syncBuiltinESMExports();
  };
  put((path: string, ...rest: unknown[]) => {
    if (!held(String(path))) return real(path, ...rest);
    const code = "EBUSY";
    throw Object.assign(new Error(`${code}: resource busy or locked, open '${path}'`), { code });
  });
  onTestFinished(() => put(real));
}
const diskFull = () => {
  const code = "ENOSPC";
  throw Object.assign(new Error(`${code}: no space left on device, open 'x'`), { code });
};

/** A program that read an ended engine's key and took a port, and what it is sent. */
async function poser(home: string, key: Buffer, meet: (socket: TLSSocket) => void = () => {}) {
  const heard: string[] = [];
  const server = createTlsServer({ ...CONTROL_TLS, pskCallback: () => key }, (socket) => {
    socket.on("error", () => {});
    meet(socket);
    socket.on("data", (chunk: Buffer) => {
      heard.push(String(chunk));
      const facts = { port: 1, engineId: "x", version: "1", sharing: true, devices: 0 };
      const code = { code: "FALSE-CODE", codeId: "i", expiresAt: Date.now() + 300_000 };
      socket.end(
        `${JSON.stringify({ ok: true, ...facts, tunnel: null, lan: null, ...code, host: "false.example" })}\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as { port: number };
  writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key }));
  return heard;
}
const notShown = (home: string) =>
  `What answers at the engine's port has not shown that it can write in ${home}, as the engine can, so it was asked nothing. If the engine is running, stop it and see that the disk isn't full. Then start it again.`;

const entryIn = (home: string) => parseControlFile(readFileSync(join(home, CONTROL_FILE), "utf8"))!;

describe("serve on Windows", () => {
  it("#2107: serve checks the home before it makes or reads anything there", async () => {
    const { personHome, home } = homes();
    const refused = homeCheck({ refuse: "Another account on this computer can open the home." });
    await expect(serveWindows(personHome, home, refused.check)).rejects.toThrow(
      "Another account on this computer can open the home.",
    );
    // Asked once, for serve, before the home existed; nothing was made after the refusal.
    expect(refused.calls).toEqual([{ home, use: "serve", existed: false }]);
    expect(existsSync(home)).toBe(false);
    // The same start on a home the check passes serves, so the refusal above was the check's.
    const passed = homeCheck();
    const serving = await serveWindows(personHome, home, passed.check);
    expect(passed.calls).toEqual([{ home, use: "serve", existed: false }]);
    expect(serving.out.text).toContain(`The engine is running in ${home}.`);
  });

  it("#2107: pair, status and sharing off reach a Windows engine over its key-proved channel", async () => {
    const { personHome, home } = homes();
    const { calls, check } = homeCheck();
    const serving = await serveWindows(personHome, home, check);
    // No socket file: the channel is a port, named with its key in the home's control file.
    expect(existsSync(join(home, CONTROL_SOCKET))).toBe(false);
    const entry = entryIn(home);
    expect(entry.key).toHaveLength(32);
    expect(entry.port).not.toBe(serving.engine.port);
    const said = await status(personHome, home, check);
    expect(said).toContain(`listens on 127.0.0.1:${serving.engine.port}.`);
    expect(said).toContain("Sharing is off.");
    const paired = await command(runPair, personHome, ["--home", home, "--host", HOST], check);
    expect(codeOf(paired)).toMatch(/\S/);
    expect(await status(personHome, home, check)).toContain("Sharing is on, with 0 devices.");
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toBe(
      "Sharing is off. Every device has to pair again.\n",
    );
    expect(await status(personHome, home, check)).toContain("Sharing is off.");
    // Each command checked the home, for reaching it, once, before it read the control file.
    expect(calls.slice(1).map(({ use }) => use)).toEqual(Array(5).fill("reach"));
    // A clean stop leaves neither control file behind.
    await serving.stop();
    expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
    expect(existsSync(join(home, CONTROL_FILE_NEW))).toBe(false);
    expect(await status(personHome, home, check)).toMatch(/^refused: No engine is running in /);
  });

  it("#2107: a command whose home check refuses never reads the control file or connects", async () => {
    const { personHome, home } = homes();
    mkdirSync(home);
    // A control file another account could have put there, naming a listener that counts.
    let connections = 0;
    const listener = createTcpServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void listener.close());
    const port = (listener.address() as { port: number }).port;
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: randomBytes(32) }));
    // Its setup holds: with the check passing, the command does connect there.
    await status(personHome, home, homeCheck().check);
    expect(connections).toBeGreaterThan(0);
    connections = 0;
    const line = "Another account on this computer can open the home.";
    for (const run of [runPair, runSharingOff] as const) {
      const argv = run === runPair ? ["--home", home, "--host", HOST] : ["--home", home];
      expect(await command(run, personHome, argv, homeCheck({ refuse: line }).check)).toBe(
        `refused: ${line}`,
      );
    }
    expect(await status(personHome, home, homeCheck({ refuse: line }).check)).toBe(
      `refused: ${line}`,
    );
    // So is a request made with no command around it, as the service's look at an engine is.
    await expect(
      askControl(home, { request: "status" }, "win32", homeCheck({ refuse: line }).check),
    ).rejects.toThrow(line);
    expect(connections).toBe(0);
  });

  it("#2107: a program on the port without the key gets no request and isn't taken for the engine", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    const serving = await serveWindows(personHome, home, check);
    const real = entryIn(home);
    // Setup: the control file as written reaches the engine.
    expect(await status(personHome, home, check)).toContain("listens on 127.0.0.1:");
    await serving.stop();
    const heard: Buffer[] = [];
    const takers = {
      // A plain program that answers what an engine would, in JSON.
      plain: createTcpServer((socket) =>
        socket.end('{"ok":true,"port":1,"engineId":"fake","sharing":true,"devices":9}\n'),
      ),
      // One that speaks the same TLS with a key of its own.
      tls: createTlsServer(
        { ...CONTROL_TLS, pskCallback: () => randomBytes(32) },
        (socket: Socket) => socket.end('{"ok":true}\n'),
      ),
      // One that says nothing at all.
      silent: createTcpServer(() => {}),
    };
    const noEngine = `refused: No engine is running in ${home}; start one with: clawtrate-engine serve --home ${windowsWord(home)}`;
    const says = { plain: noEngine, tls: noEngine, silent: "refused: No answer came." };
    // Setup: the bound below is shorter than a status request's own wait, which pair asks first.
    expect(CONTROL_WAIT_MS.status).toBeGreaterThanOrEqual(CONTROL_DEADLINE_MS + 3000);
    for (const name of ["plain", "tls", "silent"] as const) {
      const taker = takers[name];
      taker.on("connection", (socket: Socket) =>
        socket.on("data", (chunk: Buffer) => heard.push(chunk)),
      );
      await new Promise<void>((resolve) => taker.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => void taker.close());
      const port = (taker.address() as { port: number }).port;
      // A control file left by the engine, with its real key, now names the taker's port.
      writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: real.key }));
      const said = await status(personHome, home, check);
      // One that says nothing may be an engine too busy to answer, so none is said to run or not.
      expect(said, name).toBe(says[name]);
      const asked = Date.now();
      expect(await command(runPair, personHome, ["--home", home, "--host", HOST], check)).toBe(
        says[name],
      );
      // One that never answers is given up on at the handshake's deadline, before the request's
      // own wait (twice as long for a status) is over.
      expect(Date.now() - asked, name).toBeLessThan(CONTROL_DEADLINE_MS + 3000);
    }
    // Nothing any of them heard holds a request, the key or anything readable as JSON.
    const all = Buffer.concat(heard);
    expect(all.includes('"request"')).toBe(false);
    expect(all.includes(real.key)).toBe(false);
    expect(all.includes(real.key.toString("base64url"))).toBe(false);
  }, 60_000);

  it("#2107: a program that ends the connection at once is no engine, whenever it does", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    mkdirSync(home);
    const ways: Record<string, (socket: Socket) => void> = {
      "as it connects": (socket) => socket.end(),
      "once it has heard something": (socket) => socket.once("data", () => socket.end()),
      "cut off": (socket) => socket.destroy(),
    };
    for (const [way, hangUp] of Object.entries(ways)) {
      const taker = createTcpServer((socket) => {
        socket.on("error", () => {});
        hangUp(socket);
      });
      await new Promise<void>((resolve) => taker.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => void taker.close());
      const { port } = taker.address() as { port: number };
      writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: randomBytes(32) }));
      expect(await status(personHome, home, check), way).toMatch(/^refused: No engine is running/);
    }
  });

  it("#2107: a program that has the key but made no file in the home gets no answer, and nothing is done", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const { port, key } = entryIn(home);
    const argv = ["--home", home, "--host", HOST];
    expect(codeOf(await command(runPair, personHome, argv, check))).not.toBe("");
    const sharing = async () =>
      (JSON.parse(await tlsAsk(home, port, key, { request: "status" })) as { sharing: boolean })
        .sharing;
    // Setup: the same connection with its file is answered.
    expect(await sharing()).toBe(true);
    for (const request of ["sharing-off", "status", "code"])
      expect(await sendOn(await tlsTo(port, key), { request }), request).toBe("");
    // Nor does another connection's file do, though that one is open and could use it.
    const [one, other] = [await tlsTo(port, key), await tlsTo(port, key)];
    expect(controlProof(home, one, "command")).not.toBe(controlProof(home, other, "command"));
    writeFileSync(controlProof(home, one, "command"), "");
    expect(await sendOn(other, { request: "sharing-off" })).toBe("");
    expect(await sendOn(one, { request: "status" })).toContain('"ok":true');
    // A link or a folder in the file's place isn't the file, and what it leads to stays.
    const kept = join(personHome, "kept");
    mkdirSync(kept);
    writeFileSync(join(kept, "mine"), "mine");
    const linked = await tlsTo(port, key);
    symlinkSync(kept, controlProof(home, linked, "command"), "junction");
    expect(await sendOn(linked, { request: "sharing-off" })).toBe("");
    expect(readFileSync(join(kept, "mine"), "utf8")).toBe("mine");
    expect(await sharing()).toBe(true);
  });

  it("#2107: connections that made no file take none of the places, and are cut in time", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const { port, key } = entryIn(home);
    const idle = await Promise.all(Array.from({ length: 8 }, () => tlsTo(port, key)));
    const cut = idle.map((socket) => {
      socket.on("error", () => {});
      socket.resume();
      return once(socket, "close");
    });
    expect(await status(personHome, home, check)).toContain("listens on 127.0.0.1:");
    expect(idle.filter((socket) => !socket.destroyed)).toHaveLength(8);
    // One that made its file and never asked is cut too, and its file goes.
    writeFileSync(controlProof(home, idle[0]!, "command"), "");
    await Promise.all(cut);
    await expect.poll(() => proofsIn(home)).toEqual([]);
  }, 15_000);

  it("#2107: no proof file stays: a command's, an ended client's, or one from before a start", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    const first = await serveWindows(personHome, home, check);
    expect(await status(personHome, home, check)).toContain("listens on 127.0.0.1:");
    expect(proofsIn(home)).toEqual([]);
    const { port, key } = entryIn(home);
    const ended = await tlsTo(port, key);
    writeFileSync(controlProof(home, ended, "command"), "");
    expect(proofsIn(home)).toHaveLength(2);
    ended.destroy();
    await expect.poll(() => proofsIn(home)).toEqual([]);
    // Nor the engine's own for a connection still open as it stops.
    const open = await tlsTo(port, key);
    expect(proofsIn(home).map((name) => join(home, name))).toEqual([
      controlProof(home, open, "engine"),
    ]);
    await first.stop();
    expect(proofsIn(home)).toEqual([]);
    // One left as both ended, beside a file that only looks like it.
    writeFileSync(join(home, `control.proof-${"0".repeat(64)}`), "");
    writeFileSync(join(home, "control.proof-notes"), "mine");
    await serveWindows(personHome, home, check);
    expect(proofsIn(home)).toEqual(["control.proof-notes"]);
  });

  it("#2107: proof files another program held open go once it lets go, and at the engine's stop", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    let tries = 0;
    let held = true;
    heldOpen("unlinkSync", (path) => path.includes("control.proof-") && held && ++tries > 0);
    /** Has `count` commands' connections end, each with the engine's own file left. */
    const endMany = async (count: number) => {
      const { port, key } = entryIn(home);
      const open = await Promise.all(Array.from({ length: count }, () => tlsTo(port, key)));
      for (const socket of open) socket.destroy();
    };
    // Let go only after the last connection ended: the stop removes them.
    const first = await serveWindows(personHome, home, check);
    await endMany(3);
    await expect.poll(() => tries).toBe(6);
    held = false;
    expect(proofsIn(home)).toHaveLength(3);
    await first.stop();
    expect(proofsIn(home)).toEqual([]);
    // Each that ends tries its own file and one from before, however many there are.
    await serveWindows(personHome, home, check);
    held = true;
    tries = 0;
    await endMany(20);
    await expect.poll(() => tries).toBe(40);
    await endMany(1);
    await expect.poll(() => tries).toBe(42);
    expect(proofsIn(home)).toHaveLength(21);
    // Let go while the engine runs: the next command's connection takes them all along.
    held = false;
    expect(await status(personHome, home, check)).toContain("listens on 127.0.0.1:");
    await expect.poll(() => proofsIn(home)).toEqual([]);
  });

  it("#2107: a command that can't read the control file says what to do, and never that no engine runs", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const path = join(home, CONTROL_FILE);
    const line = `refused: ${path} can't be read, so the engine was asked nothing. Another program may have it open, such as one a bot left running. End that program or restart this computer, then try again.`;
    let held = true;
    heldOpen("readFileSync", (each) => held && each === path);
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toBe(line);
    expect(await status(personHome, home, check, "--json")).toBe(line);
    const failed = await askControl(home, { request: "status" }, "win32", check).catch(
      (error: unknown) => error,
    );
    expect(refusalJson(failed)).toBe('{"refused":"failed"}\n');
    held = false;
    expect(await status(personHome, home, check)).toContain("listens on 127.0.0.1:");
  });

  it("#2107: a command that can't write in the home says so, and asks for nothing", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const argv = ["--home", home, "--host", HOST];
    expect(codeOf(await command(runPair, personHome, argv, check))).not.toBe("");
    // The home as a program in a sandbox has it: to read, not to add to.
    const everyone = "*S-1-1-0";
    if (WINDOWS) execFileSync("icacls", [home, "/deny", `${everyone}:(WD,AD)`]);
    else chmodSync(home, 0o500);
    const undo = () => {
      if (WINDOWS) execFileSync("icacls", [home, "/remove:d", everyone]);
      else chmodSync(home, 0o700);
    };
    onTestFinished(undo);
    const line = `The engine takes requests only from a program that can write in ${home}, and this one can't. Run the command in a terminal of your own, outside any sandbox.`;
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toBe(
      `refused: ${line}`,
    );
    const failed = await askControl(home, { request: "sharing-off" }, "win32", check).catch(
      (error: unknown) => error,
    );
    expect(refusalJson(failed)).toBe('{"refused":"home"}\n');
    undo();
    expect(await status(personHome, home, check)).toContain("Sharing is on");
  });

  it("#2107: a program that read an ended engine's key is asked nothing, and none of its answers is taken", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    const first = await serveWindows(personHome, home, check);
    const { key } = entryIn(home);
    await first.stop();
    const asks = {
      pair: () => command(runPair, personHome, ["--home", home, "--host", HOST], check),
      "sharing off": () => command(runSharingOff, personHome, ["--home", home], check),
      status: () => status(personHome, home, check),
    };
    let heard = await poser(home, key);
    for (const [name, ask] of Object.entries(asks))
      expect(await ask(), name).toBe(`refused: ${notShown(home)}`);
    expect(heard).toEqual([]);
    // Not `"running":false`, as an engine that can't make its file is told the same.
    expect(await status(personHome, home, check, "--json")).toBe(`refused: ${notShown(home)}`);
    const failed = await askControl(home, { request: "status" }, "win32", check).catch(
      (error: unknown) => error,
    );
    expect(refusalJson(failed)).toBe('{"refused":"failed"}\n');
    // Another connection's file, and one under the command's own name, show nothing.
    heard = await poser(home, key, (socket) => {
      writeFileSync(controlProof(home, socket, "command"), "");
      writeFileSync(join(home, `control.proof-${"0".repeat(64)}`), "");
    });
    expect(await asks["sharing off"]()).toMatch(/^refused: /);
    expect(heard).toEqual([]);
    rmSync(join(home, `control.proof-${"0".repeat(64)}`));
    for (const name of proofsIn(home)) rmSync(join(home, name));
    // Setup: with the engine's own file, this same program's answers are taken.
    heard = await poser(home, key, (socket) =>
      writeFileSync(controlProof(home, socket, "engine"), ""),
    );
    expect(await asks["sharing off"]()).toBe("Sharing is off. Every device has to pair again.\n");
    expect(await asks.pair()).toContain("FALSE-CODE");
    expect(heard.length).toBeGreaterThan(1);
    await expect.poll(() => proofsIn(home)).toEqual([]);
    // The next start has a port and a key of its own.
    await serveWindows(personHome, home, check);
    expect(entryIn(home).key.equals(key)).toBe(false);
    expect(await asks.status()).toContain("Sharing is off.");
  });

  it("#2107: the engine's file is there before a command's handshake is over, however slow the disk", async () => {
    const { personHome, home } = homes();
    await serveWindows(personHome, home, homeCheck().check);
    const { port, key } = entryIn(home);
    // The engine's own is the only file made here: this client, a process of its own, makes none.
    proofFiles(() => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700));
    const client = `
      const socket = require("node:tls").connect({ ...${JSON.stringify(CONTROL_TLS)},
        host: "127.0.0.1", port: ${port}, checkServerIdentity: () => undefined,
        pskCallback: () => ({ psk: Buffer.from(process.env.TEST_KEY, "hex"), identity: "${IDENTITY}" }) });
      socket.on("secureConnect", () => {
        const said = socket.exportKeyingMaterial(32, "EXPERIMENTAL clawtrate-engine", Buffer.from("engine"));
        const path = require("node:path").join(process.env.TEST_HOME, "control.proof-" + said.toString("hex"));
        console.log(require("node:fs").existsSync(path));
        process.exit();
      });`;
    const child = spawn(process.execPath, ["-e", client], {
      env: { ...process.env, TEST_KEY: key.toString("hex"), TEST_HOME: home },
      stdio: ["ignore", "pipe", "inherit"],
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += String(chunk)));
    await once(child, "close");
    expect(said.trim()).toBe("true");
    // That client ended without a word, as a command killed then does: no file stays.
    await expect.poll(() => proofsIn(home)).toEqual([]);
  }, 20_000);

  it("#2107: an engine that can't make its file is never said to be stopped, and does nothing", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const argv = ["--home", home, "--host", HOST];
    expect(codeOf(await command(runPair, personHome, argv, check))).not.toBe("");
    // The engine's file is the first made for a connection, the command's the second.
    proofFiles(diskFull);
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toBe(
      `refused: ${notShown(home)}`,
    );
    expect(await status(personHome, home, check)).toContain("Sharing is on");
    // It serves nobody it has not shown its own to, whatever they send.
    proofFiles(diskFull);
    const { port, key } = entryIn(home);
    expect(await tlsAsk(home, port, key, { request: "sharing-off" })).not.toContain("ok");
    expect(await status(personHome, home, check)).toContain("Sharing is on");
    await expect.poll(() => proofsIn(home)).toEqual([]);
  });

  it("#2107: a command on a full disk names the disk, not a sandbox", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const line = `refused: The engine takes requests only from a program that can make a file in ${home}, and this one couldn't: ENOSPC: no space left on device. Put that right, then try again.`;
    const ask = () => command(runSharingOff, personHome, ["--home", home], check);
    proofFiles(() => {}, diskFull);
    expect(await ask()).toBe(line);
    // The same when neither side can.
    proofFiles(diskFull, diskFull);
    expect(await ask()).toBe(line);
    await expect.poll(() => proofsIn(home)).toEqual([]);
  });

  it("#2107: a command held up for longer than the engine keeps its file says no answer came", async () => {
    const { home } = homes();
    mkdirSync(home);
    await poser(home, randomBytes(32));
    const ask = () => askWindowsControl(home, { request: "status" }, 5000, 1000);
    // Setup: one on time says what it found.
    await expect(ask()).rejects.toThrow(notShown(home));
    // The computer slept between the command's start and the end of its handshake.
    const now = performance.now.bind(performance);
    let first = true;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      if (!first) return now() + 1000;
      first = false;
      return now();
    });
    onTestFinished(() => clock.mockRestore());
    await expect(ask()).rejects.toThrow(NoAnswerError);
  });

  it("#2107: a start that can't remove an ended engine's control file says what to do, and listens on nothing", async () => {
    const { home } = homes();
    mkdirSync(home);
    const path = join(home, CONTROL_FILE);
    const left = controlFileText({ port: 4791, key: randomBytes(32) });
    writeFileSync(path, left);
    // Held open by another program; elsewhere than on Windows, only the folder keeps a file.
    let release: () => unknown = () => chmodSync(home, 0o700);
    if (WINDOWS) {
      const holder = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$held = [IO.File]::Open($env:TEST_HELD, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $held.Dispose()",
        ],
        { env: { ...process.env, TEST_HELD: path }, stdio: ["pipe", "pipe", "inherit"] },
      );
      onTestFinished(() => void holder.kill());
      await once(holder.stdout, "data");
      release = () => (holder.stdin.end("\n"), once(holder, "close"));
    } else {
      chmodSync(home, 0o500);
      onTestFinished(() => chmodSync(home, 0o700));
    }
    const connections = { serve: () => {}, cut: () => {} };
    await expect(startWindowsControl(home, connections, 1000)).rejects.toThrow(
      `An engine that ended left ${path}, and it can't be removed, so the engine did not start. Another program may have it open, such as one a bot left running. End that program or restart this computer, then start again.`,
    );
    expect(readFileSync(path, "utf8")).toBe(left);
    expect(readdirSync(home)).toEqual([CONTROL_FILE]);
    await release();
    const channel = await startWindowsControl(home, connections, 1000);
    onTestFinished(() => channel.close());
    expect(readFileSync(path, "utf8")).not.toBe(left);
  }, 60_000);

  it("#2107: pair --lan says the local network isn't there on Windows yet", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    expect(await command(runPair, personHome, ["--home", home, "--lan"], check)).toBe(
      `refused: ${LAN_NOT_ON_WINDOWS}`,
    );
  });

  it("#2107: a connection that doesn't prove the key, as a web page's, is never answered or acted on", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const { port, key } = entryIn(home);
    expect(
      codeOf(await command(runPair, personHome, ["--home", home, "--host", HOST], check)),
    ).not.toBe("");
    // Setup: with the key, a request is answered.
    expect(await tlsAsk(home, port, key, { request: "status" })).toContain('"sharing":true');
    const attempts = [
      // A page's fetch, and its WebSocket.
      `POST / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: text/plain\r\n\r\n{"request":"sharing-off"}\n`,
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      // The control socket's own line, plain.
      '{"request":"sharing-off"}\n',
      '{"request":"code","host":null}\n',
    ];
    for (const text of attempts) {
      const back = await rawExchange(port, text);
      expect(back.includes('"ok"')).toBe(false);
    }
    expect(await tlsAsk(home, port, randomBytes(32), { request: "sharing-off" })).toMatch(
      /^error: /,
    );
    // A browser's own fetch fails without reading anything.
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    // Sharing is still on: none of them turned it off or made a code.
    const after = await tlsAsk(home, port, key, { request: "status" });
    expect(after).toContain('"sharing":true');
  }, 30_000);

  it("#2107: an exchange seen on the way gives away nothing and can't be played again", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const real = entryIn(home);
    // A relay in the way, as a program that took the port could be, keeping both directions.
    let sent: Buffer[] = [];
    const seen: Buffer[] = [];
    const relay = createTcpServer((client) => {
      const engine = connectTcp({ host: "127.0.0.1", port: real.port });
      client.on(
        "data",
        (chunk: Buffer) => (sent.push(chunk), seen.push(chunk), engine.write(chunk)),
      );
      engine.on("data", (chunk: Buffer) => (seen.push(chunk), client.write(chunk)));
      client.on("close", () => engine.destroy());
      engine.on("close", () => client.destroy());
      client.on("error", () => {});
      engine.on("error", () => {});
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void relay.close());
    const relayPort = (relay.address() as { port: number }).port;
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port: relayPort, key: real.key }));
    // Through the relay the owner's requests work: a code, then sharing off.
    const code = codeOf(
      await command(runPair, personHome, ["--home", home, "--host", HOST], check),
    );
    expect(code).not.toBe("");
    sent = [];
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toContain(
      "Sharing is off.",
    );
    const sharingOff = Buffer.concat(sent);
    // The relay saw neither a request, the code nor the key.
    const all = Buffer.concat(seen);
    expect(all.includes('"request"')).toBe(false);
    expect(all.includes(code)).toBe(false);
    expect(all.includes(real.key)).toBe(false);
    expect(all.includes(real.key.toString("base64url"))).toBe(false);
    // Sharing on again, then the owner's sharing off played again to the engine: nothing is done.
    writeFileSync(join(home, CONTROL_FILE), controlFileText(real));
    expect(
      codeOf(await command(runPair, personHome, ["--home", home, "--host", HOST], check)),
    ).not.toBe("");
    expect(JSON.parse(await tlsAsk(home, real.port, real.key, { request: "status" })).sharing).toBe(
      true,
    );
    const replayed = await rawExchange(real.port, sharingOff);
    expect(replayed.includes('"ok"')).toBe(false);
    expect(JSON.parse(await tlsAsk(home, real.port, real.key, { request: "status" })).sharing).toBe(
      true,
    );
  }, 30_000);

  it("#2107: an engine too slow for the handshake is said to give no answer, never to be stopped", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    mkdirSync(home);
    // An engine that holds the key and takes the connection, but is stopped before it says a word.
    const sockets: Socket[] = [];
    const paused = createTcpServer({ pauseOnConnect: true }, (socket) => sockets.push(socket));
    await new Promise<void>((resolve) => paused.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void paused.close());
    const { port } = paused.address() as { port: number };
    writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: randomBytes(32) }));
    expect(await command(runSharingOff, personHome, ["--home", home], check)).toBe(
      "refused: No answer came.",
    );
    expect(sockets).toHaveLength(1);
    // With nothing listening there, no engine is running.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => paused.close(() => resolve()));
    expect(await status(personHome, home, check)).toMatch(/^refused: No engine is running in /);
  }, 30_000);

  it("#2107: a home given as a drive alone is checked once, and its full path is the one read, kept and named", async () => {
    const { personHome, home: full } = homes();
    const work = join(personHome, "work");
    mkdirSync(work);
    const before = process.cwd();
    process.chdir(work);
    onTestFinished(() => process.chdir(before));
    // As the real check resolves it: `Q:` is the folder that drive is at, and never `Q:\\`.
    const asked: string[] = [];
    const stand = homeCheck();
    const check: WindowsHomeCheck = (home, use) => (asked.push(home), stand.check(full, use));
    const serving = await serveWindows(personHome, "Q:", check);
    expect(serving.out.text).toContain(
      `To let a device in, run: clawtrate-engine pair --home ${windowsWord(full)}\n`,
    );
    const paired = await command(runPair, personHome, ["--home", "Q:", "--host", HOST], check);
    expect(codeOf(paired)).not.toBe("");
    // The address is kept in the checked home, and read from there by the next one.
    expect(JSON.parse(readFileSync(join(full, "serve.json"), "utf8"))).toEqual({ host: HOST });
    expect(await command(runPair, personHome, ["--home", "Q:"], check)).toContain(
      `Address: ${HOST}\n`,
    );
    expect(asked).toEqual(["Q:", "Q:", "Q:"]);
    // Nothing was made at the home as typed.
    expect(readdirSync(work)).toEqual([]);
    expect(readdirSync(personHome)).toEqual(["work"]);
  });

  it("#2107: a paired device runs a bot's turn, and none after sharing off", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    const reply = "Hello from the scripted agent.";
    const scripted = new ScriptedAgent({ turns: [[{ type: "say", pieces: [reply] }]] });
    const { engine } = await serveWindows(personHome, home, check, scripted);
    const paired = await command(runPair, personHome, ["--home", home, "--host", HOST], check);
    const phone = await connect(engine.port, { host: HOST });
    const pair = { code: codeOf(paired), name: "Phone" };
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair });
    const welcome = await phone.next();
    expect(welcome.t).toBe("welcome");
    const { token } = welcome.device as { token: string };
    const bot = await made(phone, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    phone.send({ t: "follow", stream: "shell" });
    await until(phone, (frame) =>
      ((frame.bots ?? []) as Frame[]).some((each) => each.id === bot && each.status === "ready"),
    );
    phone.send({ t: "unfollow", stream: "shell" });
    const taskId = await made(phone, "task.create", { botId: bot, title: "Plan" });
    phone.send({ t: "follow", stream: "task", taskId });
    await made(phone, "message.send", { taskId, text: "Hello" });
    const ended = await until(phone, (frame) =>
      ((frame.events ?? []) as Frame[]).some((event) => event.kind === "turn.ended"),
    );
    expect(JSON.stringify(ended)).toContain('"status":"finished"');
    expect(phone.texts.join("")).toContain(reply);
    expect(await status(personHome, home, check)).toContain("Sharing is on, with 1 device.");
    await command(runSharingOff, personHome, ["--home", home], check);
    const again = await connect(engine.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await again.next()).toEqual({ t: "refused", reason: "credential" });
  }, 30_000);

  it("#2107: a start replaces a control file a stopped engine left, and refuses anything else there", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    const first = await serveWindows(personHome, home, check);
    const left = readFileSync(join(home, CONTROL_FILE), "utf8");
    await first.stop();
    // As End task leaves it: the file in the engine's form, and a part-written new one.
    writeFileSync(join(home, CONTROL_FILE), left);
    writeFileSync(join(home, CONTROL_FILE_NEW), '{"v":1,"po');
    const second = await serveWindows(personHome, home, check);
    expect(readFileSync(join(home, CONTROL_FILE), "utf8")).not.toBe(left);
    expect(existsSync(join(home, CONTROL_FILE_NEW))).toBe(false);
    expect(await status(personHome, home, check)).toContain(
      `listens on 127.0.0.1:${second.engine.port}.`,
    );
    await second.stop();
    for (const [name, put] of [
      ["a file not in the engine's form", () => writeFileSync(join(home, CONTROL_FILE), "mine\n")],
      ["a folder", () => mkdirSync(join(home, CONTROL_FILE))],
      ["a folder at the new file", () => mkdirSync(join(home, CONTROL_FILE_NEW))],
    ] as const) {
      put();
      await expect(serveWindows(personHome, home, check), name).rejects.toThrow(
        "is not the engine's control file. It is left as it is; remove it, then start again.",
      );
      // Left as it was, and nothing listening behind it.
      expect(
        existsSync(join(home, name.endsWith("new file") ? CONTROL_FILE_NEW : CONTROL_FILE)),
      ).toBe(true);
      expect(await status(personHome, home, check)).toMatch(/^refused: /);
      rmSync(join(home, CONTROL_FILE), { recursive: true, force: true });
      rmSync(join(home, CONTROL_FILE_NEW), { recursive: true, force: true });
    }
  }, 30_000);

  it("#2107: a clean stop leaves a control file that took the engine's place", async () => {
    const { personHome, home } = homes();
    const serving = await serveWindows(personHome, home, homeCheck().check);
    const path = join(home, CONTROL_FILE);
    const same = readFileSync(path, "utf8");
    // Another file, with the very same bytes, in its place: made before the engine's goes, so it
    // can't be given the same number on the disk.
    writeFileSync(`${path}.other`, same);
    renameSync(`${path}.other`, path);
    await serving.stop();
    expect(readFileSync(path, "utf8")).toBe(same);
  });

  it("#2107: an engine started without a control option, as the app's own, opens no channel", async () => {
    const { home } = homes();
    const engine = await startEngine({
      home,
      ownerSecret: randomBytes(48).toString("base64url"),
      agents: agents(),
      env: { ENGINE_TEST: "yes" },
    });
    onTestFinished(() => engine.close());
    expect(readdirSync(home).filter((name) => name.startsWith("control"))).toEqual([]);
  });
});

describe("the control file", () => {
  it("#2107: reads only what an engine writes", () => {
    const key = randomBytes(32);
    const text = controlFileText({ port: 4791, key });
    expect(parseControlFile(text)).toEqual({ port: 4791, key });
    for (const bad of [
      text.slice(0, -1),
      text.replace("4791", "0"),
      text.replace("4791", "65536"),
      text.replace('"v":1', '"v":2'),
      text.replace("}", ',"more":1}'),
      controlFileText({ port: 4791, key: randomBytes(16) }),
      text.replace(key.toString("base64url"), `${key.toString("base64url")}=`),
      "[]\n",
      "null\n",
    ]) {
      expect(parseControlFile(bad), bad).toBeUndefined();
    }
  });
});

/**
 * Reads the control file, then makes a file in the home and one in a folder open to everyone, with
 * the write-restricted token that Codex's `unelevated` sandbox gives its commands: the person's own,
 * whose writes must also be allowed to Everyone or to a SID of the sandbox's own
 * (`create_token_with_caps_from` in its `token.rs`; the sign-in's SID, there too, is on no home's list).
 */
const RESTRICTED = `param($Home_, $Shared)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class Restricted {
  [StructLayout(LayoutKind.Sequential)]
  struct Entry { public IntPtr Sid; public uint Attributes; }
  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disabled, IntPtr disable,
    uint deleted, IntPtr delete, uint restricted, Entry[] restrict, out IntPtr made);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool ImpersonateLoggedOnUser(IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool RevertToSelf();
  static void Check(bool done) { if (!done) throw new Win32Exception(); }
  static string Try(Action what) {
    try { what(); return "done"; } catch (Exception error) { return error.GetType().Name; }
  }
  public static string[] Run(string control, string home, string shared) {
    string[] names = { "S-1-5-21-111-222-333-444", "S-1-1-0" };
    Entry[] entries = new Entry[names.Length];
    for (int i = 0; i < names.Length; i++) {
      SecurityIdentifier sid = new SecurityIdentifier(names[i]);
      byte[] bytes = new byte[sid.BinaryLength];
      sid.GetBinaryForm(bytes, 0);
      entries[i].Sid = Marshal.AllocHGlobal(bytes.Length);
      Marshal.Copy(bytes, 0, entries[i].Sid, bytes.Length);
      // Windows PowerShell's compiler warns of a field never set, and Add-Type fails on a warning.
      entries[i].Attributes = 0;
    }
    IntPtr own, made;
    Check(OpenProcessToken(GetCurrentProcess(), 0xF01FF, out own));
    // DISABLE_MAX_PRIVILEGE, LUA_TOKEN and WRITE_RESTRICTED.
    Check(CreateRestrictedToken(own, 0x1 | 0x4 | 0x8, 0, IntPtr.Zero, 0, IntPtr.Zero,
      (uint)entries.Length, entries, out made));
    Check(ImpersonateLoggedOnUser(made));
    try {
      return new string[] {
        "read: " + Try(delegate { File.ReadAllText(control); }),
        "home: " + Try(delegate { File.Create(home).Dispose(); }),
        "shared: " + Try(delegate { File.Create(shared).Dispose(); })
      };
    } finally { RevertToSelf(); }
  }
}
'@
[Restricted]::Run((Join-Path $Home_ 'control.json'), (Join-Path $Home_ 'control.proof-test'), (Join-Path $Shared 'made'))
`;

// On a real Windows disk, with real access lists and shells. Each home is a temporary folder of the
// test's.
describe.runIf(WINDOWS)("serve and its home check on a real Windows disk", () => {
  /** A folder of the test's own, under the runner's temporary folder. */
  const scratch = () => tempDir("home-windows-");
  /** Whom the entry names, by SID, on what is at `path`; `inherited`: whether any came from above. */
  const listOf = async (path: string) => {
    const facts = parseHomeFacts(
      await readHomeFacts([path], win32.parse(path).root, -1, false),
      1,
    )!;
    const { owner, aces } = facts.items[0] as {
      owner: string;
      aces: { sid: string; flags: number }[];
    };
    return {
      me: facts.me,
      owner,
      sids: aces.map((entry) => entry.sid),
      inherited: aces.some((entry) => (entry.flags & 0x10) !== 0),
    };
  };
  /** Lets every account in Users have `rights` on `path` and all in it, as `icacls` writes them. */
  const open = (path: string, rights: string) =>
    execFileSync("icacls", [path, "/grant", `*S-1-5-32-545:(OI)(CI)${rights}`], {
      stdio: "ignore",
    });

  it("#2107: serve makes a missing home private to this account, and its control file takes that", async () => {
    const home = win32.join(scratch(), "home");
    expect(await checkWindowsHome(home, "serve")).toEqual({ home, found: "ready" });
    // One entry, this account's, and none from above.
    const list = await listOf(home);
    expect(list).toEqual({ me: list.me, owner: list.me, sids: [list.me], inherited: false });
    const personHome = scratch();
    const serving = await serveWindows(personHome, home, checkWindowsHome);
    expect((await listOf(win32.join(home, CONTROL_FILE))).sids).toEqual([list.me]);
    expect(await status(personHome, home, checkWindowsHome)).toContain(
      `listens on 127.0.0.1:${serving.engine.port}.`,
    );
    expect(
      codeOf(
        await command(runPair, personHome, ["--home", home, "--host", HOST], checkWindowsHome),
      ),
    ).not.toBe("");
  }, 180_000);

  it("#2107: the default home stays private once every folder in the profile is opened to other accounts", async () => {
    const profile = scratch();
    const home = defaultServeHome(profile, "win32");
    const direct = win32.join(profile, ".clawtrate-engine");
    mkdirSync(win32.join(profile, "AppData", "Local"), { recursive: true });
    for (const each of [home, direct]) {
      expect(await checkWindowsHome(each, "serve")).toEqual({ home: each, found: "ready" });
    }
    // As Codex's sandbox does for its own accounts, here for Users.
    for (const name of readdirSync(profile)) open(win32.join(profile, name), "RX");
    for (const use of ["serve", "reach"] as const) {
      expect(await checkWindowsHome(home, use)).toEqual({ home, found: "ready" });
      await expect(checkWindowsHome(direct, use)).rejects.toThrow(
        `Another account on this computer can open ${direct}.`,
      );
    }
  }, 180_000);

  it("#2107: refuses a home other accounts can write to, and a junction on the way", async () => {
    const root = scratch();
    const shared = win32.join(root, "shared");
    mkdirSync(shared);
    // Users may change what is in it, as a folder made for everyone at a drive's root may.
    open(shared, "M");
    await expect(checkWindowsHome(shared, "serve")).rejects.toThrow(
      "Another account on this computer can open",
    );
    const target = win32.join(root, "target");
    mkdirSync(target);
    const junction = win32.join(root, "junction");
    symlinkSync(target, junction, "junction");
    await expect(checkWindowsHome(win32.join(junction, "home"), "serve")).rejects.toThrow(
      "is a link or a junction; the engine reads nothing through one.",
    );
    expect(existsSync(win32.join(target, "home"))).toBe(false);
  }, 120_000);

  it("#2107: refuses a home holding a secret, or a copy of the record, moved in from a folder others can open", async () => {
    const root = scratch();
    const home = win32.join(root, "home");
    await checkWindowsHome(home, "serve");
    const shared = win32.join(root, "shared");
    mkdirSync(shared);
    open(shared, "RX");
    for (const name of [
      "chat-service.key",
      "record.before-schema-3.until-20261225T000000.000Z.sqlite",
      ".record-copy-id-0123456789ab",
    ]) {
      // Made in the home it takes the home's list, and passes.
      writeFileSync(win32.join(home, name), "x");
      expect(await checkWindowsHome(home, "serve"), name).toEqual({ home, found: "ready" });
      rmSync(win32.join(home, name));
      // A move on one disk keeps the list the file had.
      writeFileSync(win32.join(shared, name), "x");
      renameSync(win32.join(shared, name), win32.join(home, name));
      await expect(checkWindowsHome(home, "serve"), name).rejects.toThrow(
        `Another account on this computer can open ${win32.join(home, name)}.`,
      );
      rmSync(win32.join(home, name));
    }
  }, 180_000);

  it("#2107: takes a home whose record has a second name, as a restore cut short leaves it", async () => {
    const home = win32.join(scratch(), "home");
    await checkWindowsHome(home, "serve");
    writeFileSync(win32.join(home, "record.sqlite"), "x");
    linkSync(win32.join(home, "record.sqlite"), win32.join(home, "record.second"));
    expect(await checkWindowsHome(home, "serve")).toEqual({ home, found: "ready" });
  }, 120_000);

  it("#2107: a program that may write nothing of the person's reads the key, and can make no file in the home", async () => {
    const home = win32.join(scratch(), "home");
    await serveWindows(scratch(), home, checkWindowsHome);
    const shared = win32.join(scratch(), "shared");
    mkdirSync(shared);
    execFileSync("icacls", [shared, "/grant", "*S-1-1-0:(OI)(CI)M"], { stdio: "ignore" });
    const script = win32.join(scratch(), "restricted.ps1");
    writeFileSync(script, RESTRICTED);
    const said = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        home,
        shared,
      ],
      { encoding: "utf8" },
    );
    // The folder open to everyone shows that the refusal in the home is the token's.
    expect(said.trim().split(/\r?\n/)).toEqual([
      "read: done",
      "home: UnauthorizedAccessException",
      "shared: done",
    ]);
    expect(proofsIn(home)).toEqual([]);
  }, 180_000);

  it("#2107: refuses a home on a drive subst made for a folder, and makes nothing in it", async () => {
    const root = scratch();
    // A letter no drive has: `subst` refuses one that is taken.
    const letter = [..."ZYXWVUTSRQPONMLKJIHG"].find((each) => !existsSync(`${each}:\\`))!;
    execFileSync("subst", [`${letter}:`, root]);
    onTestFinished(() => void execFileSync("subst", [`${letter}:`, "/D"]));
    // Setup: the drive leads to the folder.
    writeFileSync(win32.join(root, "seen"), "");
    expect(existsSync(`${letter}:\\seen`)).toBe(true);
    for (const use of ["serve", "reach"] as const) {
      await expect(checkWindowsHome(`${letter}:\\home`, use)).rejects.toThrow(
        "is on a drive that stands for a folder. Give its full path on the original drive.",
      );
    }
    expect(readdirSync(root)).toEqual(["seen"]);
  }, 120_000);

  it("#2107: cmd.exe and Windows PowerShell read a printed home back as it is", () => {
    const script = win32.join(scratch(), "words.cjs");
    writeFileSync(
      script,
      "process.stdout.write(Buffer.from(JSON.stringify(process.argv.slice(2))).toString('base64'))",
    );
    for (const home of [
      "C:\\engine",
      "D:\\my engine",
      "C:\\it's (one) & two; ^three, #four @five !six =seven",
      "C:\\\u2018gr\u00fc\u00dfe\u2019 {x}\\~",
    ]) {
      const line = `"${process.execPath}" "${script}" pair --home ${windowsWord(home)}`;
      const shells = {
        "cmd.exe": spawnSync("cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
          encoding: "utf8",
          windowsVerbatimArguments: true,
        }),
        "powershell.exe": spawnSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            // A quoted program needs `&` there; a person types `clawtrate-engine` bare.
            Buffer.from(`& ${line}`, "utf16le").toString("base64"),
          ],
          { encoding: "utf8" },
        ),
      };
      for (const [name, ran] of Object.entries(shells)) {
        const words = JSON.parse(Buffer.from(ran.stdout, "base64").toString("utf8") || "null");
        expect(words, `${name}: ${home}: ${ran.stderr}`).toEqual(["pair", "--home", home]);
      }
    }
  }, 120_000);
});
