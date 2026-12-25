// The tunnel: a look at Tailscale, an entry added for the engine's port and removed again, and the
// port kept between starts. Tailscale is always a stand-in here, written from its documentation.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  CALL_SCOPES,
  ENGINE_PROTOCOL,
  PortTakenError,
  realEngineOptions,
  startEngine,
  TUNNEL_ADD_WAIT_MS,
  TUNNEL_COMMAND_MS,
  TUNNEL_HOST_FRESH_MS,
  TUNNEL_LOOK_AGAIN_MS,
  TUNNEL_OFF_LOOK_MS,
  TUNNEL_RECORD,
  type ShellTunnel,
  type TunnelRun,
  type TunnelStarter,
} from "../src/index.ts";
import { PORT_TAKEN_EXIT } from "../src/bin.ts";
import { createTunnel, readTunnelRecord, TUNNEL_REQUEST_MS } from "../src/tunnel/tunnel.ts";
import {
  connect,
  freePort,
  heldAfter,
  listenOn,
  manualClock,
  owner,
  SECRET,
  type Frame,
  type Peer,
} from "./socket.ts";

/** Printed by every answer of the stand-in: none of it may be found anywhere after. */
const MARKER = "TS_PRINTED_9c41";
const NAME = "box.tailnet.example";

interface Site {
  Handlers: Record<string, Record<string, unknown>>;
}

interface Stand {
  version: string;
  backend: string;
  /** `status --json` exits with this. */
  statusCode: number;
  https: boolean;
  dnsName: string;
  tcp: Record<string, Record<string, unknown>>;
  web: Record<string, Site>;
  found: boolean;
  /** Set to answer a command its own way. */
  answer?: ((args: readonly string[]) => TunnelRun | Promise<TunnelRun> | undefined) | undefined;
  /** Every command given, in order. */
  calls: string[][];
  /** The commands that change what is served. */
  changes(): string[][];
  /** Ports served by another program at the start: never named in a change. */
  foreign: Set<number>;
  starter: TunnelStarter;
}

const isChange = (args: readonly string[]) =>
  args[0] === "serve" && args[1] !== "status" && args.length > 1;

function stand(initial: Partial<Omit<Stand, "calls" | "starter" | "changes">> = {}): Stand {
  const state: Stand = {
    version: "1.80.3",
    backend: "Running",
    statusCode: 0,
    https: true,
    dnsName: `${NAME}.`,
    tcp: {},
    web: {},
    found: true,
    foreign: new Set(),
    ...initial,
    calls: [],
    changes: () => state.calls.filter(isChange),
    starter: {
      platform: "darwin",
      async run(args) {
        state.calls.push([...args]);
        if (!state.found) return { found: false };
        const own = state.answer?.(args);
        if (own !== undefined) return own;
        const printed = (stdout: string, code = 0): TunnelRun => ({ found: true, code, stdout });
        const key = args.join(" ");
        if (key === "version")
          return printed(`${state.version}\n  tailscale commit: ${MARKER}\n  go version: go1.x\n`);
        if (key === "status --json")
          return printed(
            JSON.stringify({
              BackendState: state.backend,
              Note: MARKER,
              Self: {
                DNSName: state.dnsName,
                HostName: MARKER,
                CapMap: state.https ? { https: null, [MARKER]: null } : { funnel: null },
              },
            }),
            state.statusCode,
          );
        if (key === "serve status --json")
          return printed(JSON.stringify({ TCP: state.tcp, Web: state.web, ETag: MARKER }));
        const port = args.find((arg) => arg.startsWith("--https="))?.slice(8) ?? "";
        if (state.foreign.has(Number(port))) throw new Error(`a change named port ${port}`);
        if (args[1] === "--bg") {
          state.tcp[port] = { HTTPS: true };
          state.web[`${NAME}:${port}`] = { Handlers: { "/": { Proxy: args.at(-1)! } } };
          return printed(`Available within your tailnet: ${MARKER}\n`);
        }
        if (args.at(-1) === "off" && args.includes("--set-path=/")) {
          const site = state.web[`${NAME}:${port}`];
          delete site?.Handlers["/"];
          if (site !== undefined && Object.keys(site.Handlers).length === 0) {
            delete state.web[`${NAME}:${port}`];
            delete state.tcp[port];
          }
          return printed("");
        }
        return printed(MARKER, 1);
      },
    },
  };
  for (const port of Object.keys(state.tcp)) state.foreign.add(Number(port));
  return state;
}

/** Another program's entry at `port`. */
const other = (port: number, to = "http://127.0.0.1:8080") => ({
  tcp: { [port]: { HTTPS: true } },
  web: { [`${NAME}:${port}`]: { Handlers: { "/": { Proxy: to } } } },
});

const BIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const ENGINE_PORT = 47_123;
const TARGET = `http://127.0.0.1:${ENGINE_PORT}`;

function tunnelWith(state: Stand, home = tempDir("tunnel-")) {
  const clock = manualClock();
  const keepPort = vi.fn();
  const released = vi.fn();
  const tunnel = createTunnel({ starter: state.starter, home, clock, keepPort, released });
  tunnel.listening(ENGINE_PORT);
  onTestFinished(() => tunnel.close());
  const call = async (kind: "tunnel.on" | "tunnel.off" | "tunnel.look") => {
    const answered = await tunnel.callers[kind]!({}, new AbortController().signal);
    if (!("value" in answered)) throw new Error(answered.refused);
    return answered.value as Record<string, unknown>;
  };
  /** A look, as a client's first follow starts one. */
  const look = async () => {
    const before = state.calls.length;
    tunnel.followed();
    await vi.waitFor(() => expect(state.calls.length).toBeGreaterThan(before));
    await settle();
    return tunnel.shell();
  };
  const recorded = () => readTunnelRecord(join(home, TUNNEL_RECORD));
  return { tunnel, clock, keepPort, released, call, look, home, recorded };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A record in the engine's home, as an earlier engine or something else left it. */
const leave = (
  home: string,
  ...added: {
    httpsPort: number;
    target: string;
    confirmed: boolean;
    writtenAt?: number;
    off?: true;
  }[]
) =>
  writeFileSync(
    join(home, TUNNEL_RECORD),
    JSON.stringify({ added: added.map((each) => ({ writtenAt: 0, ...each })) }),
  );

describe("the look", () => {
  it.each([
    [{ found: false }, "not-found"],
    [{ backend: "NeedsLogin" }, "not-signed-in"],
    [{ backend: "NeedsMachineAuth" }, "not-signed-in"],
    [{ backend: "Stopped" }, "not-running"],
    [{ statusCode: 1 }, "not-running"],
    [{ https: false }, "no-https"],
    [{ dnsName: "" }, "no-https"],
    [{ backend: "Unheard-of" }, "failed"],
  ] as const)("says why it is not available: %o", async (given, reason) => {
    const state = stand(given);
    const { look } = tunnelWith(state);
    expect(await look()).toEqual({
      looking: false,
      working: false,
      available: false,
      reason,
      on: false,
      command: `tailscale serve --bg --https=443 ${TARGET}`,
    });
    expect(state.changes()).toEqual([]);
  });

  it("is not supported on a system it does not look on, and runs nothing there", async () => {
    const state = stand();
    state.starter.platform = "freebsd";
    const { tunnel } = tunnelWith(state);
    tunnel.followed();
    await settle();
    expect(tunnel.shell()).toMatchObject({ available: false, reason: "not-supported" });
    expect(state.calls).toEqual([]);
  });

  it.each(["1.52.0", "1.80.3", "1.94.1", "1.77.0-dev20240920"])(
    "reads version %s's forms",
    async (version) => {
      const state = stand({ version, ...other(443) });
      const { look } = tunnelWith(state);
      expect(await look()).toEqual({
        looking: false,
        working: false,
        available: true,
        on: false,
        command: `tailscale serve --bg --https=8443 ${TARGET}`,
      });
      expect(state.calls).toEqual([
        ["version"],
        ["status", "--json"],
        ["serve", "status", "--json"],
      ]);
    },
  );

  it.each(["1.50.1", "1.38.0", "2.0.0", "", MARKER])(
    "asks nothing more of version %o",
    async (version) => {
      const state = stand({ version });
      const { look } = tunnelWith(state);
      expect(await look()).toMatchObject({ available: false, reason: "version" });
      expect(state.calls).toEqual([["version"]]);
    },
  );

  it("takes a slow answer as failed once its time is up", async () => {
    const state = stand();
    state.answer = (args) => (args[0] === "status" ? new Promise<TunnelRun>(() => {}) : undefined);
    const { tunnel, clock } = tunnelWith(state);
    tunnel.followed();
    await vi.waitFor(() => expect(state.calls).toHaveLength(2));
    clock.advance(TUNNEL_COMMAND_MS);
    await settle();
    expect(tunnel.shell()).toMatchObject({ available: false, reason: "failed" });
  });

  it.each([
    ["status", `{"BackendState":"Running","Self":${MARKER}`],
    ["status", `{"BackendState":"Running","Self":"${MARKER}"}`],
    ["serve", `{"TCP":{"${MARKER}":{}}}`],
    ["serve", `{"TCP":[]} ${MARKER}`],
    ["serve", ""],
  ])("takes a garbled answer to %s as failed", async (command, printed) => {
    const state = stand();
    state.answer = (args) =>
      args[0] === command && args.includes("--json")
        ? { found: true, code: 0, stdout: printed }
        : undefined;
    const { look } = tunnelWith(state);
    expect(await look()).toMatchObject({ available: false, reason: "failed" });
  });

  it("counts every port served as taken, in the foreground too, whatever it points at", async () => {
    const state = stand({ tcp: { 443: { HTTPS: true } }, web: {} });
    state.answer = (args) =>
      args.join(" ") === "serve status --json"
        ? {
            found: true,
            code: 0,
            stdout: JSON.stringify({
              TCP: { 443: { HTTPS: true } },
              Web: {
                [`${NAME}:443`]: { Handlers: { "/": { Proxy: TARGET }, "/x": { Proxy: MARKER } } },
              },
              Foreground: { session: { TCP: { 8443: { HTTPS: true } } } },
            }),
          }
        : undefined;
    const { look, call } = tunnelWith(state);
    // An entry with more than the root proxied is not one this engine could have added.
    expect(await look()).toMatchObject({ available: true, on: false });
    state.foreign.add(443).add(8443);
    expect(await call("tunnel.on")).toMatchObject({ result: "failed" });
    expect(state.changes()).toEqual([["serve", "--bg", "--https=10000", TARGET]]);
  });
});

describe("turning it on", () => {
  it("adds one entry at 443, the record written before and confirmed after", async () => {
    const state = stand();
    const { call, recorded, keepPort, tunnel } = tunnelWith(state);
    const seenAtAdd: unknown[] = [];
    state.answer = (args) => {
      if (isChange(args)) seenAtAdd.push({ record: recorded(), kept: keepPort.mock.calls.length });
      return undefined;
    };
    expect(await call("tunnel.on")).toEqual({ result: "on", host: NAME });
    expect(state.changes()).toEqual([["serve", "--bg", "--https=443", TARGET]]);
    // The port is kept, and the record written, before the add.
    const written = { httpsPort: 443, target: TARGET, writtenAt: 0 };
    expect(seenAtAdd).toEqual([{ record: [{ ...written, confirmed: false }], kept: 1 }]);
    expect(recorded()).toEqual([{ ...written, confirmed: true }]);
    expect(tunnel.shell()).toEqual({
      looking: false,
      working: false,
      available: true,
      on: true,
      host: NAME,
      ours: true,
      command: `tailscale serve --bg --https=443 ${TARGET}`,
    });
    expect(tunnel.host()).toBe(NAME);
  });

  it("takes the next port of the list when 443 serves something", async () => {
    const state = stand(other(443));
    const { call, recorded } = tunnelWith(state);
    expect(await call("tunnel.on")).toEqual({ result: "on", host: `${NAME}:8443` });
    expect(state.changes()).toEqual([["serve", "--bg", "--https=8443", TARGET]]);
    expect(recorded()).toMatchObject([{ httpsPort: 8443, confirmed: true }]);
  });

  it("adds nothing when every port of the list serves something", async () => {
    const tcp = {
      443: { HTTPS: true },
      8443: { TCPForward: "127.0.0.1:22" },
      10000: { HTTPS: true },
    };
    const state = stand({ tcp });
    const { call, recorded, released } = tunnelWith(state);
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "no-port" });
    expect(state.changes()).toEqual([]);
    expect(recorded()).toEqual([]);
    expect(released).toHaveBeenCalled();
  });

  it("answers the same host and changes nothing when already on", async () => {
    const state = stand();
    const { call } = tunnelWith(state);
    await call("tunnel.on");
    expect(await call("tunnel.on")).toEqual({ result: "on", host: NAME });
    expect(state.changes()).toHaveLength(1);
  });

  it("is failed when the entry is not there after, and forgets the add once its wait is over", async () => {
    const state = stand();
    state.answer = (args) =>
      isChange(args) ? { found: true, code: 1, stdout: MARKER } : undefined;
    const { call, recorded, clock, look } = tunnelWith(state);
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "failed" });
    expect(recorded()).toMatchObject([{ httpsPort: 443, confirmed: false }]);
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "pending" });
    clock.advance(TUNNEL_ADD_WAIT_MS);
    await look();
    expect(recorded()).toEqual([]);
    expect(state.changes()).toHaveLength(1);
  });

  it("is failed with the look's reason when Tailscale is not ready", async () => {
    const state = stand({ backend: "NeedsLogin" });
    const { call } = tunnelWith(state);
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "not-signed-in" });
    expect(state.changes()).toEqual([]);
  });
});

describe("a crash between the record and the entry", () => {
  it("forgets a record whose entry was never made, touching nothing", async () => {
    const state = stand(other(8443));
    const home = tempDir("tunnel-");
    leave(home, {
      httpsPort: 443,
      target: TARGET,
      confirmed: false,
      writtenAt: -TUNNEL_ADD_WAIT_MS,
    });
    const { look, recorded } = tunnelWith(state, home);
    expect(await look()).toMatchObject({ available: true, on: false });
    expect(recorded()).toEqual([]);
    expect(state.changes()).toEqual([]);
  });

  it("confirms a record whose entry was made", async () => {
    const state = stand(other(443, TARGET));
    state.foreign.clear();
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: TARGET, confirmed: false });
    const { look, recorded } = tunnelWith(state, home);
    expect(await look()).toMatchObject({ on: true, ours: true, host: NAME });
    expect(recorded()).toEqual([{ httpsPort: 443, target: TARGET, confirmed: true, writtenAt: 0 }]);
    expect(state.changes()).toEqual([]);
  });
});

describe("turning it off", () => {
  it("removes exactly its own entry and forgets it", async () => {
    const state = stand(other(443));
    const { call, recorded, tunnel } = tunnelWith(state);
    await call("tunnel.on");
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: true });
    expect(state.changes()).toEqual([
      ["serve", "--bg", "--https=8443", TARGET],
      ["serve", "--https=8443", "--set-path=/", "off"],
    ]);
    expect(recorded()).toEqual([]);
    expect(state.web).toEqual(other(443).web);
    expect(tunnel.shell()).toMatchObject({ available: true, on: false });
    expect(tunnel.host()).toBeUndefined();
  });

  it.each([
    [
      "changed",
      (state: Stand) => (state.web[`${NAME}:443`]!.Handlers["/"] = { Proxy: "http://127.0.0.1:9" }),
    ],
    ["changed", (state: Stand) => (state.web[`${NAME}:443`]!.Handlers["/api"] = { Proxy: TARGET })],
    [
      "gone",
      (state: Stand) => {
        state.web = {};
        state.tcp = {};
      },
    ],
  ] as const)("leaves an entry %s since alone and says so", async (entry, change) => {
    const state = stand();
    const { call, recorded } = tunnelWith(state);
    await call("tunnel.on");
    change(state);
    state.foreign.add(443);
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: false, entry });
    expect(state.changes()).toHaveLength(1);
    expect(recorded()).toEqual([]);
  });
});

describe("nothing Tailscale prints", () => {
  it("is in a frame, an event, the home or a log", async () => {
    const logged: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args));
    }
    onTestFinished(() => void vi.restoreAllMocks());
    const state = stand(other(443));
    const home = join(tempDir("engine-"), "home");
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      tunnel: state.starter,
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    await shellUntil(peer, (tunnel) => tunnel.available);
    await ask(peer, "tunnel.on");
    // Garbled, then failing, answers.
    state.answer = (args) =>
      args[0] === "status" ? { found: true, code: 0, stdout: `{${MARKER}` } : undefined;
    await ask(peer, "tunnel.off");
    state.answer = (args) =>
      args[0] === "serve" ? { found: true, code: 1, stdout: MARKER } : undefined;
    await ask(peer, "tunnel.on");
    peer.send({ t: "command", id: "c1", kind: "task.create", payload: { title: "after" } });
    await settle();
    await engine.close();
    const files = (folder: string): string[] =>
      readdirSync(folder).flatMap((name) => {
        const path = join(folder, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    expect(state.calls.length).toBeGreaterThan(6);
    expect(peer.texts.join("\n")).not.toContain(MARKER);
    expect(files(home).filter((path) => readFileSync(path).includes(MARKER))).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain(MARKER);
  });
});

let ids = 0;
async function ask(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
  }
}

async function shellUntil(peer: Peer, match: (tunnel: ShellTunnel) => boolean) {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell" && match(frame.tunnel as ShellTunnel)) return frame.tunnel;
  }
}

async function engineWith(state?: Stand, home = join(tempDir("engine-"), "home")) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock: manualClock(),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(home) && { port: await freePort() }),
    ...(state && { tunnel: state.starter }),
  });
  onTestFinished(() => engine.close());
  return { engine, home, me: await owner(engine.port) };
}

async function pairThrough(port: number, code: string, host?: string) {
  const peer = await connect(port, host === undefined ? {} : { host });
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  return { peer, frame: await peer.next() };
}

describe("the tunnel's host", () => {
  it("lets a device in after on, and a code made after carries it", async () => {
    const state = stand();
    const { engine, me } = await engineWith(state);
    const before = await ask(me, "device.code.create");
    expect(before).toMatchObject({ value: { host: null } });
    // Not answered before the entry is there.
    await expect(connect(engine.port, { host: NAME })).rejects.toThrow("403");
    const target = `http://127.0.0.1:${engine.port}`;
    expect(await ask(me, "tunnel.on")).toEqual({ value: { result: "on", host: NAME } });
    expect(state.changes()).toEqual([["serve", "--bg", "--https=443", target]]);
    const made = await ask(me, "device.code.create");
    expect(made).toMatchObject({ value: { host: NAME } });
    const { frame } = await pairThrough(engine.port, (made.value as { code: string }).code, NAME);
    expect(frame).toMatchObject({ t: "welcome", scopes: ["read", "operate", "manage"] });
    // The owner never comes in by it.
    const ownerThere = await connect(engine.port, { host: NAME });
    ownerThere.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await ownerThere.next()).toEqual({ t: "refused", reason: "credential" });
  });

  it("says device.paired to the owner for a code redeemed by it, as by any other way in", async () => {
    const state = stand();
    const { engine, me } = await engineWith(state);
    const watcher = await owner(engine.port);
    watcher.send({ t: "follow", stream: "shell" });
    while ((await watcher.next()).t !== "shell");
    await ask(me, "tunnel.on");
    const made = await ask(me, "device.code.create");
    const { code, codeId } = made.value as { code: string; codeId: string };
    const { frame } = await pairThrough(engine.port, code, NAME);
    const deviceId = (frame as { device: { id: string } }).device.id;
    let notice = await watcher.next();
    while (notice.t !== "device.paired") notice = await watcher.next();
    expect(notice).toEqual({
      t: "device.paired",
      codeId,
      deviceId,
      name: "Phone",
      pairedAt: expect.any(Number),
    });
  });
});

describe("one port between starts", () => {
  it("keeps the port once a tunnel entry exists, and asks for it at the next start", async () => {
    const state = stand();
    const first = await engineWith(state);
    await ask(first.me, "tunnel.on");
    const port = first.engine.port;
    await first.engine.close();
    const second = await engineWith(stand(), first.home);
    expect(second.engine.port).toBe(port);
  });

  it("keeps the port once a device session exists", async () => {
    const first = await engineWith();
    const made = await ask(first.me, "device.code.create");
    await pairThrough(first.engine.port, (made.value as { code: string }).code);
    const port = first.engine.port;
    await first.engine.close();
    const second = await engineWith(undefined, first.home);
    expect(second.engine.port).toBe(port);
  });

  it("fails with one line when the kept port is taken, rather than move", async () => {
    const { home, port } = await heldAfter(async () => {
      const first = await engineWith(stand());
      await ask(first.me, "tunnel.on");
      await first.engine.close();
      return { home: first.home, port: first.engine.port };
    });
    const started = startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
    });
    await expect(started).rejects.toBeInstanceOf(PortTakenError);
    const error = (await started.catch((caught: unknown) => caught)) as Error;
    expect(error.message).toBe(
      `Port ${port} is in use by another program; the engine keeps its port for its devices.`,
    );
    expect(error.message).not.toContain("\n");
  });
});

describe("the switch", () => {
  it("without the starter: no tunnel in the shell, and both calls refused", async () => {
    const { me } = await engineWith();
    me.send({ t: "follow", stream: "shell" });
    const shell = await me.next();
    expect(shell.t).toBe("shell");
    expect(shell).not.toHaveProperty("tunnel");
    for (const kind of ["tunnel.on", "tunnel.off"]) {
      expect(await ask(me, kind)).toEqual({ refused: "This engine does not set up a tunnel." });
    }
  });

  it("is never in the real engine's options", () => {
    expect(realEngineOptions({ PATH: "/bin" })).not.toHaveProperty("tunnel");
  });

  it("lets only the owner turn it on or off: a device with manage is refused both", async () => {
    expect(CALL_SCOPES["tunnel.on"]).toBe("owner");
    expect(CALL_SCOPES["tunnel.off"]).toBe("owner");
    const state = stand();
    const { engine, me } = await engineWith(state);
    const made = await ask(me, "device.code.create", { host: null });
    const { peer } = await pairThrough(engine.port, (made.value as { code: string }).code);
    for (const kind of ["tunnel.on", "tunnel.off"]) {
      expect(await ask(peer, kind)).toEqual({ refused: "not allowed" });
    }
    expect(state.calls).toEqual([]);
  });
});

describe("only what is certainly the engine's own", () => {
  it.each([
    ["a port outside the list", 8080, "http://127.0.0.1:3000"],
    ["the engine's old port", 443, "http://127.0.0.1:47000"],
  ])("never removes an entry for a record naming %s", async (_, httpsPort, to) => {
    const state = stand(other(httpsPort, to));
    const home = tempDir("tunnel-");
    leave(home, { httpsPort, target: to, confirmed: true });
    const { call } = tunnelWith(state, home);
    expect(await call("tunnel.off")).toMatchObject({ result: "off", removed: false });
    expect(state.changes()).toEqual([]);
  });

  it("starts nothing once closed, a press queued behind a look included", async () => {
    const state = stand();
    let running: AbortSignal | undefined;
    const run = state.starter.run;
    state.starter.run = (args, signal) => {
      if (args[0] === "status") running = signal;
      return run(args, signal);
    };
    state.answer = (args) =>
      args[0] === "status" && state.calls.length === 2
        ? new Promise<TunnelRun>(() => {})
        : undefined;
    const { tunnel, home } = tunnelWith(state);
    tunnel.followed();
    await vi.waitFor(() => expect(state.calls).toHaveLength(2));
    const pressed = tunnel.callers["tunnel.on"]!({}, new AbortController().signal);
    tunnel.close();
    // The command under way is ended through the signal it was given.
    expect(running?.aborted).toBe(true);
    expect(await pressed).toEqual({ refused: "The engine is closing." });
    await settle();
    expect(state.calls).toHaveLength(2);
    expect(readdirSync(home)).toEqual([]);
  });

  it("never writes through a link left at the record's temporary path", async () => {
    const state = stand();
    const home = tempDir("tunnel-");
    const elsewhere = join(tempDir("elsewhere-"), "file");
    writeFileSync(elsewhere, "untouched");
    symlinkSync(elsewhere, join(home, `${TUNNEL_RECORD}.new`));
    const { call } = tunnelWith(state, home);
    expect(await call("tunnel.on")).toMatchObject({ result: "on" });
    expect(readFileSync(elsewhere, "utf8")).toBe("untouched");
    expect(lstatSync(join(home, TUNNEL_RECORD)).isFile()).toBe(true);
  });

  it("does not read a record that is a link", async () => {
    const state = stand(other(443, TARGET));
    const home = tempDir("tunnel-");
    const elsewhere = tempDir("elsewhere-");
    leave(elsewhere, { httpsPort: 443, target: TARGET, confirmed: true });
    symlinkSync(join(elsewhere, TUNNEL_RECORD), join(home, TUNNEL_RECORD));
    const { call } = tunnelWith(state, home);
    expect(await call("tunnel.off")).toMatchObject({ result: "off", removed: false });
    expect(state.changes()).toEqual([]);
  });

  it("answers an entry it did not add as not its own, with the command to remove it", async () => {
    const state = stand(other(443, TARGET));
    const { call, look } = tunnelWith(state);
    expect(await look()).toMatchObject({ on: true, ours: false, host: NAME });
    expect(await call("tunnel.off")).toEqual({
      result: "off",
      removed: false,
      entry: "not-ours",
      command: "tailscale serve --https=443 --set-path=/ off",
    });
    expect(state.changes()).toEqual([]);
  });

  it("keeps an add whose outcome is unknown, and turns it off once it shows", async () => {
    const state = stand();
    let finish: (run: TunnelRun) => void = () => {};
    state.answer = (args) =>
      args[1] === "--bg" ? new Promise<TunnelRun>((resolve) => (finish = resolve)) : undefined;
    const { call, clock, tunnel } = tunnelWith(state);
    const pressed = call("tunnel.on");
    await vi.waitFor(() => expect(state.changes()).toHaveLength(1));
    clock.advance(TUNNEL_COMMAND_MS);
    expect(await pressed).toEqual({ result: "failed", reason: "failed" });
    // The entry shows later.
    state.answer = undefined;
    state.tcp["443"] = { HTTPS: true };
    state.web[`${NAME}:443`] = { Handlers: { "/": { Proxy: TARGET } } };
    finish({ found: true, code: 0, stdout: "" });
    clock.advance(60_000);
    expect(await call("tunnel.on")).toEqual({ result: "on", host: NAME });
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: true });
  });
});

describe("#2112: Turn off while the add may still show", () => {
  const AT_443 = ["serve", "--bg", "--https=443", TARGET];
  const OFF_443 = ["serve", "--https=443", "--set-path=/", "off"];

  /** A tunnel whose add was cut at its time, so Tailscale may still finish it. */
  async function cutAdd(state: Stand, home?: string) {
    state.answer = (args) => (args[1] === "--bg" ? new Promise<TunnelRun>(() => {}) : undefined);
    const made = tunnelWith(state, home);
    const pressed = made.call("tunnel.on");
    await vi.waitFor(() => expect(state.changes()).toHaveLength(1));
    made.clock.advance(TUNNEL_COMMAND_MS);
    expect(await pressed).toEqual({ result: "failed", reason: "failed" });
    state.answer = undefined;
    return made;
  }
  /** Tailscale finishes the add. */
  const shows = (state: Stand) => {
    state.tcp["443"] = { HTTPS: true };
    state.web[`${NAME}:443`] = { Handlers: { "/": { Proxy: TARGET } } };
  };
  /** The engine's own looks, `times` of them. */
  const followed = async (clock: ReturnType<typeof manualClock>, times = 1) => {
    for (let each = 0; each < times; each++) {
      clock.advance(TUNNEL_OFF_LOOK_MS);
      await settle();
    }
  };

  it("#2112: is pending, never off, and the add is removed by the engine's own look once it shows", async () => {
    const state = stand();
    const { call, clock, tunnel, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    expect(tunnel.shell()).toMatchObject({ available: true, on: false, offPending: true });
    expect(recorded()).toMatchObject([{ httpsPort: 443, confirmed: false, off: true }]);
    expect(state.changes()).toEqual([AT_443]);
    // Nothing yet: the engine keeps looking.
    await followed(clock, 2);
    expect(state.changes()).toEqual([AT_443]);
    shows(state);
    await followed(clock);
    expect(state.changes()).toEqual([AT_443, OFF_443]);
    expect(state.web).toEqual({});
    expect(recorded()).toEqual([]);
    expect(tunnel.shell()).toMatchObject({ available: true, on: false });
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    expect(tunnel.host()).toBeUndefined();
    // Nothing more is looked at once it is settled.
    const calls = state.calls.length;
    await followed(clock, 3);
    expect(state.calls).toHaveLength(calls);
  });

  it("#2112: is pending until the add's wait is over, then off, with nothing changed", async () => {
    const state = stand();
    const { call, clock, tunnel, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    // Pressed again, it is the same.
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    // The add was written at 0, and cut at its command's time.
    await followed(clock, (TUNNEL_ADD_WAIT_MS - TUNNEL_COMMAND_MS) / TUNNEL_OFF_LOOK_MS - 1);
    expect(tunnel.shell()).toMatchObject({ on: false, offPending: true });
    const calls = state.calls.length;
    const shown = vi.fn();
    tunnel.subscribe(shown);
    // Its wait is over: nothing more is looked at, and the shell is told it is no longer pending.
    await followed(clock, 4);
    expect(state.calls).toHaveLength(calls);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    // The next look forgets the add.
    await call("tunnel.look");
    expect(recorded()).toEqual([]);
    expect(state.changes()).toEqual([AT_443]);
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: false, entry: "none" });
  });

  it.each(["taken away", "pointed elsewhere"])(
    "#2112: never calls its own entry someone else's while Turn off finds it %s by hand",
    async (how) => {
      const state = stand();
      const { call, tunnel } = tunnelWith(state);
      expect(await call("tunnel.on")).toMatchObject({ result: "on" });
      const told: ShellTunnel[] = [];
      tunnel.subscribe(() => told.push(tunnel.shell()));
      delete state.web[`${NAME}:443`];
      delete state.tcp["443"];
      if (how === "pointed elsewhere") Object.assign(state, other(443));
      expect(await call("tunnel.off")).toMatchObject({ result: "off", removed: false });
      expect(told.at(-1)).toMatchObject({ on: false });
      expect(told.filter((each) => "ours" in each && each.ours === false)).toEqual([]);
    },
  );

  it("#2112: tells that it is no longer pending whichever moment of the last look its wait ends in", async () => {
    // Every reading of the clock in that look takes a millisecond, and the wait ends at each in turn.
    for (let left = 2; left <= 12; left++) {
      const { call, clock, tunnel } = await cutAdd(stand());
      expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
      let told = tunnel.shell();
      tunnel.subscribe(() => (told = tunnel.shell()));
      expect(told).toMatchObject({ offPending: true });
      const { now } = clock;
      clock.jump(TUNNEL_ADD_WAIT_MS - left - now());
      clock.now = () => {
        clock.jump(1);
        return now();
      };
      clock.advance(0);
      await settle();
      clock.now = now;
      await followed(clock);
      expect(told, `with ${left} ms left`).not.toHaveProperty("offPending");
    }
  });

  it.each([
    ["another target", { "/": { Proxy: "http://127.0.0.1:9" } }],
    ["more than its root", { "/": { Proxy: TARGET }, "/api": { Proxy: TARGET } }],
  ] as const)("#2112: leaves an entry at its port with %s alone", async (_what, handlers) => {
    const state = stand();
    const { call, clock, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    state.tcp["443"] = { HTTPS: true };
    state.web[`${NAME}:443`] = { Handlers: { ...handlers } };
    state.foreign.add(443);
    await followed(clock, TUNNEL_ADD_WAIT_MS / TUNNEL_OFF_LOOK_MS);
    await call("tunnel.look");
    expect(state.changes()).toEqual([AT_443]);
    expect(state.web[`${NAME}:443`]).toEqual({ Handlers: handlers });
    expect(recorded()).toEqual([]);
  });

  it("#2112: Turn on after it wins: the add that shows then stays on", async () => {
    const state = stand();
    const { call, clock, tunnel, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "pending" });
    expect(recorded()).toEqual([expect.not.objectContaining({ off: true })]);
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    shows(state);
    await followed(clock, 3);
    expect(state.changes()).toEqual([AT_443]);
    expect(await call("tunnel.on")).toEqual({ result: "on", host: NAME });
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
  });

  it("#2112: is kept across a close, and the engine started next removes the add once it shows", async () => {
    const state = stand();
    const home = tempDir("tunnel-");
    const first = await cutAdd(state, home);
    expect(await first.call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    first.tunnel.close();
    shows(state);
    const next = tunnelWith(state, home);
    expect(next.recorded()).toMatchObject([{ off: true }]);
    expect(next.tunnel.shell()).toMatchObject({ on: false, offPending: true });
    await followed(next.clock);
    expect(state.changes()).toEqual([AT_443, OFF_443]);
    expect(next.recorded()).toEqual([]);
  });

  /** Turned off while its add may still show, then closed, and the engine started next on the same
   * home `down` ms later, its clock going on from where the first one stopped. */
  async function restarted(state: Stand, down: number, beforeClose = () => {}) {
    const home = tempDir("tunnel-");
    const first = await cutAdd(state, home);
    expect(await first.call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    expect(first.tunnel.shell()).toMatchObject({ on: false, offPending: true });
    beforeClose();
    first.tunnel.close();
    const next = tunnelWith(state, home);
    next.clock.jump(first.clock.now() + down);
    return next;
  }

  it("#2112: across a restart, an add that shows before it is removed by the engine started next", async () => {
    const state = stand();
    const next = await restarted(state, 20_000, () => shows(state));
    expect(next.tunnel.shell()).toMatchObject({ on: false, offPending: true });
    await followed(next.clock);
    expect(state.changes()).toEqual([AT_443, OFF_443]);
    expect(next.recorded()).toEqual([]);
    expect(next.tunnel.shell()).toMatchObject({ available: true, on: false });
    expect(next.tunnel.shell()).not.toHaveProperty("offPending");
  });

  it("#2112: across a restart, an add that shows after it, inside the add's wait, is removed then", async () => {
    const state = stand();
    const next = await restarted(state, 20_000);
    expect(next.tunnel.shell()).toMatchObject({ on: false, offPending: true });
    await followed(next.clock, 2);
    expect(state.changes()).toEqual([AT_443]);
    expect(next.tunnel.shell()).toMatchObject({ available: true, on: false, offPending: true });
    shows(state);
    await followed(next.clock);
    expect(state.changes()).toEqual([AT_443, OFF_443]);
    expect(next.recorded()).toEqual([]);
    expect(next.tunnel.shell()).not.toHaveProperty("offPending");
  });

  it("#2112: across a restart, an add that shows after the add's wait is left on, for Turn off", async () => {
    const state = stand();
    const next = await restarted(state, 20_000);
    // The add was written at 0: the engine looks until the wait is over, then stops.
    const looks = (TUNNEL_ADD_WAIT_MS - next.clock.now()) / TUNNEL_OFF_LOOK_MS;
    await followed(next.clock, looks - 1);
    expect(next.tunnel.shell()).toMatchObject({ on: false, offPending: true });
    const calls = state.calls.length;
    await followed(next.clock, 3);
    expect(state.calls).toHaveLength(calls);
    expect(next.tunnel.shell()).not.toHaveProperty("offPending");
    shows(state);
    next.clock.advance(TUNNEL_LOOK_AGAIN_MS);
    await next.call("tunnel.look");
    expect(next.tunnel.shell()).toMatchObject({ available: true, on: true, ours: true });
    expect(next.tunnel.shell()).not.toHaveProperty("offPending");
    expect(state.changes()).toEqual([AT_443]);
    expect(await next.call("tunnel.off")).toEqual({ result: "off", removed: true });
  });

  it.each([
    ["past the add's wait", TUNNEL_ADD_WAIT_MS],
    ["for a day", 24 * 60 * 60_000],
  ])(
    "#2112: an engine down %s looks at nothing by itself, and leaves the add on",
    async (_how, down) => {
      // The add showed while the engine was down: on, as the engine's own, and Turn off removes it.
      const state = stand();
      const next = await restarted(state, down, () => shows(state));
      expect(next.tunnel.shell()).not.toHaveProperty("offPending");
      const calls = state.calls.length;
      await followed(next.clock, 3);
      expect(state.calls).toHaveLength(calls);
      await next.call("tunnel.look");
      expect(state.changes()).toEqual([AT_443]);
      expect(next.tunnel.shell()).toMatchObject({ available: true, on: true, ours: true });
      expect(next.recorded()).toEqual([expect.objectContaining({ confirmed: true })]);
      expect(next.recorded()[0]).not.toHaveProperty("off");
      expect(await next.call("tunnel.off")).toEqual({ result: "off", removed: true });

      // Not there at the first look: forgotten, and on, added outside Clawtrate, once it shows.
      const later = stand();
      const after = await restarted(later, down);
      await after.call("tunnel.look");
      expect(after.recorded()).toEqual([]);
      shows(later);
      after.clock.advance(TUNNEL_LOOK_AGAIN_MS);
      await after.call("tunnel.look");
      expect(after.tunnel.shell()).toMatchObject({ available: true, on: true, ours: false });
      expect(later.changes()).toEqual([AT_443]);
    },
  );

  it("#2112: removes nothing when the add's wait passes during the look that finds it", async () => {
    const state = stand();
    const { call, clock, tunnel, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    await followed(clock, 20);
    const served = gateOf<TunnelRun>();
    state.answer = (args) =>
      args.join(" ") === "serve status --json" ? served.promise : undefined;
    shows(state);
    // The look starts inside the wait, 5 s before its end, and what is served is read after it.
    clock.advance(TUNNEL_OFF_LOOK_MS);
    await vi.waitFor(() => expect(state.calls.at(-1)).toEqual(["serve", "status", "--json"]));
    clock.jump(TUNNEL_OFF_LOOK_MS + 1000);
    state.answer = undefined;
    served.resolve(
      await state.starter.run(["serve", "status", "--json"], new AbortController().signal),
    );
    await settle();
    expect(state.changes()).toEqual([AT_443]);
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    expect(recorded()[0]).not.toHaveProperty("off");
  });

  it("#2112: a Turn off written ahead of the engine's clock counts for nothing", async () => {
    const state = stand();
    shows(state);
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: TARGET, confirmed: false, off: true, writtenAt: 60_000 });
    const { tunnel, clock, call, recorded } = tunnelWith(state, home);
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    await followed(clock, 3);
    expect(state.calls).toEqual([]);
    await call("tunnel.look");
    expect(state.changes()).toEqual([]);
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
    expect(recorded()[0]).not.toHaveProperty("off");
  });

  it("#2112: an older engine's record, with the add seen and the Turn off kept, is left on", async () => {
    const state = stand();
    shows(state);
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: TARGET, confirmed: true, off: true });
    const { tunnel, clock, call, recorded } = tunnelWith(state, home);
    clock.jump(TUNNEL_ADD_WAIT_MS);
    await followed(clock, 3);
    expect(state.calls).toEqual([]);
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    await call("tunnel.look");
    expect(state.changes()).toEqual([]);
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
    expect(recorded()[0]).not.toHaveProperty("off");
  });

  it.each([
    ["Tailscale stops", (state: Stand) => void (state.backend = "Stopped")],
    ["Tailscale signs out", (state: Stand) => void (state.backend = "NeedsLogin")],
    ["Tailscale is removed", (state: Stand) => void (state.found = false)],
    [
      "the record can't be written",
      (_state: Stand, home: string) => mkdirSync(join(home, `${TUNNEL_RECORD}.new`)),
    ],
  ])("#2112: stops looking once the add's wait is over when %s", async (_how, then) => {
    const state = stand();
    const { call, clock, tunnel, home } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    then(state, home);
    shows(state);
    // The add was written at 0, and cut at its command's time.
    await followed(clock, (TUNNEL_ADD_WAIT_MS - TUNNEL_COMMAND_MS) / TUNNEL_OFF_LOOK_MS - 1);
    expect(tunnel.shell()).toMatchObject({ offPending: true });
    const calls = state.calls.length;
    await followed(clock, 4);
    expect(state.calls).toHaveLength(calls);
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    expect(state.changes()).toEqual([AT_443]);
  });

  it("#2112: shows it on, for Turn off again, when its remove fails", async () => {
    const state = stand();
    const { call, clock, tunnel, recorded } = await cutAdd(state);
    expect(await call("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
    shows(state);
    state.answer = (args) =>
      args.at(-1) === "off" ? { found: true, code: 1, stdout: MARKER } : undefined;
    await followed(clock);
    expect(state.changes()).toEqual([AT_443, OFF_443]);
    expect(recorded()).toEqual([expect.objectContaining({ confirmed: true })]);
    expect(recorded()[0]).not.toHaveProperty("off");
    expect(tunnel.shell()).toMatchObject({ on: true, ours: true });
    expect(tunnel.shell()).not.toHaveProperty("offPending");
    const calls = state.calls.length;
    await followed(clock, 2);
    expect(state.calls).toHaveLength(calls);
    state.answer = undefined;
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: true });
  });
});

describe("a turn on or off as a whole", () => {
  /** A tunnel whose every command answers `each` ms of its clock after it starts. */
  function slowly(state: Stand, each: number) {
    const clock = manualClock();
    const home = tempDir("tunnel-");
    const starter: TunnelStarter = {
      platform: "darwin",
      run: (args, signal) =>
        new Promise((resolve) => clock.after(each, () => resolve(state.starter.run(args, signal)))),
    };
    const tunnel = createTunnel({ starter, home, clock, keepPort: vi.fn(), released: vi.fn() });
    tunnel.listening(ENGINE_PORT);
    onTestFinished(() => tunnel.close());
    const press = (kind: "tunnel.on" | "tunnel.off", signal = new AbortController().signal) =>
      tunnel.callers[kind]!({}, signal);
    return { tunnel, clock, home, press };
  }

  it("is cut at its limit and says so, and one still waiting for its turn is answered then", async () => {
    const state = stand();
    // Each command well inside its own time; eight of them are not.
    const { clock, home, press } = slowly(state, TUNNEL_COMMAND_MS - 1000);
    const first = press("tunnel.on");
    const second = press("tunnel.on");
    for (let at = 0; at < TUNNEL_REQUEST_MS; at += TUNNEL_COMMAND_MS - 1000) {
      clock.advance(TUNNEL_COMMAND_MS - 1000);
      await settle();
    }
    // The first had run its add: it may yet show, so it stays on record and is pending.
    expect(await first).toEqual({ value: { result: "failed", reason: "pending" } });
    expect(await second).toEqual({ value: { result: "failed", reason: "slow" } });
    const calls = state.calls.length;
    expect(state.changes()).toHaveLength(1);
    expect(readTunnelRecord(join(home, TUNNEL_RECORD))).toMatchObject([{ confirmed: false }]);
    clock.advance(TUNNEL_REQUEST_MS);
    await settle();
    expect(state.calls).toHaveLength(calls);

    // Turned off as slowly, its remove runs and the look after it is cut: slow, since what was
    // removed is not known.
    const off = press("tunnel.off");
    for (let at = 0; at < TUNNEL_REQUEST_MS; at += TUNNEL_COMMAND_MS - 1000) {
      clock.advance(TUNNEL_COMMAND_MS - 1000);
      await settle();
    }
    expect(await off).toEqual({ value: { result: "failed", reason: "slow" } });
    expect(state.changes().at(-1)).toContain("off");
  });

  it("is not done when its caller has gone before its turn came", async () => {
    const state = stand();
    const looked = gateOf<TunnelRun>();
    state.answer = (args) => (args[0] === "status" ? looked.promise : undefined);
    const { tunnel, call } = tunnelWith(state);
    tunnel.followed();
    await vi.waitFor(() => expect(state.calls).toHaveLength(2));
    const caller = new AbortController();
    const pressed = tunnel.callers["tunnel.on"]!({}, caller.signal);
    caller.abort();
    state.answer = undefined;
    looked.resolve(await state.starter.run(["status", "--json"], caller.signal));
    expect(await pressed).toEqual({ refused: "The caller has gone." });
    expect(state.changes()).toEqual([]);
    // Another that stays is done.
    expect(await call("tunnel.on")).toMatchObject({ result: "on" });
  });
});

/** A promise a test settles by hand. */
function gateOf<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("a code for this computer itself", () => {
  it("has no host when asked with host null, with the tunnel on", async () => {
    const { me } = await engineWith(stand());
    await ask(me, "tunnel.on");
    expect(await ask(me, "device.code.create", { host: null })).toMatchObject({
      value: { host: null },
    });
    expect(await ask(me, "device.code.create")).toMatchObject({ value: { host: NAME } });
  });
});

describe("the kept port, once nothing needs it", () => {
  async function startsElsewhere(home: string, port: number) {
    // A test running beside this one may have taken the port as the engine let it go: that program
    // is in the way as well as this one would be.
    const holder = await listenOn(port);
    if (holder !== undefined) onTestFinished(() => void holder.close());
    const engine = await startEngine({ home, ownerSecret: SECRET, agents: new Map(), env: {} });
    onTestFinished(() => engine.close());
    expect(engine.port).not.toBe(port);
  }

  it("is forgotten when the last device is revoked", async () => {
    const first = await engineWith();
    const made = await ask(first.me, "device.code.create");
    const device = await pairThrough(first.engine.port, (made.value as { code: string }).code);
    const { id } = (device.frame as { device: { id: string } }).device;
    expect(await ask(first.me, "device.revoke", { deviceId: id })).toEqual({ value: null });
    await first.engine.close();
    await startsElsewhere(first.home, first.engine.port);
  });

  it("is forgotten when sharing is turned off", async () => {
    const first = await engineWith();
    const made = await ask(first.me, "device.code.create");
    await pairThrough(first.engine.port, (made.value as { code: string }).code);
    expect(await ask(first.me, "sharing.off")).toEqual({ value: null });
    await first.engine.close();
    await startsElsewhere(first.home, first.engine.port);
  });

  it("is forgotten when the tunnel is turned off", async () => {
    const first = await engineWith(stand());
    await ask(first.me, "tunnel.on");
    expect(await ask(first.me, "tunnel.off")).toEqual({ value: { result: "off", removed: true } });
    await first.engine.close();
    await startsElsewhere(first.home, first.engine.port);
  });
});

describe("the engine's port, before the add", () => {
  it("is kept when the add starts, so a close before it is seen starts on it again", async () => {
    const state = stand();
    state.answer = (args) => (args[1] === "--bg" ? new Promise<TunnelRun>(() => {}) : undefined);
    const first = await engineWith(state);
    const add = expect(ask(first.me, "tunnel.on")).rejects.toThrow("The connection closed");
    await vi.waitFor(() => expect(state.changes()).toHaveLength(1));
    await first.engine.close();
    await add;
    // The add finished after all.
    const later = stand(other(443, `http://127.0.0.1:${first.engine.port}`));
    later.foreign.clear();
    const second = await engineWith(later, first.home);
    expect(second.engine.port).toBe(first.engine.port);
    expect(await ask(second.me, "tunnel.on")).toEqual({ value: { result: "on", host: NAME } });
    expect(await ask(second.me, "tunnel.off")).toEqual({ value: { result: "off", removed: true } });
    expect(later.changes()).toEqual([["serve", "--https=443", "--set-path=/", "off"]]);
  });
});

describe("a leftover", () => {
  const OLD = "http://127.0.0.1:47000";

  it("is shown with its command, never removed or replaced, and its port is passed over", async () => {
    const state = stand(other(443, OLD));
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: OLD, confirmed: true });
    const { look, call, recorded } = tunnelWith(state, home);
    expect(await look()).toMatchObject({
      on: false,
      command: `tailscale serve --bg --https=8443 ${TARGET}`,
      leftover: { httpsPort: 443, command: "tailscale serve --https=443 --set-path=/ off" },
    });
    expect(await call("tunnel.on")).toEqual({ result: "on", host: `${NAME}:8443` });
    expect(recorded().map((added) => added.httpsPort)).toEqual([443, 8443]);
    expect(await call("tunnel.off")).toEqual({ result: "off", removed: true });
    expect(state.changes()).toEqual([
      ["serve", "--bg", "--https=8443", TARGET],
      ["serve", "--https=8443", "--set-path=/", "off"],
    ]);
    expect(recorded()).toMatchObject([{ httpsPort: 443, target: OLD }]);
  });

  it("holds its port even when nothing serves there yet", async () => {
    const state = stand();
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: OLD, confirmed: false });
    const { call } = tunnelWith(state, home);
    expect(await call("tunnel.on")).toEqual({ result: "on", host: `${NAME}:8443` });
  });

  it("is forgotten once its port no longer serves its target", async () => {
    const state = stand(other(443, OLD));
    const home = tempDir("tunnel-");
    leave(home, { httpsPort: 443, target: OLD, confirmed: true });
    const { look, recorded, clock, released } = tunnelWith(state, home);
    await look();
    expect(recorded()).toHaveLength(1);
    state.web = {};
    state.tcp = {};
    clock.advance(60_000);
    expect(await look()).not.toHaveProperty("leftover");
    expect(recorded()).toEqual([]);
    expect(released).toHaveBeenCalled();
  });
});

describe("the add itself", () => {
  it("reads what is served right before it, and is failed when the port holds more than its entry after", async () => {
    const state = stand();
    state.answer = (args) => {
      if (args[1] !== "--bg") return undefined;
      // Another program set a path on the same port in that moment.
      state.tcp["443"] = { HTTPS: true };
      state.web[`${NAME}:443`] = {
        Handlers: { "/": { Proxy: args.at(-1)! }, "/other": { Proxy: "http://127.0.0.1:9" } },
      };
      return { found: true, code: 0, stdout: "" };
    };
    const { call } = tunnelWith(state);
    expect(await call("tunnel.on")).toEqual({ result: "failed", reason: "failed" });
    const add = state.calls.findIndex(isChange);
    expect(state.calls[add - 1]).toEqual(["serve", "status", "--json"]);
    expect(state.changes()).toHaveLength(1);
  });
});

describe("what the shell shows while it looks or works", () => {
  it("is looking until the first look ends and while one asked for runs, and working while on runs", async () => {
    const state = stand();
    let hold: () => void = () => {};
    state.answer = (args) =>
      args[0] === "version"
        ? new Promise<TunnelRun>((resolve) => {
            hold = () => resolve({ found: true, code: 0, stdout: "1.80.3\n" });
          })
        : undefined;
    const { tunnel, call, clock } = tunnelWith(state);
    expect(tunnel.shell()).toMatchObject({ looking: true, working: false, available: false });
    expect(tunnel.shell()).not.toHaveProperty("reason");
    const looking = call("tunnel.look");
    await vi.waitFor(() => expect(state.calls).toHaveLength(1));
    expect(tunnel.shell()).toMatchObject({ looking: true });
    hold();
    expect(await looking).toMatchObject({ tunnel: { looking: false, available: true } });
    // Asked again at once: answered as it is, with nothing run.
    expect(await call("tunnel.look")).toMatchObject({ tunnel: { available: true } });
    expect(state.calls).toHaveLength(3);
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    const pressed = call("tunnel.on");
    await vi.waitFor(() => expect(state.calls).toHaveLength(4));
    expect(tunnel.shell()).toMatchObject({ working: true, looking: false });
    state.answer = undefined;
    hold();
    expect(await pressed).toEqual({ result: "on", host: NAME });
    expect(tunnel.shell()).toMatchObject({ working: false, on: true });
  });

  it("looks again before a code carries the host, when the last look is old", async () => {
    const state = stand();
    const clock = manualClock();
    const engine = await startEngine({
      home: join(tempDir("engine-"), "home"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      clock,
      tunnel: state.starter,
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);
    expect(await ask(me, "tunnel.on")).toEqual({ value: { result: "on", host: NAME } });
    expect(await ask(me, "device.code.create")).toMatchObject({ value: { host: NAME } });
    // Removed by hand.
    state.web = {};
    state.tcp = {};
    expect(await ask(me, "device.code.create")).toMatchObject({ value: { host: NAME } });
    clock.advance(TUNNEL_HOST_FRESH_MS);
    expect(await ask(me, "device.code.create")).toMatchObject({ value: { host: null } });
    me.send({ t: "follow", stream: "shell" });
    expect(await me.next()).toMatchObject({ t: "shell", tunnel: { on: false } });
  });

  it("#5015: a device is sent only whether Tailscale is on and available, and the owner all of it", async () => {
    const state = stand();
    const { engine, me } = await engineWith(state);
    const made = await ask(me, "device.code.create");
    const { peer: phone } = await pairThrough(engine.port, (made.value as { code: string }).code);
    const available = (tunnel: ShellTunnel) => tunnel.available;
    const on = (tunnel: ShellTunnel) => tunnel.on;
    phone.send({ t: "follow", stream: "shell" });
    expect(await shellUntil(phone, available)).toEqual({ on: false, available: true });
    expect(await ask(phone, "tunnel.look")).toEqual({
      value: { tunnel: { on: false, available: true } },
    });
    // Turned on while the device is connected.
    me.send({ t: "follow", stream: "shell" });
    await ask(me, "tunnel.on");
    expect(await shellUntil(phone, on)).toEqual({ on: true, available: true });
    expect(await ask(phone, "tunnel.look")).toEqual({
      value: { tunnel: { on: true, available: true } },
    });
    // No shell on the way there said more either.
    const sent = phone.texts.map((text) => JSON.parse(text) as Frame);
    for (const { tunnel } of sent.filter(({ t }) => t === "shell"))
      expect(Object.keys(tunnel as Frame).sort()).toEqual(["available", "on"]);
    expect(phone.texts.join("\n")).not.toContain(NAME);
    const all = {
      looking: false,
      working: false,
      available: true,
      on: true,
      host: NAME,
      ours: true,
      command: `tailscale serve --bg --https=443 http://127.0.0.1:${engine.port}`,
    };
    me.send({ t: "follow", stream: "shell" });
    expect(await shellUntil(me, (tunnel) => tunnel.on && !tunnel.working)).toEqual(all);
    expect(await ask(me, "tunnel.look")).toEqual({ value: { tunnel: all } });
  });

  it("#5015: a device is told by one word that Tailscale isn't available, never why", async () => {
    const lookOf = async (given: Parameters<typeof stand>[0]) => {
      const { engine, me } = await engineWith(stand(given));
      const made = await ask(me, "device.code.create");
      const { peer } = await pairThrough(engine.port, (made.value as { code: string }).code);
      return ask(peer, "tunnel.look");
    };
    const tunnel = { on: false, available: false };
    const known = { value: { tunnel: { ...tunnel, reason: "unavailable" } } };
    expect(await lookOf({ found: false })).toEqual(known);
    expect(await lookOf({ backend: "NeedsLogin" })).toEqual(known);
    // A look that failed doesn't know.
    expect(await lookOf({ backend: "Unheard-of" })).toEqual({ value: { tunnel } });
  });

  it("lets a device look, and refuses it on and off", () => {
    expect(CALL_SCOPES["tunnel.look"]).toBe("read");
  });
});

describe("the engine's own command", () => {
  it("prints one line and exits with its own code when the kept port is taken", async () => {
    const { home, port } = await heldAfter(async () => {
      const first = await engineWith();
      const made = await ask(first.me, "device.code.create");
      await pairThrough(first.engine.port, (made.value as { code: string }).code);
      await first.engine.close();
      return { home: first.home, port: first.engine.port };
    });
    const child = spawn(process.execPath, [BIN, "--home", home, "--secret-fd", "3"], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "" },
    });
    onTestFinished(() => void child.kill());
    (child.stdio[3] as Writable).end(`${SECRET}\n`);
    let stderr = "";
    child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code).toBe(PORT_TAKEN_EXIT);
    expect(stderr).toBe(
      `Port ${port} is in use by another program; the engine keeps its port for its devices.\n`,
    );
  });
});
