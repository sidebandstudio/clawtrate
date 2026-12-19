// The Windows stream route, made up in this process: each dial is a pair of streams whose far end
// an engine stand-in here reads, as `ssh -W` would carry it, and a dial can wait for Tailscale's
// check until the test answers it. Nothing starts `ssh`, listens or dials an address. Time is the
// test's clock, and a code ends as the engine's does, `PAIR_CODE_TTL_MS` after it is made.
import { createServer } from "node:http";
import { Duplex } from "node:stream";
import { createStore, initialState } from "@clawtrate/core";
import { PAIR_CODE_TTL_MS } from "@clawtrate/engine";
import {
  CHECK_WAIT_MS,
  INSTALL_SCRIPT,
  LOOK_COMMAND,
  PAIR_SCRIPT,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  STATUS_SCRIPT,
  TRUE_COMMAND,
  TUNNEL_ON_SCRIPT,
  type Answer,
  type ReleasePackage,
  type Transport,
} from "@clawtrate/machines";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { throughStream } from "../../src/host/machine-socket.ts";
import { PAIR_SEND_MARGIN_MS, withMachines, type KeptMachine } from "../../src/host/machines.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import type { OtherComputerRuntime } from "../../src/host/other-computer.ts";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const MINUTE = 60_000;
const PORT = 4790;
const ENGINE_ID = "00000000-1111-2222-3333-444444444444";
const page = (id: string) => `https://login.tailscale.com/a/${id}`;
const wait = { timeout: 10_000 };

const answer = (partial: Partial<Answer> = {}): Answer => ({
  code: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  cut: false,
  ...partial,
});
const json = (value: unknown) => answer({ stdout: `${JSON.stringify(value)}\n` });
const lines = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value.length}:${value}\n`)
    .join("");

const PKG: ReleasePackage = {
  version: "1.4.0",
  files: {
    "linux-x64": {
      url: "https://downloads.example/v1.4.0/engine-linux-x64.tar.gz",
      size: 1000,
      sha256: "a".repeat(64),
    },
  },
};

/** The engine at the far end of every stream: each hello it heard, and the sessions it let in. */
function engineStandIn(sessions: string[]) {
  const http = createServer();
  const server = new WebSocketServer({ noServer: true });
  /** Each code not yet used, and when it ends. A code is good once. */
  const codes = new Map<string, number>();
  /** Each code made, when, and when it ends. */
  const made: { code: string; at: number; ends: number }[] = [];
  const hellos: { at: number; code?: string; credential?: string }[] = [];
  /** Codes that came at or after their end. */
  const late: string[] = [];
  http.on("upgrade", (request, socket, head) => {
    if (request.url !== "/ws" || request.headers.host !== `127.0.0.1:${PORT}`)
      return socket.destroy();
    server.handleUpgrade(request, socket, head, (ws) => {
      const refuse = (reason: string) => {
        ws.send(JSON.stringify({ t: "refused", reason }));
        ws.close(1008);
      };
      ws.on("message", (data) => {
        const frame = JSON.parse(String(data)) as {
          t: string;
          protocol: number;
          pair?: { code: string };
          credential?: string;
        };
        if (frame.t !== "hello") return;
        const code = frame.pair?.code;
        hellos.push({
          at: Date.now(),
          ...(code ? { code } : { credential: frame.credential ?? "" }),
        });
        let device: { id: string; token: string } | undefined;
        if (code !== undefined) {
          const ends = codes.get(code);
          codes.delete(code);
          if (ends !== undefined && Date.now() >= ends) late.push(code);
          if (ends === undefined || Date.now() >= ends) return refuse("credential");
          device = { id: `device-${sessions.length + 1}`, token: `session-${sessions.length + 1}` };
          sessions.push(device.token);
        } else if (!sessions.includes(frame.credential ?? "")) return refuse("revoked");
        ws.send(
          JSON.stringify({
            t: "welcome",
            engineId: ENGINE_ID,
            startId: "one",
            version: "1.0.0",
            protocol: frame.protocol,
            scopes: [],
            ...(device && { device }),
          }),
        );
      });
    });
  });
  return {
    codes,
    made,
    hellos,
    late,
    sessions,
    accept: (end: Duplex) => void http.emit("connection", end),
    codeHellos: () => hellos.flatMap((hello) => (hello.code ? [hello.code] : [])),
  };
}

/** Two connected ends that deliver what is written a turn later, as a pipe or socket does. */
function streamPair(): [Duplex, Duplex] {
  const end = (other: () => Duplex) =>
    new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        setImmediate(() => {
          other().push(chunk);
          done();
        });
      },
      final(done) {
        setImmediate(() => {
          other().push(null);
          done();
        });
      },
    });
  const pair: [Duplex, Duplex] = [end(() => pair[1]), end(() => pair[0])];
  return pair;
}

type Dial = {
  /** The page Tailscale holds this dial for, or null when it signs in at once. */
  check: string | null;
  near: Duplex;
  /** Settles once its near end has closed, as an `ssh` that exited. */
  closed: Promise<unknown>;
  /** Lets the dial through, as an approved check does; nothing once the app let it go. */
  approve(): boolean;
  /** Ends the dial as `ssh` failing does. */
  reject(): void;
};

/**
 * A box reached by name: commands answered as an engine that runs answers them, and forwards whose
 * dials are streams to `engine`. `route` picks the Windows stream or a Unix socket path, which the
 * app's `open` dials through `local()`. `checks` holds the page each next dial waits on (null: none).
 */
function boxOverStreams(engine: ReturnType<typeof engineStandIn>, route: "stream" | "socket") {
  const runs: string[] = [];
  const dials: Dial[] = [];
  const checks: (string | null)[] = [];
  const forwards = { held: 0, closed: 0 };
  /** The dials of the latest forward, which a Unix socket's dials go through too. */
  let latest = new Set<Dial>();
  const onChecks: ((link: string) => void)[] = [];
  /**
   * How the box answers `pair`: `hold` keeps it until an abort, and `left` gives a code that much
   * time, as a box whose clock runs behind this computer's would.
   */
  const say: { hold?: boolean; left?: number } = {};
  /** A dial `onCheck` hears about, held until the test answers it. */
  const dialed = (onCheck?: (link: string) => void): Duplex => {
    const [near, far] = streamPair();
    const check = checks.shift() ?? null;
    const dial: Dial = {
      check,
      near,
      closed: new Promise((resolve) => near.once("close", resolve)),
      approve: () => {
        if (near.destroyed) return false;
        engine.accept(far);
        return true;
      },
      reject: () => void near.destroy(),
    };
    dials.push(dial);
    near.once("close", () => far.destroy());
    setImmediate(() => (check === null ? dial.approve() : onCheck?.(page(check))));
    return near;
  };
  const transport: Transport<Duplex> = {
    async run(_name, command, options) {
      const step =
        {
          [TRUE_COMMAND]: "true",
          [LOOK_COMMAND]: "look",
          [scriptCommand(SERVICE_INSTALL_SCRIPT, [])]: "service",
          [scriptCommand(TUNNEL_ON_SCRIPT, [])]: "tunnel-on",
          [scriptCommand(STATUS_SCRIPT, [])]: "status",
          [scriptCommand(PAIR_SCRIPT, [])]: "pair",
        }[command] ?? (command.startsWith(scriptCommand(INSTALL_SCRIPT, [])) ? "install" : null);
      if (step === null) throw new Error(`the box has no answer for ${command}`);
      runs.push(step);
      if (options.onCheck) onChecks.push(options.onCheck);
      switch (step) {
        case "true":
          return answer();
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
          return answer({ stdout: lines({ result: "installed" }) });
        case "service":
          return json({ installed: true, running: true, lingering: "on" });
        case "tunnel-on":
          return answer({ code: 1 });
        case "status":
          return json({ running: true, port: PORT, engineId: ENGINE_ID, version: "1.4.0" });
        default: {
          if (say.hold)
            return new Promise<Answer>((_, reject) => {
              const signal = options.signal!;
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          const code = Array.from({ length: 20 }, (_, at) =>
            "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".charAt((engine.made.length * 7 + at) % 32),
          ).join("");
          const ends = Date.now() + (say.left ?? PAIR_CODE_TTL_MS);
          engine.codes.set(code, ends);
          engine.made.push({ code, at: Date.now(), ends });
          return json({
            code,
            expiresAt: new Date(ends).toISOString(),
            port: PORT,
            engineId: ENGINE_ID,
          });
        }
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
    async forward(_name, _port, options) {
      runs.push("forward");
      forwards.held += 1;
      if (options.onCheck) onChecks.push(options.onCheck);
      let closed = false;
      const ended = Promise.withResolvers<Answer>();
      const mine = new Set<Dial>();
      latest = mine;
      const close = async () => {
        if (!closed) {
          closed = true;
          forwards.closed += 1;
          for (const dial of mine) dial.reject();
          await Promise.all([...mine].map((dial) => dial.closed));
          ended.resolve(answer({ code: null }));
        }
        await ended.promise;
      };
      const dial = () => {
        if (closed) throw new Error("The forward ended.");
        const near = dialed(options.onCheck);
        mine.add(dials.at(-1)!);
        return near;
      };
      return route === "stream"
        ? { state: "forwarded", socketPath: null, dial, ended: ended.promise, close }
        : {
            state: "forwarded",
            socketPath: "/made-up/app-forwards/x7f3/engine.sock",
            ended: ended.promise,
            close,
          };
    },
    async settingsText() {
      return [];
    },
    async peersText() {
      return null;
    },
  };
  /** A Unix socket's dial: no sign-in of its own, so never a check. */
  const local = () => {
    const near = dialed();
    latest.add(dials.at(-1)!);
    return near;
  };
  /** Which dials, by their order, still have their streams open. */
  const open = () => dials.flatMap((dial, at) => (dial.near.destroyed ? [] : [at]));
  return { transport, runs, dials, checks, open, forwards, onChecks, local, say };
}

const computers = () =>
  ({
    client: { store: createStore(initialState), state: initialState },
    paired: () => null,
    use: async () => {},
  }) as unknown as OtherComputerRuntime;

/** The app over the made-up box, with `kept` as the machine it kept. */
async function app(
  route: "stream" | "socket",
  kept: KeptMachine | null,
  sessions: string[] = [],
  firstCheck?: string,
) {
  const engine = engineStandIn(sessions);
  const box = boxOverStreams(engine, route);
  if (firstCheck) box.checks.push(firstCheck);
  const store = { kept };
  const runtime = await withMachines({
    computers: computers(),
    transport: box.transport,
    pkg: PKG,
    deviceName: "Desktop",
    retryFirstMs: 10 * MINUTE,
    store: {
      load: async () => store.kept,
      save: async (value) => {
        store.kept = value;
      },
    },
    open: (_socketPath, url) => throughStream(box.local, url),
  });
  const state = () => runtime.client.state.connection;
  return { engine, box, store, runtime, state };
}

const revokedSaved = { name: "box", current: true, device: { id: "old", token: "old" } };

afterEach(() => {
  vi.useRealTimers();
});

describe("F-698: pairing a machine over the Windows stream route", () => {
  it("F-698: a check of 4 minutes on a revoked session, then one of 2 for pairing, still sends a live code", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
    const { engine, box, store, runtime, state } = await app("stream", revokedSaved);
    try {
      // At launch the saved session is refused: the machine's page says so, with Connect again.
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      box.checks.push("saved", "pair");
      const pressed = Date.now();
      runtime.connectAgain();
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("saved")), wait);
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(box.dials.at(-1)!.approve()).toBe(true);
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("pair")), wait);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect(box.dials.at(-1)!.approve()).toBe(true);
      await vi.waitFor(() => expect(state().machine?.run?.status).not.toBe("running"), wait);

      expect(engine.late).toEqual([]);
      expect(state().machine?.run?.status).toBe("done");
      expect(state().status).toBe("connected");
      // The code was made once the saved session was refused, and went well before its end.
      const [made] = engine.made;
      expect(engine.made).toHaveLength(1);
      expect(made!.at - pressed).toBeGreaterThanOrEqual(4 * MINUTE);
      expect(engine.codeHellos()).toEqual([made!.code]);
      expect(engine.hellos.at(-1)!.at - pressed).toBeGreaterThanOrEqual(6 * MINUTE);
      expect(engine.hellos.at(-1)!.at).toBeLessThan(made!.ends - PAIR_SEND_MARGIN_MS);
      expect(box.runs).toEqual(["status", "forward", "status", "forward", "pair"]);
      expect(store.kept?.device).toEqual({ id: "device-1", token: "session-1" });
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("F-698: a saved session that still works makes no code", async () => {
    const saved = { name: "box", current: true, device: { id: "device-0", token: "session-0" } };
    const { engine, box, runtime, state } = await app("stream", saved, ["session-0"]);
    try {
      await vi.waitFor(() => expect(state().status).toBe("connected"), wait);
      expect(box.runs).toEqual(["status", "forward"]);
      expect(engine.codes.size).toBe(0);
      expect(engine.hellos).toEqual([{ at: expect.any(Number), credential: "session-0" }]);
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-698: Add with no session there makes the code once the route answers, and sends it once", async () => {
    const { engine, box, store, runtime, state } = await app("stream", null);
    try {
      runtime.add("box");
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("done"), wait);
      expect(box.runs).toEqual([
        "true",
        "look",
        "install",
        "service",
        "tunnel-on",
        "status",
        "forward",
        "pair",
      ]);
      expect(engine.codeHellos()).toEqual([engine.made[0]!.code]);
      expect(engine.sessions).toEqual(["session-1"]);
      expect(store.kept).toEqual({
        name: "box",
        current: true,
        device: { id: "device-1", token: "session-1" },
      });
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-716: an expired Add retries the new machine once while a revoked machine is current", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
    const { engine, box, runtime, state, store } = await app("stream", revokedSaved);
    const session = runtime.session({});
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      box.checks.push("first");
      runtime.add("studio");
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("first")), wait);
      const first = state().machine!.check!;
      const late = box.onChecks.at(-1)!;
      await vi.advanceTimersByTimeAsync(engine.made[0]!.ends - PAIR_SEND_MARGIN_MS - Date.now());
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      expect(state().machine?.check).toEqual({ ...first, state: "ended", name: "studio" });
      expect(engine.codeHellos()).toEqual([]);
      expect(store.kept).toEqual(revokedSaved);

      // A generic retry belongs to the current machine. It cannot restart either setup.
      await session.apply({ type: "retry" });
      expect(state().machine?.run?.status).toBe("stopped");
      const retry = { type: "machineRetryCheck", name: first.name, key: first.key } as const;
      const press = () =>
        answerMachineCommand(
          retry,
          runtime,
          () => true,
          async () => {},
        );
      box.checks.push("second");
      const seen: unknown[] = [];
      const stop = runtime.client.store.subscribe(() => seen.push(state().machine));
      await Promise.all([press(), press()]);
      stop();
      expect(seen[0]).toEqual({
        kept: { name: "box", current: true, revoked: true, removal: null },
        run: { name: "studio", step: "connected", status: "running", results: {} },
      });
      expect(state().machine?.run).toMatchObject({ name: "studio", status: "running" });
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("second")), wait);
      late(page("late"));
      expect(runtime.checkLink()).toBe(page("second"));
      expect(state().machine?.check?.name).toBe("studio");
      expect(state().machine?.check?.key).not.toBe(first.key);
      expect(store.kept).toEqual(revokedSaved);
      expect(box.dials.at(-1)!.approve()).toBe(true);
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("done"), wait);
      expect(box.runs.filter((step) => step === "true")).toHaveLength(2);
      await press();
      expect(state().machine?.run?.status).toBe("done");
      expect(store.kept).toEqual({
        name: "studio",
        current: true,
        device: { id: "device-1", token: "session-1" },
      });
      expect(state().machine?.kept?.revoked).toBe(false);
      expect(engine.made).toHaveLength(2);
      expect(engine.codeHellos()).toEqual([engine.made[1]!.code]);
      expect(box.forwards.held).toBe(3);
    } finally {
      session.dispose();
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("F-716: two Adds in the same millisecond have distinct checks and only the latest can retry", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    const { engine, box, runtime, state, store } = await app("stream", null);
    try {
      box.checks.push("first", "second");
      runtime.add("studio");
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("first")), wait);
      const first = state().machine!.check!;
      runtime.retryCheck(first.name, first.key);
      expect(runtime.checkLink()).toBe(page("first"));
      box.dials.at(-1)!.reject();
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      runtime.retryCheck("box", first.key);
      runtime.retryCheck(first.name, first.key + 1);
      expect(state().machine?.check).toEqual({ ...first, state: "ended" });
      runtime.retryCheck(first.name, first.key);
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("second")), wait);
      const second = state().machine!.check!;
      expect(second.key).not.toBe(first.key);
      box.dials.at(-1)!.reject();
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      runtime.retryCheck(first.name, first.key);
      expect(state().machine?.check).toEqual({ ...second, state: "ended" });
      const switching = runtime.use("this");
      runtime.retryCheck(second.name, second.key);
      await switching;
      runtime.retryCheck(second.name, second.key);
      expect(state().machine?.check).toBeUndefined();
      expect(state().machine?.run?.status).toBe("stopped");
      expect(store.kept).toBeNull();
      expect(engine.made.map(({ at }) => at)).toEqual([NOW, NOW]);
      expect(engine.codeHellos()).toEqual([]);
    } finally {
      clock.mockRestore();
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-716: switching away cancels the retried Add and retires both checks", async () => {
    const { engine, box, runtime, state, store } = await app("stream", revokedSaved);
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      box.checks.push("first", "second");
      runtime.add("studio");
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("first")), wait);
      const first = state().machine!.check!;
      box.dials.at(-1)!.reject();
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      runtime.retryCheck(first.name, first.key);
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("second")), wait);
      const second = state().machine!.check!;
      const late = box.onChecks.at(-1)!;
      const switching = runtime.useMachine("this");
      expect(runtime.checkLink()).toBeNull();
      await switching;
      late(page("late"));
      for (const { name, key } of [first, second]) runtime.retryCheck(name, key);
      expect(box.dials.at(-1)!.approve()).toBe(false);
      expect(state().machine?.check).toBeUndefined();
      expect(state().machine?.run?.status).toBe("stopped");
      expect(store.kept).toEqual({ ...revokedSaved, current: false });
      expect(engine.made).toHaveLength(2);
      expect(engine.codeHellos()).toEqual([]);
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-716: retrying an automatic check only tries the saved session, even if revoked", async () => {
    const { engine, box, runtime, state } = await app("stream", revokedSaved, [], "first");
    try {
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("first")), wait);
      const first = state().machine!.check!;
      box.dials[0]!.reject();
      await vi.waitFor(() => expect(state().wait?.failed).toBe(1), wait);
      expect(state().machine?.check).toEqual({ ...first, state: "ended" });
      box.checks.push("second");
      runtime.retryCheck(first.name, first.key);
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("second")), wait);
      expect(state().machine?.check?.key).not.toBe(first.key);
      expect(box.dials[1]!.approve()).toBe(true);
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      expect(state().machine?.run).toBeNull();
      expect(engine.made).toHaveLength(0);
      expect(box.runs).toEqual(["status", "forward", "status", "forward"]);
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-716: lets a pairing check go unsent at the code's end, ignores what comes late, and Check again pairs afresh", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
    const { engine, box, store, runtime, state } = await app("stream", revokedSaved);
    const session = runtime.session({});
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      box.checks.push(null, "pair");
      runtime.connectAgain();
      await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("pair")), wait);
      const [made] = engine.made;
      const dial = box.dials.at(-1)!;
      // Longer than the 20 second welcome wait, and still held just before the code's send-by.
      await vi.advanceTimersByTimeAsync(made!.ends - PAIR_SEND_MARGIN_MS - Date.now() - 1);
      expect(runtime.checkLink()).toBe(page("pair"));
      expect(dial.near.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      expect(state().machine?.run?.results.connect).toEqual({
        state: "connect-failed",
        at: "pair",
      });
      expect(state().machine?.check?.state).toBe("ended");
      expect(runtime.checkLink()).toBeNull();
      expect(dial.near.destroyed).toBe(true);
      expect(box.forwards).toEqual({ held: 2, closed: 2 });

      // Late: the check approved, `ssh` naming another page, and the code's end itself.
      expect(dial.approve()).toBe(false);
      box.onChecks.at(-1)!(page("late"));
      await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
      expect(runtime.checkLink()).toBeNull();
      expect(state().machine?.check?.state).toBe("ended");
      expect(engine.codeHellos()).toEqual([]);
      // Nothing tries again by itself: the session there ended.
      expect(box.forwards.held).toBe(2);
      expect(state().machine?.kept?.revoked).toBe(true);

      // A generic retry cannot pair. The ended check starts Connect again, without reinstalling.
      await session.apply({ type: "retry" });
      expect(state().machine?.run?.status).toBe("stopped");
      const { name, key } = state().machine!.check!;
      runtime.retryCheck(name, key);
      expect(state().machine?.run?.step).toBe("connect");
      expect(box.runs).not.toContain("true");
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("done"), wait);
      expect(state().status).toBe("connected");
      expect(state().machine?.check).toBeUndefined();
      expect(engine.made).toHaveLength(2);
      expect(engine.codeHellos()).toEqual([engine.made[1]!.code]);
      expect(engine.late).toEqual([]);
      expect(engine.sessions).toEqual(["session-1"]);
      expect(store.kept?.device).toEqual({ id: "device-1", token: "session-1" });
    } finally {
      session.dispose();
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
    expect(box.forwards.held).toBe(box.forwards.closed);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("F-698: never dials with a code that has less than its margin left when it comes", async () => {
    const { engine, box, runtime, state } = await app("stream", revokedSaved);
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      box.say.left = PAIR_SEND_MARGIN_MS;
      runtime.connectAgain();
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("stopped"), wait);
      expect(state().machine?.run?.results.connect).toEqual({
        state: "connect-failed",
        at: "pair",
      });
      expect(engine.made).toHaveLength(1);
      // The launch's dial and Connect again's dial with the saved session: none with the code.
      expect(box.dials).toHaveLength(2);
      expect(engine.codeHellos()).toEqual([]);
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it.each(["switch", "close"] as const)(
    "F-698: a %s while the code is made or its dial waits sends nothing and leaves nothing open",
    async (how) => {
      for (const at of ["pair", "dial"] as const) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
        const { engine, box, store, runtime, state } = await app("stream", revokedSaved);
        try {
          await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
          box.say.hold = at === "pair";
          box.checks.push(null, "pair");
          runtime.connectAgain();
          if (at === "pair") await vi.waitFor(() => expect(box.runs.at(-1)).toBe("pair"), wait);
          else await vi.waitFor(() => expect(runtime.checkLink()).toBe(page("pair")), wait);
          if (how === "switch") await runtime.useMachine("this");
          else await runtime.close();
          expect(box.forwards.held).toBe(box.forwards.closed);
          expect(box.open()).toEqual([]);
          expect(runtime.checkLink()).toBeNull();
          if (how === "switch") expect(state().machine?.check).toBeUndefined();
          expect(store.kept?.current).toBe(how === "close");
          // A late approval reaches nothing.
          expect(box.dials.at(-1)!.approve()).toBe(false);
          await vi.advanceTimersByTimeAsync(PAIR_CODE_TTL_MS);
          expect(engine.made).toHaveLength(at === "pair" ? 0 : 1);
          expect(engine.codeHellos()).toEqual([]);
          expect(engine.sessions).toEqual([]);
        } finally {
          await runtime.close();
        }
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
      }
    },
  );
});

describe("F-698: pairing a machine over a Unix socket path, as before", () => {
  it("F-698: makes the code with the route, before the saved session is tried", async () => {
    const saved = { name: "box", current: true, device: { id: "device-0", token: "session-0" } };
    const { engine, box, runtime, state } = await app("socket", saved, ["session-0"]);
    try {
      await vi.waitFor(() => expect(state().status).toBe("connected"), wait);
      expect(box.runs).toEqual(["status", "forward", "pair"]);
      // Made and never sent: the saved session got in.
      expect(engine.made).toHaveLength(1);
      expect(engine.codeHellos()).toEqual([]);
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });

  it("F-698: pairs again with that code once Connect again finds the session revoked", async () => {
    const { engine, box, store, runtime, state } = await app("socket", revokedSaved);
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), wait);
      runtime.connectAgain();
      await vi.waitFor(() => expect(state().machine?.run?.status).toBe("done"), wait);
      expect(state().status).toBe("connected");
      expect(box.runs).toEqual(["status", "forward", "pair", "status", "forward", "pair"]);
      expect(engine.codeHellos()).toEqual([engine.made[1]!.code]);
      expect(store.kept?.device).toEqual({ id: "device-1", token: "session-1" });
    } finally {
      await runtime.close();
    }
    expect(box.open()).toEqual([]);
  });
});
