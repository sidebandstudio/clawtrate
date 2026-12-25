// `serve`, `pair`, `status` and `sharing off` on Windows (#2107). The channel's cases pass the
// platform in and stand in for the home check, which needs Windows PowerShell, so they run on every
// system. The home check's own judgments run anywhere from the facts Windows would give. The cases
// at the end need a real Windows disk and access lists, and run only there.
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { connect as connectTcp, createServer as createTcpServer, type Socket } from "node:net";
import { join, win32 } from "node:path";
import { Writable } from "node:stream";
import { connect as connectTls, createServer as createTlsServer } from "node:tls";
import { execFileSync } from "node:child_process";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { AgentSetUp } from "../src/agents/setup.ts";
import { CONTROL_DEADLINE_MS, CONTROL_SOCKET, CONTROL_WAIT_MS } from "../src/control.ts";
import {
  CONTROL_FILE,
  CONTROL_FILE_NEW,
  CONTROL_TLS,
  controlFileText,
  parseControlFile,
} from "../src/control-windows.ts";
import {
  checkWindowsHome,
  judgeWindowsHome,
  parseHomeFacts,
  readHomeFacts,
  SERVE_PLACES,
  type HomeFactsReader,
  type HomePlace,
  type WindowsHomeCheck,
} from "../src/home-windows.ts";
import { runPair, runServe, runSharingOff, runStatus } from "../src/serve.ts";
import { startEngine } from "../src/start.ts";
import { freePort } from "./socket.ts";

const HOST = "box.tailnet.example";
const WINDOWS = process.platform === "win32";
/** The identity the engine's client gives: no secret, as only the key proves anything. */
const IDENTITY = "clawtrate-engine control 1";

function agents(): Map<string, AgentAdapter> {
  const scripted = new ScriptedAgent({ turns: [] });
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
async function serveWindows(personHome: string, home: string, check: WindowsHomeCheck) {
  const out = output();
  const stop = new AbortController();
  const serving = await runServe({
    argv: ["--home", home, "--port", String(await freePort())],
    agents: agents(),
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

const status = async (personHome: string, home: string, check: WindowsHomeCheck) => {
  const out = output();
  const argv = ["--home", home];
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

/** Asks the engine on `port` over TLS with `key`, and gives the answer's text, or the error. */
function tlsAsk(port: number, key: Buffer, request: object): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    const socket = connectTls({
      ...CONTROL_TLS,
      host: "127.0.0.1",
      port,
      pskCallback: () => ({ psk: key, identity: IDENTITY }),
      checkServerIdentity: () => undefined,
    });
    socket.on("secureConnect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: Buffer) => (text += String(chunk)));
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(`error: ${error.code}`));
    socket.on("end", () => resolve(text));
  });
}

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
    // Each command checked the home, for reaching it, before it read the control file.
    expect(calls.slice(1).every((call) => call.use === "reach" && call.home === home)).toBe(true);
    expect(calls.length).toBeGreaterThan(4);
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
    // Setup: the bound below is shorter than a status request's own wait, which pair asks first.
    expect(CONTROL_WAIT_MS.status).toBeGreaterThanOrEqual(CONTROL_DEADLINE_MS + 3000);
    for (const [name, taker] of Object.entries(takers)) {
      taker.on("connection", (socket: Socket) =>
        socket.on("data", (chunk: Buffer) => heard.push(chunk)),
      );
      await new Promise<void>((resolve) => taker.listen(0, "127.0.0.1", resolve));
      onTestFinished(() => void taker.close());
      const port = (taker.address() as { port: number }).port;
      // A control file left by the engine, with its real key, now names the taker's port.
      writeFileSync(join(home, CONTROL_FILE), controlFileText({ port, key: real.key }));
      const said = await status(personHome, home, check);
      expect(said, name).toBe(
        `refused: No engine is running in ${home}; start one with: clawtrate-engine serve --home ${home}`,
      );
      const asked = Date.now();
      expect(await command(runPair, personHome, ["--home", home, "--host", HOST], check)).toMatch(
        /^refused: No engine is running in /,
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

  it("#2107: a connection that doesn't prove the key, as a web page's, is never answered or acted on", async () => {
    const { personHome, home } = homes();
    const { check } = homeCheck();
    await serveWindows(personHome, home, check);
    const { port, key } = entryIn(home);
    expect(
      codeOf(await command(runPair, personHome, ["--home", home, "--host", HOST], check)),
    ).not.toBe("");
    // Setup: with the key, a request is answered.
    expect(await tlsAsk(port, key, { request: "status" })).toContain('"sharing":true');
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
    expect(await tlsAsk(port, randomBytes(32), { request: "sharing-off" })).toMatch(/^error: /);
    // A browser's own fetch fails without reading anything.
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    // Sharing is still on: none of them turned it off or made a code.
    const after = await tlsAsk(port, key, { request: "status" });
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
    expect(JSON.parse(await tlsAsk(real.port, real.key, { request: "status" })).sharing).toBe(true);
    const replayed = await rawExchange(real.port, sharingOff);
    expect(replayed.includes('"ok"')).toBe(false);
    expect(JSON.parse(await tlsAsk(real.port, real.key, { request: "status" })).sharing).toBe(true);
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

  it.skipIf(WINDOWS)(
    "#2107: on macOS and Linux serve keeps its control socket, with no home check and no control file",
    async () => {
      const { personHome, home } = homes();
      const { calls, check } = homeCheck();
      const out = output();
      const stop = new AbortController();
      const serving = await runServe({
        argv: ["--home", home, "--port", String(await freePort())],
        agents: agents(),
        env: { ENGINE_TEST: "yes" },
        personHome,
        platform: process.platform,
        checkHome: check,
        setUp: setUp(personHome),
        stdout: out.stream,
        stop: stop.signal,
      });
      onTestFinished(async () => {
        stop.abort();
        await serving.closed;
      });
      expect(existsSync(join(home, CONTROL_SOCKET))).toBe(true);
      expect(existsSync(join(home, CONTROL_FILE))).toBe(false);
      const said = output();
      await runStatus({
        argv: ["--home", home],
        personHome,
        platform: process.platform,
        checkHome: check,
        stdout: said.stream,
      });
      expect(said.text).toContain("listens on 127.0.0.1:");
      expect(calls).toEqual([]);
    },
  );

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

// The home check's judgments, from the facts Windows PowerShell prints.
const ME = "S-1-5-21-1-2-3-1001";
const OTHER = "S-1-5-21-1-2-3-1002";
const USERS = "S-1-5-32-545";
const SYSTEM = "S-1-5-18";
const ADMINS = "S-1-5-32-544";
const FULL = 0x1f01ff;
const READ = 0x1200a9;
/** An entry, inherited by files and folders made inside unless `flags` says otherwise. */
const ace = (sid: string, mask = FULL, flags = 3) => `0,${flags},${mask},${sid}`;
const PRIVATE = [ace(ME), ace(SYSTEM), ace(ADMINS)].join(";");
/** A folder above a home, as a profile's are: others may read and list it. */
const ABOVE = [ace(SYSTEM), ace(ADMINS), ace(ME), ace(USERS, READ)].join(";");

const HOME = "C:\\Users\\person\\.clawtrate-engine";
const ABOVE_PATHS = ["C:\\", "C:\\Users", "C:\\Users\\person"];

/** What the script prints for the paths of `checkWindowsHome`, item by item. */
function factsFor(
  items: (string | ((path: string) => string))[],
  { drive = "3|NTFS", me = ME } = {},
): HomeFactsReader {
  return (paths) =>
    Promise.resolve(
      [
        `me|${me}`,
        `drive|${drive}`,
        ...paths.map((path, at) => {
          const item = items[at] ?? items.at(-1)!;
          return `${at}|${typeof item === "string" ? item : item(path)}`;
        }),
      ].join("\n"),
    );
}

/** A private home with the folders above it as a profile's, and nothing yet inside. */
const usual = (overrides: Record<number, string> = {}): (string | ((p: string) => string))[] => {
  const above = ABOVE_PATHS.map(() => `16|${ME}|${ABOVE}`);
  above[0] = `16|${ADMINS}|${ABOVE}`;
  return [...above, `16|${ME}|${PRIVATE}`, ...SERVE_PLACES.map(() => "missing")].map(
    (item, at) => overrides[at] ?? item,
  );
};

describe("the Windows home check", () => {
  it("#2107: passes a private home on this computer's NTFS disk, with the folders above as a profile's", async () => {
    expect(await checkWindowsHome(HOME, "serve", factsFor(usual()))).toEqual({
      home: HOME,
      found: "ready",
    });
    expect(await checkWindowsHome(HOME, "reach", factsFor(usual()))).toEqual({
      home: HOME,
      found: "ready",
    });
  });

  it("#2107: refuses a home another account can open, saying what to do", async () => {
    const opened = usual({ 3: `16|${ME}|${PRIVATE};${ace(USERS, READ)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(opened))).rejects.toThrow(
      `Another account on this computer can open ${HOME}. Give the engine a home only you can open, or remove the other accounts from its Security tab.`,
    );
    // So is a control file in it that another account could have written, for a command too.
    const control = SERVE_PLACES.findIndex(([name]) => name === CONTROL_FILE) + 4;
    const reachControl = 5;
    const file = `32|${OTHER}|${ace(OTHER)}`;
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ [control]: file }))),
    ).rejects.toThrow("belongs to another account");
    const reach = usual();
    reach[reachControl] = file;
    await expect(checkWindowsHome(HOME, "reach", factsFor(reach))).rejects.toThrow(
      "belongs to another account",
    );
  });

  it("#2107: refuses a home another account can write to, or move from above", async () => {
    const writable = usual({ 3: `16|${ME}|${PRIVATE};${ace(USERS, 0x1301bf)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(writable))).rejects.toThrow(
      "Another account on this computer can open",
    );
    const movable = usual({ 1: `16|${ADMINS}|${ABOVE};${ace(USERS, 0x10000, 0)}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(movable))).rejects.toThrow(
      "Another account on this computer can move or change C:\\Users;",
    );
  });

  it("#2107: refuses a link or a junction on the way to the home or in it", async () => {
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ 2: `1040|${ME}|${ABOVE}` }))),
    ).rejects.toThrow(
      "C:\\Users\\person is a link or a junction; the engine reads nothing through one.",
    );
    const record = SERVE_PLACES.findIndex(([name]) => name === "record.sqlite") + 4;
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual({ [record]: `1056|${ME}|${PRIVATE}` }))),
    ).rejects.toThrow("record.sqlite is a link or a junction");
  });

  it("#2107: refuses a network folder, a removable disk, a subst drive and a disk that isn't NTFS", async () => {
    let asked = 0;
    const counting: HomeFactsReader = (...args) => ((asked += 1), factsFor(usual())(...args));
    for (const share of [
      "\\\\server\\share\\engine",
      "//server/share/engine",
      "\\\\?\\C:\\engine",
    ]) {
      await expect(checkWindowsHome(share, "serve", counting)).rejects.toThrow(
        "is not a folder on this computer's own disk; give the engine a home there.",
      );
    }
    expect(asked).toBe(0);
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "4|" })),
    ).rejects.toThrow("is not a folder on this computer's own disk");
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "2|" })),
    ).rejects.toThrow("is not a folder on this computer's own disk");
    await expect(
      checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: "3|SUBST" })),
    ).rejects.toThrow(
      "is on a drive that stands for a folder. Give its full path on the original drive.",
    );
    for (const format of ["FAT32", "exFAT", "ReFS", ""]) {
      await expect(
        checkWindowsHome(HOME, "serve", factsFor(usual(), { drive: `3|${format}` })),
        format,
      ).rejects.toThrow("is on a disk that isn't NTFS; give the engine a home on an NTFS disk.");
    }
  });

  it("#2107: refuses a home that passes no access list on to what is made in it", async () => {
    const kept = usual({ 3: `16|${ME}|${[ace(ME, FULL, 0), ace(SYSTEM, FULL, 0)].join(";")}` });
    await expect(checkWindowsHome(HOME, "serve", factsFor(kept))).rejects.toThrow(
      "does not pass its access list on to what is made in it",
    );
  });

  it("#2107: makes a missing home only for serve, and judges it again once made", async () => {
    const makes: boolean[] = [];
    const reader: HomeFactsReader = (paths, drive, at, make) => {
      makes.push(make);
      return factsFor(make ? usual() : usual({ 3: "missing" }))(paths, drive, at, make);
    };
    expect(await checkWindowsHome(HOME, "serve", reader)).toEqual({ home: HOME, found: "ready" });
    expect(makes).toEqual([false, true]);
    makes.length = 0;
    expect(await checkWindowsHome(HOME, "reach", reader)).toEqual({ home: HOME, found: "missing" });
    expect(makes).toEqual([false]);
    // Not where another account could first put a link at a missing folder above it.
    const addable = usual({ 1: `16|${ADMINS}|${ABOVE};${ace(USERS, 0x2, 0)}`, 2: "missing" });
    await expect(checkWindowsHome(HOME, "serve", factsFor(addable))).rejects.toThrow(
      "Another account on this computer can add to C:\\Users;",
    );
  });

  it("#2107: refuses what it can't read or understand", async () => {
    await expect(checkWindowsHome(HOME, "serve", factsFor(usual({ 3: "error" })))).rejects.toThrow(
      `The engine could not check who can open ${HOME}.`,
    );
    await expect(
      checkWindowsHome(HOME, "serve", () => Promise.resolve("me|S-1-5-18\n")),
    ).rejects.toThrow(`The engine could not check who can open ${HOME}.`);
    expect(parseHomeFacts("me|S-1-5-18\ndrive|3|NTFS\n0|16|S-1-5-18|0,3,x,S-1-5-18\n", 1)).toBe(
      undefined,
    );
    // An entry without rights or SID is read as one that gives everything to anyone.
    const facts = parseHomeFacts(`me|${ME}\ndrive|3|NTFS\n0|16|${ME}|0,3,,\n`, 1)!;
    const paths: [string, HomePlace][] = [[HOME, "home"]];
    expect(judgeWindowsHome(HOME, paths, facts, "serve")).toEqual({
      refused: expect.stringContaining("Another account on this computer can open"),
    });
  });
});

// On a real Windows disk, with real access lists. Each home is a temporary folder of the test's.
describe.runIf(WINDOWS)("the Windows home check on a real disk", () => {
  /** A folder of the test's own, under the runner's temporary folder. */
  const scratch = () => tempDir("home-windows-");

  it("#2107: serve makes a missing home private to this account, and its control file takes that", async () => {
    const home = win32.join(scratch(), "home");
    const checked = await checkWindowsHome(home, "serve");
    expect(checked).toEqual({ home, found: "ready" });
    const facts = parseHomeFacts(
      await readHomeFacts([home], win32.parse(home).root, -1, false),
      1,
    )!;
    const made = facts.items[0] as { owner: string; aces: { sid: string; flags: number }[] };
    expect(made.owner).toBe(facts.me);
    // One entry, this account's, passed on to all made inside, and none from above.
    expect(made.aces.map((entry) => entry.sid)).toEqual([facts.me]);
    expect(made.aces.every((entry) => (entry.flags & 0x10) === 0)).toBe(true);
    const personHome = scratch();
    const serving = await serveWindows(personHome, home, checkWindowsHome);
    const control = win32.join(home, CONTROL_FILE);
    const file = parseHomeFacts(
      await readHomeFacts([control], win32.parse(home).root, -1, false),
      1,
    )!;
    const entries = (file.items[0] as { aces: { sid: string }[] }).aces;
    expect(entries.map((entry) => entry.sid)).toEqual([facts.me]);
    expect(await status(personHome, home, checkWindowsHome)).toContain(
      `listens on 127.0.0.1:${serving.engine.port}.`,
    );
  }, 120_000);

  it("#2107: refuses a home other accounts can write to, and a junction on the way", async () => {
    const root = scratch();
    const shared = win32.join(root, "shared");
    mkdirSync(shared);
    // Users may change what is in it, as a folder made for everyone at a drive's root may.
    execFileSync("icacls", [shared, "/grant", "*S-1-5-32-545:(OI)(CI)M"], { stdio: "ignore" });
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
});
