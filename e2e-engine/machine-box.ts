// A machine reached over SSH, made up in the test's own process: a real engine with the scripted
// agent stands in for the one on the box, a Unix socket in front of it stands in for `ssh -L`, and
// a transport answers the package's commands as a Linux box that goes through every step would.
// Nothing runs `ssh`, and nothing dials anything but that engine's loopback port. As
// apps/desktop/test/machines/engine-box.ts, without Vitest; sockets are Node's own `WebSocket`.
import type { AgentAdapter } from "../packages/agents/src/index.ts";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import { createEngineClient, type EngineSocket } from "../packages/engine-client/src/index.ts";
import {
  INSTALL_SCRIPT,
  LOOK_COMMAND,
  PAIR_SCRIPT,
  scriptCommand,
  CHECKED_PAIR,
  CHECKED_REMOVE,
  REMOVAL_STATUS_SCRIPT,
  SERVICE_INSTALL_SCRIPT,
  CHECKED_UNINSTALL,
  STATUS_SCRIPT,
  TRUE_COMMAND,
  CHECKED_TUNNEL_OFF,
  TUNNEL_ON_SCRIPT,
  type Answer,
  type ReleasePackage,
  type Transport,
} from "../packages/machines/src/index.ts";
import { mkdtempSync } from "node:fs";
import { connect as dial, createServer, type Socket } from "node:net";
import { join } from "node:path";

const SECRET = "owner-secret-e2e-made-up-box-5d1c";

/**
 * The scripted agents, each of which the engine can look at: none is on the computer, so the first
 * run lists each with its Set up.
 */
export function lookingAgents(): Map<string, AgentAdapter> {
  return new Map(
    [...scriptedAgents()].map(([kind, adapter]) => [
      kind,
      { ...adapter, look: async () => ({ found: false as const }) },
    ]),
  );
}

/** The release package the app hands `install`: made up, and never downloaded. */
export const PKG: ReleasePackage = {
  version: "1.4.0",
  files: {
    "linux-x64": {
      url: "https://downloads.example/v1.4.0/engine-linux-x64.tar.gz",
      size: 1000,
      sha256: "a".repeat(64),
    },
  },
};

const answer = (partial: Partial<Answer> = {}): Answer => ({
  code: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  cut: false,
  ...partial,
});

const json = (value: unknown) => answer({ stdout: `${JSON.stringify(value)}\n` });

/** The script's answer: one `key=length:value` a line. */
const lines = (values: Record<string, string>) =>
  answer({
    stdout: Object.entries(values)
      .map(([key, value]) => `${key}=${value.length}:${value}\n`)
      .join(""),
  });

/** A Unix socket in front of `port` on loopback, in a folder of `dir`, as `ssh -L` holds one. */
async function socketInFront(dir: string, port: number) {
  const socketPath = join(mkdtempSync(join(dir, "f-")), "e.sock");
  const open = new Set<Socket>();
  const server = createServer((local) => {
    const remote = dial(port, "127.0.0.1");
    const end = () => {
      local.destroy();
      remote.destroy();
    };
    for (const socket of [local, remote]) {
      open.add(socket);
      socket.on("error", end).on("close", () => {
        open.delete(socket);
        end();
      });
    }
    local.pipe(remote).pipe(local);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      for (const socket of open) socket.destroy();
      server.close(() => resolve());
    });
  return { socketPath, close };
}

/**
 * The box: its engine in `dir`, and the transport that reaches it. Its install step waits until
 * `install.open()`. `owner` is its owner's client there. `stop` ends every forward, the owner's
 * client and the engine. A removal goes
 * through while `box.removes` is true, lingering left on; otherwise its service won't uninstall.
 * Its engine keeps running either way: only its answers say it is gone, until the next install.
 */
export async function madeUpBox(dir: string) {
  const engine = await startEngine({
    home: join(dir, "box-home"),
    remoteTurns: true,
    ownerSecret: SECRET,
    agents: lookingAgents(),
    env: {},
    computer: { host: "box", os: "Ubuntu 24.04", arch: "x64" },
  });
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  // A write goes only on a connection the engine has let in: wait for its welcome.
  for (const deadline = Date.now() + 20_000; owner.state.connection.status !== "connected";) {
    if (Date.now() > deadline) throw new Error("the engine never let its owner in");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const fronts: { close(): Promise<void> }[] = [];
  // The install waits here until `install.open()`, so a test sees the setup while it runs.
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const named: Record<string, string> = {
    [TRUE_COMMAND]: "true",
    [LOOK_COMMAND]: "look",
    [scriptCommand(SERVICE_INSTALL_SCRIPT, [])]: "service",
    [scriptCommand(TUNNEL_ON_SCRIPT, [])]: "tunnel-on",
    [scriptCommand(STATUS_SCRIPT, [])]: "status",
    [scriptCommand(PAIR_SCRIPT, [])]: "pair",
    [scriptCommand(REMOVAL_STATUS_SCRIPT, [])]: "status",
    [scriptCommand(CHECKED_PAIR, [engine.engineId, "running"])]: "pair",
    [scriptCommand(CHECKED_TUNNEL_OFF, [engine.engineId, "running"])]: "tunnel-off",
    [scriptCommand(CHECKED_UNINSTALL, [engine.engineId, "running"])]: "uninstall",
    [scriptCommand(CHECKED_REMOVE, [engine.engineId, "stopped"])]: "remove",
  };
  const box = { removes: true, beforeUninstall: Promise.resolve() };
  let uninstalled = false;
  const installing = scriptCommand(INSTALL_SCRIPT, []);
  const transport: Transport = {
    async run(_name, command, options) {
      const step = command.startsWith(installing) ? "install" : named[command];
      switch (step) {
        case "true":
          return answer();
        case "look":
          return lines({
            system: "Linux",
            machine: "x86_64",
            bits: "64",
            uid: "1000",
            user: "sam",
            home: "/srv/sam",
            glibc: "glibc 2.39",
            engine: "no",
          });
        case "install":
          uninstalled = false;
          await new Promise<void>((resolve, reject) => {
            void opened.then(resolve);
            options.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
              once: true,
            });
          });
          return lines({ result: "installed" });
        case "service":
          return json({ installed: true, running: true, lingering: "on" });
        case "tunnel-on":
          return answer({ code: 1 });
        case "tunnel-off":
          return answer();
        case "uninstall":
          await box.beforeUninstall;
          if (!box.removes) return answer({ code: 1 });
          uninstalled = true;
          return json({ installed: false });
        case "remove":
          return lines({ user: "sam", linger: "on", result: "removed" });
        case "status":
          if (uninstalled) return json({ running: false });
          return json({
            running: true,
            port: engine.port,
            engineId: engine.engineId,
            version: PKG.version,
          });
        case "pair": {
          const made = (await owner.call("device.code.create", { host: null })) as {
            code: string;
            expiresAt: number;
          };
          return json({
            code: made.code,
            expiresAt: new Date(made.expiresAt).toISOString(),
            port: engine.port,
            engineId: engine.engineId,
          });
        }
        default:
          return answer({ code: 1 });
      }
    },
    async resolve() {
      return answer({
        stdout: "user sam\nhostname box.example\nport 22\nuserknownhostsfile ~/.ssh/known_hosts\n",
      });
    },
    async known() {
      return answer();
    },
    // Its key is among the known ones.
    async newKey() {
      return null;
    },
    async keepKey() {
      return false;
    },
    async forward() {
      const front = await socketInFront(dir, engine.port);
      fronts.push(front);
      let end: (answer: Answer) => void = () => {};
      const ended = new Promise<Answer>((resolve) => (end = resolve));
      return {
        state: "forwarded",
        socketPath: front.socketPath,
        ended,
        close: async () => {
          await front.close();
          end(answer({ code: null }));
        },
      };
    },
    async settingsText() {
      return [{ path: "/made-up/ssh/config", text: "Host box\n  HostName box.example\n" }];
    },
    async peersText() {
      return null;
    },
  };
  const stop = async () => {
    await Promise.all(fronts.map((front) => front.close()));
    owner.stop();
    await engine.close();
  };
  return { transport, install: { open: () => open() }, stop, box, owner };
}
