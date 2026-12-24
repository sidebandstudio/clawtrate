// The tunnel on Windows, with real processes: Tailscale's command line found only at its
// installer's full path, run there with no shell and within its time and output bounds, and the
// engine's entry added and removed through it. Tailscale is the stand-in in
// `tailscale-stand-in.ts`, in a Program Files folder of the test's own; nothing here reaches the
// computer's own Tailscale. Skipped elsewhere: the windows job in ci.yml runs it.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ENGINE_PROTOCOL,
  startEngine,
  tailscaleStarter,
  TUNNEL_ADD_WAIT_MS,
  TUNNEL_COMMAND_MS,
  TUNNEL_OFF_LOOK_MS,
  TUNNEL_RECORD,
} from "../src/index.ts";
import { createTunnel, readTunnelRecord, windowsTailscale } from "../src/tunnel/tunnel.ts";
import { connect, freePort, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";
import {
  otherEntry,
  running,
  TAILSCALE_MARKER,
  TAILSCALE_NAME,
  windowsTailscaleStandIn,
  type StandInState,
} from "./tailscale-stand-in.ts";

const NAME = TAILSCALE_NAME;
const DEVICE_SCOPES = ["read", "operate", "manage"];

/**
 * A folder of the test's own by its real path: a junction on the way to the temporary folder, as
 * some computers have, would make every lookup below refuse for that reason alone.
 */
const folder = (prefix: string) => realpathSync.native(tempDir(prefix));

/** The stand-in in a folder of the test's own, and the starter the engine is given for it. */
function installed(initial: Partial<StandInState> = {}) {
  const stand = windowsTailscaleStandIn(folder("tailscale-"), initial);
  return { stand, starter: tailscaleStarter(stand.env, "win32") };
}

/** The tunnel alone, on a clock the test moves, for an engine listening on `port`. */
function tunnelOn(starter: ReturnType<typeof installed>["starter"], port = 47_123) {
  const clock = manualClock();
  const home = tempDir("tunnel-");
  const tunnel = createTunnel({ starter, home, clock, keepPort: () => {}, released: () => {} });
  tunnel.listening(port);
  onTestFinished(() => tunnel.close());
  const look = async () => {
    const answered = await tunnel.callers["tunnel.look"]!({}, new AbortController().signal);
    if (!("value" in answered)) throw new Error(answered.refused);
    return (answered.value as { tunnel: Record<string, unknown> }).tunnel;
  };
  return { tunnel, clock, home, look };
}

let ids = 0;
async function ask(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `win-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
  }
}

async function engineWith(
  starter: ReturnType<typeof installed>["starter"],
  home = join(tempDir("engine-"), "home"),
) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock: manualClock(),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(home) && { port: await freePort() }),
    tunnel: starter,
  });
  onTestFinished(() => engine.close());
  return { engine, home, me: await owner(engine.port) };
}

async function hello(port: number, frame: Frame, host?: string) {
  const peer = await connect(port, host === undefined ? {} : { host });
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...frame });
  return { peer, frame: await peer.next() };
}

/** Every file under `folder`, for what is written there. */
const files = (folder: string): string[] =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

const changes = (stand: ReturnType<typeof installed>["stand"]) =>
  stand.calls().filter(({ args }) => args[0] === "serve" && args[1] !== "status");

describe.runIf(process.platform === "win32")("Tailscale on Windows", () => {
  describe("the program, found by its full path only", () => {
    it("is tailscale.exe in the 64-bit Program Files folder the environment names", () => {
      const { stand } = installed();
      expect(windowsTailscale(stand.env)).toBe(stand.program);
      // The environment's names, in any case; `ProgramFiles` when `ProgramW6432` is not set.
      expect(windowsTailscale({ PROGRAMW6432: stand.programFiles })).toBe(stand.program);
      expect(windowsTailscale({ ProgramFiles: stand.programFiles })).toBe(stand.program);
    });

    it("is looked for in ProgramW6432 alone when it is set, never in another folder too", () => {
      const { stand } = installed();
      const empty = folder("empty-");
      expect(windowsTailscale({ ProgramW6432: empty, ProgramFiles: stand.programFiles })).toBe(
        undefined,
      );
    });

    it.each<[string, (programFiles: string, root: string) => Record<string, string>]>([
      ["no Program Files folder named", () => ({})],
      ["an empty one", () => ({ ProgramW6432: "" })],
      ["one that is not a full path", () => ({ ProgramW6432: "Program Files" })],
      // Found by the walk below were it taken: the form itself is refused.
      [
        "one not written as Windows writes a full path",
        (given) => ({ ProgramW6432: given.replaceAll("\\", "/") }),
      ],
      ["a share", () => ({ ProgramW6432: "\\\\server\\share\\Program Files" })],
      ["one with no Tailscale in it", (_given, root) => ({ ProgramW6432: root })],
      [
        "tailscale.exe that is a folder",
        (_given, root) => {
          mkdirSync(join(root, "Tailscale", "tailscale.exe"), { recursive: true });
          return { ProgramW6432: root };
        },
      ],
      [
        "a Tailscale folder that is a junction",
        (given, root) => {
          symlinkSync(join(given, "Tailscale"), join(root, "Tailscale"), "junction");
          return { ProgramW6432: root };
        },
      ],
      [
        "a Program Files folder that is a junction",
        (given, root) => {
          symlinkSync(given, join(root, "Program Files"), "junction");
          return { ProgramW6432: join(root, "Program Files") };
        },
      ],
    ])("is not found with %s", (_name, environment) => {
      const { stand } = installed();
      expect(windowsTailscale(environment(stand.programFiles, folder("other-")))).toBe(undefined);
    });

    it("never runs a tailscale.exe on the PATH", async () => {
      // A decoy, as a program put on the PATH would be; it writes down any command it is given.
      const decoy = windowsTailscaleStandIn(folder("decoy-"));
      const { ProgramW6432: _none, ...onPath } = decoy.env;
      const pathOnly = { ...onPath, PATH: join(decoy.programFiles, "Tailscale") };
      const signal = new AbortController().signal;
      expect(await tailscaleStarter(pathOnly, "win32").run(["version"], signal)).toEqual({
        found: false,
      });
      const { stand } = installed();
      const both = { ...stand.env, PATH: pathOnly.PATH };
      expect(await tailscaleStarter(both, "win32").run(["version"], signal)).toMatchObject({
        found: true,
        code: 0,
      });
      expect(decoy.calls()).toEqual([]);
      expect(stand.calls().map(({ args }) => args)).toEqual([["version"]]);
    });
  });

  describe("a look through it", () => {
    it.each<[string, Partial<StandInState> | null, Record<string, unknown>]>([
      ["available", {}, { available: true, on: false }],
      ["not on this computer", null, { available: false, reason: "not-found" }],
      ["not signed in", { backend: "NeedsLogin" }, { available: false, reason: "not-signed-in" }],
      ["not running", { statusCode: 1 }, { available: false, reason: "not-running" }],
      ["without HTTPS", { https: false }, { available: false, reason: "no-https" }],
      ["too old", { version: "1.50.1" }, { available: false, reason: "version" }],
    ])("says Tailscale is %s", async (_name, initial, shown) => {
      const starter =
        initial === null
          ? tailscaleStarter({ ProgramW6432: folder("none-") }, "win32")
          : installed(initial).starter;
      const { look } = tunnelOn(starter);
      expect(await look()).toMatchObject(shown);
    });

    it("ends a command that never ends at its time, and the look is failed", async () => {
      const { stand, starter } = installed({ hang: ["status"] });
      const { clock, look } = tunnelOn(starter);
      const looked = look();
      const hung = await vi.waitFor(
        () => {
          const call = stand.calls().find(({ args }) => args[0] === "status");
          if (call === undefined || !running(call.pid)) throw new Error("not yet");
          return call.pid;
        },
        { timeout: 10_000, interval: 50 },
      );
      clock.advance(TUNNEL_COMMAND_MS);
      expect(await looked).toMatchObject({ available: false, reason: "failed" });
      await vi.waitFor(() => expect(running(hung)).toBe(false), { timeout: 10_000 });
    });

    it("ends a command that prints past its limit, and takes none of it", async () => {
      const { stand, starter } = installed({ flood: ["serve status"] });
      const { look } = tunnelOn(starter);
      expect(await look()).toMatchObject({ available: false, reason: "failed" });
      const flood = stand.calls().find(({ args }) => args[0] === "serve")!;
      await vi.waitFor(() => expect(running(flood.pid)).toBe(false), { timeout: 10_000 });
    });
  });

  describe("the engine's entry, through it", () => {
    it("is added at 443, lets a device in by its host, and is removed exactly", async () => {
      const { stand, starter } = installed();
      const { engine, home, me } = await engineWith(starter);
      const target = `http://127.0.0.1:${engine.port}`;
      // Not answered by the tunnel's host before the entry is there.
      await expect(connect(engine.port, { host: NAME })).rejects.toThrow("403");
      expect(await ask(me, "tunnel.on")).toEqual({ value: { result: "on", host: NAME } });
      expect(stand.read().served.Web).toEqual({
        [`${NAME}:443`]: { Handlers: { "/": { Proxy: target } } },
      });
      const made = await ask(me, "device.code.create");
      expect(made).toMatchObject({ value: { host: NAME } });
      const code = (made.value as { code: string }).code;
      const joined = await hello(engine.port, { pair: { code, name: "Phone" } }, NAME);
      expect(joined.frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
      // The owner never comes in by it.
      const ownerThere = await hello(engine.port, { credential: SECRET }, NAME);
      expect(ownerThere.frame).toEqual({ t: "refused", reason: "credential" });
      expect(await ask(me, "tunnel.off")).toEqual({ value: { result: "off", removed: true } });
      expect(changes(stand).map(({ args }) => args)).toEqual([
        ["serve", "--bg", "--https=443", target],
        ["serve", "--https=443", "--set-path=/", "off"],
      ]);
      expect(stand.read().served).toEqual({ TCP: {}, Web: {} });
      // The device keeps its host while it is paired; revoked, it is let in by it no more.
      const { id, token } = (joined.frame as { device: { id: string; token: string } }).device;
      const again = await hello(engine.port, { credential: token }, NAME);
      expect(again.frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
      expect(await ask(me, "device.revoke", { deviceId: id })).toEqual({ value: null });
      await expect(connect(engine.port, { host: NAME })).rejects.toThrow("403");
      // Nothing Tailscale printed is in a frame or in the engine's home.
      const texts = [...me.texts, ...joined.peer.texts, ...again.peer.texts];
      expect(texts.join("\n")).not.toContain(TAILSCALE_MARKER);
      expect(files(home).filter((path) => readFileSync(path).includes(TAILSCALE_MARKER))).toEqual(
        [],
      );
    });

    it("leaves another program's entry as it was, on and off", async () => {
      const { stand, starter } = installed({ served: otherEntry(443) });
      const { engine, me } = await engineWith(starter);
      expect(await ask(me, "tunnel.on")).toEqual({
        value: { result: "on", host: `${NAME}:8443` },
      });
      expect(await ask(me, "tunnel.off")).toEqual({ value: { result: "off", removed: true } });
      expect(stand.read().served).toEqual(otherEntry(443));
      const target = `http://127.0.0.1:${engine.port}`;
      expect(changes(stand).map(({ args }) => args)).toEqual([
        ["serve", "--bg", "--https=8443", target],
        ["serve", "--https=8443", "--set-path=/", "off"],
      ]);
    });

    it("leaves its entry alone once another program has changed it, and says so", async () => {
      const { stand, starter } = installed();
      const { me } = await engineWith(starter);
      await ask(me, "tunnel.on");
      const replaced = otherEntry(443, "http://127.0.0.1:9");
      stand.change((state) => void (state.served = replaced));
      expect(await ask(me, "tunnel.off")).toEqual({
        value: { result: "off", removed: false, entry: "changed" },
      });
      expect(changes(stand)).toHaveLength(1);
      expect(stand.read().served).toEqual(replaced);
    });

    it("is failed, with nothing served, when Tailscale refuses the add", async () => {
      const { stand, starter } = installed({ refuse: ["serve"] });
      const { me } = await engineWith(starter);
      expect(await ask(me, "tunnel.on")).toEqual({ value: { result: "failed", reason: "failed" } });
      expect(stand.read().served).toEqual({});
    });

    describe("#2112: turned off while its add may still show", () => {
      /** A tunnel whose add hangs and is ended at its time, so Tailscale may still finish it. */
      async function cutAdd() {
        const { stand, starter } = installed({ hang: ["serve"] });
        const made = tunnelOn(starter);
        const press = async (kind: "tunnel.on" | "tunnel.off" | "tunnel.look") => {
          const answered = await made.tunnel.callers[kind]!({}, new AbortController().signal);
          if (!("value" in answered)) throw new Error(answered.refused);
          return answered.value;
        };
        const pressed = press("tunnel.on");
        const add = await vi.waitFor(
          () => {
            const call = changes(stand)[0];
            if (call === undefined || !running(call.pid)) throw new Error("not yet");
            return call;
          },
          { timeout: 10_000, interval: 50 },
        );
        made.clock.advance(TUNNEL_COMMAND_MS);
        expect(await pressed).toEqual({ result: "failed", reason: "failed" });
        await vi.waitFor(() => expect(running(add.pid)).toBe(false), { timeout: 10_000 });
        stand.change((state) => void (state.hang = []));
        const recorded = () => readTunnelRecord(join(made.home, TUNNEL_RECORD));
        return { ...made, stand, press, recorded, add: add.args };
      }

      it("#2112: is pending, never off, and the engine removes its entry once it shows", async () => {
        const { stand, tunnel, clock, press, recorded, add } = await cutAdd();
        expect(await press("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
        expect(tunnel.shell()).toMatchObject({ available: true, on: false, offPending: true });
        expect(recorded()).toMatchObject([{ httpsPort: 443, confirmed: false, off: true }]);
        // Tailscale finishes the add: exactly the entry it was asked for.
        stand.change((state) => void (state.served = otherEntry(443, add.at(-1))));
        clock.advance(TUNNEL_OFF_LOOK_MS);
        await vi.waitFor(() => expect(stand.read().served).toEqual({ TCP: {}, Web: {} }), {
          timeout: 10_000,
        });
        await vi.waitFor(() => expect(recorded()).toEqual([]), { timeout: 10_000 });
        expect(changes(stand).map(({ args }) => args)).toEqual([
          add,
          ["serve", "--https=443", "--set-path=/", "off"],
        ]);
        expect(tunnel.shell()).toMatchObject({ on: false });
        expect(tunnel.shell()).not.toHaveProperty("offPending");
      });

      it("#2112: is pending until its add's wait is over, and leaves another program's entry at its port", async () => {
        const { stand, tunnel, clock, press, recorded } = await cutAdd();
        expect(await press("tunnel.off")).toEqual({ result: "failed", reason: "pending" });
        const replaced = otherEntry(443, "http://127.0.0.1:9");
        stand.change((state) => void (state.served = replaced));
        clock.advance(TUNNEL_OFF_LOOK_MS);
        // A look asked for takes its turn once the engine's own look has ended.
        await press("tunnel.look");
        expect(tunnel.shell()).toMatchObject({ offPending: true });
        // Its wait is over: no longer pending, and nothing more is looked at by itself.
        clock.jump(TUNNEL_ADD_WAIT_MS);
        clock.advance(TUNNEL_OFF_LOOK_MS);
        expect(tunnel.shell()).not.toHaveProperty("offPending");
        const calls = stand.calls().length;
        // One look asked for: its three commands alone, and it forgets the add.
        await press("tunnel.look");
        expect(stand.calls()).toHaveLength(calls + 3);
        expect(recorded()).toEqual([]);
        expect(changes(stand)).toHaveLength(1);
        expect(stand.read().served).toEqual(replaced);
      });
    });

    it("is found again by the engine started next on the same home, which removes it", async () => {
      const { stand, starter } = installed();
      const home = join(tempDir("engine-"), "home");
      const first = await engineWith(starter, home);
      await ask(first.me, "tunnel.on");
      const made = await ask(first.me, "device.code.create");
      const code = (made.value as { code: string }).code;
      const joined = await hello(first.engine.port, { pair: { code, name: "Phone" } }, NAME);
      const { token } = (joined.frame as { device: { token: string } }).device;
      const port = first.engine.port;
      await first.engine.close();
      expect(readTunnelRecord(join(home, TUNNEL_RECORD))).toMatchObject([
        { httpsPort: 443, target: `http://127.0.0.1:${port}`, confirmed: true },
      ]);
      const next = await engineWith(starter, home);
      expect(next.engine.port).toBe(port);
      // The device comes back by the tunnel's host with what it was given.
      const back = await hello(port, { credential: token }, NAME);
      expect(back.frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
      expect(await ask(next.me, "tunnel.off")).toEqual({ value: { result: "off", removed: true } });
      expect(stand.read().served).toEqual({ TCP: {}, Web: {} });
      expect(readTunnelRecord(join(home, TUNNEL_RECORD))).toEqual([]);
    });
  });
});
