// A machine reached over SSH, made up in this process: a real engine with the scripted agent stands
// in for the one on the box, a Unix socket the test makes in front of it stands in for the forward,
// and a fake transport answers the package's commands as the box would. Nothing runs `ssh`, and
// nothing dials anything but that engine's loopback port.
import { ScriptedAgent } from "@clawtrate/agents";
import { botMainConversation, type ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { askControlWithin } from "@clawtrate/engine/control";
import type { DeviceSummary } from "@clawtrate/engine/wire";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import {
  ENGINE_KEY_SCRIPT,
  INSTALL_SCRIPT,
  LOOK_COMMAND,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  CHECKED_PAIR,
  CHECKED_REMOVE,
  REMOVAL_STATUS_SCRIPT,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  CHECKED_UNINSTALL,
  STATUS_SCRIPT,
  TRUE_COMMAND,
  UNSETTLED,
  CHECKED_TUNNEL_OFF,
  TUNNEL_ON_SCRIPT,
  UPDATE_BEGUN,
  UPDATE_NOW_SCRIPT,
  UPDATE_SCRIPT,
  type Answer,
  type ReleasePackage,
  type Transport,
} from "@clawtrate/machines";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { connect as dial, createServer, Server, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as later } from "node:timers/promises";
import { onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { saysWhere } from "../../../../test/says-where.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { throughSocket } from "../../src/host/machine-socket.ts";

const SECRET = "owner-secret-4e2d-9b1c-7a3f-55aa";

export const agents = () =>
  new Map([["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi"] }]] })]]);

export function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
) {
  const here = saysWhere();
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      here();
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
  /** The app's end of each. */
  const locals = new Set<Socket>();
  let frozen = false;
  const server = createServer((local) => {
    locals.add(local.on("close", () => locals.delete(local)));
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
    if (frozen) local.pause();
    else local.pipe(remote).pipe(local);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  let closed: Promise<void> | null = null;
  const close = () =>
    (closed ??= new Promise<void>((resolve) => {
      for (const socket of open) socket.destroy();
      server.close(() => resolve());
    }));
  onTestFinished(close);
  /** Nothing passes any more, either way, and nothing is closed: the network is gone. */
  const freeze = () => {
    frozen = true;
    for (const socket of open) socket.unpipe().pause();
  };
  /** Bytes that still reach the app once it is frozen. */
  const arrives = (chunk: Buffer) => {
    for (const local of locals) local.write(chunk);
  };
  /** Its open connections end, and it still takes new ones. */
  const cut = () => {
    for (const socket of open) socket.destroy();
  };
  return { socketPath, close, freeze, arrives, cut };
}

/**
 * The waits of each of `lengths`, which only the test ends: `pass` is one length's time going by,
 * for each of its waits still held. Once a test.
 */
export function heldWaits(...lengths: number[]) {
  const held = new Map<unknown, { ms: number; run: () => void }>();
  const { setTimeout: set, clearTimeout: clear } = globalThis;
  const spies = [
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      after?: number,
      ...args: unknown[]
    ) => {
      if (after === undefined || !lengths.includes(after)) return set(run, after, ...(args as []));
      const timer = set(() => {}, 0);
      held.set(timer, { ms: after, run });
      return timer;
    }) as typeof setTimeout),
    vi.spyOn(globalThis, "clearTimeout").mockImplementation(((timer?: NodeJS.Timeout) => {
      held.delete(timer);
      clear(timer);
    }) as typeof clearTimeout),
  ];
  onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
  return {
    pass(length: number) {
      for (const [timer, { ms, run }] of [...held])
        // Once, as a timer does; one that another's run cleared doesn't go.
        if (ms === length && held.delete(timer)) run();
    },
  };
}

/** `open`, and `told`: once an app on one of its sockets has read that it waits for a yes. */
export function tellsOfWait<Given extends unknown[]>(open: (...given: Given) => EngineSocket) {
  const told = Promise.withResolvers<void>();
  return {
    told: told.promise,
    open(...given: Given) {
      const socket = open(...given);
      (socket as unknown as WebSocket).on("message", (data, isBinary) => {
        // An engine showing its key speaks in bytes.
        if (isBinary) return;
        if ((JSON.parse(String(data)) as { t?: string }).t === "join.waiting") told.resolve();
      });
      return socket;
    },
  };
}

/**
 * `open`, whose sockets, once an app on one waits for a yes, close only after `first`: what `first`
 * does there crosses the app's own close. `stuck`: that close isn't answered, so the socket stays
 * closing, and still reads, until it is let go of again.
 */
export function closesAfter<Given extends unknown[]>(
  open: (...given: Given) => EngineSocket,
  first: () => Promise<void>,
  stuck = false,
) {
  return (...given: Given) => {
    const socket = open(...given);
    const close = socket.close.bind(socket);
    let waits = false;
    (socket as unknown as WebSocket).on("message", (data, isBinary) => {
      // An engine showing its key speaks in bytes.
      if (isBinary) return;
      waits ||= (JSON.parse(String(data)) as { t?: string }).t === "join.waiting";
    });
    socket.close = () => {
      if (!waits) return close();
      waits = false;
      if (stuck) Object.defineProperty(socket, "readyState", { get: () => WebSocket.CLOSING });
      void first().finally(() => stuck || close());
    };
    return socket;
  };
}

/**
 * Sockets by `open` to an engine that shows no key: asked at `/key`, it has no such page. An app that
 * knows none keeps none, so all it writes and sends is what a test does.
 */
export const showingNoKey =
  (open = throughSocket) =>
  (socketPath: string, url: string): EngineSocket =>
    url.endsWith("/key") ? throughSocket(socketPath, `${url}-none`) : open(socketPath, url);

/** An engine's start on an account that is an administrator once `administrator.now` says so. */
export function byAccount() {
  const administrator = { now: false };
  return {
    administrator,
    start: {
      waitForYes: "always",
      administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
      markAdministrator: async () => administrator.now,
      control: { platform: process.platform },
    } as const,
  };
}

/** That engine had a device, which is gone: a device waits there, and nobody may say yes. */
export async function hadDevice(owner: EngineClient, port: number) {
  await answering(owner, port);
  for (const { id } of (await owner.read("devices.list", {})) as { id: string }[])
    await owner.call("device.revoke", { deviceId: id });
}

/** A device connected to `owner`'s engine at `port` that runs on another computer: it may say yes. */
export async function answering(owner: EngineClient, port: number) {
  const { code } = (await owner.call("device.code.create", { host: null })) as { code: string };
  const device = createEngineClient({
    pair: { code, name: "Tablet" },
    onPaired() {},
    here: false,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => device.stop());
  void device.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await until(device.store, (state) => state.connection.status === "connected");
  return {
    /** The answer to the one that waits there, once it does. */
    async says(yes: boolean) {
      const { id } = await until(
        device.store,
        (state) => state.joining?.letIn === true && state.joining.requests[0],
      );
      await device.call("device.join.answer", { requestId: id, yes });
    },
  };
}

/** The server of the hold in place, if any. */
let holding: Server | undefined;

/**
 * `port` on loopback, held by a server of the test's from the moment the server on it closes, so
 * that no test running beside this one takes it meanwhile. The hold ends each connection, as a port
 * held closed does. `held` settles once it holds the port, and fails as its listen does;
 * `giveBack` hands it to the next server that listens on it; `end` lets it go, as the test's own
 * end does. One at a time: each puts back the `Server.prototype` it found.
 */
function holdPort(port: number) {
  if (holding) throw new Error(`Port ${port} can't be held while another port is.`);
  const { close, listen } = Server.prototype as unknown as Record<
    "close" | "listen",
    (this: Server, ...args: unknown[]) => Server
  >;
  const restore = () => Object.assign(Server.prototype, { close, listen });
  const holder = createServer((socket) => socket.destroy());
  // Runs before the box's own teardown, which was registered first.
  onTestFinished(end);
  holding = holder;
  let held: Promise<void> | undefined;
  Object.assign(Server.prototype, {
    close(this: Server, ...args: unknown[]) {
      const at = this.address();
      const result = close.apply(this, args);
      // Taken in the same turn as the close let it go.
      if (typeof at === "object" && at?.port === port && at.address === "127.0.0.1") {
        restore();
        held = new Promise<void>((resolve, reject) => {
          holder.once("error", reject);
          listen.call(holder, port, "127.0.0.1", () => resolve());
        });
      }
      return result;
    },
  });
  return {
    held: () => held ?? Promise.reject(new Error(`Nothing on port ${port} closed.`)),
    giveBack() {
      if (holding !== holder) return;
      Object.assign(Server.prototype, {
        listen(this: Server, ...args: unknown[]) {
          // Let go in the same turn as the next server listens.
          if (args[0] === port && args[1] === "127.0.0.1") end();
          return listen.apply(this, args);
        },
      });
    },
    end,
  };
  function end() {
    if (holding !== holder) return;
    holding = undefined;
    restore();
    if (holder.listening) close.call(holder);
  }
}

/** The engine on the box, its owner's client there, and the devices it lets in. */
export async function engineBox(
  options: Pick<
    Parameters<typeof startEngine>[0],
    | "computer"
    | "update"
    | "waitForYes"
    | "clock"
    | "control"
    | "administratorCommand"
    | "markTerminal"
    | "markAdministrator"
    | "markProgram"
    | "people"
  > & { home?: string; port?: number } = {},
  runs = agents(),
) {
  // Short, for the control socket's path when there is one.
  const home = options.home ?? join(tempDir("box-"), options.control ? "h" : "home");
  const started = (port?: number) =>
    startEngine({
      home,
      ownerSecret: SECRET,
      agents: runs,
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
  const devices = async () => (await owner.read("devices.list", {})) as DeviceSummary[];
  /**
   * The engine goes and starts again on the same home and port, as its own update restarts it: the
   * forward in front of it stays, and a dial meanwhile is ended, as one to an engine that isn't
   * back. It is back once `away` settles, or is done, called while no engine holds the record. The
   * test holds the port in between (`holdPort`). `moves`: it comes back on another port.
   */
  const restart = async (
    away: Promise<unknown> | (() => void) = Promise.resolve(),
    moves = false,
  ) => {
    const { port } = engine;
    const hold = holdPort(port);
    try {
      await engine.close();
      await hold.held();
      // Gone for its owner too: what waits for "connected" next means the engine that comes back.
      await until(owner.store, (state) => state.connection.status !== "connected");
      await (typeof away === "function" ? away() : away);
      hold.giveBack();
      // A free one, while the test still holds its own.
      engine = await started(moves ? 0 : port);
    } finally {
      hold.end();
    }
    if (moves)
      void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws`, engineId: engine.engineId });
  };
  return {
    get engine() {
      return engine;
    },
    home,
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

/**
 * The app's chat with the first bot of the machine in use, whose engine's owner is `owner`: `send`
 * settles as the app's send does, and `received` with how often that engine has the words, once it
 * has them.
 */
export async function chat(
  app: {
    client: { state: ClawtrateState; store: Parameters<typeof until>[0] };
    session(asks: object): Pick<ReturnType<typeof createEngineSession>, "apply" | "dispose">;
  },
  owner: EngineClient,
) {
  const { id } = await until(app.client.store, (state) => state.bots[0]);
  const { key } = botMainConversation(id, app.client.state.tasksByBot[id] ?? []);
  const [mine, theirs] = [app.session({}), createEngineSession(owner)];
  onTestFinished(() => [mine, theirs].forEach((each) => each.dispose()));
  await mine.apply({ type: "openSession", key });
  await theirs.apply({ type: "openSession", key });
  return {
    send: (text: string) =>
      mine.apply({ type: "sendMessage", key, text, attachmentIds: [], mode: "auto" }),
    received: (text: string) =>
      until(owner.store, ({ transcripts }) => {
        const all = transcripts[key]?.items.filter(({ role }) => role === "user") ?? [];
        return all.filter((item) => JSON.stringify(item.blocks).includes(text)).length || false;
      }),
  };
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
  /**
   * The computer's own SSH key, by a word of the test's (`hostKey`): `ssh` lets nothing through
   * until that key, and no other, is among the known ones (`kept`). Without it, it is known.
   */
  shows?: string;
  /** What the computer shows once its key was read: another one answers in its place. */
  thenShows?: string;
  /** Holds the reading of its key until it settles. */
  reading?: Promise<void>;
  /** The known hosts can't be written. */
  unwritable?: boolean;
  /** It is reached through another computer. */
  jump?: boolean;
  /** The engine whose program is there before an Add, as `look` finds it; none without it. */
  there?: { version: string; running?: boolean };
  /** The install script's `result`. */
  install?: string;
  /** `service install`'s answer. */
  service?: Record<string, unknown>;
  /** The engine there doesn't run. */
  stopped?: boolean;
  missingProgram?: boolean;
  missingRecord?: boolean;
  unsettled?: boolean;
  /** Another engine's id, in place of its own, as `status` there says it. */
  engineId?: string;
  /** What the engine's own update there prints as it ends, or that it is cut off; it has begun. */
  update?: Promise<object | "cut">;
  /** The removal script's lines. */
  remove?: Record<string, string>;
  /** The box is off the network: every `ssh` fails as one that can't connect, or in these words. */
  down?: boolean | string;
  /**
   * `pair --tailscale --json`'s answer; by default a code for `PHONE_HOST`. `wait` holds it until an
   * abort; `real` is a code the box's engine made, with its `codeId`, which a phone can redeem, and
   * `door` one it made for its control socket, as `pair` there asks; a promise holds the default
   * code until it settles.
   */
  phone?: Partial<Answer> | "wait" | "real" | "door" | Promise<void>;
  /** The code `pair` makes is one from the box's control socket: its device may wait for a yes. */
  pair?: "door";
  /** The port its engine says it is on, in place of its own: the test dials it by its own. */
  port?: number;
  /** The engine's key, as `pair` says it with a code; an engine from before says none. */
  key?: string | undefined;
  /**
   * `pair --renew-for`: without it, the engine makes a new key, which `pair` says from then on.
   * `cut`: it does, and `ssh` ends before the answer; `held`: it does, and an abort ends the wait
   * for the answer; `refused`: it can't.
   */
  newKey?: "cut" | "held" | "refused";
  /** The owner of the engine that makes the codes `pair` says, in place of the box's own. */
  owner?: EngineClient;
  /** The port each forward leads to, in place of its engine's. */
  leadsTo?: number;
  /** A forward the app ended is gone only once this settles, as when `ssh` is slow to end. */
  endsLate?: Promise<void>;
  /** As on Windows: each forward is dialled by a stream of its own, and nothing is held. */
  streams?: boolean;
  /** How long each such stream signs in before it leads anywhere, with nothing said meanwhile. */
  signInMs?: number;
  /** Holds each forward until it settles, as a machine still starting holds the first connection. */
  hold?: Promise<void>;
  /**
   * The call `at` (by default `status`; `dial`, each dial of a stream) first asks for Tailscale SSH's check with this page, as the
   * app's transport reads its banner, then waits for `answered`: `approved` goes on, `expired`
   * answers as a call that timed out. An abort ends the wait.
   */
  check?: { link: string; answered: Promise<"approved" | "expired">; at?: string };
};

/** A code the engine in `home` made for its control socket, as `pair` there asks. */
export const doorCode = (home: string, host: string | null = null) =>
  askControlWithin(home, { request: "code", host }, process.platform, 5_000);

/** The box's Tailscale address for a phone, and the code its engine makes for one. */
export const PHONE_HOST = ["box", "tail1234", "ts", "net"].join(".");
export const PHONE_CODE = "PHONECODEABCDEFGH234";

/** A made-up key, as a known-hosts line for the box has it, and as a person is shown it. */
export function hostKey(word: string) {
  const blob = Buffer.from(`ssh-ed25519 ${word}`.padEnd(40, "."));
  const print = createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  return {
    line: `box.example ssh-ed25519 ${blob.toString("base64")}`,
    key: { type: "ssh-ed25519", fingerprint: `SHA256:${print}` },
  };
}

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
 * `forward`, `pair`, `phone`, `new-key`, `update` (`--now`), `update-waits`, `close`, `tunnel-off`,
 * `uninstall`, `remove`; `key`, its SSH key read), each code `pair` made, what the box's engine let
 * in when removal started, and the lines in the known hosts (`kept`).
 */
export function boxTransport(box: Awaited<ReturnType<typeof engineBox>>, say: Say = {}) {
  const calls: string[] = [];
  const codes: string[] = [];
  const kept: string[] = [];
  /** `ssh`'s own words for the key shown, when it isn't one it knows. */
  const refusal = () => {
    if (say.shows === undefined || kept.includes(hostKey(say.shows).line)) return null;
    const why =
      kept.length === 0
        ? "No ED25519 host key is known for box.example and you have requested strict checking."
        : "Host key for box.example has changed and you have requested strict checking.";
    return answer({ code: 255, stderr: `${why}\r\nHost key verification failed.\r\n` });
  };
  const devicesAtRemoval: { id: string; name: string }[][] = [];
  /** Each forward held: its socket, and how it ends by itself. */
  const forwards: { front: Awaited<ReturnType<typeof socketInFront>>; end(): void }[] = [];
  /** Each stream dialled, in order. */
  const dials: Socket[] = [];
  onTestFinished(() => dials.forEach((stream) => stream.destroy()));
  let uninstalled = false;
  const named: Record<string, string> = {
    [TRUE_COMMAND]: "true",
    [LOOK_COMMAND]: "look",
    [scriptCommand(SERVICE_INSTALL_SCRIPT, [])]: "service",
    [scriptCommand(TUNNEL_ON_SCRIPT, [])]: "tunnel-on",
    [scriptCommand(STATUS_SCRIPT, [])]: "status",
    [scriptCommand(PAIR_SCRIPT, [])]: "pair",
    [scriptCommand(PHONE_PAIR_SCRIPT, [])]: "phone",
    [scriptCommand(ENGINE_KEY_SCRIPT, [box.engine.engineId])]: "new-key",
    [scriptCommand(REMOVAL_STATUS_SCRIPT, [])]: "status",
    [scriptCommand(CHECKED_PAIR, [box.engine.engineId, "running"])]: "pair",
    [scriptCommand(CHECKED_REMOVE, [box.engine.engineId, "stopped"])]: "remove",
    [scriptCommand(UPDATE_NOW_SCRIPT, [])]: "update",
    [scriptCommand(UPDATE_SCRIPT, [])]: "update-waits",
  };
  for (const state of ["running", "stopped"]) {
    const args = [box.engine.engineId, state];
    named[scriptCommand(CHECKED_TUNNEL_OFF, args)] = "tunnel-off";
    named[scriptCommand(CHECKED_UNINSTALL, args)] = "uninstall";
  }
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
        return answer({
          code: 255,
          stderr:
            typeof say.down === "string"
              ? say.down
              : "ssh: connect to host box.example port 22: refused\n",
        });
      const refused = refusal();
      if (refused) return refused;
      if (say.check && step === (say.check.at ?? "status")) {
        const { link, answered } = say.check;
        const signal = options.signal!;
        const outcome = await new Promise<"approved" | "expired">((resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          // Told once the stop is listened for, as the app's transport does: it may stop the call.
          options.onCheck?.(link);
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
              ...(say.there === undefined
                ? { engine: "no" }
                : {
                    engine: "yes",
                    "engine-version": JSON.stringify({ version: say.there.version }),
                    "engine-status": JSON.stringify({ running: say.there.running }),
                  }),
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
          if (say.missingProgram) return answer({ code: 127 });
          if (say.unsettled && command === scriptCommand(REMOVAL_STATUS_SCRIPT, []))
            return answer({ code: UNSETTLED });
          return json(
            uninstalled || say.stopped
              ? {
                  running: false,
                  ...(command === scriptCommand(REMOVAL_STATUS_SCRIPT, []) &&
                    !say.missingRecord && {
                      engineId: say.engineId ?? box.engine.engineId,
                    }),
                }
              : {
                  running: true,
                  port: say.port ?? box.engine.port,
                  engineId: say.engineId ?? box.engine.engineId,
                  version: "1.4.0",
                },
          );
        case "pair": {
          const made = (await (say.pair === "door"
            ? doorCode(box.home)
            : (say.owner ?? box.owner).call("device.code.create", { host: null }))) as {
            code: string;
            expiresAt: number;
          };
          codes.push(made.code);
          return json({
            code: made.code,
            expiresAt: new Date(made.expiresAt).toISOString(),
            port: say.port ?? box.engine.port,
            engineId: box.engine.engineId,
            ...(say.key !== undefined && { key: say.key }),
          });
        }
        case "new-key": {
          if (
            say.newKey === "refused" ||
            (say.engineId ?? box.engine.engineId) !== box.engine.engineId
          )
            return answer({ code: 1 });
          const { key } = (await box.owner.call("key.renew", {})) as { key: string };
          say.key = key;
          if (say.newKey === "cut") return answer({ code: 255 });
          if (say.newKey === "held")
            return new Promise<Answer>((_, reject) => {
              const signal = options.signal!;
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          return answer();
        }
        case "phone":
          if (say.phone === "wait")
            return new Promise<Answer>((_, reject) => {
              const signal = options.signal!;
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          if (say.phone instanceof Promise) await say.phone;
          else if (say.phone === "real" || say.phone === "door") {
            const made = (
              say.phone === "door"
                ? await doorCode(box.home)
                : await box.owner.call("device.code.create", { host: null })
            ) as { code: string; expiresAt: number; codeId: string };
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
        case "update":
        case "update-waits": {
          const said = await new Promise<object | "cut">((resolve, reject) => {
            const signal = options.signal!;
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            void say.update!.then(resolve);
          });
          const begun = `${UPDATE_BEGUN}\n`;
          return said === "cut"
            ? answer({ code: 255, stdout: begun })
            : answer({
                code: "refused" in said ? 1 : 0,
                stdout: `${begun}${JSON.stringify(said)}\n`,
              });
        }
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
        stdout: `user ${user}\nhostname box.example\nport 22\nuserknownhostsfile ~/.ssh/known_hosts\n${say.jump ? "proxyjump gate\n" : ""}`,
      });
    },
    async known() {
      if (say.shows === undefined) return answer({ code: say.known === false ? 1 : 0 });
      if (kept.length === 0) return answer({ code: 1 });
      return answer({ stdout: `# Host box.example found: line 1\n${kept.join("\n")}\n` });
    },
    async newKey(_name, _host, { signal }) {
      calls.push("key");
      if (say.reading)
        await Promise.race([
          say.reading,
          new Promise((_, reject) =>
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
          ),
        ]);
      if (say.down || say.shows === undefined) return null;
      const { line, key } = hostKey(say.shows);
      if (say.thenShows !== undefined) say.shows = say.thenShows;
      return { line, print: `256 ${key.fingerprint} box.example (ED25519)\n` };
    },
    async keepKey(_file, line) {
      if (say.unwritable) return false;
      kept.push(line);
      return true;
    },
    async forward(_name, _port, { onCheck }) {
      calls.push("forward");
      if (say.hold) await say.hold;
      if (say.down || refusal()) return { state: "forward-failed", answer: answer({ code: 255 }) };
      if (say.streams) {
        const own: Socket[] = [];
        let end: (answer: Answer) => void = () => {};
        const ended = new Promise<Answer>((resolve) => (end = resolve));
        return {
          state: "forwarded",
          socketPath: null,
          dial() {
            const asked = say.check?.at === "dial" ? say.check : null;
            if (asked) onCheck?.(asked.link);
            const stream = dial({
              host: "box.example",
              port: say.leadsTo ?? box.engine.port,
              lookup: (_host, options, done) =>
                void Promise.resolve(asked?.answered ?? later(say.signInMs ?? 0)).then(
                  (outcome) => {
                    if (outcome === "expired" || say.down) stream.destroy();
                    else if (options.all) done(null, [{ address: "127.0.0.1", family: 4 }]);
                    else done(null, "127.0.0.1", 4);
                  },
                ),
            });
            stream.on("error", () => {});
            dials.push(stream);
            own.push(stream);
            return stream;
          },
          ended,
          close: async () => {
            calls.push("close");
            for (const stream of own) stream.destroy();
            end(answer({ code: null }));
          },
        };
      }
      const front = await socketInFront(say.leadsTo ?? box.engine.port);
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
          await say.endsLate;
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
    if (say.streams) {
      const open = dials.filter((stream) => !stream.closed);
      await Promise.all(open.map((stream) => once(stream.destroy(), "close")));
      // The app's socket ends right after its stream.
      return new Promise<void>((resolve) => void setImmediate(resolve));
    }
    const forward = forwards.at(-1)!;
    await forward.front.close();
    forward.end();
  };
  return { transport, say, calls, codes, kept, devicesAtRemoval, forwards, dials, drop, onChecks };
}
