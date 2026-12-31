// What Windows itself has to show of the way to a machine: its pipes, its processes, where it finds
// a program, and what the app does when one ends first. Each program is this test's own Node or a
// harmless one of Windows' own, copied; nothing here is `ssh`, and every dial ends at a server in
// this process.
import { RESUME_MS } from "@clawtrate/engine-client";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { manualClock } from "../../../../packages/engine-client/test/engine.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { throughStream } from "../../src/host/machine-socket.ts";
import { streamForward } from "../../src/main/machines/stream-forward.ts";
import { endProgram, machineTransport } from "../../src/main/machines/transport.ts";
import { added } from "./stream-pc.ts";

const here = { env: process.env, home: homedir(), windows: process.platform === "win32" };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/**
 * The forward to `port` by a program of its own for each dial. Once there is a file at `gone`, each
 * ends cleanly before its output does, which one it started holds a moment longer.
 * Once there is one at `quiet`, each that runs passes nothing on any more, says so in a file with its
 * number, and stays. `started`: gets each.
 */
const byProgram = (port: number, gone = "", quiet = "", started: ChildProcess[] = []) =>
  streamForward({
    ssh: () => {
      const child = spawn(
        process.execPath,
        [
          "-e",
          `const [port, gone, quiet] = process.argv.slice(1);
           const far = require("node:net").connect(Number(port), "127.0.0.1");
           process.stdin.pipe(far).pipe(process.stdout);
           far.on("end", () => process.exit(0));
           if (gone) setInterval(() => {
             if (!require("node:fs").existsSync(gone)) return;
             const holds = ["-e", "setTimeout(() => {}, 300)"];
             require("node:child_process")
               .spawn(process.execPath, holds, { stdio: ["ignore", "inherit", "ignore"] })
               .once("spawn", () => process.exit(0));
           }, 10);
           const looks = quiet && setInterval(() => {
             if (!require("node:fs").existsSync(quiet)) return;
             clearInterval(looks);
             process.stdin.unpipe(far).pause();
             far.unpipe(process.stdout).pause();
             require("node:fs").writeFileSync(quiet + process.pid, "");
             setInterval(() => {}, 1000);
           }, 10);`,
          String(port),
          gone,
          quiet,
        ],
        { stdio: "overlapped", windowsHide: true },
      );
      started.push(child);
      return child;
    },
    end: (child) => endProgram(child, here),
    timeoutMs: 20_000,
    checkWaitMs: 20_000,
  });

// These run on every system, so that Windows shows what the others do.
it.each([0, 255])(
  "#2195: a program that ends first, with %i, ends its connection, whatever is still written to it",
  async (code) => {
    const child = spawn(process.execPath, ["-e", `process.exit(${code})`], {
      stdio: "overlapped",
      windowsHide: true,
    });
    const forward = streamForward({
      ssh: () => child,
      end: () => {},
      timeoutMs: 20_000,
      checkWaitMs: 20_000,
    });
    onTestFinished(() => forward.close());
    const stream = (forward as { dial(): Duplex }).dial();
    const closed = once(stream, "close");
    const exited = once(child, "exit");
    const { promise: read, resolve } = Promise.withResolvers<void>();
    stream.once("end", resolve).once("close", resolve).resume();
    await Promise.all([read, exited]);
    // What the app's socket does once the other side ended.
    if (!stream.destroyed) stream.write("a last word");
    stream.end();
    await closed;
  },
);

it("#2195: a program that ended cleanly ends its connection though one it started still holds its output, and a slow reader gets all of it", async () => {
  const folder = tempDir("holds-");
  const [whole, pid] = [join(folder, "whole"), join(folder, "pid")];
  writeFileSync(whole, Array.from({ length: 200_000 }, (_, n) => n).join());
  const child = spawn(
    process.execPath,
    [
      "-e",
      `const { readFileSync, writeFileSync } = require("node:fs");
       const [whole, pid] = process.argv.slice(1);
       const holds = ["-e", "setInterval(() => {}, 1000)"];
       // Windows ends any other child of Node's together with it.
       const holder = require("node:child_process").spawn(process.execPath, holds,
         { detached: true, stdio: ["ignore", "inherit", "ignore"], windowsHide: true });
       holder.once("spawn", () => {
         writeFileSync(pid, String(holder.pid));
         process.stdout.write(readFileSync(whole), () => process.exit(0));
       });`,
      whole,
      pid,
    ],
    { stdio: "overlapped", windowsHide: true },
  );
  const holder = () => Number(readFileSync(pid, "utf8"));
  onTestFinished(() => void (runs(holder()) && process.kill(holder())));
  let exited = false;
  const exit = once(child, "exit").then(() => (exited = true));
  const forward = streamForward({
    ssh: () => child,
    end: () => {},
    timeoutMs: 20_000,
    checkWaitMs: 20_000,
  });
  onTestFinished(() => forward.close());
  const read: Buffer[] = [];
  let stalled = false;
  for await (const chunk of (forward as { dial(): Duplex }).dial()) {
    read.push(chunk as Buffer);
    await Promise.race([exit, wait(20)]);
    // Once the program is gone, for longer than an output that says nothing is waited for.
    if (exited && !stalled) await wait(2_500);
    stalled = exited;
  }
  expect(Buffer.concat(read).equals(readFileSync(whole))).toBe(true);
  expect(runs(holder())).toBe(true);
});

/**
 * A stream whose program ended cleanly once it had written "first", while one it started still holds
 * its output and does `then` (with `folder`): what is read of it, and `exited` and `ended`.
 */
function heldBy(then: string, folder: string) {
  const pid = join(folder, "pid");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `const [then, folder] = process.argv.slice(1);
       // Windows ends any other child of Node's together with it.
       const holder = require("node:child_process").spawn(process.execPath, ["-e", then, folder],
         { detached: true, stdio: ["ignore", "inherit", "ignore"], windowsHide: true });
       holder.once("spawn", () => {
         require("node:fs").writeFileSync(require("node:path").join(folder, "pid"), String(holder.pid));
         process.stdout.write("first", () => process.exit(0));
       });`,
      then,
      folder,
    ],
    { stdio: "overlapped", windowsHide: true },
  );
  const holds = () => runs(Number(readFileSync(pid, "utf8")));
  onTestFinished(() => void (holds() && process.kill(Number(readFileSync(pid, "utf8")))));
  const forward = streamForward({
    ssh: () => child,
    end: () => {},
    timeoutMs: 20_000,
    checkWaitMs: 20_000,
  });
  onTestFinished(() => forward.close());
  const read: Buffer[] = [];
  const stream = (forward as { dial(): Duplex }).dial();
  stream.on("data", (chunk: Buffer) => void read.push(chunk));
  const ended = once(stream, "end").then(() => "ended");
  return { exited: once(child, "exit"), ended, holds, read: () => String(Buffer.concat(read)) };
}

it("#5687: a connection ends shortly after its program ended cleanly, though one it started goes on writing to its output", async () => {
  const { exited, ended, holds, read } = heldBy(
    `setInterval(() => process.stdout.write("."), 50);`,
    tempDir("writes-"),
  );
  await exited;
  expect(await Promise.race([ended, wait(6_000)])).toBe("ended");
  expect(read()).toMatch(/^first/);
  expect(holds()).toBe(true);
});

it("#5687: a last block that comes late, but before the connection ends, is read whole, also when the app is too busy to read it until then", async () => {
  const folder = tempDir("late-");
  const [go, wrote] = [join(folder, "go"), join(folder, "wrote")];
  const { exited, ended, holds, read } = heldBy(
    `const { existsSync, writeFileSync } = require("node:fs");
     const at = (name) => require("node:path").join(process.argv[1], name);
     const looks = setInterval(() => {
       if (!existsSync(at("go"))) return;
       clearInterval(looks);
       process.stdout.write("x".repeat(32 * 1024), () => writeFileSync(at("wrote"), ""));
       setInterval(() => {}, 1000);
     }, 10);`,
    folder,
  );
  await exited;
  const since = Date.now();
  await wait(500);
  writeFileSync(go, "");
  // Nothing is read meanwhile, until the time it has to end is over. After an immediate, Node runs
  // the timers that are due before it reads.
  await new Promise((resolve) => setImmediate(resolve));
  while (Date.now() - since < 10_000 && (!existsSync(wrote) || Date.now() - since < 2_500))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  expect(await ended).toBe("ended");
  expect(read()).toBe(`first${"x".repeat(32 * 1024)}`);
  expect(holds()).toBe(true);
});

it("#2195: when `ssh` ends first, the app notices, says it is connecting again, and does, with no new code", async () => {
  const gone = join(tempDir("gone-"), "gone");
  const { box, fake, shows, connected } = await added(undefined, {
    forward: async (_name, port) => byProgram(port, gone),
  });
  const says = shows(({ connection: { status } }) => status !== "connected" && status);
  writeFileSync(gone, "");
  expect(await says).toBe("reconnecting");
  rmSync(gone);
  await connected();
  expect(fake.codes).toHaveLength(1);
  expect(await box.devices()).toHaveLength(1);
});

it("#6092: what a program brings is counted, and once it goes quiet without ending, its connection stays as it is until it is given up, which ends the program", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  onTestFinished(() => void server.close());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const quiet = join(tempDir("quiet-"), "quiet");
  const started: ChildProcess[] = [];
  const forward = byProgram(port, "", quiet, started);
  onTestFinished(() => forward.close());
  const joined = once(server, "connection");
  const dial = (forward as { dial(): Duplex }).dial;
  const socket = throughStream(dial, `ws://127.0.0.1:${port}/ws`, 20_000, () => {});
  const [far] = (await joined) as [WebSocket];
  far.send("x".repeat(100_000));
  // A message this long has ten bytes before its text.
  await vi.waitFor(() => expect(socket.received!()).toBe(100_010), 10_000);
  const [child] = started;
  writeFileSync(quiet, "");
  await vi.waitFor(() => expect(existsSync(`${quiet}${child!.pid}`)).toBe(true), 10_000);
  far.send("more");
  await wait(200);
  expect(socket.received!()).toBe(100_010);
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(runs(child!.pid!)).toBe(true);
  const ended = once(child!, "exit");
  socket.close();
  await forward.close();
  await ended;
});

it("#6092: when `ssh` goes quiet without ending, as over a sleep, the app says so, ends it and connects again with no new code", async () => {
  const quiet = join(tempDir("quiet-"), "quiet");
  const started: ChildProcess[] = [];
  const clock = manualClock();
  const { box, fake, shows, connected } = await added(undefined, {
    forward: async (_name, port) => byProgram(port, "", quiet, started),
    clock,
  });
  const dead = started.at(-1)!;
  writeFileSync(quiet, "");
  await vi.waitFor(() => expect(existsSync(`${quiet}${dead.pid}`)).toBe(true), 10_000);
  rmSync(quiet);
  const before = started.length;
  const ended = once(dead, "exit");
  const says = shows(({ connection: { status } }) => status !== "connected" && status);
  clock.advance(8 * 60 * 60_000);
  clock.advance(RESUME_MS);
  expect(await says).toBe("reconnecting");
  await ended;
  await connected();
  expect(started.length).toBeGreaterThan(before);
  expect(fake.codes).toHaveLength(1);
  expect(await box.devices()).toHaveLength(1);
});

describe.runIf(process.platform === "win32")("on Windows itself", () => {
  it("#2195: a megabyte goes each way over a program's own pipes, on two connections at once", async () => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    onTestFinished(() => void server.close());
    await once(server, "listening");
    server.on("connection", (socket) => socket.on("message", (data) => socket.send(String(data))));
    const { port } = server.address() as AddressInfo;
    const forward = byProgram(port);
    onTestFinished(() => forward.close());
    if (forward.socketPath !== null) throw new Error("No streams.");
    const text = "x".repeat(1024 * 1024);
    const echoed = async () => {
      const dial = forward.dial as () => Duplex;
      const socket = throughStream(dial, `ws://127.0.0.1:${port}/ws`, 20_000, () => {});
      const said = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(data)));
      socket.onopen = () => socket.send(text);
      return (await said) === text;
    };
    expect(await Promise.all([echoed(), echoed()])).toEqual([true, true]);
  });

  it("#2195: a program is ended with the one it started", async () => {
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
         console.log(pid); setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    onTestFinished(() => void parent.kill());
    const [line] = (await once(parent.stdout, "data")) as [Buffer];
    const child = Number(String(line));
    onTestFinished(() => void (runs(child) && process.kill(child)));
    expect(runs(child)).toBe(true);
    endProgram(parent, here);
    await once(parent, "exit");
    await vi.waitFor(() => expect(runs(child)).toBe(false), 10_000);
  });

  it("#2195: an `ssh` in the folder the app was started from isn't run, and one in the PATH is", async () => {
    const folder = tempDir("beside-");
    copyFileSync(
      join(process.env.SystemRoot!, "System32", "hostname.exe"),
      join(folder, "ssh.exe"),
    );
    const before = process.cwd();
    process.chdir(folder);
    onTestFinished(() => process.chdir(before));
    // Without the PC's own, whatever case they came in: its real `ssh` must not be found.
    const others = Object.entries(process.env).filter(
      ([name]) => !["systemroot", "path"].includes(name.toLowerCase()),
    );
    const ran = (path: string) =>
      machineTransport({
        env: { ...Object.fromEntries(others), SystemRoot: tempDir("windows-"), Path: path },
        home: folder,
      }).run("box", "true", { timeoutMs: 20_000 });
    expect((await ran(".")).code).toBeNull();
    expect((await ran(folder)).code).not.toBeNull();
  });
});
