// A machine reached over SSH, made up in this process: a real engine with the scripted agent stands
// in for the one on the box, a Unix socket the test makes in front of it stands in for the forward,
// and a fake transport answers the package's commands as the box would. Nothing runs `ssh`, and
// nothing dials anything but that engine's loopback port.
import { ScriptedAgent } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import {
  INSTALL_SCRIPT,
  LOOK_COMMAND,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  REMOVE_SCRIPT,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  SERVICE_UNINSTALL_SCRIPT,
  STATUS_SCRIPT,
  TRUE_COMMAND,
  TUNNEL_OFF_SCRIPT,
  TUNNEL_ON_SCRIPT,
  type Answer,
  type ReleasePackage,
  type Transport,
} from "@clawtrate/machines";
import { connect as dial, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";

const SECRET = "owner-secret-4e2d-9b1c-7a3f-55aa";

export const agents = () =>
  new Map([["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi"] }]] })]]);

export function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

export const stampOf = ({ connection: { gatewayId, target } }: ClawtrateState) => ({
  gatewayId,
  target,
});

/** A Unix socket in front of `port` on loopback, as `ssh -L` holds one; `close` ends it and every connection. */
export async function socketInFront(port: number) {
  const socketPath = join(tempDir("f-"), "e.sock");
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
  let closed: Promise<void> | null = null;
  const close = () =>
    (closed ??= new Promise<void>((resolve) => {
      for (const socket of open) socket.destroy();
      server.close(() => resolve());
    }));
  onTestFinished(close);
  return { socketPath, close };
}

/** The engine on the box, its owner's client there, and the devices it lets in. */
export async function engineBox(
  options: Pick<Parameters<typeof startEngine>[0], "computer" | "update"> = {},
) {
  const home = join(tempDir("box-"), "home");
  const started = (port?: number) =>
    startEngine({
      home,
      ownerSecret: SECRET,
      agents: agents(),
      env: {},
      computer: { host: "box", os: "Ubuntu 24.04", arch: "x64" },
      ...options,
      ...(port === undefined ? {} : { port }),
    });
  let engine = await started();
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  const devices = async () =>
    (await owner.read("devices.list", {})) as { id: string; name: string }[];
  /**
   * The engine goes and starts again on the same home and port, as its own update restarts it: the
   * forward in front of it stays, and a dial meanwhile ends as one to a port nobody listens on.
   * It is back once `away` settles.
   */
  const restart = async (away: Promise<unknown> = Promise.resolve()) => {
    const { port } = engine;
    await engine.close();
    await away;
    engine = await started(port);
  };
  return {
    get engine() {
      return engine;
    },
    owner,
    devices,
    restart,
  };
}

/** A bot on the box, with a task. */
export async function seedBox(owner: EngineClient, name = "Ada") {
  const session = createEngineSession(owner);
  await session.apply({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps the garden.",
    stamp: stampOf(owner.state),
  });
  await until(owner.store, (state) => state.bots.some((bot) => bot.name === name));
  session.dispose();
}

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

/** The script's answer: one `key=length:value` a line. */
const lines = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value.length}:${value}\n`)
    .join("");

/** How the made-up box answers, where it differs from one that goes through. */
export type Say = {
  /** `ssh -G`'s user. */
  user?: string;
  /** `true`'s answer: code 255 and `ssh`'s words make it fail. */
  proof?: Partial<Answer>;
  /** Whether the host is among the known hosts. */
  known?: boolean;
  /** The install script's `result`. */
  install?: string;
  /** `service install`'s answer. */
  service?: Record<string, unknown>;
  /** The engine there doesn't run. */
  stopped?: boolean;
  /** The removal script's lines. */
  remove?: Record<string, string>;
  /** The box is off the network: every `ssh` fails as one that can't connect. */
  down?: boolean;
  /**
   * `pair --tailscale --json`'s answer; by default a code for `PHONE_HOST`. `wait` holds it until an
   * abort; `real` is a code the box's engine made, with its `codeId`, which a phone can redeem; a
   * promise holds the default code until it settles.
   */
  phone?: Partial<Answer> | "wait" | "real" | Promise<void>;
  /** Holds each forward until it settles, as a machine still starting holds the first connection. */
  hold?: Promise<void>;
  /**
   * The call `at` (by default `status`) first asks for Tailscale SSH's check with this page, as the
   * app's transport reads its banner, then waits for `answered`: `approved` goes on, `expired`
   * answers as a call that timed out. An abort ends the wait.
   */
  check?: { link: string; answered: Promise<"approved" | "expired">; at?: string };
};

/** The box's Tailscale address for a phone, and the code its engine makes for one. */
export const PHONE_HOST = ["box", "tail1234", "ts", "net"].join(".");
export const PHONE_CODE = "PHONECODEABCDEFGH234";

const answer = (partial: Partial<Answer> = {}): Answer => ({
  code: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  cut: false,
  ...partial,
});

const json = (value: unknown) => answer({ stdout: `${JSON.stringify(value)}\n` });

/**
 * A transport whose box is `box`, answering as `say` says at each call (a test may change it). It
 * records what ran, by a short name (`true`, `look`, `install`, `service`, `tunnel-on`, `status`,
 * `forward`, `pair`, `phone`, `close`, `tunnel-off`, `uninstall`, `remove`), each code `pair` made, and what
 * the box's engine let in when removal started.
 */
export function boxTransport(box: Awaited<ReturnType<typeof engineBox>>, say: Say = {}) {
  const calls: string[] = [];
  const codes: string[] = [];
  const devicesAtRemoval: { id: string; name: string }[][] = [];
  /** Each forward held: its socket, and how it ends by itself. */
  const forwards: { front: Awaited<ReturnType<typeof socketInFront>>; end(): void }[] = [];
  let uninstalled = false;
  const named: Record<string, string> = {
    [TRUE_COMMAND]: "true",
    [LOOK_COMMAND]: "look",
    [scriptCommand(SERVICE_INSTALL_SCRIPT, [])]: "service",
    [scriptCommand(TUNNEL_ON_SCRIPT, [])]: "tunnel-on",
    [scriptCommand(STATUS_SCRIPT, [])]: "status",
    [scriptCommand(PAIR_SCRIPT, [])]: "pair",
    [scriptCommand(PHONE_PAIR_SCRIPT, [])]: "phone",
    [scriptCommand(TUNNEL_OFF_SCRIPT, [])]: "tunnel-off",
    [scriptCommand(SERVICE_UNINSTALL_SCRIPT, [])]: "uninstall",
    [scriptCommand(REMOVE_SCRIPT, [])]: "remove",
  };
  const installing = scriptCommand(INSTALL_SCRIPT, []);
  /** Each `onCheck` a call was given, as `ssh` could still call it late. */
  const onChecks: ((link: string) => void)[] = [];
  const transport: Transport = {
    async run(_name, command, options) {
      const step = command.startsWith(installing) ? "install" : named[command];
      if (step === undefined) throw new Error(`the box has no answer for ${command}`);
      calls.push(step);
      if (options.onCheck) onChecks.push(options.onCheck);
      if (say.down)
        return answer({ code: 255, stderr: "ssh: connect to host box.example port 22: refused\n" });
      if (say.check && step === (say.check.at ?? "status")) {
        const { link, answered } = say.check;
        const signal = options.signal!;
        options.onCheck?.(link);
        const outcome = await new Promise<"approved" | "expired">((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          void answered.then(resolve);
        });
        if (outcome === "expired") return answer({ code: null, timedOut: true });
      }
      switch (step) {
        case "true":
          return answer(say.proof);
        case "look":
          return answer({
            stdout: lines({
              system: "Linux",
              machine: "x86_64",
              bits: "64",
              uid: "1000",
              user: "sam",
              home: "/srv/sam",
              glibc: "glibc 2.39",
              engine: "no",
            }),
          });
        case "install":
          uninstalled = false;
          return answer({ stdout: lines({ result: say.install ?? "installed" }) });
        case "service":
          return json(say.service ?? { installed: true, running: true, lingering: "on" });
        case "tunnel-on":
          return answer({ code: 1 });
        case "status":
          return json(
            uninstalled || say.stopped
              ? { running: false }
              : {
                  running: true,
                  port: box.engine.port,
                  engineId: box.engine.engineId,
                  version: "1.4.0",
                },
          );
        case "pair": {
          const made = (await box.owner.call("device.code.create", { host: null })) as {
            code: string;
            expiresAt: number;
          };
          codes.push(made.code);
          return json({
            code: made.code,
            expiresAt: new Date(made.expiresAt).toISOString(),
            port: box.engine.port,
            engineId: box.engine.engineId,
          });
        }
        case "phone":
          if (say.phone === "wait")
            return new Promise<Answer>((_, reject) => {
              const signal = options.signal!;
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          if (say.phone instanceof Promise) await say.phone;
          else if (say.phone === "real") {
            const made = (await box.owner.call("device.code.create", { host: null })) as {
              code: string;
              expiresAt: number;
              codeId: string;
            };
            return json({
              code: made.code,
              host: PHONE_HOST,
              expiresAt: new Date(made.expiresAt).toISOString(),
              codeId: made.codeId,
            });
          }
          return say.phone && !(say.phone instanceof Promise)
            ? answer(say.phone)
            : json({
                code: PHONE_CODE,
                host: PHONE_HOST,
                expiresAt: "2026-12-10T12:05:00.000Z",
              });
        case "tunnel-off":
          devicesAtRemoval.push(await box.devices());
          return answer();
        case "uninstall":
          uninstalled = true;
          return json({ installed: false });
        default:
          return answer({ stdout: lines(say.remove ?? { result: "removed" }) });
      }
    },
    async resolve() {
      const user = say.user ?? "sam";
      return answer({
        stdout: `user ${user}\nhostname box.example\nport 22\nuserknownhostsfile ~/.ssh/known_hosts\n`,
      });
    },
    async known() {
      return answer({ code: say.known === false ? 1 : 0 });
    },
    async forward() {
      calls.push("forward");
      if (say.hold) await say.hold;
      if (say.down) return { state: "forward-failed", answer: answer({ code: 255 }) };
      const front = await socketInFront(box.engine.port);
      let end: (answer: Answer) => void = () => {};
      const ended = new Promise<Answer>((resolve) => (end = resolve));
      forwards.push({ front, end: () => end(answer({ code: 255 })) });
      return {
        state: "forwarded",
        socketPath: front.socketPath,
        ended,
        close: async () => {
          calls.push("close");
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
  /** The forward drops on its own, as when the network goes: its socket ends, then `ssh`. */
  const drop = async () => {
    const forward = forwards.at(-1)!;
    await forward.front.close();
    forward.end();
  };
  return { transport, say, calls, codes, devicesAtRemoval, forwards, drop, onChecks };
}
