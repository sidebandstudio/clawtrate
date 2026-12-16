// Run a child in place of ssh. Its HTTP server reads the child's stdio directly. Nothing listens,
// dials a network address, reads SSH settings or needs a signed-in account.
import type * as ChildProcesses from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createStore, initialState } from "@clawtrate/core";
import {
  ANSWER_LIMIT_BYTES,
  connect,
  SSH_CHECK_OPTIONS,
  SSH_QUIET_OPTIONS,
  SSH_SAFE_OPTIONS,
  SSH_STREAM_OPTIONS,
} from "@clawtrate/machines";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { throughStream } from "../../src/host/machine-socket.ts";
import { withMachines, type KeptMachine } from "../../src/host/machines.ts";
import type { OtherComputerRuntime } from "../../src/host/other-computer.ts";
import { machineTransport } from "../../src/main/machines/transport.ts";

const ssh = vi.hoisted(() =>
  vi.fn<
    (
      file: string,
      args: readonly string[],
      options: ChildProcesses.SpawnOptions,
    ) => ChildProcesses.ChildProcess
  >(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcesses>()),
  spawn: ssh,
}));
const { spawn } = await vi.importActual<typeof ChildProcesses>("node:child_process");

const host = "127.0.0.1:4790";
const url = `ws://${host}/ws`;
const head = `HEAD / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;
const engineId = "00000000-1111-2222-3333-444444444444";
const call = { timeoutMs: 10_000 };
const args = [
  ...SSH_SAFE_OPTIONS,
  ...SSH_QUIET_OPTIONS,
  ...SSH_STREAM_OPTIONS,
  "-W",
  host,
  "--",
  "box",
];
const children: ChildProcesses.ChildProcess[] = [];

function standIn(script: string) {
  ssh.mockImplementationOnce((_file, _args, options) => {
    const child = spawn(process.execPath, ["-e", script], {
      ...options,
      cwd: join(import.meta.dirname, "../.."),
    });
    children.push(child);
    return child;
  });
}

const probe = (reply = "HTTP/1.1 404 Not Found\r\n\r\n", exit = 0) =>
  standIn(`
  let input = "";
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    if (input !== ${JSON.stringify(head)}) process.exit(1);
    process.stdout.write(${JSON.stringify(reply)});
    process.exitCode = ${exit};
  });
`);

// Each script is its own connection. The echo also tests that diagnostics stay separate and drain.
function engine(mode: "echo" | "refuse" | "pair" | "device" | "close") {
  standIn(`
    const { Duplex } = require("node:stream");
    const http = require("node:http").createServer();
    const server = new (require("ws").WebSocketServer)({ noServer: true });
    const mode = "${mode}";
    http.on("upgrade", (request, socket, head) => {
      if (request.url !== "/ws" || request.headers.host !== "${host}") process.exit(2);
      server.handleUpgrade(request, socket, head, ws => {
        ws.on("message", data => {
          if (mode === "echo") return ws.send(String(data));
          const frame = JSON.parse(String(data));
          if (mode === "close" && frame.kind === "devices.list") return ws.close(1000);
          if (frame.t !== "hello") return;
          if (mode === "refuse") {
            ws.send(JSON.stringify({ t: "refused", reason: "revoked" }));
            return ws.close(1008);
          }
          const device = { id: "device", token: "test-session" };
          if (mode === "pair" ? frame.pair?.code !== "A".repeat(20) : frame.credential !== device.token)
            process.exit(3);
          ws.send(JSON.stringify({ t: "welcome", engineId: "${engineId}", startId: "one",
            version: "1.0.0", protocol: frame.protocol, scopes: [], device }));
        });
      });
    });
    process.stderr.write("x".repeat(256 * 1024), () => {
      http.emit("connection", Duplex.from({ readable: process.stdin, writable: process.stdout }));
    });
  `);
}

function transport() {
  const made = machineTransport({ env: process.env, home: "unused" });
  made.run = vi.fn(async (_name, command) => {
    const pair = command.includes("pair --here");
    const stdout = JSON.stringify({
      engineId,
      port: 4790,
      running: true,
      ...(pair && { code: "A".repeat(20), expiresAt: "2099-01-01T00:00:00.000Z" }),
    });
    return { code: 0, stdout, stderr: "", cut: false, timedOut: false };
  });
  return made;
}

const computers = () =>
  ({
    client: { store: createStore(initialState), state: initialState },
    paired: () => null,
  }) as unknown as OtherComputerRuntime;
const saved = {
  name: "box",
  current: true,
  device: { id: "device", token: "test-session" },
};
const callWait = { timeout: call.timeoutMs };

const stopped = (child: ChildProcesses.ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null;
afterEach(async () => {
  const left = children.splice(0).filter((child) => !stopped(child));
  ssh.mockReset();
  await Promise.all(
    left.map(async (child) => {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }),
  );
  expect(left).toHaveLength(0);
});

describe.runIf(process.platform === "win32")("Windows SSH streams", () => {
  it("F-698: refuses a bad name or port before starting ssh", async () => {
    const machine = transport();
    for (const name of ["-v", "a b", "user@host:22", ""]) {
      expect((await machine.forward(name, 4790, call)).state).toBe("forward-failed");
    }
    for (const port of [0, 65536, 1.5, NaN]) {
      expect((await machine.forward("box", port, call)).state).toBe("forward-failed");
    }
    expect(ssh).not.toHaveBeenCalled();
  });

  it("F-698: never pairs on EOF, a wrong or broken answer, a cut answer or an SSH failure", async () => {
    for (const response of [
      "",
      "HTTP/1.1 404",
      "HTTP/1.1 404 Not Found\r\n",
      "HTTP/1.1 4040 No\r\n",
      "HTTP/1.1 200 OK\r\n\r\n",
      "HTTP/1.1 404 Not Found\r\n" + "x".repeat(ANSWER_LIMIT_BYTES),
      null,
    ]) {
      const machine = transport();
      if (response === null) probe(undefined, 255);
      else probe(response);
      expect(await connect(machine, "box")).toEqual({ state: "connect-failed", at: "forward" });
      expect(machine.run).toHaveBeenCalledTimes(1);
    }
  });

  it("F-698: a missing ssh fails the probe or the next dial without leaving a stream open", async () => {
    const missing = () =>
      ssh.mockImplementationOnce((_file, _args, options) =>
        spawn(join(import.meta.dirname, "no-such-program.exe"), [], options),
      );
    const machine = transport();
    missing();
    expect(await machine.forward("box", 4790, call)).toMatchObject({
      state: "forward-failed",
      answer: { code: null },
    });
    probe();
    const held = await machine.forward("box", 4790, call);
    if (held.state !== "forwarded" || held.socketPath !== null) throw new Error("No stream");
    missing();
    const ws = throughStream(held.dial, url) as unknown as WebSocket;
    ws.on("error", () => {});
    const closed = new Promise((resolve) => ws.on("close", resolve));
    await expect(held.ended).resolves.toMatchObject({ code: 255 });
    await expect(closed).resolves.toBe(1006);
    await held.close();
  });

  it("F-698: ends a stalled probe on timeout or cancellation, including before spawn", async () => {
    const machine = transport();
    const stop = new AbortController();
    const slow = "setInterval(() => {}, 1000)";
    standIn(slow);
    expect(await machine.forward("box", 4790, { timeoutMs: 50 })).toMatchObject({
      state: "forward-failed",
      answer: { timedOut: true },
    });
    standIn(slow);
    const forward = () => machine.forward("box", 4790, { ...call, signal: stop.signal });
    const waiting = forward();
    stop.abort(new Error("cancelled"));
    await expect(waiting).rejects.toBe(stop.signal.reason);
    await expect(forward()).rejects.toBe(stop.signal.reason);
    expect(ssh).toHaveBeenCalledTimes(2);
  });

  it("F-698: probes over private stdio and opens independent streams for simultaneous WebSockets", async () => {
    probe();
    const held = await transport().forward("box", 4790, { ...call, onCheck: () => {} });
    if (held.state !== "forwarded" || held.socketPath !== null) throw new Error("No stream");
    expect(children).toHaveLength(1);
    expect(stopped(children[0]!)).toBe(true);
    const open = async () => {
      engine("echo");
      const ws = throughStream(held.dial, url) as unknown as WebSocket;
      await once(ws, "open");
      return ws;
    };
    const [a, b] = await Promise.all([open(), open()]);
    for (const [index, [file, argv, options]] of ssh.mock.calls.entries()) {
      expect(file).toBe("ssh");
      expect(argv).toEqual(index === 0 ? [...SSH_CHECK_OPTIONS, ...args] : args);
      expect(options).toMatchObject({ shell: false, windowsHide: true, stdio: "overlapped" });
    }
    expect(children).toHaveLength(3);
    a.close();
    await once(a, "close");
    const echoed = once(b, "message");
    b.send("two");
    expect(String((await echoed)[0])).toBe("two");
    await held.close();
    await held.close();
    expect((await held.ended).code).toBeNull();
    expect(held.dial).toThrow();
  });

  it("F-698: a dropped ssh ends the forward and a fresh one can dial again", async () => {
    probe();
    const held = await transport().forward("box", 4790, call);
    if (held.state !== "forwarded" || held.socketPath !== null) throw new Error("No stream");
    standIn('process.stderr.write("diagnostic"); process.exit(255)');
    const ws = throughStream(held.dial, url) as unknown as WebSocket;
    const closed = new Promise((resolve) => ws.on("close", resolve));
    ws.on("error", () => {});
    await expect(held.ended).resolves.toMatchObject({ code: 255, stdout: "", stderr: "" });
    await expect(closed).resolves.toBe(1006);
    await held.close();
    expect((await held.ended).code).toBe(255);
    probe();
    const next = await transport().forward("box", 4790, call);
    if (next.state !== "forwarded" || next.socketPath !== null) throw new Error("No stream");
    standIn("setInterval(() => {}, 1000)");
    next.dial();
    await next.close();
  });

  it("F-698: reconnects once after a clean close while saving the welcome", async () => {
    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const machine = transport();
    probe();
    engine("close");
    probe();
    engine("device");
    const runtime = await withMachines({
      computers: computers(),
      transport: machine,
      pkg: null,
      deviceName: "Desktop",
      retryFirstMs: 10,
      store: {
        load: async () => saved,
        save: async () => {
          saving.resolve();
          await release.promise;
        },
      },
    });
    try {
      await saving.promise;
      const first = runtime.devicesOn()!.client;
      expect(first.state.connection.status).toBe("connected");
      // The stand-in answers this read with a close handshake while the save still waits.
      void first.read("devices.list", {}).catch(() => {});
      await vi.waitFor(() => expect(first.state.connection.status).toBe("reconnecting"), callWait);
      expect(children).toHaveLength(2);
      release.resolve();
      await vi.waitFor(
        () => expect(runtime.client.state.connection.status).toBe("connected"),
        callWait,
      );
      expect(runtime.devicesOn()!.client).not.toBe(first);
      expect(children).toHaveLength(4);
      expect(machine.run).toHaveBeenCalledTimes(4);
      expect(ssh).toHaveBeenCalledTimes(4);
    } finally {
      release.resolve();
      await runtime.close();
    }
  }, 35000);

  it("F-698: pairs again after revocation and retries a dropped stream with the saved session", async () => {
    let kept: KeptMachine | null = {
      name: "box",
      current: true,
      device: { id: "old", token: "old" },
    };
    probe();
    engine("refuse");
    const runtime = await withMachines({
      computers: computers(),
      transport: transport(),
      pkg: null,
      deviceName: "Desktop",
      retryFirstMs: 10,
      store: {
        load: async () => kept,
        save: async (value) => {
          kept = value;
        },
      },
    });
    const state = () => runtime.client.state.connection;
    try {
      await vi.waitFor(() => expect(state().machine?.kept?.revoked).toBe(true), callWait);
      probe();
      engine("refuse");
      engine("pair");
      runtime.connectAgain();
      await vi.waitFor(() => expect(state().status).toBe("connected"), callWait);
      expect(kept?.device.id).toBe("device");
      expect(children).toHaveLength(5);
      probe();
      engine("device");
      children[4]!.kill();
      await vi.waitFor(() => {
        expect(children).toHaveLength(7);
        expect(state().status).toBe("connected");
      }, callWait);
    } finally {
      await runtime.close();
    }
  }, 35000);
});
