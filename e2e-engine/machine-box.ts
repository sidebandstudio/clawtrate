// A machine reached over SSH, made up in the test's own process: a real engine with the scripted
// agent stands in for the one on the box, a socket or pipe in front of it stands in for `ssh -L`, and
// a transport answers the package's commands as a Linux box that goes through every step would.
// Nothing runs `ssh`, and nothing dials anything but that engine's loopback port. As
// apps/desktop/test/machines/engine-box.ts, without Vitest; sockets are Node's own `WebSocket`.
import type { AgentAdapter } from "../packages/agents/src/index.ts";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startEngine, type StartEngineOptions } from "../packages/engine/src/index.ts";
import {
  createEngineClient,
  type EngineClient,
  type EngineSocket,
} from "../packages/engine-client/src/index.ts";
import {
  INSTALL_SCRIPT,
  LOOK_COMMAND,
  PAIR_SCRIPT,
  scriptCommand,
  REMOVE_SCRIPT,
  SERVICE_INSTALL_SCRIPT,
  SERVICE_UNINSTALL_SCRIPT,
  STATUS_SCRIPT,
  TRUE_COMMAND,
  TUNNEL_OFF_SCRIPT,
  TUNNEL_ON_SCRIPT,
  type Answer,
  type Forward,
  type ReleasePackage,
  type Transport,
} from "../packages/machines/src/index.ts";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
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

/** A private socket or named pipe in front of the loopback engine. */
async function socketInFront(dir: string, port: number): Promise<Forward> {
  // Windows accepts '/' as the first separator, keeping the pipe name absolute
  // for the same ws+unix forward the desktop uses.
  const socketPath =
    process.platform === "win32"
      ? "/\\.\\pipe\\clawtrate-test-" + randomUUID()
      : join(mkdtempSync(join(dir, "f-")), "e.sock");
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
  server.listen(socketPath);
  await once(server, "listening");
  const ended = Promise.withResolvers<Answer>();
  let closing: Promise<void> | undefined;
  return {
    state: "forwarded",
    socketPath,
    ended: ended.promise,
    close() {
      return (closing ??= new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => {
          ended.resolve(answer({ code: null }));
          resolve();
        });
      }));
    },
  };
}

/** Use the setup lifetime of startMachine for fixtures that connect without enabling sharing. */
export async function startOwnedEngine(
  options: StartEngineOptions,
  waitForConnection: (owner: EngineClient) => Promise<void>,
) {
  const engine = await startEngine(options);
  let owner: EngineClient | undefined;
  async function close() {
    try {
      owner?.stop();
    } finally {
      await engine.close();
    }
  }

  try {
    owner = createEngineClient({
      credential: options.ownerSecret,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    await owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await waitForConnection(owner);
    return { engine, owner, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

/**
 * The box: its engine in `dir`, and the transport that reaches it. Its install step waits until
 * `install.open()`. `stop` ends every forward, the owner's client and the engine. A removal goes
 * through while `box.removes` is true, lingering left on; otherwise its service won't uninstall.
 * Its engine keeps running either way: only its answers say it is gone, until the next install.
 */
export async function madeUpBox(dir: string) {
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
    [scriptCommand(TUNNEL_OFF_SCRIPT, [])]: "tunnel-off",
    [scriptCommand(SERVICE_UNINSTALL_SCRIPT, [])]: "uninstall",
    [scriptCommand(REMOVE_SCRIPT, [])]: "remove",
  };
  const box = { removes: true };
  let uninstalled = false;
  const installing = scriptCommand(INSTALL_SCRIPT, []);
  const { engine, owner, close } = await startOwnedEngine(
    {
      home: join(dir, "box-home"),
      ownerSecret: SECRET,
      agents: lookingAgents(),
      env: {},
      computer: { host: "box", os: "Ubuntu 24.04", arch: "x64" },
    },
    async (client) => {
      // A write goes only on a connection the engine has let in: wait for its welcome.
      for (const deadline = Date.now() + 20_000; client.state.connection.status !== "connected";) {
        if (Date.now() > deadline) throw new Error("the engine never let its owner in");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  );
  const fronts: Promise<Forward>[] = [];
  let stopped = false;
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
    forward() {
      if (stopped)
        return Promise.resolve({ state: "forward-failed" as const, answer: answer({ code: 1 }) });
      const front = socketInFront(dir, engine.port);
      fronts.push(front);
      return front;
    },
    async settingsText() {
      return [{ path: "/made-up/ssh/config", text: "Host box\n  HostName box.example\n" }];
    },
    async peersText() {
      return null;
    },
  };
  const stop = async () => {
    stopped = true;
    // Wait for every forward, including ones still opening. Their callers see any listen errors.
    await Promise.allSettled(fronts.map(async (front) => (await front).close()));
    await close();
  };
  return { transport, install: { open: () => open() }, stop, box };
}
